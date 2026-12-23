package core

import "sync"

const maxOutputBufferBytes = 64 * 1024

// OutputBuffer maintains a bounded rolling tail of terminal output per session
// so switching tabs or reconnecting a mobile WebView replays recent output.
type OutputBuffer struct {
	mu      sync.Mutex
	maxSize int
	bufs    map[string][]byte
}

func NewOutputBuffer(maxBytes int) *OutputBuffer {
	if maxBytes <= 0 {
		maxBytes = maxOutputBufferBytes
	}
	return &OutputBuffer{
		maxSize: maxBytes,
		bufs:    make(map[string][]byte),
	}
}

func (b *OutputBuffer) Append(sessionID, chunk string) {
	if sessionID == "" || chunk == "" {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	cur := append(b.bufs[sessionID], chunk...)
	if len(cur) > b.maxSize {
		drop := len(cur) - b.maxSize
		// Copy into a fresh slice to avoid pinning old backing arrays.
		trimmed := make([]byte, b.maxSize)
		copy(trimmed, cur[drop:])
		cur = trimmed
	}
	b.bufs[sessionID] = cur
}

func (b *OutputBuffer) Snapshot(sessionID string) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	raw := b.bufs[sessionID]
	if len(raw) == 0 {
		return ""
	}
	return string(raw)
}

func (b *OutputBuffer) Clear(sessionID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.bufs, sessionID)
}
