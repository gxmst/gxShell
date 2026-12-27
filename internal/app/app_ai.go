package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"gxShell/backend/ai"
	"gxShell/backend/logger"
	"gxShell/backend/types"

	runtime "gxShell/internal/desktop"
)

// LogFields is an alias for structured logging.
type LogFields = logger.LogFields

const (
	aiToolTimeout          = 20 * time.Second
	aiToolOutputLimit      = 128 * 1024
	aiToolAuthorizationTTL = 15 * time.Minute
	aiChatTimeout          = 5 * time.Minute
	aiMaxParallelTools     = 4
)

type activeAiChat struct {
	chatID    string
	cancel    context.CancelFunc
	cancelled bool
}

type activeAiChatKey struct {
	app       *App
	requestID string
}

// activeAiChats intentionally lives next to the AI entry points instead of on
// App. Keeping this short-lived registry self-contained avoids coupling App's
// lifecycle struct to renderer request bookkeeping; entries are always removed
// when their request goroutine exits.
var activeAiChats = struct {
	sync.Mutex
	items map[activeAiChatKey]*activeAiChat
}{items: make(map[activeAiChatKey]*activeAiChat)}

func registerActiveAiChat(app *App, chatID, requestID string, cancel context.CancelFunc) (*activeAiChat, bool) {
	key := activeAiChatKey{app: app, requestID: requestID}
	activeAiChats.Lock()
	defer activeAiChats.Unlock()
	if _, exists := activeAiChats.items[key]; exists {
		return nil, false
	}
	entry := &activeAiChat{chatID: chatID, cancel: cancel}
	activeAiChats.items[key] = entry
	return entry, true
}

func unregisterActiveAiChat(app *App, requestID string, entry *activeAiChat) {
	key := activeAiChatKey{app: app, requestID: requestID}
	activeAiChats.Lock()
	defer activeAiChats.Unlock()
	if activeAiChats.items[key] == entry {
		delete(activeAiChats.items, key)
	}
}

func cancelActiveAiChat(app *App, chatID, requestID string) bool {
	key := activeAiChatKey{app: app, requestID: requestID}
	activeAiChats.Lock()
	entry := activeAiChats.items[key]
	if entry == nil || entry.chatID != chatID || entry.cancelled {
		activeAiChats.Unlock()
		return false
	}
	entry.cancelled = true
	cancel := entry.cancel
	activeAiChats.Unlock()
	cancel()
	return true
}

type aiChatEvent struct {
	ChatID           string           `json:"chatId"`
	RequestID        string           `json:"requestId"`
	Content          string           `json:"content,omitempty"`
	ReasoningContent string           `json:"reasoningContent,omitempty"`
	Finish           bool             `json:"finish,omitempty"`
	Cancelled        bool             `json:"cancelled,omitempty"`
	Error            string           `json:"error,omitempty"`
	PromptTokens     int              `json:"promptTokens,omitempty"`
	CompletionTokens int              `json:"completionTokens,omitempty"`
	ToolCalls        []map[string]any `json:"toolCalls,omitempty"`
}

// SaveAiConfig saves AI provider configuration and API key.
func (a *App) SaveAiConfig(provider, apiKey, endpoint, model string) error {
	if err := ai.ValidateConfig(ai.Config{Provider: ai.Provider(provider), Endpoint: endpoint}); err != nil {
		return err
	}
	// Detect masked API key and preserve existing key
	if strings.Contains(apiKey, "****") {
		existing := a.ai.GetConfig()
		if !sameAiEndpoint(existing, provider, endpoint) {
			return fmt.Errorf("enter an API key for the new protocol or API address")
		}
		apiKey = existing.APIKey
	}

	a.log.InfoFields("SaveAiConfig", LogFields{
		"provider":  provider,
		"model":     model,
		"endpoint":  endpoint,
		"apiKeyLen": len(apiKey),
	})

	a.ai.UpdateConfig(ai.Config{
		Provider: ai.Provider(provider),
		APIKey:   apiKey,
		Endpoint: endpoint,
		Model:    model,
	})

	a.settingsMu.Lock()
	defer a.settingsMu.Unlock()
	settings, err := a.store.GetSettings()
	if err != nil {
		a.log.ErrorFields("SaveAiConfig: failed to read settings", LogFields{"error": err.Error()})
		return err
	}

	// Store API key in secure storage
	if apiKey == "" {
		a.secrets.Delete(aiConfigSecretID)
	} else if err := a.secrets.SavePassword(aiConfigSecretID, apiKey); err != nil {
		a.log.ErrorFields("SaveAiConfig: failed to save API key", LogFields{"error": err.Error()})
		return err
	}

	// Save non-sensitive config to settings
	settings.Ai = types.AiConfig{
		Provider: provider,
		Endpoint: endpoint,
		Model:    model,
	}
	if err := a.store.SaveSettings(settings); err != nil {
		a.log.ErrorFields("SaveAiConfig: failed to save settings", LogFields{"error": err.Error()})
		return err
	}

	a.log.Info("SaveAiConfig: saved to file successfully")
	return nil
}

// GetAiConfig returns AI configuration with masked API key.
func (a *App) GetAiConfig() types.AiConfig {
	cfg := a.ai.GetConfig()
	maskedKey := ""
	if cfg.APIKey != "" {
		if len(cfg.APIKey) > 8 {
			maskedKey = cfg.APIKey[:4] + "****" + cfg.APIKey[len(cfg.APIKey)-4:]
		} else {
			maskedKey = "****"
		}
	}
	return types.AiConfig{
		Provider: string(cfg.Provider),
		APIKey:   maskedKey,
		Endpoint: cfg.Endpoint,
		Model:    cfg.Model,
	}
}

// AiChat starts a new AI conversation with context timeout.
func (a *App) AiChat(req types.AiChatRequest) error {
	return a.startAiChat(req, false)
}

// AiContinueChat continues an existing AI conversation with tool results.
func (a *App) AiContinueChat(req types.AiChatRequest) error {
	return a.startAiChat(req, true)
}

// CancelAiChat cancels one exact renderer request. chatID is checked as well as
// requestID so stale UI state cannot accidentally stop a different chat.
func (a *App) CancelAiChat(chatID, requestID string) bool {
	if strings.TrimSpace(chatID) == "" || strings.TrimSpace(requestID) == "" {
		return false
	}
	return cancelActiveAiChat(a, chatID, requestID)
}

func validateAiChatRequest(req types.AiChatRequest) error {
	if strings.TrimSpace(req.ChatID) == "" {
		return fmt.Errorf("chatId is required")
	}
	if strings.TrimSpace(req.RequestID) == "" {
		return fmt.Errorf("requestId is required")
	}
	if len(req.Messages) == 0 {
		return fmt.Errorf("at least one message is required")
	}
	if req.EnableTools && strings.TrimSpace(req.SessionID) == "" {
		return fmt.Errorf("sessionId is required when AI tools are enabled")
	}
	return nil
}

func (a *App) startAiChat(req types.AiChatRequest, continuing bool) error {
	if err := validateAiChatRequest(req); err != nil {
		return err
	}

	parent := a.ctx.Get()
	if parent == nil {
		parent = context.Background()
	}
	ctx, cancel := context.WithTimeout(parent, aiChatTimeout)
	entry, ok := registerActiveAiChat(a, req.ChatID, req.RequestID, cancel)
	if !ok {
		cancel()
		return fmt.Errorf("AI request %q is already active", req.RequestID)
	}

	cfg := a.ai.GetConfig()
	a.log.InfoFields("AI chat request", LogFields{
		"provider":   cfg.Provider,
		"model":      cfg.Model,
		"endpoint":   cfg.Endpoint,
		"session":    req.SessionID,
		"chat":       req.ChatID,
		"request":    req.RequestID,
		"continue":   continuing,
		"tools":      req.EnableTools,
		"msgs":       len(req.Messages),
		"contextLen": len(req.Context),
	})

	go func() {
		defer cancel()
		defer unregisterActiveAiChat(a, req.RequestID, entry)
		// The provider's response is untrusted input parsed in this goroutine,
		// and nothing below this point recovers. A panic here would take the
		// whole process down — every SSH session with it — so it is contained
		// and reported as an ordinary chat failure. The detail goes to the log,
		// not to the renderer.
		defer func() {
			recovered := recover()
			if recovered == nil {
				return
			}
			a.log.ErrorFields("AI chat panicked", LogFields{
				"chat":    req.ChatID,
				"request": req.RequestID,
				"panic":   fmt.Sprintf("%v", recovered),
			})
			emitCtx := a.ctx.Get()
			if emitCtx == nil {
				return
			}
			runtime.EventsEmit(emitCtx, "ai:error", aiChatEvent{
				ChatID:    req.ChatID,
				RequestID: req.RequestID,
				Finish:    true,
				Error:     "The AI request failed unexpectedly. See the log for details.",
			})
		}()

		// Protect before history compaction: clipping an undiscovered secret
		// first could leave a fragment that exact-value matching cannot recognise.
		aiReq := a.protectAIRequest(cfg, toUncompactedAiChatRequest(req))
		compactAiToolResults(aiReq.Messages)
		err := a.ai.ChatWithContext(ctx, aiReq, func(resp ai.ChatResponse) {
			emitCtx := a.ctx.Get()
			if emitCtx == nil {
				return
			}
			event := aiChatEvent{
				ChatID:           req.ChatID,
				RequestID:        req.RequestID,
				Content:          resp.Content,
				ReasoningContent: resp.ReasoningContent,
				Finish:           resp.Finish,
				PromptTokens:     resp.PromptTk,
				CompletionTokens: resp.CompleteTk,
			}
			if len(resp.ToolCalls) > 0 {
				if req.EnableTools {
					a.registerAuthorizedAiToolCalls(req.SessionID, resp.ToolCalls)
				}
				event.ToolCalls = serializeAiToolCalls(resp.ToolCalls)
			}
			runtime.EventsEmit(emitCtx, "ai:chunk", event)
		})

		emitCtx := a.ctx.Get()
		if err == nil || emitCtx == nil {
			return
		}
		cancelled := errors.Is(ctx.Err(), context.Canceled) || errors.Is(err, context.Canceled)
		if !cancelled {
			a.log.ErrorFields("AI chat error", LogFields{
				"chat":    req.ChatID,
				"request": req.RequestID,
				"error":   err.Error(),
			})
		}
		runtime.EventsEmit(emitCtx, "ai:error", aiChatEvent{
			ChatID:    req.ChatID,
			RequestID: req.RequestID,
			Finish:    true,
			Cancelled: cancelled,
			Error:     err.Error(),
		})
	}()

	return nil
}

func toAiChatRequest(req types.AiChatRequest) ai.ChatRequest {
	aiReq := toUncompactedAiChatRequest(req)
	compactAiToolResults(aiReq.Messages)
	return aiReq
}

func toUncompactedAiChatRequest(req types.AiChatRequest) ai.ChatRequest {
	aiReq := ai.ChatRequest{
		Messages:    make([]ai.Message, len(req.Messages)),
		Context:     req.Context,
		EnableTools: req.EnableTools,
	}
	for i, message := range req.Messages {
		aiReq.Messages[i] = ai.Message{
			Role:             message.Role,
			Content:          message.Content,
			ReasoningContent: message.ReasoningContent,
			ToolCallID:       message.ToolCallID,
		}
		for _, toolCall := range message.ToolCalls {
			aiReq.Messages[i].ToolCalls = append(aiReq.Messages[i].ToolCalls, ai.ToolCall{
				ID:   toolCall.ID,
				Type: toolCall.Type,
				Function: ai.FunctionCall{
					Name:      toolCall.Function.Name,
					Arguments: toolCall.Function.Arguments,
				},
				ThoughtSignature: toolCall.ThoughtSignature,
			})
		}
	}
	return aiReq
}

func serializeAiToolCalls(toolCalls []ai.ToolCall) []map[string]any {
	result := make([]map[string]any, len(toolCalls))
	for i, toolCall := range toolCalls {
		result[i] = map[string]any{
			"id":               toolCall.ID,
			"type":             toolCall.Type,
			"thoughtSignature": toolCall.ThoughtSignature,
			"function": map[string]any{
				"name":      toolCall.Function.Name,
				"arguments": toolCall.Function.Arguments,
			},
		}
	}
	return result
}

type aiToolExecutionPlan struct {
	SessionID    string
	ToolCallID   string
	ToolName     string
	Target       string
	Command      string
	Shell        string
	SecretValues map[string]string
	SecretRefs   map[string]string
	SecretNames  []string
	Detail       string
	EmptyMessage string
}

// AiExecuteTool executes one authorized AI tool call after user confirmation.
func (a *App) AiExecuteTool(sessionID string, toolCallID string) string {
	results := a.AiExecuteTools(sessionID, []string{toolCallID})
	if output, ok := results[toolCallID]; ok {
		return output
	}
	return "BLOCKED: missing AI tool result"
}

// AiExecuteTools executes multiple authorized AI tool calls after one native
// confirmation. Independent commands are run in parallel after approval.
func (a *App) AiExecuteTools(sessionID string, toolCallIDs []string) map[string]string {
	results := map[string]string{}
	if sessionID == "" || len(toolCallIDs) == 0 {
		return results
	}

	plans := make([]aiToolExecutionPlan, 0, len(toolCallIDs))
	var failures []terminalAutomationEvent
	for _, toolCallID := range toolCallIDs {
		toolCall, err := a.claimAuthorizedAiToolCall(sessionID, toolCallID)
		if err != nil {
			a.log.ErrorFields("AI tool authorization failed", LogFields{
				"session":    sessionID,
				"toolCallID": toolCallID,
				"error":      err.Error(),
			})
			results[toolCallID] = "BLOCKED: " + err.Error()
			failures = append(failures, terminalAutomationEvent{Error: results[toolCallID]})
			continue
		}
		a.log.InfoFields("AI execute authorized tool", LogFields{
			"session":    sessionID,
			"toolCallID": toolCallID,
			"tool":       toolCall.ToolName,
			// The arguments are model output, so a password or a token can sit
			// inline in them (`mysql -pPASS`, `curl -H 'Authorization: Bearer …'`).
			// Redact them the same way the command itself is redacted below,
			// rather than writing the raw JSON to the log file.
			"args": truncate(logger.RedactKnownSecrets(toolCall.Arguments, nil), 200),
		})
		plan, output, ok := a.prepareAiToolExecution(toolCall)
		if !ok {
			results[toolCall.ToolCallID] = output
			if toolCall.ToolName != "search_runbooks" {
				failures = append(failures, terminalAutomationEvent{
					Tool:    toolCall.ToolName,
					Command: logger.RedactKnownSecrets(plan.Command, nil),
					Error:   logger.RedactKnownSecrets(output, nil),
				})
			}
			continue
		}
		plans = append(plans, plan)
	}

	targetLabel := sessionID
	if a.ssh != nil {
		if info, err := a.ssh.Get(sessionID); err == nil && strings.TrimSpace(info.Name) != "" {
			targetLabel = info.Name
		}
	}
	for i := range plans {
		plans[i].SessionID = sessionID
		plans[i].Target = targetLabel
	}
	// Split local read-only tools (such as search_runbooks) from remote tools
	// that require user approval and SSH execution.
	remotePlans := make([]aiToolExecutionPlan, 0, len(plans))
	for _, plan := range plans {
		if plan.ToolName == "search_runbooks" {
			results[plan.ToolCallID] = a.executeLocalRunbookSearch(plan.Detail)
			continue
		}
		remotePlans = append(remotePlans, plan)
	}
	// A call rejected before approval still has an outcome in the same batch.
	// Emit only a final event for it: there was no SSH execution to start.
	batch := terminalAutomationBatch{BatchID: types.NewID("ai-batch"), BatchSize: len(remotePlans) + len(failures)}
	for _, event := range failures {
		event.terminalAutomationBatch = batch
		event.SessionID = sessionID
		event.Source = "ai"
		event.Phase = "failed"
		event.ActivityID = types.NewID("ai")
		a.emitTerminalAutomation(event)
	}
	if len(remotePlans) == 0 {
		return results
	}
	plans = remotePlans
	// The panel can accept a subset, so each plan is checked individually
	// instead of collapsing the whole batch to one verdict.
	approved := a.confirmAiToolExecutionBatch(plans)
	allowed := make([]aiToolExecutionPlan, 0, len(plans))
	for i, plan := range plans {
		if i < len(approved) && approved[i] {
			allowed = append(allowed, plan)
			continue
		}
		results[plan.ToolCallID] = "BLOCKED: user declined execution"
		a.emitTerminalAutomation(terminalAutomationEvent{
			terminalAutomationBatch: batch,
			ActivityID:              types.NewID("ai"), SessionID: sessionID, Source: "ai", Phase: "cancelled",
			Tool: plan.ToolName, Command: logger.RedactKnownSecrets(plan.Command, nil),
		})
	}
	if len(allowed) == 0 {
		return results
	}
	plans = allowed

	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, aiMaxParallelTools)
	for _, plan := range plans {
		plan := plan
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			output := a.executeAiToolPlan(sessionID, plan, batch)
			mu.Lock()
			results[plan.ToolCallID] = output
			mu.Unlock()
		}()
	}
	wg.Wait()
	return results
}

func (a *App) prepareAiToolExecution(toolCall authorizedAIToolCall) (aiToolExecutionPlan, string, bool) {
	switch toolCall.ToolName {
	case "execute_command":
		var args struct {
			Command string            `json:"command"`
			Shell   string            `json:"shell,omitempty"`
			Secrets map[string]string `json:"secrets,omitempty"`
		}
		if err := json.Unmarshal([]byte(toolCall.Arguments), &args); err != nil {
			return aiToolExecutionPlan{}, "Error parsing command arguments: " + err.Error(), false
		}
		if reason, ok := validateAiToolCommand(args.Command); !ok {
			fields := logger.CommandAuditFields(args.Command)
			fields["reason"] = reason
			a.log.ErrorFields("AI tool command blocked", fields)
			return aiToolExecutionPlan{Command: args.Command}, "BLOCKED: " + reason, false
		}
		if args.Shell == "" {
			args.Shell = "sh"
		}
		if !isAllowedCliShell(args.Shell) {
			return aiToolExecutionPlan{Command: args.Command}, "BLOCKED: script shell must be one of: sh, bash, dash, zsh, ksh", false
		}
		secretNames, err := cliSecretReferenceNames(args.Secrets)
		if err != nil {
			return aiToolExecutionPlan{Command: args.Command}, "Error resolving named secret: invalid binding", false
		}
		detail := logger.RedactKnownSecrets(args.Command, nil)
		if len(secretNames) > 0 {
			detail += "\nNamed secrets: " + strings.Join(secretNames, ", ") + " (values hidden)"
		}
		return aiToolExecutionPlan{
			ToolCallID:   toolCall.ToolCallID,
			ToolName:     toolCall.ToolName,
			Command:      args.Command,
			Shell:        args.Shell,
			SecretRefs:   args.Secrets,
			SecretNames:  secretNames,
			Detail:       detail,
			EmptyMessage: "(command produced no output)",
		}, "", true

	case "read_file":
		var args struct {
			Path string `json:"path"`
		}
		if err := json.Unmarshal([]byte(toolCall.Arguments), &args); err != nil {
			return aiToolExecutionPlan{}, "Error parsing file path arguments: " + err.Error(), false
		}
		cmd := "cat " + shellescape(args.Path)
		if reason, ok := validateAiToolCommand(cmd); !ok {
			a.log.ErrorFields("AI tool file read blocked", LogFields{"path": args.Path, "reason": reason})
			return aiToolExecutionPlan{Command: cmd}, "BLOCKED: " + reason, false
		}
		return aiToolExecutionPlan{
			ToolCallID:   toolCall.ToolCallID,
			ToolName:     toolCall.ToolName,
			Command:      cmd,
			Detail:       args.Path,
			EmptyMessage: "(file is empty)",
		}, "", true

	case "search_runbooks":
		var args struct {
			Query string `json:"query"`
		}
		if err := json.Unmarshal([]byte(toolCall.Arguments), &args); err != nil {
			return aiToolExecutionPlan{}, "Error parsing runbook query: " + err.Error(), false
		}
		return aiToolExecutionPlan{
			ToolCallID: toolCall.ToolCallID,
			ToolName:   toolCall.ToolName,
			Detail:     strings.TrimSpace(args.Query),
		}, "", true

	default:
		return aiToolExecutionPlan{}, "Unknown tool: " + toolCall.ToolName, false
	}
}

func validateAiToolCommand(command string) (string, bool) {
	if block, blocked := checkCommandPreflightBlock(command); blocked {
		return block.Message(), false
	}
	return "", true
}

func (a *App) executeAiToolPlan(sessionID string, plan aiToolExecutionPlan, batch terminalAutomationBatch) string {
	event := terminalAutomationEvent{
		terminalAutomationBatch: batch,
		SessionID:               sessionID, Source: "ai", Tool: plan.ToolName, Command: logger.RedactKnownSecrets(plan.Command, nil),
	}
	values, _, err := a.resolveCliSecretRefs(plan.SecretRefs)
	if err != nil {
		event.ActivityID = types.NewID("ai")
		event.Phase = "failed"
		event.Error = "BLOCKED: named credential could not be resolved after approval"
		a.emitTerminalAutomation(event)
		return event.Error
	}
	plan.SecretValues = values
	activityID := a.beginTerminalAutomationDetails(event)
	// No caller context reaches this point (plans run from their own worker
	// goroutines); the exec timeout remains the effective bound.
	execCommand := plan.Command
	var stdin *string
	if len(plan.SecretValues) > 0 {
		execCommand = plan.Shell + " -s"
		script := buildSecretExecutionScript(plan.SecretValues, plan.Command, "")
		stdin = &script
	}
	result, err := a.ssh.ExecuteCommandResultStream(context.Background(), sessionID, execCommand, stdin, aiToolTimeout, aiToolOutputLimit, nil)
	a.protectCredentialResult(&result, plan.Command)
	terminalOutput := result.DisplayOutput()
	var output string
	if err != nil {
		if plan.ToolName == "read_file" {
			output = "Error reading file: " + err.Error()
		} else {
			output = "Error executing command: " + err.Error()
		}
	} else if result.DisplayOutput() == "" {
		output = plan.EmptyMessage
	} else {
		output = result.DisplayOutput()
	}
	errorText := ""
	if err != nil {
		errorText = err.Error()
	} else if result.Error != "" {
		errorText = result.Error
	}
	errorText = a.protectCredentialTexts(errorText)[0]
	a.finishTerminalAutomation(sessionID, activityID, "ai", plan.ToolName, terminalOutput, errorText, result)
	a.log.InfoFields("AI tool result", LogFields{
		"tool":      plan.ToolName,
		"outputLen": len(output),
	})
	return a.protectCredentialTexts(output)[0]
}

// GetAiUsage returns cumulative token usage statistics.
func (a *App) GetAiUsage() types.AiTokenUsage {
	u := a.ai.GetUsage()
	return types.AiTokenUsage{
		PromptTokens:     u.PromptTokens,
		CompletionTokens: u.CompletionTokens,
		TotalTokens:      u.TotalTokens,
	}
}

// ResetAiUsage resets the token usage counters.
func (a *App) ResetAiUsage() {
	a.ai.ResetUsage()
}

// ListAiModels fetches available models from the AI provider.
func (a *App) ListAiModels(provider, apiKey, endpoint string) ([]string, error) {
	if strings.Contains(apiKey, "****") {
		existing := a.ai.GetConfig()
		if !sameAiEndpoint(existing, provider, endpoint) {
			return nil, fmt.Errorf("enter an API key for the new protocol or API address")
		}
		apiKey = existing.APIKey
	}
	return a.ai.ListModels(ai.Config{
		Provider: ai.Provider(provider),
		APIKey:   apiKey,
		Endpoint: endpoint,
	})
}

func sameAiEndpoint(existing ai.Config, provider, endpoint string) bool {
	normalize := func(p string) string {
		if p == "" || p == "custom" {
			return "openai"
		}
		return p
	}
	return normalize(string(existing.Provider)) == normalize(provider) && strings.TrimRight(existing.Endpoint, "/") == strings.TrimRight(endpoint, "/")
}

// registerAuthorizedAiToolCalls records the tool calls the model requested this
// turn as backend-authorized, delegating to the trust ledger. See aiToolRegistry.
func (a *App) registerAuthorizedAiToolCalls(sessionID string, toolCalls []ai.ToolCall) {
	a.aiTools.register(sessionID, toolCalls)
}

// claimAuthorizedAiToolCall consumes a one-time authorization for execution.
func (a *App) claimAuthorizedAiToolCall(sessionID string, toolCallID string) (authorizedAIToolCall, error) {
	return a.aiTools.claim(sessionID, toolCallID)
}

// discardAuthorizedAiToolCalls removes all authorized tool calls for a session.
func (a *App) discardAuthorizedAiToolCalls(sessionID string) {
	a.aiTools.discard(sessionID)
}

// aiToolAuthorizationKey creates a unique key for tool call authorization.
func aiToolAuthorizationKey(sessionID string, toolCallID string) string {
	return sessionID + "\x00" + toolCallID
}

// isAllowedAiTool checks if a tool name is allowed for AI execution.
func isAllowedAiTool(toolName string) bool {
	return toolName == "execute_command" || toolName == "read_file" || toolName == "search_runbooks"
}

// confirmAiToolExecution shows a confirmation before an AI tool runs against
// the SSH session. It is renderer-callable, so the confirmation is what stands
// between the model and the user's servers; see confirmAiToolExecutionBatch for
// why routing it through the in-app panel does not weaken that.
func (a *App) confirmAiToolExecution(toolName, detail string) bool {
	approved := a.confirmAiToolExecutionBatch([]aiToolExecutionPlan{{
		ToolName: toolName,
		Detail:   detail,
	}})
	return len(approved) == 1 && approved[0]
}

// confirmAiToolExecutionBatch reviews AI tool plans, one verdict per plan so
// the panel can accept a subset.
//
// The panel replaced the native dialog here. That is not a trust-boundary
// change: SendCommandToTerminal and SendCommandToAll (app_terminal.go) already
// let the renderer write arbitrary commands to any live session with no
// confirmation at all, so a compromised renderer never needed to forge a
// dialog click to run something.
func (a *App) confirmAiToolExecutionBatch(plans []aiToolExecutionPlan) []bool {
	if len(plans) == 0 {
		return nil
	}
	language := a.uiLanguage()
	items := make([]cliApprovalItem, 0, len(plans))
	for i, plan := range plans {
		kind := "command"
		text := logger.RedactKnownSecrets(plan.Command, nil)
		cliMode := ""
		if a.ssh != nil {
			if info, err := a.ssh.Get(plan.SessionID); err == nil {
				cliMode = info.CliMode
			}
		}
		assessment := classifyCommandForMode(text, cliMode)
		addNamedCredentialRisk(&assessment, plan.SecretNames)
		if plan.ToolName == "read_file" {
			kind = "read_file"
			text = plan.Detail
			// The classifier scored the generated cat command. The panel shows
			// only the path, so command offsets must not highlight unrelated text.
			assessment.Spans = nil
			if assessment.hasCategory(riskCredential) && text != "" {
				assessment.Spans = []riskSpan{{Start: 0, End: len(text), Class: spanCredential}}
			}
		}
		text = truncate(text, cliApprovalItemTextLimit)
		spans := make([]riskSpan, 0, len(assessment.Spans))
		for _, span := range assessment.Spans {
			if span.Start >= 0 && span.Start < len(text) {
				span.End = min(span.End, len(text))
				spans = append(spans, span)
			}
		}
		riskLines := assessment.riskLinesForLanguage(language)
		items = append(items, cliApprovalItem{
			ID:        fmt.Sprintf("plan-%d", i),
			Kind:      kind,
			Text:      text,
			RiskTier:  assessment.Tier.String(),
			RiskLabel: assessment.Tier.labelForLanguage(language),
			RiskLines: riskLines,
			Spans:     spans,
			Detail:    truncate(formatRiskApprovalForLanguage(plan.Detail, assessment, language, riskLines), cliApprovalItemDetailLimit),
		})
	}
	approved := make([]bool, len(plans))
	for start := 0; start < len(plans); {
		critical := items[start].RiskTier == tierCritical.String()
		end := start + 1
		// As in CLI approvals, each T3 action must be reviewed on its own.
		if !critical {
			for end < len(plans) && items[end].RiskTier != tierCritical.String() {
				end++
			}
		}
		batch := items[start:end]
		if result, ok := a.requestCliApprovalPanel(context.Background(), cliApprovalPanelRequest{
			Source: "ai", Server: plans[start].Target, Critical: critical,
			Summary: aiToolSummary(plans[start:end], language), Items: batch,
		}); ok {
			copy(approved[start:end], result.mask(batch))
		} else {
			fallback := append([]aiToolExecutionPlan(nil), plans[start:end]...)
			for i := range fallback {
				fallback[i].Detail = batch[i].nativeText()
			}
			copy(approved[start:end], repeatBool(a.confirmAiToolExecutionBatchDialog(fallback), len(batch)))
		}
		start = end
	}
	return approved
}

func aiToolSummary(plans []aiToolExecutionPlan, language string) string {
	target := strings.TrimSpace(plans[0].Target)
	if target == "" {
		if isChineseLanguage(language) {
			target = "远程服务器"
		} else {
			target = "the remote server"
		}
	}
	if isChineseLanguage(language) {
		return fmt.Sprintf("AI 助手请求在 %s 上执行 %d 个操作", target, len(plans))
	}
	return fmt.Sprintf("The AI assistant requested %d action(s) on %s", len(plans), target)
}

// confirmAiToolExecutionBatchDialog is the native fallback for AI tool plans.
// It is reached only when the in-app panel cannot serve the request.
func (a *App) confirmAiToolExecutionBatchDialog(plans []aiToolExecutionPlan) bool {
	ctx := a.ctx.Get()
	if ctx == nil {
		return false
	}
	if len(plans) == 0 {
		return false
	}
	title := "AI wants to run tools"
	message := ""
	targetText := "your remote server"
	if strings.TrimSpace(plans[0].Target) != "" {
		targetText = fmt.Sprintf("remote target %q", truncate(plans[0].Target, 120))
	}
	if len(plans) == 1 {
		plan := plans[0]
		var action string
		switch plan.ToolName {
		case "execute_command":
			title = "AI wants to run a command"
			action = "Command"
		case "read_file":
			title = "AI wants to read a file"
			action = "Path"
		default:
			return false
		}
		message = fmt.Sprintf("The AI assistant requested the following on %s:\n\n%s: %s\n\nAllow this?", targetText, action, truncate(plan.Detail, 500))
	} else {
		items := make([]string, 0, len(plans))
		for _, plan := range plans {
			prefix := "Command"
			if plan.ToolName == "read_file" {
				prefix = "Read file"
			}
			items = append(items, prefix+": "+plan.Detail)
		}
		message = fmt.Sprintf("The AI assistant requested %d actions on %s:\n\n%s\n\nAllow all of these?", len(plans), targetText, formatApprovalList(items))
	}
	a.nativeDialogMu.Lock()
	defer a.nativeDialogMu.Unlock()
	buttons := []string{"Allow all", "Deny"}
	if len(plans) == 1 {
		buttons = []string{"Allow", "Deny"}
	}
	res, err := runtime.MessageDialog(ctx, runtime.MessageDialogOptions{
		Type:          runtime.QuestionDialog,
		Title:         title,
		Message:       message,
		Buttons:       buttons,
		DefaultButton: "Deny",
		CancelButton:  "Deny",
	})
	if err != nil {
		a.log.ErrorFields("AI tool confirm dialog failed", LogFields{"error": err.Error()})
		return false
	}
	return res == "Allow all" || res == "Allow" || res == "Yes"
}
