package core

import (
	"strings"
	"sync"
	"unicode/utf8"
)

const maxOutputBufferBytes = 64 * 1024

// Each terminal has one fixed-size byte ring. Offset counts all bytes received,
// including those which have since fallen out of the retained history.
type outputRing struct {
	bytes      []byte
	offset     uint64
	parsed     uint64
	generation uint64
}

type OutputBuffer struct {
	mu      sync.Mutex
	maxSize int
	bufs    map[string]*outputRing
}

func NewOutputBuffer(maxBytes int) *OutputBuffer {
	if maxBytes <= 0 {
		maxBytes = maxOutputBufferBytes
	}
	return &OutputBuffer{
		maxSize: maxBytes,
		bufs:    make(map[string]*outputRing),
	}
}

func (b *OutputBuffer) Append(sessionID, chunk string) {
	b.appendChunk(sessionID, chunk, 0)
}

func (b *OutputBuffer) appendChunk(sessionID, chunk string, generation uint64) {
	if sessionID == "" || chunk == "" {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	r := b.bufs[sessionID]
	if r == nil || r.generation != generation {
		r = &outputRing{bytes: make([]byte, b.maxSize), generation: generation}
		b.bufs[sessionID] = r
	}
	r.offset += uint64(len(chunk))
	if len(chunk) > len(r.bytes) {
		chunk = chunk[len(chunk)-len(r.bytes):]
	}
	start := (r.offset - uint64(len(chunk))) % uint64(len(r.bytes))
	n := copy(r.bytes[start:], chunk)
	copy(r.bytes, chunk[n:])
}

type outputSlice struct {
	Data         string `json:"data"`
	StartOffset  uint64 `json:"startOffset"`
	OutputOffset uint64 `json:"outputOffset"`
	Generation   uint64 `json:"generation,omitempty"`
	parsed       uint64
}

// Keep parser progress with the generation's bytes across terminal remounts.
func (b *OutputBuffer) markParsed(sessionID string, generation, offset uint64) {
	b.mu.Lock()
	defer b.mu.Unlock()
	r := b.bufs[sessionID]
	if r != nil && r.generation == generation && offset <= r.offset {
		r.parsed = max(r.parsed, offset)
	}
}

// from returns only the requested suffix still resident in the ring. The SSH
// pump delivers whole UTF-8 characters, but eviction may cut the first one.
func (b *OutputBuffer) from(sessionID string, offset uint64) outputSlice {
	b.mu.Lock()
	defer b.mu.Unlock()
	r := b.bufs[sessionID]
	if r == nil {
		return outputSlice{}
	}
	size := uint64(len(r.bytes))
	if offset > r.offset {
		offset = 0
	}
	if r.offset-offset > size {
		offset = r.offset - size
	}
	for offset < r.offset && !utf8.RuneStart(r.bytes[offset%size]) {
		offset++
	}
	start, count := int(offset%size), int(r.offset-offset)
	var text strings.Builder
	text.Grow(count)
	n, _ := text.Write(r.bytes[start:min(start+count, len(r.bytes))])
	text.Write(r.bytes[:count-n])
	return outputSlice{Data: text.String(), StartOffset: offset, OutputOffset: r.offset, Generation: r.generation, parsed: r.parsed}
}

func (b *OutputBuffer) Snapshot(sessionID string) string {
	return b.from(sessionID, 0).Data
}

func (b *OutputBuffer) Clear(sessionID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.bufs, sessionID)
}
