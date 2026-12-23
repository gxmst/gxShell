package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"reflect"
	"strings"
	"testing"

	"gxShell/backend/types"
)

func TestGetOnePasswordStatus(t *testing.T) {
	t.Run("missing op binary", func(t *testing.T) {
		a := backupTestApp(t)
		a.onePasswordRunFn = func(_ context.Context, _ []byte, args ...string) ([]byte, error) {
			return nil, exec.ErrNotFound
		}
		status := a.GetOnePasswordStatus()
		if status.Available || status.SignedIn {
			t.Fatalf("expected unavailable status, got %+v", status)
		}
		if status.Error == "" {
			t.Fatal("expected error message when op is missing")
		}
	})

	t.Run("installed but not signed in", func(t *testing.T) {
		a := backupTestApp(t)
		a.onePasswordRunFn = func(_ context.Context, _ []byte, args ...string) ([]byte, error) {
			if len(args) == 1 && args[0] == "--version" {
				return []byte("2.30.0\n"), nil
			}
			return nil, errors.New("not signed in")
		}
		status := a.GetOnePasswordStatus()
		if !status.Available || status.Version != "2.30.0" {
			t.Fatalf("expected available v2.30.0, got %+v", status)
		}
		if status.SignedIn {
			t.Fatalf("expected SignedIn=false, got %+v", status)
		}
		if !strings.Contains(status.Error, "not signed in") {
			t.Fatalf("unexpected error: %q", status.Error)
		}
	})

	t.Run("signed in sorts vaults and reads whoami", func(t *testing.T) {
		a := backupTestApp(t)
		a.onePasswordRunFn = func(_ context.Context, _ []byte, args ...string) ([]byte, error) {
			switch {
			case reflect.DeepEqual(args, []string{"--version"}):
				return []byte("2.31.1\n"), nil
			case reflect.DeepEqual(args, []string{"vault", "list", "--format", "json"}):
				return []byte(`[{"id":"v2","name":"Servers"},{"id":"v1","name":"archive"}]`), nil
			case reflect.DeepEqual(args, []string{"whoami", "--format", "json"}):
				return []byte(`{"email":"ops@example.test","url":"https://my.1password.com"}`), nil
			default:
				t.Fatalf("unexpected args: %v", args)
				return nil, nil
			}
		}
		status := a.GetOnePasswordStatus()
		if !status.Available || !status.SignedIn {
			t.Fatalf("expected signed in status, got %+v", status)
		}
		if status.Account != "ops@example.test" {
			t.Fatalf("unexpected account: %q", status.Account)
		}
		if len(status.Vaults) != 2 || status.Vaults[0].Name != "archive" || status.Vaults[1].Name != "Servers" {
			t.Fatalf("expected case-insensitive sorted vaults, got %+v", status.Vaults)
		}
	})
}

func TestListOnePasswordBackups(t *testing.T) {
	t.Run("filters by vault and sorts newest first", func(t *testing.T) {
		a := backupTestApp(t)
		var capturedArgs []string
		a.onePasswordRunFn = func(_ context.Context, _ []byte, args ...string) ([]byte, error) {
			capturedArgs = append([]string(nil), args...)
			return []byte(`[
				{"id":"old","title":"Old","vault":{"id":"v1","name":"Ops"},"updated_at":"2026-01-01T00:00:00Z"},
				{"id":"new","title":"New","vault":{"id":"v1","name":"Ops"},"updated_at":"2026-12-01T12:00:00Z"}
			]`), nil
		}
		items, err := a.ListOnePasswordBackups("Ops")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		want := []string{"item", "list", "--categories", "Document", "--tags", "gxshell-backup", "--format", "json", "--vault", "Ops"}
		if !reflect.DeepEqual(capturedArgs, want) {
			t.Fatalf("args = %v, want %v", capturedArgs, want)
		}
		if len(items) != 2 || items[0].ID != "new" || items[1].ID != "old" {
			t.Fatalf("unexpected sort order: %+v", items)
		}
	})

	t.Run("empty output returns empty slice", func(t *testing.T) {
		a := backupTestApp(t)
		a.onePasswordRunFn = func(_ context.Context, _ []byte, _ ...string) ([]byte, error) {
			return []byte("   \n"), nil
		}
		items, err := a.ListOnePasswordBackups("")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(items) != 0 {
			t.Fatalf("expected empty slice, got %+v", items)
		}
	})

	t.Run("rejects flag-like vault", func(t *testing.T) {
		a := backupTestApp(t)
		if _, err := a.ListOnePasswordBackups("--all"); err == nil {
			t.Fatal("expected error for leading dash vault")
		}
	})
}

func TestOnePasswordBackupRoundTrip(t *testing.T) {
	sourceApp := backupTestApp(t)
	profiles := []types.Profile{{
		ID: "p1", Name: "Prod Web", Host: "web.example.test", Port: 22, Username: "ops", AuthType: types.AuthAgent,
	}}
	if err := sourceApp.store.SaveProfiles(profiles); err != nil {
		t.Fatal(err)
	}
	commands := []types.CommandTemplate{{
		ID: "c1", Name: "Uptime", Command: "uptime", Category: "Ops",
	}}
	if err := sourceApp.store.SaveCommands(commands); err != nil {
		t.Fatal(err)
	}

	var stored []byte
	var recordedCalls [][]string
	hasItem := false
	passphrase := "super secret backup passphrase"

	sourceApp.onePasswordRunFn = func(_ context.Context, stdin []byte, args ...string) ([]byte, error) {
		recordedCalls = append(recordedCalls, append([]string(nil), args...))
		for _, arg := range args {
			if strings.Contains(arg, passphrase) {
				t.Fatalf("passphrase leaked into op argv: %v", args)
			}
		}
		if len(args) >= 2 && args[0] == "item" && args[1] == "list" {
			if !hasItem {
				return []byte("[]"), nil
			}
			return []byte(`[{"id":"doc-1","title":"gxShell Backup","vault":{"id":"v1","name":"OpsVault"},"updated_at":"2026-12-19T10:00:00Z"}]`), nil
		}
		if len(args) >= 3 && args[0] == "document" && args[1] == "create" && args[2] == "-" {
			if bytes.Contains(stdin, []byte(passphrase)) {
				t.Fatal("passphrase leaked into uploaded backup payload")
			}
			stored = append([]byte(nil), stdin...)
			hasItem = true
			return []byte(`{"id":"doc-1"}`), nil
		}
		if len(args) >= 4 && args[0] == "document" && args[1] == "edit" && args[2] == "doc-1" && args[3] == "-" {
			if bytes.Contains(stdin, []byte(passphrase)) {
				t.Fatal("passphrase leaked into updated backup payload")
			}
			stored = append([]byte(nil), stdin...)
			return []byte(`{"id":"doc-1"}`), nil
		}
		if len(args) >= 3 && args[0] == "document" && args[1] == "get" && args[2] == "doc-1" {
			return append([]byte(nil), stored...), nil
		}
		t.Fatalf("unexpected op call: %v", args)
		return nil, nil
	}

	// First export creates document.
	res1, err := sourceApp.ExportBackupTo1Password(passphrase, "[]", false, false, "OpsVault", "")
	if err != nil {
		t.Fatalf("first export failed: %v", err)
	}
	if res1.Path != "1Password · OpsVault / gxShell Backup" {
		t.Fatalf("unexpected export label: %q", res1.Path)
	}
	if !bytes.Contains(stored, []byte(`"format":"gxShell-backup-v1"`)) {
		t.Fatal("stored payload does not contain gxShell-backup-v1 envelope")
	}

	// Second export edits existing document in place.
	res2, err := sourceApp.ExportBackupTo1Password(passphrase, "[]", false, false, "OpsVault", "gxShell Backup")
	if err != nil {
		t.Fatalf("second export failed: %v", err)
	}
	if res2.Path != "1Password · OpsVault / gxShell Backup" {
		t.Fatalf("unexpected second export label: %q", res2.Path)
	}
	var sawCreate, sawEdit bool
	for _, call := range recordedCalls {
		if len(call) >= 2 && call[0] == "document" && call[1] == "create" {
			sawCreate = true
		}
		if len(call) >= 2 && call[0] == "document" && call[1] == "edit" {
			sawEdit = true
		}
	}
	if !sawCreate || !sawEdit {
		t.Fatalf("expected create then edit, calls=%v", recordedCalls)
	}

	// Restore into a fresh app via PreviewBackupFrom1Password + ApplyBackup.
	targetApp := backupTestApp(t)
	targetApp.onePasswordRunFn = sourceApp.onePasswordRunFn

	// Wrong passphrase fails and leaves backupPending nil.
	if _, err := targetApp.PreviewBackupFrom1Password("wrong passphrase", "[]", "keep", false, "OpsVault", "doc-1"); err == nil {
		t.Fatal("expected decryption failure with wrong passphrase")
	}
	if targetApp.backupPending != nil {
		t.Fatal("expected backupPending to remain nil after failed preview")
	}

	rawPreview, err := targetApp.PreviewBackupFrom1Password(passphrase, "[]", "keep", false, "OpsVault", "doc-1")
	if err != nil {
		t.Fatalf("preview failed: %v", err)
	}
	var preview backupPreview
	if err := json.Unmarshal([]byte(rawPreview), &preview); err != nil {
		t.Fatal(err)
	}
	if preview.Profiles != 1 || preview.Commands != 1 {
		t.Fatalf("unexpected preview counts: %+v", preview)
	}
	if err := targetApp.ApplyBackup(preview.Token, "[]"); err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	restoredProfiles, err := targetApp.store.ListProfiles()
	if err != nil || len(restoredProfiles) != 1 || restoredProfiles[0].Name != "Prod Web" {
		t.Fatalf("unexpected restored profiles: %+v (err=%v)", restoredProfiles, err)
	}
	restoredCommands, err := targetApp.store.ListCommands()
	if err != nil {
		t.Fatalf("list restored commands failed: %v", err)
	}
	foundUptime := false
	for _, cmd := range restoredCommands {
		if cmd.Name == "Uptime" && cmd.Command == "uptime" && cmd.Category == "Ops" {
			foundUptime = true
			break
		}
	}
	if !foundUptime {
		t.Fatalf("expected restored Uptime command in %+v", restoredCommands)
	}
}

func TestOnePasswordValidationAndAmbiguity(t *testing.T) {
	a := backupTestApp(t)

	if _, err := a.ExportBackupTo1Password("short", "[]", false, false, "Ops", "Title"); err == nil {
		t.Fatal("expected error for short passphrase")
	}
	if _, err := a.ExportBackupTo1Password("long passphrase", "[]", false, false, "-vault", "Title"); err == nil {
		t.Fatal("expected error for leading dash vault")
	}
	if _, err := a.ExportBackupTo1Password("long passphrase", "[]", false, false, "Ops", "-title"); err == nil {
		t.Fatal("expected error for leading dash title")
	}
	if _, err := a.PreviewBackupFrom1Password("long passphrase", "[]", "keep", false, "Ops", "-item"); err == nil {
		t.Fatal("expected error for leading dash item ID")
	}

	a.onePasswordRunFn = func(_ context.Context, _ []byte, args ...string) ([]byte, error) {
		if len(args) >= 2 && args[0] == "item" && args[1] == "list" {
			return []byte(`[
				{"id":"d1","title":"gxShell Backup","vault":{"id":"v1","name":"Personal"},"updated_at":"2026-12-19T10:00:00Z"},
				{"id":"d2","title":"gxShell Backup","vault":{"id":"v2","name":"Work"},"updated_at":"2026-12-19T11:00:00Z"}
			]`), nil
		}
		t.Fatalf("should not mutate when ambiguous: %v", args)
		return nil, nil
	}
	_, err := a.ExportBackupTo1Password("long passphrase", "[]", false, false, "", "gxShell Backup")
	if err == nil || !strings.Contains(err.Error(), "different vaults") {
		t.Fatalf("expected ambiguity error across vaults, got %v", err)
	}
}
