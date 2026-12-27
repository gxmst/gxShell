package sftpmanager

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"sync"

	"github.com/pkg/sftp"
	"gxShell/backend/types"
)

func (m *Manager) ListRemoteDir(sessionID string, remotePath string) ([]types.RemoteFile, error) {
	if remotePath == "" {
		remotePath = "."
	}
	remotePath = cleanRemotePath(remotePath)
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return nil, err
	}
	defer release()
	entries, err := client.ReadDir(remotePath)
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
		return nil, err
	}
	files := make([]types.RemoteFile, 0, len(entries))
	links := make([]int, 0)
	for _, entry := range entries {
		// gxShell's own in-progress and abandoned transfer files are plumbing, not
		// the user's data. A part file now outlives a failed transfer so it can be
		// resumed, so without this the browser shows names nobody asked for and
		// invites deleting one out from under a running transfer.
		if IsTransferArtifact(entry.Name()) {
			continue
		}
		file := types.RemoteFile{
			Name:        entry.Name(),
			Path:        path.Join(remotePath, entry.Name()),
			Size:        entry.Size(),
			IsDir:       entry.IsDir(),
			Mode:        entry.Mode().String(),
			ModTime:     entry.ModTime(),
			Permissions: entry.Mode().Perm().String(),
		}
		if entry.Mode()&os.ModeSymlink != 0 {
			file.IsLink = true
			links = append(links, len(files))
		}
		files = append(files, file)
	}
	resolveRemoteLinks(client, files, links)
	sort.SliceStable(files, func(i, j int) bool {
		if files[i].IsDir != files[j].IsDir {
			return files[i].IsDir
		}
		return files[i].Name < files[j].Name
	})
	return files, nil
}

// linkResolutionWorkers bounds how many link targets ListRemoteDir resolves at
// once. A bin directory holds hundreds of links and each needs two round trips,
// so resolving them serially would keep the listing blank for seconds.
const linkResolutionWorkers = 8

// resolveRemoteLinks fills in the link fields of a directory listing.
//
// readdir reports a link as a link, so a directory link — which is how a
// published tree usually looks (/bin, /lib, /var/www/current) — arrives looking
// like a file. The browser then offers a download, the server answers
// SSH_FX_FAILURE, and the attempt leaves a zero-byte part file behind.
// Resolving the target says "this is a directory, open it" and gives the row
// something to show.
//
// Both calls are best-effort. A link whose target cannot be read is still a
// link: the row stays honest, it just cannot say where it points.
func resolveRemoteLinks(client *sftp.Client, files []types.RemoteFile, links []int) {
	if len(links) == 0 {
		return
	}
	workers := linkResolutionWorkers
	if len(links) < workers {
		workers = len(links)
	}
	pending := make(chan int)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for index := range pending {
				file := &files[index]
				if target, err := client.ReadLink(file.Path); err == nil {
					file.LinkTarget = target
				}
				info, err := client.Stat(file.Path)
				if err != nil {
					continue
				}
				file.IsDir = info.IsDir()
				if info.Mode().IsRegular() {
					file.Size = info.Size()
				}
			}
		}()
	}
	for _, index := range links {
		pending <- index
	}
	close(pending)
	wg.Wait()
}

// RemoteFileExists checks whether a remote path is an existing regular file.
// A missing path returns false without error; directories and other special
// entries are rejected because file transfers must never replace them.
func (m *Manager) RemoteFileExists(sessionID, remotePath string) (bool, error) {
	remotePath = cleanRemotePath(remotePath)
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return false, err
	}
	defer release()
	info, err := client.Lstat(remotePath)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
		return false, err
	}
	if !info.Mode().IsRegular() {
		return true, fmt.Errorf("remote destination is not a regular file: %s", remotePath)
	}
	return true, nil
}

// OpenRemoteRead opens a regular remote file without buffering its contents.
// The returned handle keeps the cached SFTP client alive until Close and is
// suitable for HTTP range serving through its Read/Seek implementation.
func (m *Manager) OpenRemoteRead(sessionID string, remotePath string, maxSize int64) (*RemoteReadHandle, os.FileInfo, error) {
	remotePath = cleanRemotePath(remotePath)
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return nil, nil, err
	}

	src, err := client.Open(remotePath)
	if err != nil {
		release()
		m.invalidateOnConnErr(sessionID, err)
		return nil, nil, err
	}

	info, err := src.Stat()
	if err != nil {
		_ = src.Close()
		release()
		m.invalidateOnConnErr(sessionID, err)
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		_ = src.Close()
		release()
		return nil, nil, fmt.Errorf("remote path is not a regular file")
	}
	if maxSize > 0 && info.Size() > maxSize {
		_ = src.Close()
		release()
		return nil, nil, fmt.Errorf("remote file too large")
	}

	handle := &RemoteReadHandle{
		manager:   m,
		sessionID: sessionID,
		file:      src,
		release:   release,
		size:      info.Size(),
	}
	return handle, info, nil
}

func (m *Manager) ReadRemoteFile(sessionID string, remotePath string, maxSize int64) ([]byte, error) {
	remotePath = cleanRemotePath(remotePath)
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return nil, err
	}
	defer release()

	src, err := client.Open(remotePath)
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
		return nil, err
	}
	defer src.Close()

	stat, err := src.Stat()
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
		return nil, err
	}
	if stat.IsDir() {
		return nil, fmt.Errorf("remote path is a directory, not a file")
	}
	if maxSize > 0 && stat.Size() > maxSize {
		return nil, fmt.Errorf("remote file too large")
	}

	limit := maxSize
	if limit <= 0 {
		limit = stat.Size()
	}
	data, err := io.ReadAll(io.LimitReader(src, limit+1))
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
		return nil, err
	}
	if maxSize > 0 && int64(len(data)) > maxSize {
		return nil, fmt.Errorf("remote file too large")
	}
	return data, nil
}

func (m *Manager) WriteRemoteFile(sessionID string, remotePath string, data []byte) error {
	return m.WriteRemoteFileChecked(sessionID, remotePath, data, nil)
}

// WriteRemoteFileChecked stages the bytes before rechecking the destination.
// A failed check discards the staged file and preserves the original.
func (m *Manager) WriteRemoteFileChecked(sessionID, remotePath string, data []byte, beforeReplace func() error) error {
	remotePath = cleanRemotePath(remotePath)
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return err
	}
	defer release()

	if info, statErr := client.Stat(remotePath); statErr == nil && info.IsDir() {
		return fmt.Errorf("remote path is a directory, not a file")
	}

	// A save through a symlink has to update the file the link points at. The
	// temp-file-plus-rename below replaces whatever name it is given, so
	// writing through /etc/nginx/sites-enabled/default used to turn that link
	// into a regular file and leave sites-available/default untouched — the
	// same for stow- and chezmoi-managed dotfiles and for /etc/resolv.conf.
	target, err := resolveRemoteLinkTarget(client, remotePath)
	if err != nil {
		return fmt.Errorf("resolve remote save target: %w", err)
	}
	// The rename replaces the inode, and with it the mode and owner: a 0600
	// config came back 0644 and a www-data-owned .env came back owned by the
	// login user.
	owner := captureRemoteOwnership(client, target)
	if owner.err != nil {
		return owner.err
	}

	// This is the remote editor's save path: write a sibling temp file and
	// rename it over the target. An in-place O_TRUNC write would destroy the
	// original if the connection drops mid-write.
	tmpPath := target + ".gxshell-" + randomSuffix() + ".tmp"
	defaultMode, err := writeRemoteFileAt(client, tmpPath, data)
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
		return fmt.Errorf("write remote temporary file; original preserved: %w", err)
	}
	// A save and an upload to the same path must not both approve the same
	// original version and then publish in succession.
	unclaim, err := m.claimRemotePromotion(sessionID, target)
	if err != nil {
		_ = client.Remove(tmpPath)
		return err
	}
	defer unclaim()
	// Ownership first: chown clears the setuid and setgid bits, so the mode has
	// to be applied after it or those bits are lost again.
	if !owner.known {
		owner = remoteOwnership{mode: defaultMode, known: true}
	}
	if err := applyRemoteOwnership(client, tmpPath, owner); err != nil {
		_ = client.Remove(tmpPath)
		return fmt.Errorf("preserve remote file metadata; original preserved: %w", err)
	}
	if beforeReplace != nil {
		if err := beforeReplace(); err != nil {
			_ = client.Remove(tmpPath)
			return err
		}
		// Reading via a changed link may validate different bytes from the
		// destination selected when staging this save.
		currentTarget, err := resolveRemoteLinkTarget(client, remotePath)
		if err != nil || currentTarget != target {
			_ = client.Remove(tmpPath)
			if err != nil {
				return fmt.Errorf("recheck remote save target: %w", err)
			}
			return errors.New("remote link target changed while saving")
		}
	}
	if err := client.PosixRename(tmpPath, target); err != nil {
		// posix-rename@openssh.com may be unsupported. Plain SFTP Rename is a
		// safe fallback only when the server can complete it without deleting an
		// existing target. If it refuses to overwrite, preserve the original file
		// and report the save failure instead of removing target first.
		if err2 := client.Rename(tmpPath, target); err2 != nil {
			_ = client.Remove(tmpPath)
			m.invalidateOnConnErr(sessionID, err2)
			return fmt.Errorf("replace remote file: posix rename failed (%v); fallback rename failed without deleting original: %w", err, err2)
		}
	}
	return nil
}

// maxRemoteLinkDepth bounds symlink resolution. The SFTP protocol does not
// report a loop, so an unbounded walk would spin forever.
const maxRemoteLinkDepth = 8

// remoteFileOps is the slice of the SFTP client the save path's link and
// ownership rules use. Narrowing it keeps those rules testable without a
// server; *sftp.Client implements it.
type remoteFileOps interface {
	Lstat(string) (os.FileInfo, error)
	ReadLink(string) (string, error)
	Chown(string, int, int) error
	Chmod(string, os.FileMode) error
}

// resolveRemoteLinkTarget follows a symlink chain to the entry a caller must
// actually touch, and returns remotePath unchanged when it is not a link.
// Relative link targets are resolved against the link's own directory, which is
// what the server would do when opening the path.
//
// Two callers need this for the same reason. A save has to replace the file a
// link points at rather than the link, and a folder download has to walk a link
// that stands for a directory (/bin, /lib, /var/www/current) instead of
// reporting that the remote path is not a directory.
func resolveRemoteLinkTarget(client remoteFileOps, remotePath string) (string, error) {
	resolved := remotePath
	for depth := 0; depth < maxRemoteLinkDepth; depth++ {
		info, err := client.Lstat(resolved)
		if err != nil {
			if os.IsNotExist(err) {
				// Saving a file that does not exist yet: nothing to follow.
				return resolved, nil
			}
			return "", err
		}
		if info.Mode()&os.ModeSymlink == 0 {
			return resolved, nil
		}
		linkTarget, err := client.ReadLink(resolved)
		if err != nil {
			return "", err
		}
		if !path.IsAbs(linkTarget) {
			linkTarget = path.Join(path.Dir(resolved), linkTarget)
		}
		resolved = path.Clean(linkTarget)
	}
	return "", fmt.Errorf("remote path is a symlink chain deeper than %d: %s", maxRemoteLinkDepth, remotePath)
}

// remoteOwnership is what a replaced file should look like afterwards.
type remoteOwnership struct {
	mode   os.FileMode
	uid    int
	gid    int
	hasIDs bool
	err    error
	// known distinguishes regular destinations from missing/non-regular ones.
	// Inspection failures are carried in err and prevent promotion.
	known bool
}

// captureRemoteOwnership records the destination's current mode and owner so a
// replacement keeps them.
//
// Only a regular file has a mode worth carrying. Lstat does not follow links,
// so a destination that is a symlink reports the link's own permissions —
// lrwxrwxrwx on Linux, i.e. 0777 — and a directory reports its directory bits.
// Applying either to the freshly written temp file made it world-writable, and
// in the upload path the transfer then failed *after* that chmod (the promotion
// step refuses a non-regular destination) while the part file is deliberately
// kept for resuming. The result was a 0777 orphan left on the server.
func captureRemoteOwnership(client remoteFileOps, remotePath string) remoteOwnership {
	info, err := client.Lstat(remotePath)
	if err != nil {
		if !os.IsNotExist(err) {
			return remoteOwnership{err: fmt.Errorf("inspect remote file metadata: %w", err)}
		}
		return remoteOwnership{}
	}
	if !info.Mode().IsRegular() {
		return remoteOwnership{}
	}
	owner := remoteOwnership{
		// The permission bits plus the setuid/setgid/sticky flags, which a
		// deployment script may well be relying on.
		mode:  info.Mode() & (os.ModePerm | os.ModeSetuid | os.ModeSetgid | os.ModeSticky),
		known: true,
	}
	if stat, ok := info.Sys().(*sftp.FileStat); ok && stat != nil {
		owner.uid, owner.gid = int(stat.UID), int(stat.GID)
		owner.hasIDs = true
	}
	return owner
}

// applyRemoteOwnership copies a captured mode and owner onto a freshly written
// file. If metadata cannot be restored, the caller must preserve the original.
func applyRemoteOwnership(client remoteFileOps, remotePath string, owner remoteOwnership) error {
	if owner.err != nil {
		return owner.err
	}
	if !owner.known {
		return nil
	}
	// chown first: it clears the setuid and setgid bits, so applying the mode
	// before it would lose them again.
	if owner.hasIDs {
		info, err := client.Lstat(remotePath)
		if err != nil {
			return fmt.Errorf("inspect temporary file ownership: %w", err)
		}
		stat, ok := info.Sys().(*sftp.FileStat)
		if !ok || stat == nil || int(stat.UID) != owner.uid || int(stat.GID) != owner.gid {
			if err := client.Chown(remotePath, owner.uid, owner.gid); err != nil {
				return fmt.Errorf("restore remote file owner: %w", err)
			}
		}
	}
	if err := client.Chmod(remotePath, owner.mode); err != nil {
		return fmt.Errorf("restore remote file permissions: %w", err)
	}
	return nil
}

// pkg/sftp's OpenFile cannot send creation attributes. Restrict the open
// handle before any content is written, and fail closed if the server refuses.
// Return its original mode so a new destination retains the server's defaults.
func openPrivateRemoteFile(client *sftp.Client, remotePath string, flags int) (*sftp.File, os.FileMode, error) {
	dst, err := client.OpenFile(remotePath, flags)
	if err != nil {
		return nil, 0, err
	}
	mode, err := protectRemoteFileHandle(dst)
	if err != nil {
		_ = dst.Close()
		// Only an exclusive create gives this operation ownership of the name.
		if flags&os.O_EXCL != 0 {
			_ = client.Remove(remotePath)
		}
		return nil, 0, fmt.Errorf("protect remote temporary file: %w", err)
	}
	return dst, mode, nil
}

type privateRemoteFileHandle interface {
	Stat() (os.FileInfo, error)
	Chmod(os.FileMode) error
}

func protectRemoteFileHandle(dst privateRemoteFileHandle) (os.FileMode, error) {
	info, err := dst.Stat()
	if err != nil {
		return 0, fmt.Errorf("cannot inspect open SFTP file (FSTAT required): %w", err)
	}
	// A restrictive server-side creation policy may already provide exactly
	// the required protection, including on servers without FSETSTAT.
	if info.Mode().Perm() != 0600 || info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) != 0 {
		if err := dst.Chmod(0600); err != nil {
			return 0, fmt.Errorf("cannot secure open SFTP file (FSETSTAT required); no new content written: %w", err)
		}
	}
	return info.Mode().Perm(), nil
}

func remoteOperationUnsupported(err error) bool {
	var status *sftp.StatusError
	return errors.Is(err, sftp.ErrSSHFxOpUnsupported) || errors.As(err, &status) && status.FxCode() == sftp.ErrSSHFxOpUnsupported
}

func permanentRemoteMetadataError(err error) bool {
	var status *sftp.StatusError
	return errors.Is(err, os.ErrPermission) || errors.Is(err, sftp.ErrSSHFxPermissionDenied) || remoteOperationUnsupported(err) ||
		(errors.As(err, &status) && status.FxCode() == sftp.ErrSSHFxPermissionDenied)
}

func writeRemoteFileAt(client *sftp.Client, remotePath string, data []byte) (os.FileMode, error) {
	dst, mode, err := openPrivateRemoteFile(client, remotePath, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	if err != nil {
		return 0, err
	}
	_, writeErr := io.Copy(dst, bytes.NewReader(data))
	closeErr := dst.Close()
	if writeErr == nil {
		writeErr = closeErr
	}
	if writeErr != nil {
		_ = client.Remove(remotePath)
		return 0, writeErr
	}
	return mode, nil
}

// promoteRemoteNoReplace installs a fully written sibling temp file without
// replacing an existing destination. SFTP Rename is not a no-replace
// primitive: many servers overwrite the destination, so the hardlink extension
// is required for the atomic no-overwrite operation. If the server does not
// support it, fail closed rather than silently weakening the policy.
func promoteRemoteNoReplace(client *sftp.Client, tmpPath, remotePath string) error {
	if err := client.Link(tmpPath, remotePath); err != nil {
		return err
	}
	if err := client.Remove(tmpPath); err != nil {
		// The final link is already installed. Keep the successful transfer result
		// rather than reporting a false failure; the orphaned temp file is hidden
		// from listings and can be cleaned up on a later transfer sweep.
		return nil
	}
	return nil
}

// CommitRemoteArchive uses the transfer promotion policy for completed tar
// output. Recheck at promotion so a concurrent creator also gets a prompt.
func (m *Manager) CommitRemoteArchive(sessionID, temporary, destination string, overwrite bool) error {
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return err
	}
	defer release()
	info, err := client.Lstat(temporary)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("archive output is missing or empty")
	}
	unclaim, err := m.claimRemotePromotion(sessionID, destination)
	if err != nil {
		return err
	}
	defer unclaim()
	return replaceRemoteTemp(client, temporary, destination, overwrite)
}

// replaceRemoteTemp promotes a fully written sibling temp file without first
// deleting the destination. If the server cannot overwrite with plain Rename
// and does not support posix-rename, the existing file is left intact.
func replaceRemoteTemp(client *sftp.Client, tmpPath, remotePath string, overwrite bool) error {
	info, statErr := client.Lstat(remotePath)
	if os.IsNotExist(statErr) {
		if overwrite {
			// Even an overwrite-approved transfer had no target at promotion time.
			// Plain Rename is sufficient here because replacing a destination that
			// appears after this check is explicitly allowed.
			return client.Rename(tmpPath, remotePath)
		}
		if err := promoteRemoteNoReplace(client, tmpPath, remotePath); err != nil {
			if isSFTPConnectionLoss(err) {
				return err
			}
			// A destination created before the link is the same policy conflict as
			// one observed before the transfer. Re-check so the CLI can return a
			// stable overwrite_required outcome instead of a server-specific error.
			if raced, raceErr := client.Lstat(remotePath); raceErr == nil && raced.Mode().IsRegular() {
				return &OverwriteRequiredError{Path: remotePath, Remote: true}
			}
			return fmt.Errorf("promote remote file without replacing a new destination: %w", err)
		}
		return nil
	}
	if statErr == nil {
		if !info.Mode().IsRegular() {
			return fmt.Errorf("remote destination is not a regular file: %s", remotePath)
		}
		if !overwrite {
			return &OverwriteRequiredError{Path: remotePath, Remote: true}
		}
	} else if !os.IsNotExist(statErr) {
		// Do not attempt a no-overwrite rename when the destination could not be
		// inspected. A permission or transport error must fail closed rather than
		// relying on server-specific rename semantics.
		return fmt.Errorf("inspect remote destination: %w", statErr)
	}

	// The no-overwrite case with an existing regular target returned above.
	// Keep the guard explicit so future changes cannot accidentally fall through
	// to the overwrite path without a policy decision.
	if !overwrite {
		return &OverwriteRequiredError{Path: remotePath, Remote: true}
	}

	if err := client.PosixRename(tmpPath, remotePath); err != nil {
		if isSFTPConnectionLoss(err) {
			return err
		}
		if fallbackErr := client.Rename(tmpPath, remotePath); fallbackErr != nil {
			return fmt.Errorf("replace remote file: posix rename failed (%v); fallback rename failed without deleting original: %w", err, fallbackErr)
		}
	}
	return nil
}

func transferPartPath(localPath, jobID string) string {
	return localPath + artifactMarker + jobID + partSuffix
}

// Folder downloads pass an os.Root here so promotion, rollback and cleanup
// retain the same directory boundary as the temporary-file write.
type localReplacementFS interface {
	Lstat(string) (os.FileInfo, error)
	Link(string, string) error
	Rename(string, string) error
	Remove(string) error
}

type localOSFiles struct{}

func (localOSFiles) Lstat(name string) (os.FileInfo, error) { return os.Lstat(name) }
func (localOSFiles) Link(oldname, newname string) error     { return os.Link(oldname, newname) }
func (localOSFiles) Rename(oldname, newname string) error   { return os.Rename(oldname, newname) }
func (localOSFiles) Remove(name string) error               { return os.Remove(name) }

func promoteLocalNoReplace(sourcePath, targetPath string) error {
	return promoteLocalNoReplaceWithFS(localOSFiles{}, sourcePath, targetPath)
}

func promoteLocalNoReplaceWithFS(fs localReplacementFS, sourcePath, targetPath string) error {
	return installLocalFile(fs, sourcePath, targetPath, true)
}

// installLocalFile moves a completed temp file onto targetPath.
//
// noReplace asks for the atomic no-replace guarantee, which a hard link
// provides: the link fails if the destination appeared meanwhile, so completed
// bytes are never installed over a file another process just created.
//
// Filesystems without hard links — exFAT, FAT32, and some network mounts —
// cannot offer that. Insisting on it made every download to such a disk fail
// after the whole file had been transferred, and the retry then transferred it
// all again and failed the same way. Those get an Lstat re-check followed by a
// rename: the window between the two calls is microseconds, and the
// alternative is refusing to download onto the filesystem at all.
//
// A filesystem whose link support is broken for some other reason (read-only
// directory, exhausted space) fails both steps, and the link error is reported
// because it is the reason the fast path was skipped.
func installLocalFile(fs localReplacementFS, sourcePath, targetPath string, noReplace bool) error {
	if !noReplace {
		// Nothing to protect: the caller approved replacing the destination and
		// the move-aside has just made it absent, so a plain rename is both
		// atomic and available everywhere.
		return fs.Rename(sourcePath, targetPath)
	}
	linkErr := fs.Link(sourcePath, targetPath)
	if linkErr == nil {
		_ = fs.Remove(sourcePath)
		return nil
	}
	if _, statErr := fs.Lstat(targetPath); statErr == nil {
		// The destination is there, so the no-replace guarantee is exactly what
		// failed. Never fall back to a rename in that case.
		return linkErr
	} else if !os.IsNotExist(statErr) {
		return linkErr
	}
	if renameErr := fs.Rename(sourcePath, targetPath); renameErr != nil {
		return fmt.Errorf("%v; rename fallback failed: %w", linkErr, renameErr)
	}
	return nil
}

// replaceLocalTemp promotes a completed .part file. Existing regular files are
// moved aside first, then the completed bytes are installed only if the
// destination is still absent. This preserves both sides if another process
// creates a new destination during promotion.
func replaceLocalTemp(tmpPath, localPath string, overwrite bool) error {
	return replaceLocalTempWithFS(localOSFiles{}, tmpPath, localPath, overwrite)
}

func replaceLocalTempWithFS(fs localReplacementFS, tmpPath, localPath string, overwrite bool) error {
	info, statErr := fs.Lstat(localPath)
	if os.IsNotExist(statErr) {
		if err := installLocalFile(fs, tmpPath, localPath, !overwrite); err != nil {
			if !overwrite {
				if raced, raceErr := fs.Lstat(localPath); raceErr == nil && raced.Mode().IsRegular() {
					return &OverwriteRequiredError{Path: localPath}
				}
			}
			return fmt.Errorf("promote completed download without replacing a new destination: %w", err)
		}
		return nil
	}
	if statErr != nil {
		return fmt.Errorf("inspect download destination: %w", statErr)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("download destination is not a regular file: %s", localPath)
	}
	if !overwrite {
		return &OverwriteRequiredError{Path: localPath}
	}

	// Moving the old regular file aside gives every platform a rollback path and
	// makes the install target absent, which is what lets the install use the
	// same primitive as the non-conflict case. This used to be preceded by a
	// hard-link probe that rejected link-less filesystems before the user's
	// file was touched; the install now falls back to a rename, so the probe
	// would only have rejected filesystems that work, and the rollback below is
	// the guarantee instead.
	backupPath := localPath + artifactMarker + randomSuffix() + backupSuffix
	if err := fs.Rename(localPath, backupPath); err != nil {
		return fmt.Errorf("prepare existing download target: %w", err)
	}
	backupInfo, backupStatErr := fs.Lstat(backupPath)
	if backupStatErr != nil || !backupInfo.Mode().IsRegular() {
		restoreErr := fs.Rename(backupPath, localPath)
		if backupStatErr != nil {
			return fmt.Errorf("verify existing download target: %v; restore original: %v", backupStatErr, restoreErr)
		}
		return fmt.Errorf("download destination changed to a non-regular file; restore original: %v", restoreErr)
	}
	// Approval covered the file moved aside. A file created since then belongs
	// to another writer and must survive both installation and rollback.
	if err := promoteLocalNoReplaceWithFS(fs, tmpPath, localPath); err != nil {
		if restoreErr := promoteLocalNoReplaceWithFS(fs, backupPath, localPath); restoreErr != nil {
			return fmt.Errorf("promote completed download: %v; restore original from %s: %w", err, backupPath, restoreErr)
		}
		return fmt.Errorf("promote completed download: %w", err)
	}
	_ = fs.Remove(backupPath)
	return nil
}

func (m *Manager) DeleteRemoteFile(sessionID, remotePath string) error {
	remotePath = cleanRemotePath(remotePath)
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return err
	}
	defer release()
	err = client.Remove(remotePath)
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
	}
	return err
}

func (m *Manager) RenameRemoteFile(sessionID, oldPath, newPath string) error {
	oldPath = cleanRemotePath(oldPath)
	newPath = cleanRemotePath(newPath)
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return err
	}
	defer release()
	err = client.Rename(oldPath, newPath)
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
	}
	return err
}

func (m *Manager) CreateRemoteDir(sessionID, remotePath string) error {
	remotePath = cleanRemotePath(remotePath)
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return err
	}
	defer release()
	err = client.MkdirAll(remotePath)
	if err != nil {
		m.invalidateOnConnErr(sessionID, err)
	}
	return err
}
