package app

import (
	"context"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"

	sftpmanager "gxShell/backend/sftp"
	"gxShell/backend/types"

	runtime "gxShell/internal/desktop"
)

func (a *App) GetTransferSnapshot() sftpmanager.TransferSnapshot {
	return a.sftp.TransferSnapshot()
}

func (a *App) SetTransferSpeedLimit(bytesPerSecond int64) error {
	return a.sftp.SetTransferSpeedLimit(bytesPerSecond)
}

func (a *App) ClearTransferHistory(sessionID string) {
	a.sftp.ClearTransferHistory(sessionID)
}

func (a *App) ClearTransferHistoryIfCurrent(sessionID, runtimeID string, revisions []uint64) bool {
	return a.sftp.ClearTransferHistoryIfCurrent(sessionID, runtimeID, revisions)
}

func (a *App) RetryTransfer(jobID, sessionID string, explicitTarget bool, overwriteVersion string) (sftpmanager.TransferRetryResult, error) {
	return a.sftp.RetryTransfer(jobID, sessionID, explicitTarget, overwriteVersion)
}

func (a *App) TransferPlannedFile(sessionID string, plan sftpmanager.PlannedFileTransfer) error {
	return a.sftp.TransferPlannedFile(sessionID, plan)
}

type SftpTextDigests struct {
	Local  string `json:"local"`
	Remote string `json:"remote"`
}

// CompareSftpTextFiles returns only the two versions needed by the transfer
// plan. Browsing a directory never grants the editor access to its files.
func (a *App) CompareSftpTextFiles(sessionID, localDir, remoteDir, name string, size int64) (SftpTextDigests, error) {
	if sessionID == "" || localDir == "" || remoteDir == "" || validateSingleRemoteSegment(name) != nil ||
		!filepath.IsLocal(name) || !isSupportedTextName(name) || size < 0 || size > maxTextFileSize {
		return SftpTextDigests{}, fmt.Errorf("invalid text file comparison")
	}
	root, err := os.OpenRoot(localDir)
	if err != nil {
		return SftpTextDigests{}, err
	}
	defer root.Close()
	local, _, err := readRegularDocument(root, name, size)
	if err != nil {
		return SftpTextDigests{}, err
	}
	if int64(len(local)) != size {
		return SftpTextDigests{}, fmt.Errorf("local file size changed")
	}
	if err := validateTextDocument(local); err != nil {
		return SftpTextDigests{}, err
	}
	localDigest := documentVersion(local)
	remote, err := a.readRemoteDocumentFile(sessionID, path.Join(remoteDir, name))
	if err != nil {
		return SftpTextDigests{}, err
	}
	if int64(len(remote)) != size {
		return SftpTextDigests{}, fmt.Errorf("remote file size changed")
	}
	if err := validateTextDocument(remote); err != nil {
		return SftpTextDigests{}, err
	}
	return SftpTextDigests{Local: localDigest, Remote: documentVersion(remote)}, nil
}

// ListRemoteDir lists files in a remote directory via SFTP.
func (a *App) ListRemoteDir(sessionID string, remotePath string) ([]types.RemoteFile, error) {
	return a.sftp.ListRemoteDir(sessionID, remotePath)
}

// UploadFile uploads a local file to the remote server via SFTP.
func (a *App) UploadFile(sessionID, localPath, remotePath string) error {
	return a.sftp.UploadFile(sessionID, localPath, remotePath)
}

// UploadFileWithPolicy applies the overwrite decision at final promotion so a
// destination created after the UI listing cannot be replaced accidentally.
func (a *App) UploadFileWithPolicy(sessionID, localPath, remotePath string, overwrite bool) error {
	return a.sftp.UploadFileWithPolicy(sessionID, localPath, remotePath, overwrite)
}

// DownloadFile downloads a remote file to the local filesystem via SFTP.
func (a *App) DownloadFile(sessionID, remotePath, localPath string) error {
	return a.sftp.DownloadFile(sessionID, remotePath, localPath)
}

// DownloadFileWithPolicy applies the overwrite decision at final promotion.
func (a *App) DownloadFileWithPolicy(sessionID, remotePath, localPath string, overwrite bool) error {
	return a.sftp.DownloadFileWithPolicy(sessionID, remotePath, localPath, overwrite)
}

// ReadRemoteTextFile reads a remote text file through the active SFTP session.
// It is intentionally extension-limited and size-limited for viewer use, and it
// returns the version the editor must send back when saving.
func (a *App) ReadRemoteTextFile(sessionID, remotePath string) (types.DocumentContent, error) {
	remotePath = cleanRemoteMarkdownPath(remotePath)
	if !isRemoteSupportedTextPath(remotePath) {
		return types.DocumentContent{}, fmt.Errorf("remote file is not a supported text file")
	}
	data, err := a.sftp.ReadRemoteFile(sessionID, remotePath, maxTextFileSize)
	if err != nil {
		return types.DocumentContent{}, err
	}
	if err := validateTextDocument(data); err != nil {
		return types.DocumentContent{}, err
	}
	return types.DocumentContent{Content: string(data), Version: documentVersion(data)}, nil
}

// WriteRemoteTextFile writes edited text content back to the remote server.
// Unsupported paths and oversized content are rejected.
//
// expectedVersion is the version ReadRemoteTextFile returned. When the file on
// disk no longer matches it, nothing is written and the result reports a
// conflict, so a tab left open while certbot or ansible rewrote the file cannot
// silently discard that work. An empty expectedVersion writes unconditionally,
// which is what the overwrite branch of the conflict dialog sends.
func (a *App) WriteRemoteTextFile(sessionID, remotePath, content, expectedVersion string) (types.DocumentSaveResult, error) {
	return a.WriteRemoteTextFileWithBackup(sessionID, remotePath, content, expectedVersion, false)
}

// ListRemoteTextFilesInDir lists supported document siblings for a remote
// document. The historical method name is kept for binding compatibility.
func (a *App) ListRemoteTextFilesInDir(sessionID, remotePath string) ([]string, error) {
	remotePath = cleanRemoteMarkdownPath(remotePath)
	if !isRemoteSupportedDocumentPath(remotePath) {
		return nil, fmt.Errorf("remote file is not a supported document")
	}
	dir := path.Dir(remotePath)
	files, err := a.sftp.ListRemoteDir(sessionID, dir)
	if err != nil {
		return nil, err
	}
	result := make([]string, 0)
	for _, file := range files {
		if !file.IsDir && isRemoteSupportedDocumentPath(file.Name) {
			result = append(result, path.Join(dir, file.Name))
		}
	}
	return result, nil
}

// ListRemoteMarkdownFilesInDir is kept for older frontend builds and preserves
// the original Markdown-only sibling list.
func (a *App) ListRemoteMarkdownFilesInDir(sessionID, remotePath string) ([]string, error) {
	remotePath = cleanRemoteMarkdownPath(remotePath)
	if !isRemoteMarkdownPath(remotePath) {
		return nil, fmt.Errorf("remote file is not a Markdown file")
	}
	dir := path.Dir(remotePath)
	files, err := a.sftp.ListRemoteDir(sessionID, dir)
	if err != nil {
		return nil, err
	}
	result := make([]string, 0)
	for _, file := range files {
		if !file.IsDir && isRemoteMarkdownPath(file.Name) {
			result = append(result, path.Join(dir, file.Name))
		}
	}
	return result, nil
}

// ResolveRemoteMarkdownLink resolves a relative .md link from a remote Markdown
// file. It mirrors local link behavior but returns a remote POSIX path.
func (a *App) ResolveRemoteMarkdownLink(markdownPath string, href string) (string, error) {
	return resolveRemoteMarkdownRelativePath(markdownPath, href, isRemoteSupportedTextPath)
}

// ReadRemoteMarkdownResourceDataURL resolves a relative image from a remote
// Markdown file and returns it as a data URL for preview rendering.
func (a *App) ReadRemoteMarkdownResourceDataURL(sessionID, markdownPath, href string) (string, error) {
	target, err := resolveRemoteMarkdownRelativePath(markdownPath, href, func(p string) bool { return supportedMarkdownImageExts()[strings.ToLower(path.Ext(p))] })
	if err != nil {
		return "", err
	}
	data, err := a.sftp.ReadRemoteFile(sessionID, target, maxMarkdownResourceSize)
	if err != nil {
		return "", err
	}
	return markdownDataURL(target, data), nil
}

// DownloadFolder downloads a remote directory recursively via SFTP. The result
// reports the entries the download deliberately left behind, so a partial tree
// is never presented as a complete one.
func (a *App) DownloadFolder(sessionID, remotePath, localDir string) (types.FolderDownloadResult, error) {
	return a.sftp.DownloadFolder(sessionID, remotePath, localDir)
}

// CancelTransfer requests cancellation of an active upload or download. The
// transfer's terminal event remains authoritative; false means the job already
// completed or the id was unknown.
func (a *App) CancelTransfer(jobID string) bool {
	return a.sftp.CancelTransfer(jobID)
}

// PauseTransfer pauses an active upload or download at its next I/O boundary.
// The partial file remains available for ResumeTransfer or a later retry.
func (a *App) PauseTransfer(jobID string) bool {
	return a.sftp.PauseTransfer(jobID)
}

// ResumeTransfer continues a transfer previously paused with PauseTransfer.
func (a *App) ResumeTransfer(jobID string) bool {
	return a.sftp.ResumeTransfer(jobID)
}

// DeleteRemoteFile deletes a file or directory on the remote server via SFTP.
func (a *App) DeleteRemoteFile(sessionID, remotePath string) error {
	return a.sftp.DeleteRemoteFile(sessionID, remotePath)
}

// RenameRemoteFile renames or moves a remote file via SFTP.
func (a *App) RenameRemoteFile(sessionID, oldPath, newPath string) error {
	return a.sftp.RenameRemoteFile(sessionID, oldPath, newPath)
}

// CreateRemoteDir creates a directory on the remote server via SFTP.
func (a *App) CreateRemoteDir(sessionID, remotePath string) error {
	return a.sftp.CreateRemoteDir(sessionID, remotePath)
}

// SelectUploadFile opens a file dialog to select a file for upload.
func (a *App) SelectUploadFile(ctx context.Context) (string, error) {
	return runtime.OpenFileDialog(runtime.CallerContext(ctx, a.ctx.Get()), runtime.OpenDialogOptions{
		Title: "Select file to upload",
	})
}

// SelectDownloadPath opens a save dialog to choose where to save a downloaded file.
func (a *App) SelectDownloadPath(ctx context.Context, defaultName string) (string, error) {
	return runtime.SaveFileDialog(runtime.CallerContext(ctx, a.ctx.Get()), runtime.SaveDialogOptions{
		Title:           "Save downloaded file",
		DefaultFilename: filepath.Base(defaultName),
	})
}

func resolveRemoteMarkdownRelativePath(markdownPath string, href string, isAllowed func(string) bool) (string, error) {
	base := cleanRemoteMarkdownPath(markdownPath)
	if !isRemoteMarkdownPath(base) {
		return "", fmt.Errorf("base file is not a Markdown file")
	}
	hrefPath, err := cleanMarkdownRelativeHref(href)
	if err != nil {
		return "", err
	}
	if strings.HasPrefix(hrefPath, "/") {
		return "", fmt.Errorf("only relative paths are supported")
	}
	rel := path.Clean(hrefPath)
	if rel == "." || rel == "" || rel == ".." || strings.HasPrefix(rel, "../") {
		return "", fmt.Errorf("path must stay inside the Markdown folder")
	}
	if !isAllowed(rel) {
		return "", fmt.Errorf("unsupported linked file type")
	}
	baseDir := path.Dir(base)
	target := path.Clean(path.Join(baseDir, rel))
	if baseDir == "." {
		return target, nil
	}
	prefix := baseDir
	if prefix != "/" {
		prefix += "/"
	}
	if target != baseDir && !strings.HasPrefix(target, prefix) {
		return "", fmt.Errorf("path must stay inside the Markdown folder")
	}
	return target, nil
}

func cleanRemoteMarkdownPath(p string) string {
	cleaned := path.Clean(strings.ReplaceAll(p, "\\", "/"))
	if cleaned == "." || cleaned == "" {
		return "."
	}
	return cleaned
}

func isRemoteMarkdownPath(p string) bool {
	ext := strings.ToLower(path.Ext(p))
	return ext == ".md" || ext == ".markdown"
}

func isRemoteSupportedTextPath(p string) bool {
	return isSupportedTextName(path.Base(p))
}

func isRemoteSupportedDocumentPath(p string) bool {
	return isRemoteSupportedTextPath(p) || strings.EqualFold(path.Ext(p), ".pdf")
}
