package sftpmanager

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"time"

	"gxShell/backend/types"
)

// A nonempty OverwriteVersion asks the caller to confirm the current file.
// An empty result with no error means the transfer completed.
type TransferRetryResult struct {
	OverwriteVersion string `json:"overwriteVersion,omitempty"`
	Size             int64  `json:"size"`
	ModTime          string `json:"modTime,omitempty"`
}

type transferChecks struct {
	sourceVersion string
	sourceSHA256  string
	beforeReplace func(*transferJob) error
}

var errRetrySourceChanged = errors.New("GX_RETRY_SOURCE_CHANGED: source file changed, select it again in the file browser")
var errRetryDestinationChanged = errors.New("destination changed while checking retry")

func transferSourceVersion(size int64, modTime time.Time) string {
	return fmt.Sprintf("%d@%s", size, modTime.UTC().Format(time.RFC3339Nano))
}

// Pin the version of the handle that supplies the bytes. A retry that fails
// before the file can be opened must still carry the original constraints.
func (j *transferJob) observeSource(info os.FileInfo, statErr error) error {
	if statErr != nil {
		if j.sourceVersion != "" {
			return fmt.Errorf("cannot verify transfer source: %w", statErr)
		}
		return nil
	}
	version := transferSourceVersion(info.Size(), info.ModTime())
	if j.sourceVersion != "" && j.sourceVersion != version {
		return errRetrySourceChanged
	}
	j.sourceVersion = version
	return nil
}

func (j *transferJournal) retryEvent(jobID string) (map[string]any, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	for _, event := range j.history {
		if event["jobId"] == jobID && event["retryable"] != false && (event["status"] == "failed" || event["status"] == "cancelled") {
			return event, nil // Journal entries are immutable after publication.
		}
	}
	return nil, errors.New("transfer is no longer available for retry")
}

// A runtime identifies a terminal slot, not the server currently in it.
// Profile-only history predates runtimes and always needs an explicit choice.
func retryTargetAllowed(event map[string]any, session types.SessionInfo, explicit bool) bool {
	if session.State != types.SessionConnected || session.ID == "" {
		return false
	}
	runtimeID, _ := event["runtimeId"].(string)
	sameTerminal := event["sessionId"] == session.ID || (runtimeID != "" && runtimeID == session.RuntimeID)
	if !sameTerminal {
		return explicit && runtimeID == "" && session.ProfileID != "" && event["profileId"] == session.ProfileID
	}
	return explicit || (session.EndpointID != "" && event["endpointId"] == session.EndpointID)
}

// RetryTransfer uses the original journal paths and never carries an old
// overwrite decision forward. Even an explicit choice is a physical session
// ID, so a disconnect cannot silently substitute the next connection.
func (m *Manager) RetryTransfer(jobID, sessionID string, explicitTarget bool, overwriteVersion string) (TransferRetryResult, error) {
	var result TransferRetryResult
	event, err := m.journal.retryEvent(jobID)
	if err != nil {
		return result, err
	}
	provider, ok := m.sessions.(sshSessionInfoProvider)
	if !ok {
		return result, errors.New("transfer session details unavailable")
	}
	info, err := provider.Get(sessionID)
	if err != nil {
		return result, err
	}
	if info.ID != sessionID || !retryTargetAllowed(event, info, explicitTarget) {
		return result, errors.New("transfer target changed, choose the destination terminal again")
	}
	source, _ := event["sourcePath"].(string)
	target, _ := event["targetPath"].(string)
	upload := event["direction"] == "upload"
	if source == "" || target == "" || (!upload && event["direction"] != "download") {
		return result, errors.New("incomplete transfer history")
	}
	inspect := func(job *transferJob) (TransferRetryResult, error) {
		return m.retryDestination(jobID, sessionID, target, upload, job)
	}
	overwrite := overwriteVersion != ""
	var checks transferChecks
	// Retargeting an upload still uses the same local source. An explicitly
	// selected different download host necessarily supplies a new source.
	if upload || event["endpointId"] == info.EndpointID {
		checks.sourceVersion, _ = event["sourceVersion"].(string)
		checks.sourceSHA256, _ = event["sourceSHA256"].(string)
	}
	if overwrite {
		// The destination can change while the dialog is open or the new
		// bytes are being staged. Only approve the exact file we inspected.
		checks.beforeReplace = func(job *transferJob) error {
			for {
				latest, err := inspect(job)
				if errors.Is(err, errRetryPaused) || job.isPaused() {
					if err := job.waitIfPaused(); err != nil {
						return err
					}
					continue // Reopen and recheck from byte zero after a pause.
				}
				if err != nil {
					return err
				}
				if latest.OverwriteVersion != overwriteVersion {
					result = latest
					return &OverwriteRequiredError{Path: target, Remote: upload}
				}
				return checkTransferContext(job.ctx)
			}
		}
	} else {
		current, err := inspect(nil)
		if err != nil || current.OverwriteVersion != "" {
			return current, err
		}
	}
	if upload {
		err = m.uploadFileWithPolicy(sessionID, source, target, overwrite, checks)
	} else {
		err = m.downloadFileWithPolicy(sessionID, source, target, overwrite, checks)
	}
	if IsOverwriteRequired(err) {
		if !overwrite {
			// A file appeared between the initial check and promotion.
			result, err = inspect(nil)
			if err != nil {
				return result, err
			}
		}
		if result.OverwriteVersion == "" {
			return result, errors.New("destination disappeared during retry, try again")
		}
		return result, nil
	}
	return result, err
}

var errRetryPaused = errors.New("paused while verifying destination")

type retryDigestWriter struct {
	io.Writer
	job *transferJob
}

func (w retryDigestWriter) Write(data []byte) (int, error) {
	if w.job != nil {
		if err := checkTransferContext(w.job.ctx); err != nil {
			return 0, err
		}
		if w.job.isPaused() {
			return 0, errRetryPaused
		}
	}
	return w.Writer.Write(data)
}

// Check the opened handle too. A path may have changed after Lstat, and a
// growing file must not keep verification reading indefinitely.
func writeDestinationDigest(job *transferJob, file remoteReadFile, info os.FileInfo, digest io.Writer) error {
	if job != nil {
		clear := job.setInterrupt(func() { _ = file.Close() })
		defer clear()
	}
	opened, err := file.Stat()
	if err != nil {
		return err
	}
	size := info.Size()
	if size < 0 || size == math.MaxInt64 || !opened.Mode().IsRegular() || opened.Size() != size || !opened.ModTime().Equal(info.ModTime()) {
		return errRetryDestinationChanged
	}
	// A multi-packet buffer lets pkg/sftp pipeline reads through LimitReader.
	buf := make([]byte, min(size+1, 1<<20))
	n, err := io.CopyBuffer(retryDigestWriter{Writer: digest, job: job}, io.LimitReader(file, size+1), buf)
	if err != nil {
		return err
	}
	if n != size {
		return errRetryDestinationChanged
	}
	return nil
}

// SFTP often reports modification time only to the second. Include the bytes
// so same-size edits within that second also require a new decision.
func (m *Manager) retryDestination(jobID, sessionID, target string, upload bool, job *transferJob) (result TransferRetryResult, err error) {
	stat := os.Lstat
	open := func() (remoteReadFile, error) { return os.Open(target) }
	if upload {
		client, release, acquireErr := m.acquire(sessionID)
		if acquireErr != nil {
			return result, acquireErr
		}
		defer release()
		defer func() {
			if isSFTPConnectionLoss(err) {
				m.invalidateClient(sessionID, client)
			}
		}()
		stat = client.Lstat
		open = func() (remoteReadFile, error) { return client.Open(target) }
	}
	info, err := stat(target)
	if os.IsNotExist(err) {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	if !info.Mode().IsRegular() {
		return result, fmt.Errorf("%w: destination is not a regular file: %s", errRetryDestinationChanged, target)
	}
	file, err := open()
	if err != nil {
		return result, err
	}
	defer file.Close()
	digest := sha256.New()
	fmt.Fprintf(digest, "%s\x00%s\x00%s\x00%d\x00%d\x00%d\x00", jobID, sessionID, target, info.Size(), info.ModTime().UnixNano(), info.Mode())
	if err := writeDestinationDigest(job, file, info, digest); err != nil {
		return result, err
	}
	latest, err := stat(target)
	if err != nil {
		return result, err
	}
	if latest.Size() != info.Size() || latest.Mode() != info.Mode() || !latest.ModTime().Equal(info.ModTime()) {
		return result, errRetryDestinationChanged
	}
	return TransferRetryResult{
		OverwriteVersion: hex.EncodeToString(digest.Sum(nil)),
		Size:             info.Size(),
		ModTime:          info.ModTime().UTC().Format(time.RFC3339Nano),
	}, nil
}
