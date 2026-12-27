package core

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"gxShell/backend/types"

	"github.com/coder/websocket"
)

func TestStreamParserCreditAndSubscriptionIdentity(t *testing.T) {
	c := &wsClient{output: make(chan struct{}, 1), urgent: make(chan []byte, 4), unread: make(map[string]uint64)}
	s := &Server{buf: NewOutputBuffer(16), clients: map[*wsClient]struct{}{c: {}}}
	sub := func(session string, id uint64) {
		s.updateStream(c, wsClientMsg{Type: "terminal:subscribe", SessionID: session, SubscriptionID: id, terminalInput: terminalInput{Generation: 2}})
	}
	ack := func(session string, id, offset uint64) {
		s.updateStream(c, wsClientMsg{Type: "terminal:ack", SessionID: session, SubscriptionID: id, OutputOffset: offset})
	}
	sub("a", 1)
	s.terminalOutput("a", "hello", 2)
	first := s.nextOutput(c)
	if first == nil || first.Data != "hello" || !first.Replay || first.Truncated {
		t.Fatalf("first frame: %#v", first)
	}
	for range 1000 {
		s.terminalOutput("a", "x", 2)
	}
	s.terminalOutput("a", "😺🌍最后\r\n", 2)
	ack("a", 1, 4)
	if s.nextOutput(c) != nil {
		t.Fatal("sent another frame before parsing")
	}
	ack("a", 1, 5)
	resumed := s.nextOutput(c)
	if resumed == nil || !resumed.Replay || !resumed.Truncated || !utf8.ValidString(resumed.Data) || !strings.HasSuffix(resumed.Data, "😺🌍最后\r\n") {
		t.Fatalf("bad overflow recovery: %#v", resumed)
	}
	sub("b", 2)
	s.terminalOutput("b", "b", 2)
	if frame := s.nextOutput(c); frame == nil || frame.Data != "b" {
		t.Fatalf("switch: %#v", frame)
	}
	sub("a", 3)
	s.updateStream(c, wsClientMsg{Type: "terminal:unsubscribe", SessionID: "a", SubscriptionID: 1})
	current := s.nextOutput(c)
	if current == nil || current.SubscriptionID != 3 || current.Data != resumed.Data {
		t.Fatalf("late unsubscribe: %#v", current)
	}
	s.terminalOutput("a", "终", 2)
	ack("a", 1, current.OutputOffset)
	if s.nextOutput(c) != nil {
		t.Fatal("old callback released current parser credit")
	}
	ack("a", 3, current.OutputOffset)
	next := s.nextOutput(c)
	if next == nil || next.Data != "终" || next.Replay || next.StartOffset != current.OutputOffset {
		t.Fatalf("missing suffix: %#v", next)
	}
	s.updateStream(c, wsClientMsg{Type: "terminal:unsubscribe", SessionID: "a", SubscriptionID: 3})
	for range 1000 {
		s.terminalOutput("a", "x", 2)
	}
	if s.nextOutput(c) != nil || len(c.urgent) != 1 {
		t.Fatal("unsubscribed output leaked or unread alerts weren't coalesced")
	}
}

func TestStreamReplaysOnlyPreviouslyParsedQueriesAsHistory(t *testing.T) {
	c := &wsClient{output: make(chan struct{}, 1)}
	s := &Server{buf: NewOutputBuffer(64)}
	subscribe := func(id, generation uint64) {
		s.updateStream(c, wsClientMsg{Type: "terminal:subscribe", SessionID: "a", SubscriptionID: id, terminalInput: terminalInput{Generation: generation}})
	}
	ack := func(id, offset uint64) {
		s.updateStream(c, wsClientMsg{Type: "terminal:ack", SessionID: "a", SubscriptionID: id, OutputOffset: offset})
	}
	const first = "提示\x1b[6n"
	const next = "🙂\x1b[5n"
	s.terminalOutput("a", first, 2)
	subscribe(1, 2)
	frame := s.nextOutput(c)
	if frame == nil || !frame.Replay || frame.History || frame.Data != first {
		t.Fatalf("fresh terminal must answer the initial query: %#v", frame)
	}
	ack(1, frame.OutputOffset)
	s.updateStream(c, wsClientMsg{Type: "terminal:unsubscribe", SessionID: "a", SubscriptionID: 1})
	s.terminalOutput("a", next, 2)
	subscribe(0, 0)
	if legacy := s.nextOutput(c); legacy == nil || legacy.History || legacy.Data != first+next {
		t.Fatalf("legacy client cannot acknowledge a split replay: %#v", legacy)
	}
	subscribe(2, 2)
	history := s.nextOutput(c)
	if history == nil || !history.Replay || !history.History || history.Data != first || history.OutputOffset != uint64(len(first)) {
		t.Fatalf("expected just the previously parsed prefix: %#v", history)
	}
	ack(2, history.OutputOffset)
	live := s.nextOutput(c)
	if live == nil || live.Replay || live.History || live.Data != next || live.StartOffset != history.OutputOffset {
		t.Fatalf("new query was marked historical: %#v", live)
	}
	s.terminalOutput("a", first+next, 3)
	ack(2, live.OutputOffset)
	subscribe(3, 3)
	if fresh := s.nextOutput(c); fresh == nil || fresh.History || fresh.Data != first+next {
		t.Fatalf("late acknowledgement crossed generations: %#v", fresh)
	}
}

func TestSlowTerminalCannotHidePromptsOrDisconnects(t *testing.T) {
	s, info, client := newTestServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	terminal := types.SessionInfo{ID: "b", Name: "Bravo", Generation: 7, State: types.SessionConnected}
	s.handleSSHEvent("terminal:connected", terminal)
	s.terminalOutput("b", "first", 7)
	dial := func() *websocket.Conn {
		header := http.Header{}
		header.Set("Authorization", "Bearer "+info.Token)
		conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(info.BaseURL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: header})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.CloseNow() })
		return conn
	}
	read := func(conn *websocket.Conn, event string) string {
		_, msg, err := conn.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var env wsEnvelope
		if json.Unmarshal(msg, &env) != nil || env.Type != event {
			t.Fatalf("expected %s, got %.200s", event, msg)
		}
		return string(msg)
	}
	conn := dial()
	err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"terminal:subscribe","sessionId":"b","subscriptionId":3,"generation":7}`))
	if err != nil {
		t.Fatal(err)
	}
	if first := read(conn, "terminal:data"); !strings.Contains(first, "first") || !strings.Contains(first, `"subscriptionId":3`) {
		t.Fatal(first)
	}
	// Deliberately keep the parser busy and stop reading the socket.
	for range 1000 {
		s.terminalOutput("a", "background-only", 1)
		s.terminalOutput("b", strings.Repeat("a", 80), 7)
	}
	s.terminalOutput("b", "最后一行 🌍", 7)
	s.handleSSHEvent("terminal:error", map[string]any{"sessionId": "b", "error": "lost link"})
	terminal.State = types.SessionDisconnected
	s.handleSSHEvent("terminal:disconnected", terminal)
	s.buf.Clear("b")
	s.broadcast("mobile:prompt", PendingPrompt{ID: "awaiting"})
	if unread := read(conn, "terminal:unread"); strings.Contains(unread, "background-only") {
		t.Fatal(unread)
	}
	read(conn, "terminal:error")
	if end := read(conn, "terminal:disconnected"); !strings.Contains(end, "lost link") || strings.Contains(end, "最后一行") {
		t.Fatal(end)
	}
	if prompt := read(conn, "mobile:prompt"); !strings.Contains(prompt, "awaiting") {
		t.Fatal(prompt)
	}
	if recent := read(dial(), "terminal:recent"); !strings.Contains(recent, "lost link") || strings.Contains(recent, "最后一行") {
		t.Fatal(recent)
	}
	getLast := func() *http.Response {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, info.BaseURL+"/api/sessions/b/last-output", nil)
		req.Header.Set("Authorization", "Bearer "+info.Token)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	resp := getLast()
	defer resp.Body.Close()
	var tail outputSlice
	if err := json.NewDecoder(resp.Body).Decode(&tail); err != nil || resp.StatusCode != 200 || len(tail.Data) > maxOutputBufferBytes || tail.StartOffset == 0 || tail.Generation != 7 || !strings.HasSuffix(tail.Data, "最后一行 🌍") {
		t.Fatalf("final output not available: %v, status %d, bytes %d", err, resp.StatusCode, len(tail.Data))
	}
	for i := range recentTerminalLimit {
		s.endTerminal(types.SessionInfo{ID: fmt.Sprint(i)})
	}
	expired := getLast()
	defer expired.Body.Close()
	if expired.StatusCode != 404 {
		t.Fatalf("expected eviction, got %d", expired.StatusCode)
	}
}
