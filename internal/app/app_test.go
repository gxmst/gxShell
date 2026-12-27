package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gxShell/backend/ai"
	"gxShell/backend/config"
	"gxShell/backend/logger"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

func TestAIToolAuthorizationClaimOnce(t *testing.T) {
	app := NewApp()
	app.registerAuthorizedAiToolCalls("sess-1", []ai.ToolCall{
		{
			ID:   "call-1",
			Type: "function",
			Function: ai.FunctionCall{
				Name:      "execute_command",
				Arguments: `{"command":"uptime"}`,
			},
		},
	})

	if _, err := app.claimAuthorizedAiToolCall("sess-2", "call-1"); err == nil {
		t.Fatal("claim from a different session should fail")
	}

	toolCall, err := app.claimAuthorizedAiToolCall("sess-1", "call-1")
	if err != nil {
		t.Fatalf("claimAuthorizedAiToolCall error: %v", err)
	}
	if toolCall.ToolName != "execute_command" || toolCall.Arguments != `{"command":"uptime"}` {
		t.Fatalf("claimed tool = %#v, want execute_command with original arguments", toolCall)
	}

	if _, err := app.claimAuthorizedAiToolCall("sess-1", "call-1"); err == nil {
		t.Fatal("second claim should fail after one-time consumption")
	}
}

func TestAIToolAuthorizationIgnoresUnknownTools(t *testing.T) {
	app := NewApp()
	app.registerAuthorizedAiToolCalls("sess-1", []ai.ToolCall{
		{
			ID:   "call-1",
			Type: "function",
			Function: ai.FunctionCall{
				Name:      "unknown_tool",
				Arguments: `{}`,
			},
		},
	})

	if _, err := app.claimAuthorizedAiToolCall("sess-1", "call-1"); err == nil {
		t.Fatal("unknown tools should not be authorized")
	}
}

func TestAIToolAuthorizationExpires(t *testing.T) {
	app := NewApp()
	key := aiToolAuthorizationKey("sess-1", "call-1")
	// Inject an already-expired authorization straight into the registry ledger
	// (same package, so the unexported map is reachable) to exercise pruning.
	app.aiTools.calls[key] = authorizedAIToolCall{
		SessionID:  "sess-1",
		ToolCallID: "call-1",
		ToolName:   "read_file",
		Arguments:  `{"path":"/var/log/syslog"}`,
		ExpiresAt:  time.Now().Add(-time.Second),
	}

	if _, err := app.claimAuthorizedAiToolCall("sess-1", "call-1"); err == nil {
		t.Fatal("expired tool call should not be claimable")
	}
	if _, ok := app.aiTools.calls[key]; ok {
		t.Fatal("expired tool call should be pruned")
	}
}

func TestDiscardAuthorizedAiToolCalls(t *testing.T) {
	app := NewApp()
	app.registerAuthorizedAiToolCalls("sess-1", []ai.ToolCall{
		{ID: "call-1", Type: "function", Function: ai.FunctionCall{Name: "read_file", Arguments: `{"path":"/tmp/a"}`}},
	})
	app.registerAuthorizedAiToolCalls("sess-2", []ai.ToolCall{
		{ID: "call-2", Type: "function", Function: ai.FunctionCall{Name: "read_file", Arguments: `{"path":"/tmp/b"}`}},
	})

	app.discardAuthorizedAiToolCalls("sess-1")

	if _, err := app.claimAuthorizedAiToolCall("sess-1", "call-1"); err == nil {
		t.Fatal("discarded session tool call should fail")
	}
	if _, err := app.claimAuthorizedAiToolCall("sess-2", "call-2"); err != nil {
		t.Fatalf("other session tool call should remain claimable: %v", err)
	}
}

func TestReadLocalFileRequiresAllowedFile(t *testing.T) {
	app := NewApp()
	dir := t.TempDir()
	path := filepath.Join(dir, "note.md")
	if err := os.WriteFile(path, []byte("# hello"), 0600); err != nil {
		t.Fatal(err)
	}

	if _, err := app.ReadLocalFile(path); err == nil {
		t.Fatal("unallowed file should not be readable")
	}

	allowed := app.allowFile(path)
	got, err := app.ReadLocalFile(allowed)
	if err != nil {
		t.Fatalf("allowed file should be readable: %v", err)
	}
	if got.Content != "# hello" {
		t.Fatalf("content = %+v, want %q", got, "# hello")
	}
}

func TestListMarkdownFilesInDirAuthorizesOnlyMarkdownSiblings(t *testing.T) {
	app := NewApp()
	dir := t.TempDir()
	first := filepath.Join(dir, "first.md")
	second := filepath.Join(dir, "second.MD")
	text := filepath.Join(dir, "notes.txt")
	for path, content := range map[string]string{
		first:  "# first",
		second: "# second",
		text:   "plain text",
	} {
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}

	app.allowFile(first)
	files, err := app.ListMarkdownFilesInDir(first)
	if err != nil {
		t.Fatalf("ListMarkdownFilesInDir error: %v", err)
	}
	if len(files) != 2 {
		t.Fatalf("markdown files = %#v, want 2 files", files)
	}
	if _, err := app.ReadLocalFile(second); err != nil {
		t.Fatalf("markdown sibling should be authorized: %v", err)
	}
	if _, err := app.ReadLocalFile(text); err == nil {
		t.Fatal("non-markdown sibling should not be authorized")
	}
}

func TestListMarkdownFilesInDirRejectsNonMarkdownFile(t *testing.T) {
	app := NewApp()
	path := filepath.Join(t.TempDir(), "notes.txt")
	if err := os.WriteFile(path, []byte("plain text"), 0600); err != nil {
		t.Fatal(err)
	}
	app.allowFile(path)

	if _, err := app.ListMarkdownFilesInDir(path); err == nil {
		t.Fatal("non-markdown file should be rejected")
	}
}

func TestListTextFilesInDirAuthorizesSupportedTextSiblings(t *testing.T) {
	app := NewApp()
	dir := t.TempDir()
	readme := filepath.Join(dir, "readme.md")
	notes := filepath.Join(dir, "notes.txt")
	logFile := filepath.Join(dir, "service.log")
	binary := filepath.Join(dir, "image.bin")
	for path, content := range map[string]string{
		readme:  "# readme",
		notes:   "plain text",
		logFile: "log line",
		binary:  "binary-ish",
	} {
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}

	app.allowFile(readme)
	files, err := app.ListTextFilesInDir(readme)
	if err != nil {
		t.Fatalf("ListTextFilesInDir error: %v", err)
	}
	if len(files) != 3 {
		t.Fatalf("text files = %#v, want 3 files", files)
	}
	for _, path := range []string{notes, logFile} {
		if _, err := app.ReadLocalFile(path); err != nil {
			t.Fatalf("text sibling %s should be authorized: %v", filepath.Base(path), err)
		}
	}
	if _, err := app.ReadLocalFile(binary); err == nil {
		t.Fatal("unsupported sibling should not be authorized")
	}
}

func TestResolveLocalMarkdownLinkAuthorizesRelativeChild(t *testing.T) {
	app := NewApp()
	dir := t.TempDir()
	base := filepath.Join(dir, "readme.md")
	childDir := filepath.Join(dir, "docs")
	child := filepath.Join(childDir, "next.md")
	if err := os.MkdirAll(childDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(base, []byte("[next](docs/next.md)"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(child, []byte("# next"), 0600); err != nil {
		t.Fatal(err)
	}

	app.allowFile(base)
	got, err := app.ResolveLocalMarkdownLink(base, "docs/next.md#intro")
	if err != nil {
		t.Fatalf("ResolveLocalMarkdownLink error: %v", err)
	}
	if filepath.Clean(got) != filepath.Clean(child) {
		t.Fatalf("resolved path = %q, want %q", got, child)
	}
	if _, err := app.ReadLocalFile(child); err != nil {
		t.Fatalf("resolved markdown should be authorized: %v", err)
	}
}

func TestReadLocalMarkdownResourceDataURLRejectsParentTraversal(t *testing.T) {
	app := NewApp()
	dir := t.TempDir()
	docDir := filepath.Join(dir, "docs")
	if err := os.MkdirAll(docDir, 0700); err != nil {
		t.Fatal(err)
	}
	base := filepath.Join(docDir, "readme.md")
	outside := filepath.Join(dir, "secret.png")
	if err := os.WriteFile(base, []byte("![x](../secret.png)"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(outside, []byte("png"), 0600); err != nil {
		t.Fatal(err)
	}

	app.allowFile(base)
	if _, err := app.ReadLocalMarkdownResourceDataURL(base, "../secret.png"); err == nil {
		t.Fatal("parent traversal image should be rejected")
	}
	if dataURL, err := app.ReadLocalMarkdownResourceDataURL(base, "readme.md"); err == nil {
		t.Fatalf("non-image resource should be rejected, got %q", dataURL)
	}
}

func TestResolveRemoteMarkdownLinkAllowsCurrentDirSibling(t *testing.T) {
	got, err := resolveRemoteMarkdownRelativePath("readme.md", "other.md#intro", isRemoteMarkdownPath)
	if err != nil {
		t.Fatalf("resolveRemoteMarkdownRelativePath error: %v", err)
	}
	if got != "other.md" {
		t.Fatalf("resolved path = %q, want %q", got, "other.md")
	}
}

func TestIsReadOnlyCommand(t *testing.T) {
	readOnly := []string{
		"uptime",
		"ls -la /var/log",
		"df -h",
		"cat /var/log/syslog",
		"grep -r needle /etc/hosts",
	}
	for _, cmd := range readOnly {
		if !isReadOnlyCommand(cmd) {
			t.Errorf("expected read-only: %q", cmd)
		}
	}

	notReadOnly := []string{
		"",                        // empty
		"   ",                     // blank
		"rm -rf /tmp",             // not on allowlist
		"systemctl restart nginx", // not on allowlist
		"sed -i s/a/b/ f",         // mutating, excluded
		"env ls",                  // command wrapper, not allowlisted
		"sudo ls",                 // escalation wrapper
		"FOO=bar ls",              // env-assignment prefix
		"ls; rm -rf /",            // chaining
		"cat a | grep b",          // pipe
		"echo hi > /etc/x",        // redirect
		"echo $(whoami)",          // command substitution
		"echo \x60id\x60",         // backtick substitution
		"ls && rm x",              // and-chain
		"grep 'needle' /tmp/file", // quoting can hide shell semantics
		"cat /var/log/*.log",      // globbing can hide sensitive paths
		"cat ~/.ssh/id_rsa",       // tilde expansion can hide sensitive paths
		"cat $HOME/.ssh/id_rsa",   // variable expansion can hide sensitive paths
		"/usr/bin/ls",             // path-qualified binaries require confirmation
		"/tmp/ls -la",             // basename cannot make a custom binary trusted
	}
	for _, cmd := range notReadOnly {
		if isReadOnlyCommand(cmd) {
			t.Errorf("expected NOT read-only: %q", cmd)
		}
	}
}

func TestShutdownBeforeStartupIsSafe(t *testing.T) {
	app := NewApp()
	app.shutdown(context.Background())
}

func TestLimitTerminalAutomationOutput(t *testing.T) {
	short := "hello"
	if got, truncated := limitTerminalAutomationOutput(short); got != short || truncated {
		t.Fatalf("short output = %q, truncated=%v", got, truncated)
	}
	long := strings.Repeat("x", terminalAutomationEchoLimit+20)
	got, truncated := limitTerminalAutomationOutput(long)
	if !truncated || !strings.Contains(got, "terminal echo truncated") {
		t.Fatalf("long output was not marked as truncated")
	}
}

func TestTerminalAutomationDoesNotReportUnverifiedSuccess(t *testing.T) {
	app := NewApp()
	var event terminalAutomationEvent
	app.automationEventFn = func(e terminalAutomationEvent) { event = e }
	app.finishTerminalAutomation("session", "activity", "cli", "execute_command", "output", "", sshmanager.CommandExecutionResult{})
	if event.Phase != "unverified" || event.Output != "output" {
		t.Fatalf("event = %+v", event)
	}
}

func TestTerminalAutomationEmitsLifecycle(t *testing.T) {
	app := NewApp()
	events := make([]terminalAutomationEvent, 0, 2)
	app.automationEventFn = func(event terminalAutomationEvent) {
		events = append(events, event)
	}

	activityID := app.beginTerminalAutomation("session-1", "ai", "execute_command", "uptime")
	app.finishTerminalAutomation("session-1", activityID, "ai", "execute_command", "ok", "", sshmanager.CommandExecutionResult{RemoteExitObserved: true, Duration: 25 * time.Millisecond})

	if len(events) != 2 {
		t.Fatalf("event count = %d, want 2", len(events))
	}
	if events[0].Phase != "started" || events[0].Command != "uptime" {
		t.Fatalf("start event = %#v", events[0])
	}
	if events[1].Phase != "completed" || events[1].Output != "ok" || events[1].DurationMs != 25 {
		t.Fatalf("finish event = %#v", events[1])
	}
}

func TestTerminalAutomationFinishKeepsStartedRuntimeEnvelope(t *testing.T) {
	app := NewApp()
	lookups := 0
	app.automationRuntimeFn = func(sessionID string) (string, uint64, bool) {
		lookups++
		if lookups == 1 && sessionID == "session-1" {
			return "profile:prod", 7, true
		}
		// Simulate the SSH manager removing the session before the command's
		// completion callback runs.
		return "", 0, false
	}
	events := make([]terminalAutomationEvent, 0, 2)
	app.automationEventFn = func(event terminalAutomationEvent) {
		events = append(events, event)
	}

	activityID := app.beginTerminalAutomation("session-1", "cli", "execute_command", "uptime")
	app.finishTerminalAutomation("session-1", activityID, "cli", "execute_command", "ok", "", sshmanager.CommandExecutionResult{RemoteExitObserved: true, Duration: time.Second})

	if lookups != 1 {
		t.Fatalf("runtime lookups = %d, want one begin-time lookup", lookups)
	}
	if len(events) != 2 {
		t.Fatalf("event count = %d, want 2", len(events))
	}
	for _, event := range events {
		if event.RuntimeID != "profile:prod" || event.Generation != 7 {
			t.Fatalf("event lost its started runtime envelope: %#v", event)
		}
	}
	app.automationMu.Lock()
	remaining := len(app.automationEnvelopes)
	app.automationMu.Unlock()
	if remaining != 0 {
		t.Fatalf("finished activity left %d cached envelopes", remaining)
	}
}

func TestTerminalAutomationEnvelopeCacheIsBounded(t *testing.T) {
	app := NewApp()
	for index := 0; index < terminalAutomationEnvelopeLimit+25; index++ {
		app.rememberTerminalAutomationEnvelope(fmt.Sprintf("activity-%d", index), terminalAutomationEnvelope{
			SessionID: "session-1", RuntimeID: "profile:prod", Generation: 1,
		})
	}
	app.automationMu.Lock()
	count := len(app.automationEnvelopes)
	app.automationMu.Unlock()
	if count != terminalAutomationEnvelopeLimit {
		t.Fatalf("cached envelopes = %d, want %d", count, terminalAutomationEnvelopeLimit)
	}
}

func TestTerminalAutomationFinishResolvesRuntimeAfterEnvelopeEviction(t *testing.T) {
	app := NewApp()
	app.automationRuntimeFn = func(sessionID string) (string, uint64, bool) {
		if sessionID == "session-1" {
			return "profile:prod", 9, true
		}
		return "", 0, false
	}
	events := make([]terminalAutomationEvent, 0, 2)
	app.automationEventFn = func(event terminalAutomationEvent) {
		events = append(events, event)
	}

	activityID := app.beginTerminalAutomation("session-1", "cli", "execute_command", "sleep 3600")
	// The envelope cache is bounded by both a size cap and a TTL, so a
	// long-running command can outlive its own envelope. Age this one past the
	// TTL to take that path. Losing the envelope must fall back to a best-effort
	// resolve: an event with no runtime identity cannot be fenced by the renderer
	// at all, which is worse than one fenced against a possibly newer generation.
	app.automationMu.Lock()
	envelope, ok := app.automationEnvelopes[activityID]
	if ok {
		envelope.CreatedAt = time.Now().Add(-2 * terminalAutomationEnvelopeTTL)
		app.automationEnvelopes[activityID] = envelope
	}
	app.automationMu.Unlock()
	if !ok {
		t.Fatal("begin did not cache an envelope to expire")
	}

	app.finishTerminalAutomation("session-1", activityID, "cli", "execute_command", "ok", "", sshmanager.CommandExecutionResult{RemoteExitObserved: true, Duration: time.Second})

	if len(events) != 2 {
		t.Fatalf("event count = %d, want 2", len(events))
	}
	if events[1].RuntimeID != "profile:prod" || events[1].Generation != 9 {
		t.Fatalf("completion event lost its runtime identity: %#v", events[1])
	}
}

func TestGuardCommand(t *testing.T) {
	neverConfirm := func() bool {
		t.Helper()
		t.Fatal("confirm must not be called")
		return false
	}

	// Dangerous commands are blocked before any confirmation.
	if reason, ok := guardCommand("rm -rf /", true, neverConfirm); ok || reason == "" {
		t.Fatalf("dangerous command should be blocked, got ok=%v reason=%q", ok, reason)
	}

	// Sensitive paths are blocked even though `cat` is read-only: the
	// sensitive-path check must run before the read-only shortcut.
	for _, cmd := range []string{
		"cat /etc/shadow",
		"cat /etc//shadow",
		"cat /etc/../etc/shadow",
		"cat /etc/sha'dow'",
		"cat ~/.ssh/id_rsa",
		"cat /home/alice/.ssh/./id_rsa",
		"cat /home/alice/.ssh/id_rsa.pub.bak",
	} {
		if reason, ok := guardCommand(cmd, true, neverConfirm); ok || reason == "" {
			t.Fatalf("sensitive path should be blocked for %q, got ok=%v reason=%q", cmd, ok, reason)
		}
	}

	// Read-only commands run without calling confirm.
	if reason, ok := guardCommand("uptime", true, neverConfirm); !ok || reason != "" {
		t.Fatalf("read-only command should run without confirm, got ok=%v reason=%q", ok, reason)
	}
	if reason, ok := guardCommand("cat /home/alice/.ssh/id_rsa.pub", true, neverConfirm); !ok || reason != "" {
		t.Fatalf("public key read should be allowed without confirm, got ok=%v reason=%q", ok, reason)
	}
	if reason, ok := guardCommand("cat /etc/ssh/ssh_host_ed25519_key.pub", true, neverConfirm); !ok || reason != "" {
		t.Fatalf("host public key read should be allowed without confirm, got ok=%v reason=%q", ok, reason)
	}
	if reason, ok := guardCommand("cat /etc/ssh/ssh_host_ed25519_key", true, neverConfirm); ok || reason == "" {
		t.Fatalf("host private key read should be blocked, got ok=%v reason=%q", ok, reason)
	}

	// AI tools pass allowReadOnlyWithoutConfirm=false, so even read-only
	// commands still require a native confirmation in that path.
	aiConfirmed := 0
	if reason, ok := guardCommand("uptime", false, func() bool { aiConfirmed++; return true }); !ok || reason != "" {
		t.Fatalf("AI read-only command should run after confirm, got ok=%v reason=%q", ok, reason)
	}
	if aiConfirmed != 1 {
		t.Fatalf("AI read-only command should confirm exactly once, got %d", aiConfirmed)
	}

	// Non-read-only commands require confirmation; an approval lets them run.
	confirmed := 0
	if reason, ok := guardCommand("touch /tmp/x", true, func() bool { confirmed++; return true }); !ok || reason != "" {
		t.Fatalf("approved command should run, got ok=%v reason=%q", ok, reason)
	}
	if confirmed != 1 {
		t.Fatalf("confirm should be called exactly once, got %d", confirmed)
	}

	// A declined confirmation blocks the command.
	if reason, ok := guardCommand("touch /tmp/x", true, func() bool { return false }); ok || reason != "user declined execution" {
		t.Fatalf("declined command should be blocked, got ok=%v reason=%q", ok, reason)
	}
}

func TestGuardCommandReportIncludesDiagnosticDetail(t *testing.T) {
	neverConfirm := func() bool {
		t.Helper()
		t.Fatal("confirm must not be called")
		return false
	}

	block, ok := guardCommandReport("dd if=/dev/zero of=/tmp/test.img bs=1M count=1", true, neverConfirm)
	if ok {
		t.Fatal("dd command should be blocked")
	}
	if block.Kind != "dangerous-command" || block.Reason != "raw disk write" || !strings.Contains(block.Detail, "dd") {
		t.Fatalf("unexpected dangerous block detail: %#v", block)
	}

	block, ok = guardCommandReport("cat /etc/../etc/shadow", true, neverConfirm)
	if ok {
		t.Fatal("sensitive path should be blocked")
	}
	if block.Kind != "sensitive-path" || block.Reason != "password hashes" || !strings.Contains(block.Detail, "/etc/shadow") {
		t.Fatalf("unexpected sensitive path block detail: %#v", block)
	}
}

func TestStartupKeepsCommandRecoveryBackup(t *testing.T) {
	for _, damaged := range []string{"[{", ""} {
		dir := t.TempDir()
		path := filepath.Join(dir, "commands.json")
		if err := os.WriteFile(path, []byte(damaged), 0600); err != nil {
			t.Fatal(err)
		}
		backup := []byte(`[{"id":"custom","name":"Status","command":"uptime"}]`)
		if err := os.WriteFile(path+".bak", backup, 0600); err != nil {
			t.Fatal(err)
		}
		store, err := config.NewStoreAt(dir)
		if err != nil {
			t.Fatal(err)
		}
		app := NewApp()
		app.store = store
		app.migrateSecrets()
		store.MigrateCommandDefaults()
		commands, err := app.ListCommands()
		if err != nil || len(commands) != 1 || commands[0].ID != "custom" {
			t.Fatalf("lost command backup on startup: %v, %v", commands, err)
		}
		if restored, err := os.ReadFile(path); err != nil || string(restored) != string(backup) {
			t.Fatalf("command library was not restored: %v", err)
		}
	}
}

func TestMigrateCliProfileFlagsMovesLegacyValues(t *testing.T) {
	app := NewApp()
	dir := t.TempDir()
	// Seed a profiles.json written under the old aiEnabled/aiAlias keys.
	legacy := `[{"id":"p1","aiEnabled":true,"aiAlias":"prod-web"},{"id":"p2","aiEnabled":false}]`
	if err := os.WriteFile(filepath.Join(dir, "profiles.json"), []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	// NewStoreAt's ensureDefaults only writes profiles.json when absent, so the
	// legacy seed above survives.
	store, err := config.NewStoreAt(dir)
	if err != nil {
		t.Fatal(err)
	}
	app.store = store
	app.log = logger.New(dir)

	app.migrateCliProfileFlags()

	profiles, err := store.ListProfiles()
	if err != nil {
		t.Fatal(err)
	}
	var p1 *types.Profile
	for i := range profiles {
		if profiles[i].ID == "p1" {
			p1 = &profiles[i]
		}
	}
	if p1 == nil {
		t.Fatal("p1 missing after migration")
	}
	if !p1.CliEnabled || p1.CliAlias != "prod-web" {
		t.Fatalf("legacy flags not migrated: %#v", p1)
	}
	if p1.LegacyAIEnabled || p1.LegacyAIAlias != "" {
		t.Fatalf("legacy fields not cleared: %#v", p1)
	}
}

func TestMigrateCliProfileFlagsPreservesFailedSecretMigrationPlaintext(t *testing.T) {
	app := NewApp()
	dir := t.TempDir()
	legacy := `[
		{"id":"p1","aiEnabled":true,"aiAlias":"prod-web","rememberPassword":true,"password":"retry-me"},
		{"id":"p2","aiEnabled":true,"aiAlias":"dev-box","rememberPassword":true,"password":"strip-me"}
	]`
	if err := os.WriteFile(filepath.Join(dir, "profiles.json"), []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	store, err := config.NewStoreAt(dir)
	if err != nil {
		t.Fatal(err)
	}
	app.store = store

	app.migrateCliProfileFlags(map[string]bool{"p1": true})

	profiles, err := store.ListProfiles()
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]types.Profile{}
	for _, p := range profiles {
		byID[p.ID] = p
	}
	if byID["p1"].Password != "retry-me" {
		t.Fatalf("failed secret migration plaintext was not preserved: %#v", byID["p1"])
	}
	if byID["p2"].Password != "" {
		t.Fatalf("unpreserved plaintext should be stripped: %#v", byID["p2"])
	}
	if !byID["p1"].CliEnabled || byID["p1"].CliAlias != "prod-web" {
		t.Fatalf("legacy CLI flags were not migrated for preserved profile: %#v", byID["p1"])
	}
}

func TestCheckDangerousCommandRmForce(t *testing.T) {
	blocked := []string{
		"rm -rf /",
		"rm --recursive --force /",
		"rm -rf /etc/ssh",
		"rm -rf /etc/nginx",
		"rm /etc/hosts",
		"rm -r /usr/local/tool",
		"rm -rf /var/lib/docker",
		"rm -rf /root/work",
		"rm -rf /home/alice/.ssh",
		"rm -rf /home/alice",
		"rm -rf /opt/tool",
		"rm -rf .",
		"rm -rf ../",
		"rm -rf ~",
		"rm --force $TARGET",
		"rm -rf *",
		"bash -lc 'rm -rf /'",
		"sh -xc 'rm -rf /usr/bin'",
		"env rm -rf /etc/systemd",
		"sudo env rm -rf /boot/grub",
	}
	confirmOnly := []string{
		"rm -rf node_modules",
		"rm -rf build/*",
		"bash -lc 'rm -rf node_modules'",
		"bash -lc 'cd project && rm -rf build/*'",
		"env rm -rf ./dist/assets/*",
		"rm -fr /tmp/x",
		"rm --force /home/alice/project",
	}
	for _, cmd := range confirmOnly {
		if reason, ok := checkDangerousCommand(cmd); ok {
			t.Errorf("expected %q to reach confirmation, blocked as %q", cmd, reason)
		}
	}
	for _, cmd := range blocked {
		if reason, ok := checkDangerousCommand(cmd); !ok || reason == "" {
			t.Errorf("expected %q to be blocked, got ok=%v reason=%q", cmd, ok, reason)
		}
	}
	// rm without force targeting a normal path is not auto-blocked (it still
	// goes through confirmation, but the dangerous-command gate should pass).
	for _, cmd := range []string{
		"rm /tmp/somefile",
		"rm -r /tmp/dir",
	} {
		if _, ok := checkDangerousCommand(cmd); ok {
			t.Errorf("expected %q to NOT be blocked by dangerous-command check", cmd)
		}
	}
}

// The blocklist fires before the confirmation gate with no override, so a
// false positive hard-blocks a legitimate command. These once matched because
// the patterns were unanchored substrings (`dd\s+` inside "git add .").
func TestCheckDangerousCommandNoFalsePositives(t *testing.T) {
	allowed := []string{
		"git add .",
		"git add -A",
		"useradd bob",
		"ldd /bin/ls",
		"last reboot",
		"cat shutdown.log",
		"grep userdel /var/log/secure",
		"journalctl -u shutdown.target",
		"cat /var/log/dmesg",
		"docker rm -f \"$c\"",
		"rm -f /tmp/file >/dev/null",
	}
	for _, cmd := range allowed {
		if reason, ok := checkDangerousCommand(cmd); ok {
			t.Errorf("expected %q to NOT be blocked, got reason=%q", cmd, reason)
		}
	}
	blocked := []string{
		"shutdown -h now",
		"sudo shutdown -h now",
		"ls; reboot",
		"echo hi && reboot",
		"sudo userdel bob",
		"dd if=/dev/zero of=/dev/sda",
		"/bin/dd if=/dev/zero of=/dev/sda",
		"sudo init 0",
		"passwd root",
		"rm -rf /usr/bin",
	}
	for _, cmd := range blocked {
		if reason, ok := checkDangerousCommand(cmd); !ok || reason == "" {
			t.Errorf("expected %q to be blocked, got ok=%v reason=%q", cmd, ok, reason)
		}
	}
}

func TestWriteLocalFileDoesNotTouchFixedSidecars(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "notes.md")
	if err := os.WriteFile(target, []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	sidecars := []string{target + ".gxshell-tmp", target + ".gxshell-bak"}
	for _, sidecar := range sidecars {
		if err := os.WriteFile(sidecar, []byte("user-owned"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	app := NewApp()
	app.allowFile(target)
	if _, err := app.WriteLocalFile(target, "new", ""); err != nil {
		t.Fatalf("WriteLocalFile: %v", err)
	}
	for _, sidecar := range sidecars {
		data, err := os.ReadFile(sidecar)
		if err != nil || string(data) != "user-owned" {
			t.Fatalf("sidecar %s changed: %q, err=%v", sidecar, data, err)
		}
	}
	if data, err := os.ReadFile(target); err != nil || string(data) != "new" {
		t.Fatalf("target content = %q, err=%v", data, err)
	}
}

func TestValidateProfileCliSettings(t *testing.T) {
	existing := []types.Profile{
		{ID: "p1", CliEnabled: true, CliAlias: "prod-web"},
		{ID: "p2", CliEnabled: false, CliAlias: "dev-box"},
	}

	if err := validateProfileCliSettings(types.Profile{ID: "p3", CliEnabled: true, CliAlias: "  staging  "}, existing); err != nil {
		t.Fatalf("unique alias should be accepted: %v", err)
	}
	if err := validateProfileCliSettings(types.Profile{ID: "p3", CliEnabled: true, CliAlias: ""}, existing); err == nil {
		t.Fatal("enabled profile without alias should be rejected")
	}
	if err := validateProfileCliSettings(types.Profile{ID: "p3", CliEnabled: true, CliAlias: "PROD-WEB"}, existing); err == nil {
		t.Fatal("duplicate alias should be rejected case-insensitively")
	}
	if err := validateProfileCliSettings(types.Profile{ID: "p3", CliEnabled: true, CliAlias: "dev-box"}, existing); err != nil {
		t.Fatalf("alias on disabled profile should not reserve CLI name: %v", err)
	}
}
