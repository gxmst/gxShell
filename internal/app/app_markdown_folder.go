package app

import (
	"context"
	"fmt"
	"io"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

type MarkdownHit struct {
	Path   string `json:"path"`
	Line   int    `json:"line"`
	Before string `json:"before"`
	Match  string `json:"match"`
	After  string `json:"after"`
}

type MarkdownMatches struct {
	Hits    []MarkdownHit `json:"hits"`
	Skipped int           `json:"skipped"`
	Limited bool          `json:"limited"`
}

// Use the same session-only grants as the Documents panel. Search only the
// directly listed Markdown files, leaving the rest of the directory alone.
func (a *App) SearchMarkdownFolder(ctx context.Context, path, query string) (MarkdownMatches, error) {
	result := MarkdownMatches{Hits: []MarkdownHit{}}
	if strings.TrimSpace(query) == "" || len(query) > 1024 || strings.ContainsAny(query, "\r\n") {
		return result, fmt.Errorf("invalid Markdown search query")
	}
	pattern, err := regexp.Compile("(?i)" + regexp.QuoteMeta(query))
	if err != nil {
		return result, err
	}
	files, err := a.ListMarkdownFilesInDir(path)
	if err != nil {
		return result, err
	}
	var read, count int
	for _, file := range files {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		if read >= 128<<20 || count >= 2000 {
			result.Limited = true
			break
		}
		count++
		doc, err := a.ReadLocalFile(file)
		if err != nil {
			result.Skipped++
			continue
		}
		read += len(doc.Content)
		text := strings.TrimPrefix(doc.Content, "\ufeff")
		for lineNo := 1; text != ""; lineNo++ {
			line := text
			if n := strings.IndexAny(text, "\r\n"); n >= 0 {
				cr := text[n] == '\r'
				line, text = text[:n], text[n+1:]
				if cr {
					text = strings.TrimPrefix(text, "\n")
				}
			} else {
				text = ""
			}
			if lineNo%256 == 0 && ctx.Err() != nil {
				return result, ctx.Err()
			}
			index := pattern.FindStringIndex(line)
			if index == nil {
				continue
			}
			if len(result.Hits) >= 200 {
				result.Limited = true
				return result, nil
			}
			start, end := index[0], index[1]
			for i := 0; i < 32 && start > 0; i++ {
				_, size := utf8.DecodeLastRuneInString(line[:start])
				start -= size
			}
			for i := 0; i < 64 && end < len(line); i++ {
				_, size := utf8.DecodeRuneInString(line[end:])
				end += size
			}
			// Clone just the excerpt: retaining a substring pins a whole file.
			result.Hits = append(result.Hits, MarkdownHit{
				Path: file, Line: lineNo,
				Before: strings.Clone(line[start:index[0]]),
				Match:  strings.Clone(line[index[0]:index[1]]),
				After:  strings.Clone(line[index[1]:end]),
			})
		}
	}
	return result, nil
}

type MarkdownAsset struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
}

// Return relative image names only. Previews go through the regular resource
// reader with its containment checks and per-image byte limit.
func (a *App) ListMarkdownImages(path string) ([]MarkdownAsset, error) {
	root, abs, err := a.markdownRoot(path)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	doc, _, err := openRegularDocument(root, filepath.Base(abs))
	if err != nil {
		return nil, err
	}
	doc.Close()
	assets, err := markdownDirectory(root, "assets", false)
	if err != nil || assets == nil {
		return []MarkdownAsset{}, err
	}
	defer assets.Close()
	dir, err := assets.Open(".")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	const maxImages = 2000
	allowed := supportedMarkdownImageExts()
	items := []MarkdownAsset{}
	for len(items) < maxImages {
		entries, err := dir.ReadDir(min(256, maxImages-len(items)))
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			if !entry.Type().IsRegular() || !isAllowedMarkdownExt(entry.Name(), allowed) {
				continue
			}
			info, err := entry.Info()
			if err == nil && info.Mode().IsRegular() && info.Size() <= maxMarkdownResourceSize {
				items = append(items, MarkdownAsset{Path: "assets/" + entry.Name(), Size: info.Size()})
			}
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Path < items[j].Path })
	return items, nil
}
