package sshmanager

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"gxShell/backend/termio"
	"gxShell/backend/types"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

type Manager struct {
	dialContext      func(context.Context, string, string) (net.Conn, error)
	outputLogFactory func(types.Profile) (OutputLog, error)
	mu               sync.RWMutex
	sessions         map[string]*Session
	// runtimes survives individual session teardown. It is the small identity
	// registry that lets a later reconnect receive a new generation while
	// consumers continue to refer to the same remote runtime.
	runtimes map[string]*runtimeRecord
	// A renderer may still remember an evicted runtime's last generation.
	retiredGeneration uint64
	// connecting gives each stable runtime one connection owner. Concurrent
	// callers wait for that owner's result instead of creating a second
	// transport that would supersede a healthy terminal generation.
	connecting     map[string]*connectCall
	emit           func(event string, data any)
	knownHostsPath string
	// onClosed runs after a session is fully torn down, on EVERY disconnect
	// path: user close, keepalive failure, shell exit, shutdown. The app wires
	// cross-subsystem cleanup (monitor, tunnels, SFTP cache, ping, AI tools)
	// here; without it a server-initiated drop leaks the monitor poller and
	// keeps tunnel listeners bound, so a later auto-reconnect cannot rebind its
	// tunnels (address already in use).
	onClosed          func(sessionID string)
	prompts           AuthenticationPrompts
	keepaliveSec      atomic.Int64
	outputFlowEnabled atomic.Bool
}

// KeyboardInteractivePrompt asks the user to answer server authentication
// prompts. echos[i] reports whether the user's answer to questions[i] may be
// shown in clear text.
type KeyboardInteractivePrompt func(sessionID, name, instruction string, questions []string, echos []bool) ([]string, error)

type Session struct {
	outputLog  OutputLog
	outputWG   sync.WaitGroup
	outputFlow *termio.OutputFlow
	info       types.SessionInfo
	// port is the remote SSH port from the connecting profile. It is immutable
	// after Connect, and exposed via SessionPort for firewall lockout guards.
	port          int
	client        *ssh.Client
	jumpClient    *ssh.Client
	shell         *ssh.Session
	stdin         io.WriteCloser
	writer        *termio.WriteQueue
	cancelConnect context.CancelFunc
	done          chan struct{}
	closeOnce     sync.Once
	mu            sync.RWMutex
	probeMu       sync.Mutex
	probeIP       netip.Addr
	recorder      *castRecorder
	terminalType  string
	cliMode       string
	sharedClient  bool
	windowsHost   bool
	parentID      string
}

// IsWindowsOpenSSHVersion recognises Microsoft's OpenSSH server banner without
// opening a second channel or issuing a shell command during connection setup.
func IsWindowsOpenSSHVersion(version string) bool {
	version = strings.ToLower(version)
	return strings.Contains(version, "openssh_for_windows") || strings.Contains(version, "openssh-windows")
}

// IsWindowsSession reports whether a live SSH session negotiated a native
// Windows OpenSSH banner. Monitoring uses it to select a PowerShell collector.
func (m *Manager) IsWindowsSession(id string) bool {
	session, err := m.get(id)
	if err != nil {
		return false
	}
	session.mu.RLock()
	defer session.mu.RUnlock()
	return session.windowsHost
}

// RemoteEncoding returns the effective interactive and exec-channel charset.
func (m *Manager) RemoteEncoding(id string) string {
	session, err := m.get(id)
	if err != nil {
		return "utf-8"
	}
	return session.encoding()
}

func (s *Session) encoding() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.info.Encoding
}

// SetTerminalEncoding changes only the current PTY. A new connection starts
// from the profile or global settings, even if it reuses this runtime ID.
func (m *Manager) SetTerminalEncoding(id, value string) error {
	name := types.NormalizeTerminalEncoding(value)
	if name == "auto" {
		return errors.New("choose a supported terminal encoding")
	}
	session, err := m.get(id)
	if err != nil {
		return err
	}
	session.mu.Lock()
	if session.info.State != types.SessionConnected {
		session.mu.Unlock()
		return errors.New("terminal session is not connected")
	}
	session.info.Encoding = name
	session.mu.Unlock()
	m.emitSession("terminal:encoding", session, map[string]any{"encoding": name})
	return nil
}

type OutputLog interface {
	WriteStream(stream int, text string)
	Close() error
}

// SetOutputLogFactory must be configured before connections can start.
func (m *Manager) SetOutputLogFactory(factory func(types.Profile) (OutputLog, error)) {
	m.outputLogFactory = factory
}

// EnableOutputFlowControl enables renderer acknowledgements for new sessions.
// Headless manager users can continue consuming the output synchronously.
func (m *Manager) EnableOutputFlowControl() { m.outputFlowEnabled.Store(true) }

func (m *Manager) AcknowledgeOutput(id string, offset uint64, consumer string) {
	if session, err := m.get(id); err == nil && session.outputFlow != nil {
		session.outputFlow.AcknowledgeConsumer(consumer, offset)
	}
}

func (m *Manager) SetOutputConsumer(id, consumer string, active bool) {
	if session, err := m.get(id); err == nil && session.outputFlow != nil {
		session.outputFlow.SetConsumer(consumer, active)
	}
}

func (m *Manager) ReplayOutput(id string) []termio.OutputChunk {
	if session, err := m.get(id); err == nil && session.outputFlow != nil {
		return session.outputFlow.Pending()
	}
	return []termio.OutputChunk{}
}

// SetDialContext is configured before connections start. Only the first hop
// uses it; connections from a jump host still use the SSH client's dialer.
func (m *Manager) SetDialContext(dial func(context.Context, string, string) (net.Conn, error)) {
	m.dialContext = dial
}

func NewManager(knownHostsPath string, emit func(event string, data any), confirm func(host, fingerprint string) bool) *Manager {
	m := &Manager{
		sessions:       map[string]*Session{},
		runtimes:       map[string]*runtimeRecord{},
		connecting:     map[string]*connectCall{},
		emit:           emit,
		knownHostsPath: knownHostsPath,
		prompts:        AuthenticationPrompts{ConfirmHostKey: confirm},
	}
	m.keepaliveSec.Store(30)
	return m
}

// SetKeepAliveInterval sets the SSH ServerAliveInterval in seconds.
// 0 disables keepalive probes; values between 1 and 9 clamp to 10; values above
// 300 clamp to 300; negative values reset to the 30s default.
func (m *Manager) SetKeepAliveInterval(seconds int) {
	if seconds < 0 {
		seconds = 30
	} else if seconds > 0 && seconds < 10 {
		seconds = 10
	} else if seconds > 300 {
		seconds = 300
	}
	m.keepaliveSec.Store(int64(seconds))
}

// KeepAliveInterval returns the currently configured keepalive interval in seconds.
func (m *Manager) KeepAliveInterval() int {
	return int(m.keepaliveSec.Load())
}

// SetOnClosed registers the post-teardown callback. Must be set during app
// startup, before any session can connect.
func (m *Manager) SetOnClosed(fn func(sessionID string)) {
	m.onClosed = fn
}

// SetKeyboardInteractivePrompt registers the UI bridge for interactive auth
// challenges. Must be set during app startup, before any session can connect.
func (m *Manager) SetKeyboardInteractivePrompt(fn KeyboardInteractivePrompt) {
	m.prompts.KeyboardInteractive = fn
}

// SetHostKeyChangeConfirm registers the UI bridge for the host-key-changed
// decision. Must be set during app startup, before any session can connect.
func (m *Manager) SetHostKeyChangeConfirm(fn func(host, oldFingerprint, newFingerprint string) bool) {
	m.prompts.ConfirmHostKeyChange = fn
}

const maxSessions = 20

func (m *Manager) Connect(profile types.Profile, timeoutSec int, cols int, rows int) (types.SessionInfo, error) {
	return m.ConnectViaJump(profile, types.Profile{}, timeoutSec, cols, rows)
}

func (m *Manager) ConnectViaJump(profile types.Profile, jumpProfile types.Profile, timeoutSec int, cols int, rows int) (types.SessionInfo, error) {
	info, _, err := m.ConnectViaJumpWithStatus(profile, jumpProfile, timeoutSec, cols, rows)
	return info, err
}

// ConnectViaJumpWithStatus returns established=false when this call reused an
// active session or waited for another caller that owned the handshake. The
// app uses this bit to avoid running monitor/tunnel/post-connect setup twice.
func (m *Manager) ConnectViaJumpWithStatus(profile types.Profile, jumpProfile types.Profile, timeoutSec int, cols int, rows int) (info types.SessionInfo, established bool, err error) {
	return m.ConnectInstanceViaJumpWithStatus(profile, jumpProfile, "", timeoutSec, cols, rows)
}

// Each terminal instance owns its transport and reconnect generation. The empty
// instance remains the default connection used by the CLI and profile actions.
func (m *Manager) ConnectInstanceViaJumpWithStatus(profile types.Profile, jumpProfile types.Profile, instanceID string, timeoutSec int, cols int, rows int) (info types.SessionInfo, established bool, err error) {
	if len(instanceID) > 64 || strings.IndexFunc(instanceID, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-')
	}) >= 0 {
		return info, false, errors.New("invalid terminal instance ID")
	}
	if profile.ProxyJumpID != "" && profile.ProxyJumpID != jumpProfile.ID || jumpProfile.ProxyJumpID != "" {
		return info, false, errors.New("invalid or missing jump host")
	}
	if profile.Port <= 0 {
		profile.Port = 22
	}
	if jumpProfile.ID != "" && jumpProfile.Port <= 0 {
		jumpProfile.Port = 22
	}
	runtimeID := RuntimeIDForProfile(profile)
	if instanceID != "" {
		runtimeID += ":terminal:" + instanceID
	}
	endpointID := EndpointID(profile, jumpProfile)
	existing, call, owner := m.beginRuntimeConnect(runtimeID)
	if !owner {
		if call != nil {
			<-call.done
			if call.err != nil {
				return call.info, false, call.err
			}
			existing = call.info
		}
		if existing.EndpointID != endpointID {
			return types.SessionInfo{}, false, ErrEndpointChanged
		}
		return existing, false, nil
	}

	defer func() {
		m.finishRuntimeConnect(runtimeID, call, info, err)
	}()
	profile.EndpointID = endpointID
	info, err = m.connectViaJumpOwned(profile, jumpProfile, instanceID, runtimeID, timeoutSec, cols, rows)
	return info, true, err
}

func (m *Manager) connectViaJumpOwned(profile types.Profile, jumpProfile types.Profile, instanceID, runtimeID string, timeoutSec int, cols int, rows int) (types.SessionInfo, error) {
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 34
	}

	id := newSessionID()
	info := types.SessionInfo{
		ID:         id,
		ProfileID:  profile.ID,
		EndpointID: profile.EndpointID,
		Host:       profile.Host,
		Port:       profile.Port,
		Username:   profile.Username,
		Color:      profile.Color,
		Encoding:   "utf-8",
		CliMode:    strings.TrimSpace(profile.CliMode),
		InstanceID: instanceID,
		Name:       profile.Name,
		RuntimeID:  runtimeID,
		State:      types.SessionConnecting,
		Cols:       cols,
		Rows:       rows,
		StartedAt:  time.Now(),
	}
	terminalType := "xterm-256color"
	if profile.Terminal != nil {
		// The SSH banner identifies the server, not the shell's code page.
		if name := types.NormalizeTerminalEncoding(profile.Terminal.Encoding); name != "auto" {
			info.Encoding = name
		}
		terminalType = types.NormalizeTerminalType(profile.Terminal.TerminalType)
	}
	connectCtx, cancelConnect := context.WithCancel(context.Background())
	defer cancelConnect()
	session := &Session{info: info, cancelConnect: cancelConnect, port: profile.Port, done: make(chan struct{}), terminalType: terminalType, cliMode: strings.TrimSpace(profile.CliMode)}
	if m.outputFlowEnabled.Load() {
		session.outputFlow = termio.NewOutputFlow(session.done, termio.OutputWindow)
	}
	// The limit check and the insert share one critical section: a separate
	// count check would let concurrent connects race past the limit together.
	// Inserting before the (slow) handshake reserves the slot; failConnect
	// releases it on any failure.
	m.mu.Lock()
	if len(m.sessions) >= maxSessions {
		m.mu.Unlock()
		return types.SessionInfo{}, fmt.Errorf("connection limit reached (%d sessions max)", maxSessions)
	}
	generation := m.reserveRuntimeLocked(runtimeID, id)
	session.info.Generation = generation
	info.Generation = generation
	m.sessions[id] = session
	m.mu.Unlock()
	// Failed attempts still consume a generation; monotonicity is more
	// important than reusing an identity after a stale event escaped the bridge.
	m.emit("terminal:connecting", info)

	client, jumpClient, probeIP, err := m.dialAuthenticated(connectCtx, profile, jumpProfile, id, timeoutSec, m.prompts)
	if err != nil {
		m.failConnect(id, err, nil, nil)
		return info, err
	}
	windowsHost := IsWindowsOpenSSHVersion(string(client.ServerVersion()))
	session.mu.Lock()
	select {
	case <-session.done:
		session.mu.Unlock()
		_ = client.Close()
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
		return info, errors.New("connection cancelled")
	default:
		session.windowsHost = windowsHost
		session.client = client
		session.jumpClient = jumpClient
		session.probeIP = probeIP
	}
	session.mu.Unlock()
	shell, err := client.NewSession()
	if err != nil {
		m.failConnect(id, err, client, jumpClient)
		return info, err
	}

	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := shell.RequestPty(terminalType, rows, cols, modes); err != nil {
		_ = shell.Close()
		m.failConnect(id, err, client, jumpClient)
		return info, err
	}
	if profile.ForwardAgent {
		if warning, _ := setupAgentForwarding(client, shell, session.done); warning != "" {
			m.emitSession("terminal:notice", session, map[string]any{"message": warning})
		}
	}

	stdin, err := shell.StdinPipe()
	if err != nil {
		_ = shell.Close()
		m.failConnect(id, err, client, jumpClient)
		return info, err
	}
	stdout, err := shell.StdoutPipe()
	if err != nil {
		_ = shell.Close()
		m.failConnect(id, err, client, jumpClient)
		return info, err
	}
	stderr, err := shell.StderrPipe()
	if err != nil {
		_ = shell.Close()
		m.failConnect(id, err, client, jumpClient)
		return info, err
	}
	if err := shell.Shell(); err != nil {
		_ = shell.Close()
		m.failConnect(id, err, client, jumpClient)
		return info, err
	}

	var outputLog OutputLog
	if m.outputLogFactory != nil {
		outputLog, err = m.outputLogFactory(profile)
		if err != nil {
			m.emit("session-log:error", map[string]any{"sessionId": id, "error": err.Error()})
		}
	}
	session.mu.Lock()
	select {
	case <-session.done:
		// Disconnect/Shutdown removed this session while the handshake was still
		// in flight. closeOnce already ran with every field nil, so nothing else
		// will ever close what we just opened — close it here, or the TCP
		// connection and remote shell leak with no code path left to reach them.
		session.mu.Unlock()
		if outputLog != nil {
			_ = outputLog.Close()
		}
		_ = shell.Close()
		_ = client.Close()
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
		return info, errors.New("connection cancelled")
	default:
	}
	session.client = client
	session.jumpClient = jumpClient
	session.shell = shell
	session.stdin = stdin
	session.writer = termio.NewWriteQueue(session.done, 1024*1024, func(data []byte) error {
		session.mu.RLock()
		input := session.stdin
		session.mu.RUnlock()
		if input == nil {
			return errors.New("terminal is not writable")
		}
		_, writeErr := input.Write(data)
		return writeErr
	}, func(writeErr error) {
		m.emitSession("terminal:error", session, map[string]any{"error": "terminal input failed: " + writeErr.Error()})
		go func() { _ = m.Disconnect(id) }()
	})
	session.info.State = types.SessionConnected
	session.outputLog = outputLog
	session.outputWG.Add(2)
	info = session.info
	session.mu.Unlock()
	m.updateRuntimeState(session, RuntimeActive)
	m.emit("terminal:connected", info)

	go m.forwardOutputStream(session, stdout, 0)
	go m.forwardOutputStream(session, stderr, 1)
	go m.keepalive(id)
	go func() {
		defer func() {
			if r := recover(); r != nil {
				m.emitSession("terminal:error", session, map[string]any{
					"error": fmt.Sprintf("internal panic: %v", r),
				})
				m.Disconnect(id)
			}
		}()
		err := shell.Wait()
		session.outputWG.Wait()
		if err != nil && !isBenignShellWaitError(err) {
			m.emitSession("terminal:error", session, map[string]any{"error": err.Error()})
		}
		m.Disconnect(id)
	}()

	return info, nil
}

// forwardOutputStream streams one output pipe (stdout or stderr) to the frontend and
// the recorder. termio.Pump batches the raw reads (16ms/32KB) and re-splits
// them on UTF-8 rune boundaries, so high-throughput output does not flood the
// IPC bridge and CJK/emoji never straddle a chunk as invalid UTF-8.
func (m *Manager) forwardOutputStream(session *Session, reader io.Reader, stream int) {
	defer panicHandler(session, m)
	defer session.outputWG.Done()
	termio.PumpEncoded(reader, session.done, session.encoding, func(chunk string) {
		if session.outputFlow != nil {
			session.outputFlow.Deliver(chunk, func(offset uint64) {
				m.emitSession("terminal:data", session, map[string]any{"data": chunk, "outputOffset": offset})
			})
		} else {
			m.emitSession("terminal:data", session, map[string]any{"data": chunk})
		}
		session.mu.RLock()
		rec := session.recorder
		outputLog := session.outputLog
		session.mu.RUnlock()
		if rec != nil {
			rec.writeOutput(chunk)
		}
		if outputLog != nil {
			outputLog.WriteStream(stream, chunk)
		}
	})
}

// keepalive probes the connection with want-reply global requests — the same
// semantics as OpenSSH's ServerAliveInterval. The want-reply flag is what makes
// it a real liveness probe: on a silently dead link (NAT timeout, pulled cable,
// sleep/resume) a fire-and-forget request just sits in the kernel send buffer
// and never errors, while a missing reply here is detected within replyTimeout.
func (m *Manager) keepalive(id string) {
	const replyTimeout = 15 * time.Second
	const disabledPollInterval = 5 * time.Second
	m.mu.RLock()
	session := m.sessions[id]
	m.mu.RUnlock()
	if session == nil {
		return
	}
	defer panicHandler(session, m)
	for {
		sec := m.keepaliveSec.Load()
		wait := disabledPollInterval
		if sec > 0 {
			wait = time.Duration(sec) * time.Second
		}
		timer := time.NewTimer(wait)
		select {
		case <-session.done:
			timer.Stop()
			return
		case <-timer.C:
		}
		if sec <= 0 || m.keepaliveSec.Load() <= 0 {
			continue
		}
		session.mu.RLock()
		client := session.client
		session.mu.RUnlock()
		if client == nil {
			return
		}
		replied := make(chan error, 1)
		go func() {
			// Servers answer an unknown global request with REQUEST_FAILURE, which
			// still counts as a reply; only a transport error means the link died.
			_, _, err := client.SendRequest("keepalive@openssh.com", true, nil)
			replied <- err
		}()
		select {
		case err := <-replied:
			if err != nil {
				m.emitSession("terminal:error", session, map[string]any{"error": "connection lost (keepalive failed)"})
				go m.Disconnect(id)
				return
			}
		case <-time.After(replyTimeout):
			// Disconnect closes the transport, which unblocks the probe goroutine.
			m.emitSession("terminal:error", session, map[string]any{"error": "connection lost (keepalive timeout)"})
			go m.Disconnect(id)
			return
		case <-session.done:
			return
		}
	}
}

func (m *Manager) Write(id string, data string) error {
	session, err := m.get(id)
	if err != nil {
		return err
	}
	session.mu.RLock()
	writer := session.writer
	encodingName := session.info.Encoding
	session.mu.RUnlock()
	if writer == nil {
		return errors.New("terminal is not writable")
	}
	encoded, err := termio.EncodeInput(data, encodingName)
	if err != nil {
		return fmt.Errorf("terminal input cannot be encoded as %s: %w", encodingName, err)
	}
	return writer.Enqueue(encoded)
}

func (m *Manager) Resize(id string, cols int, rows int) error {
	session, err := m.get(id)
	if err != nil {
		return err
	}
	session.mu.Lock()
	shell := session.shell
	if shell == nil {
		session.mu.Unlock()
		return errors.New("terminal session is not ready")
	}
	session.info.Cols = cols
	session.info.Rows = rows
	rec := session.recorder
	session.mu.Unlock()
	// Network I/O stays outside the lock; see Write.
	if err := shell.WindowChange(rows, cols); err != nil {
		return err
	}
	if rec != nil {
		rec.writeResize(cols, rows)
	}
	return nil
}

// StartRecording begins recording the session's terminal output to a .cast file
// at path. It taps only stdout/stderr, not stdin. Shell-echoed commands are part
// of terminal output, while password prompts with echo disabled are not captured.
// Returns an error if the session is missing or already recording. The current
// terminal size seeds the .cast header.
func (m *Manager) StartRecording(id, path, title string) error {
	session, err := m.get(id)
	if err != nil {
		return err
	}
	session.mu.Lock()
	defer session.mu.Unlock()
	if session.recorder != nil {
		return recordingError("session is already recording")
	}
	cols, rows := session.info.Cols, session.info.Rows
	rec, err := newCastRecorder(path, title, cols, rows, session.terminalType)
	if err != nil {
		return err
	}
	session.recorder = rec
	return nil
}

// StopRecording finalizes the recording and returns the file path. Returns an
// error if the session is missing or was not recording.
func (m *Manager) StopRecording(id string) (string, error) {
	session, err := m.get(id)
	if err != nil {
		return "", err
	}
	session.mu.Lock()
	rec := session.recorder
	session.recorder = nil
	session.mu.Unlock()
	if rec == nil {
		return "", recordingError("session is not recording")
	}
	path := rec.filePath()
	if err := rec.close(); err != nil {
		return path, err
	}
	return path, nil
}

// IsRecording reports whether the session is currently recording.
func (m *Manager) IsRecording(id string) bool {
	session, err := m.get(id)
	if err != nil {
		return false
	}
	session.mu.RLock()
	defer session.mu.RUnlock()
	return session.recorder != nil
}

func (m *Manager) Disconnect(id string) error {
	m.mu.Lock()
	session := m.sessions[id]
	if session == nil {
		m.mu.Unlock()
		return errors.New("session not found")
	}
	delete(m.sessions, id)
	var childIDs []string
	if !session.sharedClient {
		for cid, child := range m.sessions {
			if child.parentID == id {
				childIDs = append(childIDs, cid)
			}
		}
	}
	m.mu.Unlock()

	var recCloseErr error
	session.closeOnce.Do(func() {
		session.mu.Lock()
		stdin := session.stdin
		shell := session.shell
		client := session.client
		jumpClient := session.jumpClient
		cancelConnect := session.cancelConnect
		isShared := session.sharedClient
		// Take the recorder under the lock but flush/close it after unlocking:
		// most disconnects (shell.Wait returning, keepalive failure, user close)
		// go through here rather than StopRecording, so without this an in-progress
		// recording would leak its file handle and lose its final buffered output.
		rec := session.recorder
		session.recorder = nil
		close(session.done)
		if session.info.State != types.SessionError {
			session.info.State = types.SessionDisconnected
		}
		info := session.info
		session.mu.Unlock()
		if !isShared {
			if info.State == types.SessionError {
				m.updateRuntimeState(session, RuntimeError)
			} else {
				m.updateRuntimeState(session, RuntimeDisconnected)
			}
		}

		// Close the transport first for owning sessions: client.Close() tears
		// down the TCP socket without writing any SSH message, which unblocks
		// channel writers stuck on a dead link. Attached child sessions
		// (e.g. Docker exec) borrow the parent's client and must only close
		// their own channel.
		if !isShared && client != nil {
			_ = client.Close()
		}
		// Child channel close can block writing to a dead transport. Tear
		// down the owning socket before waiting for the children.
		for _, cid := range childIDs {
			_ = m.Disconnect(cid)
		}
		if cancelConnect != nil {
			cancelConnect()
		}
		if !isShared && jumpClient != nil {
			_ = jumpClient.Close()
		}
		if shell != nil {
			_ = shell.Close()
		}
		if stdin != nil {
			_ = stdin.Close()
		}
		session.outputWG.Wait()
		if session.outputLog != nil {
			_ = session.outputLog.Close()
		}
		if rec != nil {
			if err := rec.close(); err != nil {
				recCloseErr = err
				m.emit("recording:error", map[string]any{
					"sessionId": id,
					"error":     "failed to finalize recording: " + err.Error(),
				})
			}
		}
		m.emit("terminal:disconnected", info)
		if m.onClosed != nil {
			m.onClosed(id)
		}
	})
	return recCloseErr
}

func (m *Manager) Get(id string) (types.SessionInfo, error) {
	session, err := m.get(id)
	if err != nil {
		return types.SessionInfo{}, err
	}
	session.mu.RLock()
	defer session.mu.RUnlock()
	return session.info, nil
}

func (m *Manager) List() []types.SessionInfo {
	m.mu.RLock()
	defer m.mu.RUnlock()
	items := make([]types.SessionInfo, 0, len(m.sessions))
	for _, session := range m.sessions {
		session.mu.RLock()
		items = append(items, session.info)
		session.mu.RUnlock()
	}
	return items
}

// HasSession reports whether a session id is still registered. Disconnect
// removes the session from the map before firing onClosed, so this is the
// authoritative "is it gone" test for consumers that started work for a session
// and may have missed the disconnect callback. The monitor poller uses it to
// retire itself when a connection drops between Connect and Start — onClosed's
// Stop then runs before the poller exists and is a no-op, and without this the
// poller would keep emitting an offline frame every interval forever.
func (m *Manager) HasSession(id string) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.sessions[id] != nil
}

func (m *Manager) Shutdown() {
	m.mu.Lock()
	ids := make([]string, 0, len(m.sessions))
	for id, session := range m.sessions {
		if !session.sharedClient {
			ids = append(ids, id)
		}
	}
	m.mu.Unlock()
	for _, id := range ids {
		_ = m.Disconnect(id)
	}
}

// SessionPort returns the remote SSH port this session connected to. The
// firewall manager uses it to warn before rules that would cut this very
// connection.
func (m *Manager) SessionPort(id string) (int, error) {
	session, err := m.get(id)
	if err != nil {
		return 0, err
	}
	return session.port, nil
}

func (m *Manager) Client(id string) (*ssh.Client, error) {
	session, err := m.get(id)
	if err != nil {
		return nil, err
	}
	session.mu.RLock()
	defer session.mu.RUnlock()
	if session.client == nil {
		return nil, errors.New("ssh client is not connected")
	}
	return session.client, nil
}

// maxExecOutput caps what Exec captures in memory. Exec is the lightweight
// command runner used by the docker/service/firewall/website probes, so its
// output is normally a few kilobytes; the cap exists because a remote command
// can stream without bound (`yes`, `cat /dev/zero`) and the buffer is held in
// RAM. ExecuteCommandResultStream takes its limit from the caller (1 MiB for
// the CLI, 128 KiB for AI tools); this is the same idea with a ceiling that no
// probe output legitimately reaches.
const maxExecOutput = 4 << 20

func (m *Manager) Exec(id string, command string, timeout time.Duration) (string, error) {
	client, err := m.Client(id)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	s, err := openCommandSession(ctx, client)
	if err != nil {
		return "", err
	}
	defer closeCommandSession(ctx, s)
	// limitedBuffer, not a plain buffer: on the timeout path the caller reads
	// the partial output while Run's copy goroutines may still be writing.
	out := newLimitedBuffer(maxExecOutput)
	stderr := newLimitedBuffer(maxExecOutput)
	s.Stdout = out
	s.Stderr = stderr

	err = runSSHStep(ctx, func() error { return s.Run(command) })
	if errors.Is(err, context.DeadlineExceeded) {
		return out.String(), errors.New("remote command timeout")
	}
	if err != nil && stderr.Len() > 0 {
		return out.String(), fmt.Errorf("%w: %s", err, stderr.String())
	}
	return out.String(), err
}

// ExecWithInput runs a command and writes input to its stdin before closing
// the stream. It keeps large scripts out of the remote shell command line.
func (m *Manager) ExecWithInput(id string, command string, input string, timeout time.Duration) (string, error) {
	result, err := m.ExecuteCommandResultStream(context.Background(), id, command, &input, timeout, maxExecOutput, nil)
	if err != nil {
		return result.Stdout, err
	}
	if result.TimedOut {
		return result.Stdout, errors.New("remote command timeout")
	}
	if result.ExitCode != 0 {
		detail := strings.TrimSpace(result.Stderr)
		if detail == "" {
			detail = strings.TrimSpace(result.Error)
		}
		if detail != "" {
			return result.Stdout, fmt.Errorf("remote command exited with status %d: %s", result.ExitCode, detail)
		}
		return result.Stdout, fmt.Errorf("remote command exited with status %d", result.ExitCode)
	}
	return result.Stdout, nil
}

func (m *Manager) get(id string) (*Session, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	session := m.sessions[id]
	if session == nil {
		return nil, errors.New("session not found")
	}
	return session, nil
}

type CommandExecutionResult struct {
	RemoteExitObserved bool
	Stdout             string
	Stderr             string
	Output             string
	Summary            string
	ExitCode           int
	TimedOut           bool
	Truncated          bool
	Duration           time.Duration
	Error              string
}

// CommandNotStartedError means the exec request failed before ssh.Session.Run
// was called. Callers may safely establish a fresh transport and retry once,
// because the remote command could not have started through this attempt.
type CommandNotStartedError struct {
	Stage     string
	Err       error
	Retryable bool
}

func (e *CommandNotStartedError) Error() string {
	return e.Err.Error()
}

func (e *CommandNotStartedError) Unwrap() error {
	return e.Err
}

func IsCommandNotStartedError(err error) bool {
	var target *CommandNotStartedError
	return errors.As(err, &target)
}

// IsRetryableCommandStartError is narrower than IsCommandNotStartedError: it
// only accepts failures that indicate a missing or broken SSH transport. A
// server's explicit channel refusal is safe from duplicate execution but will
// not be fixed by replacing an otherwise healthy transport.
func IsRetryableCommandStartError(err error) bool {
	var target *CommandNotStartedError
	return errors.As(err, &target) && target.Retryable
}

func isRetryableChannelOpenError(err error) bool {
	var openErr *ssh.OpenChannelError
	return !errors.As(err, &openErr)
}

func (r CommandExecutionResult) DisplayOutput() string {
	return appendLine(r.Output, r.Summary)
}

func (m *Manager) ExecuteCommand(sessionID string, command string, timeout time.Duration, maxOutput int64) (string, error) {
	result, err := m.ExecuteCommandResult(context.Background(), sessionID, command, timeout, maxOutput)
	return result.DisplayOutput(), err
}

// ExecuteCommandResult runs command over a dedicated exec channel. ctx lets the
// caller abandon the run early (e.g. an external CLI client disconnecting): the
// SSH session is closed so the remote side sees the channel go away instead of
// the command running unobserved for the full timeout.
func (m *Manager) ExecuteCommandResult(ctx context.Context, sessionID string, command string, timeout time.Duration, maxOutput int64) (CommandExecutionResult, error) {
	return m.ExecuteCommandResultStream(ctx, sessionID, command, nil, timeout, maxOutput, nil)
}

// ExecuteCommandResultStream runs a command with optional stdin and reports
// stdout/stderr chunks as they arrive. The callback may be invoked concurrently
// by the SSH package and must return quickly.
func (m *Manager) ExecuteCommandResultStream(ctx context.Context, sessionID string, command string, stdin *string, timeout time.Duration, maxOutput int64, onOutput func(stream string, chunk []byte)) (CommandExecutionResult, error) {
	var result CommandExecutionResult
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return result, &CommandNotStartedError{Stage: "cancelled", Err: err}
	}
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	session, err := m.get(sessionID)
	if err != nil {
		return result, &CommandNotStartedError{Stage: "lookup", Err: err, Retryable: true}
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	session.mu.RLock()
	client := session.client
	session.mu.RUnlock()
	if client == nil {
		return result, &CommandNotStartedError{Stage: "client", Err: errors.New("SSH client not available"), Retryable: !session.sharedClient}
	}
	sshSession, err := openCommandSession(ctx, client)
	if err != nil {
		result.Duration = time.Since(started)
		if errors.Is(err, context.DeadlineExceeded) {
			result.markTimeout()
		}
		return result, err
	}
	defer closeCommandSession(ctx, sshSession)
	if session.cliMode == "raw-cli" && stdin == nil {
		result, err = executeRawCLICommand(ctx, sshSession, command, maxOutput, onOutput)
		result.Duration = time.Since(started)
		if errors.Is(err, context.DeadlineExceeded) {
			result.markTimeout()
		}
		return result, err
	}
	stdout := newLimitedBuffer(maxOutput)
	stderr := newLimitedBuffer(maxOutput)
	sshSession.Stdout = &commandOutputWriter{stream: "stdout", buffer: stdout, callback: onOutput}
	sshSession.Stderr = &commandOutputWriter{stream: "stderr", buffer: stderr, callback: onOutput}
	if stdin != nil {
		sshSession.Stdin = strings.NewReader(*stdin)
	}
	err = runSSHStep(ctx, func() error { return sshSession.Run(command) })
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		result.markTimeout()
		err = errors.New(result.Error)
	case errors.Is(err, context.Canceled):
		err = fmt.Errorf("command cancelled: %w", err)
	default:
		var exitErr *ssh.ExitError
		result.RemoteExitObserved = err == nil || errors.As(err, &exitErr)
	}
	result.Duration = time.Since(started)

	stdoutStr := stdout.String()
	stderrStr := stderr.String()
	result.Stdout = stdoutStr
	result.Stderr = stderrStr

	output := stdoutStr
	if stderrStr != "" {
		output = appendLine(output, stderrStr)
	}
	if err != nil {
		var exitErr *ssh.ExitError
		if errors.As(err, &exitErr) {
			result.ExitCode = exitErr.ExitStatus()
			result.Summary = appendLine(result.Summary, fmt.Sprintf("(exit code: %d)", result.ExitCode))
		} else {
			if result.ExitCode == 0 {
				result.ExitCode = 1
			}
			result.Error = err.Error()
			result.Summary = appendLine(result.Summary, "error: "+err.Error())
		}
	}
	if stdout.Truncated() || stderr.Truncated() {
		result.Truncated = true
		result.Summary = appendLine(result.Summary, fmt.Sprintf("(output truncated after %d bytes)", maxOutput))
	}
	result.Output = output
	return result, nil
}

type commandOutputWriter struct {
	stream   string
	buffer   *limitedBuffer
	callback func(stream string, chunk []byte)
	mu       sync.Mutex
	emitted  int
}

func (w *commandOutputWriter) Write(p []byte) (int, error) {
	n, err := w.buffer.Write(p)
	if n > 0 && w.callback != nil {
		w.mu.Lock()
		remaining := w.buffer.limit - w.emitted
		if remaining > len(p) {
			remaining = len(p)
		}
		if remaining > 0 {
			chunk := append([]byte(nil), p[:remaining]...)
			w.emitted += remaining
			w.callback(w.stream, chunk)
		}
		w.mu.Unlock()
	}
	return n, err
}

func isBenignShellWaitError(err error) bool {
	if err == nil || errors.Is(err, io.EOF) {
		return true
	}
	var missing *ssh.ExitMissingError
	if errors.As(err, &missing) {
		return true
	}
	return strings.Contains(err.Error(), "remote command exited without exit status or exit signal")
}

func (m *Manager) remove(id string) {
	m.mu.Lock()
	delete(m.sessions, id)
	m.mu.Unlock()
}

func (m *Manager) failConnect(id string, err error, client *ssh.Client, jumpClient *ssh.Client) {
	if client != nil {
		_ = client.Close()
	}
	if jumpClient != nil {
		_ = jumpClient.Close()
	}
	m.setError(id, err)
	m.remove(id)
}

func (m *Manager) setError(id string, err error) {
	m.mu.RLock()
	session := m.sessions[id]
	m.mu.RUnlock()
	if session != nil {
		session.mu.Lock()
		session.info.State = types.SessionError
		session.info.Error = err.Error()
		info := session.info
		session.mu.Unlock()
		m.updateRuntimeState(session, RuntimeError)
		m.emitSession("terminal:error", session, map[string]any{"error": err.Error()})
		m.emit("terminal:state", info)
	}
}

// deadlineConn applies a deadline to a connection that cannot apply one itself.
//
// The connection a jump host hands back is channel-backed and answers
// SetDeadline with "deadline not supported". That error used to be discarded,
// which left the target handshake behind a jump host with no timeout at all: a
// peer that accepted the channel and then stayed silent kept Connect blocked
// forever. Closing the socket is a deadline every implementation honours.
type deadlineConn struct {
	net.Conn
	mu      sync.Mutex
	timer   *time.Timer
	expired bool
}

func withDeadline(conn net.Conn) *deadlineConn {
	return &deadlineConn{Conn: conn}
}

func (c *deadlineConn) SetDeadline(t time.Time) error {
	// Keep the underlying result so a connection that does support deadlines
	// still reports its own behaviour to the SSH library.
	err := c.Conn.SetDeadline(t)

	c.mu.Lock()
	defer c.mu.Unlock()
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	if t.IsZero() {
		return err
	}
	if delay := time.Until(t); delay > 0 {
		c.timer = time.AfterFunc(delay, func() {
			c.mu.Lock()
			c.expired = true
			c.mu.Unlock()
			_ = c.Conn.Close()
		})
	} else {
		c.expired = true
		_ = c.Conn.Close()
	}
	return err
}

// timedOut reports whether the deadline closed the connection, so the caller
// can say "timed out" instead of surfacing "use of closed network connection".
func (c *deadlineConn) timedOut() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.expired
}

// handshakePause keeps the connect timeout from charging the user for thinking
// time.
//
// The timeout bounds a handshake that has stopped making progress on the
// network. But the host key callback and the keyboard-interactive callback run
// inside the handshake and block on the user — reading a fingerprint prompt,
// typing a one-time code. That is not network progress, and charging it to the
// timeout makes a slow user look exactly like an unreachable host: the deadline
// expires mid-prompt and the handshake fails for no reason.
//
// The callbacks are built before the socket exists, so the socket is attached
// afterwards and both callbacks go through this shared controller.
type handshakePause struct {
	mu      sync.Mutex
	conn    net.Conn
	timeout time.Duration
}

func (p *handshakePause) attach(conn net.Conn, timeout time.Duration) {
	if p == nil || conn == nil {
		return
	}
	p.mu.Lock()
	p.conn, p.timeout = conn, timeout
	p.mu.Unlock()
}

// prompt clears the connection deadline while the user is being asked
// something. The returned function re-arms it from that moment, so the network
// gets a fresh budget rather than the remains of the original one.
func (p *handshakePause) prompt() func() {
	if p == nil {
		return func() {}
	}
	p.mu.Lock()
	conn := p.conn
	p.mu.Unlock()
	if conn != nil {
		_ = conn.SetDeadline(time.Time{})
	}
	return func() {
		p.mu.Lock()
		conn, timeout := p.conn, p.timeout
		p.mu.Unlock()
		if conn != nil && timeout > 0 {
			_ = conn.SetDeadline(time.Now().Add(timeout))
		}
	}
}

// askUserYesNo runs a confirmation without letting the handshake timeout run
// out under it.
func askUserYesNo(pause *handshakePause, ask func() bool) bool {
	resume := pause.prompt()
	defer resume()
	return ask()
}

// askUserAnswers is the same for a keyboard-interactive round.
func askUserAnswers(pause *handshakePause, ask func() ([]string, error)) ([]string, error) {
	resume := pause.prompt()
	defer resume()
	return ask()
}

// clientConfig assembles the auth methods and host-key policy for a profile.
// The returned cleanup func must be called once the handshake is over (either
// way); it closes the SSH agent connection, which has to stay open while the
// handshake signs with agent-held keys. sessionID routes keyboard-interactive
// prompts to the right UI surface; pause suspends the connect timeout while
// such a prompt is on screen.
func (m *Manager) clientConfig(profile types.Profile, sessionID string, timeoutSec int, pause *handshakePause, prompts AuthenticationPrompts) (*ssh.ClientConfig, func(), error) {
	cleanup := func() {}
	var auth []ssh.AuthMethod
	switch profile.AuthType {
	case types.AuthPrivateKey:
		keyPath := profile.PrivateKeyPath
		if strings.HasPrefix(keyPath, "~/") || strings.HasPrefix(keyPath, `~\`) {
			if home, homeErr := os.UserHomeDir(); homeErr == nil && home != "" {
				keyPath = filepath.Join(home, keyPath[2:])
			}
		}
		key, err := os.ReadFile(keyPath)
		if err != nil {
			return nil, cleanup, err
		}
		var signer ssh.Signer
		if profile.PrivateKeyPassphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(key, []byte(profile.PrivateKeyPassphrase))
		} else {
			signer, err = ssh.ParsePrivateKey(key)
		}
		if err != nil {
			return nil, cleanup, err
		}
		auth = append(auth, ssh.PublicKeys(signer))
	case types.AuthAgent:
		conn, err := dialAgent()
		if err != nil {
			return nil, cleanup, err
		}
		agentClient := agent.NewClient(conn)
		signers, err := agentClient.Signers()
		if err != nil {
			_ = conn.Close()
			return nil, cleanup, fmt.Errorf("SSH agent: %w", err)
		}
		if len(signers) == 0 {
			_ = conn.Close()
			return nil, cleanup, errors.New("SSH agent holds no keys (ssh-add a key first)")
		}
		// Signing happens over this connection during the handshake, so it is
		// closed by the caller afterwards, not here.
		cleanup = func() { _ = conn.Close() }
		auth = append(auth, ssh.PublicKeysCallback(agentClient.Signers))
	default:
		auth = append(auth, ssh.Password(profile.Password))
	}
	// keyboard-interactive is offered for every auth type: hardened servers
	// often disable plain password auth in favour of PAM keyboard-interactive,
	// and 2FA/OTP servers require it on top of key auth.
	auth = append(auth, ssh.KeyboardInteractive(prompts.kiChallenge(sessionID, profile.Password, pause)))
	return &ssh.ClientConfig{
		User:            profile.Username,
		Auth:            auth,
		HostKeyCallback: m.hostKeyCallback(profile, pause, prompts),
		Timeout:         time.Duration(timeoutSec) * time.Second,
		ClientVersion:   "SSH-2.0-gxShell",
	}, cleanup, nil
}

// kiChallenge answers keyboard-interactive rounds. A single hidden
// password-looking prompt is answered with the stored password automatically
// (PAM password-over-KI, so the user is not re-prompted for a secret the app
// already holds); everything else — OTP codes, multi-prompt 2FA — goes to the
// user through the registered prompt bridge.
func (prompts AuthenticationPrompts) kiChallenge(sessionID string, password string, pause *handshakePause) ssh.KeyboardInteractiveChallenge {
	return func(name, instruction string, questions []string, echos []bool) ([]string, error) {
		if len(questions) == 0 {
			return []string{}, nil
		}
		if password != "" && len(questions) == 1 && len(echos) == 1 && !echos[0] && looksLikePasswordPrompt(questions[0]) {
			return []string{password}, nil
		}
		if prompts.KeyboardInteractive == nil {
			return nil, errors.New("server requires interactive authentication")
		}
		// Typing a one-time code is not network progress.
		return askUserAnswers(pause, func() ([]string, error) {
			return prompts.KeyboardInteractive(sessionID, name, instruction, questions, echos)
		})
	}
}

func looksLikePasswordPrompt(q string) bool {
	q = strings.ToLower(q)
	return strings.Contains(q, "password") || strings.Contains(q, "密码")
}

func (m *Manager) hostKeyCallback(profile types.Profile, pause *handshakePause, prompts AuthenticationPrompts) ssh.HostKeyCallback {
	knownHostsPath, emit, confirm := m.knownHostsPath, m.emit, prompts.ConfirmHostKey
	if err := os.MkdirAll(filepath.Dir(knownHostsPath), 0700); err != nil {
		return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
			return fmt.Errorf("cannot create known_hosts dir: %w", err)
		}
	}
	if err := ensureFile(knownHostsPath, 0600); err != nil {
		return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
			return fmt.Errorf("cannot create known_hosts file: %w", err)
		}
	}
	callback, err := knownhosts.New(knownHostsPath)
	if err != nil {
		return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
			return err
		}
	}
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		err := callback(hostname, remote, key)
		if err == nil {
			return nil
		}
		var keyErr *knownhosts.KeyError
		if !errors.As(err, &keyErr) {
			return err
		}
		fingerprint := ssh.FingerprintSHA256(key)
		hostPort := knownhosts.Normalize(sshAddress(profile.Host, profile.Port))
		if len(keyErr.Want) == 0 {
			// Unknown host: trust-on-first-use after native confirmation.
			// Reading the fingerprint and deciding is not network progress, so
			// the handshake timeout is suspended for it.
			if confirm != nil && !askUserYesNo(pause, func() bool { return confirm(hostname, fingerprint) }) {
				return errors.New("host key rejected by user")
			}
			line := knownhosts.Line([]string{hostPort}, key)
			if writeErr := appendKnownHost(knownHostsPath, line); writeErr != nil {
				return writeErr
			}
			if emit != nil {
				emit("security:hostkey:trusted", map[string]string{
					"host":        profile.Host,
					"fingerprint": fingerprint,
					"mode":        "trust-on-first-use",
				})
			}
			return nil
		}
		// Known host presenting a DIFFERENT key: reinstall or interception.
		// Surface both fingerprints and let the user decide instead of dumping
		// the raw knownhosts mismatch error.
		oldFingerprint := fingerprintOfWanted(keyErr)
		accept := prompts.ConfirmHostKeyChange != nil && askUserYesNo(pause, func() bool {
			return prompts.ConfirmHostKeyChange(hostname, oldFingerprint, fingerprint)
		})
		if !accept {
			return fmt.Errorf("host key for %s has changed and was not accepted (stored %s, server now presents %s)", hostname, oldFingerprint, fingerprint)
		}
		line := knownhosts.Line([]string{hostPort}, key)
		if writeErr := replaceKnownHost(knownHostsPath, hostPort, line); writeErr != nil {
			return writeErr
		}
		if emit != nil {
			emit("security:hostkey:changed", map[string]string{
				"host":           profile.Host,
				"fingerprint":    fingerprint,
				"oldFingerprint": oldFingerprint,
				"mode":           "user-accepted-change",
			})
		}
		return nil
	}
}

func ensureFile(path string, mode os.FileMode) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND, mode)
	if err != nil {
		return err
	}
	return f.Close()
}

var knownHostsWriteMu sync.Mutex

func appendKnownHost(path string, line string) error {
	knownHostsWriteMu.Lock()
	defer knownHostsWriteMu.Unlock()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.WriteString(line + "\n")
	return err
}

func sshAddress(host string, port int) string {
	return net.JoinHostPort(host, strconv.Itoa(port))
}

func appendLine(base string, line string) string {
	if line == "" {
		return base
	}
	if base == "" {
		return line
	}
	return base + "\n" + line
}

// limitedBuffer caps captured output at limit bytes. It is the only capture
// buffer left in this package: all access is mutex-guarded because the
// timeout/cancel paths read while the session's copy goroutines may still be
// writing, and the limit keeps a runaway remote command from exhausting memory.
type limitedBuffer struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func newLimitedBuffer(limit int64) *limitedBuffer {
	if limit <= 0 || limit > int64(int(^uint(0)>>1)) {
		limit = int64(int(^uint(0) >> 1))
	}
	return &limitedBuffer{limit: int(limit)}
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	remaining := b.limit - b.buf.Len()
	if remaining <= 0 {
		b.truncated = true
		return len(p), nil
	}
	if len(p) > remaining {
		_, _ = b.buf.Write(p[:remaining])
		b.truncated = true
		return len(p), nil
	}
	_, err := b.buf.Write(p)
	return len(p), err
}

func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// Len reports how many bytes were captured. Exec uses it to decide whether a
// failing command said anything on stderr.
func (b *limitedBuffer) Len() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Len()
}

func (b *limitedBuffer) Truncated() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.truncated
}

func panicHandler(session *Session, m *Manager) {
	if r := recover(); r != nil {
		if session == nil {
			return
		}
		m.emitSession("terminal:error", session, map[string]any{"error": fmt.Sprintf("internal panic: %v", r)})
		session.mu.RLock()
		sessionID := session.info.ID
		session.mu.RUnlock()
		_ = m.Disconnect(sessionID)
	}
}

func newSessionID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return "sess-" + hex.EncodeToString(b)
}
