package app

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"gxShell/backend/i18n"
	"gxShell/backend/secrets"
	"gxShell/backend/types"
	"gxShell/internal/desktop"
)

// Only the active document is normally checked. Keep one bounded metadata
// cache so polling a large file doesn't repeatedly load it into memory.
type markdownState struct {
	records secrets.LocalData
	saveMu  sync.RWMutex
	draftMu sync.Mutex
	mu      sync.Mutex
	file    os.FileInfo
	version string
	checked time.Time
}

// CreateMarkdownFile is for a new document or a copy of an open local draft.
// Only the native dialog supplies the destination. The original tab keeps its
// content, disk version and recovery record.
func (a *App) CreateMarkdownFile(ctx context.Context, content, copyOf, encoding string) (string, error) {
	lang := a.uiLanguage()
	title, name := i18n.Text(lang, "新建 Markdown 文档", "New Markdown document"), "Untitled.md"
	if copyOf != "" {
		root, abs, err := a.markdownRoot(copyOf)
		if err != nil {
			return "", err
		}
		// A copy uses the editor's loaded encoding even if the original was
		// replaced or deleted. Older callers can still use the disk signature.
		if encoding == "" {
			file, _, openErr := openRegularDocument(root, filepath.Base(abs))
			if openErr != nil {
				root.Close()
				return "", openErr
			}
			var signature [2]byte
			n, readErr := io.ReadFull(file, signature[:])
			file.Close()
			if readErr != nil && readErr != io.EOF && readErr != io.ErrUnexpectedEOF {
				root.Close()
				return "", readErr
			}
			encoding = markdownEncoding(signature[:n])
		}
		root.Close()
		title = i18n.Text(lang, "保存 Markdown 副本", "Save Markdown copy")
		name = strings.TrimSuffix(filepath.Base(abs), filepath.Ext(abs)) + " - Copy.md"
	}
	a.nativeDialogMu.Lock()
	defer a.nativeDialogMu.Unlock()
	path, err := desktop.SaveFileDialog(desktop.CallerContext(ctx, a.ctx.Get()), desktop.SaveDialogOptions{
		Title: title, DefaultFilename: name,
		Filters: []desktop.FileFilter{{DisplayName: "Markdown", Pattern: "*.md;*.markdown"}},
	})
	if err != nil || path == "" {
		return "", err
	}
	return a.createEncodedMarkdownAt(path, content, encoding)
}

func (a *App) createMarkdownFileAt(path, content string) (string, error) {
	return a.createEncodedMarkdownAt(path, content, "")
}

func (a *App) createEncodedMarkdownAt(path, content, encoding string) (string, error) {
	if filepath.Ext(path) == "" {
		path += ".md"
	}
	if !isMarkdownPath(path) || strings.Contains(filepath.Base(path), ":") {
		return "", fmt.Errorf("%s", i18n.Text(a.uiLanguage(), "请选择 .md 或 .markdown 文件。", "Choose a .md or .markdown file."))
	}
	data, err := newMarkdownBytes(content, encoding)
	if err != nil {
		return "", err
	}
	root, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		return "", err
	}
	defer root.Close()
	dir, err := root.Stat(".")
	if err != nil {
		return "", err
	}
	if err := writeNewMarkdownFile(root, filepath.Base(path), data); err != nil {
		if os.IsExist(err) {
			return "", fmt.Errorf("%s", i18n.Text(a.uiLanguage(), "文件已存在，请选择新的文件名。", "File already exists. Choose a new name."))
		}
		return "", err
	}
	return a.allowFileInDirectory(path, dir), nil
}

// RecreateMarkdownFile handles explicit confirmation of a missing file. The
// empty conflict version cannot be used with WriteLocalFile because that API
// accepts an empty expected version as an unconditional overwrite. Create the
// name exclusively so a file that reappeared gets a new comparison instead.
func (a *App) RecreateMarkdownFile(path, content, encoding string) (types.DocumentSaveResult, error) {
	a.markdown.saveMu.Lock()
	defer a.markdown.saveMu.Unlock()
	root, abs, err := a.markdownRoot(path)
	if err != nil {
		return types.DocumentSaveResult{}, err
	}
	defer root.Close()
	data, err := newMarkdownBytes(content, encoding)
	if err != nil {
		return types.DocumentSaveResult{}, err
	}
	if err := writeNewMarkdownFile(root, filepath.Base(abs), data); err != nil {
		if !os.IsExist(err) {
			return types.DocumentSaveResult{}, err
		}
		disk, err := a.ReadLocalFile(abs)
		if err != nil {
			return types.DocumentSaveResult{}, err
		}
		return types.DocumentSaveResult{Conflict: true, Version: disk.Version}, nil
	}
	return types.DocumentSaveResult{Saved: true, Version: documentVersion(data)}, nil
}

func (a *App) markdownRoot(path string) (*os.Root, string, error) {
	abs, err := filepath.Abs(path)
	if err != nil || !isMarkdownPath(abs) {
		return nil, "", fmt.Errorf("invalid Markdown path")
	}
	root, err := a.allowedFiles.openRoot(abs)
	return root, abs, err
}

// CheckLocalFileVersion never sends the document body over the bridge. Small
// files are hashed even when a tool preserved the file size and timestamp.
// A save always verifies the full version independently of this display cache.
func (a *App) CheckLocalFileVersion(path, knownVersion string) (bool, error) {
	root, abs, err := a.markdownRoot(path)
	if err != nil {
		return false, err
	}
	defer root.Close()
	file, info, err := openRegularDocument(root, filepath.Base(abs))
	if err != nil {
		return false, err
	}
	defer file.Close()
	if info.Size() > maxTextFileSize {
		return false, fmt.Errorf("document too large")
	}
	cache := &a.markdown
	large := info.Size() > 256*1024
	if large {
		cache.mu.Lock()
		cached, version, checked := cache.file, cache.version, cache.checked
		cache.mu.Unlock()
		if cached != nil && time.Since(checked) < 30*time.Second && os.SameFile(cached, info) &&
			info.Size() == cached.Size() && info.ModTime().Equal(cached.ModTime()) {
			return version != knownVersion, nil
		}
	}
	hash := sha256.New()
	if n, err := io.Copy(hash, io.LimitReader(file, maxTextFileSize+1)); err != nil || n != info.Size() {
		return false, fmt.Errorf("could not read a consistent document version")
	}
	version := hex.EncodeToString(hash.Sum(nil))
	if large {
		cache.mu.Lock()
		cache.file, cache.version, cache.checked = info, version, time.Now()
		cache.mu.Unlock()
	}
	return version != knownVersion, nil
}

// SaveMarkdownImage accepts raster images only. The backend picks the name and
// writes exclusively in a real assets directory below the open document.
func (a *App) SaveMarkdownImage(path, mime, encoded string) (string, error) {
	root, abs, err := a.markdownRoot(path)
	if err != nil {
		return "", err
	}
	defer root.Close()
	doc, _, err := openRegularDocument(root, filepath.Base(abs))
	if err != nil {
		return "", err
	}
	doc.Close()
	ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}[mime]
	if ext == "" || len(encoded) > base64.StdEncoding.EncodedLen(maxMarkdownResourceSize) {
		return "", fmt.Errorf("unsupported or oversized image")
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(data) > maxMarkdownResourceSize || http.DetectContentType(data) != mime {
		return "", fmt.Errorf("invalid image data")
	}
	const dir = "assets"
	assets, err := markdownDirectory(root, dir, true)
	if err != nil {
		return "", err
	}
	defer assets.Close()
	name := types.NewID("image") + ext
	if err := writeNewMarkdownFile(assets, name, data); err != nil {
		return "", err
	}
	return dir + "/" + name, nil
}

func writeNewMarkdownFile(root *os.Root, name string, data []byte) error {
	file, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	if _, err = file.Write(data); err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = root.Remove(name)
	}
	return err
}
