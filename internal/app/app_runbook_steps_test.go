package app

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gxShell/backend/config"
	"gxShell/backend/runbook"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
	"gxShell/backend/workflow"
)

func TestRunbookApprovalExecutionAndReview(t *testing.T) {
	app := newProfileTestApp(t)
	app.secrets = nil
	app.ctx.Set(context.Background())
	panels := newApprovalPanelHarness(app)
	p, known := inspectionSSHFixture(t)
	app.ssh = sshmanager.NewManager(known, func(string, any) {}, nil)
	info, err := app.ssh.Connect(p, 5, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	defer app.ssh.Disconnect(info.ID)
	save := func(color string) {
		t.Helper()
		p.Color = color
		if err := app.store.SaveProfiles([]types.Profile{p}); err != nil {
			t.Fatal(err)
		}
	}
	save("")
	dir := t.TempDir()
	settings := config.DefaultSettings()
	settings.RunbookDirs = []string{dir}
	if err := app.store.SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	write := func(command string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, "linux.md"), []byte("```sh name=health\n"+command+"\n```\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("uptime")
	report, err := app.SearchRunbookReport("health")
	if err != nil || len(report.Matches) != 1 {
		t.Fatal(err, report)
	}
	hit := report.Matches[0]
	req := RunbookRequest{Source: runbook.Source{RelPath: hit.RelPath, Revision: hit.Revision}, StartLine: 2,
		SessionID: info.ID, Target: sshmanager.CurrentCommandTarget(info, []types.Profile{p}), Mode: "exec"}
	run := func(allow bool, during func()) (RunbookResult, error) {
		t.Helper()
		var result RunbookResult
		var runErr error
		done := make(chan struct{})
		go func() {
			defer close(done)
			result, runErr = app.ExecuteRunbookStep(context.Background(), req)
		}()
		select {
		case panel := <-panels.requests:
			if panel.Source != "runbook" || len(panel.Items) != 1 || panel.Items[0].Text != "uptime" || panel.Items[0].RiskTier == "" ||
				!strings.Contains(panel.Server, info.ID) || !strings.Contains(panel.Summary, "linux.md:2") {
				t.Fatalf("incorrect review: %+v", panel)
			}
			if during != nil {
				during()
			}
			var selection []string
			if allow {
				selection = []string{panel.Items[0].ID}
			}
			if err := app.resolveCliApproval(panel.ID, selection); err != nil {
				t.Fatal(err)
			}
			<-done
		case <-done:
			t.Fatalf("approval missing: %v", runErr)
		case <-time.After(5 * time.Second):
			t.Fatal("approval timed out")
		}
		return result, runErr
	}
	if _, err := run(false, nil); err == nil || err.Error() != "GX_RUNBOOK_DECLINED" {
		t.Fatal("approval denial ignored", err)
	}
	if _, err := run(true, func() { write("echo changed") }); !errors.Is(err, runbook.ErrChanged) {
		t.Fatal("edited manual accepted", err)
	}
	write("uptime")
	if _, err := run(true, func() { save("red") }); err == nil || err.Error() != "GX_COMMAND_TARGET_CHANGED" {
		t.Fatal("production change ignored", err)
	}
	save("")
	invalid := req
	invalid.StartLine++
	if _, err := app.ExecuteRunbookStep(context.Background(), invalid); !errors.Is(err, runbook.ErrChanged) {
		t.Fatal("invalid line accepted", err)
	}
	if len(app.ListChangeAudit(0)) != 0 {
		t.Fatal("unapproved steps should not create execution receipts")
	}
	exec, err := run(true, func() {
		if _, err := app.ExecuteRunbookStep(context.Background(), req); err == nil || err.Error() != "GX_RUNBOOK_BUSY" {
			t.Fatal("duplicate execution accepted", err)
		}
	})
	if err != nil || !exec.AuditSaved || exec.Output != "up 1 day" || exec.Entry.Outcome != "success" || exec.Entry.Runbook.ExitCode == nil || *exec.Entry.Runbook.ExitCode != 0 {
		t.Fatalf("exec: %+v %v", exec, err)
	}
	req.Mode = "terminal"
	queued, err := run(true, nil)
	if err != nil || queued.Entry.Outcome != "queued" || queued.Entry.Runbook.ExitCode != nil || !queued.AuditSaved {
		t.Fatalf("terminal: %+v %v", queued, err)
	}
	review, err := app.ReviewRunbookStep(exec.Entry.ID, "needs_attention", "token=fixture-do-not-store")
	if err != nil || review.Runbook.ReviewedAt == "" || review.Outcome != "success" || !review.Timestamp.Equal(exec.Entry.Timestamp) {
		t.Fatalf("review: %+v %v", review, err)
	}
	if _, err := app.ReviewRunbookStep(exec.Entry.ID, "verified", ""); err == nil {
		t.Fatal("overwrote a prior review")
	}
	data, err := os.ReadFile(app.changeAuditPath())
	if err != nil || strings.Contains(string(data), "fixture-do-not-store") || strings.Contains(string(data), "up 1 day") || strings.Contains(string(data), "uptime") {
		t.Fatalf("audit contains private data: %v", err)
	}
	reloaded := &App{store: app.store}
	reloaded.loadChangeAudit()
	history := reloaded.ListChangeAudit(0)
	if len(history) != 2 || history[0].ID != queued.Entry.ID || history[1].Runbook.Review != "needs_attention" || history[1].Runbook.Revision != hit.Revision {
		t.Fatal("reviews changed execution order or lost attribution", history)
	}
	if err := reloaded.ClearChangeAudit(); err != nil {
		t.Fatal(err)
	}
	if _, err := reloaded.ReviewRunbookStep(queued.Entry.ID, "verified", ""); err == nil || len(reloaded.ListChangeAudit(0)) != 0 {
		t.Fatal("late review recreated a cleared record")
	}
	// Simulate an unwritable audit destination without relying on platform
	// permissions. The SSH result still belongs to a completed command.
	if err := os.Mkdir(app.changeAuditPath(), 0700); err != nil {
		t.Fatal(err)
	}
	req.Mode = "exec"
	unsaved, err := run(true, nil)
	if err != nil || unsaved.AuditSaved || unsaved.Entry.Outcome != "success" || unsaved.Output != "up 1 day" ||
		unsaved.Entry.Runbook.ExitCode == nil || *unsaved.Entry.Runbook.ExitCode != 0 {
		t.Fatalf("audit failure changed execution result: %+v %v", unsaved, err)
	}
	if _, err := app.ReviewRunbookStep(unsaved.Entry.ID, "verified", ""); err == nil {
		t.Fatal("uncommitted receipt became reviewable")
	}
}

func TestRunbookLiteralTabRequiresExec(t *testing.T) {
	app := newProfileTestApp(t)
	app.ctx.Set(t.Context())
	app.frontendReady.Store(true)
	profile, known := inspectionSSHFixture(t)
	app.ssh = sshmanager.NewManager(known, func(string, any) {}, nil)
	info, err := app.ssh.Connect(profile, 5, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	defer app.ssh.Disconnect(info.ID)
	const command = "echo\tready"
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "ops.md"), []byte("~~~sh name=health\n"+command+"\n~~~"), 0600); err != nil {
		t.Fatal(err)
	}
	settings := config.DefaultSettings()
	settings.RunbookDirs = []string{dir}
	approvals := 0
	app.cliApprovalPanelFn = func(panel cliApprovalPanelRequest) {
		approvals++
		if len(panel.Items) != 1 || panel.Items[0].Text != command {
			t.Fatalf("approval changed tabbed command: %+v", panel)
		}
		if err := app.resolveCliApproval(panel.ID, nil); err != nil {
			t.Fatal(err)
		}
	}
	hits := runbook.SearchWithReport(settings.RunbookDirs, "health", 1).Matches
	if len(hits) != 1 {
		t.Fatal(hits)
	}
	req := RunbookRequest{Source: runbook.Source{RelPath: hits[0].RelPath, Revision: hits[0].Revision}, StartLine: 2,
		SessionID: info.ID, Target: sshmanager.CurrentCommandTarget(info, nil), Mode: "terminal"}
	for lang, hint := range map[string]string{"zh-CN": "收集退出状态", "en": "Collect exit status"} {
		settings.Language = lang
		if err := app.store.SaveSettings(settings); err != nil {
			t.Fatal(err)
		}
		if _, err := app.ExecuteRunbookStep(t.Context(), req); err == nil || !strings.Contains(err.Error(), hint) || approvals != 0 {
			t.Fatalf("terminal mode: approvals=%d, error=%v", approvals, err)
		}
	}
	req.Mode = "exec"
	if _, err := app.ExecuteRunbookStep(t.Context(), req); err == nil || err.Error() != "GX_RUNBOOK_DECLINED" || approvals != 1 {
		t.Fatal("expected one exec approval", approvals, err)
	}
	if len(app.ListChangeAudit(0)) != 0 {
		t.Fatal("unsent steps created audit receipts")
	}
}

func TestRunbookInspectionUsesOnlyItsOriginalTerminal(t *testing.T) {
	app := newProfileTestApp(t)
	app.secrets = nil
	app.ctx.Set(context.Background())
	// The fixture accepts sh -s on an exec channel and supplies the result.
	profile, known := inspectionSSHFixture(t, func(string) (string, uint32, bool) {
		return "unhealthy", 7, true
	})
	app.ssh = sshmanager.NewManager(known, func(string, any) {}, nil)
	connect := func(instance string) types.SessionInfo {
		t.Helper()
		info, _, err := app.ssh.ConnectInstanceViaJumpWithStatus(profile, types.Profile{}, instance, 5, 80, 24)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = app.ssh.Disconnect(info.ID) })
		return info
	}
	primary, selected := connect(""), connect("second")

	inspection := workflow.Run{
		ID: strings.Repeat("a", 32), Workflow: "host_inspection", State: "completed",
		SessionID: selected.ID, SessionGeneration: selected.Generation, ProfileID: profile.ID,
	}
	history := t.TempDir()
	raw, err := json.Marshal(inspection)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(history, inspection.ID+".json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	app.inspections, err = workflow.NewManager(history, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer app.inspections.Close()

	manual := t.TempDir()
	settings := config.DefaultSettings()
	settings.RunbookDirs = []string{manual}
	if err := app.store.SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(manual, "ops.md"), []byte("~~~sh name=health\nsh -s\n~~~"), 0600); err != nil {
		t.Fatal(err)
	}
	hits, err := app.SearchRunbooks("health")
	if err != nil || len(hits) != 1 {
		t.Fatal(err, hits)
	}

	req := RunbookRequest{
		Source: runbook.Source{RelPath: hits[0].RelPath, Revision: hits[0].Revision}, StartLine: 2,
		SessionID: primary.ID, Target: sshmanager.CurrentCommandTarget(primary, nil), Mode: "exec", InspectionID: inspection.ID,
	}
	app.frontendReady.Store(true)
	approvals := 0
	app.cliApprovalPanelFn = func(panel cliApprovalPanelRequest) {
		approvals++
		if !strings.Contains(panel.Server, selected.ID) || len(panel.Items) != 1 || panel.Items[0].Text != "sh -s" {
			t.Fatalf("wrong approval: %+v", panel)
		}
		if err := app.resolveCliApproval(panel.ID, []string{panel.Items[0].ID}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := app.ExecuteRunbookStep(t.Context(), req); err == nil || err.Error() != "GX_COMMAND_TARGET_CHANGED" || approvals != 0 {
		t.Fatal("inspection redirected to the default terminal", err)
	}
	req.SessionID, req.Target = selected.ID, sshmanager.CurrentCommandTarget(selected, nil)
	result, err := app.ExecuteRunbookStep(t.Context(), req)
	if err != nil || approvals != 1 || !result.AuditSaved || result.Output != "unhealthy" || result.Entry.Outcome != "failed" {
		t.Fatalf("unexpected result after %d approvals: %+v, %v", approvals, result, err)
	}

	reloaded := &App{store: app.store}
	reloaded.loadChangeAudit()
	entries := reloaded.ListChangeAudit(0)
	if len(entries) != 1 || entries[0].SessionID != selected.ID || entries[0].ID != result.Entry.ID || entries[0].Outcome != result.Entry.Outcome {
		t.Fatalf("unexpected audit targets: %+v", entries)
	}
	step := entries[0].Runbook
	if step == nil || step.InspectionID != inspection.ID || step.ExitCode == nil || *step.ExitCode != 7 {
		t.Fatalf("unexpected inspection receipt: %+v", step)
	}
}

func TestRunbookOutcomeRequiresObservedExit(t *testing.T) {
	for _, tc := range []struct {
		result  sshmanager.CommandExecutionResult
		err     error
		outcome string
		code    bool
	}{
		{sshmanager.CommandExecutionResult{RemoteExitObserved: true, ExitCode: 7}, nil, "failed", true},
		{sshmanager.CommandExecutionResult{}, nil, "unverified", false},
		{sshmanager.CommandExecutionResult{TimedOut: true, ExitCode: 1}, nil, "unverified", false},
		{sshmanager.CommandExecutionResult{}, context.Canceled, "unverified", false},
		{sshmanager.CommandExecutionResult{}, &sshmanager.CommandNotStartedError{Err: context.Canceled}, "failed", false},
	} {
		outcome, code := runbookOutcome(tc.result, tc.err)
		if outcome != tc.outcome || (code != nil) != tc.code || code != nil && *code != tc.result.ExitCode {
			t.Fatal("wrong receipt", tc, outcome, code)
		}
	}
}
