package app

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"gxShell/backend/i18n"
	"gxShell/backend/runbook"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
	runtime "gxShell/internal/desktop"
)

// The webview selects a line in a versioned manual. It cannot supply shell
// text, override the classification or turn a previous approval into trust.
type RunbookRequest struct {
	Source       runbook.Source           `json:"source"`
	StartLine    int                      `json:"startLine"`
	SessionID    string                   `json:"sessionId"`
	Target       sshmanager.CommandTarget `json:"target"`
	Mode         string                   `json:"mode"`
	InspectionID string                   `json:"inspectionId,omitempty"`
}

type RunbookResult struct {
	Entry      types.ChangeAuditEntry `json:"entry"`
	Output     string                 `json:"output"`
	Truncated  bool                   `json:"truncated"`
	AuditSaved bool                   `json:"auditSaved"`
}

func (a *App) resolveRunbookStep(req RunbookRequest) (runbook.Step, types.SessionInfo, error) {
	var none types.SessionInfo
	doc, err := a.ReadRunbookDocument(req.Source, req.StartLine)
	if err != nil {
		return runbook.Step{}, none, err
	}
	idx := slices.IndexFunc(doc.Steps, func(step runbook.Step) bool { return step.StartLine == req.StartLine })
	if idx < 0 {
		return runbook.Step{}, none, runbook.ErrChanged
	}
	if req.InspectionID != "" {
		run, err := a.GetAiInspection(req.InspectionID)
		if err != nil || run.SessionID != req.SessionID || run.SessionGeneration != 0 && run.SessionGeneration != req.Target.Generation {
			return runbook.Step{}, none, errCommandTargetChanged
		}
	}
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	info, err := a.checkedCommandSession(req.SessionID, req.Target)
	if err != nil || info.AttachedKind != "" || strings.HasPrefix(req.SessionID, "exec-") {
		return runbook.Step{}, none, errCommandTargetChanged
	}
	if info.CliMode == "raw-cli" {
		return runbook.Step{}, none, errors.New("GX_RUNBOOK_RAW_CLI")
	}
	return doc.Steps[idx], info, nil
}

func (a *App) ExecuteRunbookStep(ctx context.Context, req RunbookRequest) (RunbookResult, error) {
	var result RunbookResult
	if a.ssh == nil || a.store == nil || (req.Mode != "terminal" && req.Mode != "exec") {
		return result, errors.New("invalid runbook request")
	}
	if _, busy := a.runbookActive.LoadOrStore(req.SessionID, true); busy {
		return result, errors.New("GX_RUNBOOK_BUSY")
	}
	defer a.runbookActive.Delete(req.SessionID)
	step, info, err := a.resolveRunbookStep(req)
	if err != nil {
		return result, err
	}
	if block, blocked := checkCommandPreflightBlock(step.Command); blocked {
		return result, fmt.Errorf("GX_RUNBOOK_BLOCKED: %s", block.Reason)
	}

	lang := a.uiLanguage()
	if req.Mode == "terminal" && strings.ContainsRune(step.Command, '\t') {
		return result, errors.New(i18n.Text(lang,
			"步骤中的 Tab 可能触发终端自动补全。请选择「收集退出状态」，通过独立 SSH 通道执行。",
			"Tabs in this step can trigger shell completion. Select “Collect exit status” to use a separate SSH channel."))
	}
	assessment := classifyCommand(step.Command)
	host := inspectionTarget{SessionInfo: info}.label()
	server := host + " · " + info.ID
	if req.Target.Production {
		server = "PROD · " + server
	}
	mode := i18n.Text(lang, "独立 SSH 通道，收集退出状态", "Separate SSH channel, collect exit status")
	if req.Mode == "terminal" {
		mode = i18n.Text(lang, "发送至交互终端，仅确认入队", "Interactive terminal, queue confirmation only")
	}
	summary := fmt.Sprintf("%s · %s · %s %s:%d–%d", mode, step.Name, req.Source.RootID, req.Source.RelPath, step.StartLine, step.EndLine)
	lines := assessment.riskLinesForLanguage(lang)
	approval := cliApprovalPanelRequest{
		Source: "runbook", Server: server, Summary: summary, Critical: assessment.Tier == tierCritical,
		Items: []cliApprovalItem{{ID: "step", Kind: "command", Text: step.Command, RiskTier: assessment.Tier.String(),
			RiskLabel: assessment.Tier.labelForLanguage(lang), RiskLines: lines, Spans: assessment.Spans}},
	}
	// The generic native CLI formatter clips long commands at 800 bytes.
	// Both approval surfaces must present the complete selected step.
	message := strings.Join([]string{server, summary, step.Command,
		assessment.Tier.String() + " · " + assessment.Tier.labelForLanguage(lang), strings.Join(lines, "\n")}, "\n\n")
	if !a.confirmOperation(ctx, i18n.Text(lang, "确认手册步骤", "Confirm runbook step"), message, approval) {
		return result, errors.New("GX_RUNBOOK_DECLINED")
	}

	// Approval may have taken minutes. Neither the selected file nor the live
	// route, production tag or inspection association may have changed.
	if _, _, err := a.resolveRunbookStep(req); err != nil {
		return result, err
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	citation := &types.RunbookAudit{
		RootID: req.Source.RootID, RelPath: req.Source.RelPath, Revision: req.Source.Revision,
		StartLine: step.StartLine, EndLine: step.EndLine, Mode: req.Mode, InspectionID: req.InspectionID,
	}
	entry := types.ChangeAuditEntry{
		ID: types.NewID("aud"), Source: "gui", Operation: "runbook.step", Target: step.Name,
		SessionID: info.ID, HostLabel: host, Runbook: citation,
	}
	started := time.Now()
	if req.Mode == "terminal" {
		err := a.SendCommandToTerminalAt(info.ID, step.Command, req.Target)
		// The final target check can reject a profile change before queueing.
		if errors.Is(err, errCommandTargetChanged) {
			return result, err
		}
		entry.Outcome = "queued"
		if err != nil {
			entry.Outcome = "failed"
			result.Output = err.Error()
		}
	} else {
		// Physical session IDs are never reused on reconnect. Don't hold the
		// profile lock across network I/O and never retry an ambiguous result.
		exec, err := a.ssh.ExecuteCommandResult(ctx, info.ID, step.Command, 30*time.Second, 32*1024)
		entry.Outcome, citation.ExitCode = runbookOutcome(exec, err)
		result.Truncated = exec.Truncated
		result.Output = exec.Output
		if err != nil {
			result.Output = err.Error()
		} else if exec.Error != "" {
			result.Output = strings.TrimSpace(exec.Output + "\n" + exec.Error)
		}
	}
	entry.DurationMs = time.Since(started).Milliseconds()
	result.Entry, err = a.commitAuditEntry(entry)
	// A storage failure must not look like an execution failure and invite
	// a second send. The immediate receipt is still available to the caller.
	result.AuditSaved = err == nil
	if result.Output != "" {
		result.Output = a.redactProfileText(info.ProfileID, result.Output)
	}
	return result, nil
}

func runbookOutcome(result sshmanager.CommandExecutionResult, err error) (string, *int) {
	if sshmanager.IsCommandNotStartedError(err) {
		return "failed", nil
	}
	if !result.RemoteExitObserved || result.TimedOut || err != nil {
		return "unverified", nil
	}
	if result.ExitCode != 0 {
		return "failed", &result.ExitCode
	}
	return "success", &result.ExitCode
}

// A manual review is an annotation on one immutable execution receipt. Keep
// the original order, timestamps, exit status and outcome, even if a human
// subsequently found the desired state was not reached.
func (a *App) ReviewRunbookStep(id, review, note string) (types.ChangeAuditEntry, error) {
	var empty types.ChangeAuditEntry
	note = strings.TrimSpace(note)
	if (review != "verified" && review != "needs_attention") || utf8.RuneCountInString(note) > 500 {
		return empty, errors.New("invalid runbook review")
	}
	a.auditFileMu.Lock()
	defer a.auditFileMu.Unlock()
	idx := slices.IndexFunc(a.auditEntries, func(entry types.ChangeAuditEntry) bool { return entry.ID == id })
	if idx < 0 || a.auditEntries[idx].Runbook == nil || a.auditEntries[idx].Runbook.Review != "" {
		return empty, errors.New("GX_RUNBOOK_REVIEW_CHANGED")
	}
	entries := slices.Clone(a.auditEntries)
	entry := &entries[idx]
	annotation := *entry.Runbook
	annotation.Review, annotation.Note = review, note
	annotation.ReviewedAt = time.Now().UTC().Format(time.RFC3339Nano)
	entry.Runbook = &annotation
	redactAuditEntry(entry)
	if err := replaceAuditFile(a.changeAuditPath(), entries); err != nil {
		return empty, err
	}
	a.auditMu.Lock()
	a.auditEntries = entries
	a.auditMu.Unlock()
	if ctx := a.ctx.Get(); ctx != nil {
		runtime.EventsEmit(ctx, "audit:recorded", *entry)
	}
	return *entry, nil
}
