package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"gxShell/backend/logger"
	"gxShell/backend/types"
	runtime "gxShell/internal/desktop"
)

const (
	changeAuditMaxEntries = 200
	changeAuditTrimAt     = 260
	changeAuditTrimBytes  = 256 * 1024
	changeAuditFileName   = "change-audit.jsonl"
)

// changeAudit records durable GUI mutation outcomes without making successful,
// low-frequency operations unnecessarily noisy. Success is one completion
// record. Failure or verification failure gets an additional requested record
// carrying the original start time, which preserves intent for incident review.
type changeAudit struct {
	app        *App
	startedAt  time.Time
	fields     logger.LogFields
	backupPath string
}

func (a *App) beginChangeAudit(operation, target, sessionID string, extra logger.LogFields) *changeAudit {
	fields := logger.LogFields{
		"source":    "gui",
		"operation": operation,
		"target":    target,
		"sessionID": sessionID,
	}
	for key, value := range extra {
		fields[key] = value
	}
	return &changeAudit{app: a, startedAt: time.Now(), fields: fields}
}

func (audit *changeAudit) finish(err error, verified bool, verification string) {
	if audit == nil || audit.app == nil {
		return
	}
	fields := cloneLogFields(audit.fields)
	durationMs := time.Since(audit.startedAt).Milliseconds()
	fields["phase"] = "completed"
	fields["durationMs"] = durationMs
	outcome := "success"
	detail := ""
	if err != nil {
		outcome = "failed"
		detail = err.Error()
		fields["error"] = detail
	} else if !verified {
		outcome = "verification_failed"
	}
	fields["outcome"] = outcome
	if verification != "" {
		fields["verification"] = verification
	}
	if audit.app.log != nil {
		if outcome != "success" {
			requested := cloneLogFields(audit.fields)
			requested["phase"] = "requested"
			requested["startedAt"] = audit.startedAt.UTC().Format(time.RFC3339Nano)
			audit.app.log.InfoFields("GUI change requested", requested)
			audit.app.log.ErrorFields("GUI change did not verify", fields)
		} else {
			audit.app.log.InfoFields("GUI change completed", fields)
		}
	}

	source, _ := audit.fields["source"].(string)
	operation, _ := audit.fields["operation"].(string)
	target, _ := audit.fields["target"].(string)
	sessionID, _ := audit.fields["sessionID"].(string)
	audit.app.recordAuditEntry(source, operation, target, sessionID, outcome, verification, durationMs, detail, audit.backupPath)
}

func (a *App) changeAuditPath() string {
	if a == nil || a.store == nil {
		return ""
	}
	dir := strings.TrimSpace(a.store.DataDir())
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, changeAuditFileName)
}

func (a *App) resolveAuditHostLabel(sessionID string) string {
	if sessionID == "" || a == nil || a.ssh == nil {
		return ""
	}
	if info, err := a.ssh.Get(sessionID); err == nil && strings.TrimSpace(info.Name) != "" {
		return info.Name
	}
	return ""
}

func (a *App) recordAuditEntry(source, operation, target, sessionID, outcome, verification string, durationMs int64, detail, backupPath string) {
	if a == nil {
		return
	}
	entry := types.ChangeAuditEntry{
		ID:           types.NewID("aud"),
		Source:       source,
		Operation:    operation,
		Target:       target,
		SessionID:    sessionID,
		HostLabel:    a.resolveAuditHostLabel(sessionID),
		Outcome:      outcome,
		Verification: verification,
		DurationMs:   durationMs,
		Detail:       detail,
		BackupPath:   backupPath,
	}
	_, _ = a.commitAuditEntry(entry)
}

func (a *App) commitAuditEntry(entry types.ChangeAuditEntry) (types.ChangeAuditEntry, error) {
	redactAuditEntry(&entry)

	// All writers take auditFileMu before publishing to memory. A compaction
	// can then only see entries whose append has already completed.
	a.auditFileMu.Lock()
	defer a.auditFileMu.Unlock()
	entry.Timestamp = time.Now().UTC()
	path := a.changeAuditPath()
	compact, err := appendAuditEntry(path, entry)
	if err != nil {
		a.logAuditError("append", err)
		return entry, err
	}
	a.auditMu.Lock()
	a.auditEntries = append(a.auditEntries, entry)
	if len(a.auditEntries) > changeAuditMaxEntries {
		a.auditEntries = a.auditEntries[len(a.auditEntries)-changeAuditMaxEntries:]
	}
	a.auditMu.Unlock()

	if compact {
		a.compactAuditFileLocked(path)
	}
	if ctx := a.ctx.Get(); ctx != nil {
		runtime.EventsEmit(ctx, "audit:recorded", entry)
	}
	return entry, nil
}

// The audit timeline has its own persistence and event paths. Mask complete
// fields before limiting their size so a cut cannot split a quoted credential.
func redactAuditEntry(entry *types.ChangeAuditEntry) {
	if entry.Runbook != nil {
		entry.Runbook.RelPath = logger.RedactKnownSecrets(entry.Runbook.RelPath, nil)
		entry.Runbook.Note = logger.RedactKnownSecrets(entry.Runbook.Note, nil)
	}
	entry.Target = logger.RedactKnownSecrets(entry.Target, nil)
	entry.Detail = logger.RedactKnownSecrets(entry.Detail, nil)
	entry.HostLabel = logger.RedactKnownSecrets(entry.HostLabel, nil)
	entry.Verification = logger.RedactKnownSecrets(entry.Verification, nil)
	if len(entry.Detail) > 600 {
		entry.Detail = strings.ToValidUTF8(entry.Detail[:600], "")
	}
	if len(entry.Target) > 400 {
		entry.Target = strings.ToValidUTF8(entry.Target[:400], "")
	}
}

func (a *App) logAuditError(action string, err error) {
	if a.log != nil {
		a.log.ErrorFields("Change audit persistence failed", logger.LogFields{"action": action, "error": err.Error()})
	}
}

// appendAuditEntry returns whether the committed file needs compaction.
func appendAuditEntry(p string, entry types.ChangeAuditEntry) (bool, error) {
	if p == "" {
		return false, nil
	}
	raw, err := json.Marshal(entry)
	if err != nil {
		return false, err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		return false, err
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_RDWR, 0600)
	if err != nil {
		return false, err
	}
	info, err := f.Stat()
	if err != nil {
		return false, errors.Join(err, f.Close())
	}
	// A legacy file or interrupted write may lack its final newline.
	if info.Size() > 0 {
		var last [1]byte
		if _, err := f.ReadAt(last[:], info.Size()-1); err != nil {
			return false, errors.Join(err, f.Close())
		}
		if last[0] != '\n' {
			raw = append([]byte{'\n'}, raw...)
		}
	}
	n, err := f.Write(append(raw, '\n'))
	if err == nil {
		err = f.Sync()
	}
	if err != nil {
		return false, errors.Join(err, f.Truncate(info.Size()), f.Close())
	}
	return info.Size()+int64(n) > changeAuditTrimBytes, f.Close()
}

func (a *App) compactAuditFile() {
	p := a.changeAuditPath()
	if p == "" {
		return
	}
	a.auditFileMu.Lock()
	defer a.auditFileMu.Unlock()
	a.compactAuditFileLocked(p)
}

func (a *App) compactAuditFileLocked(p string) {
	// auditFileMu excludes every mutation, so readers can keep using the
	// published list while the replacement is prepared.
	if err := replaceAuditFile(p, a.auditEntries); err != nil {
		a.logAuditError("compact", err)
	}
}

func replaceAuditFile(p string, entries []types.ChangeAuditEntry) error {
	var buf bytes.Buffer
	encoder := json.NewEncoder(&buf)
	for _, item := range entries {
		if err := encoder.Encode(item); err != nil {
			return err
		}
	}
	tmp, err := os.CreateTemp(filepath.Dir(p), ".change-audit-*.tmp")
	if err != nil {
		return err
	}
	if _, err = tmp.Write(buf.Bytes()); err == nil {
		err = tmp.Sync()
	}
	if err = errors.Join(err, tmp.Close()); err == nil {
		err = os.Rename(tmp.Name(), p)
	}
	if err != nil {
		_ = os.Remove(tmp.Name())
	}
	return err
}

func (a *App) loadChangeAudit() {
	p := a.changeAuditPath()
	if p == "" {
		return
	}
	a.auditFileMu.Lock()
	defer a.auditFileMu.Unlock()
	f, err := os.Open(p)
	if err != nil {
		if !os.IsNotExist(err) {
			a.logAuditError("open", err)
		}
		return
	}

	entries := make([]types.ChangeAuditEntry, 0, changeAuditMaxEntries)
	seen := make(map[string]bool)
	duplicates := false
	reader := bufio.NewReader(f)
	for err == nil {
		var line []byte
		line, err = reader.ReadBytes('\n')
		var item types.ChangeAuditEntry
		if json.Unmarshal(line, &item) != nil {
			continue
		}
		// Old compactions could include a pending append. Keep the original
		// position, and preserve distinct historical records that lack IDs.
		if item.ID != "" {
			if seen[item.ID] {
				duplicates = true
				continue
			}
			seen[item.ID] = true
		}
		entries = append(entries, item)
	}
	_ = f.Close()
	if !errors.Is(err, io.EOF) {
		a.logAuditError("read", err)
		return
	}
	compact := duplicates || len(entries) > changeAuditTrimAt
	if len(entries) > changeAuditMaxEntries {
		entries = slices.Clone(entries[len(entries)-changeAuditMaxEntries:])
	}
	for i := range entries {
		redactAuditEntry(&entries[i])
	}
	a.auditMu.Lock()
	a.auditEntries = entries
	a.auditMu.Unlock()
	if compact {
		a.compactAuditFileLocked(p)
	}
}

// ListChangeAudit returns the most recent change audit entries, newest first.
func (a *App) ListChangeAudit(limit int) []types.ChangeAuditEntry {
	if limit <= 0 || limit > changeAuditMaxEntries {
		limit = changeAuditMaxEntries
	}
	a.auditMu.RLock()
	total := len(a.auditEntries)
	if total == 0 {
		a.auditMu.RUnlock()
		return []types.ChangeAuditEntry{}
	}
	if limit > total {
		limit = total
	}
	out := make([]types.ChangeAuditEntry, limit)
	for i := 0; i < limit; i++ {
		out[i] = a.auditEntries[total-1-i]
	}
	a.auditMu.RUnlock()
	return out
}

// ClearChangeAudit clears the in-memory and persisted change audit timeline.
func (a *App) ClearChangeAudit() error {
	a.auditFileMu.Lock()
	defer a.auditFileMu.Unlock()
	if p := a.changeAuditPath(); p != "" {
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	a.auditMu.Lock()
	a.auditEntries = nil
	a.auditMu.Unlock()
	return nil
}

func cloneLogFields(fields logger.LogFields) logger.LogFields {
	cloned := make(logger.LogFields, len(fields))
	for key, value := range fields {
		cloned[key] = value
	}
	return cloned
}

func (a *App) auditSimpleGUIChange(operation, target, sessionID string, extra logger.LogFields, change func() error) error {
	audit := a.beginChangeAudit(operation, target, sessionID, extra)
	err := change()
	audit.finish(err, err == nil, "")
	return err
}
