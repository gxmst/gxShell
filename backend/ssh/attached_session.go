package sshmanager

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"gxShell/backend/termio"
	"gxShell/backend/types"

	"golang.org/x/crypto/ssh"
)

func newAttachedSessionID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return "exec-" + hex.EncodeToString(b)
}

// OpenAttachedCommandSession opens a new PTY channel over an existing parent
// SSH connection running a single interactive command (e.g. `docker exec -it`).
// Disconnecting the child closes only its channel; disconnecting the parent
// tears down all attached children automatically.
func (m *Manager) OpenAttachedCommandSession(parentSessionID, displayName, command string, cols, rows int) (types.SessionInfo, error) {
	return m.OpenAttachedCommand(context.Background(), parentSessionID, AttachedCommand{
		Name: displayName, Command: command, Cols: cols, Rows: rows,
	})
}

type AttachedCommand struct {
	Kind, Name, Command string
	Cols, Rows          int
}

// OpenAttachedCommand observes cancellation while opening the PTY. After
// publication the SSH connection owns the child independently of the request.
func (m *Manager) OpenAttachedCommand(ctx context.Context, parentSessionID string, spec AttachedCommand) (types.SessionInfo, error) {
	displayName, command, cols, rows := spec.Name, spec.Command, spec.Cols, spec.Rows
	command = strings.TrimSpace(command)
	if command == "" {
		return types.SessionInfo{}, errors.New("attached command is empty")
	}
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 34
	}
	parent, err := m.get(parentSessionID)
	if err != nil {
		return types.SessionInfo{}, err
	}
	parent.mu.RLock()
	client := parent.client
	parentInfo := parent.info
	terminalType := parent.terminalType
	parent.mu.RUnlock()
	if client == nil {
		return types.SessionInfo{}, errors.New("parent SSH session is not connected")
	}
	if terminalType == "" {
		terminalType = "xterm-256color"
	}
	displayName = strings.TrimSpace(displayName)
	if displayName == "" {
		displayName = parentInfo.Name
	}

	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	shell, err := openCommandSession(ctx, client)
	if err != nil {
		return types.SessionInfo{}, fmt.Errorf("failed to open SSH channel: %w", err)
	}
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := runSSHStep(ctx, func() error { return shell.RequestPty(terminalType, rows, cols, modes) }); err != nil {
		closeCommandSession(ctx, shell)
		return types.SessionInfo{}, fmt.Errorf("failed to allocate PTY: %w", err)
	}
	stdin, err := shell.StdinPipe()
	if err != nil {
		_ = shell.Close()
		return types.SessionInfo{}, err
	}
	stdout, err := shell.StdoutPipe()
	if err != nil {
		_ = shell.Close()
		return types.SessionInfo{}, err
	}
	stderr, err := shell.StderrPipe()
	if err != nil {
		_ = shell.Close()
		return types.SessionInfo{}, err
	}
	if err := runSSHStep(ctx, func() error { return shell.Start(command) }); err != nil {
		closeCommandSession(ctx, shell)
		return types.SessionInfo{}, fmt.Errorf("failed to start remote command: %w", err)
	}
	if err := ctx.Err(); err != nil {
		closeCommandSession(ctx, shell)
		return types.SessionInfo{}, err
	}

	id := newAttachedSessionID()
	info := types.SessionInfo{
		ID:           id,
		ProfileID:    parentInfo.ProfileID,
		EndpointID:   parentInfo.EndpointID,
		Host:         parentInfo.Host,
		Port:         parentInfo.Port,
		Username:     parentInfo.Username,
		Color:        parentInfo.Color,
		Encoding:     parentInfo.Encoding,
		AttachedKind: spec.Kind,
		RuntimeID:    "exec:" + id,
		Generation:   1,
		Name:         displayName,
		State:        types.SessionConnected,
		Cols:         cols,
		Rows:         rows,
		StartedAt:    time.Now(),
	}
	session := &Session{
		info: info,
		// The child owns only this channel. Exposing the parent client here
		// would let host-level actions run outside the container.
		shell:        shell,
		stdin:        stdin,
		done:         make(chan struct{}),
		terminalType: terminalType,
		sharedClient: true,
		parentID:     parentSessionID,
	}
	if m.outputFlowEnabled.Load() {
		session.outputFlow = termio.NewOutputFlow(session.done, termio.OutputWindow)
	}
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

	m.mu.Lock()
	if _, parentAlive := m.sessions[parentSessionID]; !parentAlive {
		m.mu.Unlock()
		close(session.done)
		_ = stdin.Close()
		_ = shell.Close()
		return types.SessionInfo{}, errors.New("parent SSH session disconnected")
	}
	if len(m.sessions) >= maxSessions {
		m.mu.Unlock()
		close(session.done)
		_ = stdin.Close()
		_ = shell.Close()
		return types.SessionInfo{}, fmt.Errorf("connection limit reached (%d sessions max)", maxSessions)
	}
	session.outputWG.Add(2)
	m.sessions[id] = session
	m.mu.Unlock()

	m.emit("terminal:connected", info)
	go m.forwardOutputStream(session, stdout, 0)
	go m.forwardOutputStream(session, stderr, 1)
	go func() {
		defer panicHandler(session, m)
		err := shell.Wait()
		session.outputWG.Wait()
		if err != nil && !isBenignShellWaitError(err) {
			m.emitSession("terminal:error", session, map[string]any{"error": err.Error()})
		}
		_ = m.Disconnect(id)
	}()

	return info, nil
}
