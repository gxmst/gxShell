package app

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"

	"gxShell/backend/logger"
	"gxShell/backend/types"
	runtime "gxShell/internal/desktop"
)

const (
	changeAuditMaxEntries = 200
	changeAuditTrimAt     = 260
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
		Timestamp:    time.Now().UTC(),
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
	redactAuditEntry(&entry)
	a.auditMu.Lock()
	a.auditEntries = append(a.auditEntries, entry)
	if len(a.auditEntries) > changeAuditMaxEntries {
		drop := len(a.auditEntries) - changeAuditMaxEntries
		trimmed := make([]types.ChangeAuditEntry, changeAuditMaxEntries)
		copy(trimmed, a.auditEntries[drop:])
		a.auditEntries = trimmed
	}
	snapshot := make([]types.ChangeAuditEntry, len(a.auditEntries))
	copy(snapshot, a.auditEntries)
	a.auditMu.Unlock()

	a.persistAuditEntry(entry, len(snapshot))
	if ctx := a.ctx.Get(); ctx != nil {
		runtime.EventsEmit(ctx, "audit:recorded", entry)
	}
}

// The audit timeline has its own persistence and event paths. Mask complete
// fields before limiting their size so a cut cannot split a quoted credential.
func redactAuditEntry(entry *types.ChangeAuditEntry) {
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

func (a *App) persistAuditEntry(entry types.ChangeAuditEntry, _ int) {
	p := a.changeAuditPath()
	if p == "" {
		return
	}
	raw, err := json.Marshal(entry)
	if err != nil {
		return
	}
	a.auditFileMu.Lock()
	defer a.auditFileMu.Unlock()
	_ = os.MkdirAll(filepath.Dir(p), 0700)
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return
	}
	_, _ = f.Write(append(raw, '\n'))
	_ = f.Close()

	// Periodically compact the file so long-lived installs stay small.
	if info, statErr := os.Stat(p); statErr == nil && info.Size() > 256*1024 {
		a.compactAuditFileLocked(p)
	}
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
	a.auditMu.RLock()
	entries := make([]types.ChangeAuditEntry, len(a.auditEntries))
	copy(entries, a.auditEntries)
	a.auditMu.RUnlock()

	var buf strings.Builder
	for _, item := range entries {
		raw, err := json.Marshal(item)
		if err != nil {
			continue
		}
		buf.Write(raw)
		buf.WriteByte('\n')
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, []byte(buf.String()), 0600); err == nil {
		_ = os.Rename(tmp, p)
	}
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
		return
	}
	defer f.Close()

	entries := make([]types.ChangeAuditEntry, 0, changeAuditMaxEntries)
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 16*1024), 256*1024)
	lines := 0
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		lines++
		var item types.ChangeAuditEntry
		if err := json.Unmarshal([]byte(line), &item); err != nil {
			continue
		}
		entries = append(entries, item)
	}
	if len(entries) > changeAuditMaxEntries {
		entries = entries[len(entries)-changeAuditMaxEntries:]
	}
	for i := range entries {
		redactAuditEntry(&entries[i])
	}
	a.auditMu.Lock()
	a.auditEntries = entries
	a.auditMu.Unlock()
	if lines > changeAuditTrimAt {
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
	a.auditMu.Lock()
	a.auditEntries = nil
	a.auditMu.Unlock()
	a.auditFileMu.Lock()
	defer a.auditFileMu.Unlock()
	if p := a.changeAuditPath(); p != "" {
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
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
