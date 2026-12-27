package localterm

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"gxShell/backend/termio"
	"gxShell/backend/types"

	"github.com/charmbracelet/x/xpty"
)

type Manager struct {
	mu                sync.RWMutex
	sessions          map[string]*Session
	emit              func(event string, data any)
	outputFlowEnabled atomic.Bool
}

type Session struct {
	info         types.SessionInfo
	pty          xpty.Pty
	cmd          *exec.Cmd
	writer       *termio.WriteQueue
	outputFlow   *termio.OutputFlow
	outputReader io.ReadCloser
	outputDone   chan struct{}
	inputDone    chan struct{}
	done         chan struct{}
	resizeMu     sync.Mutex
	closeOnce    sync.Once
	mu           sync.RWMutex
}

func NewManager(emit func(event string, data any)) *Manager {
	return &Manager{
		sessions: map[string]*Session{},
		emit:     emit,
	}
}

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

const maxLocalSessions = 10

func (m *Manager) Connect(cols int, rows int) (types.SessionInfo, error) {
	return m.ConnectWithOptions("", "", cols, rows)
}

// ConnectWithOptions opens a local shell with user-selected defaults. The
// executable is intentionally kept separate from arguments: this avoids
// ambiguous command-line parsing and still supports pwsh, cmd, wsl, or a
// custom shell executable.
func (m *Manager) ConnectWithOptions(shellSetting string, startDirectory string, cols int, rows int) (types.SessionInfo, error) {
	shell, err := resolveShell(shellSetting)
	if err != nil {
		return types.SessionInfo{}, err
	}
	return m.ConnectCommand(shell, nil, shellLabel(shell), startDirectory, cols, rows)
}

// ConnectCommand launches a validated local shell executable with optional
// arguments and a display label. Callers that expose this over IPC must resolve
// command/args strictly from DiscoverShells().
func (m *Manager) ConnectCommand(command string, args []string, label string, startDirectory string, cols int, rows int) (types.SessionInfo, error) {
	m.mu.RLock()
	count := len(m.sessions)
	m.mu.RUnlock()
	if count >= maxLocalSessions {
		return types.SessionInfo{}, fmt.Errorf("local terminal limit reached (%d max)", maxLocalSessions)
	}
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 34
	}
	command = strings.TrimSpace(command)
	if command == "" {
		return types.SessionInfo{}, errors.New("local shell command is empty")
	}
	if strings.TrimSpace(label) == "" {
		label = shellLabel(command)
	}
	workingDirectory, err := resolveStartDirectory(startDirectory)
	if err != nil {
		return types.SessionInfo{}, err
	}
	id := newSessionID()
	info := types.SessionInfo{
		ID:        id,
		ProfileID: "",
		// Local shells do not reconnect in place, but they still get an
		// envelope so data/error events can be fenced exactly like SSH events.
		RuntimeID:  "local:" + id,
		Generation: 1,
		Name:       label,
		State:      types.SessionConnecting,
		Cols:       cols,
		Rows:       rows,
		StartedAt:  time.Now(),
	}

	// Create a pseudo-terminal with the requested dimensions.
	// On Windows this uses ConPTY; on Unix it uses /dev/ptmx.
	pty, err := xpty.NewPty(cols, rows)
	if err != nil {
		return types.SessionInfo{}, fmt.Errorf("create pty: %w", err)
	}

	cmd := exec.Command(command, args...)
	cmd.Env = append(os.Environ(), "TERM=xterm-256color")
	cmd.Dir = workingDirectory

	if err := pty.Start(cmd); err != nil {
		pty.Close()
		return types.SessionInfo{}, fmt.Errorf("start shell: %w", err)
	}
	session := &Session{
		info:       info,
		pty:        pty,
		cmd:        cmd,
		done:       make(chan struct{}),
		inputDone:  make(chan struct{}),
		outputDone: make(chan struct{}),
	}
	session.outputReader, err = prepareOutputReader(pty)
	if err != nil {
		_ = cmd.Process.Kill()
		session.forceClosePTY()
		go func() { _ = xpty.WaitProcess(context.Background(), cmd) }()
		return types.SessionInfo{}, fmt.Errorf("prepare pty output: %w", err)
	}
	if m.outputFlowEnabled.Load() {
		session.outputFlow = termio.NewOutputFlow(session.done, termio.OutputWindow)
	}
	input := io.Writer(pty)
	if console, ok := pty.(*xpty.ConPty); ok {
		// os.File keeps the pipe handle valid during Write and supports concurrent Close.
		input = console.InPipe()
	}
	session.writer = termio.NewWriteQueue(session.inputDone, 1024*1024, func(data []byte) error {
		_, writeErr := input.Write(data)
		return writeErr
	}, func(writeErr error) {
		// A forced disconnect can break the pipe before the input queue stops.
		select {
		case <-session.done:
			return
		default:
		}
		if isConsoleInputEOF(writeErr) {
			return
		}
		m.emitSession("terminal:error", session, map[string]any{
			"error": "local terminal input failed: " + writeErr.Error(),
		})
		go func() { _ = m.Disconnect(id) }()
	})

	m.mu.Lock()
	// Re-check the limit under the write lock: concurrent connects can pass the
	// early read-locked check together, and by now the shell is already running,
	// so a loser must tear its process and pty down again.
	if len(m.sessions) >= maxLocalSessions {
		m.mu.Unlock()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		close(session.done)
		session.forceClosePTY()
		go func() { _ = xpty.WaitProcess(context.Background(), cmd) }()
		return types.SessionInfo{}, fmt.Errorf("local terminal limit reached (%d max)", maxLocalSessions)
	}
	m.sessions[id] = session
	m.mu.Unlock()

	session.mu.Lock()
	session.info.State = types.SessionConnected
	info = session.info
	session.mu.Unlock()

	m.emit("terminal:connecting", info)
	m.emit("terminal:connected", info)

	go m.forwardOutput(session, session.outputReader)

	go func() {
		defer func() {
			if r := recover(); r != nil {
				m.emitSession("terminal:error", session, map[string]any{
					"error": fmt.Sprintf("internal panic: %v", r),
				})
			}
		}()
		_ = xpty.WaitProcess(context.Background(), cmd)
		// ConPTY finishes its output when the console closes. The independent
		// reader remains open until it has delivered that final buffered output.
		session.finishPTYOutput()
		<-session.outputDone
		m.Disconnect(id)
	}()

	return info, nil
}

func (m *Manager) Disconnect(id string) error {
	m.mu.Lock()
	session := m.sessions[id]
	if session == nil {
		m.mu.Unlock()
		return errors.New("session not found")
	}
	delete(m.sessions, id)
	m.mu.Unlock()

	// Only the caller that removed the session can reach this point.
	close(session.done)
	session.mu.Lock()
	if session.info.State != types.SessionError {
		session.info.State = types.SessionDisconnected
	}
	info := session.info
	session.mu.Unlock()
	if session.cmd != nil && session.cmd.Process != nil {
		_ = session.cmd.Process.Kill()
	}
	session.forceClosePTY()
	if session.outputDone != nil {
		<-session.outputDone
	}
	m.emit("terminal:disconnected", info)
	return nil
}

// Natural exit and forced disconnect can both reach Close. Stop input and
// wait for in-flight resizes without holding the output reader's lock.
func (s *Session) closePTY() {
	s.closeOnce.Do(func() {
		s.resizeMu.Lock()
		close(s.inputDone)
		s.resizeMu.Unlock()
		_ = s.pty.Close()
	})
}

func (m *Manager) Write(id string, data string) error {
	session, err := m.get(id)
	if err != nil {
		return err
	}
	select {
	case <-session.inputDone:
		return os.ErrClosed
	default:
		return session.writer.Enqueue([]byte(data))
	}
}

func (m *Manager) Resize(id string, cols int, rows int) error {
	session, err := m.get(id)
	if err != nil {
		return err
	}
	session.resizeMu.Lock()
	defer session.resizeMu.Unlock()
	select {
	case <-session.inputDone:
		return os.ErrClosed
	default:
		return session.pty.Resize(cols, rows)
	}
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

func (m *Manager) Shutdown() {
	m.mu.Lock()
	ids := make([]string, 0, len(m.sessions))
	for id := range m.sessions {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	for _, id := range ids {
		_ = m.Disconnect(id)
	}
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

// forwardOutput streams pty output to the frontend through the shared
// termio.Pump (16ms/32KB batching + UTF-8 boundary handling). The pump's
// internal reader also selects on session.done, so closing the pty cannot
// strand a reader goroutine blocked on its handoff channel.
func (m *Manager) forwardOutput(session *Session, reader io.Reader) {
	defer close(session.outputDone)
	termio.Pump(reader, session.done, func(chunk string) {
		if session.outputFlow != nil {
			session.outputFlow.Deliver(chunk, func(offset uint64) {
				m.emitSession("terminal:data", session, map[string]any{"data": chunk, "outputOffset": offset})
			})
		} else {
			m.emitSession("terminal:data", session, map[string]any{"data": chunk})
		}
	})
}

// emitSession augments local terminal events with the same routing and
// generation fields used by the SSH manager. Keeping the helper here avoids
// making consumers special-case local data/error payloads.
func (m *Manager) emitSession(event string, session *Session, payload map[string]any) {
	if payload == nil {
		payload = make(map[string]any)
	}
	if session != nil {
		session.mu.RLock()
		info := session.info
		session.mu.RUnlock()
		payload["sessionId"] = info.ID
		payload["runtimeId"] = info.RuntimeID
		payload["generation"] = info.Generation
		payload["state"] = info.State
	}
	if m.emit != nil {
		m.emit(event, payload)
	}
}

func defaultShell() string {
	switch runtime.GOOS {
	case "windows":
		if ps, err := exec.LookPath("pwsh.exe"); err == nil {
			return ps
		}
		if ps, err := exec.LookPath("powershell.exe"); err == nil {
			return ps
		}
		return "cmd.exe"
	case "darwin":
		if zsh, err := exec.LookPath("zsh"); err == nil {
			return zsh
		}
		return "/bin/bash"
	default:
		if sh := os.Getenv("SHELL"); sh != "" {
			return sh
		}
		return "/bin/bash"
	}
}

func resolveShell(setting string) (string, error) {
	setting = strings.TrimSpace(setting)
	if setting == "" || strings.EqualFold(setting, "auto") {
		return defaultShell(), nil
	}
	resolved, err := exec.LookPath(setting)
	if err != nil {
		return "", fmt.Errorf("local shell %q was not found: %w", setting, err)
	}
	return resolved, nil
}

func resolveStartDirectory(setting string) (string, error) {
	home, homeErr := os.UserHomeDir()
	setting = strings.TrimSpace(setting)
	if setting == "" || setting == "~" {
		if homeErr != nil || home == "" {
			if homeErr != nil {
				return "", fmt.Errorf("resolve home directory: %w", homeErr)
			}
			return "", errors.New("resolve home directory: empty path")
		}
		setting = home
	} else {
		setting = expandEnvironment(setting)
		if strings.HasPrefix(setting, "~/") || strings.HasPrefix(setting, "~\\") {
			if homeErr != nil || home == "" {
				if homeErr != nil {
					return "", fmt.Errorf("resolve home directory: %w", homeErr)
				}
				return "", errors.New("resolve home directory: empty path")
			}
			setting = filepath.Join(home, setting[2:])
		}
	}
	setting = filepath.Clean(setting)
	info, err := os.Stat(setting)
	if err != nil {
		return "", fmt.Errorf("local terminal start directory %q is unavailable: %w", setting, err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("local terminal start path %q is not a directory", setting)
	}
	return setting, nil
}

var windowsEnvironmentPattern = regexp.MustCompile(`%[^%]+%`)

func expandEnvironment(value string) string {
	value = os.ExpandEnv(value)
	if runtime.GOOS != "windows" {
		return value
	}
	return windowsEnvironmentPattern.ReplaceAllStringFunc(value, func(match string) string {
		if expanded, ok := os.LookupEnv(match[1 : len(match)-1]); ok {
			return expanded
		}
		return match
	})
}

func shellLabel(shell string) string {
	name := strings.TrimSuffix(strings.ToLower(filepath.Base(shell)), filepath.Ext(shell))
	switch name {
	case "pwsh", "powershell":
		return "PowerShell"
	case "cmd":
		return "CMD"
	case "wsl":
		return "WSL"
	case "":
		return "Local Terminal"
	default:
		return filepath.Base(shell)
	}
}

func newSessionID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return "lterm-" + hex.EncodeToString(b)
}
