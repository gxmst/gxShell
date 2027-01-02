package app

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"gxShell/backend/types"
	runtime "gxShell/internal/desktop"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// Window chrome controls for the frameless top bar (AppTopBar.tsx). With
// Frameless enabled there is no native caption, so minimise / maximise /
// close and the drag surface are frontend concerns; these bound methods are
// the narrow bridge the webview gets. Everything here drives only this
// window — no window handle, position, or title input crosses the boundary.
//
// Methods read the context from a.ctx rather than declaring a context param:
// Wails would inject one either way, and the stored-context pattern is what
// the rest of the package uses after startup published it.

// MinimiseWindow minimises the main window.
func (a *App) MinimiseWindow() {
	ctx := a.ctx.Get()
	if ctx == nil {
		return
	}
	runtime.WindowMinimise(ctx)
}

// ToggleMaximiseWindow maximises or restores the main window and reports the
// resulting state so the caption button glyph can switch without a follow-up
// query. Double-clicking a top-bar drag region is the other caller; Wails
// deliberately does not treat a second click as a drag start, which is what
// leaves the double-click free for the platform's maximize convention.
func (a *App) ToggleMaximiseWindow() bool {
	ctx := a.ctx.Get()
	if ctx == nil {
		return false
	}
	runtime.WindowToggleMaximise(ctx)
	return runtime.WindowIsMaximised(ctx)
}

// IsWindowMaximised reports whether the main window is currently maximised.
// The frontend re-queries on window resize so state changes made outside the
// app (Win+Up, snap layouts) are reflected too.
func (a *App) IsWindowMaximised() bool {
	ctx := a.ctx.Get()
	if ctx == nil {
		return false
	}
	return runtime.WindowIsMaximised(ctx)
}

// requestFrontendClose routes a close intent through the renderer so unsaved
// work can be confirmed there. Every close path must pass the same gate, or
// the confirmation would only protect the top-bar button and Alt+F4 would
// bypass it.
func (a *App) requestFrontendClose() {
	ctx := a.ctx.Get()
	if ctx == nil {
		return
	}
	a.windowMu.Lock()
	hasEditors := false
	for _, view := range a.viewWindows {
		if view != nil && view.form && !view.hiddenReusable {
			hasEditors = true
			break
		}
	}
	a.windowMu.Unlock()
	runtime.EventsEmit(ctx, "app:close-requested", hasEditors)
}

// RequestCloseWindow asks the renderer to close. The frontend checks unsaved
// documents, dirty settings, and open editors, confirms with the user when
// needed, and finishes with CloseWindow. The top-bar close button calls this
// rather than quitting directly.
func (a *App) RequestCloseWindow() {
	if !a.hideMainWithViews() {
		a.requestFrontendClose()
	}
}

// CloseWindow finishes a confirmed application exit. Detached windows close
// with the application after the workbench has checked for unsaved work.
func (a *App) CloseWindow() {
	ctx := a.ctx.Get()
	if ctx == nil {
		return
	}
	a.forceClose.Store(true)
	runtime.Quit(ctx)
}

// SetWindowBackgroundColour syncs the native window background across all open
// windows with the active theme's --bg. It is called on mount and on every theme
// switch so resize edges and newly opened surfaces match the active palette.
func (a *App) SetWindowBackgroundColour(r, g, b uint8) {
	ctx := a.ctx.Get()
	if ctx == nil {
		return
	}
	runtime.WindowSetBackgroundColour(ctx, r, g, b, 1)
	color := application.NewRGB(r, g, b)
	a.windowMu.Lock()
	views := make([]*application.WebviewWindow, 0, len(a.viewWindows))
	for _, view := range a.viewWindows {
		if view != nil && view.window != nil {
			views = append(views, view.window)
		}
	}
	a.windowMu.Unlock()
	if len(views) > 0 {
		application.InvokeAsync(func() {
			for _, win := range views {
				win.SetBackgroundColour(color)
			}
		})
	}
}

func (a *App) visibleViewCountLocked() int {
	count := 0
	for _, view := range a.viewWindows {
		if view != nil && !view.hiddenReusable {
			count++
		}
	}
	return count
}

func (a *App) closeAllViewWindows() {
	a.forceClose.Store(true)
	a.windowMu.Lock()
	views := make([]*application.WebviewWindow, 0, len(a.viewWindows))
	for _, view := range a.viewWindows {
		if view == nil {
			continue
		}
		if view.revealTimer != nil {
			view.revealTimer.Stop()
			view.revealTimer = nil
		}
		if view.window != nil {
			views = append(views, view.window)
		}
	}
	a.viewWindows = nil
	a.windowMu.Unlock()
	for _, win := range views {
		win.Close()
	}
}

// The workbench owns the shared workspace state. Keep it alive while an
// independent view is open, and restore it when the last view closes.
func (a *App) hideMainWithViews() bool {
	main := runtime.MainWindow(a.ctx.Get())
	if main == nil || main.Name() != "main" {
		return false
	}
	// Decide on the UI thread so the last child cannot restore the main window
	// ahead of a queued hide. Native window callbacks also take windowMu.
	return application.InvokeSyncWithResult(func() bool {
		a.windowMu.Lock()
		if a.visibleViewCountLocked() == 0 {
			a.windowMu.Unlock()
			return false
		}
		a.restoreMainAfterViews = true
		a.windowMu.Unlock()
		main.Hide()
		return true
	})
}

func (a *App) OpenTerminalWindow(id, title string) error {
	// A detached terminal can outlive its transport and still offer reconnect.
	key := "terminal-" + id
	a.windowMu.Lock()
	existing := a.viewWindows[key]
	a.windowMu.Unlock()
	if existing != nil {
		a.revealViewByKey(key, existing, true)
		return nil
	}

	backend, err := a.terminalBackend(id)
	if err != nil {
		return err
	}
	backend.SetOutputConsumer(id, key, true)
	if err := a.openSessionView("terminal", id, title); err != nil {
		backend.SetOutputConsumer(id, key, false)
		return err
	}
	return nil
}

func (a *App) OpenSessionPanel(kind, id, title string) error {
	if kind != "sftp" && kind != "monitor" && kind != "transfers" {
		return errors.New("unknown session panel")
	}
	return a.openSessionView(kind, id, title)
}

// ReopenSessionPanels follows a successful reconnect. The native window name
// and its URL both carry the session ID (including for OpenPanelDocument), so
// each panel needs a new frame. Keep the original if opening its successor fails.
func (a *App) ReopenSessionPanels(oldID, newID string) error {
	if oldID == "" || newID == "" || oldID == newID {
		return nil
	}
	var failures []error
	for _, kind := range []string{"sftp", "monitor", "transfers"} {
		a.windowMu.Lock()
		previous := a.viewWindows[kind+"-"+oldID]
		a.windowMu.Unlock()
		if previous == nil || previous.window == nil {
			continue
		}
		if err := a.OpenSessionPanel(kind, newID, strings.TrimPrefix(previous.title, "gxShell · ")); err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", kind, err))
			continue
		}
		previous.window.Close()
	}
	return errors.Join(failures...)
}

// Only the session identifier enters the URL. Each view has an independent
// native frame; opening the same view twice focuses the existing window.
func (a *App) openSessionView(kind, id, title string) error {
	if runtime.MainWindow(a.ctx.Get()) == nil {
		return errors.New("desktop unavailable")
	}
	backend, err := a.terminalBackend(id)
	if err != nil {
		return err
	}
	info, err := backend.Get(id)
	if err != nil {
		return err
	}
	width, height, minW, minH := 860, 580, 380, 260
	switch kind {
	case "terminal":
		width, height, minW, minH = 880, 580, 360, 240
	case "monitor":
		width, height, minW, minH = 820, 560, 420, 340
	case "transfers":
		width, height, minW, minH = 560, 540, 380, 320
	}
	displayTitle := strings.TrimSpace(title)
	if displayTitle == "" {
		displayTitle = strings.TrimSpace(info.Name)
	}
	params := url.Values{kind: {id}}
	if displayTitle != "" {
		params.Set("title", displayTitle)
	}
	if info.State != "" {
		params.Set("state", string(info.State))
	}
	if info.ProfileID != "" {
		params.Set("profile", info.ProfileID)
	}
	if a.local != nil && backend == a.local {
		params.Set("local", "1")
	}
	return a.openView(application.WebviewWindowOptions{
		Name: kind + "-" + id, Title: "gxShell · " + displayTitle,
		URL: "/?" + params.Encode(), Width: width, Height: height, MinWidth: minW, MinHeight: minH,
	}, false)
}

type desktopView struct {
	closing         bool
	files           documentQueue
	window          *application.WebviewWindow
	title           string
	form            bool
	reusable        bool
	hiddenReusable  bool
	guardClose      bool
	revealed        bool
	pendingMaximise bool
	revealTimer     *time.Timer
}

const childWindowRevealFallback = 900 * time.Millisecond

// OpenSettingsWindow opens the singleton Preferences window (reusing its hidden
// WebView after close so subsequent opens feel instantaneous).
func (a *App) OpenSettingsWindow(title string) error {
	if runtime.MainWindow(a.ctx.Get()) == nil {
		return errors.New("desktop unavailable")
	}
	displayTitle := strings.TrimSpace(title)
	if displayTitle == "" {
		displayTitle = "Settings"
	}
	return a.openViewWithOptions(application.WebviewWindowOptions{
		Name: "settings", Title: "gxShell · " + displayTitle, URL: "/?settings=1",
		Width: 980, Height: 690, MinWidth: 720, MinHeight: 520,
	}, true, true, nil)
}

func parseQuickTarget(raw string) (username, host string, port int, ok bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.ContainsAny(trimmed, " \t\r\n") {
		return "", "", 0, false
	}
	at := strings.LastIndexByte(trimmed, '@')
	if at <= 0 || at == len(trimmed)-1 {
		return "", "", 0, false
	}
	username = trimmed[:at]
	rest := trimmed[at+1:]
	port = 22
	if strings.HasPrefix(rest, "[") {
		end := strings.IndexByte(rest, ']')
		if end <= 1 {
			return "", "", 0, false
		}
		host = rest[1:end]
		tail := rest[end+1:]
		if strings.HasPrefix(tail, ":") {
			p, err := strconv.Atoi(tail[1:])
			if err != nil || p < 1 || p > 65535 {
				return "", "", 0, false
			}
			port = p
		} else if tail != "" {
			return "", "", 0, false
		}
		return username, host, port, true
	}
	if strings.Count(rest, ":") > 1 {
		// Unbracketed IPv6 is always the complete address, without a port.
		addr, err := netip.ParseAddr(rest)
		if err != nil || !addr.Is6() {
			return "", "", 0, false
		}
		return username, rest, port, true
	}
	if idx := strings.LastIndexByte(rest, ':'); idx > 0 {
		if p, err := strconv.Atoi(rest[idx+1:]); err == nil && p >= 1 && p <= 65535 {
			host = rest[:idx]
			port = p
		} else {
			return "", "", 0, false
		}
	} else {
		host = rest
	}
	if host == "" {
		return "", "", 0, false
	}
	return username, host, port, true
}

func (a *App) OpenConnectionWindow(kind, id, title string) error {
	if runtime.MainWindow(a.ctx.Get()) == nil {
		return errors.New("desktop unavailable")
	}
	key := "connection-" + kind
	params := url.Values{"connection": {kind}}
	width, height := 680, 720
	reusable := false
	var reopenData any
	switch kind {
	case "new":
		key += "-" + types.NewID("draft")
	case "edit":
		if _, err := a.GetProfile(id); err != nil {
			return err
		}
		key += "-" + id
		params.Set("id", id)
	case "quick":
		width, height = 500, 430
		reusable = true
		if u, h, p, ok := parseQuickTarget(id); ok {
			params.Set("username", u)
			params.Set("host", h)
			params.Set("port", strconv.Itoa(p))
			reopenData = map[string]any{"username": u, "host": h, "port": p}
		}
	case "bulk":
		width, height = 640, 620
	default:
		return errors.New("unknown connection form")
	}
	return a.openViewWithOptions(application.WebviewWindowOptions{
		Name: key, Title: "gxShell · " + title, URL: "/?" + params.Encode(),
		Width: width, Height: height, MinWidth: 390, MinHeight: 310,
	}, true, reusable, reopenData)
}

func (a *App) openView(options application.WebviewWindowOptions, form bool) error {
	return a.openViewWithOptions(options, form, false, nil)
}

func (a *App) openViewWithOptions(options application.WebviewWindowOptions, form bool, reusable bool, reopenData any) error {
	if !a.canLaunch() {
		return errors.New("desktop unavailable")
	}
	return application.InvokeSyncWithError(func() error {
		a.openViewMu.Lock()
		defer a.openViewMu.Unlock()
		return a.openViewLocked(options, form, reusable, reopenData)
	})
}

func (a *App) openViewLocked(options application.WebviewWindowOptions, form bool, reusable bool, reopenData any) error {
	if !a.canLaunch() {
		return errors.New("desktop unavailable")
	}
	key := options.Name
	a.windowMu.Lock()
	existing := a.viewWindows[key]
	wasHidden := existing != nil && existing.hiddenReusable
	if wasHidden {
		existing.hiddenReusable = false
		existing.revealed = false
	}
	a.windowMu.Unlock()
	if existing != nil {
		if (wasHidden || reopenData != nil) && existing.window != nil {
			themeName, _, scale := a.windowRuntimePrefs()
			spec := resolveWindowThemeSpec(themeName)
			title := options.Title
			win := existing.window
			application.InvokeAsync(func() {
				if title != "" {
					win.SetTitle(title)
				}
				win.SetZoom(float64(scale) / 100)
				win.SetBackgroundColour(spec.bg)
				active := true
				applyNativeWindowChrome(win, spec, &active)
				win.DispatchWailsEvent(&application.CustomEvent{Name: "window:reopen", Data: reopenData})
			})
		}
		a.revealViewByKey(key, existing, true)
		return nil
	}
	themeName, lang, scale := a.windowRuntimePrefs()
	applyWindowThemeOptions(&options, themeName)
	options.URL = appendURLWindowParams(options.URL, themeName, lang)
	options.EnableFileDrop = options.EnableFileDrop || strings.HasPrefix(key, "sftp-")
	options.Zoom = float64(scale) / 100
	options.Hidden = true
	win := application.Get().Window.NewWithOptions(options)
	a.trackView(win, options, form, reusable)
	return nil
}

func (a *App) trackView(win *application.WebviewWindow, options application.WebviewWindowOptions, form, reusable bool) *desktopView {
	key := options.Name
	view := &desktopView{window: win, title: options.Title, form: form, reusable: reusable}
	a.windowMu.Lock()
	if a.viewWindows == nil {
		a.viewWindows = make(map[string]*desktopView)
	}
	a.viewWindows[key] = view
	if key == readerName && runtime.MainWindow(a.ctx.Get()) == nil {
		a.ctx.Set(runtime.WithWindow(application.Get().Context(), win))
	}
	a.windowMu.Unlock()
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		a.windowMu.Lock()
		if a.viewWindows[key] != view {
			a.windowMu.Unlock()
			return
		}
		if view.guardClose && !a.forceClose.Load() {
			e.Cancel()
			a.windowMu.Unlock()
			win.DispatchWailsEvent(&application.CustomEvent{Name: "connection:close-requested"})
			return
		}
		if view.revealTimer != nil {
			view.revealTimer.Stop()
			view.revealTimer = nil
		}
		if view.reusable && !a.forceClose.Load() {
			e.Cancel()
			view.hiddenReusable = true
			view.revealed = false
			restoreMain := a.visibleViewCountLocked() == 0 && a.restoreMainAfterViews
			if restoreMain {
				a.restoreMainAfterViews = false
			}
			a.windowMu.Unlock()
			win.Hide()
			if main := runtime.MainWindow(a.ctx.Get()); main != nil && restoreMain && !a.forceClose.Load() && !main.IsVisible() {
				main.Show()
				main.Focus()
			}
			return
		}
		delete(a.viewWindows, key)
		if key == readerName && runtime.MainWindow(a.ctx.Get()) == win {
			// Other views can outlive a reader-only launch. Keep the application
			// context for future opens, without retaining a destroyed HWND.
			a.ctx.Set(application.Get().Context())
		}
		if len(a.viewWindows) == 0 && runtime.MainWindow(a.ctx.Get()) == nil {
			a.forceClose.Store(true)
		}
		restoreMain := a.visibleViewCountLocked() == 0 && a.restoreMainAfterViews
		if restoreMain {
			a.restoreMainAfterViews = false
		}
		a.windowMu.Unlock()
		if id, ok := strings.CutPrefix(key, "approval-"); ok {
			a.approvalPanel.resolve(id, cliApprovalPanelResult{})
		}
		ctx := a.ctx.Get()
		if id, ok := strings.CutPrefix(key, "terminal-"); ok {
			if backend, err := a.terminalBackend(id); err == nil {
				backend.SetOutputConsumer(id, key, false)
			}
			runtime.EventsEmit(ctx, "terminal:window-closed", id)
		}
		if main := runtime.MainWindow(ctx); main != nil && restoreMain && !a.forceClose.Load() && !main.IsVisible() {
			main.Show()
			main.Focus()
		}
	})
	a.trackWindowLayout(win, options.MinWidth, options.MinHeight, view)
	win.RegisterHook(events.Common.WindowFocus, func(*application.WindowEvent) {
		active := true
		applyNativeWindowChrome(win, resolveWindowThemeSpec(a.currentThemeName()), &active)
	})
	win.RegisterHook(events.Common.WindowLostFocus, func(*application.WindowEvent) {
		active := false
		applyNativeWindowChrome(win, resolveWindowThemeSpec(a.currentThemeName()), &active)
	})
	if options.EnableFileDrop {
		a.watchFileDrops(win)
	}
	// Keep the native window hidden until the renderer commits its first themed
	// frame and invokes RevealWindow, with a bounded fallback so a failed page
	// never remains permanently invisible.
	timer := time.AfterFunc(childWindowRevealFallback, func() {
		a.revealViewByKey(key, view, false)
	})
	a.windowMu.Lock()
	if a.viewWindows[key] == view && !view.hiddenReusable && !view.revealed {
		view.revealTimer = timer
	} else {
		timer.Stop()
	}
	a.windowMu.Unlock()
	return view
}

// RevealWindow shows a hidden child window once its first themed UI frame has
// committed. Calling it on an already visible window is a no-op.
func (a *App) RevealWindow(ctx context.Context) {
	win := callerWindow(ctx)
	if win == nil {
		return
	}
	key := win.Name()
	a.windowMu.Lock()
	view := a.viewWindows[key]
	if view == nil || view.window != win {
		a.windowMu.Unlock()
		return
	}
	a.windowMu.Unlock()
	a.revealViewByKey(key, view, false)
}

func (a *App) revealViewByKey(key string, view *desktopView, forceFocus bool) {
	a.windowMu.Lock()
	if a.viewWindows[key] != view || view.hiddenReusable {
		a.windowMu.Unlock()
		return
	}
	alreadyRevealed := view.revealed
	if alreadyRevealed && !forceFocus {
		a.windowMu.Unlock()
		return
	}
	view.revealed = true
	maximise := view.pendingMaximise
	view.pendingMaximise = false
	if view.revealTimer != nil {
		view.revealTimer.Stop()
		view.revealTimer = nil
	}
	win := view.window
	a.windowMu.Unlock()
	if win == nil {
		return
	}
	application.InvokeAsync(func() {
		a.windowMu.Lock()
		stillOpen := a.viewWindows[key] == view && !view.hiddenReusable
		a.windowMu.Unlock()
		if !stillOpen {
			return
		}
		win.Show()
		if maximise {
			win.Maximise()
		}
		if win.IsMinimised() {
			win.UnMinimise()
		}
		win.Focus()
		win.DispatchWailsEvent(&application.CustomEvent{Name: "window:revealed"})
	})
}

// The editor handles native X and Alt+F4 after its discard listener is ready.
// During startup a window with no form mounted can always be closed.
func (a *App) RegisterConnectionWindow(ctx context.Context) {
	a.setFormCloseGuard(ctx, true)
}

func (a *App) CloseConnectionWindow(ctx context.Context) {
	if win := a.setFormCloseGuard(ctx, false); win != nil {
		win.Close()
	}
}

func (a *App) setFormCloseGuard(ctx context.Context, guarded bool) *application.WebviewWindow {
	win, _ := ctx.Value(application.WindowKey).(*application.WebviewWindow)
	if win == nil {
		return nil
	}
	a.windowMu.Lock()
	defer a.windowMu.Unlock()
	if view := a.viewWindows[win.Name()]; view != nil && view.window == win && view.form {
		view.guardClose = guarded
		if win.Name() == readerName && !guarded {
			view.closing = true
			if len(a.viewWindows) == 1 && runtime.MainWindow(a.ctx.Get()) == win {
				a.forceClose.Store(true)
			}
		}
		return win
	}
	return nil
}

func (a *App) CloseTerminalWindow(id string) {
	a.windowMu.Lock()
	win := a.viewWindows["terminal-"+id]
	a.windowMu.Unlock()
	if win != nil {
		win.window.Close()
	}
}

func (a *App) dispatchTerminalDataToChild(sessionID string, payload map[string]any) {
	a.windowMu.Lock()
	view := a.viewWindows["terminal-"+sessionID]
	var win *application.WebviewWindow
	if view != nil && !view.hiddenReusable {
		win = view.window
	}
	a.windowMu.Unlock()
	if win != nil {
		win.DispatchWailsEvent(&application.CustomEvent{Name: "terminal:data", Data: payload})
	}
}

// A reader-only launch creates the workbench lazily. Keep both windows alive
// so switching to a terminal never unmounts the open editors.
func (a *App) ShowWorkbench() {
	if !a.canLaunch() {
		return
	}
	application.InvokeSync(func() {
		if !a.canLaunch() {
			return
		}
		a.workbenchOnce.Do(func() {
			host := application.Get()
			options := workbenchOptions()
			ApplyInitialMainWindowTheme(&options)
			win := host.Window.NewWithOptions(options)
			a.prepareWorkbench(runtime.WithWindow(host.Context(), win))
		})
		ctx := a.ctx.Get()
		runtime.WindowShow(ctx)
		runtime.WindowUnminimise(ctx)
	})
}

func (a *App) DockTerminalWindow(ctx context.Context) {
	if w, ok := ctx.Value(application.WindowKey).(application.Window); ok && strings.HasPrefix(w.Name(), "terminal-") {
		a.ShowWorkbench()
		w.Close()
	}
}

// OpenPanelDocument obtains the session from the SFTP window that owns it.
func (a *App) OpenPanelDocument(ctx context.Context, remotePath string) error {
	w := callerWindow(ctx)
	if w == nil || !strings.HasPrefix(w.Name(), "sftp-") {
		return errors.New("file window required")
	}
	return a.OpenRemoteDocumentWindow(strings.TrimPrefix(w.Name(), "sftp-"), remotePath)
}

// A document belongs to one connected route and terminal instance across SSH
// reconnects. Missing connection metadata limits reuse to the original session.
func remoteDocumentWindowKey(info types.SessionInfo, remotePath string) string {
	identity := url.Values{"path": {remotePath}}
	if info.EndpointID == "" || info.RuntimeID == "" {
		identity.Set("session", info.ID)
	} else {
		identity.Set("endpoint", info.EndpointID)
		identity.Set("runtime", info.RuntimeID)
		identity.Set("profile", info.ProfileID)
		identity.Set("instance", info.InstanceID)
	}
	return fmt.Sprintf("document-%x", sha256.Sum256([]byte(identity.Encode())))
}

func remoteDocumentSession(key, remotePath string, sessions []types.SessionInfo) string {
	var id string
	for _, info := range sessions {
		if info.State != types.SessionConnected || remoteDocumentWindowKey(info, remotePath) != key {
			continue
		}
		if id != "" {
			return "" // Ambiguous during a handoff. Keep the draft for retry.
		}
		id = info.ID
	}
	return id
}

// ResolveRemoteDocumentSession uses the native caller's original window key,
// including the path. The renderer cannot select a replacement by profile ID.
func (a *App) ResolveRemoteDocumentSession(ctx context.Context, remotePath string) (string, error) {
	win := callerWindow(ctx)
	if win == nil || !strings.HasPrefix(win.Name(), "document-") {
		return "", errors.New("remote document window required")
	}
	return remoteDocumentSession(win.Name(), cleanRemoteMarkdownPath(remotePath), a.ssh.List()), nil
}

func (a *App) OpenRemoteDocumentWindow(id, remotePath string) error {
	remotePath = cleanRemoteMarkdownPath(remotePath)
	if !isRemoteSupportedDocumentPath(remotePath) {
		return errors.New("unsupported remote document")
	}
	info, err := a.ssh.Get(id)
	if err != nil {
		return err
	}
	key := remoteDocumentWindowKey(info, remotePath)
	params := url.Values{"document": {id}, "path": {remotePath}, "profile": {info.ProfileID}}
	err = a.openView(application.WebviewWindowOptions{
		Name: key, Title: path.Base(remotePath) + " · " + info.Name + " · gxShell", URL: "/?" + params.Encode(),
		Width: 920, Height: 680, MinWidth: 400, MinHeight: 320,
	}, true)
	if err == nil {
		if main := runtime.MainWindow(a.ctx.Get()); main != nil {
			main.DispatchWailsEvent(&application.CustomEvent{Name: "workspace:remote-opened", Data: map[string]string{"id": id, "path": remotePath}})
		}
	}
	return err
}
