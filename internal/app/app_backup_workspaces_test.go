package app

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

func TestBackupKeepsWorkspaceEndpointAcrossExportAndMerge(t *testing.T) {
	a := backupTestApp(t)
	payload := backupTestPayload()
	original := payload.Profiles[0]
	endpoint := sshmanager.EndpointID(original, types.Profile{})
	changed := original
	changed.Host = "replacement.test"
	if err := a.store.SaveProfiles([]types.Profile{changed}); err != nil {
		t.Fatal(err)
	}
	raw := fmt.Sprintf(`[{"id":"work","name":"Daily","items":[{"key":"p:source","kind":"profile","target":"source","endpointId":%q,"title":"Main"}],"active":"p:source"}]`, endpoint)
	checkEndpoint := func(raw string) {
		t.Helper()
		workspaces, err := parseBackupWorkspaces(raw)
		if err != nil || len(workspaces) != 1 || workspaces[0].Items[0].EndpointID != endpoint {
			t.Fatalf("workspace lost its original route: %s, %v", raw, err)
		}
	}
	exported, err := a.collectBackup(raw, false, false)
	if err != nil {
		t.Fatal(err)
	}
	checkEndpoint(exported.Workspaces)
	plan, err := a.planBackup(payload, raw, "keep", false)
	if err != nil {
		t.Fatal(err)
	}
	checkEndpoint(plan.preview.Workspaces)

	// A legacy snapshot must also retain the source route on an ID conflict.
	payload.Workspaces = `[{"id":"work","name":"Daily","items":[{"key":"p:source","kind":"profile","target":"source","title":"Main"}],"active":"p:source"}]`
	plan, err = a.planBackup(payload, "[]", "keep", false)
	if err != nil {
		t.Fatal(err)
	}
	checkEndpoint(plan.preview.Workspaces)
	if len(plan.preview.Warnings) == 0 {
		t.Fatal("changed workspace route missing from preview")
	}
}

func TestBackupKeepDistinguishesProfilesBehindDifferentGateways(t *testing.T) {
	a := backupTestApp(t)
	payload := backupTestPayload()
	local, gateway := payload.Profiles[0], payload.Profiles[0]
	local.ID, local.ProxyJumpID = "local", "jump-a"
	gateway.ID, gateway.Host = "jump-a", "a.test"
	if err := a.store.SaveProfiles([]types.Profile{local, gateway}); err != nil {
		t.Fatal(err)
	}
	gateway.ID, gateway.Host = "jump-b", "b.test"
	payload.Profiles[0].ProxyJumpID = gateway.ID
	payload.Profiles = append(payload.Profiles, gateway)
	plan, err := a.planBackup(payload, "[]", "keep", false)
	if err != nil {
		t.Fatal(err)
	}
	var profiles []types.Profile
	if err := json.Unmarshal(plan.after["profiles.json"], &profiles); err != nil {
		t.Fatal(err)
	}
	if len(profiles) != 4 || profiles[2].ProxyJumpID != profiles[3].ID || profiles[2].EndpointID != "" {
		t.Fatal("different routes were merged or persisted with a derived endpoint")
	}
}

func TestBackupKeepDoesNotRedirectImportedProfileThroughEditedGateway(t *testing.T) {
	a := backupTestApp(t)
	payload := backupTestPayload()
	gateway := payload.Profiles[0]
	gateway.ID, gateway.Host, gateway.Name = "gateway", "original.test", "Gateway"
	payload.Profiles[0].ProxyJumpID = gateway.ID
	payload.Profiles = append(payload.Profiles, gateway)
	local := gateway
	local.Host = "replacement.test"
	if err := a.store.SaveProfiles([]types.Profile{local}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.planBackup(payload, "[]", "keep", false); err == nil || !strings.Contains(err.Error(), "jump host changed") {
		t.Fatalf("kept an unrelated gateway for a new profile: %v", err)
	}
	plan, err := a.planBackup(payload, "[]", "copy", false)
	if err != nil {
		t.Fatal(err)
	}
	var profiles []types.Profile
	if err := json.Unmarshal(plan.after["profiles.json"], &profiles); err != nil {
		t.Fatal(err)
	}
	if len(profiles) != 3 || profiles[1].ProxyJumpID != profiles[2].ID || profiles[2].Host != gateway.Host || profiles[1].EndpointID != "" {
		t.Fatal("copy lost the original gateway or persisted a derived endpoint")
	}
}

func TestBackupExportAfterDeletingWorkspaceServer(t *testing.T) {
	a := backupTestApp(t)
	profile := backupTestPayload().Profiles[0]
	deleted := profile
	deleted.ID, deleted.Host = "gone", "deleted.test"
	if err := a.store.SaveProfiles([]types.Profile{profile, deleted}); err != nil {
		t.Fatal(err)
	}
	primary := backupWorkspaceItem{Key: "p:source", Kind: "profile", Target: "source", Title: "Main", Pinned: true, CustomTitle: true}
	second := backupWorkspaceItem{Key: "p:source:terminal:second", Kind: "profile", Target: "source", InstanceID: "second", Title: "Logs"}
	missing := backupWorkspaceItem{Key: "p:gone", Kind: "profile", Target: "gone", Title: "Deleted server"}
	file := backupWorkspaceItem{Key: "f:notes", Kind: "file", Target: filepath.Join(t.TempDir(), "notes.md"), Title: "Notes"}
	saved := []backupWorkspace{
		{ID: "mixed", Name: "Mixed", Items: []backupWorkspaceItem{primary, file, missing}, Active: missing.Key, Layout: &backupWorkspaceLayout{Keys: []string{primary.Key, missing.Key}, Direction: "horizontal", Ratio: 0.4, RowRatio: 0.5}},
		{ID: "empty", Name: "Only deleted", Items: []backupWorkspaceItem{missing}, Active: missing.Key},
		{ID: "intact", Name: "Independent terminals", Items: []backupWorkspaceItem{primary, second, missing}, Active: second.Key, Layout: &backupWorkspaceLayout{Keys: []string{primary.Key, second.Key}, Direction: "vertical", Ratio: 0.6, RowRatio: 0.5}},
	}
	raw, err := json.Marshal(saved)
	if err != nil {
		t.Fatal(err)
	}
	original, err := a.collectBackup(string(raw), false, false)
	if err != nil || len(original.ExportWarnings) != 0 {
		t.Fatalf("valid workspace export failed: %v", err)
	}
	// Profile deletion leaves the browser's saved workspace snapshot unchanged.
	if err := a.store.SaveProfiles([]types.Profile{profile}); err != nil {
		t.Fatal(err)
	}
	before, err := a.store.SnapshotFiles("profiles.json", "commands.json", "settings.json", "known_hosts")
	if err != nil {
		t.Fatal(err)
	}
	payload, err := a.collectBackup(string(raw), false, false)
	if err != nil {
		t.Fatal(err)
	}
	workspaces, err := parseBackupWorkspaces(payload.Workspaces)
	if err != nil || len(workspaces) != 2 {
		t.Fatalf("surviving workspaces were lost: %v", err)
	}
	if !reflect.DeepEqual(workspaces[0].Items, []backupWorkspaceItem{primary, file}) || workspaces[0].Active != primary.Key || workspaces[0].Layout != nil {
		t.Fatal("removed server left invalid workspace focus or layout")
	}
	if !reflect.DeepEqual(workspaces[1].Items, []backupWorkspaceItem{primary, second}) || workspaces[1].Active != second.Key || !reflect.DeepEqual(workspaces[1].Layout, saved[2].Layout) {
		t.Fatal("unaffected terminals or layout changed")
	}
	expectedWarnings := []string{
		"Deleted workspace server skipped: Mixed / Deleted server",
		"Empty workspace skipped: Only deleted",
		"Deleted workspace server skipped: Independent terminals / Deleted server",
	}
	if !reflect.DeepEqual(payload.ExportWarnings, expectedWarnings) {
		t.Fatalf("workspace omissions were not reported: %v", payload.ExportWarnings)
	}
	after, err := a.store.SnapshotFiles("profiles.json", "commands.json", "settings.json", "known_hosts")
	if err != nil || !reflect.DeepEqual(before, after) {
		t.Fatalf("export changed local configuration: %v", err)
	}
	// Warning metadata must also survive serialization and appear at import.
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	var restored backupPayload
	if err := json.Unmarshal(encoded, &restored); err != nil {
		t.Fatal(err)
	}
	plan, err := backupTestApp(t).planBackup(restored, "[]", "keep", false)
	if err != nil {
		t.Fatal(err)
	}
	if plan.preview.WorkspacesAdded != 2 || len(plan.preview.Warnings) < len(expectedWarnings) || !reflect.DeepEqual(plan.preview.Warnings[:len(expectedWarnings)], expectedWarnings) {
		t.Fatal("normalized workspaces or omission warnings did not reach import preview")
	}
}

func TestBackupExportWithOnlyDeletedWorkspaceServers(t *testing.T) {
	a := backupTestApp(t)
	raw := `[{"id":"old","name":"Old","items":[{"key":"p:gone","kind":"profile","target":"gone","title":"Deleted"}],"active":"p:gone"}]`
	payload, err := a.collectBackup(raw, false, false)
	if err != nil || payload.Workspaces != "[]" || !reflect.DeepEqual(payload.ExportWarnings, []string{"Empty workspace skipped: Old"}) {
		t.Fatalf("an obsolete workspace blocked an otherwise valid backup: %v", err)
	}
	invalid := `[{"id":"old","name":"Old","items":[{"key":"p:gone","kind":"profile","target":"gone"}],"active":"not-an-item"}]`
	if _, err := a.collectBackup(invalid, false, false); err == nil {
		t.Fatal("workspace normalization silently accepted malformed data")
	}
}
