package config

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gxShell/backend/types"
)

// newTestStore builds a Store rooted at a temp dir without touching the real
// user config directory.
func newTestStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "logs"), 0755); err != nil {
		t.Fatal(err)
	}
	return &Store{dir: dir}
}

func writeSettingsJSON(t *testing.T, s *Store, raw string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(s.dir, "settings.json"), []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestCleanupBackupsOnlyRemovesMigratedPlaintext(t *testing.T) {
	s, err := NewStoreAt(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string]string{
		"settings.json.bak": `{"ai":{"apiKey":"legacy"}}`,
		"profiles.json.bak": `[{"privateKeyPassphrase":"legacy"}]`,
		"notes.bak":         "unrelated",
	} {
		if err := os.WriteFile(filepath.Join(s.dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s.CleanupBackups()
	for _, name := range []string{"settings.json.bak", "profiles.json.bak"} {
		if _, err := os.Stat(filepath.Join(s.dir, name)); !os.IsNotExist(err) {
			t.Fatalf("legacy backup %q still present: %v", name, err)
		}
	}
	if err := s.SaveProfiles([]types.Profile{{ID: "next"}}); err != nil {
		t.Fatal(err)
	}
	s.CleanupBackups()
	for _, name := range []string{"notes.bak", "profiles.json.bak"} {
		if _, err := os.Stat(filepath.Join(s.dir, name)); err != nil {
			t.Fatalf("lost backup %q: %v", name, err)
		}
	}
}

func TestDefaultSettingsDoesNotRestoreWorkspace(t *testing.T) {
	if DefaultSettings().RestoreWorkspace {
		t.Fatal("workspace restore must remain opt-in")
	}
}

func TestInterfaceScalePreservesTerminalFontSize(t *testing.T) {
	store := newTestStore(t)
	writeSettingsJSON(t, store, `{"terminal":{"fontSize":17}}`)
	old, err := store.GetSettings()
	if err != nil || old.UIScale != 100 || old.Terminal.FontSize != 17 {
		t.Fatalf("legacy settings: scale=%d font=%d err=%v", old.UIScale, old.Terminal.FontSize, err)
	}
	for input, want := range map[int]int{90: 90, 100: 100, 110: 110, 125: 125, -1: 100, 10000: 100} {
		old.UIScale = input
		if err := store.SaveSettings(old); err != nil {
			t.Fatal(err)
		}
		got, err := store.GetSettings()
		if err != nil || got.UIScale != want || got.Terminal.FontSize != 17 {
			t.Errorf("input %d: scale=%d font=%d err=%v", input, got.UIScale, got.Terminal.FontSize, err)
		}
	}
}

func TestDefaultSettingsRequireNetworkAndCliOptIn(t *testing.T) {
	settings := DefaultSettings()
	if settings.CliServerEnabled {
		t.Fatal("CLI server must be disabled by default")
	}
	if settings.UpdateCheckEnabled {
		t.Fatal("startup update check must be disabled by default")
	}
	if settings.ConsentDefaultsVersion != currentConsentDefaultsVersion {
		t.Fatalf("consent defaults version=%d, want %d", settings.ConsentDefaultsVersion, currentConsentDefaultsVersion)
	}
}

func readCliServerEnabled(t *testing.T, s *Store) (value bool, present bool) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(s.dir, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		t.Fatal(err)
	}
	field, ok := raw["cliServerEnabled"]
	if !ok {
		return false, false
	}
	if err := json.Unmarshal(field, &value); err != nil {
		t.Fatal(err)
	}
	return value, true
}

// A settings.json written before the safer consent defaults must explicitly
// disable the CLI server, even when the old version had persisted true.
func TestMigrateSettingsDefaultsDisablesLegacyCliServer(t *testing.T) {
	s := newTestStore(t)
	writeSettingsJSON(t, s, `{"themeName":"Light","monitorEnabled":true,"cliServerEnabled":true}`)

	s.MigrateSettingsDefaults()

	value, present := readCliServerEnabled(t, s)
	if !present {
		t.Fatal("cliServerEnabled was not written")
	}
	if value {
		t.Fatal("legacy CLI server setting should migrate to false")
	}
}

func TestMigrateSettingsDefaultsPreservesLegacyCliOptIn(t *testing.T) {
	s := newTestStore(t)
	if err := s.SaveProfiles([]types.Profile{{ID: "prod", CliEnabled: true}}); err != nil {
		t.Fatal(err)
	}
	writeSettingsJSON(t, s, `{"themeName":"Light","cliServerEnabled":true,"updateCheckEnabled":true}`)

	s.MigrateSettingsDefaults()
	got, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if !got.CliServerEnabled {
		t.Fatal("legacy global CLI opt-in should be preserved when a profile is explicitly enabled")
	}
	if got.UpdateCheckEnabled {
		t.Fatal("update checks must still migrate to the safer default")
	}
}

func TestMigrateSettingsDefaultsPreservesPreSwitchCliOptIn(t *testing.T) {
	s := newTestStore(t)
	if err := s.SaveProfiles([]types.Profile{{ID: "prod", CliEnabled: true}}); err != nil {
		t.Fatal(err)
	}
	writeSettingsJSON(t, s, `{"themeName":"Light","updateCheckEnabled":true}`)

	s.MigrateSettingsDefaults()
	got, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if !got.CliServerEnabled {
		t.Fatal("pre-switch profile opt-in should preserve CLI availability")
	}
}

func TestMigrateSettingsDefaultsPreservesExplicitGlobalCliOptOut(t *testing.T) {
	s := newTestStore(t)
	if err := s.SaveProfiles([]types.Profile{{ID: "prod", CliEnabled: true}}); err != nil {
		t.Fatal(err)
	}
	writeSettingsJSON(t, s, `{"themeName":"Light","cliServerEnabled":false}`)

	s.MigrateSettingsDefaults()
	got, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if got.CliServerEnabled {
		t.Fatal("explicit global CLI opt-out must override a profile opt-in")
	}
}

// The migration rewrites the whole file, so fields the old settings.json did
// not contain must come back as their real defaults, not Go zero values. A file
// that predates, say, the connectionTimeout/terminal additions must not have
// those silently zeroed when cliServerEnabled is backfilled.
func TestMigrateSettingsDefaultsPreservesOtherDefaults(t *testing.T) {
	s := newTestStore(t)
	// A sparse, pre-existing file: only a couple of keys, no numeric/terminal
	// fields and no cliServerEnabled.
	writeSettingsJSON(t, s, `{"themeName":"Dark","monitorEnabled":false}`)

	s.MigrateSettingsDefaults()

	got, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	def := DefaultSettings()
	if got.ConnectionTimeout != def.ConnectionTimeout {
		t.Fatalf("connectionTimeout zeroed: got %d, want %d", got.ConnectionTimeout, def.ConnectionTimeout)
	}
	if got.MonitorIntervalSec != def.MonitorIntervalSec {
		t.Fatalf("monitorIntervalSec zeroed: got %d, want %d", got.MonitorIntervalSec, def.MonitorIntervalSec)
	}
	if got.Terminal.FontSize != def.Terminal.FontSize {
		t.Fatalf("terminal.fontSize zeroed: got %v, want %v", got.Terminal.FontSize, def.Terminal.FontSize)
	}
	if got.Terminal.ScrollbackLines != def.Terminal.ScrollbackLines {
		t.Fatalf("terminal.scrollbackLines zeroed: got %v, want %v", got.Terminal.ScrollbackLines, def.Terminal.ScrollbackLines)
	}
	// The values that WERE in the file must be respected, not overwritten.
	if got.ThemeName != "Dark" {
		t.Fatalf("themeName overwritten: got %q, want Dark", got.ThemeName)
	}
	if got.MonitorEnabled {
		t.Fatal("monitorEnabled overwritten: explicit false became true")
	}
	if got.CliServerEnabled {
		t.Fatal("legacy cliServerEnabled should migrate to false")
	}
}

// A user who explicitly disabled the CLI server must keep it disabled; the
// migration must not clobber an existing false.
func TestMigrateSettingsDefaultsPreservesExplicitFalse(t *testing.T) {
	s := newTestStore(t)
	writeSettingsJSON(t, s, `{"themeName":"Light","cliServerEnabled":false}`)

	s.MigrateSettingsDefaults()

	value, present := readCliServerEnabled(t, s)
	if !present {
		t.Fatal("cliServerEnabled disappeared")
	}
	if value {
		t.Fatal("explicit false must be preserved")
	}
}

func TestMigrateSettingsDefaultsBackfillsNestedTerminalFields(t *testing.T) {
	s := newTestStore(t)
	writeSettingsJSON(t, s, `{
		"themeName":"Dark",
		"cliServerEnabled":true,
		"smartHighlight":true,
		"updateCheckEnabled":true,
		"terminal":{"fontSize":16,"cursorBlink":false}
	}`)

	s.MigrateSettingsDefaults()

	got, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	def := DefaultSettings()
	if got.Terminal.FontSize != 16 {
		t.Fatalf("explicit terminal.fontSize overwritten: got %d", got.Terminal.FontSize)
	}
	if got.Terminal.CursorBlink {
		t.Fatal("explicit terminal.cursorBlink=false overwritten")
	}
	if got.Terminal.LineHeight != def.Terminal.LineHeight {
		t.Fatalf("terminal.lineHeight not backfilled: got %v, want %v", got.Terminal.LineHeight, def.Terminal.LineHeight)
	}
	if got.Terminal.CursorStyle != def.Terminal.CursorStyle {
		t.Fatalf("terminal.cursorStyle not backfilled: got %q, want %q", got.Terminal.CursorStyle, def.Terminal.CursorStyle)
	}
	if got.Terminal.ScrollbackLines != def.Terminal.ScrollbackLines {
		t.Fatalf("terminal.scrollbackLines not backfilled: got %d, want %d", got.Terminal.ScrollbackLines, def.Terminal.ScrollbackLines)
	}
}

func readBoolField(t *testing.T, s *Store, key string) (value bool, present bool) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(s.dir, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		t.Fatal(err)
	}
	field, ok := raw[key]
	if !ok {
		return false, false
	}
	if err := json.Unmarshal(field, &value); err != nil {
		t.Fatal(err)
	}
	return value, true
}

// A settings.json written before the safer consent defaults must disable the
// startup update request, even when the old version had persisted true.
func TestMigrateSettingsDefaultsDisablesLegacyUpdateCheck(t *testing.T) {
	s := newTestStore(t)
	writeSettingsJSON(t, s, `{"themeName":"Light","cliServerEnabled":true,"smartHighlight":true,"updateCheckEnabled":true}`)

	s.MigrateSettingsDefaults()

	value, present := readBoolField(t, s, "updateCheckEnabled")
	if !present {
		t.Fatal("updateCheckEnabled was not written")
	}
	if value {
		t.Fatal("legacy updateCheckEnabled should migrate to false")
	}
}

// Someone who turned the update check off is opting out of the app's only
// unprompted network request. That must survive a restart.
func TestMigrateSettingsDefaultsPreservesUpdateCheckOptOut(t *testing.T) {
	s := newTestStore(t)
	writeSettingsJSON(t, s, `{"themeName":"Light","updateCheckEnabled":false}`)

	s.MigrateSettingsDefaults()

	value, present := readBoolField(t, s, "updateCheckEnabled")
	if !present {
		t.Fatal("updateCheckEnabled disappeared")
	}
	if value {
		t.Fatal("explicit false must be preserved")
	}
}

func TestMigrateSettingsDefaultsIsOneTime(t *testing.T) {
	s := newTestStore(t)
	writeSettingsJSON(t, s, `{"themeName":"Light","cliServerEnabled":true,"updateCheckEnabled":true}`)
	s.MigrateSettingsDefaults()
	settings, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	settings.CliServerEnabled = true
	settings.UpdateCheckEnabled = true
	if err := s.SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	s.MigrateSettingsDefaults()
	got, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if !got.CliServerEnabled || !got.UpdateCheckEnabled {
		t.Fatal("explicit opt-ins must survive subsequent startup migrations")
	}
}

func TestMigrateSettingsDefaultsNoFileIsNoOp(t *testing.T) {
	s := newTestStore(t)
	// No settings.json on disk.
	s.MigrateSettingsDefaults()
	if _, err := os.Stat(filepath.Join(s.dir, "settings.json")); !os.IsNotExist(err) {
		t.Fatal("migration should not create settings.json when none exists")
	}
}

// GetSettings must round-trip the new flag.
func TestSaveAndGetSettingsRoundTripCliFlag(t *testing.T) {
	s := newTestStore(t)
	settings := DefaultSettings()
	settings.CliServerEnabled = false
	if err := s.SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	got, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if got.CliServerEnabled {
		t.Fatal("CliServerEnabled should persist as false")
	}
}

func TestSettingsLineHeightNormalization(t *testing.T) {
	tests := []struct {
		name  string
		value float64
		want  float64
	}{
		{name: "minimum", value: 1, want: 1},
		{name: "middle", value: 1.75, want: 1.75},
		{name: "maximum", value: 2.5, want: 2.5},
		{name: "zero", value: 0, want: 1.25},
		{name: "below minimum", value: 0.99, want: 1.25},
		{name: "negative", value: -1, want: 1.25},
		{name: "above maximum", value: 2.51, want: 1.25},
		{name: "nan", value: math.NaN(), want: 1.25},
		{name: "positive infinity", value: math.Inf(1), want: 1.25},
		{name: "negative infinity", value: math.Inf(-1), want: 1.25},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := newTestStore(t)
			settings := DefaultSettings()
			settings.Terminal.LineHeight = tc.value
			if err := s.SaveSettings(settings); err != nil {
				t.Fatal(err)
			}
			got, err := s.GetSettings()
			if err != nil {
				t.Fatal(err)
			}
			if got.Terminal.LineHeight != tc.want {
				t.Fatalf("lineHeight=%v, want %v", got.Terminal.LineHeight, tc.want)
			}
		})
	}
}

func TestSettingsFontSizeNormalization(t *testing.T) {
	tests := []struct {
		name  string
		value int
		want  int
	}{
		{name: "minimum", value: 9, want: 9},
		{name: "middle", value: 16, want: 16},
		{name: "maximum", value: 30, want: 30},
		{name: "zero", value: 0, want: 14},
		{name: "below minimum", value: 8, want: 14},
		{name: "negative", value: -1, want: 14},
		{name: "above maximum", value: 31, want: 14},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := newTestStore(t)
			settings := DefaultSettings()
			settings.Terminal.FontSize = tc.value
			if err := s.SaveSettings(settings); err != nil {
				t.Fatal(err)
			}
			got, err := s.GetSettings()
			if err != nil {
				t.Fatal(err)
			}
			if got.Terminal.FontSize != tc.want {
				t.Fatalf("fontSize=%d, want %d", got.Terminal.FontSize, tc.want)
			}
		})
	}
}

func TestSettingsScrollbackNormalization(t *testing.T) {
	tests := []struct {
		name  string
		value int
		want  int
	}{
		{name: "minimum", value: 500, want: 500},
		{name: "middle", value: 12000, want: 12000},
		{name: "maximum", value: 200000, want: 200000},
		{name: "zero", value: 0, want: 5000},
		{name: "below minimum", value: 499, want: 5000},
		{name: "negative", value: -1, want: 5000},
		{name: "above maximum", value: 200001, want: 5000},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := newTestStore(t)
			settings := DefaultSettings()
			settings.Terminal.ScrollbackLines = tc.value
			if err := s.SaveSettings(settings); err != nil {
				t.Fatal(err)
			}
			got, err := s.GetSettings()
			if err != nil {
				t.Fatal(err)
			}
			if got.Terminal.ScrollbackLines != tc.want {
				t.Fatalf("scrollbackLines=%d, want %d", got.Terminal.ScrollbackLines, tc.want)
			}
		})
	}
}

func TestSettingsCursorStyleNormalization(t *testing.T) {
	tests := []struct {
		name  string
		value string
		want  string
	}{
		{name: "block", value: "block", want: "block"},
		{name: "underline", value: "underline", want: "underline"},
		{name: "bar", value: "bar", want: "bar"},
		{name: "empty", value: "", want: "block"},
		{name: "unknown", value: "beam", want: "block"},
		{name: "wrong case", value: "Bar", want: "block"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := newTestStore(t)
			settings := DefaultSettings()
			settings.Terminal.CursorStyle = tc.value
			if err := s.SaveSettings(settings); err != nil {
				t.Fatal(err)
			}
			got, err := s.GetSettings()
			if err != nil {
				t.Fatal(err)
			}
			if got.Terminal.CursorStyle != tc.want {
				t.Fatalf("cursorStyle=%q, want %q", got.Terminal.CursorStyle, tc.want)
			}
		})
	}
}

func TestGetSettingsNormalizesHandEditedTerminalValues(t *testing.T) {
	s := newTestStore(t)
	writeSettingsJSON(t, s, `{
		"terminal": {
			"fontSize": 0,
			"lineHeight": 0.5,
			"scrollbackLines": 250000,
			"cursorStyle": "beam"
		}
	}`)

	got, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	defaults := DefaultSettings()
	if got.Terminal.FontSize != defaults.Terminal.FontSize {
		t.Fatalf("fontSize=%d, want %d", got.Terminal.FontSize, defaults.Terminal.FontSize)
	}
	if got.Terminal.LineHeight != defaults.Terminal.LineHeight {
		t.Fatalf("lineHeight=%v, want %v", got.Terminal.LineHeight, defaults.Terminal.LineHeight)
	}
	if got.Terminal.ScrollbackLines != defaults.Terminal.ScrollbackLines {
		t.Fatalf("scrollbackLines=%d, want %d", got.Terminal.ScrollbackLines, defaults.Terminal.ScrollbackLines)
	}
	if got.Terminal.CursorStyle != defaults.Terminal.CursorStyle {
		t.Fatalf("cursorStyle=%q, want %q", got.Terminal.CursorStyle, defaults.Terminal.CursorStyle)
	}
}

func TestOversizedCommandSavePreservesReadableConfig(t *testing.T) {
	s := newTestStore(t)
	for _, name := range []string{"previous", "current"} {
		if err := s.SaveCommands([]types.CommandTemplate{{Name: name}}); err != nil {
			t.Fatal(err)
		}
	}
	// A command within the limit can exceed it after JSON escaping.
	if err := s.SaveCommands([]types.CommandTemplate{{Command: strings.Repeat("<", maxConfigFileSize/5)}}); err == nil {
		t.Fatal("accepted oversized configuration")
	}
	for _, store := range []*Store{s, {dir: s.dir}} {
		got, err := store.ListCommands()
		if err != nil || len(got) != 1 || got[0].Name != "current" {
			t.Fatalf("lost current configuration: %v", err)
		}
	}
	backup, err := os.ReadFile(filepath.Join(s.dir, "commands.json.bak"))
	if err != nil || !strings.Contains(string(backup), "previous") {
		t.Fatalf("backup was replaced: %v", err)
	}
}

func TestMigrateCommandDefaultsDoesNotReseedExistingLibrary(t *testing.T) {
	s := newTestStore(t)
	commands := []types.CommandTemplate{
		{
			ID:          "edited-builtin",
			Name:        "查看磁盘",
			Command:     "df -hT",
			Category:    "Custom",
			Description: "user edited",
		},
		{
			ID:       "custom-2",
			Name:     "自定义巡检",
			Command:  "echo ok",
			Category: "Custom",
		},
	}
	if err := s.SaveCommands(commands); err != nil {
		t.Fatal(err)
	}

	s.MigrateCommandDefaults()
	got, err := s.ListCommands()
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != len(commands) {
		t.Fatalf("startup reseeded deleted commands: got %d commands, want %d", len(got), len(commands))
	}
	if got[0].ID != "edited-builtin" || got[0].Command != "df -hT" || got[0].Description != "user edited" {
		t.Fatalf("edited command was changed during startup: %#v", got[0])
	}
	if got[1].ID != "custom-2" || got[1].Command != "echo ok" {
		t.Fatalf("custom command was changed during startup: %#v", got[1])
	}

	s.MigrateCommandDefaults()
	again, err := s.ListCommands()
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != len(got) {
		t.Fatal("migration should be idempotent")
	}
}

func TestNewStoreSeedsCommandsOnlyWhenFileIsMissing(t *testing.T) {
	s, err := NewStoreAt(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	commands, err := s.ListCommands()
	if err != nil {
		t.Fatal(err)
	}
	if len(commands) == 0 {
		t.Fatal("new stores should receive the initial built-in command library")
	}

	if err := s.SaveCommands([]types.CommandTemplate{}); err != nil {
		t.Fatal(err)
	}
	s.MigrateCommandDefaults()
	commands, err = s.ListCommands()
	if err != nil {
		t.Fatal(err)
	}
	if len(commands) != 0 {
		t.Fatal("an intentionally emptied command library must stay empty")
	}
}

func TestSaveProfilesStripsLegacyAndSecrets(t *testing.T) {
	s := newTestStore(t)
	profiles := []types.Profile{{
		ID:         "p1",
		CliEnabled: true,
		CliAlias:   "prod",
		Password:   "secret",
	}}
	if err := s.SaveProfiles(profiles); err != nil {
		t.Fatal(err)
	}
	got, err := s.ListProfiles()
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("got %d profiles", len(got))
	}
	if got[0].Password != "" {
		t.Fatal("password must not be persisted to profiles.json")
	}
	if !got[0].CliEnabled || got[0].CliAlias != "prod" {
		t.Fatalf("CLI fields not persisted: %#v", got[0])
	}
}

func TestSaveProfilesPreservingSecretsRetainsOnlyListedProfiles(t *testing.T) {
	s := newTestStore(t)
	profiles := []types.Profile{
		{ID: "keep", Password: "retry-password", PrivateKeyPassphrase: "retry-passphrase"},
		{ID: "clear", Password: "clear-password", PrivateKeyPassphrase: "clear-passphrase"},
	}
	if err := s.SaveProfilesPreservingSecrets(profiles, map[string]bool{"keep": true}); err != nil {
		t.Fatal(err)
	}
	got, err := s.ListProfiles()
	if err != nil {
		t.Fatal(err)
	}
	if got[0].Password != "retry-password" || got[0].PrivateKeyPassphrase != "retry-passphrase" {
		t.Fatalf("preserved profile credentials were not retained: %#v", got[0])
	}
	if got[1].Password != "" || got[1].PrivateKeyPassphrase != "" {
		t.Fatalf("unpreserved profile credentials were not stripped: %#v", got[1])
	}
}

func TestKeepAliveAndRightClickNormalization(t *testing.T) {
	defaults := DefaultSettings()
	if defaults.KeepAliveIntervalSec != 30 {
		t.Fatalf("default keepAliveIntervalSec = %d, want 30", defaults.KeepAliveIntervalSec)
	}
	if defaults.Terminal.RightClickAction != "menu" {
		t.Fatalf("default rightClickAction = %q, want menu", defaults.Terminal.RightClickAction)
	}

	cases := []struct {
		in   int
		want int
	}{
		{-5, 30},
		{0, 0},
		{5, 10},
		{10, 10},
		{45, 45},
		{999, 300},
	}
	for _, tc := range cases {
		got := NormalizeSettings(types.AppSettings{KeepAliveIntervalSec: tc.in})
		if got.KeepAliveIntervalSec != tc.want {
			t.Fatalf("NormalizeSettings(keepAlive=%d) = %d, want %d", tc.in, got.KeepAliveIntervalSec, tc.want)
		}
	}

	for _, action := range []string{"menu", "paste", "smart"} {
		got := NormalizeTerminalSettings(types.TerminalSettings{RightClickAction: action})
		if got.RightClickAction != action {
			t.Fatalf("NormalizeTerminalSettings(rightClick=%q) = %q", action, got.RightClickAction)
		}
	}
	if got := NormalizeTerminalSettings(types.TerminalSettings{RightClickAction: "bogus"}); got.RightClickAction != "menu" {
		t.Fatalf("invalid rightClickAction normalized to %q, want menu", got.RightClickAction)
	}

	// Legacy settings.json missing keepAliveIntervalSec gets backfilled to 30s,
	// whereas an explicit 0 (disabled) is preserved across migration.
	s := newTestStore(t)
	writeSettingsJSON(t, s, `{"themeName":"Dark","smartHighlight":true,"consentDefaultsVersion":1,"terminal":{"fontFamily":"Mono","fontSize":14,"lineHeight":1.25,"cursorStyle":"block","cursorBlink":true,"themeName":"Dark","backgroundOpacity":1,"scrollbackLines":5000}}`)
	s.MigrateSettingsDefaults()
	got, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if got.KeepAliveIntervalSec != 30 {
		t.Fatalf("migrated keepAliveIntervalSec = %d, want 30", got.KeepAliveIntervalSec)
	}

	got.KeepAliveIntervalSec = 0
	if err := s.SaveSettings(got); err != nil {
		t.Fatal(err)
	}
	s.MigrateSettingsDefaults()
	reloaded, err := s.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.KeepAliveIntervalSec != 0 {
		t.Fatalf("explicit keepAliveIntervalSec=0 overwritten to %d", reloaded.KeepAliveIntervalSec)
	}
}
