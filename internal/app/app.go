package app

import (
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"gxShell/backend/ai"
	"gxShell/backend/config"
	"gxShell/backend/docker"
	"gxShell/backend/firewall"
	"gxShell/backend/localterm"
	"gxShell/backend/logger"
	"gxShell/backend/monitor"
	"gxShell/backend/network"
	"gxShell/backend/networkproxy"
	"gxShell/backend/scheduler"
	"gxShell/backend/secrets"
	"gxShell/backend/services"
	"gxShell/backend/sessionlog"
	sftpmanager "gxShell/backend/sftp"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/termio"
	"gxShell/backend/tunnel"
	"gxShell/backend/types"
	"gxShell/backend/websites"
	"gxShell/backend/workflow"

	runtime "gxShell/internal/desktop"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// appContext publishes the Wails context to goroutines that may start before
// the startup/domReady callbacks run (systray menu loop, CLI server) and keep
// reading it afterwards. A bare context.Context field would be a data race
// between those readers and the Wails callback threads; atomic.Value makes the
// handoff safe. Get returns nil until Set has run, so callers keep the same
// nil-checks they used against the bare field.
type appContext struct {
	v atomic.Value
}

// ctxHolder keeps the stored dynamic type constant: atomic.Value panics when
// consecutive stores carry different concrete types, and the startup and
// domReady contexts are not guaranteed to share one.
type ctxHolder struct{ ctx context.Context }

func (c *appContext) Set(ctx context.Context) {
	c.v.Store(ctxHolder{ctx: ctx})
}

func (c *appContext) Get() context.Context {
	if h, ok := c.v.Load().(ctxHolder); ok {
		return h.ctx
	}
	return nil
}

// secretStore allows application tests to exercise credential failures without
// reading or changing the user's native credential manager.
type secretStore interface {
	SavePassword(string, string) error
	SavePassphrase(string, string) error
	GetPassword(string) (string, error)
	GetPassphrase(string) (string, error)
	Delete(string)
	SaveNamed(string, string, string) error
	GetNamed(string, string) (string, error)
	DeleteNamed(string, string)
	NamedValues(string) (map[string]string, error)
	NamedNames(string) ([]string, error)
	ApplyMigration([]secrets.Value, func() error) error
}

// App is the main application struct that coordinates all managers.
type App struct {
	networkProxy *networkproxy.Manager
	ctx          appContext
	store        *config.Store
	log          *logger.Logger
	// The close gate. beforeClose turns every close path (top-bar button,
	// Alt+F4, taskbar) into an app:close-requested event so the renderer can
	// confirm unsaved work; CloseWindow is the one path that already passed
	// that confirmation and sets forceClose so Quit is not re-gated.
	openViewMu sync.Mutex

	windowMu              sync.Mutex
	activeTheme           string
	activeLang            string
	activeScale           int
	layout                windowLayout
	viewWindows           map[string]*desktopView
	restoreMainAfterViews bool
	quickRequest          *quickWindowRequest
	forceClose            atomic.Bool
	terminalDataSeq       atomic.Uint64
	ssh                   *sshmanager.Manager
	sessionLogs           *sessionlog.Manager
	sftp                  *sftpmanager.Manager
	monitor               *monitor.Manager
	secrets               secretStore
	net                   *network.Manager
	tunnels               *tunnel.Manager
	ai                    *ai.Manager
	inspections           *workflow.Manager
	docker                *docker.Manager
	// services/firewall manage remote systemd units and the remote firewall
	// over the same SSH exec channel as docker (no remote agent).
	services  *services.Manager
	firewall  *firewall.Manager
	scheduler *scheduler.Manager
	websites  *websites.Manager
	local     *localterm.Manager
	// automationEventFn is a test seam for terminal activity events. Production
	// leaves it nil and emitTerminalAutomation forwards events through Wails.
	automationEventFn func(terminalAutomationEvent)
	// automationEnvelopes pins each activity to the transport generation that
	// started it. A command may finish after that SSH session has already been
	// removed, so resolving only at finish time would lose the stale-event fence.
	automationMu        sync.Mutex
	automationEnvelopes map[string]terminalAutomationEnvelope
	// automationRuntimeFn is a test seam for simulating a session disappearing
	// between started and completed events. Production resolves through a.ssh.
	automationRuntimeFn func(sessionID string) (runtimeID string, generation uint64, ok bool)
	// cliApprovalEventFn is the equivalent seam for the in-app risk card shown
	// while the native dialog remains the authoritative approval boundary.
	cliApprovalEventFn func(cliApprovalEvent)
	// approvalPanel holds the independent review windows awaiting the user's
	// answer. See app_approval_panel.go.
	approvalPanel *cliApprovalPanelRegistry
	// The main renderer registers on startup. Before that, approval callers
	// use native confirmation and the main close hook can finish immediately.
	frontendReady atomic.Bool
	// cliApprovalPanelFn and cliApprovalPanelClosedFn are test seams for the
	// panel lifecycle, mirroring cliApprovalEventFn.
	cliApprovalPanelFn       func(cliApprovalPanelRequest)
	cliApprovalPanelClosedFn func(string)
	// approvalGate serialises panels so only one is on screen at a time, the
	// way the native dialog was serialised by nativeDialogMu. It is a channel
	// rather than a mutex because acquiring it must respect the caller's
	// context. See acquireApprovalGate.
	approvalGate chan struct{}
	// approvalPanelTimeout overrides cliApprovalPanelTimeout in tests; zero
	// means the const is used.
	approvalPanelTimeout time.Duration
	// cliSessionEventFn is the equivalent seam for announcing the SSH session
	// selected by an external CLI request so the frontend can ensure it has a
	// visible terminal tab before automation output is mirrored.
	cliSessionEventFn func(types.SessionInfo)
	// cliSessionReplacementEventFn lets tests observe stale CLI session
	// recovery without requiring a live Wails event context.
	cliSessionReplacementEventFn func(string, types.SessionInfo)
	nativeDialogMu               sync.Mutex
	// inspectionConsent remembers read-only inspection confirmations for this
	// run of the app, keyed by server, workflow, model and host background
	// revision. See inspectionConsentKey.
	inspectionConsent sync.Map
	// aiTools is the trust ledger of backend-authorized AI tool calls awaiting a
	// native confirmation + execution. See aiToolRegistry.
	aiTools       *aiToolRegistry
	cliMu         sync.Mutex
	cliConnecting map[string]*cliConnectCall
	cliSessionMu  sync.Mutex
	// cliPreferredSessions pins each profile to one connected session. Without
	// this, iterating the SSH manager's map can select a different session on
	// every request when the same profile has multiple connections.
	cliPreferredSessions map[string]string
	cliApprovalMu        sync.Mutex
	cliApprovals         map[string]*cliApprovalBatch
	// cliApprovalDelay overrides the batch-coalescing window; zero means the
	// cliApprovalDelay const is used. cliConfirmBatchFn overrides the native
	// confirmation dialog; nil means the real MessageDialog is used. Both are
	// seams for tests to exercise the batching logic without a GUI.
	cliApprovalDelay  time.Duration
	cliConfirmBatchFn func(serverName string, commands []string) bool
	// cliConfirmRiskFn overrides immediate T3 confirmation in tests.
	// T3 never enters cliConfirmBatchFn; explicit full trust bypasses both seams.
	cliConfirmRiskFn func(serverName, command string, assessment riskAssessment, strength approvalStrength) (bool, error)
	// cliTrustConfirmFn is a test seam for the native warning shown when a
	// profile gains or extends time-limited automation trust.
	cliTrustConfirmFn func(types.Profile) bool
	cliJobsMu         sync.Mutex
	cliRequests       cliRequestRegistry
	cliJobs           map[string]*cliJob
	cliTunnelsMu      sync.Mutex
	cliTunnels        map[string]cliTunnelRecord
	cliUploadsMu      sync.Mutex
	cliUploads        map[string]cliUploadedFile
	// cliServer is written by the CLI server goroutine and read by shutdown on
	// the Wails callback thread, hence the atomic pointer.
	cliServer   atomic.Pointer[http.Server]
	rateLimiter *connectionRateLimiter
	trayIcon    []byte
	trayMu      sync.Mutex
	tray        *application.SystemTray
	trayHost    *application.App
	trayShow    func()
	// Saves and snapshot restores use the same lock through the final rename.
	documentSaveMu    sync.Mutex
	remoteFileReadFn  func(string, string, int64) ([]byte, error)
	remoteFileWriteFn func(string, string, []byte, func() error) error
	// profilesMu serializes every read-modify-write cycle on profiles.json
	// (profile CRUD, touchProfile, tunnel rule persistence, imports).
	// config.Store only locks the individual read and write, so without this a
	// CLI-triggered touchProfile and a UI profile edit can interleave and one
	// silently overwrites the other.
	profilesMu          sync.Mutex
	commandsMu          sync.Mutex
	settingsMu          sync.Mutex
	backupMu            sync.Mutex
	credentialContextMu sync.Mutex
	backupPending       *backupPlan
	onePasswordRunFn    func(ctx context.Context, stdin []byte, args ...string) ([]byte, error)
	startupFilePath     string
	startedAt           time.Time
	// allowedFiles tracks the local file paths the user has genuinely chosen to
	// open. ReadLocalFile/WriteLocalFile only operate on paths in this set, so a
	// compromised renderer cannot use them to read or overwrite arbitrary files
	// on disk. See allowedFileSet.
	allowedFiles *allowedFileSet
	// kiRequests holds pending keyboard-interactive prompts awaiting the user's
	// answers from the frontend dialog. See app_auth.go.
	kiRequests *kiRegistry
	// pendingOpenFile holds a startup/second-instance document that has been
	// authorized but may have been emitted before the frontend registered its
	// file:open listener. The frontend pulls it once on mount via GetStartupFile
	// so a first launch that lost the pushed event still opens the file.
	pendingOpenMu   sync.Mutex
	pendingOpenFile string
	auditMu         sync.RWMutex
	auditFileMu     sync.Mutex
	auditEntries    []types.ChangeAuditEntry
	runbookActive   sync.Map // physical SSH session ID -> pending step
	allowedPubKeyMu sync.Mutex
	allowedPubKeys  map[string]bool
}

const aiConfigSecretID = "ai-config"

type terminalSessionBackend interface {
	Disconnect(id string) error
	Write(id string, data string) error
	Resize(id string, cols int, rows int) error
	Get(id string) (types.SessionInfo, error)
	List() []types.SessionInfo
	AcknowledgeOutput(id string, offset uint64, consumer string)
	SetOutputConsumer(id, consumer string, active bool)
	ReplayOutput(id string) []termio.OutputChunk
}

type authorizedAIToolCall struct {
	SessionID  string
	ToolCallID string
	ToolName   string
	Arguments  string
	ExpiresAt  time.Time
}

// NewApp creates a new App instance.
func NewApp() *App {
	a := &App{
		networkProxy:         networkproxy.New(),
		rateLimiter:          newConnectionRateLimiter(),
		allowedFiles:         newAllowedFileSet(),
		kiRequests:           newKiRegistry(),
		cliConnecting:        map[string]*cliConnectCall{},
		cliPreferredSessions: map[string]string{},
		cliApprovals:         map[string]*cliApprovalBatch{},
		cliJobs:              map[string]*cliJob{},
		cliTunnels:           map[string]cliTunnelRecord{},
		automationEnvelopes:  map[string]terminalAutomationEnvelope{},
		approvalPanel:        newCliApprovalPanelRegistry(),
		approvalGate:         make(chan struct{}, 1),
	}
	// The logger is not created until startup, so the collision callback reads
	// a.log lazily and stays silent until it exists.
	a.aiTools = newAiToolRegistry(aiToolAuthorizationTTL, func(sessionID, toolCallID, toolName string) {
		if a.log == nil {
			return
		}
		a.log.ErrorFields("AI tool ID collision detected", LogFields{
			"session":    sessionID,
			"toolCallID": toolCallID,
			"toolName":   toolName,
		})
	})
	return a
}

// The lifecycle entry points (startup, domReady, shutdown,
// handleSecondInstanceLaunch) and the tray/startup-file setters stay
// unexported. main.go reaches them through the package-level seam in
// entrypoint.go, which keeps them off the Wails bound surface. See that file
// for why exporting them as App methods is a security regression.

// startup initializes all managers and loads configuration.
func (a *App) startup(ctx context.Context) error {
	a.ctx.Set(ctx)
	a.startedAt = time.Now()
	store, err := config.NewStore()
	if err != nil {
		return fmt.Errorf("failed to create config store: %w", err)
	}
	a.store = store
	a.log = logger.New(store.DataDir())
	if layout, err := store.WindowLayout(); err == nil {
		a.layout.saved = layout
	} else {
		a.log.ErrorFields("Could not read window layout", LogFields{"error": err.Error()})
	}
	if err := a.allowedFiles.loadHistory(filepath.Join(store.DataDir(), documentAuthorizationFilename)); err != nil {
		a.log.ErrorFields("Document restore authorization unavailable", LogFields{"error": err.Error()})
	}
	a.secrets = secrets.NewStore(a.store.DataDir())

	emit := func(event string, data any) {
		if emitCtx := a.ctx.Get(); emitCtx != nil {
			// Stream terminal:data directly to both the workbench and any
			// detached terminal window for the same session, stamped with a
			// monotonic seq so initial snapshot handoff drops duplicates cleanly.
			if event == "terminal:data" {
				if payload, ok := data.(map[string]any); ok {
					payload["seq"] = a.terminalDataSeq.Add(1)
					runtime.EmitToWindow(emitCtx, event, payload)
					if sid, _ := payload["sessionId"].(string); sid != "" {
						a.dispatchTerminalDataToChild(sid, payload)
					}
					return
				}
				runtime.EmitToWindow(emitCtx, event, data)
				return
			}
			runtime.EventsEmit(emitCtx, event, data)
		}
	}

	confirm := func(host, fingerprint string) bool {
		return a.confirmHostKey(a.ctx.Get(), host, fingerprint)
	}

	a.ssh = sshmanager.NewManager(filepath.Join(a.store.DataDir(), "known_hosts"), emit, confirm)
	a.ssh.EnableOutputFlowControl()
	if settings, err := a.store.GetSettings(); err == nil {
		a.ssh.SetKeepAliveInterval(settings.KeepAliveIntervalSec)
		if err := a.networkProxy.Apply(settings.Proxy); err != nil {
			a.log.Error("Invalid saved proxy settings; outbound connections disabled until corrected")
			a.networkProxy.Block("invalid saved proxy settings; correct the proxy settings before connecting")
		}
	}
	a.ssh.SetDialContext(a.networkProxy.DialContext)
	a.sessionLogs = sessionlog.NewManager(filepath.Join(a.store.DataDir(), "session-logs"), func(err error) {
		a.log.ErrorFields("Session log retention failed", logger.LogFields{"error": err.Error()})
		emit("session-log:error", map[string]any{"error": err.Error()})
	})
	if settings, err := a.store.GetSettings(); err == nil {
		if err := a.sessionLogs.UpdateRetention(settings.SessionLogRetention); err != nil {
			a.log.ErrorFields("Session log retention failed", logger.LogFields{"error": err.Error()})
		}
	} else {
		a.log.ErrorFields("Session log retention not started because settings could not be read", logger.LogFields{"error": err.Error()})
	}
	a.ssh.SetOutputLogFactory(func(profile types.Profile) (sshmanager.OutputLog, error) {
		settings, err := a.store.GetSettings()
		if err != nil {
			return nil, err
		}
		options := settings.SessionLog
		if profile.SessionLog != nil {
			options = *profile.SessionLog
		}
		if !options.Enabled {
			return nil, nil
		}
		writer, err := a.sessionLogs.New(profile.Name, options, func(err error) {
			emit("session-log:error", map[string]any{"profileId": profile.ID, "error": err.Error()})
		})
		if err != nil {
			return nil, err
		}
		return writer, nil
	})
	a.sftp = sftpmanager.NewManager(a.ssh, emit)
	a.monitor = monitor.NewManager(a.ssh, emit)
	a.net = network.NewManager(emit)
	a.net.SetLogDebug(func(format string, args ...any) {
		a.log.Info(fmt.Sprintf(format, args...))
	})
	a.tunnels = tunnel.NewManager(emit)
	a.ai = ai.NewManagerWithTransport(a.networkProxy)
	a.ai.SetRequestProtector(a.protectAIRequest)
	a.inspections, err = workflow.NewManager(filepath.Join(a.store.DataDir(), "inspections"), a.executeInspectionQuery, a.ai.ChatWithConfig, func(run workflow.Run) { emit("ai:inspection", run) }, a.redactInspection, a.validateInspectionSession)
	if err != nil {
		a.log.ErrorFields("Inspection history unavailable", LogFields{"error": err.Error()})
	}
	a.docker = docker.NewManager(a.ssh)
	a.docker.SetEmit(emit)
	// Like docker, service/firewall log streams need no disconnect cleanup in
	// SetOnClosed below: a dying SSH session EOFs the follow command and the
	// stream tears itself down.
	a.services = services.NewManager(a.ssh)
	a.services.SetEmit(emit)
	a.firewall = firewall.NewManager(a.ssh)
	a.firewall.SetEmit(emit)
	a.scheduler = a.newSchedulerManager()
	a.websites = a.newWebsitesManager()
	a.local = localterm.NewManager(emit)
	a.local.EnableOutputFlowControl()

	// Cross-subsystem cleanup must follow EVERY disconnect path, not only the
	// user-initiated App.Disconnect: a server-initiated drop (shell exit,
	// keepalive failure) otherwise leaks the monitor poller and keeps tunnel
	// listeners bound, so the auto-reconnected session cannot rebind its
	// tunnels (address already in use) until the app restarts. This callback is
	// the SINGLE owner of that cleanup — App.Disconnect deliberately does not
	// repeat these calls, and each of them is an idempotent map removal.
	a.ssh.SetOnClosed(func(sessionID string) {
		a.monitor.Stop(sessionID)
		a.sftp.InvalidateClient(sessionID)
		a.tunnels.StopTunnels(sessionID)
		a.net.StopPing(sessionID)
		a.discardAuthorizedAiToolCalls(sessionID)
		a.forgetCliSession(sessionID)
	})
	a.ssh.SetKeyboardInteractivePrompt(a.handleKeyboardInteractive)
	a.ssh.SetHostKeyChangeConfirm(func(host, oldKey, newKey string) bool {
		return a.confirmHostKeyChange(a.ctx.Get(), host, oldKey, newKey)
	})

	if settings, err := a.store.GetSettings(); err == nil {
		apiKey := settings.Ai.APIKey
		if settings.Ai.APIKey != "" {
			if err := a.secrets.SavePassword(aiConfigSecretID, settings.Ai.APIKey); err == nil {
				settings.Ai.APIKey = ""
				_ = a.store.SaveSettings(settings)
			}
		}
		if stored, err := a.secrets.GetPassword(aiConfigSecretID); err == nil && stored != "" {
			apiKey = stored
		}
		a.ai.UpdateConfig(ai.Config{
			Provider: ai.Provider(settings.Ai.Provider),
			APIKey:   apiKey,
			Endpoint: settings.Ai.Endpoint,
			Model:    settings.Ai.Model,
		})
	}

	preserveSecretIDs := a.migrateSecrets()
	a.migrateCliProfileFlags(preserveSecretIDs)
	a.store.MigrateSettingsDefaults()
	a.store.MigrateCommandDefaults()
	a.loadChangeAudit()
	a.log.Info("gxShell started")

	// Start the CLI server only after the user has explicitly enabled it. The
	// default and one-time migration both leave this additional local control
	// surface closed.
	if settings, err := a.store.GetSettings(); err != nil {
		a.log.ErrorFields("CLI server disabled because settings could not be read", logger.LogFields{"error": err.Error()})
	} else {
		a.ssh.SetKeepAliveInterval(settings.KeepAliveIntervalSec)
		if settings.CliServerEnabled {
			go a.startCliServer()
		} else {
			a.log.Info("CLI server disabled by settings")
		}
	}

	// The update check is the app's only unprompted outbound request. It reads
	// its own setting and returns immediately when disabled.
	a.startUpdateCheck()
	return nil
}

// prepareWindow installs native file drop and records the startup document before React mounts.
func (a *App) prepareWindow(ctx context.Context) {
	a.ctx.Set(ctx)
	if win := runtime.MainWindow(ctx); win != nil {
		win.SetZoom(a.windowZoom())
		a.trackWindowLayout(win, 900, 620, nil)
		a.watchFileDrops(win)
	}

	if a.startupFilePath != "" {
		if !isSupportedDocumentPath(a.startupFilePath) {
			a.log.ErrorFields("Ignoring unsupported startup file", logger.LogFields{
				"fileName": filepath.Base(a.startupFilePath),
			})
			return
		}
		// The file was passed to us by the OS (e.g. "open with"), so it is a
		// genuine user choice. Authorize it for ReadLocalFile/WriteLocalFile.
		allowed := a.allowFile(a.startupFilePath)
		if allowed == "" {
			return
		}
		// Stash the file rather than emitting file:open here. On first launch this
		// domReady runs before React registers its file:open listener, so a pushed
		// event would be lost (the app opened but the document did not). The
		// frontend pulls this via GetStartupFile once its listener is ready. Not
		// emitting also avoids a double-open if the listener happened to be ready.
		a.log.InfoFields("Stashing startup file for frontend pull", logger.LogFields{
			"fileName": filepath.Base(allowed),
		})
		a.setPendingOpenFile(allowed)
	}
}

// beforeClose gates the native close paths (Alt+F4, taskbar close) on the same
// unsaved-work confirmation the top-bar button goes through: block the close
// and ask the renderer, which finishes with CloseWindow when the user
// confirms. Wails' Quit also consults this hook, so CloseWindow raises
// forceClose first to make the confirmed quit terminal. Before domReady there
// is no renderer to ask — and nothing to lose yet — so early closes proceed.
func (a *App) beforeClose(_ context.Context) bool {
	if a.forceClose.Load() {
		return false
	}
	if !a.frontendReady.Load() {
		return false
	}
	if !a.hideMainWithViews() {
		a.requestFrontendClose()
	}
	return true
}

// setPendingOpenFile stores an authorized document awaiting a frontend that may
// not have registered its file:open listener yet.
func (a *App) setPendingOpenFile(path string) {
	a.pendingOpenMu.Lock()
	a.pendingOpenFile = path
	a.pendingOpenMu.Unlock()
}

// GetStartupFile returns and clears any pending startup document. The frontend
// calls this once after it has registered its external file-open listener,
// listener, which closes the race where the pushed file:open event fired before
// the listener existed (first launch opened the app but not the document).
func (a *App) GetStartupFile() string {
	a.pendingOpenMu.Lock()
	defer a.pendingOpenMu.Unlock()
	path := a.pendingOpenFile
	a.pendingOpenFile = ""
	return path
}

// shutdown cleans up resources before application exit.
func (a *App) shutdown(ctx context.Context) {
	a.flushWindowLayout()
	a.closeAllViewWindows()
	if a.inspections != nil {
		a.inspections.Close()
	}
	if a.networkProxy != nil {
		a.networkProxy.CloseIdleConnections()
	}
	if srv := a.cliServer.Load(); srv != nil {
		shutdownCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		_ = srv.Shutdown(shutdownCtx)
		cancel()
	}
	a.cancelCliJobs()
	a.closeCliTunnels()
	// startup may quit early when the config directory cannot be initialized.
	// Wails still invokes shutdown in that case, so every subsystem must be
	// treated as optional until startup has completed successfully.
	if a.ssh != nil {
		a.ssh.Shutdown()
	}
	if a.sftp != nil {
		a.sftp.Shutdown()
	}
	if a.local != nil {
		a.local.Shutdown()
	}
	if a.net != nil {
		a.net.StopAll()
	}
	uptime := time.Duration(0)
	if !a.startedAt.IsZero() {
		uptime = time.Since(a.startedAt)
	}
	if a.log != nil {
		a.log.InfoFields("gxShell stopped", logger.LogFields{
			"uptime": uptime.String(),
		})
		a.log.Close()
	}
}

// handleSecondInstanceLaunch runs when the user starts gxShell again while an
// instance is already running (for example by double-clicking a .md file). The
// single-instance lock forwards the new process's arguments here instead of
// opening a second window. We bring the existing window to the front and, if an
// argument is a supported document, open it in a tab via the same trusted path used
// for startup files.
func (a *App) handleSecondInstanceLaunch(args []string) {
	ctx := a.ctx.Get()
	if ctx == nil {
		return
	}
	runtime.WindowShow(ctx)
	runtime.WindowUnminimise(ctx)

	for _, arg := range args {
		if !isSupportedDocumentPath(arg) {
			continue
		}
		// The path came from an OS "open with"/double-click, so it is a genuine
		// user choice; authorize it for ReadLocalFile/WriteLocalFile.
		allowed := a.allowFile(arg)
		if allowed == "" {
			continue
		}
		a.log.InfoFields("Second instance opened file", logger.LogFields{"fileName": filepath.Base(allowed)})
		// Keep Explorer/Open With launches separate from drag-and-drop so the
		// frontend can enter its document-focused layout without collapsing the
		// sidebar for every in-app file open.
		runtime.EmitToWindow(ctx, "file:open-external", allowed)
	}
}

func (a *App) openDroppedDocuments(ctx context.Context, paths []string) {
	documentPaths := make([]string, 0, len(paths))
	for _, path := range paths {
		if isSupportedDocumentPath(path) {
			documentPaths = append(documentPaths, path)
		}
	}
	if len(documentPaths) == 0 {
		return
	}
	if !a.confirmOpenDroppedTextFiles(documentPaths) {
		a.log.Info("User cancelled dropped document open")
		return
	}
	a.log.InfoFields("Documents dropped, opening after confirm", logger.LogFields{"count": len(documentPaths)})
	for _, path := range documentPaths {
		if allowed := a.allowFile(path); allowed != "" {
			a.log.InfoFields("Emitting file:open", logger.LogFields{"fileName": filepath.Base(allowed)})
			runtime.EmitToWindow(ctx, "file:open", allowed)
		} else {
			a.log.ErrorFields("Failed to allow file", logger.LogFields{"fileName": filepath.Base(path)})
		}
	}
}

func (a *App) confirmOpenDroppedTextFiles(paths []string) bool {
	ctx := a.ctx.Get()
	if ctx == nil {
		return false
	}
	a.nativeDialogMu.Lock()
	defer a.nativeDialogMu.Unlock()
	message := ""
	if len(paths) == 1 {
		message = fmt.Sprintf("Open this dropped document?\n\n%s", paths[0])
	} else {
		shown := paths
		suffix := ""
		if len(paths) > 5 {
			shown = paths[:5]
			suffix = fmt.Sprintf("\n...and %d more", len(paths)-len(shown))
		}
		message = fmt.Sprintf("Open these %d dropped documents?\n\n%s%s", len(paths), strings.Join(shown, "\n"), suffix)
	}
	res, err := runtime.MessageDialog(ctx, runtime.MessageDialogOptions{
		Type:          runtime.QuestionDialog,
		Title:         "Open document",
		Message:       truncate(message, 1200),
		Buttons:       []string{"Open", "Cancel"},
		DefaultButton: "Cancel",
		CancelButton:  "Cancel",
	})
	if err != nil {
		a.log.ErrorFields("Document drop confirm dialog failed", logger.LogFields{"error": err.Error()})
		return false
	}
	a.log.InfoFields("Dialog result", logger.LogFields{"result": res})
	// Windows MessageDialog with QuestionDialog type returns "Yes"/"No" instead of custom button text
	return res == "Open" || res == "Yes"
}

// migrateSecrets migrates plaintext passwords to secure storage. It returns the
// IDs of profiles whose plaintext credentials had to remain in profiles.json
// because secure storage failed, so later startup migrations do not wipe them.
func (a *App) migrateSecrets() map[string]bool {
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return nil
	}
	changed := false
	preserveSecretIDs := map[string]bool{}
	for i := range profiles {
		p := &profiles[i]
		if p.RememberPassword && (p.Password != "" || p.PrivateKeyPassphrase != "") {
			pw, pp := p.Password, p.PrivateKeyPassphrase
			saveErr := a.secrets.SavePassword(p.ID, pw)
			if saveErr == nil && pp != "" {
				saveErr = a.secrets.SavePassphrase(p.ID, pp)
			}
			if saveErr == nil {
				p.Password = ""
				p.PrivateKeyPassphrase = ""
				changed = true
			} else {
				// Keep plaintext in p so it is persisted for retry.
				preserveSecretIDs[p.ID] = true
				a.log.ErrorFields("secret migration failed; plaintext retained on disk for retry", logger.LogFields{
					"profileId": p.ID, "error": saveErr.Error(),
				})
			}
		}
		if !p.RememberPassword && (p.Password != "" || p.PrivateKeyPassphrase != "") {
			p.Password = ""
			p.PrivateKeyPassphrase = ""
			changed = true
		}
	}
	if changed {
		_ = a.store.SaveProfilesPreservingSecrets(profiles, preserveSecretIDs)
	}
	a.store.CleanupBackups()
	if len(preserveSecretIDs) == 0 {
		return nil
	}
	return preserveSecretIDs
}

// migrateCliProfileFlags moves opt-in values written by older versions under the
// "aiEnabled"/"aiAlias" JSON keys into the current CliEnabled/CliAlias fields,
// then clears the legacy fields so they are not written back. It is a one-time,
// idempotent migration: once profiles are re-saved without the legacy keys it
// becomes a no-op.
func (a *App) migrateCliProfileFlags(preserveSecretIDs ...map[string]bool) {
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return
	}
	changed := false
	for i := range profiles {
		p := &profiles[i]
		if p.LegacyAIEnabled && !p.CliEnabled {
			p.CliEnabled = true
			changed = true
		}
		if p.LegacyAIAlias != "" && p.CliAlias == "" {
			p.CliAlias = p.LegacyAIAlias
			changed = true
		}
		if p.LegacyAIEnabled || p.LegacyAIAlias != "" {
			p.LegacyAIEnabled = false
			p.LegacyAIAlias = ""
			changed = true
		}
	}
	if changed {
		var preserve map[string]bool
		if len(preserveSecretIDs) > 0 {
			preserve = preserveSecretIDs[0]
		}
		_ = a.store.SaveProfilesPreservingSecrets(profiles, preserve)
	}
}
