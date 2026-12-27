package app

import (
	"encoding/hex"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"

	"gxShell/backend/logger"
	sftpmanager "gxShell/backend/sftp"
	"gxShell/backend/types"
)

// Preview and apply each get a private copy. The digest covers the exact input
// to tar/unzip, even if another program replaces the original while it runs.
func buildRemoteMergeCommand(archive, work string) (string, error) {
	extract, err := remoteArchiveExtractor(archive)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf(`%s
cp -- "$archive" "$work/source" || exit 1
archive="$work/source"
if command -v sha256sum >/dev/null 2>&1; then
    digest=$(sha256sum < "$archive") || exit 1
elif command -v shasum >/dev/null 2>&1; then
    digest=$(shasum -a 256 < "$archive") || exit 1
else
    digest=$(sha256 -q < "$archive") || exit 1
fi
{
%s
} >/dev/null || exit 1
set -- $digest
printf '%%s\n' "$1" || exit 1
trap - EXIT`, prepareArchiveWorkspace(archive, work), extract), nil
}

// Keep the staging path private to this call. Neither a cancelled dialog nor
// a window closing between preview and apply retains a tree on the server.
func (a *App) withStagedArchive(sessionID, archive string, use func(stage, digest string) error) error {
	work := path.Join(path.Dir(archive), ".gxshell-"+types.NewID("extract")+".tmp")
	cmd, err := buildRemoteMergeCommand(archive, work)
	if err != nil {
		return err
	}
	out, err := a.ssh.Exec(sessionID, cmd, remoteArchiveTimeout)
	if err != nil {
		return fmt.Errorf("prepare archive: %w", err)
	}
	defer func() {
		cleanup := "work=" + singleQuote(work) + "\n" + removeArchiveWorkspace
		_, cleanupErr := a.ssh.Exec(sessionID, cleanup, 30*time.Second)
		if cleanupErr != nil && a.log != nil {
			a.log.Error("clean up archive workspace: " + cleanupErr.Error())
		}
	}()
	digest := strings.TrimSpace(out)
	if decoded, err := hex.DecodeString(digest); err != nil || len(decoded) != 32 {
		return errors.New("could not verify archive contents")
	}
	return use(path.Join(work, "files"), digest)
}

func (a *App) PreviewRemoteArchiveMerge(sessionID, archivePath string) (sftpmanager.ArchiveMergePreview, error) {
	var preview sftpmanager.ArchiveMergePreview
	archive := path.Clean(archivePath)
	err := a.withStagedArchive(sessionID, archive, func(stage, digest string) error {
		var err error
		preview, err = a.sftp.PreviewArchiveMerge(sessionID, archive, stage, digest)
		return err
	})
	return preview, err
}

func (a *App) ApplyRemoteArchiveMerge(sessionID, archivePath, version string, choices []sftpmanager.ArchiveMergeChoice) (sftpmanager.ArchiveMergeResult, error) {
	var result sftpmanager.ArchiveMergeResult
	archive := path.Clean(archivePath)
	audit := a.beginChangeAudit("sftp.extract", archive, sessionID, logger.LogFields{"destination": path.Dir(archive), "merge": true})
	err := a.withStagedArchive(sessionID, archive, func(stage, digest string) error {
		var err error
		result, err = a.sftp.ApplyArchiveMerge(sessionID, archive, stage, digest, version, choices)
		return err
	})
	// Wails drops the result on a rejected call. Keep the partial counts and
	// error details visible so the user knows which merge needs a fresh preview.
	if err != nil && result.Failed == 0 {
		audit.finish(err, false, "")
		return result, err
	}
	summary := fmt.Sprintf("written=%d skipped=%d failed=%d", result.Written, result.Skipped, result.Failed)
	if err == nil && result.Failed > 0 {
		err = errors.New(result.Errors[0])
	}
	audit.finish(err, err == nil, summary)
	return result, nil
}
