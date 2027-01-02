package app

import (
	"bytes"
	"encoding/base64"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"gxShell/backend/config"
)

func markdownFixture(t *testing.T) (*App, string) {
	t.Helper()
	a := NewApp()
	store, err := config.NewStoreAt(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a.store = store
	path := filepath.Join(t.TempDir(), "说明.markdown")
	writeDocumentFixture(t, path, []byte("# Hello\r\n"))
	if a.allowFile(path) != path {
		t.Fatal("cannot open test document")
	}
	return a, path
}

func TestMarkdownReaderLaunch(t *testing.T) {
	if !readerLaunch([]string{"笔记.MD", "notes.Markdown"}) || readerLaunch(nil) || readerLaunch([]string{"a.md", "b.txt"}) {
		t.Fatal("only Markdown-only launches should start the reader")
	}
}

func TestMarkdownLaunchFiltersNonDocuments(t *testing.T) {
	dir := t.TempDir()
	args := []string{"--flag", "--folder=ignored.md", "photo.png", "sub/../first.md", "second.markdown"}
	paths := LaunchDocuments(args, dir)
	if len(paths) != 2 || paths[0] != filepath.Join(dir, "first.md") || paths[1] != filepath.Join(dir, "second.markdown") || !readerLaunch(paths) {
		t.Fatal(paths)
	}
	if paths := LaunchDocuments(args[:3], dir); len(paths) != 0 {
		t.Fatal(paths)
	}
}

func TestMarkdownLaunchDuringStartup(t *testing.T) {
	a := NewApp()
	if !a.workbenchFiles.enqueue("first.md") || !a.workbenchFiles.enqueue("second.md") {
		t.Fatal("launch was sent before the listener existed")
	}
	if a.GetStartupFile() != "first.md" || !a.workbenchFiles.enqueue("third.md") ||
		a.GetStartupFile() != "second.md" || a.GetStartupFile() != "third.md" || a.GetStartupFile() != "" {
		t.Fatal("a launch was lost or reordered")
	}
	if a.workbenchFiles.enqueue("live.md") || a.GetStartupFile() != "" {
		t.Fatal("live launch was also queued")
	}
}

func TestMarkdownCreateAndCopy(t *testing.T) {
	a, original := markdownFixture(t)
	dir := filepath.Dir(original)
	for _, test := range []struct{ name, expected, text string }{
		{"新建 文档", "新建 文档.md", ""},
		{"copy.MARKDOWN", "copy.MARKDOWN", "第一行\r\n第二行\r\n"},
	} {
		path, err := a.createMarkdownFileAt(filepath.Join(dir, test.name), test.text)
		if err != nil || path != filepath.Join(dir, test.expected) {
			t.Fatalf("create: %q %v", path, err)
		}
		got, err := a.ReadLocalFile(path)
		if err != nil || got.Content != test.text {
			t.Fatalf("read copy: %+v %v", got, err)
		}
	}
	for _, path := range []string{original, filepath.Join(dir, "bad.txt"), filepath.Join(dir, "新建 文档")} {
		if _, err := a.createMarkdownFileAt(path, "replaced"); err == nil {
			t.Fatalf("unexpected create: %q", path)
		}
	}
	if got, err := a.ReadLocalFile(original); err != nil || got.Content != "# Hello\r\n" {
		t.Fatal("original changed")
	}
}

func TestMarkdownAuthorizedPathsOnly(t *testing.T) {
	a, path := markdownFixture(t)
	other := filepath.Join(filepath.Dir(path), "other.md")
	txt := filepath.Join(filepath.Dir(path), "other.txt")
	a.allowFile(txt)
	for _, p := range []string{other, txt} {
		writeDocumentFixture(t, p, []byte("unrelated"))
		if _, err := a.CheckLocalFileVersion(p, "version"); err == nil {
			t.Fatal("unauthorized version check")
		}
		if err := a.SaveMarkdownDraft(p, "draft", documentVersion(nil)); err == nil {
			t.Fatal("unauthorized draft write")
		}
		if _, err := a.ReadMarkdownDraft(p); err == nil {
			t.Fatal("unauthorized draft read")
		}
		if err := a.DeleteMarkdownDraft(p); err == nil {
			t.Fatal("unauthorized draft deletion")
		}
		if _, err := a.SaveMarkdownImage(p, "image/png", testPNG); err == nil {
			t.Fatal("unauthorized image write")
		}
	}
}

func TestMarkdownFileVersion(t *testing.T) {
	a, path := markdownFixture(t)
	doc, err := a.ReadLocalFile(path)
	if err != nil {
		t.Fatal(err)
	}
	expectChange := func(want bool) {
		t.Helper()
		if got, err := a.CheckLocalFileVersion(path, doc.Version); err != nil || got != want {
			t.Fatalf("change = %v want %v, err = %v", got, want, err)
		}
	}
	expectChange(false)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	writeDocumentFixture(t, path, []byte("# HELLO\r\n"))
	if err := os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	expectChange(true)
	writeDocumentFixture(t, path, bytes.Repeat([]byte("x"), 512*1024))
	expectChange(true)
	doc, err = a.ReadLocalFile(path)
	if err != nil {
		t.Fatal(err)
	}
	expectChange(false)
	writeDocumentFixture(t, path, []byte("external change"))
	expectChange(true)
}

func TestMarkdownRecoveryAfterRestart(t *testing.T) {
	a, path := markdownFixture(t)
	if got, err := a.ReadMarkdownDraft(path); err != nil || got != nil {
		t.Fatalf("unexpected initial draft %v %v", got, err)
	}
	dir := filepath.Join(a.store.DataDir(), "markdown-drafts")
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("reading created a draft directory")
	}
	doc, err := a.ReadLocalFile(path)
	if err != nil {
		t.Fatal(err)
	}
	const latest = "# 我正在编辑的文档\r\n\r\n**注意**\r\n"
	for _, content := range []string{"", "first", latest} {
		if err := a.SaveMarkdownDraft(path, content, doc.Version); err != nil {
			t.Fatal(err)
		}
		if draft, err := a.ReadMarkdownDraft(path); err != nil || draft == nil || draft.Content != content {
			t.Fatalf("draft round trip failed: %+v %v", draft, err)
		}
	}
	if err := a.SaveMarkdownDraft(path, "no base version", ""); err == nil {
		t.Fatal("draft with no version was accepted")
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 || !strings.HasSuffix(entries[0].Name(), ".draft") {
		t.Fatalf("unexpected draft files %v %v", entries, err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, entries[0].Name()))
	if err != nil || bytes.Contains(raw, []byte(latest)) {
		t.Fatalf("expected protected draft: %v", err)
	}
	external := "updated elsewhere"
	writeDocumentFixture(t, path, []byte(external))
	b := NewApp()
	b.store = a.store
	if _, err := b.ReadMarkdownDraft(path); err == nil {
		t.Fatal("a new app inherited a file grant")
	}
	b.allowFile(path)
	draft, err := b.ReadMarkdownDraft(path)
	if err != nil || draft == nil || draft.Content != latest || draft.Version != doc.Version {
		t.Fatalf("recovery draft changed: %+v %v", draft, err)
	}
	if saved, err := b.WriteLocalFile(path, draft.Content, draft.Version); err != nil || !saved.Conflict {
		t.Fatalf("recovery bypassed conflict check: %+v %v", saved, err)
	}
	if disk, err := b.ReadLocalFile(path); err != nil || disk.Content != external {
		t.Fatal("external changes lost")
	}
	for range 2 {
		if err := b.DeleteMarkdownDraft(path); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := b.ReadMarkdownDraft(path); err != nil || got != nil {
		t.Fatalf("stale draft recovered %v %v", got, err)
	}
}

const testPNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

func TestMarkdownImageRoundTrip(t *testing.T) {
	a, path := markdownFixture(t)
	for _, invalid := range []struct{ mime, data string }{
		{"image/png", "not base64"}, {"image/png", base64.StdEncoding.EncodeToString([]byte("text"))},
		{"image/svg+xml", testPNG}, {"image/jpeg", testPNG},
		{"image/png", strings.Repeat("x", base64.StdEncoding.EncodedLen(maxMarkdownResourceSize)+1)},
	} {
		if _, err := a.SaveMarkdownImage(path, invalid.mime, invalid.data); err == nil {
			t.Fatalf("accepted bad data as %q", invalid.mime)
		}
	}
	var last string
	for range 2 {
		rel, err := a.SaveMarkdownImage(path, "image/png", testPNG)
		if err != nil || !strings.HasPrefix(rel, "assets/image-") || !strings.HasSuffix(rel, ".png") || rel == last {
			t.Fatalf("invalid image path %q %v", rel, err)
		}
		last = rel
		got, err := a.ReadLocalMarkdownResourceDataURL(path, rel)
		if err != nil || got != "data:image/png;base64,"+testPNG {
			t.Fatalf("cannot resolve inserted image: %s %v", got, err)
		}
	}
}

func TestMarkdownImageRefusesLinkedAssets(t *testing.T) {
	a, path := markdownFixture(t)
	outside := t.TempDir()
	link := filepath.Join(filepath.Dir(path), "assets")
	if err := os.Symlink(outside, link); err != nil {
		if runtime.GOOS != "windows" {
			t.Skipf("symlinks unavailable: %v", err)
		}
		// Windows can create directory junctions without symlink privileges.
		cmd := exec.CommandContext(t.Context(), "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
			"New-Item -ItemType Junction -Path $env:GXSHELL_TEST_LINK -Target $env:GXSHELL_TEST_TARGET -ErrorAction Stop | Out-Null")
		cmd.Env = append(os.Environ(), "GXSHELL_TEST_LINK="+link, "GXSHELL_TEST_TARGET="+outside)
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("create junction: %v: %s", err, output)
		}
	}
	if _, err := a.SaveMarkdownImage(path, "image/png", testPNG); err == nil {
		t.Fatal("linked assets directory accepted")
	}
	if files, err := os.ReadDir(outside); err != nil || len(files) != 0 {
		t.Fatal("wrote outside the document folder")
	}
}
