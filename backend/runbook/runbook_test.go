package runbook

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestSearchSharesBudgetAcrossRoots(t *testing.T) {
	dir := t.TempDir()
	a, b := filepath.Join(dir, "large"), filepath.Join(dir, "small")
	for _, root := range []string{a, b} {
		if err := os.Mkdir(root, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for i := range maxScanFiles {
		if err := os.WriteFile(filepath.Join(a, fmt.Sprintf("%03d.md", i)), []byte("other"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(b, "000.md"), []byte("needle"), 0600); err != nil {
		t.Fatal(err)
	}
	forward := SearchWithReport([]string{a, b}, "needle", 5)
	reverse := SearchWithReport([]string{b, a}, "needle", 5)
	if !reflect.DeepEqual(forward, reverse) || forward.ScannedFiles != maxScanFiles || !forward.Truncated || len(forward.Matches) != 1 {
		t.Fatalf("inconsistent scan: %+v / %+v", forward, reverse)
	}
	if got := forward.Format(); !strings.Contains(got, "root-2 [000.md:1-1]") || !strings.Contains(got, "Scan truncated") || strings.Contains(got, dir) {
		t.Fatalf("bad citation or coverage: %s", got)
	}
	exact := SearchWithReport([]string{a}, "missing", 5)
	if exact.ScannedFiles != maxScanFiles || exact.Truncated || len(exact.Matches) != 0 {
		t.Fatalf("exact budget is not truncation: %+v", exact)
	}
}

func TestSearchReportsSkippedRootsAndDuplicateNames(t *testing.T) {
	dir := t.TempDir()
	var roots []string
	for _, name := range []string{"a", "b"} {
		root := filepath.Join(dir, name)
		if err := os.Mkdir(root, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, "same.md"), []byte("hello"), 0600); err != nil {
			t.Fatal(err)
		}
		roots = append(roots, root)
	}
	roots = append(roots, filepath.Join(dir, "gone"))
	report := SearchWithReport(roots, "hello", 2)
	got := report.Format()
	if report.ScannedFiles != 2 || report.Truncated || !strings.Contains(got, "Skipped roots: root-3") ||
		!strings.Contains(got, "root-1 [same.md:1-1]") || !strings.Contains(got, "root-2 [same.md:1-1]") {
		t.Fatal(got)
	}
	limited := SearchWithReport(roots, "hello", 1)
	if limited.OmittedHits != 1 || limited.Truncated || len(limited.Matches) != 1 {
		t.Fatal(limited.Format())
	}
	if got := SearchWithReport(roots, "unknown", 5).Format(); !strings.Contains(got, "Search incomplete") || strings.Contains(got, "no matching runbook excerpts found") {
		t.Fatal(got)
	}
}

func TestSearchAndReadSliceEnforcesAllowlist(t *testing.T) {
	dir := t.TempDir()
	outside := t.TempDir()

	docPath := filepath.Join(dir, "nginx-502.md")
	content := strings.Join([]string{
		"# Nginx 502 排查手册",
		"1. 检查 upstream 端口监听状态",
		"2. 执行 ss -tunlp | grep 8080 核对后端进程",
		"3. 修改配置前先备份 cp -a /etc/nginx/nginx.conf /etc/nginx/nginx.conf.bak",
	}, "\n")
	if err := os.WriteFile(docPath, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(outside, "secret.txt")
	if err := os.WriteFile(outsideFile, []byte("top-secret"), 0600); err != nil {
		t.Fatal(err)
	}

	matches, err := Search([]string{dir}, "502 upstream", 5)
	if err != nil {
		t.Fatalf("Search failed: %v", err)
	}
	if len(matches) != 1 {
		t.Fatalf("len(matches) = %d, want 1", len(matches))
	}
	if matches[0].FileName != "nginx-502.md" || matches[0].StartLine < 1 || !strings.Contains(matches[0].Excerpt, "upstream") {
		t.Fatalf("unexpected match: %+v", matches[0])
	}
	formatted := FormatSearchMatches(matches)
	if !strings.Contains(formatted, "[nginx-502.md:") {
		t.Fatalf("missing citation header in formatted output: %q", formatted)
	}

	slice, err := ReadSlice([]string{dir}, docPath, 2, 4)
	if err != nil {
		t.Fatalf("ReadSlice allowed file failed: %v", err)
	}
	if slice.StartLine != 2 || slice.EndLine != 4 || !strings.Contains(slice.Content, "2: 1. 检查 upstream") {
		t.Fatalf("unexpected slice: %+v", slice)
	}

	if _, err := ReadSlice([]string{dir}, outsideFile, 1, 5); err == nil {
		t.Fatal("ReadSlice must reject files outside configured runbook directories")
	}
}
