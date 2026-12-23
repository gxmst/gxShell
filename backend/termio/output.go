package termio

import "sync"

// OutputWindow bounds bytes sent to the renderer but not yet parsed by xterm.
// Backpressure reaches the PTY/SSH channel without dropping terminal bytes or
// pausing input, keepalives, or independent SSH channels such as SFTP.
const OutputWindow = 512 * 1024

type OutputFlow struct {
	emitMu    sync.Mutex
	mu        sync.Mutex
	stop      <-chan struct{}
	changed   chan struct{}
	window    uint64
	sent      uint64
	acked     uint64
	consumers map[string]uint64
	chunks    []outputChunk
}

type outputChunk struct {
	text   string
	offset uint64
}

type OutputChunk struct {
	Data         string `json:"data"`
	OutputOffset uint64 `json:"outputOffset"`
}

// Pending returns the unparsed suffix at one delivery boundary. The renderer
// queues live events until this snapshot arrives, then applies this suffix first.
func (f *OutputFlow) Pending() []OutputChunk {
	f.mu.Lock()
	defer f.mu.Unlock()
	result := make([]OutputChunk, 0, len(f.chunks))
	for _, chunk := range f.chunks {
		result = append(result, OutputChunk{chunk.text, chunk.offset})
	}
	return result
}

func NewOutputFlow(stop <-chan struct{}, window uint64) *OutputFlow {
	if window == 0 {
		window = OutputWindow
	}
	return &OutputFlow{stop: stop, changed: make(chan struct{}), window: window, consumers: map[string]uint64{"": 0}}
}

// Deliver serializes stdout and stderr through one credit window. Offset is a
// cumulative UTF-8 byte position, scoped to this physical session. The event
// must be published in this callback so a later offset cannot overtake it.
func (f *OutputFlow) Deliver(text string, emit func(offset uint64)) bool {
	n := uint64(len(text))
	for {
		f.emitMu.Lock()
		select {
		case <-f.stop:
			f.emitMu.Unlock()
			return false
		default:
		}
		f.mu.Lock()
		pending := f.sent - f.acked
		// Pump normally emits <=64 KiB. Allow one oversized event only when
		// empty, so even an unexpected large chunk cannot deadlock the stream.
		if pending == 0 || (n <= f.window && pending <= f.window-n) {
			f.sent += n
			offset := f.sent
			if n > 0 {
				last := len(f.chunks) - 1
				if last >= 0 && len(f.chunks[last].text)+len(text) <= 32*1024 {
					f.chunks[last].text += text
					f.chunks[last].offset = offset
				} else {
					f.chunks = append(f.chunks, outputChunk{text, offset})
				}
			}
			f.mu.Unlock()
			emit(offset)
			f.emitMu.Unlock()
			return true
		}
		changed := f.changed
		f.mu.Unlock()
		f.emitMu.Unlock()
		select {
		case <-changed:
		case <-f.stop:
			return false
		}
	}
}

// Acknowledge accepts only forward positions already sent by this session.
// Duplicate, stale, and impossible acknowledgements cannot create credits.
func (f *OutputFlow) Acknowledge(offset uint64) {
	f.AcknowledgeConsumer("", offset)
}

// An independent window shares the same stream. Its parser must also release
// credit, otherwise a fast workbench can overrun a slow or hidden child window.
// The initial position precedes future output and is covered by its snapshot.
func (f *OutputFlow) SetConsumer(name string, active bool) {
	if name == "" {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if active {
		if _, exists := f.consumers[name]; !exists {
			f.consumers[name] = f.sent
		}
	} else {
		delete(f.consumers, name)
		f.releaseCredit()
	}
}

func (f *OutputFlow) AcknowledgeConsumer(name string, offset uint64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	previous, exists := f.consumers[name]
	if !exists || offset <= previous || offset > f.sent {
		return
	}
	f.consumers[name] = offset
	f.releaseCredit()
}

// Called with mu held. Retain only output still needed by at least one parser.
func (f *OutputFlow) releaseCredit() {
	ack := f.sent
	for _, offset := range f.consumers {
		ack = min(ack, offset)
	}
	if ack <= f.acked {
		return
	}
	f.acked = ack
	for len(f.chunks) > 0 {
		chunk := &f.chunks[0]
		if chunk.offset > ack {
			start := chunk.offset - uint64(len(chunk.text))
			if ack > start {
				chunk.text = chunk.text[ack-start:]
			}
			break
		}
		f.chunks[0] = outputChunk{}
		f.chunks = f.chunks[1:]
	}
	if len(f.chunks) == 0 {
		f.chunks = nil
	}
	close(f.changed)
	f.changed = make(chan struct{})
}
