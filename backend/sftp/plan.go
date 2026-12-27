package sftpmanager

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// A content check in the directory comparison supplies the document digest.
// Files that were only listed have a size and an exact modification time.
type PlannedFileVersion struct {
	Size    int64     `json:"size"`
	ModTime time.Time `json:"modTime"`
	SHA256  string    `json:"sha256,omitempty"`
}

type PlannedFileTransfer struct {
	Direction   string              `json:"direction"`
	LocalDir    string              `json:"localDir"`
	RemoteDir   string              `json:"remoteDir"`
	Name        string              `json:"name"`
	Source      PlannedFileVersion  `json:"source"`
	Destination *PlannedFileVersion `json:"destination,omitempty"` // nil requires a new file
}

// TransferPlannedFile accepts one row of the reviewed, non-recursive list.
// Keep the original constraints across queue pauses and overwrite prompts.
func (m *Manager) TransferPlannedFile(sessionID string, plan PlannedFileTransfer) error {
	upload := plan.Direction == "upload"
	if (!upload && plan.Direction != "download") || plan.LocalDir == "" || plan.RemoteDir == "" ||
		plan.Name == "." || !filepath.IsLocal(plan.Name) || isWindowsNameAlias(plan.Name) || strings.ContainsAny(plan.Name, "/\\\x00") {
		return errors.New("invalid directory comparison transfer")
	}
	localPath := filepath.Join(plan.LocalDir, plan.Name)
	remotePath := path.Join(cleanRemotePath(plan.RemoteDir), plan.Name)
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return err
	}
	defer release()

	// Check cheap metadata before staging. Immediately before promotion,
	// recheck both paths and any fingerprints captured during comparison.
	verify := func(remote, source bool, expected *PlannedFileVersion, job *transferJob) error {
		changed := errRetryDestinationChanged
		if source {
			changed = errRetrySourceChanged
		}
		stat := func() (os.FileInfo, error) { return os.Lstat(localPath) }
		open := func() (remoteReadFile, error) { return os.Open(localPath) }
		if remote {
			stat = func() (os.FileInfo, error) { return client.Lstat(remotePath) }
			open = func() (remoteReadFile, error) { return client.Open(remotePath) }
		}
		info, err := stat()
		if os.IsNotExist(err) && expected == nil {
			return nil
		}
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		if err != nil || expected == nil || expected.ModTime.IsZero() || !info.Mode().IsRegular() ||
			info.Size() != expected.Size || !info.ModTime().Equal(expected.ModTime) {
			return changed
		}
		// Both transfer directions hash the bytes actually staged for publication.
		if job == nil || expected.SHA256 == "" || source {
			return nil
		}
		file, err := open()
		if err != nil {
			return err
		}
		defer file.Close()
		h := sha256.New()
		if err := writeDestinationDigest(job, file, info, h); err != nil {
			return err
		}
		if !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), expected.SHA256) {
			return changed
		}
		// The name may now refer to a replacement while we still hold the old file.
		latest, err := stat()
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		if err != nil || latest.Mode() != info.Mode() || latest.Size() != expected.Size || !latest.ModTime().Equal(expected.ModTime) {
			return changed
		}
		return nil
	}
	check := func(job *transferJob) error {
		if err := verify(!upload, true, &plan.Source, job); err != nil {
			return err
		}
		return verify(upload, false, plan.Destination, job)
	}
	checks := transferChecks{
		sourceVersion: transferSourceVersion(plan.Source.Size, plan.Source.ModTime),
		sourceSHA256:  strings.ToLower(plan.Source.SHA256),
		beforeReplace: func(job *transferJob) error {
			for {
				if err := job.waitIfPaused(); err != nil {
					return err
				}
				err := check(job)
				if errors.Is(err, errRetryPaused) || job.isPaused() {
					continue
				}
				if err != nil {
					return err
				}
				return checkTransferContext(job.ctx)
			}
		},
	}
	if err = check(nil); err != nil {
		m.invalidateOnTransferErr(sessionID, err)
	} else {
		overwrite := plan.Destination != nil
		if upload {
			err = m.uploadFileWithPolicy(sessionID, localPath, remotePath, overwrite, checks)
		} else {
			err = m.downloadFileWithPolicy(sessionID, remotePath, localPath, overwrite, checks)
		}
	}
	if errors.Is(err, errRetrySourceChanged) || errors.Is(err, errRetryDestinationChanged) || IsOverwriteRequired(err) {
		return fmt.Errorf("GX_PLAN_CHANGED: %w", err)
	}
	return err
}
