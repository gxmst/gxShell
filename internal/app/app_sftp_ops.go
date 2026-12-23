package app

import (
	"context"
	"errors"
	"fmt"
	"path"
	"slices"
	"sort"
	"strings"
	"time"

	"gxShell/backend/logger"
	sftpmanager "gxShell/backend/sftp"
	"gxShell/backend/types"
)

const (
	remoteBackupLimit     = 20
	remoteArchiveTimeout  = 2 * time.Minute
	remoteArchiveMaxBytes = 64 * 1024
)

// WriteRemoteTextFileWithBackup behaves identically to WriteRemoteTextFile and
// optionally creates a timestamped sibling `.bak.<UTC>` copy of the previous
// remote bytes before overwriting. If creating the backup fails, the target
// file is left untouched.
func (a *App) WriteRemoteTextFileWithBackup(sessionID, remotePath, content, expectedVersion string, createBackup bool) (types.DocumentSaveResult, error) {
	remotePath = cleanRemoteMarkdownPath(remotePath)
	if !isRemoteSupportedTextPath(remotePath) {
		return types.DocumentSaveResult{}, fmt.Errorf("remote file is not a supported text file")
	}
	a.documentSaveMu.Lock()
	defer a.documentSaveMu.Unlock()
	audit := a.beginChangeAudit("document.save", remotePath, sessionID, nil)
	result, err := a.sftp.SaveText(sessionID, remotePath, content, expectedVersion, createBackup, maxTextFileSize)
	if !result.Conflict {
		audit.backupPath = result.BackupPath
		audit.finish(err, result.Saved, "")
	}
	return result, err
}

// ListRemoteBackups returns up to 20 sibling `.bak.*` snapshots for a remote
// text document, sorted newest-first.
func (a *App) ListRemoteBackups(sessionID, remotePath string) ([]types.RemoteFile, error) {
	remotePath = cleanRemoteMarkdownPath(remotePath)
	if !isRemoteSupportedTextPath(remotePath) {
		return nil, fmt.Errorf("remote file is not a supported text file")
	}
	dir := path.Dir(remotePath)
	prefix := path.Base(remotePath) + ".bak."
	entries, err := a.sftp.ListRemoteDir(sessionID, dir)
	if err != nil {
		return nil, err
	}
	backups := make([]types.RemoteFile, 0)
	for _, entry := range entries {
		if entry.IsDir {
			continue
		}
		if strings.HasPrefix(entry.Name, prefix) {
			backups = append(backups, entry)
		}
	}
	sort.Slice(backups, func(i, j int) bool {
		if !backups[i].ModTime.Equal(backups[j].ModTime) {
			return backups[i].ModTime.After(backups[j].ModTime)
		}
		return backups[i].Name > backups[j].Name
	})
	if len(backups) > remoteBackupLimit {
		backups = backups[:remoteBackupLimit]
	}
	return backups, nil
}

func validateSiblingBackupPath(remotePath, backupPath string) (string, string, error) {
	cleanTarget := cleanRemoteMarkdownPath(remotePath)
	if !isRemoteSupportedTextPath(cleanTarget) {
		return "", "", fmt.Errorf("remote file is not a supported text file")
	}
	cleanBackup := cleanRemoteMarkdownPath(backupPath)
	targetDir := path.Dir(cleanTarget)
	expectedPrefix := path.Base(cleanTarget) + ".bak."
	if path.Dir(cleanBackup) != targetDir || !strings.HasPrefix(path.Base(cleanBackup), expectedPrefix) {
		return "", "", errors.New("backup path must be a sibling .bak snapshot of the target file")
	}
	return cleanTarget, cleanBackup, nil
}

// ReadRemoteBackup loads a validated sibling `.bak.*` snapshot for diff preview.
func (a *App) ReadRemoteBackup(sessionID, remotePath, backupPath string) (types.DocumentContent, error) {
	_, cleanBackup, err := validateSiblingBackupPath(remotePath, backupPath)
	if err != nil {
		return types.DocumentContent{}, err
	}
	data, err := a.readRemoteDocumentFile(sessionID, cleanBackup)
	if err != nil {
		return types.DocumentContent{}, err
	}
	if err := validateTextDocument(data); err != nil {
		return types.DocumentContent{}, err
	}
	return types.DocumentContent{Content: string(data), Version: documentVersion(data)}, nil
}

// RestoreRemoteBackup copies a validated sibling `.bak.*` snapshot back over
// the target remote document and returns the restored content and version.
func (a *App) RestoreRemoteBackup(sessionID, remotePath, backupPath, expectedVersion, backupVersion string) (types.DocumentContent, error) {
	cleanTarget, cleanBackup, err := validateSiblingBackupPath(remotePath, backupPath)
	if err != nil {
		return types.DocumentContent{}, err
	}
	a.documentSaveMu.Lock()
	defer a.documentSaveMu.Unlock()

	current, err := a.readRemoteDocumentFile(sessionID, cleanTarget)
	if err != nil {
		return types.DocumentContent{}, err
	}
	if err := validateTextDocument(current); err != nil {
		return types.DocumentContent{}, err
	}
	currentVersion := documentVersion(current)
	if expectedVersion != currentVersion {
		return types.DocumentContent{Conflict: true, Version: currentVersion}, nil
	}

	data, err := a.readRemoteDocumentFile(sessionID, cleanBackup)
	if err != nil {
		return types.DocumentContent{}, err
	}
	if err := validateTextDocument(data); err != nil {
		return types.DocumentContent{}, err
	}
	if documentVersion(data) != backupVersion {
		return types.DocumentContent{Conflict: true, Version: currentVersion}, nil
	}
	// Reading the backup and uploading its bytes can both take time. Only
	// replace a target that still matches the version shown in the preview.
	audit := a.beginChangeAudit("document.restore", cleanTarget, sessionID, nil)
	audit.backupPath = cleanBackup
	write := a.remoteFileWriteFn
	if write == nil {
		write = a.sftp.WriteRemoteFileChecked
	}
	err = write(sessionID, cleanTarget, data, func() error {
		latest, err := a.readRemoteDocumentFile(sessionID, cleanTarget)
		if err != nil {
			return err
		}
		currentVersion = documentVersion(latest)
		if currentVersion != expectedVersion {
			return errors.New("remote document changed during restore")
		}
		return nil
	})
	if currentVersion != expectedVersion {
		return types.DocumentContent{Conflict: true, Version: currentVersion}, nil
	}
	if err != nil {
		audit.finish(err, false, "")
		return types.DocumentContent{}, err
	}
	audit.finish(nil, true, "")
	return types.DocumentContent{Content: string(data), Version: documentVersion(data)}, nil
}

func (a *App) readRemoteDocumentFile(sessionID, remotePath string) ([]byte, error) {
	if a.remoteFileReadFn != nil {
		return a.remoteFileReadFn(sessionID, remotePath, maxTextFileSize)
	}
	return a.sftp.ReadRemoteFile(sessionID, remotePath, maxTextFileSize)
}

func validateSingleRemoteSegment(name string) error {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\\x00") {
		return fmt.Errorf("invalid entry name %q", name)
	}
	return nil
}

func buildRemoteCompressCommand(baseDir string, names []string, archiveName string) (string, string, error) {
	cleanBase := cleanRemoteMarkdownPath(baseDir)
	if cleanBase == "" {
		cleanBase = "."
	}
	if len(names) == 0 {
		return "", "", errors.New("no entries selected to compress")
	}
	quotedNames := make([]string, 0, len(names))
	for _, name := range names {
		if err := validateSingleRemoteSegment(name); err != nil {
			return "", "", err
		}
		quotedNames = append(quotedNames, singleQuote(name))
	}
	archiveName = strings.TrimSpace(archiveName)
	if err := validateSingleRemoteSegment(archiveName); err != nil {
		return "", "", fmt.Errorf("invalid archive name: %w", err)
	}
	lower := strings.ToLower(archiveName)
	if !strings.HasSuffix(lower, ".tar.gz") && !strings.HasSuffix(lower, ".tgz") {
		archiveName += ".tar.gz"
	}
	if slices.Contains(names, archiveName) {
		return "", "", errors.New("archive name matches a selected source")
	}
	dest := path.Join(cleanBase, archiveName)
	cmd := fmt.Sprintf("tar -czf - -C %s -- %s", singleQuote(cleanBase), strings.Join(quotedNames, " "))
	return dest, cmd, nil
}

func buildRemoteExtractCommand(archivePath, targetDir string) (string, error) {
	cleanArchive := cleanRemoteMarkdownPath(archivePath)
	cleanTarget := cleanRemoteMarkdownPath(targetDir)
	if cleanArchive == "" || cleanArchive == "." {
		return "", errors.New("archive path is required")
	}
	if cleanTarget == "" || cleanTarget == "." {
		cleanTarget = path.Dir(cleanArchive)
	}
	lower := strings.ToLower(cleanArchive)
	switch {
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		return fmt.Sprintf("tar -xzf %s -C %s", singleQuote(cleanArchive), singleQuote(cleanTarget)), nil
	case strings.HasSuffix(lower, ".tar.bz2"), strings.HasSuffix(lower, ".tbz2"):
		return fmt.Sprintf("tar -xjf %s -C %s", singleQuote(cleanArchive), singleQuote(cleanTarget)), nil
	case strings.HasSuffix(lower, ".tar.xz"), strings.HasSuffix(lower, ".txz"):
		return fmt.Sprintf("tar -xJf %s -C %s", singleQuote(cleanArchive), singleQuote(cleanTarget)), nil
	case strings.HasSuffix(lower, ".tar"):
		return fmt.Sprintf("tar -xf %s -C %s", singleQuote(cleanArchive), singleQuote(cleanTarget)), nil
	case strings.HasSuffix(lower, ".zip"):
		return fmt.Sprintf("unzip -o %s -d %s", singleQuote(cleanArchive), singleQuote(cleanTarget)), nil
	default:
		return "", fmt.Errorf("unsupported archive format: %s", path.Base(cleanArchive))
	}
}

// CompressRemoteEntries creates a `.tar.gz` archive on the remote host from
// selected sibling entries inside baseDir.
func (a *App) CompressRemoteEntries(sessionID, baseDir string, names []string, archiveName string, overwrite bool) (string, error) {
	dest, cmd, err := buildRemoteCompressCommand(baseDir, names, archiveName)
	if err != nil {
		return "", err
	}
	exists, err := a.sftp.RemoteFileExists(sessionID, dest)
	if err != nil {
		return "", err
	}
	if exists && !overwrite {
		return "", fmt.Errorf("GX_ARCHIVE_EXISTS: %s", dest)
	}
	audit := a.beginChangeAudit("sftp.compress", dest, sessionID, logger.LogFields{"entries": len(names), "overwrite": overwrite})
	// Redirect tar's stdout to a fresh sibling. The destination is never
	// opened by tar, even when the user explicitly approved replacement.
	tmp := path.Join(path.Dir(dest), ".gxshell-"+types.NewID("archive")+".tmp")
	_, err = a.ssh.Exec(sessionID, "umask 077 && set -C && "+cmd+" > "+singleQuote(tmp), remoteArchiveTimeout)
	if err == nil {
		err = a.sftp.CommitRemoteArchive(sessionID, tmp, dest, overwrite)
	}
	if err != nil {
		_ = a.sftp.DeleteRemoteFile(sessionID, tmp)
		audit.finish(err, false, "")
		if sftpmanager.IsOverwriteRequired(err) {
			return "", fmt.Errorf("GX_ARCHIVE_EXISTS: %s", dest)
		}
		return "", err
	}
	audit.finish(nil, true, "")
	return dest, nil
}

// ExtractRemoteArchive extracts a `.tar.gz`, `.tgz`, `.tar.bz2`, `.tar.xz`,
// `.tar`, or `.zip` archive into targetDir on the remote host.
func (a *App) ExtractRemoteArchive(sessionID, archivePath, targetDir string) error {
	cmd, err := buildRemoteExtractCommand(archivePath, targetDir)
	if err != nil {
		return err
	}
	audit := a.beginChangeAudit("sftp.extract", archivePath, sessionID, nil)
	ctx, cancel := context.WithTimeout(context.Background(), remoteArchiveTimeout)
	defer cancel()
	res, err := a.ssh.ExecuteCommandResult(ctx, sessionID, cmd, remoteArchiveTimeout, remoteArchiveMaxBytes)
	if err != nil {
		audit.finish(err, false, "")
		return err
	}
	if res.Unverified() {
		audit.finish(nil, false, "remote exit status unknown")
		return errors.New("could not verify archive extraction")
	}
	if res.ExitCode != 0 {
		execErr := fmt.Errorf("extract failed (exit %d): %s", res.ExitCode, strings.TrimSpace(res.Stderr+res.Output))
		audit.finish(execErr, false, "")
		return execErr
	}
	audit.finish(nil, true, "")
	return nil
}
