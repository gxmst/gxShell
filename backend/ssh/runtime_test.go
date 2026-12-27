package sshmanager

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"gxShell/backend/types"
)

func TestRuntimeConnectReusesHealthySession(t *testing.T) {
	manager := NewManager("", nil, nil)
	session := &Session{info: types.SessionInfo{
		ID: "session-1", RuntimeID: "profile:test", Generation: 3,
		State: types.SessionConnected,
	}}
	manager.sessions[session.info.ID] = session
	manager.runtimes[session.info.RuntimeID] = &runtimeRecord{
		generation: 3, currentSession: session.info.ID, state: RuntimeActive, updatedAt: time.Now(),
	}

	info, call, owner := manager.beginRuntimeConnect(session.info.RuntimeID)
	if owner || call != nil || info.ID != session.info.ID {
		t.Fatalf("healthy session was not reused: info=%#v call=%#v owner=%v", info, call, owner)
	}
}

func TestRuntimeConnectFollowersReceiveOwnerResult(t *testing.T) {
	manager := NewManager("", nil, nil)
	_, ownerCall, owner := manager.beginRuntimeConnect("profile:test")
	if !owner {
		t.Fatal("first caller did not become owner")
	}
	_, followerCall, followerOwner := manager.beginRuntimeConnect("profile:test")
	if followerOwner || followerCall != ownerCall {
		t.Fatal("second caller did not join the in-flight connection")
	}

	wantInfo := types.SessionInfo{ID: "session-1", RuntimeID: "profile:test", Generation: 1}
	wantErr := errors.New("handshake failed")
	manager.finishRuntimeConnect("profile:test", ownerCall, wantInfo, wantErr)
	select {
	case <-followerCall.done:
		if followerCall.info.ID != wantInfo.ID || !errors.Is(followerCall.err, wantErr) {
			t.Fatalf("follower received the wrong result: %#v %v", followerCall.info, followerCall.err)
		}
	case <-time.After(time.Second):
		t.Fatal("follower was not released")
	}
}

func TestRuntimeRecordsAreBounded(t *testing.T) {
	manager := NewManager("", nil, nil)
	now := time.Now()
	for i := 0; i < maxRuntimeRecords+20; i++ {
		id := fmt.Sprintf("profile:%d", i)
		manager.runtimes[id] = &runtimeRecord{updatedAt: now.Add(time.Duration(i) * time.Second)}
	}
	manager.mu.Lock()
	manager.pruneRuntimeRecordsLocked(now.Add(time.Hour), "profile:keep")
	got := len(manager.runtimes)
	manager.mu.Unlock()
	if got >= maxRuntimeRecords {
		t.Fatalf("runtime registry was not pruned before insertion: %d", got)
	}
}

func TestRuntimeGenerationSurvivesEviction(t *testing.T) {
	for _, reason := range []string{"idle", "capacity"} {
		t.Run(reason, func(t *testing.T) {
			m := NewManager("", nil, nil)
			const id = "profile:old"
			m.reserveRuntime(id, "first")
			previous := m.reserveRuntime(id, "second")
			m.updateRuntimeState(&Session{info: types.SessionInfo{ID: "second", RuntimeID: id, Generation: previous}}, RuntimeDisconnected)
			m.mu.Lock()
			now := time.Now()
			if reason == "idle" {
				now = now.Add(runtimeRecordTTL)
			} else {
				m.runtimes[id].updatedAt = now.Add(-time.Hour)
				for i := 1; i < maxRuntimeRecords; i++ {
					m.runtimes[fmt.Sprintf("profile:%d", i)] = &runtimeRecord{updatedAt: now}
				}
			}
			m.pruneRuntimeRecordsLocked(now, "profile:other")
			m.mu.Unlock()
			if _, ok := m.RuntimeSnapshot(id); ok {
				t.Fatal("idle runtime retained")
			}
			if next := m.reserveRuntime(id, "third"); next <= previous {
				t.Fatalf("renderer would reject new connection after eviction: %d -> %d", previous, next)
			}
		})
	}
}

func TestRuntimeIDForProfileUsesStableProfileIdentity(t *testing.T) {
	profile := types.Profile{ID: "prod-web", Host: "example.com", Port: 22, Username: "root"}
	first := RuntimeIDForProfile(profile)
	profile.Host = "new.example.com"
	if second := RuntimeIDForProfile(profile); second != first {
		t.Fatalf("saved profile runtime id changed: %q != %q", second, first)
	}
}

func TestEndpointFollowsRouteAndAccountIndependentlyOfProfileID(t *testing.T) {
	target := types.Profile{ID: "server", Host: "db.test", Username: "ops", ProxyJumpID: "via"}
	jump := types.Profile{ID: "via", Host: "jump.test", Username: "relay"}
	want := EndpointID(target, jump)
	alias := target
	alias.Port, alias.Name, alias.Host, alias.ID, alias.Color = 22, "renamed", "DB.test", "copy", "red"
	if EndpointID(alias, jump) != want {
		t.Fatal("display changes or explicit default port changed the destination")
	}
	for name, change := range map[string]func(*types.Profile, *types.Profile){
		"host":         func(p, _ *types.Profile) { p.Host = "other.test" },
		"port":         func(p, _ *types.Profile) { p.Port = 2222 },
		"account":      func(p, _ *types.Profile) { p.Username = "other" },
		"mode":         func(p, _ *types.Profile) { p.CliMode = "raw-cli" },
		"direct":       func(p, _ *types.Profile) { p.ProxyJumpID = "" },
		"jump host":    func(_, j *types.Profile) { j.Host = "next.test" },
		"jump port":    func(_, j *types.Profile) { j.Port = 2222 },
		"jump account": func(_, j *types.Profile) { j.Username = "other" },
		"missing jump": func(_, j *types.Profile) { j.ID = "removed" },
		"nested jump":  func(_, j *types.Profile) { j.ProxyJumpID = "other" },
	} {
		t.Run(name, func(t *testing.T) {
			profiles := []types.Profile{target, jump}
			ResolveProfileEndpoints(profiles)
			if profiles[0].EndpointID != want {
				t.Fatal("derived endpoint differs from dialed route")
			}
			change(&profiles[0], &profiles[1])
			ResolveProfileEndpoints(profiles)
			if profiles[0].EndpointID == want {
				t.Fatal("target change went unnoticed")
			}
		})
	}
}

func TestRuntimeFollowerChecksOwnerEndpoint(t *testing.T) {
	m := NewManager("", nil, nil)
	p := types.Profile{ID: "test", Host: "a.test", Port: 22, Username: "ops"}
	// Present the owner's result to a caller joining the in-flight handshake.
	_, call, _ := m.beginRuntimeConnect(RuntimeIDForProfile(p))
	call.info = types.SessionInfo{ID: "on-a", EndpointID: EndpointID(p, types.Profile{})}
	close(call.done)
	p.Host = "b.test"
	if got, opened, err := m.ConnectViaJumpWithStatus(p, types.Profile{}, 1, 80, 24); !errors.Is(err, ErrEndpointChanged) || got.ID != "" || opened {
		t.Fatalf("follower reused a different endpoint: %q, opened=%v err=%v", got.ID, opened, err)
	}
}

func TestConnectInstanceRejectsInvalidID(t *testing.T) {
	manager := NewManager("", nil, nil)
	profile := types.Profile{ID: "profile-1", Host: "example.com", Port: 22, Username: "root"}
	for _, instanceID := range []string{"bad/id", "bad_id", strings.Repeat("x", 65)} {
		if _, _, err := manager.ConnectInstanceViaJumpWithStatus(profile, types.Profile{}, instanceID, 1, 80, 24); err == nil {
			t.Fatalf("instance %q should be rejected", instanceID)
		}
	}
}

func TestRuntimeGenerationFencesStaleSessionState(t *testing.T) {
	manager := NewManager("", nil, nil)
	runtimeID := "profile:test"
	firstGeneration := manager.reserveRuntime(runtimeID, "session-1")
	secondGeneration := manager.reserveRuntime(runtimeID, "session-2")
	if secondGeneration != firstGeneration+1 {
		t.Fatalf("generation did not increase: %d -> %d", firstGeneration, secondGeneration)
	}

	stale := &Session{info: types.SessionInfo{ID: "session-1", RuntimeID: runtimeID, Generation: firstGeneration}}
	manager.updateRuntimeState(stale, RuntimeError)
	snapshot, ok := manager.RuntimeSnapshot(runtimeID)
	if !ok {
		t.Fatal("runtime snapshot missing")
	}
	if snapshot.Generation != secondGeneration || snapshot.SessionID != "session-2" || snapshot.State != RuntimeConnecting {
		t.Fatalf("stale session changed current runtime: %#v", snapshot)
	}
}

func TestEmitSessionIncludesLegacyAndGenerationFields(t *testing.T) {
	var payload map[string]any
	manager := NewManager("", func(event string, data any) {
		if event == "terminal:data" {
			payload = data.(map[string]any)
		}
	}, nil)
	session := &Session{info: types.SessionInfo{ID: "session-1", RuntimeID: "profile:test", Generation: 4, State: types.SessionConnected}}
	manager.emitSession("terminal:data", session, map[string]any{"data": "hello"})
	if payload["sessionId"] != "session-1" || payload["runtimeId"] != "profile:test" || payload["generation"] != uint64(4) || payload["data"] != "hello" {
		t.Fatalf("unexpected event envelope: %#v", payload)
	}
}

func TestPanicHandlerKeepsEnvelopeAfterSessionLeavesManager(t *testing.T) {
	var payload map[string]any
	manager := NewManager("", func(event string, data any) {
		if event == "terminal:error" {
			payload, _ = data.(map[string]any)
		}
	}, nil)
	session := &Session{info: types.SessionInfo{
		ID: "session-gone", RuntimeID: "profile:test", Generation: 7,
		State: types.SessionConnected,
	}}
	func() {
		defer panicHandler(session, manager)
		panic("boom")
	}()
	if payload["sessionId"] != "session-gone" || payload["runtimeId"] != "profile:test" || payload["generation"] != uint64(7) {
		t.Fatalf("panic event lost its generation envelope: %#v", payload)
	}
}
