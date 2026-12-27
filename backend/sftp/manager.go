package sftpmanager

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"gxShell/backend/types"
)

type SSHClientProvider interface {
	Client(sessionID string) (*ssh.Client, error)
}

type sshSessionInfoProvider interface {
	Get(sessionID string) (types.SessionInfo, error)
}

type cachedClient struct {
	client   *sftp.Client
	lastUsed time.Time
	// lastCheck is when the client last proved healthy (creation, or a Getwd
	// probe). The probe costs a full round trip, so acquire only re-probes
	// after healthCheckInterval instead of on every operation.
	lastCheck time.Time
	// refs counts in-flight operations holding this client. closing marks the
	// client as removed from the cache (evicted or invalidated); the underlying
	// handle is only Closed once the last in-flight operation releases it, so we
	// never close a client another goroutine is mid-transfer on.
	refs    int
	closing bool
}

type Manager struct {
	sessions SSHClientProvider
	emit     func(event string, data any)
	mu       sync.Mutex
	cache    map[string]*cachedClient
	// createMu serializes client creation per session so concurrent cache
	// misses don't each open a client and close one another's in-use handle.
	createMu map[string]*sync.Mutex
	// stopEvict ends the evictLoop goroutine on Shutdown.
	stopEvict chan struct{}
	stopOnce  sync.Once

	journal      transferJournal
	transferMu   sync.Mutex
	transfers    map[string]*transferJob
	partCleanups map[string]bool
	promotions   sync.Map // destination keys held during final validation and publication
	bandwidth    transferBandwidth
}

type transferJob struct {
	publishedSequence uint64 // guarded by journal.mu
	id                string
	sessionID         string
	runtimeID         string
	profileID         string
	endpointID        string
	host              string
	port              int
	username          string
	generation        uint64
	path              string
	direction         string
	// sourcePath and targetPath are carried in lifecycle events so the UI can
	// offer a retry after the transfer center has been reopened. They are kept
	// in memory only; transfer history never persists these paths to disk.
	sourcePath string
	targetPath string
	// Only the worker reads or writes the source identity. It is published
	// with the terminal event, never with concurrent progress or pause events.
	sourceVersion string
	sourceSHA256  string
	overwrite     bool
	retryable     bool
	ctx           context.Context
	cancel        context.CancelFunc
	once          sync.Once
	cancelled     atomic.Bool
	// lifecycleMu makes event ordering explicit. sequence is monotonic and a
	// terminal status permanently fences all later pause/progress events.
	lifecycleMu sync.Mutex
	sequence    uint64
	terminal    bool

	// pauseMu protects the cooperative pause gate. A pause deliberately keeps
	// the SFTP client and partial file alive; readers/writers wait at their next
	// I/O boundary and resume without reconnecting or restarting the transfer.
	pauseMu  sync.Mutex
	paused   bool
	resumeCh chan struct{}

	// metricsMu serializes the small amount of state needed to derive a stable
	// transfer rate and ETA from throttled progress events.
	metricsMu      sync.Mutex
	startedAt      time.Time
	lastSampleAt   time.Time
	lastSampleDone int64
	rateBaseDone   int64
	speed          float64
	pausedAt       time.Time
	pausedDuration time.Duration
	lastDone       int64
	lastTotal      int64

	// partPath and its normalized partKey identify the current temp file so
	// concurrent transfers into the same directory do not clean it up as an
	// orphan. Empty until the job has decided on a name. Guarded by the
	// Manager's transferMu rather than a field mutex, because it is only ever
	// written by the owning job and read while walking the job map.
	partPath string
	partKey  string

	interruptMu sync.Mutex
	interrupt   func()
	interruptID uint64
}

const maxSFTPCache = 10

// healthCheckInterval bounds how often acquire spends a round trip probing a
// cached client. Between probes, a broken client surfaces through the
// operation's own error and invalidateOnConnErr.
const healthCheckInterval = 30 * time.Second

// progressEmitInterval throttles sftp:progress events. Emitting per 64KB chunk
// floods the IPC bridge (a 1GB transfer would be ~16k events) and slows the
// transfer itself.
const progressEmitInterval = 100 * time.Millisecond

type RemoteCopyResult struct {
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}

type remoteReadFile interface {
	io.Reader
	io.ReaderAt
	io.Seeker
	Stat() (os.FileInfo, error)
	Close() error
}

// RemoteReadHandle is a seekable, read-only remote file whose lifetime also
// owns one reference to the cached SFTP client. Callers must close it. Close is
// idempotent so an HTTP handler can safely defer it through every exit path.
type RemoteReadHandle struct {
	manager   *Manager
	sessionID string
	file      remoteReadFile
	release   func()
	size      int64
	closeOnce sync.Once
	closeErr  error
}

func (h *RemoteReadHandle) Read(p []byte) (int, error) {
	n, err := h.file.Read(p)
	h.invalidateOnError(err)
	return n, err
}

func (h *RemoteReadHandle) ReadAt(p []byte, off int64) (int, error) {
	n, err := h.file.ReadAt(p, off)
	h.invalidateOnError(err)
	return n, err
}

func (h *RemoteReadHandle) Seek(offset int64, whence int) (int64, error) {
	// http.ServeContent seeks to the end before serving every request. The size
	// was already obtained while opening the handle, so translate that seek to
	// avoid another SFTP Stat round trip for each PDF range request.
	if whence == io.SeekEnd {
		offset += h.size
		whence = io.SeekStart
	}
	position, err := h.file.Seek(offset, whence)
	h.invalidateOnError(err)
	return position, err
}

func (h *RemoteReadHandle) Close() error {
	h.closeOnce.Do(func() {
		// Releasing after Close keeps eviction from closing the shared client
		// while the remote file handle is still being finalized.
		h.closeErr = h.file.Close()
		h.invalidateOnError(h.closeErr)
		if h.release != nil {
			h.release()
		}
	})
	return h.closeErr
}

func (h *RemoteReadHandle) invalidateOnError(err error) {
	if err == nil || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, os.ErrClosed) {
		return
	}
	if h.manager != nil {
		h.manager.invalidateOnConnErr(h.sessionID, err)
	}
}

// ErrOverwriteRequired is returned when a transfer would replace an existing
// regular file without an explicit overwrite decision. Callers should use
// IsOverwriteRequired (or errors.Is with this sentinel) instead of matching the
// human-readable error text.
var ErrOverwriteRequired = errors.New("overwrite required")

// OverwriteRequiredError identifies the destination that prevented a
// no-overwrite transfer from being promoted.
type OverwriteRequiredError struct {
	Path   string
	Remote bool
}

func (e *OverwriteRequiredError) Error() string {
	if e == nil {
		return ErrOverwriteRequired.Error()
	}
	label := "download destination"
	if e.Remote {
		label = "remote destination"
	}
	return fmt.Sprintf("%s already exists: %s", label, e.Path)
}

func (e *OverwriteRequiredError) Unwrap() error {
	return ErrOverwriteRequired
}

// IsOverwriteRequired reports whether err is a destination conflict that can
// be resolved by retrying with an explicit overwrite policy.
func IsOverwriteRequired(err error) bool {
	return errors.Is(err, ErrOverwriteRequired)
}

func NewManager(sessions SSHClientProvider, emit func(event string, data any)) *Manager {
	m := &Manager{
		sessions:  sessions,
		emit:      emit,
		cache:     map[string]*cachedClient{},
		createMu:  map[string]*sync.Mutex{},
		stopEvict: make(chan struct{}),
		transfers: map[string]*transferJob{},
	}
	go m.evictLoop()
	return m
}

// sessionCreateLock returns the per-session creation mutex, allocating it on
// first use.
func (m *Manager) sessionCreateLock(sessionID string) *sync.Mutex {
	m.mu.Lock()
	defer m.mu.Unlock()
	lock, ok := m.createMu[sessionID]
	if !ok {
		lock = &sync.Mutex{}
		m.createMu[sessionID] = lock
	}
	return lock
}

// acquire returns a healthy SFTP client for the session together with a release
// function the caller MUST invoke (defer) when done. The client is reference
// counted: eviction and invalidation only detach it from the cache; the actual
// Close happens when the last holder releases it, so an in-flight transfer is
// never cut off under it.
func (m *Manager) acquire(sessionID string) (*sftp.Client, func(), error) {
	// Fast path: a healthy cached client.
	m.mu.Lock()
	if cc, ok := m.cache[sessionID]; ok && !cc.closing {
		cc.lastUsed = time.Now()
		cc.refs++
		client := cc.client
		needProbe := time.Since(cc.lastCheck) > healthCheckInterval
		m.mu.Unlock()
		if needProbe {
			if _, err := client.Getwd(); err != nil {
				// Health check failed: detach it and retry via the slow path.
				m.release(sessionID, cc, true)
				return m.acquireSlow(sessionID)
			}
			m.mu.Lock()
			cc.lastCheck = time.Now()
			m.mu.Unlock()
		}
		return client, func() { m.release(sessionID, cc, false) }, nil
	}
	m.mu.Unlock()
	return m.acquireSlow(sessionID)
}

// acquireSlow opens a new client under the per-session creation lock.
func (m *Manager) acquireSlow(sessionID string) (*sftp.Client, func(), error) {
	createLock := m.sessionCreateLock(sessionID)
	createLock.Lock()
	defer createLock.Unlock()

	// Re-check: another goroutine may have created one while we waited.
	m.mu.Lock()
	if cc, ok := m.cache[sessionID]; ok && !cc.closing {
		cc.lastUsed = time.Now()
		cc.refs++
		client := cc.client
		m.mu.Unlock()
		return client, func() { m.release(sessionID, cc, false) }, nil
	}
	m.evictLRULocked()
	m.mu.Unlock()

	sshClient, err := m.sessions.Client(sessionID)
	if err != nil {
		return nil, nil, err
	}
	// Downloads and upload-prefix verification use concurrent read-ahead.
	// Uploads explicitly select bounded pipelining in copyUpload below.
	client, err := sftp.NewClient(sshClient,
		sftp.UseConcurrentReads(true),
		sftp.UseConcurrentWrites(true),
	)
	if err != nil {
		return nil, nil, err
	}

	m.mu.Lock()
	cc := &cachedClient{client: client, lastUsed: time.Now(), lastCheck: time.Now(), refs: 1}
	// InvalidateClient drops the createMu entry, so a creator that raced it can
	// land here alongside us under a different creation lock. Detach whatever
	// entry we displace; otherwise its client would leak with no path left to
	// close it.
	displaced := m.cache[sessionID]
	if displaced != nil {
		displaced.closing = true
	}
	m.cache[sessionID] = cc
	shouldCloseDisplaced := displaced != nil && displaced.refs == 0
	m.mu.Unlock()
	if shouldCloseDisplaced {
		_ = displaced.client.Close()
	}
	return client, func() { m.release(sessionID, cc, false) }, nil
}

// release drops one reference. If detach is true (or the entry was already
// detached) and no references remain, the underlying client is closed.
func (m *Manager) release(sessionID string, cc *cachedClient, detach bool) {
	m.mu.Lock()
	if detach && !cc.closing {
		// Detach from the cache so no new caller can acquire it.
		if cur, ok := m.cache[sessionID]; ok && cur == cc {
			delete(m.cache, sessionID)
		}
		cc.closing = true
	}
	if cc.refs > 0 {
		cc.refs--
	}
	shouldClose := cc.closing && cc.refs == 0
	m.mu.Unlock()
	if shouldClose {
		_ = cc.client.Close()
	}
}

// evictLRULocked removes the least-recently-used entry when the cache is full.
// Must hold m.mu. The evicted client is detached and closed lazily by release.
func (m *Manager) evictLRULocked() {
	if len(m.cache) < maxSFTPCache {
		return
	}
	var oldestID string
	var oldest *cachedClient
	for id, cc := range m.cache {
		if oldest == nil || cc.lastUsed.Before(oldest.lastUsed) {
			oldestID = id
			oldest = cc
		}
	}
	if oldest != nil {
		oldest.closing = true
		delete(m.cache, oldestID)
		if oldest.refs == 0 {
			_ = oldest.client.Close()
		}
	}
}

// InvalidateClient detaches a session's client from the cache. The handle is
// closed once any in-flight operations release it. The per-session creation
// mutex is dropped as well: session IDs are never reused, so without this the
// createMu map grows by one entry per connection for the life of the process.
func (m *Manager) InvalidateClient(sessionID string) {
	m.invalidateClient(sessionID, nil)
}

// An error from an older operation must not evict a reconnected client.
func (m *Manager) invalidateClient(sessionID string, failed *sftp.Client) {
	m.mu.Lock()
	cc, ok := m.cache[sessionID]
	if failed != nil && (!ok || cc.client != failed) {
		m.mu.Unlock()
		return
	}
	if ok {
		cc.closing = true
		delete(m.cache, sessionID)
	}
	delete(m.createMu, sessionID)
	shouldClose := ok && cc.refs == 0
	m.mu.Unlock()
	if shouldClose {
		_ = cc.client.Close()
	}
}

func (m *Manager) evictLoop() {
	ticker := time.NewTicker(2 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopEvict:
			return
		case <-ticker.C:
		}
		m.mu.Lock()
		now := time.Now()
		for id, cc := range m.cache {
			if now.Sub(cc.lastUsed) > 5*time.Minute {
				cc.closing = true
				delete(m.cache, id)
				if cc.refs == 0 {
					_ = cc.client.Close()
				}
			}
		}
		m.mu.Unlock()
	}
}

// Shutdown stops the background eviction goroutine. The cached clients
// themselves are closed through InvalidateClient as their sessions disconnect
// (ssh.Manager.Shutdown tears every session down), so only the ticker loop
// needs stopping here.
func (m *Manager) Shutdown() {
	m.stopOnce.Do(func() { close(m.stopEvict) })
}

// beginTransfer registers an in-flight transfer before any filesystem or
// network work starts. Every registered job is paired with exactly one
// terminal event by finishTransfer, including failures that happen before the
// first byte is copied.
func (m *Manager) beginTransfer(sessionID, transferPath, direction string) *transferJob {
	ctx, cancel := context.WithCancel(context.Background())
	job := &transferJob{
		id:        fmt.Sprintf("%x-%s", time.Now().UnixNano(), randomSuffix()),
		sessionID: sessionID,
		path:      transferPath,
		direction: direction,
		ctx:       ctx,
		cancel:    cancel,
		startedAt: time.Now(),
	}
	m.bindTransferSession(job)
	m.transferMu.Lock()
	if m.transfers == nil {
		m.transfers = make(map[string]*transferJob)
	}
	m.transfers[job.id] = job
	m.transferMu.Unlock()
	m.emitTransfer(job, "started", 0, 0, nil)
	return job
}

func (m *Manager) bindTransferSession(job *transferJob) {
	if provider, ok := m.sessions.(sshSessionInfoProvider); ok {
		if info, err := provider.Get(job.sessionID); err == nil {
			job.runtimeID = info.RuntimeID
			job.profileID = info.ProfileID
			job.endpointID = info.EndpointID
			job.host = info.Host
			job.port = info.Port
			job.username = info.Username
			job.generation = info.Generation
		}
	}
}

// setTransferPaths publishes the paths used by a transfer. It is separate
// from beginTransfer to preserve the small internal API used by older callers
// and tests. Terminal events include these fields for retry support.
func (m *Manager) setTransferPaths(job *transferJob, sourcePath, targetPath string, overwrite bool) {
	if job == nil {
		return
	}
	job.metricsMu.Lock()
	job.sourcePath = sourcePath
	job.targetPath = targetPath
	job.overwrite = overwrite
	job.metricsMu.Unlock()
}

func (m *Manager) setTransferRetryable(job *transferJob, retryable bool) {
	if job == nil {
		return
	}
	job.metricsMu.Lock()
	job.retryable = retryable
	job.metricsMu.Unlock()
}

// claimPart publishes the temp file a job is about to write, so part cleanup in
// a concurrent transfer treats it as live rather than abandoned. Call it before
// opening the file: the window between opening and claiming is exactly the race
// this closes.
func (m *Manager) claimPart(job *transferJob, partPath string) error {
	key, err := transferPartKey(partPath, job.direction)
	if err != nil {
		return err
	}
	m.transferMu.Lock()
	defer m.transferMu.Unlock()
	if m.partCleanups[key] {
		return errTransferPartBusy
	}
	for _, other := range m.transfers {
		if other == job || other.partKey != key || other.direction != job.direction {
			continue
		}
		if job.direction == "download" || other.remoteIdentity() == job.remoteIdentity() {
			return errTransferPartBusy
		}
	}
	job.partPath = partPath
	job.partKey = key
	return nil
}

var errDestinationBusy = errors.New("another transfer is updating this destination")

// Remote saves, copies and archive creation have no transfer job of their own.
// Bind the same endpoint identity used by concurrent uploads to this server.
func (m *Manager) claimRemotePromotion(sessionID, destination string) (func(), error) {
	job := &transferJob{sessionID: sessionID, direction: "upload"}
	m.bindTransferSession(job)
	return m.claimPromotion(job, destination)
}

// Different sources have different partial files. Two windows can therefore
// finish staging independently, but only one may check and replace a given
// destination at a time. Archive merges use the same claim as uploads.
func (m *Manager) claimPromotion(job *transferJob, destination string) (func(), error) {
	key, err := transferPartKey(destination, job.direction)
	if err != nil {
		return nil, err
	}
	if job.direction == "upload" {
		key += "\x00" + job.remoteIdentity()
	}
	if _, busy := m.promotions.LoadOrStore(key, struct{}{}); busy {
		return nil, errDestinationBusy
	}
	return func() { m.promotions.Delete(key) }, nil
}

// partsInUse is the set of temp files live transfers are writing. Callers use it
// to exempt those paths from cleanup.
func (m *Manager) partsInUse() map[string]bool {
	m.transferMu.Lock()
	defer m.transferMu.Unlock()
	inUse := make(map[string]bool, len(m.transfers))
	for _, job := range m.transfers {
		if job.partPath != "" {
			inUse[job.partPath] = true
		}
	}
	return inUse
}

func (m *Manager) emitTransfer(job *transferJob, status string, done, total int64, err error) {
	m.emitTransferWithFields(job, status, done, total, err, nil)
}

func (m *Manager) emitTransferWithFields(job *transferJob, status string, done, total int64, err error, extra map[string]any) {
	sequence, accepted := job.claimEvent(status)
	if !accepted {
		return
	}
	// Compute metrics before building the event, but release the mutex before
	// invoking the caller's event bridge. The bridge may synchronously inspect
	// or control transfers and must never deadlock on this lock.
	now := time.Now()
	actualPaused := job.isPaused()
	// A read/write that was already in flight when PauseTransfer was called can
	// report one final progress tick. Treat that tick as paused so it cannot
	// make the UI flicker back to “active” or contaminate the speed sample.
	if actualPaused && status == "progress" {
		status = "paused"
	}
	job.metricsMu.Lock()
	if job.startedAt.IsZero() {
		job.startedAt = now
	}
	if status == "paused" || actualPaused {
		if job.pausedAt.IsZero() {
			job.pausedAt = now
		}
	} else if !job.pausedAt.IsZero() {
		job.pausedDuration += now.Sub(job.pausedAt)
		job.pausedAt = time.Time{}
	}
	if done > job.lastSampleDone && !job.lastSampleAt.IsZero() && job.pausedAt.IsZero() {
		elapsed := now.Sub(job.lastSampleAt).Seconds()
		if elapsed > 0 {
			instant := float64(done-job.lastSampleDone) / elapsed
			if job.speed <= 0 {
				job.speed = instant
			} else {
				// Smooth bursty SFTP packets while still reacting quickly to a
				// genuinely changed connection speed.
				job.speed = job.speed*0.75 + instant*0.25
			}
		}
	}
	if status != "paused" && !actualPaused {
		job.lastSampleAt = now
		job.lastSampleDone = done
	}
	job.lastDone = done
	job.lastTotal = total
	activeElapsed := now.Sub(job.startedAt) - job.pausedDuration
	if !job.pausedAt.IsZero() {
		activeElapsed -= now.Sub(job.pausedAt)
	}
	activeDone := done - job.rateBaseDone
	if job.speed <= 0 && activeElapsed.Seconds() > 0 && activeDone > 0 {
		job.speed = float64(activeDone) / activeElapsed.Seconds()
	}
	speed := job.speed
	eta := float64(0)
	if speed > 0 && total > done {
		eta = float64(total-done) / speed
	}
	sourcePath, targetPath, overwrite, retryable := job.sourcePath, job.targetPath, job.overwrite, job.retryable
	if errors.Is(err, ErrOverwriteRequired) || errors.Is(err, errRetrySourceChanged) {
		// Resolve a conflict in the original dialog, or select the new source
		// in the file browser instead of retrying this secondary failure.
		retryable = false
	}
	job.metricsMu.Unlock()
	event := map[string]any{
		"jobId":      job.id,
		"sessionId":  job.sessionID,
		"runtimeId":  job.runtimeID,
		"profileId":  job.profileID,
		"endpointId": job.endpointID,
		"host":       job.host,
		"port":       job.port,
		"username":   job.username,
		"generation": job.generation,
		"sequence":   sequence,
		"path":       job.path,
		"done":       done,
		"total":      total,
		"direction":  job.direction,
		"status":     status,
		"sourcePath": sourcePath,
		"targetPath": targetPath,
		"overwrite":  overwrite,
		"retryable":  retryable,
		"speed":      speed,
		"eta":        eta,
	}
	if status == "paused" || actualPaused {
		event["paused"] = true
	} else {
		event["paused"] = false
	}
	if status == "succeeded" || status == "failed" || status == "cancelled" {
		// Keep finished for compatibility with older frontend builds while the
		// richer status field carries the actual terminal outcome.
		event["finished"] = true
		if retryable && status != "succeeded" {
			event["sourceVersion"] = job.sourceVersion
			event["sourceSHA256"] = job.sourceSHA256
		}
	}
	if err != nil {
		event["error"] = err.Error()
	}
	for key, value := range extra {
		event[key] = value
	}
	if m.journal.record(job, sequence, event) && m.emit != nil {
		m.emit("sftp:progress", event)
	}
}

func isTerminalTransferStatus(status string) bool {
	return status == "succeeded" || status == "failed" || status == "cancelled"
}

func (j *transferJob) claimEvent(status string) (uint64, bool) {
	j.lifecycleMu.Lock()
	defer j.lifecycleMu.Unlock()
	if j.terminal {
		return 0, false
	}
	if isTerminalTransferStatus(status) {
		j.terminal = true
	}
	j.sequence++
	return j.sequence, true
}

func (j *transferJob) isTerminal() bool {
	j.lifecycleMu.Lock()
	terminal := j.terminal
	j.lifecycleMu.Unlock()
	return terminal
}

// isPaused reads the pause gate without exposing its channel to callers.
func (j *transferJob) isPaused() bool {
	j.pauseMu.Lock()
	paused := j.paused
	j.pauseMu.Unlock()
	return paused
}

// observeProgress records the latest byte counts without emitting an event.
// PauseTransfer reports these numbers, so they have to track the copy loop
// rather than the throttled event stream: otherwise a transfer paused before
// its first emitted progress event reports 0 of an unknown total.
func (j *transferJob) observeProgress(done, total int64) {
	j.metricsMu.Lock()
	if done > j.lastDone {
		j.lastDone = done
	}
	if total > j.lastTotal {
		j.lastTotal = total
	}
	j.metricsMu.Unlock()
}

func (j *transferJob) pause() bool {
	j.pauseMu.Lock()
	defer j.pauseMu.Unlock()
	// finishTransfer cancels the context before removing the job from the map.
	// Rejecting that narrow terminal window prevents a late Pause call from
	// emitting a stale paused event after completion has already begun.
	if j.paused || j.cancelled.Load() || j.ctx.Err() != nil || j.isTerminal() {
		return false
	}
	j.paused = true
	j.resumeCh = make(chan struct{})
	return true
}

func (j *transferJob) resume() bool {
	j.pauseMu.Lock()
	defer j.pauseMu.Unlock()
	if !j.paused || j.isTerminal() {
		return false
	}
	j.paused = false
	if j.resumeCh != nil {
		close(j.resumeCh)
		j.resumeCh = nil
	}
	return true
}

// waitIfPaused is deliberately context-aware: cancellation must still abort a
// paused transfer immediately, without requiring the user to press Resume.
func (j *transferJob) waitIfPaused() error {
	return j.waitIfPausedContext(j.ctx)
}

func (j *transferJob) waitIfPausedContext(ctx context.Context) error {
	if err := checkTransferContext(ctx); err != nil {
		return err
	}
	if err := checkTransferContext(j.ctx); err != nil {
		return err
	}
	j.pauseMu.Lock()
	if !j.paused {
		j.pauseMu.Unlock()
		return nil
	}
	ch := j.resumeCh
	j.pauseMu.Unlock()
	select {
	case <-ch:
		return checkTransferContext(j.ctx)
	case <-j.ctx.Done():
		return j.ctx.Err()
	case <-ctx.Done():
		return ctx.Err()
	}
}

// emitResumed announces that a transfer is continuing from a partial file
// rather than starting over. It is a distinct status so the UI can say
// "resuming at 40%" instead of appearing to have lost the earlier progress.
func (m *Manager) emitResumed(job *transferJob, offset, total int64) {
	now := time.Now()
	job.metricsMu.Lock()
	job.startedAt = now
	job.lastSampleAt = now
	job.lastSampleDone = offset
	job.rateBaseDone = offset
	job.speed = 0
	job.pausedAt = time.Time{}
	job.pausedDuration = 0
	job.lastDone = offset
	job.lastTotal = total
	job.metricsMu.Unlock()
	m.emitTransferWithFields(job, "resumed", offset, total, nil, map[string]any{"resumedAt": offset})
}

func (m *Manager) finishTransfer(job *transferJob, err error, done, total int64) {
	job.once.Do(func() {
		job.cancel()
		// Unblock a job that is paused while its terminal event is being emitted.
		job.resume()
		job.interruptMu.Lock()
		job.interrupt = nil
		job.interruptMu.Unlock()

		status := "succeeded"
		if err != nil {
			if job.cancelled.Load() || errors.Is(err, context.Canceled) {
				status = "cancelled"
			} else {
				status = "failed"
			}
		}
		m.transferMu.Lock()
		delete(m.transfers, job.id)
		m.transferMu.Unlock()
		m.emitTransfer(job, status, done, total, err)
	})
}

// PauseTransfer pauses an active transfer at a safe I/O boundary. The partial
// file and SFTP client remain intact, so resuming does not reconnect or lose
// already-copied bytes. It returns false for unknown or terminal jobs.
func (m *Manager) PauseTransfer(jobID string) bool {
	m.transferMu.Lock()
	job, ok := m.transfers[jobID]
	m.transferMu.Unlock()
	if !ok || !job.pause() {
		return false
	}
	job.metricsMu.Lock()
	done, total := job.lastDone, job.lastTotal
	job.metricsMu.Unlock()
	m.emitTransfer(job, "paused", done, total, nil)
	return true
}

// ResumeTransfer resumes a paused active transfer. A progress event follows
// immediately so a background transfer center can update without polling.
func (m *Manager) ResumeTransfer(jobID string) bool {
	m.transferMu.Lock()
	job, ok := m.transfers[jobID]
	m.transferMu.Unlock()
	if !ok || !job.resume() {
		return false
	}
	job.metricsMu.Lock()
	done, total := job.lastDone, job.lastTotal
	job.metricsMu.Unlock()
	m.emitTransfer(job, "progress", done, total, nil)
	return true
}

// CancelTransfer requests cancellation of an active job. Closing the current
// file handles unblocks most pending SFTP reads/writes; the context check in
// the copy pipeline covers the normal path without tearing down the shared
// cached SFTP client or disrupting unrelated transfers.
func (m *Manager) CancelTransfer(jobID string) bool {
	m.transferMu.Lock()
	job, ok := m.transfers[jobID]
	if ok {
		job.cancelled.Store(true)
		job.cancel()
	}
	m.transferMu.Unlock()
	if !ok {
		return false
	}
	job.resume()
	job.interruptMu.Lock()
	interrupt := job.interrupt
	job.interruptMu.Unlock()
	if interrupt != nil {
		interrupt()
	}
	return true
}

// setInterrupt installs the operation that can unblock the job's current copy
// call. The returned cleanup only clears the same generation, so a completed
// file in a folder transfer cannot erase the next file's interrupt handler.
func (j *transferJob) setInterrupt(interrupt func()) func() {
	j.interruptMu.Lock()
	j.interruptID++
	id := j.interruptID
	j.interrupt = interrupt
	alreadyCancelled := j.cancelled.Load()
	j.interruptMu.Unlock()
	if alreadyCancelled && interrupt != nil {
		interrupt()
	}
	return func() {
		j.interruptMu.Lock()
		if j.interruptID == id {
			j.interrupt = nil
		}
		j.interruptMu.Unlock()
	}
}

func checkTransferContext(ctx context.Context) error {
	if ctx == nil {
		return nil
	}
	select {
	case <-ctx.Done():
		return context.Canceled
	default:
		return nil
	}
}
