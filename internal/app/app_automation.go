package app

import (
	"fmt"
	"strings"
	"time"

	"gxShell/backend/logger"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"

	runtime "gxShell/internal/desktop"
)

const (
	terminalAutomationEchoLimit     = 256 * 1024
	terminalAutomationEnvelopeLimit = 512
	terminalAutomationEnvelopeTTL   = 6 * time.Hour
)

type terminalAutomationBatch struct {
	BatchID   string `json:"batchId,omitempty"`
	BatchSize int    `json:"batchSize,omitempty"`
}

type terminalAutomationEnvelope struct {
	terminalAutomationBatch
	SessionID  string
	RuntimeID  string
	Generation uint64
	Command    string
	CreatedAt  time.Time
}

// terminalAutomationEvent mirrors commands executed through a separate SSH
// exec channel into the visible terminal display. It is deliberately a UI
// event: it never writes the command back into the interactive remote shell.
type terminalAutomationEvent struct {
	terminalAutomationBatch
	SessionID  string `json:"sessionId"`
	RuntimeID  string `json:"runtimeId,omitempty"`
	Generation uint64 `json:"generation,omitempty"`
	ActivityID string `json:"activityId"`
	Source     string `json:"source"`
	Phase      string `json:"phase"`
	Tool       string `json:"tool,omitempty"`
	Command    string `json:"command,omitempty"`
	Output     string `json:"output,omitempty"`
	Error      string `json:"error,omitempty"`
	ExitCode   int    `json:"exitCode,omitempty"`
	DurationMs int64  `json:"durationMs,omitempty"`
	Truncated  bool   `json:"truncated,omitempty"`
	RiskTier   string `json:"riskTier,omitempty"`
	RiskLabel  string `json:"riskLabel,omitempty"`
	Approval   string `json:"approval,omitempty"`
	// runtimePinned prevents a completion event whose session has disappeared
	// from being rebound to a newer transport generation by the best-effort
	// fallback in emitTerminalAutomation.
	runtimePinned bool
}

func (a *App) emitTerminalAutomation(event terminalAutomationEvent) {
	if event.SessionID == "" || event.ActivityID == "" {
		return
	}
	// Direct callers still get a best-effort envelope. The normal lifecycle
	// resolves and caches at begin time, because the session may be gone by the
	// time its completed/failed event is emitted.
	if event.RuntimeID == "" {
		if !event.runtimePinned {
			event.RuntimeID, event.Generation, _ = a.resolveTerminalAutomationRuntime(event.SessionID)
		}
	}
	if a.automationEventFn != nil {
		a.automationEventFn(event)
		return
	}
	if ctx := a.ctx.Get(); ctx != nil {
		runtime.EventsEmit(ctx, "terminal:automation", event)
	}
}

func (a *App) resolveTerminalAutomationRuntime(sessionID string) (string, uint64, bool) {
	if sessionID == "" {
		return "", 0, false
	}
	if a.automationRuntimeFn != nil {
		return a.automationRuntimeFn(sessionID)
	}
	if a.ssh == nil {
		return "", 0, false
	}
	info, err := a.ssh.Get(sessionID)
	if err != nil || info.RuntimeID == "" || info.Generation == 0 {
		return "", 0, false
	}
	return info.RuntimeID, info.Generation, true
}

func (a *App) rememberTerminalAutomationEnvelope(activityID string, envelope terminalAutomationEnvelope) {
	if activityID == "" {
		return
	}
	now := time.Now()
	envelope.CreatedAt = now
	a.automationMu.Lock()
	defer a.automationMu.Unlock()
	if a.automationEnvelopes == nil {
		a.automationEnvelopes = make(map[string]terminalAutomationEnvelope)
	}
	for id, item := range a.automationEnvelopes {
		if now.Sub(item.CreatedAt) > terminalAutomationEnvelopeTTL {
			delete(a.automationEnvelopes, id)
		}
	}
	for len(a.automationEnvelopes) >= terminalAutomationEnvelopeLimit {
		oldestID := ""
		var oldest time.Time
		for id, item := range a.automationEnvelopes {
			if oldestID == "" || item.CreatedAt.Before(oldest) {
				oldestID = id
				oldest = item.CreatedAt
			}
		}
		if oldestID == "" {
			break
		}
		delete(a.automationEnvelopes, oldestID)
	}
	a.automationEnvelopes[activityID] = envelope
}

func (a *App) takeTerminalAutomationEnvelope(activityID string) (terminalAutomationEnvelope, bool) {
	if activityID == "" {
		return terminalAutomationEnvelope{}, false
	}
	now := time.Now()
	a.automationMu.Lock()
	defer a.automationMu.Unlock()
	envelope, ok := a.automationEnvelopes[activityID]
	delete(a.automationEnvelopes, activityID)
	if !ok || now.Sub(envelope.CreatedAt) > terminalAutomationEnvelopeTTL {
		return terminalAutomationEnvelope{}, false
	}
	return envelope, true
}

func (a *App) beginTerminalAutomation(sessionID, source, tool, command string) string {
	return a.beginTerminalAutomationDetails(terminalAutomationEvent{
		SessionID: sessionID, Source: source, Tool: tool, Command: command,
	})
}

func (a *App) beginTerminalAutomationWithRisk(sessionID, source, tool, command string, assessment riskAssessment, approval string) string {
	return a.beginTerminalAutomationDetails(terminalAutomationEvent{
		SessionID: sessionID, Source: source, Tool: tool, Command: logger.RedactKnownSecrets(command, nil),
		RiskTier: assessment.Tier.String(), RiskLabel: assessment.Tier.Label(), Approval: approval,
	})
}

func (a *App) beginTerminalAutomationDetails(event terminalAutomationEvent) string {
	event.ActivityID = types.NewID(event.Source)
	event.Phase = "started"
	event.RuntimeID, event.Generation, _ = a.resolveTerminalAutomationRuntime(event.SessionID)
	event.runtimePinned = true
	a.rememberTerminalAutomationEnvelope(event.ActivityID, terminalAutomationEnvelope{
		terminalAutomationBatch: event.terminalAutomationBatch,
		SessionID:               event.SessionID, RuntimeID: event.RuntimeID, Generation: event.Generation, Command: event.Command,
	})
	a.emitTerminalAutomation(event)
	return event.ActivityID
}

func (a *App) finishTerminalAutomation(sessionID, activityID, source, tool, output, errorText string, result sshmanager.CommandExecutionResult) {
	a.finishTerminalAutomationDetails(terminalAutomationEvent{
		SessionID: sessionID, ActivityID: activityID, Source: source, Tool: tool, Output: output, Error: errorText,
	}, result)
}

func (a *App) finishTerminalAutomationDetails(event terminalAutomationEvent, result sshmanager.CommandExecutionResult) {
	var echoTruncated bool
	event.Output, echoTruncated = limitTerminalAutomationOutput(event.Output)
	event.DurationMs = result.Duration.Milliseconds()
	event.Truncated = result.Truncated || echoTruncated
	envelope, pinned := a.takeTerminalAutomationEnvelope(event.ActivityID)
	if pinned {
		event.runtimePinned = true
		event.terminalAutomationBatch = envelope.terminalAutomationBatch
		event.RuntimeID = envelope.RuntimeID
		event.Generation = envelope.Generation
		event.Command = envelope.Command
		if envelope.SessionID != "" {
			event.SessionID = envelope.SessionID
		}
	}
	// A cancelled command never reached the server. As with a declined tool,
	// the UI needs its outcome but there is no remote execution to audit.
	if event.Phase == "cancelled" {
		a.emitTerminalAutomation(event)
		return
	}
	outcome := "success"
	switch {
	case event.Phase == "unverified":
		outcome = "verification_failed"
	case event.Error != "" || result.ExitCode != 0 || result.TimedOut:
		event.Phase, outcome = "failed", "failed"
		event.ExitCode = result.ExitCode
	case !result.RemoteExitObserved:
		event.Phase, outcome = "unverified", "verification_failed"
	default:
		event.Phase = "completed"
	}
	auditTarget := event.Command
	if strings.TrimSpace(auditTarget) == "" {
		auditTarget = event.Tool
	}
	a.recordAuditEntry(event.Source, event.Tool, auditTarget, event.SessionID, outcome, "", event.DurationMs, event.Error, "")
	a.emitTerminalAutomation(event)
}

func limitTerminalAutomationOutput(output string) (string, bool) {
	if len(output) <= terminalAutomationEchoLimit {
		return output, false
	}
	trimmed := strings.ToValidUTF8(output[:terminalAutomationEchoLimit], "�")
	return trimmed + fmt.Sprintf("\n(terminal echo truncated after %d KiB)", terminalAutomationEchoLimit/1024), true
}
