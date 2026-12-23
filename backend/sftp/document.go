package sftpmanager

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"gxShell/backend/document"
	"gxShell/backend/types"
)

func newRemoteBackupPath(remotePath string) string {
	return fmt.Sprintf("%s.bak.%s-%s", remotePath, time.Now().UTC().Format("20060102-150405.000000000"), strings.TrimPrefix(types.NewID("backup"), "backup-"))
}

// SaveText preserves the original whenever a requested backup or version
// check fails. Callers serialize document saves and restores together.
func (m *Manager) SaveText(sessionID, remotePath, content, expectedVersion string, createBackup bool, limit int64) (types.DocumentSaveResult, error) {
	var result types.DocumentSaveResult
	if int64(len(content)) > limit {
		if limit%(1024*1024) == 0 {
			return result, fmt.Errorf("content too large (max %d MiB)", limit/(1024*1024))
		}
		return result, fmt.Errorf("content too large (max %d bytes)", limit)
	}
	data := []byte(content)
	if err := document.Validate(data); err != nil {
		return result, err
	}
	current, err := m.ReadRemoteFile(sessionID, remotePath, limit)
	if err != nil {
		return result, err
	}
	if err := document.Validate(current); err != nil {
		return result, err
	}
	originalVersion := document.Version(current)
	if expectedVersion != "" && expectedVersion != originalVersion {
		return types.DocumentSaveResult{Conflict: true, Version: originalVersion}, nil
	}
	if createBackup {
		backup := newRemoteBackupPath(remotePath)
		if err := m.WriteRemoteFile(sessionID, backup, current); err != nil {
			return result, fmt.Errorf("backup before save failed: %w", err)
		}
		result.BackupPath = backup
	}
	// A large upload or snapshot may take seconds. Verify again immediately
	// before the rename, while the new bytes are still a temporary file.
	err = m.WriteRemoteFileChecked(sessionID, remotePath, data, func() error {
		latest, err := m.ReadRemoteFile(sessionID, remotePath, limit)
		if err != nil {
			return err
		}
		result.Version = document.Version(latest)
		if result.Version != originalVersion {
			result.Conflict = true
			return errors.New("remote document changed while saving")
		}
		return nil
	})
	if result.Conflict {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	result.Saved = true
	result.Version = document.Version(data)
	return result, nil
}
