package sshmanager

import (
	"encoding/json"
	"testing"

	"gxShell/backend/types"
)

func TestDisconnectSharedChildKeepsParentAlive(t *testing.T) {
	var closed []string
	m := NewManager("", func(string, any) {}, func(string, string) bool { return false })
	m.SetOnClosed(func(id string) { closed = append(closed, id) })

	parent := &Session{
		info: types.SessionInfo{ID: "parent-1", Name: "prod", State: types.SessionConnected},
		done: make(chan struct{}),
	}
	child := &Session{
		info:         types.SessionInfo{ID: "exec-1", Name: "nginx · exec", State: types.SessionConnected},
		done:         make(chan struct{}),
		sharedClient: true,
		parentID:     "parent-1",
	}
	m.mu.Lock()
	m.sessions[parent.info.ID] = parent
	m.sessions[child.info.ID] = child
	m.mu.Unlock()

	if err := m.Disconnect("exec-1"); err != nil {
		t.Fatalf("disconnect child: %v", err)
	}
	if !m.HasSession("parent-1") {
		t.Fatal("expected parent session to stay alive after child disconnect")
	}
	if m.HasSession("exec-1") {
		t.Fatal("expected child session to be removed")
	}
	if len(closed) != 1 || closed[0] != "exec-1" {
		t.Fatalf("expected onClosed to clean up shared child exec-1, got %v", closed)
	}
}

func TestDisconnectParentTearsDownSharedChildren(t *testing.T) {
	var closed []string
	m := NewManager("", func(string, any) {}, func(string, string) bool { return false })
	m.SetOnClosed(func(id string) { closed = append(closed, id) })

	parent := &Session{
		info: types.SessionInfo{ID: "parent-2", Name: "web", State: types.SessionConnected},
		done: make(chan struct{}),
	}
	child := &Session{
		info:         types.SessionInfo{ID: "exec-2", Name: "api · exec", State: types.SessionConnected},
		done:         make(chan struct{}),
		sharedClient: true,
		parentID:     "parent-2",
	}
	m.mu.Lock()
	m.sessions[parent.info.ID] = parent
	m.sessions[child.info.ID] = child
	m.mu.Unlock()

	if err := m.Disconnect("parent-2"); err != nil {
		t.Fatalf("disconnect parent: %v", err)
	}
	if m.HasSession("parent-2") || m.HasSession("exec-2") {
		t.Fatal("expected parent and attached child to both be removed")
	}
	if len(closed) != 2 {
		t.Fatalf("expected onClosed for both child and parent, got %v", closed)
	}
}

func TestProfileForwardAgentJSONRoundTrip(t *testing.T) {
	in := types.Profile{ID: "p1", Host: "example.com", ForwardAgent: true}
	raw, err := json.Marshal(in)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var out types.Profile
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if !out.ForwardAgent {
		t.Fatal("expected ForwardAgent true after JSON round-trip")
	}
}
