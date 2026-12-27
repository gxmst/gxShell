package app

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"gxShell/backend/ai"
	"gxShell/backend/logger"
	sshmanager "gxShell/backend/ssh"
)

func TestAiExecuteToolsGroupsDeclinedAndFailedCommands(t *testing.T) {
	app := NewApp()
	app.ctx.Set(context.Background())
	app.log = logger.New(t.TempDir())
	t.Cleanup(app.log.Close)
	// Keep the session absent so the accepted command fails locally.
	app.ssh = sshmanager.NewManager("", nil, nil)
	h := newApprovalPanelHarness(app)
	var events []terminalAutomationEvent
	app.automationEventFn = func(event terminalAutomationEvent) { events = append(events, event) }
	app.registerAuthorizedAiToolCalls("session", []ai.ToolCall{
		{ID: "first", Type: "function", Function: ai.FunctionCall{Name: "execute_command", Arguments: `{"command":"uptime"}`}},
		{ID: "second", Type: "function", Function: ai.FunctionCall{Name: "execute_command", Arguments: `{"command":"uname"}`}},
	})
	done := make(chan map[string]string, 1)
	go func() { done <- app.AiExecuteTools("session", []string{"first", "second"}) }()
	request := h.nextRequest(t)
	if err := app.resolveCliApproval(request.ID, []string{request.Items[0].ID}); err != nil {
		t.Fatal(err)
	}
	results := <-done
	if len(results) != 2 || len(events) != 3 || events[0].Phase != "cancelled" || events[0].Command != "uname" || events[1].Phase != "started" || events[2].Phase != "failed" {
		t.Fatalf("unexpected command outcomes: %+v, %+v", results, events)
	}
	if events[1].ActivityID == events[0].ActivityID || events[1].ActivityID != events[2].ActivityID || events[2].Command != "uptime" {
		t.Fatalf("activity lost its identity: %+v", events)
	}
	for _, event := range events {
		data, err := json.Marshal(event)
		if err != nil {
			t.Fatal(err)
		}
		var payload map[string]any
		if err := json.Unmarshal(data, &payload); err != nil || events[0].BatchID == "" || payload["batchId"] != events[0].BatchID || payload["batchSize"] != float64(2) {
			t.Fatalf("missing batch metadata: %s, %v", data, err)
		}
	}
}

func TestAiExecuteToolsIncludesPreparationFailures(t *testing.T) {
	profile, known := inspectionSSHFixture(t)
	app := NewApp()
	app.ctx.Set(context.Background())
	app.log = logger.New(t.TempDir())
	t.Cleanup(app.log.Close)
	app.ssh = sshmanager.NewManager(known, func(string, any) {}, nil)
	info, err := app.ssh.Connect(profile, 5, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.ssh.Disconnect(info.ID) })
	h := newApprovalPanelHarness(app)
	var events []terminalAutomationEvent
	app.automationEventFn = func(event terminalAutomationEvent) { events = append(events, event) }
	invalid := ai.ToolCall{ID: "bad", Type: "function", Function: ai.FunctionCall{Name: "execute_command", Arguments: `{"command":"uname","shell":"unsupported"}`}}
	valid := ai.ToolCall{ID: "good", Type: "function", Function: ai.FunctionCall{Name: "execute_command", Arguments: `{"command":"uptime"}`}}
	for _, approve := range []bool{true, false} {
		events = nil
		app.registerAuthorizedAiToolCalls(info.ID, []ai.ToolCall{invalid, valid})
		done := make(chan map[string]string, 1)
		go func() { done <- app.AiExecuteTools(info.ID, []string{"bad", "good"}) }()
		request := h.nextRequest(t)
		if len(request.Items) != 1 || request.Items[0].Text != "uptime" {
			t.Fatalf("unexpected approval request: %+v", request)
		}
		var allowed []string
		if approve {
			allowed = append(allowed, request.Items[0].ID)
		}
		if err := app.resolveCliApproval(request.ID, allowed); err != nil {
			t.Fatal(err)
		}
		results := <-done
		if !strings.Contains(results["bad"], "script shell") || len(events) < 2 || events[0].Phase != "failed" || events[0].Command != "uname" || events[0].Error != results["bad"] {
			t.Fatalf("missing preparation failure: %+v, %+v", results, events)
		}
		if approve {
			if len(events) != 3 || events[1].Phase != "started" || events[2].Phase != "completed" || results["good"] != "up 1 day" {
				t.Fatalf("missing successful command: %+v, %+v", results, events)
			}
		} else if len(events) != 2 || events[1].Phase != "cancelled" {
			t.Fatalf("missing cancellation: %+v", events)
		}
		for _, event := range events {
			if event.BatchID == "" || event.BatchID != events[0].BatchID || event.BatchSize != 2 {
				t.Fatalf("inconsistent batch: %+v", events)
			}
		}
	}
	events = nil
	app.registerAuthorizedAiToolCalls(info.ID, []ai.ToolCall{invalid})
	app.AiExecuteTools(info.ID, []string{"bad", "missing"})
	if len(events) != 2 || events[0].BatchSize != 2 || events[0].BatchID != events[1].BatchID || events[0].Phase != "failed" || events[1].Phase != "failed" {
		t.Fatalf("lost failure-only batch: %+v", events)
	}
}

func TestAiApprovalsCarryRiskAndReviewCriticalPlansSeparately(t *testing.T) {
	app := NewApp()
	app.ctx.Set(context.Background())
	h := newApprovalPanelHarness(app)
	plans := []aiToolExecutionPlan{
		{ToolName: "execute_command", Command: "uptime", Detail: "uptime", Target: "test"},
		{ToolName: "execute_command", Command: "uname -a", Detail: "uname -a", Target: "test"},
		{ToolName: "execute_command", Command: "git push origin main", Detail: "git push origin main", Target: "test"},
		{ToolName: "execute_command", Command: "uptime", Detail: "uptime\nNamed secrets: TOKEN=secret://test-key (values hidden)", SecretNames: []string{"TOKEN=secret://test-key"}, Target: "test"},
	}
	done := make(chan []bool, 1)
	go func() { done <- app.confirmAiToolExecutionBatch(plans) }()
	ordinary := h.nextRequest(t)
	if ordinary.Critical || len(ordinary.Items) != 2 {
		t.Fatal("ordinary plans were not batched")
	}
	for _, item := range ordinary.Items {
		if item.RiskTier != "T0" || item.RiskLabel == "" {
			t.Fatalf("missing risk metadata: %#v", item)
		}
	}
	if err := app.resolveCliApproval(ordinary.ID, []string{ordinary.Items[1].ID}); err != nil {
		t.Fatal(err)
	}
	critical := h.nextRequest(t)
	if !critical.Critical || len(critical.Items) != 1 || critical.Items[0].RiskTier != "T3" || len(critical.Items[0].Spans) == 0 || len(critical.Items[0].RiskLines) == 0 {
		t.Fatalf("critical metadata missing: %#v", critical)
	}
	if err := app.resolveCliApproval(critical.ID, nil); err != nil {
		t.Fatal(err)
	}
	credential := h.nextRequest(t)
	if !credential.Critical || len(credential.Items) != 1 || credential.Items[0].RiskTier != "T3" || len(credential.Items[0].RiskLines) == 0 {
		t.Fatalf("named credential risk missing: %#v", credential)
	}
	if err := app.resolveCliApproval(credential.ID, []string{credential.Items[0].ID}); err != nil {
		t.Fatal(err)
	}
	select {
	case approved := <-done:
		want := []bool{false, true, false, true}
		for i := range want {
			if approved[i] != want[i] {
				t.Fatalf("verdicts=%v want=%v", approved, want)
			}
		}
	case <-time.After(5 * time.Second):
		t.Fatal("AI approvals never completed")
	}
}
