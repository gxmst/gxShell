package app

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	goruntime "runtime"
	"strings"
	"time"

	"gxShell/backend/logger"
	"gxShell/backend/mcpserver"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"

	runtime "gxShell/internal/desktop"
)

const (
	cliAddress        = "127.0.0.1:56789"
	cliTokenFilename  = "cli_token"
	cliMaxRequestSize = 2 * 1024 * 1024
	cliCommandTimeout = 2 * time.Minute
	cliMaxTimeout     = 30 * time.Minute
	cliOutputLimit    = 1024 * 1024
	cliApprovalDelay  = time.Second
)

var cliHeredocPattern = regexp.MustCompile(`(?:^|[;&|]\s*|\s)<<-?\s*["']?[A-Za-z_][A-Za-z0-9_]*["']?`)

type cliApprovalDecision struct {
	Allowed  bool
	Source   string
	Strength string
	Err      error
	Block    *commandBlock
}

const (
	cliApprovalNotRequired          = "not-required"
	cliApprovalUser                 = "user"
	cliApprovalTimedTrust           = "timed-trust"
	cliApprovalFullTrust            = "full-trust"
	cliApprovalSelfDestructiveBlock = "self-destructive-block"
)

// startCliServer starts an authenticated localhost HTTP server for CLI access.
// Profiles must opt in with CliEnabled before the CLI can see or execute them.
func (a *App) startCliServer() {
	token, err := loadOrCreateCliToken(a.store.DataDir())
	if err != nil {
		a.log.ErrorFields("CLI server token setup failed", logger.LogFields{"error": err.Error()})
		a.emitCliServerError("token setup failed: " + err.Error())
		return
	}

	mux := a.newCliHandler(token)

	server := &http.Server{
		Addr:              cliAddress,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      cliMaxTimeout + time.Minute,
		IdleTimeout:       60 * time.Second,
	}
	if err := a.serveCliServer(server); err != nil && !errors.Is(err, http.ErrServerClosed) {
		a.log.ErrorFields("CLI server failed", logger.LogFields{"error": err.Error()})
		a.emitCliServerError(err.Error())
	}
}

func (a *App) serveCliServer(server *http.Server) error {
	listener, err := net.Listen("tcp", server.Addr)
	if err != nil {
		return err
	}
	// Publish only a successfully bound listener, including for the settings UI.
	a.cliServer.Store(server)
	defer a.cliServer.CompareAndSwap(server, nil)
	// Shutdown sets forceClose before loading cliServer. If it raced this
	// publication, either Shutdown sees the server or we close the listener.
	if a.forceClose.Load() {
		listener.Close()
		return http.ErrServerClosed
	}
	if a.log != nil {
		a.log.Info("CLI / MCP server listening on " + listener.Addr().String())
	}
	if ctx := a.ctx.Get(); ctx != nil {
		runtime.EventsEmit(ctx, "cli:server-ready")
	}
	return server.Serve(listener)
}

func (a *App) newCliHandler(token string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/cli/exec", a.requireCliAuth(token, a.deduplicateCliExec(a.handleCliExec)))
	mux.HandleFunc("/cli/secrets", a.requireCliAuth(token, a.handleCliSecrets))
	mux.HandleFunc("/cli/jobs", a.requireCliAuth(token, a.handleCliJobs))
	mux.HandleFunc("/cli/copy", a.requireCliAuth(token, a.handleCliCopy))
	mux.HandleFunc("/cli/transfer", a.requireCliAuth(token, a.handleCliTransfer))
	mux.HandleFunc("/cli/tunnels", a.requireCliAuth(token, a.handleCliTunnels))
	mux.HandleFunc("/cli/list", a.requireCliAuth(token, a.handleCliList))
	mux.HandleFunc("/cli/status", a.requireCliAuth(token, a.handleCliStatus))
	mux.HandleFunc("/cli/ping", a.handleCliPing)
	mcpHandler := mcpserver.HTTPHandler(mcpserver.HandlerCaller(mux, token))
	mux.HandleFunc("/mcp", a.requireCliAuth(token, mcpHandler.ServeHTTP))
	return mux
}

// emitCliServerError notifies the frontend that the local CLI HTTP server is
// unavailable (e.g. the port is already in use), so the user is not left
// assuming the external CLI works.
func (a *App) emitCliServerError(message string) {
	ctx := a.ctx.Get()
	if ctx == nil {
		return
	}
	runtime.EventsEmit(ctx, "cli:server-error", map[string]any{
		"address": cliAddress,
		"error":   message,
	})
}

func (a *App) requireCliAuth(token string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !isAuthorizedCliRequest(r, token) {
			writeCliError(w, http.StatusUnauthorized, "auth", "unauthorized CLI request")
			return
		}
		next(w, r)
	}
}

func (a *App) handleCliExec(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeCliError(w, http.StatusMethodNotAllowed, "validation", "method not allowed")
		return
	}

	var req struct {
		Server    string            `json:"server"`
		Command   string            `json:"command"`
		Script    string            `json:"script,omitempty"`
		Shell     string            `json:"shell,omitempty"`
		Async     bool              `json:"async,omitempty"`
		TimeoutMs int               `json:"timeoutMs,omitempty"`
		Secrets   map[string]string `json:"secrets,omitempty"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, cliMaxRequestSize))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		writeCliError(w, http.StatusBadRequest, "validation", "invalid request body: "+err.Error())
		return
	}
	req.Server = strings.TrimSpace(req.Server)
	req.Command = strings.TrimSpace(req.Command)
	req.Shell = strings.TrimSpace(req.Shell)
	if req.Server == "" {
		writeCliError(w, http.StatusBadRequest, "validation", "server is required")
		return
	}
	if (req.Command == "") == (strings.TrimSpace(req.Script) == "") {
		writeCliError(w, http.StatusBadRequest, "validation", "provide exactly one of command or script")
		return
	}
	if req.Command != "" && (strings.ContainsAny(req.Command, "\r\n") || cliHeredocPattern.MatchString(req.Command)) {
		writeCliJSON(w, http.StatusBadRequest, map[string]any{
			"error":     "Multiline commands and heredocs must use script input so content travels over SSH stdin without nested shell quoting.",
			"errorKind": "script_input_required", "outcome": "validation_error", "blocked": false,
			"recommendedCommand": "gxshell-cli exec-stdin " + req.Server + " --shell bash",
		})
		return
	}
	if req.Script != "" {
		if !isAllowedCliShell(req.Shell) {
			writeCliError(w, http.StatusBadRequest, "validation", "script shell must be one of: sh, bash, dash, zsh, ksh")
			return
		}
	} else if req.Shell != "" {
		writeCliError(w, http.StatusBadRequest, "validation", "shell is only valid with script input")
		return
	}
	if req.Async && len(req.Secrets) > 0 {
		writeCliError(w, http.StatusBadRequest, "validation", "named secrets are supported only for synchronous execution; omit --follow/--detach")
		return
	}
	timeout := cliCommandTimeout
	if req.TimeoutMs > 0 {
		timeout = time.Duration(req.TimeoutMs) * time.Millisecond
		if timeout < time.Second {
			writeCliError(w, http.StatusBadRequest, "validation", "timeout must be at least 1 second")
			return
		}
		if timeout > cliMaxTimeout {
			writeCliError(w, http.StatusBadRequest, "validation", "timeout must be 30 minutes or less")
			return
		}
	}

	profile, err := a.findCliProfile(req.Server)
	if err != nil {
		writeCliJSON(w, http.StatusNotFound, map[string]any{"error": err.Error(), "errorKind": "daemon", "outcome": "client_error", "blocked": false})
		return
	}
	serverName := cliProfileName(profile)
	// Validate and show references first; do not retrieve values until the
	// credential-bearing request has crossed its approval boundary.
	secretNames, err := cliSecretReferenceNames(req.Secrets)
	if err != nil {
		writeCliError(w, http.StatusBadRequest, "secret", err.Error())
		return
	}
	var secretValues map[string]string
	guardText := req.Command
	execCommand := req.Command
	var stdin *string
	if req.Script != "" {
		guardText = req.Script
		execCommand = req.Shell + " -s"
		script := req.Script
		stdin = &script
	}
	if len(secretNames) > 0 {
		displayShell := req.Shell
		if displayShell == "" {
			displayShell = "sh"
		}
		execCommand = displayShell + " -s"
	}

	display := execCommand
	if req.Script != "" {
		display += " via SSH stdin:\n" + req.Script
	} else if len(secretNames) > 0 {
		display += " via SSH stdin:\n" + req.Command
	}
	if len(secretNames) > 0 {
		display += "\nNamed secrets: " + strings.Join(secretNames, ", ") + " (values hidden)"
	}
	assessment := classifyCommandForMode(guardText, profile.CliMode)
	addNamedCredentialRisk(&assessment, secretNames)
	matchedUploads := a.applyCliUploadedFileRisk(profile, guardText, &assessment)
	if len(matchedUploads) > 0 {
		display += formatCliUploadedFileContext(matchedUploads)
	}
	decision := a.authorizeCliProfileRiskExecution(r.Context(), profile, display, guardText, assessment)
	approvalSource := decision.Source
	if !decision.Allowed {
		if decision.Err != nil {
			fields := logger.CommandAuditFields(guardText)
			fields["server"] = serverName
			fields["profileID"] = profile.ID
			fields["approval"] = approvalSource
			fields["error"] = decision.Err.Error()
			for key, value := range tierAuditFields(assessment) {
				fields[key] = value
			}
			a.log.ErrorFields("CLI confirmation failed", fields)
			writeCliJSON(w, http.StatusInternalServerError, map[string]any{
				"alias":     serverName,
				"error":     "native confirmation failed: " + decision.Err.Error(),
				"errorKind": "confirmation",
				"blocked":   false,
				"outcome":   "client_error",
				"approval":  approvalSource,
				"riskTier":  assessment.Tier.String(), "riskLabel": assessment.Tier.Label(),
				"riskCategories": riskCategoryList(assessment), "approvalStrength": decision.Strength,
			})
			return
		}
		block := commandBlock{Kind: "confirmation", Reason: "user declined execution", Detail: describeTier(assessment)}
		if decision.Block != nil {
			block = *decision.Block
		}
		fields := logger.CommandAuditFields(guardText)
		fields["server"] = serverName
		fields["profileID"] = profile.ID
		fields["approval"] = approvalSource
		fields["reason"] = block.Message()
		for key, value := range tierAuditFields(assessment) {
			fields[key] = value
		}
		a.log.ErrorFields("CLI command blocked", fields)
		writeCliJSON(w, http.StatusForbidden, map[string]any{
			"alias":     serverName,
			"error":     "BLOCKED: " + block.Message(),
			"errorKind": "blocked",
			"blocked":   true,
			"blockedBy": block.Kind,
			"reason":    block.Reason,
			"detail":    block.Detail,
			"outcome":   "blocked",
			"approval":  approvalSource,
			"riskTier":  assessment.Tier.String(), "riskLabel": assessment.Tier.Label(),
			"riskCategories": riskCategoryList(assessment), "approvalStrength": decision.Strength,
		})
		return
	}

	secretValues, _, err = a.resolveCliSecretRefs(req.Secrets)
	if err != nil {
		writeCliError(w, http.StatusBadRequest, "secret", err.Error())
		return
	}
	if len(secretValues) > 0 {
		script := buildSecretExecutionScript(secretValues, req.Command, req.Script)
		stdin = &script
	}
	fields := logger.CommandAuditFields(guardText)
	fields["server"] = serverName
	fields["profileID"] = profile.ID
	fields["approval"] = approvalSource
	for key, value := range tierAuditFields(assessment) {
		fields[key] = value
	}
	a.log.InfoFields("CLI executing command", fields)

	// The approval may have sat on screen for minutes, and connecting can take
	// seconds more. confirmCliApprovalCtx already refuses to report an approval
	// for a caller that went away, but that check runs when the verdict is
	// delivered; this closes the window between then and the first remote byte.
	// A caller that has gone is not waiting for a result, and running the
	// command anyway is what let a client that timed out and retried execute
	// the same command twice.
	if err := r.Context().Err(); err != nil {
		a.log.InfoFields("CLI command abandoned by the caller before it started", fields)
		return
	}

	sessionID, reusedConnection, err := a.cliSessionForProfile(r.Context(), profile.ID, profile.EndpointID)
	// Connecting can wait for authentication. Do not accept a detached job
	// whose caller left during that wait; it would never receive the job ID.
	if r.Context().Err() != nil {
		a.log.InfoFields("CLI command abandoned during connection", fields)
		return
	}
	if err != nil {
		writeCliJSON(w, http.StatusBadGateway, map[string]any{
			"alias":     serverName,
			"error":     "failed to connect: " + err.Error(),
			"errorKind": "connect",
			"outcome":   "transport_error",
			"blocked":   false,
		})
		return
	}

	// A CLI-created or otherwise backend-only session has no React tab yet.
	// Announce the selected session on every request; the frontend handles this
	// idempotently, so existing visible tabs are reused and hidden sessions are
	// surfaced before their automation output arrives.
	a.announceCliSession(sessionID)
	if req.Async {
		job := a.startCliJob(serverName, profile.ID, profile.EndpointID, sessionID, execCommand, stdin, timeout, reusedConnection, assessment, approvalSource, decision.Strength)
		writeCliJSON(w, http.StatusAccepted, map[string]any{
			"alias": serverName, "reusedConnection": reusedConnection,
			"jobId": job.ID, "state": "queued", "timeoutMs": int(timeout / time.Millisecond),
			"approval": approvalSource, "approvalStrength": decision.Strength,
			"riskTier": assessment.Tier.String(), "riskLabel": assessment.Tier.Label(),
			"riskCategories": riskCategoryList(assessment),
		})
		return
	}

	safeActivityCommand := logger.RedactKnownSecrets(guardText, secretMapValues(secretValues))
	activityID := a.beginTerminalAutomationWithRisk(sessionID, "cli", "execute_command", safeActivityCommand, assessment, approvalSource)
	activityFinished := false
	// r.Context() ends when the CLI client disconnects, so an abandoned request
	// does not keep the remote command's exec channel open for up to 30 minutes.
	result, err := a.ssh.ExecuteCommandResultStream(r.Context(), sessionID, execCommand, stdin, timeout, cliOutputLimit, nil)
	reconnected := false
	reconnectAttempted := false
	reconnectFailed := false
	if err != nil && r.Context().Err() == nil && reusedConnection && sshmanager.IsRetryableCommandStartError(err) {
		reconnectAttempted = true
		a.finishTerminalAutomation(sessionID, activityID, "cli", "execute_command", "", a.protectCredentialTexts(err.Error())[0], sshmanager.CommandExecutionResult{ExitCode: 1})
		activityFinished = true
		oldSessionID := sessionID
		a.announceCliSessionRecovering(oldSessionID)
		_ = a.ssh.Disconnect(oldSessionID)

		var reconnectErr error
		sessionID, _, reconnectErr = a.cliSessionForProfile(r.Context(), profile.ID, profile.EndpointID)
		if reconnectErr == nil {
			reconnected = true
			a.announceCliSessionReplacement(oldSessionID, sessionID)
			activityID = a.beginTerminalAutomationWithRisk(sessionID, "cli", "execute_command", safeActivityCommand, assessment, approvalSource)
			activityFinished = false
			result, err = a.ssh.ExecuteCommandResultStream(r.Context(), sessionID, execCommand, stdin, timeout, cliOutputLimit, nil)
		} else {
			reconnectFailed = true
			err = fmt.Errorf("stale reused SSH connection was closed; reconnect failed: %w", reconnectErr)
		}
	}
	if err != nil && !result.TimedOut {
		if !activityFinished {
			a.finishTerminalAutomation(sessionID, activityID, "cli", "execute_command", "", a.protectCredentialTexts(err.Error())[0], sshmanager.CommandExecutionResult{ExitCode: 1})
		}
		writeCliJSON(w, http.StatusBadGateway, map[string]any{
			"alias":              serverName,
			"reusedConnection":   reusedConnection,
			"reconnectAttempted": reconnectAttempted,
			"reconnected":        reconnected,
			"error":              a.protectCredentialTexts(err.Error())[0],
			"errorKind":          map[bool]string{true: "connect", false: "ssh"}[reconnectFailed],
			"outcome":            "transport_error",
			"blocked":            false,
		})
		return
	}
	a.protectCredentialResult(&result, guardText)
	automationError := result.Error
	if result.TimedOut && automationError == "" {
		automationError = "remote command timeout"
	}
	a.finishTerminalAutomation(sessionID, activityID, "cli", "execute_command", result.DisplayOutput(), automationError, result)

	payload := map[string]any{
		"alias":              serverName,
		"reusedConnection":   reusedConnection,
		"reconnectAttempted": reconnectAttempted,
		"reconnected":        reconnected,
		"exitCode":           result.ExitCode,
		"stdout":             result.Stdout,
		"stderr":             result.Stderr,
		"output":             result.Output,
		"summary":            result.Summary,
		"displayOutput":      result.DisplayOutput(),
		"durationMs":         result.Duration.Milliseconds(),
		"timeoutMs":          int(timeout / time.Millisecond),
		"timedOut":           result.TimedOut,
		"remoteState":        cliRemoteState(result, err),
		"truncated":          result.Truncated,
		"blocked":            false,
		"approval":           approvalSource,
		"riskTier":           assessment.Tier.String(),
		"riskLabel":          assessment.Tier.Label(),
		"riskCategories":     riskCategoryList(assessment),
		"approvalStrength":   decision.Strength,
	}
	status := http.StatusOK
	if result.TimedOut {
		payload["outcome"] = "timeout"
		payload["error"] = "remote command timeout"
		payload["errorKind"] = "remote"
		payload["timeoutHint"] = cliTimeoutHint(timeout)
		status = http.StatusGatewayTimeout
	} else if result.Error != "" {
		payload["outcome"] = "transport_error"
		payload["error"] = result.Error
		payload["errorKind"] = "remote"
	} else if result.Unverified() {
		payload["outcome"] = "unverified"
		payload["message"] = "The device did not report an exit status. Verify the command output before retrying."
		delete(payload, "exitCode")
	} else if result.ExitCode != 0 {
		payload["outcome"] = "remote_failed"
		payload["errorKind"] = "remote_exit"
		payload["message"] = fmt.Sprintf("The remote shell returned exit code %d. gxShell did not block this command. Inspect stdout/stderr before retrying.", result.ExitCode)
	} else {
		payload["outcome"] = "succeeded"
	}
	writeCliJSON(w, status, payload)
}

func cliTimeoutHint(timeout time.Duration) string {
	return fmt.Sprintf("Command exceeded the %s remote timeout. The SSH exec channel was closed, but the remote command may have made partial changes or may still be running in the background. Check the remote service/process status before retrying, or rerun with --timeout 10m for expected long operations.", timeout.Round(time.Second))
}

func (a *App) handleCliList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeCliError(w, http.StatusMethodNotAllowed, "validation", "method not allowed")
		return
	}

	profiles, err := a.store.ListProfiles()
	if err != nil {
		writeCliJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load profiles: " + err.Error()})
		return
	}

	servers := make([]map[string]string, 0, len(profiles))
	for _, profile := range profiles {
		if !profile.CliEnabled {
			continue
		}
		name := cliProfileName(profile)
		if name == "" {
			continue
		}
		servers = append(servers, map[string]string{"name": name})
	}
	writeCliJSON(w, http.StatusOK, map[string]any{"servers": servers, "count": len(servers)})
}

func (a *App) handleCliStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeCliError(w, http.StatusMethodNotAllowed, "validation", "method not allowed")
		return
	}

	profiles, err := a.store.ListProfiles()
	if err != nil {
		writeCliJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load profiles: " + err.Error()})
		return
	}
	sshmanager.ResolveProfileEndpoints(profiles)
	allowedProfiles := make(map[string]types.Profile)
	for _, profile := range profiles {
		if !profile.CliEnabled {
			continue
		}
		name := cliProfileName(profile)
		if name != "" {
			allowedProfiles[profile.ID] = profile
		}
	}

	active := make([]map[string]string, 0)
	for _, session := range a.ssh.List() {
		profile, ok := allowedProfiles[session.ProfileID]
		if !ok || profile.EndpointID != session.EndpointID || session.InstanceID != "" || session.State != types.SessionConnected || strings.HasPrefix(session.ID, "exec-") {
			continue
		}
		active = append(active, map[string]string{
			"name":  cliProfileName(profile),
			"state": string(session.State),
		})
	}
	writeCliJSON(w, http.StatusOK, map[string]any{"active": active, "count": len(active)})
}

func (a *App) handleCliPing(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeCliError(w, http.StatusMethodNotAllowed, "validation", "method not allowed")
		return
	}
	writeCliJSON(w, http.StatusOK, map[string]string{"status": "ok", "execRequestDeduplication": "process-30m-v1"})
}

func (a *App) findCliProfile(name string) (types.Profile, error) {
	profiles, err := a.ListProfiles()
	if err != nil {
		return types.Profile{}, fmt.Errorf("failed to load profiles: %w", err)
	}

	var match *types.Profile
	for i := range profiles {
		profile := profiles[i]
		if !profile.CliEnabled {
			continue
		}
		if !strings.EqualFold(cliProfileName(profile), name) {
			continue
		}
		if match != nil {
			return types.Profile{}, fmt.Errorf("server alias %q is ambiguous", name)
		}
		match = &profiles[i]
	}
	if match == nil {
		return types.Profile{}, fmt.Errorf("server %q is not available to CLI", name)
	}
	return *match, nil
}

// cliConnectCall represents an in-flight connection attempt for a profile.
// The leader stores its result in res and closes done; waiters block on done
// then read res, so every caller observes the same sessionID/error rather than
// a generic "no session" message.
type cliConnectCall struct {
	endpointID string
	done       chan struct{}
	res        cliConnectResult
}

type cliConnectResult struct {
	sessionID string
	reused    bool
	err       error
}

type cliApprovalRequest struct {
	serverName string
	item       cliApprovalItem
	// ctx is the requesting client's context. It lets a pending approval be
	// abandoned when the caller disconnects, instead of leaving a prompt on
	// screen for a request nobody is waiting for.
	ctx    context.Context
	result chan bool
}

type cliApprovalBatch struct {
	serverName string
	requests   []*cliApprovalRequest
}

func (a *App) cliTargetCurrent(profileID, endpointID string) bool {
	current, err := a.GetProfile(profileID)
	return err == nil && current.CliEnabled && current.EndpointID == endpointID
}

func (a *App) cliSessionForProfile(ctx context.Context, profileID, endpointID string) (string, bool, error) {
	var call *cliConnectCall
	for {
		if err := ctx.Err(); err != nil {
			return "", false, err
		}
		if !a.cliTargetCurrent(profileID, endpointID) {
			return "", false, sshmanager.ErrEndpointChanged
		}
		if sid := a.findCliSession(profileID, endpointID); sid != "" {
			return sid, true, nil
		}

		// SSH allows one default terminal per profile. An earlier route must
		// vacate that slot before we can try the newly approved route.
		a.cliMu.Lock()
		call = a.cliConnecting[profileID]
		if call == nil {
			call = &cliConnectCall{done: make(chan struct{}), endpointID: endpointID}
			a.cliConnecting[profileID] = call
			a.cliMu.Unlock()
			break
		}
		a.cliMu.Unlock()
		select {
		case <-ctx.Done():
			return "", false, ctx.Err()
		case <-call.done:
		}
		if call.endpointID != endpointID {
			continue // Recheck the profile without inheriting the other route's result.
		}
		if call.res.err == nil && !a.cliTargetCurrent(profileID, endpointID) {
			return "", false, sshmanager.ErrEndpointChanged
		}
		return call.res.sessionID, call.res.reused, call.res.err
	}

	defer func() {
		a.cliMu.Lock()
		delete(a.cliConnecting, profileID)
		a.cliMu.Unlock()
		close(call.done)
	}()

	// Double-check after claiming the slot: another goroutine may have just
	// finished connecting.
	if sid := a.findCliSession(profileID, endpointID); sid != "" {
		call.res = cliConnectResult{sessionID: sid, reused: true}
		return sid, true, nil
	}

	info, err := a.ConnectTerminalAt(profileID, "", endpointID, "", "", 120, 34)
	if err != nil {
		call.res = cliConnectResult{err: err}
		return "", false, err
	}
	// A profile can change while a user answers an SSH prompt. Surface the
	// original terminal for manual use without executing the pending request.
	if info.EndpointID != endpointID || !a.cliTargetCurrent(profileID, endpointID) {
		a.announceCliSession(info.ID)
		call.res = cliConnectResult{err: sshmanager.ErrEndpointChanged}
		return "", false, call.res.err
	}
	a.rememberCliSession(profileID, info.ID)
	call.res = cliConnectResult{sessionID: info.ID, reused: false}
	return info.ID, false, nil
}

// findCliSession returns the session ID of a connected SSH session for the
// given profile, or "" if none exists. Once a session is selected for a
// profile, keep using it while it remains connected instead of depending on
// Go map iteration order.
func (a *App) findCliSession(profileID, endpointID string) string {
	a.cliSessionMu.Lock()
	defer a.cliSessionMu.Unlock()
	if a.cliPreferredSessions == nil {
		a.cliPreferredSessions = map[string]string{}
	}
	sessionID := chooseConnectedCliSession(profileID, endpointID, a.cliPreferredSessions[profileID], a.ssh.List())
	if sessionID == "" {
		delete(a.cliPreferredSessions, profileID)
		return ""
	}
	a.cliPreferredSessions[profileID] = sessionID
	return sessionID
}

func chooseConnectedCliSession(profileID, endpointID, preferredID string, sessions []types.SessionInfo) string {
	var fallback string
	for _, session := range sessions {
		if session.ProfileID != profileID || session.EndpointID != endpointID || session.InstanceID != "" || session.State != types.SessionConnected || strings.HasPrefix(session.ID, "exec-") {
			continue
		}
		if session.ID == preferredID {
			return preferredID
		}
		if fallback == "" {
			fallback = session.ID
		}
	}
	return fallback
}

func (a *App) rememberCliSession(profileID, sessionID string) {
	if profileID == "" || sessionID == "" {
		return
	}
	a.cliSessionMu.Lock()
	if a.cliPreferredSessions == nil {
		a.cliPreferredSessions = map[string]string{}
	}
	a.cliPreferredSessions[profileID] = sessionID
	a.cliSessionMu.Unlock()
}

func (a *App) forgetCliSession(sessionID string) {
	if sessionID == "" {
		return
	}
	a.cliSessionMu.Lock()
	for profileID, preferredID := range a.cliPreferredSessions {
		if preferredID == sessionID {
			delete(a.cliPreferredSessions, profileID)
		}
	}
	a.cliSessionMu.Unlock()
}

func (a *App) announceCliSession(sessionID string) {
	info, err := a.ssh.Get(sessionID)
	if err != nil {
		return
	}
	a.emitCliSessionAvailable(info)
}

func (a *App) announceCliSessionReplacement(oldSessionID, newSessionID string) {
	info, err := a.ssh.Get(newSessionID)
	if err != nil {
		return
	}
	if a.cliSessionReplacementEventFn != nil {
		a.cliSessionReplacementEventFn(oldSessionID, info)
		return
	}
	if ctx := a.ctx.Get(); ctx != nil {
		payload := map[string]any{
			"oldSessionId": oldSessionID,
			"session":      info,
			"sessionId":    info.ID,
			"runtimeId":    info.RuntimeID,
			"generation":   info.Generation,
			"state":        info.State,
		}
		runtime.EventsEmit(ctx, "terminal:cli-session-replaced", payload)
	}
}

func (a *App) announceCliSessionRecovering(sessionID string) {
	if ctx := a.ctx.Get(); ctx != nil {
		payload := a.terminalEventEnvelope(sessionID)
		payload["state"] = "reconnecting"
		runtime.EventsEmit(ctx, "terminal:cli-session-recovering", payload)
	}
}

func (a *App) emitCliSessionAvailable(info types.SessionInfo) {
	if info.ID == "" {
		return
	}
	if a.cliSessionEventFn != nil {
		a.cliSessionEventFn(info)
		return
	}
	if ctx := a.ctx.Get(); ctx != nil {
		runtime.EventsEmit(ctx, "terminal:cli-session", info)
	}
}

// confirmCliExecution is the context-free entry point used by the copy path and
// by tests. See confirmCliApprovalCtx.
func (a *App) confirmCliExecution(serverName, command string) bool {
	return a.confirmCliExecutionCtx(context.Background(), serverName, command)
}

// confirmCliExecutionCtx queues a command with no structured risk context. It is
// used by the copy path, which has no per-command tier.
func (a *App) confirmCliExecutionCtx(ctx context.Context, serverName, command string) bool {
	return a.confirmCliApprovalCtx(ctx, serverName, cliApprovalItem{Kind: "command", Text: command})
}

// confirmCliApprovalCtx queues one reviewable item, coalescing concurrent
// requests for the same server into a single approval within a short window so
// a burst of commands does not spam the user with one prompt each. ctx is the
// requesting client's context: when it is cancelled the caller stops waiting
// and its item is dropped from the batch.
func (a *App) confirmCliApprovalCtx(ctx context.Context, serverName string, item cliApprovalItem) bool {
	if a.ctx.Get() == nil {
		return false
	}
	if item.Kind == "" {
		item.Kind = "command"
	}
	req := &cliApprovalRequest{
		serverName: serverName,
		item:       item,
		ctx:        ctx,
		result:     make(chan bool, 1),
	}
	key := strings.ToLower(serverName)
	a.cliApprovalMu.Lock()
	if a.cliApprovals == nil {
		a.cliApprovals = map[string]*cliApprovalBatch{}
	}
	batch := a.cliApprovals[key]
	if batch == nil {
		batch = &cliApprovalBatch{serverName: serverName}
		a.cliApprovals[key] = batch
		delay := a.cliApprovalDelay
		if delay <= 0 {
			delay = cliApprovalDelay
		}
		time.AfterFunc(delay, func() {
			a.flushCliApprovalBatch(key)
		})
	}
	batch.requests = append(batch.requests, req)
	a.cliApprovalMu.Unlock()

	var ctxDone <-chan struct{}
	if ctx != nil {
		ctxDone = ctx.Done()
	}
	select {
	case allowed := <-req.result:
		// The caller may have gone away while the prompt was open. Its answer is
		// moot then and must not be reported back as an approval.
		if ctx != nil && ctx.Err() != nil {
			return false
		}
		return allowed
	case <-ctxDone:
		// Leave the buffered result channel alone: flushCliApprovalBatch still
		// owns it and will absorb its own send without blocking.
		return false
	}
}

// authorizeCliProfileExecution is the convenience entry point used by tests and
// non-script callers. The request handler classifies guardText separately so a
// script can display its transport command while still scoring its full body.
func (a *App) authorizeCliProfileExecution(profile types.Profile, command string) cliApprovalDecision {
	return a.authorizeCliProfileRiskExecution(context.Background(), profile, command, command, classifyCommand(command))
}

func (a *App) authorizeCliProfileRiskExecution(ctx context.Context, profile types.Profile, display, riskText string, assessment riskAssessment) cliApprovalDecision {
	if err := ctx.Err(); err != nil {
		return cliApprovalDecision{Source: cliApprovalUser, Err: err}
	}
	trusted, fullyTrusted := a.cliProfilesTrustStateNow([]string{profile.ID}, time.Now())
	if fullyTrusted {
		if block, blocked := cliSelfDestructiveBlock(riskText, assessment); blocked {
			return cliApprovalDecision{Source: cliApprovalSelfDestructiveBlock, Strength: "blocked", Block: &block}
		}
		return cliApprovalDecision{Allowed: true, Source: cliApprovalFullTrust, Strength: approvalNone.String()}
	}
	strength := assessment.requiredApproval(trusted)
	if strength == approvalNone {
		source := cliApprovalNotRequired
		if trusted && assessment.Tier > tierObserve {
			// T0 is allowed on its own merits whether or not a window is open;
			// anything above it that skipped the prompt did so because of the
			// window, and the audit record has to name that as the reason.
			source = cliApprovalTimedTrust
		}
		return cliApprovalDecision{Allowed: true, Source: source, Strength: strength.String()}
	}
	language := a.uiLanguage()
	riskLines := assessment.riskLinesForLanguage(language)
	display = formatRiskApprovalForLanguage(display, assessment, language, riskLines)
	// The panel groups by tier and highlights the spans, both of which are
	// indexed against the raw command rather than the formatted explanation.
	// Detail carries the formatted text for the native fallback and for the
	// panel's expandable explanation, so no context is lost either way.
	item := cliApprovalItem{
		Kind:      "command",
		Text:      truncate(riskText, cliApprovalItemTextLimit),
		RiskTier:  assessment.Tier.String(),
		RiskLabel: assessment.Tier.labelForLanguage(language),
		RiskLines: riskLines,
		Spans:     assessment.Spans,
		Note:      strength.String(),
		Detail:    truncate(display, cliApprovalItemDetailLimit),
	}
	var confirmationErr error
	allowed := a.withCliApprovalEvent(cliProfileName(profile), riskText, assessment, strength, language, riskLines, func() bool {
		if assessment.Tier == tierCritical {
			// Critical requests never join a batch: otherwise one dangerous command
			// can hide among ordinary T1/T2 requests behind a single Allow all click.
			var confirmed bool
			confirmed, confirmationErr = a.confirmCliCriticalExecution(ctx, cliProfileName(profile), item, assessment, strength)
			return confirmed
		}
		return a.confirmCliApprovalCtx(ctx, cliProfileName(profile), item)
	})
	return cliApprovalDecision{
		Allowed:  allowed,
		Source:   cliApprovalUser,
		Strength: strength.String(),
		Err:      confirmationErr,
	}
}

func formatRiskApproval(command string, assessment riskAssessment) string {
	return formatRiskApprovalForLanguage(command, assessment, "", assessment.riskLines())
}

func formatRiskApprovalForLanguage(command string, assessment riskAssessment, language string, lines []string) string {
	sections := []string{truncate(command, 800)}
	if len(lines) > 0 {
		const explanationLimit = 4
		visible := lines
		if len(visible) > explanationLimit {
			visible = visible[:explanationLimit]
		}
		items := make([]string, 0, len(visible)+1)
		for _, line := range visible {
			items = append(items, "- "+line)
		}
		if remaining := len(lines) - len(visible); remaining > 0 {
			if isChineseLanguage(language) {
				items = append(items, fmt.Sprintf("- 另有 %d 项作用", remaining))
			} else {
				items = append(items, fmt.Sprintf("- and %d additional effect(s)", remaining))
			}
		}
		heading := "What this does:"
		if isChineseLanguage(language) {
			heading = "作用说明："
		}
		sections = append(sections, heading+"\n"+strings.Join(items, "\n"))
	}
	if isChineseLanguage(language) {
		sections = append(sections, fmt.Sprintf("风险等级：%s（%s）", assessment.Tier, assessment.Tier.labelForLanguage(language)))
	} else {
		sections = append(sections, fmt.Sprintf("Risk level: %s (%s)", assessment.Tier, assessment.Tier.Label()))
	}
	return strings.Join(sections, "\n\n")
}

func (a *App) confirmCliCriticalExecution(ctx context.Context, serverName string, item cliApprovalItem, assessment riskAssessment, strength approvalStrength) (bool, error) {
	if a.cliConfirmRiskFn != nil {
		// Legacy seam: tests drive the native path without a renderer. It keeps
		// the original (command, assessment, strength) shape so those tests stay
		// meaningful.
		return a.cliConfirmRiskFn(serverName, item.Detail, assessment, strength)
	}
	return a.confirmCliCriticalExecutionNative(ctx, serverName, item)
}

func (a *App) confirmCliCriticalExecutionNative(callerCtx context.Context, serverName string, item cliApprovalItem) (bool, error) {
	language := a.uiLanguage()
	item.ID = "cmd-0"
	items := []cliApprovalItem{item}
	panelCtx, cancelPanel := liveRequestsContext([]context.Context{callerCtx})
	defer cancelPanel()
	if result, ok := a.requestCliApprovalPanel(panelCtx, cliApprovalPanelRequest{
		Source:   "cli",
		Server:   serverName,
		Critical: true,
		Summary:  cliCriticalSummary(serverName, language),
		Items:    items,
	}); ok {
		return result.mask(items)[0], nil
	}

	ctx := a.ctx.Get()
	if ctx == nil {
		return false, fmt.Errorf("application context is unavailable")
	}
	title := "CLI critical command"
	message := fmt.Sprintf("An external CLI request wants to run a critical command on %s:\n\n%s\n\nAllow this?", serverName, truncate(item.Detail, 2000))
	a.nativeDialogMu.Lock()
	defer a.nativeDialogMu.Unlock()
	res, err := runtime.MessageDialog(ctx, runtime.MessageDialogOptions{
		Type:          runtime.QuestionDialog,
		Title:         title,
		Message:       message,
		Buttons:       []string{"Allow", "Deny"},
		DefaultButton: "Deny",
		CancelButton:  "Deny",
	})
	if err != nil {
		return false, err
	}
	// Wails 2.x uses a native Yes/No MessageBox on Windows and ignores custom
	// button labels there. Other platforms return "Allow".
	return res == "Allow" || res == "Yes", nil
}

// cliBatchSummary is the one-line framing above the item list. It states the
// count because the panel itself never truncates the list.
func cliBatchSummary(serverName string, count int, language string) string {
	if isChineseLanguage(language) {
		return fmt.Sprintf("外部 CLI 请求在 %s 上执行 %d 条命令", serverName, count)
	}
	return fmt.Sprintf("An external CLI request wants to run %d command(s) on %s", count, serverName)
}

func cliCriticalSummary(serverName, language string) string {
	if isChineseLanguage(language) {
		return fmt.Sprintf("外部 CLI 请求在 %s 上执行一条关键命令", serverName)
	}
	return fmt.Sprintf("An external CLI request wants to run a critical command on %s", serverName)
}

// authorizeCliCopy requires both endpoints to be inside their trust windows.
// ctx is the requesting client's: the copy prompt is a long wait, and a client
// that has gone must not be reported as having approved a transfer nobody is
// waiting for.
func (a *App) authorizeCliCopy(ctx context.Context, source, destination types.Profile, description string) cliApprovalDecision {
	now := time.Now()
	if a.cliProfilesTrustedNow([]string{source.ID, destination.ID}, now) {
		return cliApprovalDecision{Allowed: true, Source: cliApprovalTimedTrust}
	}
	serverName := cliProfileName(source) + " -> " + cliProfileName(destination)
	return cliApprovalDecision{
		Allowed: a.confirmCliExecutionCtx(ctx, serverName, description),
		Source:  cliApprovalUser,
	}
}

// cliProfilesTrustedNow re-reads profiles at the authorization boundary. A UI
// emergency revoke that commits before this short read therefore takes effect
// immediately; storage failures fail closed into native approval.
func (a *App) cliProfilesTrustedNow(profileIDs []string, now time.Time) bool {
	trusted, _ := a.cliProfilesTrustStateNow(profileIDs, now)
	return trusted
}

func (a *App) cliProfilesTrustStateNow(profileIDs []string, now time.Time) (bool, bool) {
	if a.store == nil || len(profileIDs) == 0 {
		return false, false
	}
	a.profilesMu.Lock()
	profiles, err := a.ListProfiles()
	a.profilesMu.Unlock()
	if err != nil {
		if a.log != nil {
			a.log.ErrorFields("CLI trust state could not be read", logger.LogFields{"error": err.Error()})
		}
		return false, false
	}
	wanted := make(map[string]bool, len(profileIDs))
	full := true
	for _, id := range profileIDs {
		if id == "" {
			return false, false
		}
		wanted[id] = true
	}
	for _, profile := range profiles {
		if wanted[profile.ID] && cliProfileTrustActive(profile, now) {
			full = full && cliProfileFullTrustActive(profile, now)
			delete(wanted, profile.ID)
		}
	}
	return len(wanted) == 0, len(wanted) == 0 && full
}

func (a *App) flushCliApprovalBatch(key string) {
	a.cliApprovalMu.Lock()
	batch := a.cliApprovals[key]
	if batch == nil {
		a.cliApprovalMu.Unlock()
		return
	}
	delete(a.cliApprovals, key)
	requests := append([]*cliApprovalRequest(nil), batch.requests...)
	a.cliApprovalMu.Unlock()

	// Drop callers that already went away. Prompting for them would ask the user
	// to review commands nobody is waiting for, and the command must not run.
	live := requests[:0]
	for _, req := range requests {
		if req.ctx != nil && req.ctx.Err() != nil {
			req.result <- false
			close(req.result)
			continue
		}
		live = append(live, req)
	}
	requests = live
	if len(requests) == 0 {
		return
	}

	items := make([]cliApprovalItem, 0, len(requests))
	callers := make([]context.Context, 0, len(requests))
	for i, req := range requests {
		item := req.item
		item.ID = fmt.Sprintf("cmd-%d", i)
		items = append(items, item)
		callers = append(callers, req.ctx)
	}
	approved := a.confirmCliBatch(batch.serverName, items, callers)
	for i, req := range requests {
		req.result <- approved[i]
		close(req.result)
	}
}

// confirmCliBatch resolves a batch of items, one verdict per item so the review
// panel can accept a subset. callers carries the requesting clients' contexts
// so the panel can be dismissed once none of them is waiting any more.
// cliConfirmBatchFn, when set, is the legacy all-or-nothing test seam and
// answers for every item at once.
func (a *App) confirmCliBatch(serverName string, items []cliApprovalItem, callers []context.Context) []bool {
	if a.cliConfirmBatchFn != nil {
		texts := make([]string, 0, len(items))
		for _, item := range items {
			// nativeText, not Text: the seam stands in for the native dialog,
			// which has always been shown the formatted explanation.
			texts = append(texts, item.nativeText())
		}
		return repeatBool(a.cliConfirmBatchFn(serverName, texts), len(items))
	}
	return a.confirmCliExecutionBatchNative(serverName, items, callers)
}

func repeatBool(value bool, count int) []bool {
	out := make([]bool, count)
	for i := range out {
		out[i] = value
	}
	return out
}

// confirmCliExecutionBatchNative reviews a batch of items. It prefers the
// in-app panel and falls back to the native dialog when the panel is
// unavailable, so a renderer that is missing or wedged degrades to the old
// prompt rather than silently denying.
func (a *App) confirmCliExecutionBatchNative(serverName string, items []cliApprovalItem, callers []context.Context) []bool {
	if len(items) == 0 {
		return nil
	}
	panelCtx, cancelPanel := liveRequestsContext(callers)
	defer cancelPanel()
	if result, ok := a.requestCliApprovalPanel(panelCtx, cliApprovalPanelRequest{
		Source:  "cli",
		Server:  serverName,
		Summary: cliBatchSummary(serverName, len(items), a.uiLanguage()),
		Items:   items,
	}); ok {
		return result.mask(items)
	}
	return repeatBool(a.confirmCliExecutionBatchDialog(serverName, items), len(items))
}

// confirmCliExecutionBatchDialog is the native fallback for a batch. It is
// reached only when the in-app panel cannot serve the request.
func (a *App) confirmCliExecutionBatchDialog(serverName string, items []cliApprovalItem) bool {
	ctx := a.ctx.Get()
	if ctx == nil || len(items) == 0 {
		return false
	}
	texts := make([]string, 0, len(items))
	for _, item := range items {
		texts = append(texts, item.nativeText())
	}
	title := "CLI wants to run commands"
	buttons := []string{"Allow all", "Deny"}
	message := fmt.Sprintf("An external CLI request wants to run %d command(s) on %s:\n\n%s\n\nAllow all of these?", len(items), serverName, formatApprovalList(texts))
	if len(items) == 1 {
		title = "CLI wants to run a command"
		buttons = []string{"Allow", "Deny"}
		message = fmt.Sprintf("An external CLI request wants to run this command on %s:\n\n%s\n\nAllow this?", serverName, truncate(texts[0], 2000))
	}
	a.nativeDialogMu.Lock()
	defer a.nativeDialogMu.Unlock()
	res, err := runtime.MessageDialog(ctx, runtime.MessageDialogOptions{
		Type:          runtime.QuestionDialog,
		Title:         title,
		Message:       message,
		Buttons:       buttons,
		DefaultButton: "Deny",
		CancelButton:  "Deny",
	})
	if err != nil {
		a.log.ErrorFields("CLI confirm dialog failed", logger.LogFields{"error": err.Error()})
		return false
	}
	return res == "Allow all" || res == "Allow" || res == "Yes"
}

func cliProfileName(profile types.Profile) string {
	return strings.TrimSpace(profile.CliAlias)
}

func isAuthorizedCliRequest(r *http.Request, token string) bool {
	if token == "" {
		return false
	}
	provided := strings.TrimSpace(r.Header.Get("X-GxShell-CLI-Token"))
	if auth := strings.TrimSpace(r.Header.Get("Authorization")); auth != "" {
		parts := strings.SplitN(auth, " ", 2)
		if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
			provided = strings.TrimSpace(parts[1])
		}
	}
	if provided == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(token)) == 1
}

func loadOrCreateCliToken(dataDir string) (string, error) {
	path := filepath.Join(dataDir, cliTokenFilename)
	if raw, err := os.ReadFile(path); err == nil {
		if !cliTokenFilePermsOK(path) {
			// The token may have been readable by other local users;
			// rotate it instead of trusting the existing value.
			_ = os.Remove(path)
		} else if token := strings.TrimSpace(string(raw)); token != "" {
			return token, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}

	token, err := newCliToken()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", err
	}
	if err := os.WriteFile(path, []byte(token+"\n"), 0600); err != nil {
		return "", err
	}
	return token, nil
}

// cliTokenFilePermsOK reports whether the token file is only accessible by the
// current user. On Windows, Unix permission bits are not meaningful (access is
// controlled by NTFS ACLs), so the check is skipped there.
func cliTokenFilePermsOK(path string) bool {
	if goruntime.GOOS == "windows" {
		return true
	}
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	return info.Mode().Perm()&0o077 == 0
}

func newCliToken() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

func writeCliJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeCliError(w http.ResponseWriter, status int, kind string, message string) {
	outcome := "client_error"
	if kind == "validation" || kind == "script_input_required" {
		outcome = "validation_error"
	} else if kind == "blocked" {
		outcome = "blocked"
	}
	writeCliJSON(w, status, map[string]any{"error": message, "errorKind": kind, "outcome": outcome, "blocked": kind == "blocked"})
}
