package app

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"gxShell/backend/config"
	"gxShell/backend/localterm"
	"gxShell/backend/termio"
	"gxShell/backend/types"
)

// Connect establishes an SSH connection to a server profile.
func (a *App) Connect(profileID string, cols int, rows int) (types.SessionInfo, error) {
	return a.ConnectWithSecrets(profileID, "", "", cols, rows)
}

// ConnectWithSecrets establishes an SSH connection with provided credentials.
func (a *App) ConnectWithSecrets(profileID string, password string, privateKeyPassphrase string, cols int, rows int) (types.SessionInfo, error) {
	return a.ConnectTerminal(profileID, "", password, privateKeyPassphrase, cols, rows)
}

// ConnectTerminal opens or restores one independently addressable terminal.
func (a *App) ConnectTerminal(profileID string, instanceID string, password string, privateKeyPassphrase string, cols int, rows int) (types.SessionInfo, error) {
	// Check rate limit
	if err := a.rateLimiter.CheckAndRecord(profileID); err != nil {
		return types.SessionInfo{}, err
	}

	fullProfile, err := a.getProfileForConnect(profileID)
	if err != nil {
		return types.SessionInfo{}, err
	}

	// Load saved secrets if RememberPassword is enabled
	if fullProfile.RememberPassword {
		if err := a.loadProfileSecrets(&fullProfile); err != nil {
			return types.SessionInfo{}, err
		}
	}

	// Override with provided credentials
	if password != "" {
		fullProfile.Password = password
	}
	if privateKeyPassphrase != "" {
		fullProfile.PrivateKeyPassphrase = privateKeyPassphrase
	}

	// Clear sensitive data after connection attempt
	defer func() {
		fullProfile.Password = ""
		fullProfile.PrivateKeyPassphrase = ""
	}()

	jumpProfile, err := a.connectionJumpProfile(fullProfile.ProxyJumpID)
	if err != nil {
		return types.SessionInfo{}, err
	}

	settings, settingsErr := a.store.GetSettings()
	if settingsErr != nil {
		a.log.Error("failed to read settings: " + settingsErr.Error())
		settings = config.DefaultSettings()
	}
	defaultSettings := config.DefaultSettings()
	if settings.ConnectionTimeout <= 0 {
		settings.ConnectionTimeout = defaultSettings.ConnectionTimeout
	}
	if settings.MonitorIntervalSec <= 0 {
		settings.MonitorIntervalSec = defaultSettings.MonitorIntervalSec
	}
	if fullProfile.Terminal == nil {
		fullProfile.Terminal = &settings.Terminal
	}

	info, established, err := a.ssh.ConnectInstanceViaJumpWithStatus(fullProfile, jumpProfile, instanceID, settings.ConnectionTimeout, cols, rows)
	if err != nil {
		a.log.Error("connect failed: " + err.Error())
		return info, err
	}

	// A concurrent caller may have waited for and reused the same physical
	// connection. Only its owner performs per-connection setup and post-login
	// commands; replaying those side effects is both noisy and unsafe.
	if !established {
		return info, nil
	}

	// Reset rate limiter on successful connection
	a.rateLimiter.Reset(profileID)
	a.touchProfile(profileID)

	// Start monitoring if enabled
	if settings.MonitorEnabled {
		a.monitor.Start(info.ID, settings.MonitorIntervalSec)
	}

	// Start tunnels if configured
	if instanceID == "" && len(fullProfile.Tunnels) > 0 {
		client, clientErr := a.ssh.Client(info.ID)
		if clientErr == nil {
			a.tunnels.StartTunnels(info.ID, client, fullProfile.Tunnels)
		}
	}

	// Apply post-connect actions before returning the session, so frontend input
	// cannot interleave with the generated shell script.
	a.runPostConnectActions(info.ID, fullProfile)

	return info, nil
}

func (a *App) connectionJumpProfile(id string) (types.Profile, error) {
	if id == "" {
		return types.Profile{}, nil
	}
	jump, err := a.getProfileForConnect(id)
	if err != nil {
		return types.Profile{}, fmt.Errorf("jump host profile not found: %w", err)
	}
	if jump.ProxyJumpID != "" {
		return types.Profile{}, errors.New("nested proxy jump is not supported")
	}
	if jump.RememberPassword {
		if err := a.loadProfileSecrets(&jump); err != nil {
			return types.Profile{}, fmt.Errorf("jump host secrets load failed: %w", err)
		}
	}
	return jump, nil
}

// Disconnect closes an SSH or local terminal session. Cross-subsystem cleanup
// (monitor, SFTP cache, tunnels, ping, AI tool grants, CLI session pins) is
// deliberately NOT repeated here: it lives in the ssh.Manager onClosed
// callback (see startup), which fires exactly once on every disconnect path —
// including server-initiated drops that never pass through this method.
func (a *App) Disconnect(sessionID string) error {
	backend, err := a.terminalBackend(sessionID)
	if err != nil {
		return err
	}
	return backend.Disconnect(sessionID)
}

// ConnectLocal establishes a local terminal session.
func (a *App) ConnectLocal(cols int, rows int) (types.SessionInfo, error) {
	settings, err := a.store.GetSettings()
	if err != nil {
		settings = config.DefaultSettings()
	}
	return a.local.ConnectWithOptions(settings.Terminal.LocalShell, settings.Terminal.LocalStartDirectory, cols, rows)
}

// ListLocalShells returns allowlisted local shells discovered on this machine.
func (a *App) ListLocalShells() []types.LocalShellOption {
	return localterm.DiscoverShells()
}

// ConnectLocalShell opens a local terminal using an allowlisted shell ID
// returned by ListLocalShells.
func (a *App) ConnectLocalShell(shellID string, cols int, rows int) (types.SessionInfo, error) {
	shellID = strings.TrimSpace(shellID)
	if shellID == "" {
		return a.ConnectLocal(cols, rows)
	}
	settings, err := a.store.GetSettings()
	if err != nil {
		settings = config.DefaultSettings()
	}
	for _, option := range localterm.DiscoverShells() {
		if option.ID == shellID {
			return a.local.ConnectCommand(option.Command, option.Args, option.Label, settings.Terminal.LocalStartDirectory, cols, rows)
		}
	}
	return types.SessionInfo{}, fmt.Errorf("local shell %q is not available", shellID)
}

// Reconnect re-establishes a disconnected SSH session.
func (a *App) Reconnect(sessionID string) (types.SessionInfo, error) {
	return a.ReconnectWithSecrets(sessionID, "", "")
}

// ReconnectWithSecrets re-establishes a session with provided credentials.
func (a *App) ReconnectWithSecrets(sessionID string, password string, privateKeyPassphrase string) (types.SessionInfo, error) {
	if strings.HasPrefix(sessionID, "exec-") {
		return types.SessionInfo{}, errors.New("attached exec sessions cannot be reconnected directly")
	}
	old, err := a.ssh.Get(sessionID)
	if err != nil {
		return types.SessionInfo{}, err
	}
	_ = a.Disconnect(sessionID)
	return a.ConnectTerminal(old.ProfileID, old.InstanceID, password, privateKeyPassphrase, old.Cols, old.Rows)
}

// WriteToTerminal sends data to a terminal session.
func (a *App) WriteToTerminal(sessionID string, data string) error {
	backend, err := a.terminalBackend(sessionID)
	if err != nil {
		return err
	}
	return backend.Write(sessionID, data)
}

// AcknowledgeTerminalOutput releases the renderer's parsed output bytes.
// Each renderer releases its own credit after parsing the stream.
func (a *App) AcknowledgeTerminalOutput(ctx context.Context, sessionID string, offset uint64) {
	if backend, err := a.terminalBackend(sessionID); err == nil {
		consumer := ""
		if win := callerWindow(ctx); win != nil && strings.HasPrefix(win.Name(), "terminal-") {
			if win.Name() != "terminal-"+sessionID {
				return
			}
			consumer = win.Name()
		}
		backend.AcknowledgeOutput(sessionID, offset, consumer)
	}
}

// ReplayTerminalOutput recovers events lost during a renderer reload.
// Cumulative offsets let an existing parser discard the portion it received.
func (a *App) ReplayTerminalOutput(sessionID string) []termio.OutputChunk {
	if backend, err := a.terminalBackend(sessionID); err == nil {
		return backend.ReplayOutput(sessionID)
	}
	return []termio.OutputChunk{}
}

// ResizeTerminal adjusts the terminal dimensions.
func (a *App) ResizeTerminal(sessionID string, cols int, rows int) error {
	backend, err := a.terminalBackend(sessionID)
	if err != nil {
		return err
	}
	return backend.Resize(sessionID, cols, rows)
}

// ListSessions returns all active terminal sessions.
func (a *App) ListSessions() []types.SessionInfo {
	sessions := []types.SessionInfo{}
	for _, backend := range a.terminalBackends() {
		sessions = append(sessions, backend.List()...)
	}
	return sessions
}

// SendCommandToTerminal sends a command to a terminal with automatic newline.
func (a *App) SendCommandToTerminal(sessionID string, command string) error {
	if !strings.HasSuffix(command, "\n") {
		command += "\n"
	}
	backend, err := a.terminalBackend(sessionID)
	if err != nil {
		return err
	}
	return backend.Write(sessionID, command)
}

// SendCommandToAll broadcasts a command to all active SSH sessions.
func (a *App) SendCommandToAll(command string) error {
	sessions := a.ssh.List()
	if len(sessions) == 0 {
		return fmt.Errorf("no active sessions")
	}
	if !strings.HasSuffix(command, "\n") {
		command += "\n"
	}
	var errs []string
	for _, s := range sessions {
		if err := a.ssh.Write(s.ID, command); err != nil {
			errs = append(errs, fmt.Sprintf("%s: %s", s.Name, err.Error()))
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("partial failure: %s", strings.Join(errs, "; "))
	}
	return nil
}

// LogCommand records a command execution to the history log.
func (a *App) LogCommand(sessionID string, line string) {
	host := ""
	if session, err := a.terminalInfo(sessionID); err == nil {
		host = session.Name
	}
	a.log.LogCommand(sessionID, host, line)
}

// ExportHistory opens the command history file for viewing.
func (a *App) ExportHistory() error {
	return a.log.OpenHistory()
}
