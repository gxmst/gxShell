package core

import (
	"encoding/json"
	"net/http"
	"time"

	"gxShell/backend/types"
)

// A WebView renders one terminal. Reading a new suffix waits for xterm to
// parse the previous one. SSH never waits for a slow or suspended WebView.
// All mutable client state below is guarded by Server.wsMu.
type terminalStream struct {
	sessionID      string
	generation     uint64
	subscriptionID uint64
	offset         uint64
	inFlight       bool
}

type terminalFrame struct {
	outputSlice
	SessionID      string `json:"sessionId"`
	SubscriptionID uint64 `json:"subscriptionId"`
	Replay         bool   `json:"replay,omitempty"`
	History        bool   `json:"history,omitempty"`
	Truncated      bool   `json:"truncated,omitempty"`
}

func (c *wsClient) wakeOutput() {
	select {
	case c.output <- struct{}{}:
	default:
	}
}

// Control messages have a reserved lane. If even this overflows, reconnect
// and resync sessions, pending prompts and recent disconnects instead of
// silently leaving an apparently live UI with stale state.
func (c *wsClient) control(payload []byte) {
	select {
	case c.urgent <- payload:
	default:
		c.cancel()
	}
}

func (s *Server) terminalOutput(sessionID, data string, generation uint64) {
	if sessionID == "" || data == "" {
		return
	}
	s.wsMu.Lock()
	defer s.wsMu.Unlock()
	s.buf.appendChunk(sessionID, data, generation)
	var unread []byte
	for c := range s.clients {
		if c.stream.sessionID == sessionID && (c.stream.generation == 0 || c.stream.generation == generation) {
			if !c.stream.inFlight {
				c.wakeOutput()
			}
		} else if previous, ok := c.unread[sessionID]; !ok || previous != generation {
			if unread == nil {
				unread, _ = json.Marshal(wsEnvelope{Type: "terminal:unread", Data: map[string]any{"sessionId": sessionID, "generation": generation}})
			}
			c.unread[sessionID] = generation
			c.control(unread)
		}
	}
}

func (s *Server) updateStream(c *wsClient, msg wsClientMsg) {
	if msg.SessionID == "" {
		return
	}
	s.wsMu.Lock()
	defer s.wsMu.Unlock()
	switch msg.Type {
	case "terminal:subscribe":
		c.stream = terminalStream{sessionID: msg.SessionID, generation: msg.Generation, subscriptionID: msg.SubscriptionID, offset: msg.OutputOffset}
		delete(c.unread, msg.SessionID)
		c.wakeOutput()
	case "terminal:unsubscribe", "terminal:ack":
		if c.stream.sessionID != msg.SessionID || c.stream.subscriptionID != msg.SubscriptionID {
			return
		}
		if msg.Type == "terminal:unsubscribe" {
			c.stream = terminalStream{}
		} else if c.stream.inFlight && c.stream.offset == msg.OutputOffset {
			s.buf.markParsed(msg.SessionID, c.stream.generation, msg.OutputOffset)
			c.stream.inFlight = false
			c.wakeOutput()
		}
	}
}

func (s *Server) nextOutput(c *wsClient) *terminalFrame {
	s.wsMu.Lock()
	defer s.wsMu.Unlock()
	stream := &c.stream
	if stream.sessionID == "" || stream.inFlight {
		return nil
	}
	part := s.buf.from(stream.sessionID, stream.offset)
	if part.Data == "" || (stream.generation != 0 && part.Generation != stream.generation) {
		return nil
	}
	frame := &terminalFrame{
		outputSlice: part, SessionID: stream.sessionID, SubscriptionID: stream.subscriptionID,
		Replay:    stream.offset == 0 || part.StartOffset != stream.offset,
		Truncated: part.StartOffset != stream.offset,
	}
	// A fresh screen can contain both previously answered terminal queries
	// and new ones. Send the old prefix first, then the unread suffix on ACK.
	if stream.subscriptionID != 0 && part.StartOffset < part.parsed {
		frame.History = true
		frame.Data = part.Data[:part.parsed-part.StartOffset]
		frame.OutputOffset = part.parsed
	}
	stream.offset = frame.OutputOffset
	// The original subscribe request had no ID and no parser acknowledgement.
	stream.inFlight = stream.subscriptionID != 0
	if stream.inFlight {
		stream.generation = part.Generation
	}
	return frame
}

// Keep a small, in-memory-only history of ended sessions. A disconnect can
// overtake an unparsed data frame. The picker requests the last screen only
// when explicitly opened, never broadcasting terminal contents to other tabs.
const recentTerminalLimit = 8

type endedTerminal struct {
	types.SessionInfo
	EndedAt time.Time `json:"endedAt"`
	output  outputSlice
}

func (s *Server) endTerminal(info types.SessionInfo) {
	s.wsMu.Lock()
	defer s.wsMu.Unlock()
	if info.Error == "" {
		info.Error = s.terminalErrors[info.ID]
	}
	delete(s.terminalErrors, info.ID)
	ended := endedTerminal{SessionInfo: info, EndedAt: time.Now().UTC(), output: s.buf.from(info.ID, 0)}
	s.recent = append([]endedTerminal{ended}, s.recent[:min(len(s.recent), recentTerminalLimit-1)]...)
	payload, _ := json.Marshal(wsEnvelope{Type: "terminal:disconnected", Data: ended})
	for c := range s.clients {
		delete(c.unread, info.ID)
		if c.stream.sessionID == info.ID {
			c.stream = terminalStream{}
		}
		c.control(payload)
	}
}

func (s *Server) handleEndedOutput(w http.ResponseWriter, r *http.Request) {
	s.wsMu.Lock()
	for _, ended := range s.recent {
		if ended.ID == r.PathValue("id") {
			s.wsMu.Unlock()
			writeJSON(w, http.StatusOK, ended.output)
			return
		}
	}
	s.wsMu.Unlock()
	writeJSONError(w, http.StatusNotFound, "session no longer available")
}
