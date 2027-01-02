package app

import (
	"context"
	"testing"
	"time"

	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
	"gxShell/internal/desktop"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestReaderLaunchQueueAndWorkspaceAreIndependent(t *testing.T) {
	a, file := markdownFixture(t)
	win := &application.WebviewWindow{}
	ctx := context.WithValue(context.Background(), application.WindowKey, win)
	reader := &desktopView{window: win}
	a.viewWindows = map[string]*desktopView{readerName: reader}
	reader.files.enqueue(file)
	a.workbenchFiles.enqueue("another.txt")
	if a.GetReaderFile(context.Background()) != "" || a.GetStartupFile() != "another.txt" || a.GetReaderFile(ctx) != file {
		t.Fatal("a launch crossed windows")
	}
	a.SetOpenMarkdownFiles(ctx, []string{file, file + ".other.md"})
	if len(a.RestoreTextFiles([]string{file})) != 0 || len(reader.files.open) != 1 {
		t.Fatal("workbench duplicated an open draft or reader claimed an unauthorized path")
	}
	delete(a.viewWindows, readerName)
	if len(a.RestoreTextFiles([]string{file})) != 1 {
		t.Fatal("closed reader blocked workspace restoration")
	}
}

func TestRemoteDocumentSessionFollowsOnlyTheSameEndpointAndInstance(t *testing.T) {
	const file = "/same.txt"
	profile := types.Profile{ID: "prod", Host: "a.example.test", Username: "ops", Port: 22}
	jump := types.Profile{ID: "hop", Host: "jump.example.test", Username: "ops", Port: 22}
	old := types.SessionInfo{
		ID: "first", ProfileID: profile.ID, RuntimeID: "profile:prod:terminal:2", InstanceID: "2",
		EndpointID: sshmanager.EndpointID(profile, jump), Generation: 1, State: types.SessionDisconnected,
	}
	key := remoteDocumentWindowKey(old, file)
	next := old
	next.ID, next.Generation, next.State = "replacement", 2, types.SessionConnected
	if remoteDocumentWindowKey(next, file) != key {
		t.Fatal("reopening after reconnect would create a second editor")
	}
	other := next
	other.ID, other.InstanceID = "sibling", "3"
	if got := remoteDocumentSession(key, file, []types.SessionInfo{other, old, next}); got != next.ID {
		t.Fatalf("selected %q instead of the matching replacement", got)
	}
	if got := remoteDocumentSession(key, "/other.txt", []types.SessionInfo{next}); got != "" {
		t.Fatal("window resolved another file")
	}
	for name, change := range map[string]func(*types.SessionInfo){
		"changed host": func(s *types.SessionInfo) {
			changed := profile
			changed.Host = "b.example.test"
			s.EndpointID = sshmanager.EndpointID(changed, jump)
		},
		"changed jump": func(s *types.SessionInfo) {
			changed := jump
			changed.Port = 2222
			s.EndpointID = sshmanager.EndpointID(profile, changed)
		},
		"different instance": func(s *types.SessionInfo) { s.InstanceID = "3" },
		"different runtime":  func(s *types.SessionInfo) { s.RuntimeID = "profile:other" },
		"missing endpoint":   func(s *types.SessionInfo) { s.EndpointID = "" },
		"disconnected":       func(s *types.SessionInfo) { s.State = types.SessionDisconnected },
	} {
		t.Run(name, func(t *testing.T) {
			candidate := next
			change(&candidate)
			if got := remoteDocumentSession(key, file, []types.SessionInfo{candidate}); got != "" {
				t.Fatalf("picked an unrelated session: %q", got)
			}
		})
	}
	duplicate := next
	duplicate.ID = "duplicate"
	if got := remoteDocumentSession(key, file, []types.SessionInfo{next, duplicate}); got != "" {
		t.Fatal("picked an ambiguous session")
	}
	old.EndpointID, next.EndpointID = "", ""
	if remoteDocumentWindowKey(old, file) == remoteDocumentWindowKey(next, file) {
		t.Fatal("unidentified connections shared a document window")
	}
}

// The window-control bindings run before Wails publishes its context in tests
// (and, in the renderer, until the bindings inject). Every method must be a
// silent no-op there rather than a panic, and the state queries must fail
// closed to "not maximized" so the caption glyph stays on maximize.
func TestWindowControlsAreNoOpsWithoutContext(t *testing.T) {
	a := NewApp()

	a.MinimiseWindow()
	a.CloseWindow()
	a.RequestCloseWindow()
	a.SetWindowBackgroundColour(14, 18, 23)
	if a.ToggleMaximiseWindow() {
		t.Fatal("ToggleMaximiseWindow without a context should report false")
	}
	if a.IsWindowMaximised() {
		t.Fatal("IsWindowMaximised without a context should report false")
	}
	if a.forceClose.Load() {
		t.Fatal("CloseWindow without a context must not arm the confirmed-close bypass")
	}
}

// The close gate has three states, each load-bearing: before domReady there is
// no renderer to consult (and nothing to lose), so close proceeds; after
// domReady every close is routed through the renderer's unsaved-work check;
// and CloseWindow's confirmed quit must not be re-gated — Wails' Quit consults
// OnBeforeClose too, so without the force flag the app could never exit.
func TestBeforeCloseGateStates(t *testing.T) {
	a := NewApp()

	if a.beforeClose(context.Background()) {
		t.Fatal("close before domReady should proceed: there is no renderer to ask")
	}

	a.frontendReady.Store(true)
	if !a.beforeClose(context.Background()) {
		t.Fatal("close after domReady should be blocked pending the renderer's unsaved-work check")
	}

	a.forceClose.Store(true)
	if a.beforeClose(context.Background()) {
		t.Fatal("a confirmed quit must not be blocked again")
	}
}

func TestOnlyTheWorkbenchCanClaimAQuickConnection(t *testing.T) {
	a := NewApp()
	main := &application.WebviewWindow{}
	child := &application.WebviewWindow{}
	a.ctx.Set(desktop.WithWindow(context.Background(), main))
	mainCtx := context.WithValue(context.Background(), application.WindowKey, main)
	childCtx := context.WithValue(context.Background(), application.WindowKey, child)
	req := &quickWindowRequest{id: "once", profile: &types.Profile{Host: "example.test"}, claimed: make(chan struct{}), result: make(chan string, 1)}
	a.quickRequest = req
	if _, err := a.TakeQuickConnection(childCtx, req.id); err == nil {
		t.Fatal("another renderer claimed the connection")
	}
	if _, err := a.TakeQuickConnection(mainCtx, "old"); err == nil {
		t.Fatal("an old request claimed the connection")
	}
	profile, err := a.TakeQuickConnection(mainCtx, req.id)
	if err != nil || profile.Host != "example.test" {
		t.Fatalf("claim failed: %v", err)
	}
	if _, err := a.TakeQuickConnection(mainCtx, req.id); err == nil {
		t.Fatal("request was claimed twice")
	}

	a.FinishQuickConnection(childCtx, req.id, "unexpected")
	a.FinishQuickConnection(mainCtx, req.id, "done")
	select {
	case got := <-req.result:
		if got != "done" {
			t.Fatalf("wrong completion: %q", got)
		}
	default:
		t.Fatal("no completion")
	}
}

func TestOtherWindowsCannotReadOrResolveApproval(t *testing.T) {
	app := NewApp()
	id, result := app.approvalPanel.register(cliApprovalPanelRequest{Items: []cliApprovalItem{{ID: "one"}}})
	ctx := context.WithValue(context.Background(), application.WindowKey, &application.WebviewWindow{})
	if _, err := app.GetWindowApproval(ctx); err == nil {
		t.Fatal("another window read the approval")
	}
	if err := app.ResolveCliApproval(ctx, id, []string{"one"}); err == nil {
		t.Fatal("another window answered the approval")
	}
	select {
	case <-result:
		t.Fatal("an unauthorized decision was delivered")
	default:
	}
}

func TestWindowThemeOptionsMatchLightAndDarkPalettes(t *testing.T) {
	light := application.WebviewWindowOptions{URL: "/?connection=new"}
	applyWindowThemeOptions(&light, "Light")
	if light.Windows.Theme != application.Light {
		t.Fatalf("Light theme windows mode = %v, want Light", light.Windows.Theme)
	}
	if light.BackgroundColour != application.NewRGB(230, 235, 242) {
		t.Fatalf("Light background = %+v", light.BackgroundColour)
	}
	if light.Windows.CustomTheme.LightModeActive == nil || light.Windows.CustomTheme.LightModeActive.TitleBarColour == nil {
		t.Fatal("expected LightModeActive custom titlebar theme")
	}

	dark := application.WebviewWindowOptions{URL: "/?terminal=t1"}
	applyWindowThemeOptions(&dark, "Dark")
	if dark.Windows.Theme != application.Dark {
		t.Fatalf("Dark theme windows mode = %v, want Dark", dark.Windows.Theme)
	}
	if dark.Windows.CustomTheme.DarkModeActive == nil || dark.Windows.CustomTheme.DarkModeActive.TitleBarColour == nil {
		t.Fatal("expected DarkModeActive custom titlebar theme")
	}

	// Verify 0x00BBGGRR COLORREF encoding (R=0x10, G=0x12, B=0x17 -> 0x00171210).
	if got := *dark.Windows.CustomTheme.DarkModeActive.TitleBarColour; got != 0x00171210 {
		t.Fatalf("Dark titlebar COLORREF = 0x%08x, want 0x00171210", got)
	}

	contrast := application.WebviewWindowOptions{URL: "/"}
	applyWindowThemeOptions(&contrast, "Slate Contrast")
	if contrast.Windows.Theme != application.Light {
		t.Fatalf("Slate Contrast windows mode = %v, want Light", contrast.Windows.Theme)
	}

	if got := appendURLThemeParam("/?connection=edit&id=p1", "Yuzu Study"); got != "/?connection=edit&id=p1&theme=Yuzu+Study" {
		t.Fatalf("appendURLThemeParam = %q", got)
	}
	if got := appendURLThemeParam("", "Unknown"); got != "/?theme=Light" {
		t.Fatalf("appendURLThemeParam fallback = %q", got)
	}
}

func TestRevealWindowIsSafeWithoutLiveWindow(t *testing.T) {
	a := NewApp()
	a.RevealWindow(context.Background())
	unknown := context.WithValue(context.Background(), application.WindowKey, &application.WebviewWindow{})
	a.RevealWindow(unknown)
}

func TestDelayedRevealIgnoresClosedReusableWindow(t *testing.T) {
	a := NewApp()
	view := &desktopView{reusable: true, hiddenReusable: true, pendingMaximise: true}
	a.viewWindows = map[string]*desktopView{"settings": view}
	a.revealViewByKey("settings", view, false)
	if view.revealed || !view.pendingMaximise {
		t.Fatal("delayed reveal consumed a hidden window's next open")
	}
	view.hiddenReusable = false
	a.revealViewByKey("settings", view, true)
	if !view.revealed || view.pendingMaximise {
		t.Fatal("explicit reopen should reveal the window and apply its saved layout")
	}
}

func TestOpenTerminalWindowFocusesDisconnectedView(t *testing.T) {
	a := NewApp()
	// The transport has gone away, but the detached terminal still owns its
	// scrollback and reconnect button. Use the reveal state without a native UI.
	terminal := &desktopView{revealed: true, pendingMaximise: true}
	panel := &desktopView{}
	a.viewWindows = map[string]*desktopView{"terminal-old": terminal, "sftp-old": panel}
	if err := a.OpenTerminalWindow("old", "Server"); err != nil {
		t.Fatalf("focus detached terminal: %v", err)
	}
	if terminal.pendingMaximise || panel.revealed {
		t.Fatal("expected a forced reveal of the existing terminal only")
	}
	delete(a.viewWindows, "terminal-old")
	if err := a.OpenTerminalWindow("old", "Server"); err == nil {
		t.Fatal("opening a new terminal requires a live session")
	}
}

func TestSyncOpenWindowThemesUpdatesCachedThemeAndChromeColors(t *testing.T) {
	a := NewApp()
	a.syncOpenWindowThemes("Dark")
	if got := a.currentThemeName(); got != "Dark" {
		t.Fatalf("currentThemeName = %q, want Dark", got)
	}

	spec := resolveWindowThemeSpec("Dark")
	activeBar, activeText, activeBorder := spec.chromeColors(true)
	inactiveBar, inactiveText, inactiveBorder := spec.chromeColors(false)
	if activeBar == inactiveBar || activeText == inactiveText {
		t.Fatalf("expected active and inactive chrome colors to differ: active=(0x%x, 0x%x) inactive=(0x%x, 0x%x)", activeBar, activeText, inactiveBar, inactiveText)
	}
	if activeBorder != inactiveBorder {
		t.Fatalf("expected consistent border color, got 0x%x vs 0x%x", activeBorder, inactiveBorder)
	}

	a.syncOpenWindowThemes("Light")
	if got := a.currentThemeName(); got != "Light" {
		t.Fatalf("currentThemeName after switch = %q, want Light", got)
	}

	a.updateWindowRuntimePrefs("Yuzu Study", "zh-CN", 115)
	theme, lang, scale := a.windowRuntimePrefs()
	if theme != "Yuzu Study" || lang != "zh-CN" || scale != 115 {
		t.Fatalf("windowRuntimePrefs = (%q, %q, %d)", theme, lang, scale)
	}
	if got := appendURLWindowParams("/?connection=quick", theme, lang); got != "/?connection=quick&lang=zh-CN&theme=Yuzu+Study" {
		t.Fatalf("appendURLWindowParams = %q", got)
	}
}

func TestOpenSettingsWindowReusableVisibilityAndQuickTarget(t *testing.T) {
	a := NewApp()
	if err := a.OpenSettingsWindow("Settings"); err == nil {
		t.Fatal("OpenSettingsWindow without desktop should fail cleanly")
	}

	a.windowMu.Lock()
	a.viewWindows = map[string]*desktopView{
		"settings":         {form: true, reusable: true, hiddenReusable: true},
		"connection-quick": {form: true, reusable: true, hiddenReusable: false},
		"sftp-s1":          {form: false, reusable: false, hiddenReusable: false},
	}
	visible := a.visibleViewCountLocked()
	a.windowMu.Unlock()
	if visible != 2 {
		t.Fatalf("visibleViewCountLocked = %d, want 2 (hidden reusable excluded)", visible)
	}

	if u, h, p, ok := parseQuickTarget("ubuntu@prod.example.com:2222"); !ok || u != "ubuntu" || h != "prod.example.com" || p != 2222 {
		t.Fatalf("parseQuickTarget IPv4/host:port = (%q, %q, %d, %v)", u, h, p, ok)
	}
	if u, h, p, ok := parseQuickTarget("root@10.0.0.5"); !ok || u != "root" || h != "10.0.0.5" || p != 22 {
		t.Fatalf("parseQuickTarget default port = (%q, %q, %d, %v)", u, h, p, ok)
	}
	if u, h, p, ok := parseQuickTarget("admin@[::1]:2200"); !ok || u != "admin" || h != "::1" || p != 2200 {
		t.Fatalf("parseQuickTarget IPv6 = (%q, %q, %d, %v)", u, h, p, ok)
	}
	if u, h, p, ok := parseQuickTarget("root@2001:db8::1"); !ok || u != "root" || h != "2001:db8::1" || p != 22 {
		t.Fatalf("unexpected IPv6 target %q %q %d", u, h, p)
	}
	if u, h, p, ok := parseQuickTarget("alice@corp.com@[fe80::1%eth0]:2222"); !ok || u != "alice@corp.com" || h != "fe80::1%eth0" || p != 2222 {
		t.Fatalf("unexpected scoped target %q %q %d", u, h, p)
	}
	for _, bad := range []string{"", "justhost", "@host", "user@", "user@host:99999", "user@host:0", "user name@host", "root@2001::db8::1"} {
		if _, _, _, ok := parseQuickTarget(bad); ok {
			t.Fatalf("parseQuickTarget(%q) should have failed", bad)
		}
	}
}

func TestSelectTrayQuickProfilesAndLanguageLabels(t *testing.T) {
	now := time.Now()
	profiles := []types.Profile{
		{ID: "p-old", Name: "Old", Host: "old.test", LastConnectedAt: now.Add(-2 * time.Hour)},
		{ID: "p-recent", Name: "Recent", Host: "recent.test", LastConnectedAt: now.Add(-5 * time.Minute)},
		{ID: "p-fav", Name: "Prod", Host: "prod.test", Favorite: true},
		{ID: "p-empty", Name: "Broken", Host: ""},
	}
	got := selectTrayQuickProfiles(profiles, 8)
	if len(got) != 3 {
		t.Fatalf("len(selectTrayQuickProfiles) = %d, want 3", len(got))
	}
	if got[0].ID != "p-fav" || got[1].ID != "p-recent" || got[2].ID != "p-old" {
		t.Fatalf("unexpected ranking: %q, %q, %q", got[0].ID, got[1].ID, got[2].ID)
	}
	if label := trayProfileLabel(got[0]); label != "★ Prod (prod.test)" {
		t.Fatalf("trayProfileLabel(fav) = %q", label)
	}
	zh := trayLabelsForLanguage("zh-CN")
	en := trayLabelsForLanguage("en")
	if zh.quickConnect == en.quickConnect || zh.settings == en.settings {
		t.Fatalf("expected distinct localized tray labels: zh=%+v en=%+v", zh, en)
	}
}
