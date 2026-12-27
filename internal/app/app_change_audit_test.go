package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"gxShell/backend/config"
	"gxShell/backend/types"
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

func TestChangeAuditSerializesAppendAndCompaction(t *testing.T) {
	store, err := config.NewStoreAt(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := &App{store: store}
	// Force the first append to compact while other records are queued.
	if err := os.WriteFile(a.changeAuditPath(), bytes.Repeat([]byte{'\n'}, changeAuditTrimBytes), 0600); err != nil {
		t.Fatal(err)
	}
	const count = 40
	var writers sync.WaitGroup
	start := make(chan struct{})
	for i := range count {
		writers.Go(func() {
			<-start
			a.recordAuditEntry("gui", "cron.save", fmt.Sprint(i), "session", "success", "", 1, "", "")
		})
	}
	close(start)
	writers.Wait()
	entries := a.ListChangeAudit(0)
	raw, err := os.ReadFile(a.changeAuditPath())
	if err != nil || len(entries) != count || bytes.Count(raw, []byte{'\n'}) != count {
		t.Fatalf("expected %d records, memory=%d file=%d err=%v", count, len(entries), bytes.Count(raw, []byte{'\n'}), err)
	}
	reloaded := &App{store: store}
	reloaded.loadChangeAudit()
	if !slices.Equal(entries, reloaded.ListChangeAudit(0)) {
		t.Fatal("compact and append committed in a different order from the published entries")
	}
}

func TestChangeAuditFailedClearAndAppendKeepPublishedEntries(t *testing.T) {
	store, err := config.NewStoreAt(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := &App{store: store}
	a.recordAuditEntry("gui", "cron.save", "first", "session", "success", "", 1, "", "")
	before := a.ListChangeAudit(0)
	// A non-empty directory fails both append and removal on every OS.
	path := a.changeAuditPath()
	if err := os.Rename(path, path+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "occupied"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := a.ClearChangeAudit(); err == nil || !slices.Equal(before, a.ListChangeAudit(0)) {
		t.Fatalf("failed clear changed the timeline: %v", err)
	}
	a.recordAuditEntry("gui", "cron.save", "second", "session", "success", "", 1, "", "")
	if !slices.Equal(before, a.ListChangeAudit(0)) {
		t.Fatal("failed append changed the timeline")
	}
}

func TestChangeAuditDeduplicatesHistoricalIDsBeforeApplyingLimit(t *testing.T) {
	store, err := config.NewStoreAt(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := &App{store: store}
	var data bytes.Buffer
	encoder := json.NewEncoder(&data)
	for _, entry := range []types.ChangeAuditEntry{
		{Target: "legacy 1"}, {Target: "legacy 2"}, {ID: "a", Target: "first"}, {ID: "b", Target: "second"},
	} {
		if err := encoder.Encode(entry); err != nil {
			t.Fatal(err)
		}
	}
	for range changeAuditMaxEntries {
		if err := encoder.Encode(types.ChangeAuditEntry{ID: "a", Target: "first"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(a.changeAuditPath(), data.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	a.loadChangeAudit()
	got := a.ListChangeAudit(0)
	if len(got) != 4 || got[0].ID != "b" || got[1].ID != "a" || got[2].Target != "legacy 2" || got[3].Target != "legacy 1" {
		t.Fatalf("reloaded historical audit: %+v", got)
	}
	raw, err := os.ReadFile(a.changeAuditPath())
	if err != nil || bytes.Count(raw, []byte{'\n'}) != 4 {
		t.Fatalf("duplicates still on disk after reload: %v", err)
	}
}

func TestChangeAuditAppendAfterInterruptedLastLine(t *testing.T) {
	store, err := config.NewStoreAt(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := &App{store: store}
	if err := os.WriteFile(a.changeAuditPath(), []byte("{\"id\":\"initial\"}\n{\"id\":"), 0600); err != nil {
		t.Fatal(err)
	}
	a.loadChangeAudit()
	a.recordAuditEntry("gui", "cron.save", "next", "session", "success", "", 1, "", "")
	a.loadChangeAudit()
	if got := a.ListChangeAudit(0); len(got) != 2 || got[0].Target != "next" || got[1].ID != "initial" {
		t.Fatalf("interrupted line swallowed adjacent records: %+v", got)
	}
}
