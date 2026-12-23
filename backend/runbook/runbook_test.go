package runbook

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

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
