package sftpmanager

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"net"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/pkg/sftp"
	"gxShell/backend/types"
)

func (m *Manager) UploadFile(sessionID, localPath, remotePath string) error {
	return m.UploadFileWithPolicy(sessionID, localPath, remotePath, false)
}

// UploadFileWithPolicy uploads a file and atomically applies the caller's
// overwrite decision when the completed temporary file is promoted.
func (m *Manager) UploadFileWithPolicy(sessionID, localPath, remotePath string, overwrite bool) (err error) {
	return m.uploadFileWithPolicy(sessionID, localPath, remotePath, overwrite, transferChecks{})
}

// UploadFileWithPolicyVerified additionally requires the exact bytes uploaded
// to match expectedSHA256. CLI approvals use it so a local file changed after
// the native dialog cannot silently substitute different code before remote
// promotion. Verified uploads start from byte zero because an old resumable
// prefix was not part of this request's hash stream.
func (m *Manager) UploadFileWithPolicyVerified(sessionID, localPath, remotePath string, overwrite bool, expectedSHA256 string) error {
	expectedSHA256 = strings.ToLower(strings.TrimSpace(expectedSHA256))
	if len(expectedSHA256) != sha256.Size*2 {
		return fmt.Errorf("expected SHA-256 must contain %d hexadecimal characters", sha256.Size*2)
	}
	if _, err := hex.DecodeString(expectedSHA256); err != nil {
		return fmt.Errorf("invalid expected SHA-256: %w", err)
	}
	return m.uploadFileWithPolicy(sessionID, localPath, remotePath, overwrite, transferChecks{sourceSHA256: expectedSHA256})
}

func (m *Manager) uploadFileWithPolicy(sessionID, localPath, remotePath string, overwrite bool, checks transferChecks) (err error) {
	remotePath = cleanRemotePath(remotePath)
	job := m.beginTransfer(sessionID, remotePath, "upload")
	job.sourceVersion, job.sourceSHA256 = checks.sourceVersion, checks.sourceSHA256
	m.setTransferPaths(job, localPath, remotePath, overwrite)
	m.setTransferRetryable(job, true)
	var done, totalSize int64
	defer func() {
		m.finishTransfer(job, err, done, totalSize)
		if !job.cancelled.Load() {
			m.invalidateOnTransferErr(sessionID, err)
		}
	}()

	sourceIdentity, err := localSourceIdentity(localPath)
	if err != nil {
		return err
	}
	src, err := os.Open(localPath)
	if err != nil {
		return err
	}
	srcClosed := false
	defer func() {
		if !srcClosed {
			_ = src.Close()
		}
	}()
	stat, statErr := src.Stat()
	if err = job.observeSource(stat, statErr); err != nil {
		return err
	}
	key := resumeKey{source: sourceIdentity}
	if statErr == nil {
		totalSize = stat.Size()
		key.size, key.modTime = stat.Size(), stat.ModTime()
	}

	client, release, err := m.acquire(sessionID)
	if err != nil {
		return err
	}
	defer release()

	// As with downloads, the part name carries the local source's size and mtime,
	// so editing the file locally invalidates the partial rather than appending
	// new bytes onto old ones.
	tmpPath := remotePartPath(remotePath, key)
	if err = m.claimPart(job, tmpPath); err != nil {
		return err
	}
	for _, orphan := range m.remoteRemovableParts(client, remotePath, tmpPath) {
		_ = m.removeUnusedPart(orphan, "upload", client.Remove)
	}

	offset, err := job.preparePart(client, remotePath, totalSize, statErr == nil && checks.sourceSHA256 == "")
	if err != nil {
		return err
	}
	flags := os.O_WRONLY | os.O_CREATE | os.O_EXCL
	if offset > 0 {
		flags = os.O_RDWR
	}
	dst, defaultMode, err := openPrivateRemoteFile(client, tmpPath, flags)
	if err != nil {
		return err
	}
	dstClosed := false
	defer func() {
		if !dstClosed {
			_ = dst.Close()
		}
		// Incomplete private parts can resume after an interrupted transfer.
	}()

	clearInterrupt := job.setInterrupt(func() {
		_ = src.Close()
		_ = dst.Close()
	})
	defer clearInterrupt()
	if offset > 0 {
		matches, verifyErr := verifyUploadPrefix(job, src, dst, offset)
		if verifyErr != nil {
			return verifyErr
		}
		if !matches {
			if err = dst.Truncate(0); err != nil {
				return err
			}
			offset = 0
		}
	}
	// Prefix read-ahead changes the remote handle offset, including on a
	// mismatch. Reset both handles even when restarting from byte zero.
	if _, err = src.Seek(offset, io.SeekStart); err != nil {
		return err
	}
	if _, err = dst.Seek(offset, io.SeekStart); err != nil {
		return err
	}
	if offset > 0 {
		m.emitResumed(job, offset, totalSize)
	}

	progress := m.transferProgress(job, offset, totalSize)
	// Keep pause/cancel and optional approval hashing on the source stream.
	// copyUpload selects concurrent writes explicitly, even through TeeReader,
	// and reports confirmed bytes rather than read-ahead bytes on failure.
	readCtx, stopSource := context.WithCancel(job.ctx)
	defer stopSource()
	reader := io.Reader(&progressReader{ctx: readCtx, job: job, r: src, fn: progress, limit: func(n int) error { return m.limitTransfer(job, readCtx, n) }})
	var uploadedHash hash.Hash
	if checks.sourceSHA256 != "" {
		uploadedHash = sha256.New()
		reader = io.TeeReader(reader, uploadedHash)
	}
	var copied int64
	copied, err = copyUpload(dst, reader, offset, stopSource)
	done = offset + copied
	if err == nil && checks.sourceVersion != "" {
		err = job.observeSource(src.Stat())
	}
	closeErr := dst.Close()
	dstClosed = true
	if err == nil && closeErr != nil {
		err = closeErr
	}
	closeErr = src.Close()
	srcClosed = true
	if err == nil && closeErr != nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if statErr == nil && done != totalSize {
		return fmt.Errorf("upload source size changed during transfer: copied %d of expected %d bytes", done, totalSize)
	}
	if uploadedHash != nil {
		actual := hex.EncodeToString(uploadedHash.Sum(nil))
		if actual != checks.sourceSHA256 {
			return fmt.Errorf("%w: upload source changed after approval: SHA-256 %s, approved %s", errRetrySourceChanged, actual, checks.sourceSHA256)
		}
	}
	if err = job.waitIfPaused(); err != nil {
		return err
	}
	unclaim, err := m.claimPromotion(job, remotePath)
	if err != nil {
		return err
	}
	defer unclaim()
	// Completed parts cannot resume. Once we start committing one, remove it
	// on conflicts and failed promotions, even for a plain upload.
	discard := func(cause error) error {
		if cleanupErr := client.Remove(tmpPath); cleanupErr != nil && !os.IsNotExist(cleanupErr) {
			if isSFTPConnectionLoss(cleanupErr) {
				m.invalidateClient(sessionID, client)
			}
			return fmt.Errorf("upload failed: %w (could not remove temporary upload %s: %w)", cause, tmpPath, cleanupErr)
		}
		return cause
	}
	// Keep staged bytes private until the destination is approved.
	if checks.beforeReplace != nil {
		if err = checks.beforeReplace(job); err != nil {
			return discard(err)
		}
	}
	// An upload installs a new inode, so replacing a file resets its mode and
	// owner: a deploy script's 0755 came back 0644, a 0600 config came back
	// world-readable, and a www-data-owned .env came back owned by the login
	// user, which is how a site starts returning 500 after a successful upload.
	// Capture the destination before the rename and carry it onto the completed
	// part file. A destination that does not exist yields nothing to carry.
	owner := captureRemoteOwnership(client, remotePath)
	if owner.known && !overwrite {
		return discard(&OverwriteRequiredError{Path: remotePath, Remote: true})
	}
	if !owner.known && owner.err == nil {
		owner = remoteOwnership{mode: defaultMode, known: true}
	}
	if err = applyRemoteOwnership(client, tmpPath, owner); err != nil {
		err = fmt.Errorf("preserve remote file metadata; original preserved: %w", err)
		if permanentRemoteMetadataError(err) {
			return discard(err)
		}
		return err
	}
	if statErr == nil {
		// Some servers support permissions but cannot store an explicit mtime.
		if err := client.Chtimes(tmpPath, stat.ModTime(), stat.ModTime()); err != nil && !remoteOperationUnsupported(err) {
			return discard(fmt.Errorf("preserve remote modification time; original preserved: %w", err))
		}
	}
	// Ownership and timestamps take several round trips. A different client
	// may have saved the destination since the check on the private part.
	if checks.beforeReplace != nil {
		if err = checks.beforeReplace(job); err != nil {
			return discard(err)
		}
	}
	if err = replaceRemoteTemp(client, tmpPath, remotePath, overwrite); err != nil {
		return discard(err)
	}
	return nil
}

// CopyRemoteFile streams one remote file through gxShell to another SSH
// session. The destination is verified and atomically renamed into place, so a
// disconnect or checksum failure cannot leave a partial final file.
func (m *Manager) CopyRemoteFile(ctx context.Context, sourceSessionID, sourcePath, destinationSessionID, destinationPath string, progress func(done, total int64)) (result RemoteCopyResult, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := checkTransferContext(ctx); err != nil {
		return result, err
	}
	sourcePath = cleanRemotePath(sourcePath)
	destinationPath = cleanRemotePath(destinationPath)

	sourceClient, releaseSource, err := m.acquire(sourceSessionID)
	if err != nil {
		return result, err
	}
	defer releaseSource()
	destinationClient, releaseDestination, err := m.acquire(destinationSessionID)
	if err != nil {
		return result, err
	}
	defer releaseDestination()

	source, err := sourceClient.Open(sourcePath)
	if err != nil {
		return result, err
	}
	defer source.Close()
	info, err := source.Stat()
	if err != nil {
		return result, err
	}
	if info.IsDir() {
		return result, fmt.Errorf("remote copy currently supports files only")
	}

	tmpPath := destinationPath + artifactMarker + "copy-" + randomSuffix() + partSuffix
	destination, _, err := openPrivateRemoteFile(destinationClient, tmpPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	if err != nil {
		return result, err
	}
	removeTemp := true
	defer func() {
		_ = destination.Close()
		if removeTemp {
			_ = destinationClient.Remove(tmpPath)
		}
	}()

	sourceHash := sha256.New()
	reader := &progressReader{ctx: ctx, r: source, fn: func(done int64) {
		if progress != nil {
			progress(done, info.Size())
		}
	}, limit: func(n int) error { return m.bandwidth.wait(ctx, n) }}
	result.Bytes, err = io.CopyBuffer(io.MultiWriter(destination, sourceHash), reader, make([]byte, 256*1024))
	if closeErr := destination.Close(); err == nil && closeErr != nil {
		err = closeErr
	}
	if err != nil {
		return result, err
	}
	if err = checkTransferContext(ctx); err != nil {
		return result, err
	}
	if result.Bytes != info.Size() {
		return result, fmt.Errorf("remote copy size mismatch: copied %d of %d bytes", result.Bytes, info.Size())
	}
	if err = destinationClient.Chmod(tmpPath, info.Mode().Perm()); err != nil {
		return result, fmt.Errorf("preserve destination mode: %w", err)
	}

	verify, err := destinationClient.Open(tmpPath)
	if err != nil {
		return result, err
	}
	destinationHash := sha256.New()
	_, copyErr := io.CopyBuffer(destinationHash, &progressReader{ctx: ctx, r: verify, fn: func(int64) {}}, make([]byte, 256*1024))
	closeErr := verify.Close()
	if copyErr != nil {
		return result, copyErr
	}
	if closeErr != nil {
		return result, closeErr
	}
	sourceSum := sourceHash.Sum(nil)
	if !bytes.Equal(sourceSum, destinationHash.Sum(nil)) {
		return result, fmt.Errorf("remote copy checksum verification failed")
	}
	result.SHA256 = hex.EncodeToString(sourceSum)
	unclaim, err := m.claimRemotePromotion(destinationSessionID, destinationPath)
	if err != nil {
		return result, err
	}
	defer unclaim()
	if err := checkTransferContext(ctx); err != nil {
		return result, err
	}
	if err = replaceRemoteTemp(destinationClient, tmpPath, destinationPath, true); err != nil {
		return result, err
	}
	removeTemp = false
	return result, nil
}

func (m *Manager) DownloadFile(sessionID, remotePath, localPath string) error {
	return m.DownloadFileWithPolicy(sessionID, remotePath, localPath, false)
}

// DownloadFileWithPolicy downloads a file and atomically applies the caller's
// overwrite decision when the completed part file is promoted.
func (m *Manager) DownloadFileWithPolicy(sessionID, remotePath, localPath string, overwrite bool) error {
	return m.downloadFileWithPolicy(sessionID, remotePath, localPath, overwrite, transferChecks{})
}

func (m *Manager) downloadFileWithPolicy(sessionID, remotePath, localPath string, overwrite bool, checks transferChecks) (err error) {
	remotePath = cleanRemotePath(remotePath)
	job := m.beginTransfer(sessionID, remotePath, "download")
	job.sourceVersion, job.sourceSHA256 = checks.sourceVersion, checks.sourceSHA256
	m.setTransferPaths(job, remotePath, localPath, overwrite)
	m.setTransferRetryable(job, true)
	var done, totalSize int64
	defer func() {
		m.finishTransfer(job, err, done, totalSize)
		if !job.cancelled.Load() {
			m.invalidateOnTransferErr(sessionID, err)
		}
	}()

	client, release, err := m.acquire(sessionID)
	if err != nil {
		return err
	}
	defer release()

	src, err := client.Open(remotePath)
	if err != nil {
		return err
	}
	srcClosed := false
	defer func() {
		if !srcClosed {
			_ = src.Close()
		}
	}()
	stat, statErr := src.Stat()
	if err = job.observeSource(stat, statErr); err != nil {
		return err
	}
	key := resumeKey{source: job.remoteSourceIdentity(remotePath)}
	if statErr == nil {
		totalSize = stat.Size()
		key.size, key.modTime = stat.Size(), stat.ModTime()
	}

	// The part file's name encodes the source's size and mtime, so a metadata
	// change invalidates the old partial and starts a clean transfer.
	partPath := localPartPath(localPath, key)
	if err = m.claimPart(job, partPath); err != nil {
		return err
	}
	// Part files from abandoned transfers of this same destination can no longer
	// be resumed once the source metadata changes; drop them rather than
	// accumulate, and sweep long-abandoned parts for other destinations too.
	for _, orphan := range m.localRemovableParts(localPath, partPath) {
		_ = m.removeUnusedPart(orphan, "download", os.Remove)
	}

	offset, err := job.preparePart(client, localPath, totalSize, statErr == nil)
	if err != nil {
		return err
	}
	flags := os.O_RDWR
	if offset == 0 {
		flags |= os.O_CREATE | os.O_EXCL
	}
	dst, err := os.OpenFile(partPath, flags, 0644)
	if err != nil {
		return err
	}
	dstClosed := false
	defer func() {
		if !dstClosed {
			_ = dst.Close()
		}
		// A failed transfer keeps its part file: that is what the next attempt
		// resumes from. Cancellation keeps it too, since the user may retry.
		// Only a corrupt-looking partial is discarded, above.
	}()

	clearInterrupt := job.setInterrupt(func() {
		_ = src.Close()
		_ = dst.Close()
	})
	defer clearInterrupt()
	if offset > 0 {
		matches, verifyErr := verifyResumePrefix(job, src, dst, offset)
		if verifyErr != nil {
			return verifyErr
		}
		if !matches {
			if err = dst.Truncate(0); err != nil {
				return err
			}
			offset = 0
		}
	}
	if offset > 0 {
		// Both sides must agree on the position. Seek the remote handle so the
		// server sends only the remainder, and the local handle so the bytes land
		// after what is already there.
		if _, err = src.Seek(offset, io.SeekStart); err != nil {
			return err
		}
		if _, err = dst.Seek(offset, io.SeekStart); err != nil {
			return err
		}
		m.emitResumed(job, offset, totalSize)
	}

	// Progress is reported against the whole file, not this attempt, so a resumed
	// transfer's bar continues from where it stopped rather than restarting at 0.
	progress := m.transferProgress(job, offset, totalSize)
	// WriteTo lets the sftp client issue concurrent read-ahead requests.
	var copied int64
	copied, err = src.WriteTo(&progressWriter{ctx: job.ctx, job: job, w: dst, fn: progress, limit: func(n int) error { return m.limitTransfer(job, job.ctx, n) }})
	done = offset + copied
	if err == nil && checks.sourceVersion != "" {
		err = job.observeSource(src.Stat())
	}
	if err == nil && checks.sourceSHA256 != "" {
		// Include any resumed prefix and verify these bytes, even if the server
		// has already replaced the file at the original path.
		digest := sha256.New()
		_, err = io.Copy(digest, io.NewSectionReader(dst, 0, done))
		if err == nil && hex.EncodeToString(digest.Sum(nil)) != checks.sourceSHA256 {
			err = errRetrySourceChanged
		}
	}
	closeErr := dst.Close()
	dstClosed = true
	if err == nil && closeErr != nil {
		err = closeErr
	}
	closeErr = src.Close()
	srcClosed = true
	if err == nil && closeErr != nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if statErr == nil && done != totalSize {
		return fmt.Errorf("download source size changed during transfer: copied %d of expected %d bytes", done, totalSize)
	}
	if err = job.waitIfPaused(); err != nil {
		return err
	}
	unclaim, err := m.claimPromotion(job, localPath)
	if err != nil {
		return err
	}
	defer unclaim()
	if checks.beforeReplace != nil {
		if err = checks.beforeReplace(job); err != nil {
			return err
		}
	}
	return replaceLocalTemp(partPath, localPath, overwrite)
}

// DownloadFolder copies a remote directory tree into localDir.
//
// It returns what it copied as well as whether it failed, because a folder
// download deliberately leaves entries behind: links are never followed, and
// the server may refuse individual entries. Reporting only an error made a
// backup of /etc/nginx look complete while sites-enabled — the directory it
// exists to serve — was missing.
func (m *Manager) DownloadFolder(sessionID, remotePath, localDir string) (result types.FolderDownloadResult, err error) {
	remotePath = cleanRemotePath(remotePath)
	job := m.beginTransfer(sessionID, remotePath, "download")
	m.setTransferPaths(job, remotePath, localDir, true)
	m.setTransferRetryable(job, false)
	var done, totalSize int64
	defer func() {
		m.finishTransfer(job, err, done, totalSize)
		if !job.cancelled.Load() {
			m.invalidateOnTransferErr(sessionID, err)
		}
	}()

	client, release, err := m.acquire(sessionID)
	if err != nil {
		return types.FolderDownloadResult{}, err
	}
	defer release()

	cleanRemote := path.Clean(remotePath)
	localRootPath, err := filepath.Abs(localDir)
	if err != nil {
		return types.FolderDownloadResult{}, fmt.Errorf("invalid local directory: %w", err)
	}
	if err := os.MkdirAll(localRootPath, 0755); err != nil {
		return types.FolderDownloadResult{}, err
	}
	// Keep the directory handle for the entire download. Every extracted path,
	// including staging, promotion and cleanup, must resolve beneath this root.
	localRoot, err := os.OpenRoot(localRootPath)
	if err != nil {
		return types.FolderDownloadResult{}, err
	}
	defer localRoot.Close()

	// The folder a user picks is often a link: /bin, /lib, /var/www/current.
	// Walk its target so they get the entries they asked for. Links met inside
	// the tree are still not followed — that is what keeps the walk from
	// wandering outside the directory that was requested.
	walkRoot, err := resolveRemoteLinkTarget(client, cleanRemote)
	if err != nil {
		return types.FolderDownloadResult{}, fmt.Errorf("resolve remote directory %s: %w", cleanRemote, err)
	}
	rootInfo, err := client.Stat(walkRoot)
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
		return types.FolderDownloadResult{}, fmt.Errorf("inspect remote directory %s: %w", walkRoot, err)
	}
	if !rootInfo.IsDir() {
		return types.FolderDownloadResult{}, fmt.Errorf("remote path is not a directory: %s", remotePath)
	}

	var files []folderDownloadEntry
	skipped := make([]types.FolderDownloadSkip, 0)
	localNames := map[string]string{}
	// Every error the walker can report arrives on a Step that returned true and
	// is handled below, so the loop remembers the last one it handled. Reading
	// Err() again after the loop would otherwise report the final directory's
	// failure a second time, long after it had been recorded as a skip.
	var handledWalkErr error
	walker := client.Walk(walkRoot)
	for walker.Step() {
		if err = job.waitIfPaused(); err != nil {
			return types.FolderDownloadResult{}, err
		}
		rp := walker.Path()
		stat := walker.Stat()
		if walkErr := walker.Err(); walkErr != nil {
			// A directory the server refuses to list stops that subtree only.
			// Aborting here turned one unreadable directory into a failed backup
			// of everything else, and the error did not say which one it was.
			if stat == nil || !stat.IsDir() || !isPerEntryDownloadFailure(walkErr) {
				return types.FolderDownloadResult{}, fmt.Errorf("inspect remote path %s: %w", rp, walkErr)
			}
			handledWalkErr = walkErr
			skipped = append(skipped, types.FolderDownloadSkip{
				Path:   rp,
				Reason: types.FolderDownloadSkipUnreadable,
				Detail: walkErr.Error(),
			})
			continue
		}
		// Skip symlinks: a malicious server could use them to escape localDir or
		// to make the walk follow links outside the requested tree. The skip is
		// recorded rather than silent, so an incomplete tree cannot be mistaken
		// for a complete one.
		if stat.Mode()&os.ModeSymlink != 0 {
			skipped = append(skipped, types.FolderDownloadSkip{
				Path:   rp,
				Reason: types.FolderDownloadSkipSymlink,
			})
			continue
		}
		// Remote paths are forward-slash; compute the relative segment with the
		// remote-path package, then convert to OS separators for local use.
		rel, relErr := relRemote(walkRoot, rp)
		if relErr != nil {
			return types.FolderDownloadResult{}, fmt.Errorf("invalid path: %w", relErr)
		}
		localPath, pathErr := filepath.Localize(rel)
		if pathErr != nil {
			return types.FolderDownloadResult{}, fmt.Errorf("invalid download path %q: %w", rel, pathErr)
		}
		key := localPath
		if runtime.GOOS == "windows" {
			if rel != "." {
				for _, part := range strings.Split(rel, "/") {
					if isWindowsNameAlias(part) {
						return types.FolderDownloadResult{}, fmt.Errorf("download path %q ends in a dot or space on Windows", rel)
					}
				}
			}
			key = strings.ToUpper(key)
		}
		if previous, exists := localNames[key]; exists {
			return types.FolderDownloadResult{}, fmt.Errorf("download paths %q and %q map to the same local name", previous, rp)
		}
		localNames[key] = rp
		isDir := stat.IsDir()
		if rel == "." && !isDir {
			return types.FolderDownloadResult{}, fmt.Errorf("remote path is not a directory: %s", remotePath)
		}
		files = append(files, folderDownloadEntry{remotePath: rp, localPath: localPath, isDir: isDir})
		if isDir {
			result.Directories++
		} else {
			totalSize += stat.Size()
		}
	}
	if walkErr := walker.Err(); walkErr != nil && walkErr != handledWalkErr {
		return types.FolderDownloadResult{}, walkErr
	}
	if err = checkTransferContext(job.ctx); err != nil {
		return types.FolderDownloadResult{}, err
	}
	// Validate the whole remote tree before creating entries or overwriting any
	// files, including directory-name collisions such as Dir/a and dir/b.
	for _, f := range files {
		if err = job.waitIfPaused(); err != nil {
			return types.FolderDownloadResult{}, err
		}
		if f.isDir {
			if err := localRoot.MkdirAll(f.localPath, 0755); err != nil {
				return types.FolderDownloadResult{}, err
			}
		}
	}

	// The per-file callbacks below already add their own base, so this sink
	// receives an absolute position.
	progress := m.transferProgress(job, 0, totalSize)
	for _, f := range files {
		if f.isDir {
			continue
		}
		if err = job.waitIfPaused(); err != nil {
			return types.FolderDownloadResult{}, err
		}
		baseDone := done
		var fileDone int64
		fileDone, err = m.downloadFileOnly(client, job, localRoot, f.remotePath, f.localPath, func(n int64) {
			progress(baseDone + n)
		})
		done = baseDone + fileDone
		if err != nil {
			// The server refusing one entry says nothing about the rest of the
			// tree, so keep going and report it. Anything else — a cancelled
			// job, a dead transport, a local write failure — would repeat for
			// every remaining file, so it still aborts with the path that
			// caused it.
			if !isPerEntryDownloadFailure(err) {
				return types.FolderDownloadResult{}, fmt.Errorf("download %s: %w", f.remotePath, err)
			}
			skipped = append(skipped, types.FolderDownloadSkip{
				Path:   f.remotePath,
				Reason: types.FolderDownloadSkipUnreadable,
				Detail: err.Error(),
			})
			continue
		}
		result.Files++
	}
	result.Skipped = skipped
	return result, nil
}

// Windows strips trailing dots and spaces when opening ordinary paths.
func isWindowsNameAlias(name string) bool {
	return runtime.GOOS == "windows" && (strings.HasSuffix(name, ".") || strings.HasSuffix(name, " "))
}

// folderDownloadEntry is one validated member of a remote tree.
type folderDownloadEntry struct {
	remotePath string
	localPath  string
	isDir      bool
}

// isPerEntryDownloadFailure reports whether a folder download should carry on
// past a failed entry.
//
// Only the server answering over a healthy link qualifies: permission denied,
// no such file, and the like. A cancelled job, a dead transport, or a local
// write failure would repeat for every remaining entry, so those still abort
// and the caller sees the real cause instead of a list of consequences.
func isPerEntryDownloadFailure(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var status *sftp.StatusError
	if errors.As(err, &status) {
		return !isSFTPConnectionLoss(err)
	}
	return os.IsNotExist(err) || os.IsPermission(err)
}

// The client can report a broken transport directly or via a server status.
// Local conflicts and per-file errors do not invalidate a batch.
func isSFTPConnectionLoss(err error) bool {
	if err == nil {
		return false
	}
	var status *sftp.StatusError
	if errors.As(err, &status) {
		return status.FxCode() == sftp.ErrSSHFxNoConnection || status.FxCode() == sftp.ErrSSHFxConnectionLost
	}
	var netErr net.Error
	return errors.Is(err, sftp.ErrSSHFxNoConnection) || errors.Is(err, sftp.ErrSSHFxConnectionLost) ||
		errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.ErrClosedPipe) ||
		errors.Is(err, net.ErrClosed) || errors.As(err, &netErr)
}

func (m *Manager) downloadFileOnly(client *sftp.Client, job *transferJob, root *os.Root, remotePath, localPath string, progress func(int64)) (written int64, err error) {
	src, err := client.Open(remotePath)
	if err != nil {
		return 0, err
	}
	srcClosed := false
	defer func() {
		if !srcClosed {
			_ = src.Close()
		}
	}()

	// A directory download names its parts after the job rather than the source
	// version: it never resumes (the whole tree is walked again), so there is
	// nothing to match across attempts, and a per-job name keeps the files of a
	// tree being fetched twice from colliding. Claiming it still matters, so a
	// single-file transfer sweeping the same directory leaves it alone.
	partPath := transferPartPath(localPath, job.id)
	// Absolute paths are bookkeeping for concurrent cleanup only. Filesystem
	// operations below always use relative names and the retained root handle.
	if err = m.claimPart(job, filepath.Join(root.Name(), partPath)); err != nil {
		return 0, err
	}
	dst, err := root.OpenFile(partPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err != nil {
		return 0, err
	}
	dstClosed := false
	defer func() {
		if !dstClosed {
			_ = dst.Close()
		}
		if err != nil {
			_ = root.Remove(partPath)
		}
	}()
	clearInterrupt := job.setInterrupt(func() {
		_ = src.Close()
		_ = dst.Close()
	})
	defer clearInterrupt()

	written, err = src.WriteTo(&progressWriter{ctx: job.ctx, job: job, w: dst, fn: progress, limit: func(n int) error { return m.limitTransfer(job, job.ctx, n) }})
	closeErr := dst.Close()
	dstClosed = true
	if err == nil && closeErr != nil {
		err = closeErr
	}
	closeErr = src.Close()
	srcClosed = true
	if err == nil && closeErr != nil {
		err = closeErr
	}
	if err != nil {
		return written, err
	}
	if err = checkTransferContext(job.ctx); err != nil {
		return written, err
	}
	if err = replaceLocalTempWithFS(root, partPath, localPath, true); err != nil {
		return written, err
	}
	return written, nil
}

// invalidateOnConnErr drops the cached client only for transport-level
// failures. Most StatusErrors are the server answering over a healthy link
// (permission denied, no such file, ...); recycling the client for those would
// tear down an SFTP subsystem that concurrent operations are still using and
// force a pointless reconnect.
func (m *Manager) invalidateOnConnErr(sessionID string, err error) {
	if err == nil || errors.Is(err, os.ErrNotExist) || errors.Is(err, os.ErrPermission) || os.IsNotExist(err) || os.IsPermission(err) {
		return
	}
	var status *sftp.StatusError
	if errors.As(err, &status) && !isSFTPConnectionLoss(err) {
		return
	}
	m.InvalidateClient(sessionID)
}

func (m *Manager) invalidateOnTransferErr(sessionID string, err error) {
	if err == nil || errors.Is(err, context.Canceled) {
		return
	}
	// Source and destination conflicts leave the SFTP transport healthy.
	if errors.Is(err, ErrOverwriteRequired) || errors.Is(err, errRetrySourceChanged) || errors.Is(err, errRetryDestinationChanged) ||
		errors.Is(err, errDestinationBusy) || errors.Is(err, errTransferPartBusy) || errors.Is(err, errInvalidTransferPart) {
		return
	}
	// Local open/write/rename failures do not say anything about the cached
	// SFTP transport and must not disconnect concurrent remote operations.
	var pathErr *os.PathError
	if errors.As(err, &pathErr) {
		return
	}
	var linkErr *os.LinkError
	if errors.As(err, &linkErr) {
		return
	}
	m.invalidateOnConnErr(sessionID, err)
}

func randomSuffix() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// throttled rate-limits a progress callback to one call per
// progressEmitInterval. The final "finished" event is emitted separately by
// the caller, so dropping intermediate ticks never loses the end state.
func throttled(fn func(int64)) func(int64) {
	var last time.Time
	return func(n int64) {
		now := time.Now()
		if now.Sub(last) < progressEmitInterval {
			return
		}
		last = now
		fn(n)
	}
}

// transferProgress builds the progress sink for a copy loop. The event stays
// throttled, but the job's byte counters are updated on every I/O boundary so
// PauseTransfer reports the real position instead of the numbers carried by the
// last event that happened to get through the throttle. offset is the byte
// position the loop started from; callbacks that already pass an absolute
// position use 0.
func (m *Manager) transferProgress(job *transferJob, offset, totalSize int64) func(int64) {
	emit := throttled(func(n int64) {
		m.emitTransfer(job, "progress", offset+n, totalSize, nil)
	})
	return func(n int64) {
		job.observeProgress(offset+n, totalSize)
		emit(n)
	}
}

// progressReader counts bytes as the sftp client drains the local file during
// an upload.
type progressReader struct {
	ctx   context.Context
	job   *transferJob
	r     io.Reader
	n     int64
	fn    func(int64)
	limit func(int) error
}

func (p *progressReader) Read(b []byte) (int, error) {
	if p.job != nil {
		if err := p.job.waitIfPausedContext(p.ctx); err != nil {
			return 0, err
		}
	}
	if err := checkTransferContext(p.ctx); err != nil {
		return 0, err
	}
	if p.limit != nil && len(b) > 0 {
		b = b[:min(len(b), transferRateChunk)]
	}
	n, err := p.r.Read(b)
	if n > 0 && p.limit != nil {
		if limitErr := p.limit(n); limitErr != nil {
			return 0, limitErr
		}
	}
	if n > 0 {
		p.n += int64(n)
		p.fn(p.n)
	}
	return n, err
}

// progressWriter counts bytes as the sftp client fills the local file during a
// download.
type progressWriter struct {
	ctx   context.Context
	job   *transferJob
	w     io.Writer
	n     int64
	fn    func(int64)
	limit func(int) error
}

func (p *progressWriter) Write(b []byte) (int, error) {
	if p.job != nil {
		if err := p.job.waitIfPaused(); err != nil {
			return 0, err
		}
	}
	if err := checkTransferContext(p.ctx); err != nil {
		return 0, err
	}
	if p.limit != nil {
		if err := p.limit(len(b)); err != nil {
			return 0, err
		}
	}
	n, err := p.w.Write(b)
	if n > 0 {
		p.n += int64(n)
		p.fn(p.n)
	}
	return n, err
}

// relRemote returns rp expressed relative to base, operating purely on
// forward-slash remote paths (never OS separators). It returns an error if rp
// is not within base, so callers can reject entries that escape the requested
// tree (e.g. a server returning paths above the download root).
func relRemote(base, rp string) (string, error) {
	base = path.Clean(base)
	rp = path.Clean(rp)
	if rp == base {
		return ".", nil
	}
	prefix := base
	if prefix != "/" {
		prefix += "/"
	}
	if !strings.HasPrefix(rp, prefix) {
		return "", fmt.Errorf("path %q is outside %q", rp, base)
	}
	rel := strings.TrimPrefix(rp, prefix)
	if rel == "" || strings.HasPrefix(rel, "/") || rel == ".." || strings.HasPrefix(rel, "../") {
		return "", fmt.Errorf("invalid relative path %q", rel)
	}
	return rel, nil
}

func cleanRemotePath(p string) string {
	cleaned := path.Clean(p)
	parts := strings.Split(cleaned, "/")
	var safe []string
	for _, part := range parts {
		if part == ".." {
			if len(safe) > 0 {
				safe = safe[:len(safe)-1]
			}
			continue
		}
		if part == "" || part == "." {
			continue
		}
		safe = append(safe, part)
	}
	result := strings.Join(safe, "/")
	if strings.HasPrefix(cleaned, "/") {
		return "/" + result
	}
	if result == "" {
		return "."
	}
	return result
}
