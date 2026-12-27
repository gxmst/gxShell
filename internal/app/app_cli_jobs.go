package app

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	sshmanager "gxShell/backend/ssh"
)

const cliJobRetention = 30 * time.Minute

var allowedCliShells = map[string]struct{}{
	"sh": {}, "bash": {}, "dash": {}, "zsh": {}, "ksh": {},
}

func isAllowedCliShell(shell string) bool {
	_, ok := allowedCliShells[shell]
	return ok
}

type cliJobEvent struct {
	Sequence int64  `json:"sequence"`
	Stream   string `json:"stream"`
	Data     string `json:"data"`
}

type cliJob struct {
	mu                 sync.Mutex
	ID                 string
	Alias              string
	ProfileID          string
	SessionID          string
	Command            string
	State              string
	CreatedAt          time.Time
	StartedAt          time.Time
	FinishedAt         time.Time
	Events             []cliJobEvent
	NextSeq            int64
	Result             sshmanager.CommandExecutionResult
	ReusedConnection   bool
	ReconnectAttempted bool
	Reconnected        bool
	RiskAssessment     riskAssessment
	Approval           string
	ApprovalStrength   string
	CancelRequested    bool
	RemoteState        string
	cancel             context.CancelFunc
}

func newCliResourceID(prefix string) string {
	var raw [8]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return prefix + "-" + hex.EncodeToString(raw[:])
}

func (a *App) startCliJob(alias, profileID, endpointID, sessionID, command string, stdin *string, timeout time.Duration, reusedConnection bool, assessment riskAssessment, approval, approvalStrength string) *cliJob {
	ctx, cancel := context.WithCancel(context.Background())
	job := &cliJob{
		ID: newCliResourceID("job"), Alias: alias, ProfileID: profileID, SessionID: sessionID,
		Command: command, State: "queued", CreatedAt: time.Now(), cancel: cancel,
		ReusedConnection: reusedConnection,
		RiskAssessment:   assessment, Approval: approval, ApprovalStrength: approvalStrength,
	}
	a.cliJobsMu.Lock()
	if a.cliJobs == nil {
		a.cliJobs = map[string]*cliJob{}
	}
	a.pruneCliJobsLocked(time.Now())
	a.cliJobs[job.ID] = job
	a.cliJobsMu.Unlock()

	go func() {
		job.mu.Lock()
		job.State = "running"
		job.StartedAt = time.Now()
		job.mu.Unlock()

		currentSessionID := sessionID
		activityID := a.beginTerminalAutomationWithRisk(currentSessionID, "cli", "execute_command", command, assessment, approval)
		activityFinished := false
		run := func() (sshmanager.CommandExecutionResult, error) {
			// Raw chunks can split a field, password or PEM block. Buffer the
			// bounded result until capture/redaction, then publish safe events.
			return a.ssh.ExecuteCommandResultStream(ctx, currentSessionID, command, stdin, timeout, cliOutputLimit, nil)
		}
		result, err := run()
		if err != nil && ctx.Err() == nil && reusedConnection && sshmanager.IsRetryableCommandStartError(err) {
			a.finishTerminalAutomation(currentSessionID, activityID, "cli", "execute_command", "", a.protectCredentialTexts(err.Error())[0], sshmanager.CommandExecutionResult{ExitCode: 1})
			activityFinished = true
			oldSessionID := currentSessionID
			a.announceCliSessionRecovering(oldSessionID)
			_ = a.ssh.Disconnect(oldSessionID)

			job.mu.Lock()
			job.ReconnectAttempted = true
			job.mu.Unlock()
			var reconnectErr error
			currentSessionID, _, reconnectErr = a.cliSessionForProfile(ctx, profileID, endpointID)
			if reconnectErr == nil {
				a.announceCliSessionReplacement(oldSessionID, currentSessionID)
				job.mu.Lock()
				job.SessionID = currentSessionID
				job.Reconnected = true
				job.mu.Unlock()
				activityID = a.beginTerminalAutomationWithRisk(currentSessionID, "cli", "execute_command", command, assessment, approval)
				activityFinished = false
				result, err = run()
			} else {
				err = fmt.Errorf("stale reused SSH connection was closed; reconnect failed: %w", reconnectErr)
			}
		}
		if err != nil {
			result.Error = err.Error()
			if result.ExitCode == 0 {
				result.ExitCode = 1
			}
		}
		a.protectCredentialResult(&result, command)
		if !activityFinished {
			a.finishTerminalAutomation(currentSessionID, activityID, "cli", "execute_command", result.DisplayOutput(), result.Error, result)
		}

		job.mu.Lock()
		for _, output := range []struct{ stream, text string }{{"stdout", result.Stdout}, {"stderr", result.Stderr}} {
			if output.text != "" {
				job.NextSeq++
				job.Events = append(job.Events, cliJobEvent{Sequence: job.NextSeq, Stream: output.stream, Data: output.text})
			}
		}
		job.Result = result
		job.RemoteState = cliRemoteState(result, err)
		job.FinishedAt = time.Now()
		switch {
		case ctx.Err() != nil && !result.RemoteExitObserved:
			job.State = "cancelled"
		case result.TimedOut:
			job.State = "failed"
		case result.Error != "" || result.ExitCode != 0:
			job.State = "failed"
		case result.Unverified():
			job.State = "unverified"
		default:
			job.State = "succeeded"
		}
		job.mu.Unlock()
	}()
	return job
}

func (a *App) handleCliJobs(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeCliError(w, http.StatusBadRequest, "validation", "job id is required")
		return
	}
	job := a.cliJobByID(id)
	if job == nil {
		writeCliError(w, http.StatusNotFound, "daemon", "job not found")
		return
	}

	switch r.Method {
	case http.MethodGet:
		after := int64(0)
		if raw := strings.TrimSpace(r.URL.Query().Get("after")); raw != "" {
			parsed, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || parsed < 0 {
				writeCliError(w, http.StatusBadRequest, "validation", "after must be a non-negative integer")
				return
			}
			after = parsed
		}
		writeCliJSON(w, http.StatusOK, cliJobSnapshot(job, after))
	case http.MethodDelete:
		job.mu.Lock()
		terminal := isCliJobTerminal(job.State)
		cancel := job.cancel
		after := job.NextSeq
		if !terminal && cancel != nil {
			job.CancelRequested = true
		}
		job.mu.Unlock()
		if !terminal && cancel != nil {
			cancel()
		}
		payload := cliJobSnapshot(job, after)
		delete(payload, "events")
		payload["cancelRequested"] = !terminal && cancel != nil
		writeCliJSON(w, http.StatusOK, payload)
	default:
		writeCliError(w, http.StatusMethodNotAllowed, "validation", "method not allowed")
	}
}

func (a *App) cliJobByID(id string) *cliJob {
	a.cliJobsMu.Lock()
	defer a.cliJobsMu.Unlock()
	a.pruneCliJobsLocked(time.Now())
	return a.cliJobs[id]
}

func (a *App) pruneCliJobsLocked(now time.Time) {
	for id, job := range a.cliJobs {
		job.mu.Lock()
		finished := job.FinishedAt
		terminal := isCliJobTerminal(job.State)
		job.mu.Unlock()
		if terminal && !finished.IsZero() && now.Sub(finished) > cliJobRetention {
			delete(a.cliJobs, id)
		}
	}
}

func cliJobSnapshot(job *cliJob, after int64) map[string]any {
	job.mu.Lock()
	defer job.mu.Unlock()
	events := make([]cliJobEvent, 0)
	for _, event := range job.Events {
		if event.Sequence > after {
			events = append(events, event)
		}
	}
	payload := map[string]any{
		"cancelRequested": job.CancelRequested,
		"jobId":           job.ID, "alias": job.Alias, "state": job.State,
		"createdAt": job.CreatedAt, "events": events, "nextSequence": job.NextSeq,
		"blocked":            false,
		"reusedConnection":   job.ReusedConnection,
		"reconnectAttempted": job.ReconnectAttempted,
		"reconnected":        job.Reconnected,
		"approval":           job.Approval,
		"riskTier":           job.RiskAssessment.Tier.String(),
		"riskLabel":          job.RiskAssessment.Tier.Label(),
		"riskCategories":     riskCategoryList(job.RiskAssessment),
		"approvalStrength":   job.ApprovalStrength,
	}
	if !job.StartedAt.IsZero() {
		payload["startedAt"] = job.StartedAt
	}
	if !job.FinishedAt.IsZero() {
		remoteState := job.RemoteState
		if remoteState == "" {
			remoteState = "unknown"
		}
		payload["remoteState"] = remoteState
		if remoteState == "unknown" {
			payload["message"] = "The SSH operation has ended, but remote process termination was not confirmed. Check the remote state before retrying."
		}
		payload["finishedAt"] = job.FinishedAt
		payload["exitCode"] = job.Result.ExitCode
		payload["timedOut"] = job.Result.TimedOut
		payload["truncated"] = job.Result.Truncated
		payload["durationMs"] = job.Result.Duration.Milliseconds()
		if job.Result.Error != "" {
			payload["error"] = job.Result.Error
			payload["errorKind"] = "remote"
		}
		switch {
		case job.State == "cancelled":
			payload["outcome"] = "cancelled"
		case job.Result.TimedOut:
			payload["outcome"] = "timeout"
		case job.Result.Error != "":
			payload["outcome"] = "transport_error"
		case job.State == "unverified":
			payload["outcome"] = "unverified"
			delete(payload, "exitCode")
		case job.Result.ExitCode != 0:
			payload["outcome"] = "remote_failed"
			payload["errorKind"] = "remote_exit"
			payload["message"] = fmt.Sprintf("The remote shell returned exit code %d. gxShell did not block this command.", job.Result.ExitCode)
		default:
			payload["outcome"] = "succeeded"
		}
	} else {
		payload["outcome"] = job.State
	}
	return payload
}

func isCliJobTerminal(state string) bool {
	return state == "succeeded" || state == "unverified" || state == "failed" || state == "cancelled"
}

func (a *App) cancelCliJobs() {
	a.cliJobsMu.Lock()
	jobs := make([]*cliJob, 0, len(a.cliJobs))
	for _, job := range a.cliJobs {
		jobs = append(jobs, job)
	}
	a.cliJobsMu.Unlock()
	for _, job := range jobs {
		job.mu.Lock()
		if !isCliJobTerminal(job.State) && job.cancel != nil {
			job.CancelRequested = true
			job.cancel()
		}
		job.mu.Unlock()
	}
}

func cliRemoteState(result sshmanager.CommandExecutionResult, err error) string {
	if result.RemoteExitObserved {
		return "exited"
	}
	if sshmanager.IsCommandNotStartedError(err) {
		return "not_started"
	}
	return "unknown"
}
