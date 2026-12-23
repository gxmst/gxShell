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
	if !strings.Contains(got, "nginx.md") || !strings.Contains(got, "nginx -t") {
		t.Fatalf("expected verbatim runbook match, got: %s", got)
	}
	_ = types.AppSettings{}
}
