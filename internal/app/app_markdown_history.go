package app

import (
	"bytes"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strconv"
	"time"

	"gxShell/backend/types"
)

const (
	maxMarkdownRevisions    = 30
	maxMarkdownHistoryBytes = 64 << 20
)

// The path hash is also bound inside each protected record. Never accept a
// path from a history selection or rotate unrelated files in this directory.
var revisionName = regexp.MustCompile("^[0-9]{19}-[0-9a-f]{64}\\.rev$")

type MarkdownRevision struct {
	ID      string    `json:"id"`
	SavedAt time.Time `json:"savedAt"`
	Size    int64     `json:"size"`
}

func (a *App) markdownHistoryRoot(key string, create bool) (*os.Root, error) {
	history, err := a.markdownDataRoot("markdown-history", create)
	if err != nil || history == nil {
		return nil, err
	}
	defer history.Close()
	return markdownDirectory(history, key, create)
}

func listMarkdownRevisions(root *os.Root) ([]MarkdownRevision, error) {
	dir, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	items := make([]MarkdownRevision, 0, len(entries))
	for _, entry := range entries {
		id := entry.Name()
		if !entry.Type().IsRegular() || !revisionName.MatchString(id) {
			continue
		}
		stamp, err := strconv.ParseInt(id[:19], 10, 64)
		if err != nil {
			continue
		}
		info, err := entry.Info()
		if err == nil && info.Mode().IsRegular() {
			items = append(items, MarkdownRevision{ID: id, SavedAt: time.Unix(0, stamp).UTC(), Size: info.Size()})
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].ID > items[j].ID })
	return items, nil
}

// Called only after promotion of a changed document, while local writes are
// serialized. Failure here must never cause a second write of the document.
func (a *App) rememberMarkdownVersion(abs string, version string, data []byte) error {
	key := documentVersion([]byte(allowedFileKey(abs)))
	root, err := a.markdownHistoryRoot(key, true)
	if err != nil {
		return err
	}
	defer root.Close()
	items, err := listMarkdownRevisions(root)
	if err != nil {
		return err
	}
	stamp := time.Now().UnixNano()
	if len(items) > 0 && stamp <= items[0].SavedAt.UnixNano() {
		stamp = items[0].SavedAt.UnixNano() + 1
		if stamp <= 0 {
			return fmt.Errorf("invalid Markdown history timestamp")
		}
	}
	id := fmt.Sprintf("%019d-%s.rev", stamp, version)
	record, err := a.markdown.records.Protect(a.store.DataDir(), append([]byte(key+"/"+id+"\n"), data...))
	if err != nil {
		return err
	}
	tmp := types.NewID("revision") + ".tmp"
	if err := writeNewMarkdownFile(root, tmp, record); err != nil {
		return err
	}
	if err := root.Rename(tmp, id); err != nil {
		_ = root.Remove(tmp)
		return err
	}
	used := int64(len(record))
	for i, item := range items {
		used += item.Size
		if i+1 >= maxMarkdownRevisions || used > maxMarkdownHistoryBytes {
			if err := root.Remove(item.ID); err != nil && !os.IsNotExist(err) {
				return err
			}
		}
	}
	return nil
}

func (a *App) ListMarkdownHistory(path string) ([]MarkdownRevision, error) {
	a.markdown.saveMu.RLock()
	defer a.markdown.saveMu.RUnlock()
	key, err := a.localMarkdownKey(path)
	if err != nil {
		return nil, err
	}
	root, err := a.markdownHistoryRoot(key, false)
	if err != nil || root == nil {
		return []MarkdownRevision{}, err
	}
	defer root.Close()
	return listMarkdownRevisions(root)
}

func (a *App) ReadMarkdownHistory(path, id string) (types.DocumentContent, error) {
	if !revisionName.MatchString(id) {
		return types.DocumentContent{}, fmt.Errorf("invalid Markdown revision")
	}
	a.markdown.saveMu.RLock()
	defer a.markdown.saveMu.RUnlock()
	key, err := a.localMarkdownKey(path)
	if err != nil {
		return types.DocumentContent{}, err
	}
	root, err := a.markdownHistoryRoot(key, false)
	if err != nil {
		return types.DocumentContent{}, err
	}
	if root == nil {
		return types.DocumentContent{}, os.ErrNotExist
	}
	defer root.Close()
	record, _, err := readRegularDocument(root, id, maxTextFileSize+64*1024)
	if err != nil {
		return types.DocumentContent{}, err
	}
	data, err := a.markdown.records.Unprotect(a.store.DataDir(), record)
	if err != nil {
		return types.DocumentContent{}, err
	}
	identity, content, ok := bytes.Cut(data, []byte{'\n'})
	if !ok || string(identity) != key+"/"+id || len(content) > maxTextFileSize {
		return types.DocumentContent{}, fmt.Errorf("invalid Markdown revision")
	}
	doc, err := localDocumentContent(path, content)
	if err != nil || doc.Version != id[20:84] {
		return types.DocumentContent{}, fmt.Errorf("corrupt Markdown revision")
	}
	return doc, nil
}
