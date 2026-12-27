package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gxShell/backend/ai"
	"gxShell/backend/config"
	"gxShell/backend/logger"
	"gxShell/backend/types"
)

func TestEmptyRunbookReportReturnsArrays(t *testing.T) {
	// The webview expects both slices to serialize as arrays, even before
	// the settings store is ready and when a scan finds no matching lines.
	app := newProfileTestApp(t)
	settings := config.DefaultSettings()
	settings.RunbookDirs = []string{t.TempDir()}
	if err := app.store.SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	for _, a := range []*App{{}, app} {
		report, err := a.SearchRunbookReport("missing")
		if err != nil || report.Matches == nil || len(report.Matches) != 0 || report.SkippedRoots == nil || len(report.SkippedRoots) != 0 {
			t.Fatalf("expected empty search arrays, got %#v, %v", report, err)
		}
	}
}

func TestAiExecuteToolsAllowsSearchRunbooksEndToEnd(t *testing.T) {
	dir := t.TempDir()
	runbookDir := filepath.Join(dir, "runbooks")
	if err := os.MkdirAll(runbookDir, 0755); err != nil {
		t.Fatal(err)
	}
	content := "# Nginx Reload\nAlways run nginx -t before systemctl reload nginx.\n"
	if err := os.WriteFile(filepath.Join(runbookDir, "nginx.md"), []byte(content), 0644); err != nil {
		t.Fatal(err)
	}

	store, err := config.NewStoreAt(filepath.Join(dir, "data"))
	if err != nil {
		t.Fatal(err)
	}
	settings := config.DefaultSettings()
	settings.RunbookDirs = []string{runbookDir}
	if err := store.SaveSettings(settings); err != nil {
		t.Fatal(err)
	}

	a := &App{
		store:   store,
		aiTools: newAiToolRegistry(time.Minute, nil),
		log:     logger.New(filepath.Join(dir, "logs")),
	}
	t.Cleanup(a.log.Close)
	a.registerAuthorizedAiToolCalls("sess-1", []ai.ToolCall{{
		ID:   "call-rb-1",
		Type: "function",
		Function: ai.FunctionCall{
			Name:      "search_runbooks",
			Arguments: `{"query":"nginx reload"}`,
		},
	}})

	results := a.AiExecuteTools("sess-1", []string{"call-rb-1"})
	got := results["call-rb-1"]
	if strings.HasPrefix(got, "BLOCKED:") {
		t.Fatalf("search_runbooks was unexpectedly blocked: %s", got)
	}
	if !strings.Contains(got, "nginx.md") || !strings.Contains(got, "nginx -t") || !strings.Contains(got, "Scanned 1 runbook file") {
		t.Fatalf("expected verbatim runbook match, got: %s", got)
	}
	_ = types.AppSettings{}
}
