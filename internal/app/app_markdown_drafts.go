package app

import (
	"bytes"
	"context"
	"encoding/hex"
	"fmt"
	"os"
	"strings"

	"gxShell/backend/types"
)

// Never create private storage as a side effect of opening a document. Keep
// directory handles anchored if a directory or junction is replaced mid-read.
func markdownDirectory(parent *os.Root, name string, create bool) (*os.Root, error) {
	if create {
		if err := parent.Mkdir(name, 0700); err != nil && !os.IsExist(err) {
			return nil, err
		}
	}
	info, err := parent.Lstat(name)
	if !create && os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("invalid Markdown directory")
	}
	root, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	if actual, err := root.Stat("."); err != nil || !os.SameFile(info, actual) {
		root.Close()
		return nil, fmt.Errorf("Markdown directory changed")
	}
	return root, nil
}

func (a *App) markdownDataRoot(name string, create bool) (*os.Root, error) {
	if a.store == nil || a.store.DataDir() == "" {
		return nil, fmt.Errorf("no local Markdown directory available")
	}
	data, err := os.OpenRoot(a.store.DataDir())
	if err != nil {
		return nil, err
	}
	defer data.Close()
	return markdownDirectory(data, name, create)
}

func (a *App) localMarkdownKey(path string) (string, error) {
	doc, abs, err := a.markdownRoot(path)
	if err != nil {
		return "", err
	}
	doc.Close()
	return documentVersion([]byte(allowedFileKey(abs))), nil
}

// The native window name already binds endpoint, account, jump route,
// terminal instance and remote path. It outlives a disconnected transport.
// No renderer-supplied path, profile or session can address another draft.
func remoteDraftKey(ctx context.Context) (string, error) {
	win := callerWindow(ctx)
	if win == nil {
		return "", fmt.Errorf("remote document window required")
	}
	key, ok := strings.CutPrefix(win.Name(), "document-")
	if !ok || !validDraftVersion(key) {
		return "", fmt.Errorf("remote document window required")
	}
	return "remote-" + key, nil
}

func validDraftVersion(version string) bool {
	if len(version) != 64 {
		return false
	}
	_, err := hex.DecodeString(version)
	return err == nil
}

// SaveMarkdownDraft keeps the original disk version alongside the unsaved
// bytes so restoring a draft can never bypass the normal save conflict check.
func (a *App) SaveMarkdownDraft(path, content, version string) error {
	key, err := a.localMarkdownKey(path)
	if err != nil {
		return err
	}
	return a.saveDraft(key, content, version)
}

func (a *App) SaveRemoteMarkdownDraft(ctx context.Context, content, version string) error {
	key, err := remoteDraftKey(ctx)
	if err != nil {
		return err
	}
	return a.saveDraft(key, content, version)
}

func (a *App) saveDraft(key, content, version string) error {
	a.markdown.draftMu.Lock()
	defer a.markdown.draftMu.Unlock()
	if !validDraftVersion(version) || len(content) > maxTextFileSize {
		return fmt.Errorf("invalid draft version or size")
	}
	if err := validateTextDocument([]byte(content)); err != nil {
		return err
	}
	name := key + ".draft"
	root, err := a.markdownDataRoot("markdown-drafts", true)
	if err != nil {
		return err
	}
	defer root.Close()
	record, err := a.markdown.records.Protect(a.store.DataDir(), []byte(name+"\n"+version+"\n"+content))
	if err != nil {
		return err
	}
	tmp := types.NewID("draft") + ".tmp"
	if err := writeNewMarkdownFile(root, tmp, record); err != nil {
		return err
	}
	if err := replaceDocumentFile(root, tmp, name); err != nil {
		_ = root.Remove(tmp)
		return err
	}
	return nil
}

func (a *App) ReadMarkdownDraft(path string) (*types.DocumentContent, error) {
	key, err := a.localMarkdownKey(path)
	if err != nil {
		return nil, err
	}
	return a.readDraft(key)
}

func (a *App) ReadRemoteMarkdownDraft(ctx context.Context) (*types.DocumentContent, error) {
	key, err := remoteDraftKey(ctx)
	if err != nil {
		return nil, err
	}
	return a.readDraft(key)
}

func (a *App) readDraft(draftKey string) (*types.DocumentContent, error) {
	a.markdown.draftMu.Lock()
	defer a.markdown.draftMu.Unlock()
	name := draftKey + ".draft"
	root, err := a.markdownDataRoot("markdown-drafts", false)
	if err != nil || root == nil {
		return nil, err
	}
	defer root.Close()
	record, _, err := readRegularDocument(root, name, maxTextFileSize+64*1024)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	data, err := a.markdown.records.Unprotect(a.store.DataDir(), record)
	if err != nil {
		return nil, err
	}
	key, rest, _ := bytes.Cut(data, []byte{'\n'})
	version, content, ok := bytes.Cut(rest, []byte{'\n'})
	if !ok || string(key) != name || !validDraftVersion(string(version)) || len(content) > maxTextFileSize {
		return nil, fmt.Errorf("invalid recovery draft")
	}
	if err := validateTextDocument(content); err != nil {
		return nil, err
	}
	return &types.DocumentContent{Content: string(content), Version: string(version)}, nil
}

func (a *App) DeleteMarkdownDraft(path string) error {
	key, err := a.localMarkdownKey(path)
	if err != nil {
		return err
	}
	return a.deleteDraft(key)
}

func (a *App) DeleteRemoteMarkdownDraft(ctx context.Context) error {
	key, err := remoteDraftKey(ctx)
	if err != nil {
		return err
	}
	return a.deleteDraft(key)
}

func (a *App) deleteDraft(key string) error {
	a.markdown.draftMu.Lock()
	defer a.markdown.draftMu.Unlock()
	name := key + ".draft"
	root, err := a.markdownDataRoot("markdown-drafts", false)
	if err != nil || root == nil {
		return err
	}
	defer root.Close()
	if err := root.Remove(name); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}
