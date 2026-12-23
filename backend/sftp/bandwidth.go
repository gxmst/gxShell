package sftpmanager

import (
	"context"
	"fmt"
	"math"
	"sync"
	"time"
)

const transferRateChunk = 32 * 1024

// One bucket covers all managed uploads and downloads, including folder
// downloads. Parallel transfers share the configured aggregate rate.
type transferBandwidth struct {
	mu       sync.Mutex
	limit    int64
	tokens   float64
	last     time.Time
	changed  chan struct{}
	revision uint64
}

func (b *transferBandwidth) set(limit int64) error {
	if limit < 0 || limit > 1<<30 {
		return fmt.Errorf("transfer speed limit must be between 0 and 1073741824 bytes/s")
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.limit == limit {
		return nil
	}
	b.limit, b.tokens, b.last = limit, 0, time.Now()
	b.revision++
	if b.changed != nil {
		close(b.changed)
	}
	b.changed = make(chan struct{})
	return nil
}

func (b *transferBandwidth) get() int64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.limit
}

func (b *transferBandwidth) state() (int64, uint64) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.limit, b.revision
}

func (b *transferBandwidth) wait(ctx context.Context, bytes int) error {
	for bytes > 0 {
		n := min(bytes, transferRateChunk)
		if err := b.waitChunk(ctx, n); err != nil {
			return err
		}
		bytes -= n
	}
	return ctx.Err()
}

func (b *transferBandwidth) waitChunk(ctx context.Context, bytes int) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		b.mu.Lock()
		if b.limit == 0 {
			b.mu.Unlock()
			return nil
		}
		now := time.Now()
		// At most 100 ms of burst credit, with one I/O chunk as a minimum.
		burst := math.Max(float64(transferRateChunk), float64(b.limit)/10)
		b.tokens = math.Min(burst, b.tokens+now.Sub(b.last).Seconds()*float64(b.limit))
		b.last = now
		if b.tokens >= float64(bytes) {
			b.tokens -= float64(bytes)
			b.mu.Unlock()
			return nil
		}
		delay := time.Duration(math.Ceil((float64(bytes) - b.tokens) / float64(b.limit) * float64(time.Second)))
		changed := b.changed
		b.mu.Unlock()
		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-changed:
			timer.Stop()
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		}
	}
}

// SetTransferSpeedLimit changes the process-wide aggregate payload limit. Zero
// means unlimited. Limits are temporary and return to unlimited at app restart.
func (m *Manager) SetTransferSpeedLimit(bytesPerSecond int64) error {
	if err := m.bandwidth.set(bytesPerSecond); err != nil {
		return err
	}
	limit, revision := m.bandwidth.state()
	if m.emit != nil {
		m.emit("sftp:speed-limit", map[string]any{"bytesPerSecond": limit, "revision": revision})
	}
	return nil
}

func (m *Manager) limitTransfer(job *transferJob, ctx context.Context, bytes int) error {
	if err := job.waitIfPausedContext(ctx); err != nil {
		return err
	}
	if err := m.bandwidth.wait(ctx, bytes); err != nil {
		return err
	}
	// A pause requested during the rate wait takes effect before the I/O.
	return job.waitIfPausedContext(ctx)
}
