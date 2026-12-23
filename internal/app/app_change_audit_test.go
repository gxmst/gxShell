package app

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"gxShell/backend/config"
)

func TestChangeAuditRingBufferPersistenceAndClear(t *testing.T) {
	dir := t.TempDir()
	store, err := config.NewStoreAt(dir)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	a := &App{store: store}

	for i := 0; i < changeAuditMaxEntries+15; i++ {
		a.recordAuditEntry("gui", "service.restart", fmt.Sprintf("svc-%d", i), "sess-1", "success", "verified", int64(i), "", "")
	}
	list := a.ListChangeAudit(500)
	if len(list) != changeAuditMaxEntries {
		t.Fatalf("expected %d entries, got %d", changeAuditMaxEntries, len(list))
	}
	if list[0].Target != fmt.Sprintf("svc-%d", changeAuditMaxEntries+14) {
		t.Fatalf("expected newest entry first, got %s", list[0].Target)
	}

	// Reload in a fresh App instance and confirm persistence.
	b := &App{store: store}
	b.loadChangeAudit()
	reloaded := b.ListChangeAudit(5)
	if len(reloaded) != 5 || reloaded[0].Target != list[0].Target {
		t.Fatalf("reload mismatch: got %+v", reloaded)
	}

	if err := b.ClearChangeAudit(); err != nil {
		t.Fatalf("clear audit: %v", err)
	}
	if got := b.ListChangeAudit(10); len(got) != 0 {
		t.Fatalf("expected empty audit after clear, got %d", len(got))
	}
}

func TestChangeAuditRedactsBeforeTruncationAndOnReload(t *testing.T) {
	store, err := config.NewStoreAt(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := &App{store: store}
	const sample = "synthetic-private-marker"
	const backup = "/srv/conf/settings.bak"
	detail := "password=\"" + strings.Repeat(sample, 40) + "\" permission denied"
	a.recordAuditEntry("gui", "service.restart", "--password "+sample, "sess-1", "failed", "token="+sample, 12, detail, backup)
	data, err := os.ReadFile(a.changeAuditPath())
	if err != nil || strings.Contains(string(data), sample) {
		t.Fatalf("audit file leaked synthetic credentials or failed to persist: %v", err)
	}
	entries := a.ListChangeAudit(1)
	if len(entries) != 1 || entries[0].Detail != "password=\"<redacted>\" permission denied" || entries[0].Target != "--password <redacted>" || entries[0].Verification != "token=<redacted>" || entries[0].SessionID != "sess-1" || entries[0].BackupPath != backup {
		t.Fatal("audit fields lost metadata or exposed credentials")
	}
	legacy := entries[0]
	legacy.Detail = "password=" + sample
	legacy.HostLabel = "prod token=" + sample
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(a.changeAuditPath(), raw, 0600); err != nil {
		t.Fatal(err)
	}
	a.loadChangeAudit()
	entries = a.ListChangeAudit(1)
	if len(entries) != 1 || entries[0].Detail != "password=<redacted>" || entries[0].HostLabel != "prod token=<redacted>" {
		t.Fatal("loaded historical audit exposed a credential")
	}
}
