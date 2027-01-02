package app

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gxShell/backend/types"
)

func TestMarkdownHistoryAndEncoding(t *testing.T) {
	for _, encoding := range []string{"", "UTF-16LE", "UTF-16BE"} {
		t.Run(encoding+"BOM", func(t *testing.T) {
			a, path := markdownFixture(t)
			const first = "\ufeff# 版本一 😀\r\n"
			const second = "\ufeff# 版本二 📝\r\n"
			data, err := encodeMarkdown(first, encoding)
			if err != nil {
				t.Fatal(err)
			}
			writeDocumentFixture(t, path, data)
			original, err := a.ReadLocalFile(path)
			if err != nil || original.Content != first || original.Version != documentVersion(data) || original.Encoding != encoding {
				t.Fatalf("initial read %+v, %v", original, err)
			}
			if items, err := a.ListMarkdownHistory(path); err != nil || len(items) != 0 {
				t.Fatal(items, err)
			}
			if _, err := os.Stat(filepath.Join(a.store.DataDir(), "markdown-history")); !os.IsNotExist(err) {
				t.Fatal("read created history")
			}
			if result, err := a.WriteLocalFile(path, first, original.Version); err != nil || !result.Saved {
				t.Fatal(result, err)
			}
			result, err := a.WriteLocalFile(path, second, original.Version)
			if err != nil || !result.Saved || result.HistoryFailed {
				t.Fatal(result, err)
			}
			got, _ := os.ReadFile(path)
			want, _ := encodeMarkdown(second, encoding)
			if !bytes.Equal(got, want) || result.Version != documentVersion(want) {
				t.Fatalf("encoding changed: %x", got)
			}
			if conflict, err := a.WriteLocalFile(path, "lost", original.Version); err != nil || !conflict.Conflict {
				t.Fatal(conflict, err)
			}
			items, err := a.ListMarkdownHistory(path)
			if err != nil || len(items) != 1 {
				t.Fatal(items, err)
			}
			id := items[0].ID
			rev, err := a.ReadMarkdownHistory(path, id)
			if err != nil || rev != original {
				t.Fatal(rev, err)
			}
			if _, err := a.ReadMarkdownHistory(path, "../"+id); err == nil {
				t.Fatal("accepted a path as a revision")
			}
			other := path + ".md"
			if _, err := a.ListMarkdownHistory(other); err == nil {
				t.Fatal("read unauthorized history")
			}
			if _, err := a.ReadMarkdownHistory(other, id); err == nil {
				t.Fatal("read unauthorized revision")
			}
			record := filepath.Join(a.store.DataDir(), "markdown-history", documentVersion([]byte(allowedFileKey(path))), id)
			protected, err := os.ReadFile(record)
			if err != nil || bytes.Contains(protected, data) {
				t.Fatal("revision is not protected", err)
			}
			writeDocumentFixture(t, record, []byte("damaged"))
			if _, err := a.ReadMarkdownHistory(path, id); err == nil {
				t.Fatal("accepted damaged revision")
			}
		})
	}
	for _, invalid := range [][]byte{{0xff, 0xfe, 0}, {0xfe, 0xff, 0xd8, 0}, {0xff, 0xfe, 0, 0xdc, 1, 0}, {0xff, 0xfe, 0, 0}} {
		if _, err := decodeMarkdown(invalid); err == nil {
			t.Fatalf("accepted malformed %x", invalid)
		}
	}
}

func TestRecreateMarkdownPreservesEncodingAndRefusesAReappearingFile(t *testing.T) {
	a, path := markdownFixture(t)
	original, err := a.ReadLocalFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	const text = "\ufeff# 我的草稿 😀\r\n"
	if result, err := a.WriteLocalFile(path, text, original.Version); err != nil || !result.Conflict || result.Version != "" {
		t.Fatal(result, err)
	}
	if _, err := a.RecreateMarkdownFile(path+".md", text, "UTF-16LE"); err == nil {
		t.Fatal("accepted a path that was never opened")
	}
	if _, err := a.RecreateMarkdownFile(path, text, "unknown"); err == nil {
		t.Fatal("accepted unknown encoding")
	}
	writeDocumentFixture(t, path, []byte("# Other editor"))
	conflict, err := a.RecreateMarkdownFile(path, text, "UTF-16LE")
	if err != nil || !conflict.Conflict || conflict.Saved || conflict.Version != documentVersion([]byte("# Other editor")) {
		t.Fatal(conflict, err)
	}
	disk, err := a.ReadLocalFile(path)
	if err != nil || disk.Content != "# Other editor" {
		t.Fatal(disk, err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	saved, err := a.RecreateMarkdownFile(path, text, "UTF-16LE")
	if err != nil || !saved.Saved || saved.Conflict {
		t.Fatal(saved, err)
	}
	disk, err = a.ReadLocalFile(path)
	if err != nil || disk.Version != saved.Version || disk.Encoding != "UTF-16LE" || disk.Content != text {
		t.Fatal(disk, err)
	}
}

func TestMarkdownHistoryRotatesOnlyItsOwnRecords(t *testing.T) {
	a, path := markdownFixture(t)
	for i := 0; i <= maxMarkdownRevisions; i++ {
		result, err := a.WriteLocalFile(path, fmt.Sprint(i), "")
		if err != nil || result.HistoryFailed {
			t.Fatal(result, err)
		}
		if i == 0 {
			key, _ := a.localMarkdownKey(path)
			unrelated := filepath.Join(a.store.DataDir(), "markdown-history", key, "other.rev")
			writeDocumentFixture(t, unrelated, []byte("keep"))
			defer func() {
				if _, err := os.Stat(unrelated); err != nil {
					t.Fatal(err)
				}
			}()
		}
	}
	items, err := a.ListMarkdownHistory(path)
	if err != nil || len(items) != maxMarkdownRevisions {
		t.Fatal(len(items), err)
	}
	latest, err := a.ReadMarkdownHistory(path, items[0].ID)
	if err != nil || latest.Content != fmt.Sprint(maxMarkdownRevisions-1) {
		t.Fatal(latest, err)
	}
}

func TestMarkdownConcurrentSaves(t *testing.T) {
	a, path := markdownFixture(t)
	original, _ := a.ReadLocalFile(path)
	results := make(chan types.DocumentSaveResult, 2)
	for _, text := range []string{"first", "second"} {
		go func() {
			result, err := a.WriteLocalFile(path, text, original.Version)
			if err != nil {
				t.Error(err)
			}
			results <- result
		}()
	}
	left, right := <-results, <-results
	if left.Saved == right.Saved || left.Conflict == right.Conflict {
		t.Fatal(left, right)
	}
}

func TestMarkdownFolderSearchAndAssets(t *testing.T) {
	a, path := markdownFixture(t)
	dir := filepath.Dir(path)
	other := filepath.Join(dir, "更多.md")
	writeDocumentFixture(t, other, []byte("\ufeff# 摘录\r\n前缀 A.b 世界\r\naxb\n"))
	writeDocumentFixture(t, filepath.Join(dir, "private.txt"), []byte("A.b"))
	writeDocumentFixture(t, filepath.Join(dir, "invalid.md"), []byte{0, 1, 2})
	if _, err := a.SearchMarkdownFolder(t.Context(), other, "x"); err == nil {
		t.Fatal("unauthorized search")
	}
	results, err := a.SearchMarkdownFolder(t.Context(), path, "a.B")
	if err != nil || results.Skipped != 1 || len(results.Hits) != 1 {
		t.Fatal(results, err)
	}
	if hit := results.Hits[0]; hit.Path != other || hit.Line != 2 || hit.Before != "前缀 " || hit.Match != "A.b" || hit.After != " 世界" {
		t.Fatal(hit)
	}
	private := filepath.Join(dir, "private.txt")
	if a.isFileAllowed(private) {
		t.Fatal("folder search granted access to a non-Markdown sibling")
	}
	a.allowFile(private)
	if _, err := a.SearchMarkdownFolder(t.Context(), private, "A.b"); err == nil {
		t.Fatal("accepted non-Markdown search anchor")
	}
	writeDocumentFixture(t, other, []byte(strings.Repeat("match\n", 400)))
	results, err = a.SearchMarkdownFolder(t.Context(), path, "match")
	if err != nil || !results.Limited || len(results.Hits) != 200 {
		t.Fatal(len(results.Hits), err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := a.SearchMarkdownFolder(ctx, path, "match"); err != context.Canceled {
		t.Fatal(err)
	}
	images, err := a.ListMarkdownImages(path)
	if err != nil || len(images) != 0 {
		t.Fatal(images, err)
	}
	saved, err := a.SaveMarkdownImage(path, "image/png", testPNG)
	if err != nil {
		t.Fatal(err)
	}
	writeDocumentFixture(t, filepath.Join(dir, "assets", "misc.txt"), []byte("other"))
	images, err = a.ListMarkdownImages(path)
	if err != nil || len(images) != 1 || images[0].Path != saved {
		t.Fatal(images, err)
	}
}

func TestMarkdownRemoteDraftRequiresOwner(t *testing.T) {
	a, _ := markdownFixture(t)
	if _, err := a.ReadRemoteMarkdownDraft(t.Context()); err == nil {
		t.Fatal("read without owner")
	}
	if err := a.SaveRemoteMarkdownDraft(t.Context(), "draft", documentVersion(nil)); err == nil {
		t.Fatal("save without owner")
	}
	if err := a.DeleteRemoteMarkdownDraft(t.Context()); err == nil {
		t.Fatal("delete without owner")
	}
}

func TestMarkdownHTMLExportUsesNativePolicy(t *testing.T) {
	page := `<!doctype html><html><head><style>untrusted{}</style></head>
<body data-md-font="serif" style="--md-size: 18px; --md-leading: 1.7;">
<article class="md-document"><h1 id="md-title">A &amp; B</h1>
<a href="next.md">next</a><a target="_blank" href="https://example.org/">site</a>
<img src="data:image/png;base64,YQ==" onerror="handler()"><input type="text" checked>
<img src="data:image/svg+xml;base64,YQ=="><a href="file:///private">local</a>
<script>ignored()</script><iframe src="about:blank"></iframe>
<math><mfrac><mi>a</mi><mi>b</mi></mfrac></math></article></body></html>`
	out, err := sanitizeMarkdownExport("A & B.md", page, "en")
	if err != nil {
		t.Fatal(err)
	}
	for _, keep := range []string{`Content-Security-Policy`, `default-src 'none'`, `<title>A &amp; B.md</title>`,
		`data-md-font="serif"`, `--md-size: 18px; --md-leading: 1.7;`, `<h1 id="md-title">A &amp; B</h1>`,
		`href="next.md"`, `href="https://example.org/" rel="noopener noreferrer"`, `data:image/png;base64,YQ==`,
		`type="checkbox" disabled`, `<mfrac>`} {
		if !strings.Contains(out, keep) {
			t.Errorf("missing %q", keep)
		}
	}
	for _, drop := range []string{"<script", "<iframe", "onerror", "file:///", "data:image/svg", "untrusted{}", "_blank"} {
		if strings.Contains(out, drop) {
			t.Errorf("kept %q", drop)
		}
	}
}

func TestMarkdownHTMLExportDestination(t *testing.T) {
	dir := t.TempDir()
	name := filepath.Join(dir, "中文")
	path, err := writeMarkdownExport(name, "<!doctype html>中文", "en")
	if err != nil || path != name+".html" {
		t.Fatal(path, err)
	}
	for _, invalid := range []string{path, name + ".md", name + ".exe", name + ":extra.html"} {
		if _, err := writeMarkdownExport(invalid, "changed", "en"); err == nil {
			t.Fatal(invalid)
		}
	}
	if data, _ := os.ReadFile(path); string(data) != "<!doctype html>中文" {
		t.Fatal(string(data))
	}
}
