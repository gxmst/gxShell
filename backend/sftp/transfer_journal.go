package sftpmanager

import (
	"slices"
	"sync"
	"time"
)

// The latest event for each live job and the last 50 outcomes outlive all views.
// Published events are immutable after record returns.
type transferJournal struct {
	mu       sync.Mutex
	revision uint64
	active   map[string]map[string]any
	history  []map[string]any // oldest first
}

type TransferSnapshot struct {
	Revision           uint64           `json:"revision"`
	Events             []map[string]any `json:"events"`
	SpeedLimit         int64            `json:"speedLimit"`
	SpeedLimitRevision uint64           `json:"speedLimitRevision"`
}

func (j *transferJournal) record(job *transferJob, sequence uint64, event map[string]any) bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	if sequence <= job.publishedSequence {
		return false
	}
	job.publishedSequence = sequence
	j.revision++
	event["revision"] = j.revision
	if prev := j.active[job.id]; prev != nil && event["resumedAt"] == nil && prev["resumedAt"] != nil {
		event["resumedAt"] = prev["resumedAt"]
	}
	if event["finished"] == true {
		delete(j.active, job.id)
		event["finishedAt"] = time.Now().UnixMilli()
		j.history = append(j.history, event)
		if len(j.history) > 50 {
			j.history = slices.Delete(j.history, 0, 1)
		}
	} else {
		if j.active == nil {
			j.active = make(map[string]map[string]any)
		}
		j.active[job.id] = event
	}
	return true
}

func (m *Manager) TransferSnapshot() TransferSnapshot {
	j := &m.journal
	j.mu.Lock()
	defer j.mu.Unlock()
	events := make([]map[string]any, 0, len(j.history)+len(j.active))
	events = append(events, j.history...)
	for _, event := range j.active {
		events = append(events, event)
	}
	limit, revision := m.bandwidth.state()
	return TransferSnapshot{Revision: j.revision, Events: events, SpeedLimit: limit, SpeedLimitRevision: revision}
}

func (m *Manager) ClearTransferHistory(sessionID string) {
	m.clearTransferHistory(sessionID, "", nil)
}

// ClearTransferHistoryIfCurrent compares the confirmed rows in newest-first
// order. Progress events and completions in other sessions need not invalidate
// a confirmation unless they evict one of the rows the user reviewed.
func (m *Manager) ClearTransferHistoryIfCurrent(sessionID, runtimeID string, revisions []uint64) bool {
	if len(revisions) == 0 || (sessionID == "" && runtimeID != "") {
		return false
	}
	return m.clearTransferHistory(sessionID, runtimeID, revisions)
}

func (m *Manager) clearTransferHistory(sessionID, runtimeID string, revisions []uint64) bool {
	j := &m.journal
	j.mu.Lock()
	inScope := func(event map[string]any) bool {
		// The physical session changes on reconnect. A runtime identifies one
		// terminal instance, even when several terminals share a profile.
		return sessionID == "" || event["sessionId"] == sessionID ||
			(runtimeID != "" && event["runtimeId"] == runtimeID)
	}
	if revisions != nil {
		current := make([]uint64, 0, len(j.history))
		for _, event := range slices.Backward(j.history) {
			if inScope(event) {
				current = append(current, event["revision"].(uint64))
			}
		}
		if !slices.Equal(current, revisions) {
			j.mu.Unlock()
			return false
		}
	}
	j.history = slices.DeleteFunc(j.history, inScope)
	j.revision++
	revision := j.revision
	j.mu.Unlock()
	if m.emit != nil {
		m.emit("sftp:history-cleared", map[string]any{"sessionId": sessionID, "runtimeId": runtimeID, "revision": revision})
	}
	return true
}
