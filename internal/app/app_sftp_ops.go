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
	extractConflictExit   = 73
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

func remoteArchiveExtractor(archivePath string) (string, error) {
	// SFTP paths use forward slashes. Backslashes can be part of a filename.
	cleanArchive := path.Clean(archivePath)
	if cleanArchive == "." || cleanArchive == "/" || strings.ContainsRune(cleanArchive, 0) {
		return "", errors.New("archive path is required")
	}
	lower := strings.ToLower(cleanArchive)
	var extract string
	// Feed tar via stdin so colons in the basename stay literal too.
	switch {
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		extract = `tar -kxzf - -C "$stage" <"$archive"`
	case strings.HasSuffix(lower, ".tar.bz2"), strings.HasSuffix(lower, ".tbz2"):
		extract = `tar -kxjf - -C "$stage" <"$archive"`
	case strings.HasSuffix(lower, ".tar.xz"), strings.HasSuffix(lower, ".txz"):
		extract = `tar -kxJf - -C "$stage" <"$archive"`
	case strings.HasSuffix(lower, ".tar"):
		extract = `tar -kxf - -C "$stage" <"$archive"`
	case strings.HasSuffix(lower, ".zip"):
		// Info-ZIP expands wildcards in its archive argument and tries an
		// extra .zip suffix for missing files. Give it a literal, private name
		// outside the extracted tree, even when parent paths contain brackets.
		// With -n, Info-ZIP silently skips duplicate entries and exits 0.
		// Decline every prompt via EOF so a partial archive fails instead.
		extract = `case "$archive" in /*) ;; *) archive=$PWD/$archive ;; esac
ln -s -- "$archive" "$work/input.zip" || exit 1
(CDPATH= cd -- "$work" && UNZIP= UNZIPOPT= unzip -q input.zip -d files </dev/null)`
	default:
		return "", fmt.Errorf("unsupported archive format: %s", path.Base(cleanArchive))
	}
	return extract, nil
}

// Tar and unzip can restore read-only directories. On failure, grant the
// owner access to directories in the private tree only. Keep find's default
// physical traversal so links (including input.zip) are never followed.
const removeArchiveWorkspace = `rm -rf -- "$work" 2>/dev/null || {
    case "$work" in /*) ;; *) work="./$work" ;; esac
    find "$work" -type d -exec chmod u+rwx -- {} \; 2>/dev/null
    rm -rf -- "$work"
}`

// The trap belongs only to a workspace created successfully by this call.
func prepareArchiveWorkspace(archive, work string) string {
	return fmt.Sprintf(`archive=%s
work=%s
stage="$work/files"
[ -f "$archive" ] || { echo "selected archive is no longer available" >&2; exit 1; }
umask 077
mkdir -- "$work" || exit 1
trap %s EXIT
trap 'exit 1' HUP INT TERM
mkdir -- "$stage" || exit 1`, singleQuote(archive), singleQuote(work), singleQuote(removeArchiveWorkspace))
}

func buildRemoteExtractCommand(archivePath, targetDir string) (string, error) {
	cleanArchive := path.Clean(archivePath)
	cleanTarget := path.Clean(targetDir)
	if cleanTarget == "." || cleanTarget == "/" || cleanTarget == ".." || cleanTarget == cleanArchive {
		return "", extractTargetExists(cleanTarget)
	}
	extract, err := remoteArchiveExtractor(cleanArchive)
	if err != nil {
		return "", err
	}
	// Publish a completed sibling directory only. mv -n may exit successfully
	// after skipping an existing target; -T also prevents nesting inside it.
	work := path.Join(path.Dir(cleanTarget), ".gxshell-"+types.NewID("extract")+".tmp")
	return fmt.Sprintf(`target=%s
check_target() {
    if [ -e "$target" ] || [ -L "$target" ]; then exit %d; fi
}
check_target
%s
%s || exit 1
mv -nT -- "$stage" "$target" || { check_target; exit 1; }
if [ -d "$stage" ]; then check_target; exit 1; fi
[ -d "$target" ] && [ ! -L "$target" ] || { echo "could not verify extracted directory" >&2; exit 1; }
exit 0`, singleQuote(cleanTarget), extractConflictExit, prepareArchiveWorkspace(cleanArchive, work), extract), nil
}

func extractTargetExists(target string) error {
	return fmt.Errorf("GX_EXTRACT_EXISTS: choose a new directory, destination already exists: %s", target)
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

// ExtractRemoteArchive publishes a tar or zip archive in a new remote
// directory. Existing files and directories are never merged or replaced.
func (a *App) ExtractRemoteArchive(sessionID, archivePath, targetDir string) error {
	cmd, err := buildRemoteExtractCommand(archivePath, targetDir)
	if err != nil {
		return err
	}
	audit := a.beginChangeAudit("sftp.extract", archivePath, sessionID, logger.LogFields{"destination": targetDir})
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
	if res.ExitCode == extractConflictExit {
		err = extractTargetExists(targetDir)
		audit.finish(err, false, "")
		return err
	}
	if res.ExitCode != 0 {
		execErr := fmt.Errorf("extract failed (exit %d): %s", res.ExitCode, strings.TrimSpace(res.Stderr+res.Output))
		audit.finish(execErr, false, "")
		return execErr
	}
	audit.finish(nil, true, "")
	return nil
}
