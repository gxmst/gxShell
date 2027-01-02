package types

import "time"

type AuthType string

const (
	AuthPassword   AuthType = "password"
	AuthPrivateKey AuthType = "privateKey"
	// AuthAgent authenticates with keys held by the running SSH agent (the
	// Windows OpenSSH Authentication Agent service, or SSH_AUTH_SOCK
	// elsewhere). No secret is stored or prompted for.
	AuthAgent AuthType = "agent"
)

type Profile struct {
	// EndpointID is derived for connection requests and UI views, never stored.
	EndpointID           string   `json:"endpointId,omitempty"`
	ID                   string   `json:"id"`
	Name                 string   `json:"name"`
	Group                string   `json:"group"`
	Host                 string   `json:"host"`
	Port                 int      `json:"port"`
	Username             string   `json:"username"`
	AuthType             AuthType `json:"authType"`
	Password             string   `json:"password,omitempty"`
	PrivateKeyPath       string   `json:"privateKeyPath,omitempty"`
	PrivateKeyPassphrase string   `json:"privateKeyPassphrase,omitempty"`
	RememberPassword     bool     `json:"rememberPassword"`
	ProxyJumpID          string   `json:"proxyJumpId,omitempty"`
	Description          string   `json:"description"`
	Tags                 []string `json:"tags"`
	Favorite             bool     `json:"favorite"`
	// CliEnabled opts a profile in to the external gxshell-cli interface. When
	// false the CLI cannot see, list, or execute against this profile. This is a
	// CLI-only flag; the in-app AI assistant operates on the active session and
	// always requires a per-command native confirmation regardless of this value.
	CliEnabled bool   `json:"cliEnabled"`
	CliAlias   string `json:"cliAlias,omitempty"`
	// CliTrustUntil grants this profile time-limited, prompt-free access to
	// external gxshell-cli command execution and remote copies. The wall-clock
	// deadline intentionally expires while the machine is asleep. A zero or
	// past value means normal approval rules apply.
	CliTrustUntil time.Time `json:"cliTrustUntil,omitempty"`
	// Empty is scoped trust. "full" has a one-hour limit. "full-session"
	// is a renderer choice backed only by a live grant in the desktop process.
	CliTrustMode string `json:"cliTrustMode,omitempty"`
	// CliMode selects the remote CLI protocol used for automated commands:
	// "" or "posix" uses standard POSIX SSH exec (default, zero overhead);
	// "raw-cli" uses raw PTY I/O with quiet-window completion and auto-paging
	// for non-POSIX network devices (Huawei VRP, H3C, Cisco IOS, Ruijie, etc.).
	CliMode string `json:"cliMode,omitempty"`
	// Color is an optional visual environment tag ("red", "amber", "blue",
	// "green", "purple") rendered on server rows, tabs, and the status bar.
	Color string `json:"color,omitempty"`
	// ForwardAgent forwards the local SSH agent to the remote session so git or
	// nested SSH commands can authenticate without copying private keys.
	ForwardAgent bool `json:"forwardAgent,omitempty"`
	// Deprecated: legacyAIEnabled/legacyAIAlias hold values written by versions
	// that named this flag "aiEnabled"/"aiAlias". They are migrated into
	// CliEnabled/CliAlias on startup (see App.migrateCliProfileFlags) and then
	// cleared, so they only exist to avoid losing an existing user's opt-in.
	LegacyAIEnabled bool                `json:"aiEnabled,omitempty"`
	LegacyAIAlias   string              `json:"aiAlias,omitempty"`
	Tunnels         []TunnelRule        `json:"tunnels"`
	AutoReconnect   bool                `json:"autoReconnect"`
	Terminal        *TerminalSettings   `json:"terminal,omitempty"`
	SessionLog      *SessionLogSettings `json:"sessionLog,omitempty"`
	// StartDirectory, Environment and LoginCommands are the post-connect
	// actions. They are typed into the interactive shell after the session is
	// up, in that order, because that is the only place they can affect what the
	// user then sees and types: an SSH exec channel would run them in a separate
	// shell whose cd/export could not outlive it, and SSH env requests are
	// refused by default sshd configurations (AcceptEnv is usually just LANG/LC_*).
	//
	// The consequence worth knowing: these are POSIX shell input, not a protocol
	// feature, so they are not supported for PowerShell, cmd or other non-POSIX
	// login shells and they appear in shell history. LoginCommands must complete
	// without prompting for input because all lines are sent together. Never put
	// a credential here: it would land in the terminal scrollback and history.
	StartDirectory string `json:"startDirectory,omitempty"`
	// Environment holds KEY=VALUE entries exported before LoginCommands run.
	Environment []string `json:"environment,omitempty"`
	// LoginCommands run one per line after the shell is ready.
	LoginCommands   []string  `json:"loginCommands,omitempty"`
	LastConnectedAt time.Time `json:"lastConnectedAt,omitempty"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

type AppSettings struct {
	Proxy                ProxySettings               `json:"proxy"`
	ThemeName            string                      `json:"themeName"`
	Language             string                      `json:"language"`
	Terminal             TerminalSettings            `json:"terminal"`
	MonitorEnabled       bool                        `json:"monitorEnabled"`
	MonitorIntervalSec   int                         `json:"monitorIntervalSec"`
	ConnectionTimeout    int                         `json:"connectionTimeout"`
	KeepAliveIntervalSec int                         `json:"keepAliveIntervalSec"`
	HighlightLevel       string                      `json:"highlightLevel"`
	HighlightRules       []HighlightRule             `json:"highlightRules,omitempty"`
	SessionLog           SessionLogSettings          `json:"sessionLog"`
	SessionLogRetention  SessionLogRetentionSettings `json:"sessionLogRetention"`
	UIScale              int                         `json:"uiScale"`
	SidebarWidth         int                         `json:"sidebarWidth"`
	SidebarSplitPct      int                         `json:"sidebarSplitPct"`
	SavePasswords        bool                        `json:"savePasswords"`
	SmartHighlight       bool                        `json:"smartHighlight"`
	ConfirmOnDisconnect  bool                        `json:"confirmOnDisconnect"`
	// RestoreWorkspace reconnects profiles that were still open when the app
	// last exited. It is opt-in because reconnecting is an external side effect.
	RestoreWorkspace bool `json:"restoreWorkspace"`
	// CliServerEnabled controls whether the local gxshell-cli HTTP server runs.
	// When false the server does not listen at all, so no local process can use
	// the CLI interface regardless of per-profile opt-in. Defaults to false so
	// the additional local control surface requires explicit user consent.
	CliServerEnabled bool `json:"cliServerEnabled"`
	// Deprecated: CliAutoApprove was a global, permanent full-trust switch.
	// It is deliberately never migrated into per-profile CliTrustUntil because
	// that would silently preserve a weaker safety policy after upgrading.
	CliAutoApprove bool `json:"cliAutoApprove,omitempty"`
	// UpdateCheckEnabled controls the startup check against the public release
	// feed. It is the app's only unprompted outbound request, so it gets its own
	// switch: someone running gxShell on an isolated network should be able to
	// stop it reaching out at all, not just ignore the result.
	UpdateCheckEnabled bool `json:"updateCheckEnabled"`
	// UpdateSkippedVersion is a version the user chose to skip. The prompt stays
	// quiet for it while still appearing for anything newer.
	UpdateSkippedVersion string `json:"updateSkippedVersion,omitempty"`
	// ConsentDefaultsVersion records the one-time privacy/security-default
	// migration. It prevents a later explicit opt-in from being disabled again
	// on every startup.
	ConsentDefaultsVersion int `json:"consentDefaultsVersion"`
	// RunbookDirs lists optional user-selected local directories containing
	// read-only ops runbooks/docs searched deterministically without RAG.
	RunbookDirs []string `json:"runbookDirs,omitempty"`
	// ReducedMotion disables decorative UI transitions and click-sheen effects.
	ReducedMotion bool     `json:"reducedMotion,omitempty"`
	Ai            AiConfig `json:"ai"`
}

// ProxySettings applies to HTTP traffic and optionally to new first-hop SSH
// connections (SSH is off by default).
// Proxy URLs must not carry credentials; local endpoints always bypass it.
type ProxySettings struct {
	SSH    bool   `json:"ssh"`
	Mode   string `json:"mode"`
	URL    string `json:"url"`
	Bypass string `json:"bypass"`
}

type HighlightRule struct {
	ID            string `json:"id"`
	Pattern       string `json:"pattern"`
	Mode          string `json:"mode"`
	Color         string `json:"color"`
	Enabled       bool   `json:"enabled"`
	CaseSensitive bool   `json:"caseSensitive"`
}

type ProfileBatchPatch struct {
	Group           *string `json:"group,omitempty"`
	Username        *string `json:"username,omitempty"`
	Port            *int    `json:"port,omitempty"`
	AutoReconnect   *bool   `json:"autoReconnect,omitempty"`
	Favorite        *bool   `json:"favorite,omitempty"`
	InheritTerminal bool    `json:"inheritTerminal"`
}

type SessionLogSettings struct {
	Enabled      bool `json:"enabled"`
	Timestamps   bool `json:"timestamps"`
	MaxFileMB    int  `json:"maxFileMb"`
	MaxSessionMB int  `json:"maxSessionMb"`
}

// SessionLogRetentionSettings is global: a per-server override must never
// delete another server's logs. Cleanup requires an explicit local opt-in.
type SessionLogRetentionSettings struct {
	Enabled    bool `json:"enabled"`
	MaxAgeDays int  `json:"maxAgeDays"`
	MaxTotalMB int  `json:"maxTotalMb"`
}

type TerminalSettings struct {
	FontFamily        string  `json:"fontFamily"`
	FontSize          int     `json:"fontSize"`
	LineHeight        float64 `json:"lineHeight"`
	CursorStyle       string  `json:"cursorStyle"`
	CursorBlink       bool    `json:"cursorBlink"`
	ThemeName         string  `json:"themeName"`
	BackgroundOpacity float64 `json:"backgroundOpacity"`
	ScrollbackLines   int     `json:"scrollbackLines"`
	// Encoding controls the SSH terminal byte encoding. UTF-8 is the default;
	// legacy devices may use gbk, gb18030, big5, or windows-1252.
	Encoding string `json:"encoding,omitempty"`
	// TerminalType is negotiated when opening the SSH PTY. Key mappings are
	// applied in the renderer, leaving pasted text and control replies intact.
	TerminalType string `json:"terminalType,omitempty"`
	BackspaceKey string `json:"backspaceKey,omitempty"`
	DeleteKey    string `json:"deleteKey,omitempty"`
	// LocalShell is an optional executable name or absolute path used for new
	// local terminals. Empty and "auto" keep the platform default.
	LocalShell string `json:"localShell,omitempty"`
	// LocalStartDirectory is expanded when a local terminal is opened. Empty
	// means the current user's home directory.
	LocalStartDirectory string `json:"localStartDirectory,omitempty"`
	// CopyOnSelect copies selected terminal text to the clipboard automatically
	// when a mouse selection finishes.
	CopyOnSelect bool `json:"copyOnSelect,omitempty"`
	// RightClickAction controls right-click behavior in terminals:
	// "menu" (context menu, default), "paste" (paste clipboard), or
	// "smart" (copy selection if present, otherwise paste).
	RightClickAction string `json:"rightClickAction,omitempty"`
	// NotifyOnLongCommand emits a notification when a background terminal tab
	// goes quiet after sustained output.
	NotifyOnLongCommand bool `json:"notifyOnLongCommand,omitempty"`
	// AlertKeywords holds comma- or newline-separated keywords/regex patterns
	// that raise an alert when seen in background terminal output.
	AlertKeywords string `json:"alertKeywords,omitempty"`
}

type CommandTemplate struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Command     string    `json:"command"`
	Category    string    `json:"category"`
	Description string    `json:"description"`
	Tags        []string  `json:"tags"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

type SessionState string

const (
	SessionConnecting   SessionState = "connecting"
	SessionConnected    SessionState = "connected"
	SessionDisconnected SessionState = "disconnected"
	SessionError        SessionState = "error"
)

type SessionInfo struct {
	ID         string `json:"id"`
	ProfileID  string `json:"profileId"`
	InstanceID string `json:"instanceId,omitempty"`
	// RuntimeID is stable across physical SSH reconnects for the same saved
	// profile. Generation identifies the particular SSH transport instance.
	// Both fields are additive so existing sessionId consumers remain compatible.
	RuntimeID  string `json:"runtimeId,omitempty"`
	Generation uint64 `json:"generation,omitempty"`
	// The connected endpoint stays fixed when a saved profile is edited.
	EndpointID   string       `json:"endpointId,omitempty"`
	Host         string       `json:"host,omitempty"`
	Port         int          `json:"port,omitempty"`
	Username     string       `json:"username,omitempty"`
	Color        string       `json:"color,omitempty"`
	Encoding     string       `json:"encoding,omitempty"`
	CliMode      string       `json:"-"`
	AttachedKind string       `json:"attachedKind,omitempty"`
	Name         string       `json:"name"`
	State        SessionState `json:"state"`
	Error        string       `json:"error,omitempty"`
	Cols         int          `json:"cols"`
	Rows         int          `json:"rows"`
	StartedAt    time.Time    `json:"startedAt"`
}

type RemoteFile struct {
	Name string `json:"name"`
	Path string `json:"path"`
	// Size is the link target's size for a symbolic link, because that is the
	// number the user is comparing. Mode still describes the link itself.
	Size  int64 `json:"size"`
	IsDir bool  `json:"isDir"`
	// IsLink marks a symbolic link. IsDir is true when the link resolves to a
	// directory, which is how a published tree usually looks (/bin, /lib,
	// /var/www/current): readdir reports those as links, so without resolving
	// the target the browser shows a directory as a file and offers a download
	// that cannot succeed.
	IsLink bool `json:"isLink"`
	// LinkTarget is what the link points at, verbatim, including a relative
	// target. Empty when the server would not resolve it.
	LinkTarget  string    `json:"linkTarget,omitempty"`
	Mode        string    `json:"mode"`
	ModTime     time.Time `json:"modTime"`
	Permissions string    `json:"permissions"`
}

// Reasons a recursive folder download leaves a remote entry behind. They are
// stable tokens for the frontend to translate, never display text.
const (
	// FolderDownloadSkipSymlink marks a symbolic link. Links are not followed
	// during a folder download: one inside the tree may point anywhere,
	// including outside the directory the user asked for.
	FolderDownloadSkipSymlink = "symlink"
	// FolderDownloadSkipUnreadable marks an entry the server refused to serve.
	FolderDownloadSkipUnreadable = "unreadable"
)

// FolderDownloadSkip names one remote entry a folder download did not copy.
type FolderDownloadSkip struct {
	Path   string `json:"path"`
	Reason string `json:"reason"`
	// Detail carries the server's message for an unreadable entry, or the link
	// target when the walker could resolve one.
	Detail string `json:"detail,omitempty"`
}

// FolderDownloadResult reports what a recursive folder download actually
// copied. A folder download deliberately leaves some entries behind, so the
// absence of an error must not be read as "the local tree mirrors the remote
// one": without Skipped, a backup of /etc/nginx looked complete while
// sites-enabled — the directory it exists to serve — was missing.
type FolderDownloadResult struct {
	Files       int                  `json:"files"`
	Directories int                  `json:"directories"`
	Skipped     []FolderDownloadSkip `json:"skipped"`
}

// ProbeSample describes one measurement along the current session's route.
type ProbeSample struct {
	At     time.Time `json:"at"`
	Method string    `json:"method"`
	State  string    `json:"state"`
	RTTMs  float64   `json:"rttMs"`
}

type Metrics struct {
	SessionID       string        `json:"sessionId"`
	Online          bool          `json:"online"`
	Host            string        `json:"host"`
	OS              string        `json:"os,omitempty"`
	DiskPath        string        `json:"diskPath,omitempty"`
	Uptime          string        `json:"uptime"`
	LoadAverage     string        `json:"loadAverage"`
	CPUCount        int           `json:"cpuCount,omitempty"`
	CPUPercent      float64       `json:"cpuPercent"`
	MemoryUsedMB    int64         `json:"memoryUsedMb"`
	MemoryTotalMB   int64         `json:"memoryTotalMb"`
	MemoryPercent   float64       `json:"memoryPercent"`
	SwapUsedMB      int64         `json:"swapUsedMb"`
	SwapTotalMB     int64         `json:"swapTotalMb"`
	DiskUsed        string        `json:"diskUsed"`
	DiskTotal       string        `json:"diskTotal"`
	DiskPercent     float64       `json:"diskPercent"`
	NetworkRxPerSec int64         `json:"networkRxPerSec"`
	NetworkTxPerSec int64         `json:"networkTxPerSec"`
	LatencyMs       int64         `json:"latencyMs"`
	ProbeHistory    []ProbeSample `json:"probeHistory,omitempty"`
	TopProcesses    []ProcessInfo `json:"topProcesses"`
	UpdatedAt       time.Time     `json:"updatedAt"`
	Error           string        `json:"error,omitempty"`
}

type ProcessInfo struct {
	User    string  `json:"user"`
	PID     string  `json:"pid"`
	CPU     float64 `json:"cpu"`
	Memory  float64 `json:"memory"`
	Command string  `json:"command"`
}

type LogEntry struct {
	Time    time.Time `json:"time"`
	Level   string    `json:"level"`
	Message string    `json:"message"`
}

type TunnelType string

const (
	TunnelLocal   TunnelType = "local"
	TunnelRemote  TunnelType = "remote"
	TunnelDynamic TunnelType = "dynamic"
)

type TunnelRule struct {
	ID       string     `json:"id"`
	Type     TunnelType `json:"type"`
	Local    string     `json:"local"`
	Remote   string     `json:"remote"`
	BindHost string     `json:"bindHost,omitempty"`
}

type TunnelStatus struct {
	Rule   TunnelRule `json:"rule"`
	Active bool       `json:"active"`
	Error  string     `json:"error,omitempty"`
}

type NetworkHop struct {
	Index   int     `json:"index"`
	Host    string  `json:"host"`
	IP      string  `json:"ip"`
	RTT1    float64 `json:"rtt1"`
	RTT2    float64 `json:"rtt2"`
	RTT3    float64 `json:"rtt3"`
	Timeout bool    `json:"timeout"`
	Loss    float64 `json:"loss"`
	Jitter  float64 `json:"jitter"`
}

type NetworkPath struct {
	Target   string       `json:"target"`
	Hops     []NetworkHop `json:"hops"`
	TotalRTT float64      `json:"totalRtt"`
	PingAvg  float64      `json:"pingAvg"`
	PingMin  float64      `json:"pingMin"`
	PingMax  float64      `json:"pingMax"`
	PingLoss float64      `json:"pingLoss"`
	Jitter   float64      `json:"jitter"`
	TracedAt time.Time    `json:"tracedAt"`
}

type LocalFile struct {
	Name    string    `json:"name"`
	Path    string    `json:"path"`
	Size    int64     `json:"size"`
	IsDir   bool      `json:"isDir"`
	ModTime time.Time `json:"modTime"`
}

// DocumentContent is a loaded text document together with a fingerprint of the
// bytes it was loaded from.
//
// An editor that only keeps the text cannot tell "the file is what I opened"
// from "someone rewrote the file while I had it open". A tab left open for
// hours is the normal case: certbot, ansible, or a colleague's SSH session
// changes the file underneath it, and saving then silently discards that work.
type DocumentContent struct {
	Content  string `json:"content"`
	Encoding string `json:"encoding,omitempty"`
	// Conflict is true when a restore was refused because the target changed
	// after the preview. Content is omitted in that response and Version is the
	// current target fingerprint.
	Conflict bool `json:"conflict,omitempty"`
	// Version is the fingerprint to send back as expectedVersion when saving.
	Version string `json:"version"`
}

// DocumentSaveResult reports whether a save landed.
//
// A conflict is deliberately not an error: the file on disk is intact and the
// user has to choose between reloading it and overwriting it. Returning an
// error would leave the caller with nothing to offer but "try again".
type DocumentSaveResult struct {
	Saved         bool `json:"saved"`
	HistoryFailed bool `json:"historyFailed,omitempty"`
	// Conflict is true when the file on disk no longer matches the version the
	// editor loaded, so expectedVersion was not honoured and nothing was
	// written.
	Conflict bool `json:"conflict"`
	// Version of the content now on disk. A retry that chooses to overwrite
	// must send this as expectedVersion, or it will conflict again.
	Version string `json:"version"`
	// BackupPath is set when a pre-save .bak snapshot was written on the remote host.
	BackupPath string `json:"backupPath,omitempty"`
}

type LogFile struct {
	Name    string    `json:"name"`
	Path    string    `json:"path"`
	Size    int64     `json:"size"`
	ModTime time.Time `json:"modTime"`
}

type Recording struct {
	Name    string    `json:"name"`
	Size    int64     `json:"size"`
	ModTime time.Time `json:"modTime"`
}

type AiConfig struct {
	Provider string `json:"provider"`
	APIKey   string `json:"apiKey"`
	Endpoint string `json:"endpoint"`
	Model    string `json:"model"`
}

type AiFunctionCall struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type AiToolCall struct {
	ID               string         `json:"id"`
	Type             string         `json:"type"`
	Function         AiFunctionCall `json:"function"`
	ThoughtSignature string         `json:"thoughtSignature,omitempty"`
}

type AiMessage struct {
	Role             string       `json:"role"`
	Content          string       `json:"content"`
	ReasoningContent string       `json:"reasoningContent,omitempty"`
	ToolCalls        []AiToolCall `json:"toolCalls,omitempty"`
	ToolCallID       string       `json:"toolCallId,omitempty"`
}

type AiToolResult struct {
	ToolCallID string `json:"toolCallId"`
	Content    string `json:"content"`
}

type AiChatRequest struct {
	Messages    []AiMessage `json:"messages"`
	Context     string      `json:"context"`
	SessionID   string      `json:"sessionId"`
	ChatID      string      `json:"chatId"`
	RequestID   string      `json:"requestId"`
	EnableTools bool        `json:"enableTools"`
}

type AiTokenUsage struct {
	PromptTokens     int64 `json:"promptTokens"`
	CompletionTokens int64 `json:"completionTokens"`
	TotalTokens      int64 `json:"totalTokens"`
}

type ServiceInfo struct {
	Name        string  `json:"name"` // full unit name, e.g. "nginx.service"
	Description string  `json:"description"`
	LoadState   string  `json:"loadState"`   // loaded|not-found|masked
	ActiveState string  `json:"activeState"` // active|inactive|failed|activating|deactivating
	SubState    string  `json:"subState"`    // running|exited|dead|...
	Enabled     string  `json:"enabled"`     // enabled|disabled|static|masked|"" when unknown
	CPUPercent  float64 `json:"cpuPercent"`  // aggregate CPU percentage of processes in this unit
	MemoryBytes int64   `json:"memoryBytes"` // aggregate resident memory of processes in this unit
	// ResourceStats reports whether CPUPercent/MemoryBytes were measured at all.
	// Resource collection needs a ps that knows the systemd unit column, which
	// minimal hosts lack; without this flag "not measured" and "measured zero"
	// both arrive as 0.
	ResourceStats bool `json:"resourceStats"`
}

// ServiceActionResult separates command acceptance from the state observed
// immediately afterward. Verified is false when the action command ran but the
// requested state could not be confirmed.
type ServiceActionResult struct {
	Unit           string `json:"unit"`
	Action         string `json:"action"`
	LoadState      string `json:"loadState"`
	ActiveState    string `json:"activeState"`
	SubState       string `json:"subState"`
	UnitFileState  string `json:"unitFileState"`
	Result         string `json:"result"`
	ExecMainStatus int    `json:"execMainStatus"`
	Verified       bool   `json:"verified"`
	Verification   string `json:"verification,omitempty"`
}

type CronJob struct {
	ID       string `json:"id"`
	Schedule string `json:"schedule"`
	Command  string `json:"command"`
	Enabled  bool   `json:"enabled"`
}

type WebsiteInfo struct {
	Backend     string   `json:"backend"` // nginx|apache
	Mode        string   `json:"mode"`    // sites|confd
	Name        string   `json:"name"`
	Enabled     bool     `json:"enabled"`
	ServerNames []string `json:"serverNames"`
	Listen      []string `json:"listen"`
	Root        string   `json:"root"`
}

type WebsiteStatus struct {
	Backends []string      `json:"backends"`
	Sites    []WebsiteInfo `json:"sites"`
	// Unreadable counts site configs that exist but could not be read, which on
	// a non-root session means the listing is incomplete rather than empty.
	// Status runs unprivileged by design, so this is expected, not an error.
	Unreadable int `json:"unreadable"`
}

type FirewallRule struct {
	Index    int    `json:"index"`    // ufw numbered index (1-based); -1 for firewalld
	Raw      string `json:"raw"`      // raw rule text (ufw numbered line body / firewalld port or rich-rule string)
	Action   string `json:"action"`   // allow|deny|reject|limit
	Port     string `json:"port"`     // "8080" or "8000:8100" (normalized with ':' for ranges); may be "" for non-port rules
	Protocol string `json:"protocol"` // tcp|udp|""
	Source   string `json:"source"`   // CIDR/IP or "" meaning anywhere
	V6       bool   `json:"v6"`
}

type FirewallStatus struct {
	Backend       string         `json:"backend"` // "ufw" | "firewalld" | "none"
	Enabled       bool           `json:"enabled"`
	DefaultPolicy string         `json:"defaultPolicy"` // ufw: e.g. "deny (incoming), allow (outgoing)"; firewalld: default zone name
	SSHPort       int            `json:"sshPort"`       // the port of THIS session's SSH connection (for lockout warnings in the UI)
	Rules         []FirewallRule `json:"rules"`
}

// FirewallActionResult reports the complete state read back after a mutation.
// A successful mutation with a failed or mismatched readback is returned with
// Verified=false instead of being presented as an unconditional success.
type FirewallActionResult struct {
	Status       FirewallStatus `json:"status"`
	Verified     bool           `json:"verified"`
	Verification string         `json:"verification,omitempty"`
}

type ContainerInfo struct {
	ID      string   `json:"id"`
	Names   []string `json:"names"`
	Image   string   `json:"image"`
	State   string   `json:"state"`
	Status  string   `json:"status"`
	Ports   string   `json:"ports"`
	Created int64    `json:"created"`
}

// LocalShellOption describes an allowlisted local shell discovered on this host.
type LocalShellOption struct {
	ID      string   `json:"id"`
	Label   string   `json:"label"`
	Command string   `json:"command"`
	Args    []string `json:"args,omitempty"`
	Kind    string   `json:"kind"` // powershell | cmd | bash | wsl | shell
}

// LocalPublicKey describes a public key found in ~/.ssh/*.pub.
type LocalPublicKey struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	KeyType     string `json:"keyType"`
	Fingerprint string `json:"fingerprint"`
	Comment     string `json:"comment,omitempty"`
}

// ChangeAuditEntry records a GUI/AI/CLI/MCP mutation for the audit timeline.
type ChangeAuditEntry struct {
	ID           string        `json:"id"`
	Timestamp    time.Time     `json:"timestamp"`
	Source       string        `json:"source"`
	Operation    string        `json:"operation"`
	Target       string        `json:"target"`
	SessionID    string        `json:"sessionId,omitempty"`
	HostLabel    string        `json:"hostLabel,omitempty"`
	Outcome      string        `json:"outcome"`
	Verification string        `json:"verification,omitempty"`
	DurationMs   int64         `json:"durationMs,omitempty"`
	Detail       string        `json:"detail,omitempty"`
	BackupPath   string        `json:"backupPath,omitempty"`
	Runbook      *RunbookAudit `json:"runbook,omitempty"`
}

// RunbookAudit keeps the exact citation and observed result without storing
// commands, terminal output, absolute paths or AI conversations.
type RunbookAudit struct {
	RootID       string `json:"rootId,omitempty"`
	RelPath      string `json:"relPath"`
	Revision     string `json:"revision"`
	StartLine    int    `json:"startLine"`
	EndLine      int    `json:"endLine"`
	Mode         string `json:"mode"`
	InspectionID string `json:"inspectionId,omitempty"`
	ExitCode     *int   `json:"exitCode,omitempty"`
	Review       string `json:"review,omitempty"`
	ReviewedAt   string `json:"reviewedAt,omitempty"`
	Note         string `json:"note,omitempty"`
}

// OnePasswordVault describes a vault accessible to the local 1Password CLI.
type OnePasswordVault struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// OnePasswordStatus summarizes availability and sign-in state of the local op CLI.
type OnePasswordStatus struct {
	Available bool               `json:"available"`
	Version   string             `json:"version,omitempty"`
	SignedIn  bool               `json:"signedIn"`
	Account   string             `json:"account,omitempty"`
	Vaults    []OnePasswordVault `json:"vaults,omitempty"`
	Error     string             `json:"error,omitempty"`
}

// OnePasswordBackupItem describes an encrypted gxShell backup document stored in 1Password.
type OnePasswordBackupItem struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	VaultID   string `json:"vaultId"`
	VaultName string `json:"vaultName"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}
