package workflow

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gxShell/backend/ai"
)

func reportRun(language string) Run {
	run := Run{ID: strings.Repeat("a", 32), Workflow: "host_inspection", Target: "Test host", Language: language, CreatedAt: time.Now(), Evidence: []Evidence{}}
	for i, check := range Checks {
		run.Evidence = append(run.Evidence, Evidence{ID: fmt.Sprintf("E%d", i+1), Query: Query{Check: check}, Status: "collected", Output: "example"})
	}
	return run
}

func TestReportValidatesLanguageReferencesAndUnknownChecks(t *testing.T) {
	run := reportRun("zh-CN")
	if _, err := decodeReport(testReportJSON("en", Checks), run); err == nil {
		t.Fatal("accepted English report for Chinese interface")
	}
	var doc ReportDocument
	_ = json.Unmarshal([]byte(testReportJSON("zh-CN", Checks)), &doc)
	doc.Checks[0].EvidenceIDs = []string{"E999"}
	data, _ := json.Marshal(doc)
	if _, err := decodeReport(string(data), run); err == nil {
		t.Fatal("accepted invented evidence")
	}
	doc.Checks[0].EvidenceIDs = []string{"E1"}
	run.Evidence[6].Status = "unavailable"
	run.Evidence[6].Error = "remote exit code 127"
	run.Evidence[4].Output = "GXSHELL_SERVICE_MANAGER=systemd\n"
	doc.Checks[4].Status = "unknown"
	run.Evidence[2].Truncated = true
	data, _ = json.Marshal(doc)
	result, err := decodeReport(string(data), run)
	if err != nil {
		t.Fatal(err)
	}
	if result.Checks[4].Status != "normal" || result.Checks[6].Status != "unknown" || result.Checks[2].Status != "unknown" || result.Verdict != "unknown" || len(result.Unknowns) < 2 {
		t.Fatal("lost deterministic service interpretation or unknown coverage")
	}
	run.Document = result
	md := ReportMarkdown(run)
	if !strings.Contains(md, "远程退出码 127") || !strings.Contains(md, "[E7](#e7)") || !strings.Contains(md, "## 检查总览") {
		t.Fatal("export lost localized structure or evidence links")
	}
	doc.Findings = nil
	data, _ = json.Marshal(doc)
	if _, err := decodeReport(string(data), run); err == nil {
		t.Fatal("accepted null arrays that break rendering")
	}
}

// One wrong citation or finding used to discard the whole report. It is now
// replaced or dropped and reported, while evidence rules still apply.
func TestReportNormalizesBadItemsInsteadOfFailing(t *testing.T) {
	run := reportRun("zh-CN")
	run.ReportSchemaVersion = 2
	run.Evidence[2].Output = "/dev/vda1 100 98 2 98% /"
	run.Evidence[6].Status, run.Evidence[6].Error = "unavailable", "permission denied"
	var doc ReportDocument
	_ = json.Unmarshal([]byte(testReportJSON("zh-CN", Checks)), &doc)
	doc.Checks[0].EvidenceIDs = []string{"E999"}
	doc.Checks = doc.Checks[:6] // containers omitted
	doc.Findings = []Finding{{Severity: "critical", Title: "编造的故障", Detail: "没有证据", Recommendation: "重启", EvidenceIDs: []string{"E42"}}}
	data, _ := json.Marshal(doc)
	text := "以下是报告：\n```json\n" + string(data) + "\n```"
	result, issues, err := normalizeReport(text, run)
	if err != nil {
		t.Fatal(err)
	}
	if len(issues) != 3 {
		t.Fatalf("issues = %q", issues)
	}
	if len(result.Checks) != len(Checks) || result.Checks[0].EvidenceIDs[0] != "E1" || result.Checks[6].Status != "unknown" {
		t.Fatalf("checks were not rebuilt from evidence: %#v", result.Checks)
	}
	if result.Checks[2].Status != "critical" || result.Verdict != "attention" || len(result.Findings) != 1 || result.Findings[0].Title == "编造的故障" {
		t.Fatalf("measured disk pressure or finding filter lost: %#v", result.Findings)
	}
	if _, err := decodeReport(text, run); err == nil {
		t.Fatal("strict decoding accepted a corrected report")
	}
	if _, _, err := normalizeReport("我无法生成报告。", run); err == nil {
		t.Fatal("unreadable answer accepted")
	}
}

// A report that still has problems after one repair is accepted with its bad
// items replaced, and both raw answers stay in the trace.
func TestInspectionKeepsCorrectedReportAndRawAnswer(t *testing.T) {
	calls := 0
	var repairPrompt string
	manager, err := NewManager(t.TempDir(), func(context.Context, string, Query) Evidence {
		return Evidence{Status: "collected", Output: "example"}
	}, func(_ context.Context, _ ai.Config, req ai.ChatRequest, onChunk func(ai.ChatResponse)) error {
		var doc ReportDocument
		_ = json.Unmarshal([]byte(testReportJSON("en", Checks)), &doc)
		doc.Checks[3].EvidenceIDs = []string{"E77"}
		data, _ := json.Marshal(doc)
		if calls > 0 {
			repairPrompt = req.Messages[len(req.Messages)-1].Content
		}
		calls++
		onChunk(ai.ChatResponse{Content: string(data)})
		onChunk(ai.ChatResponse{Finish: true})
		return nil
	}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	started, err := manager.Start(context.Background(), "session", "profile", "Host", "English", ai.Config{Model: "test"})
	if err != nil {
		t.Fatal(err)
	}
	run := awaitRun(t, manager, started.ID)
	if run.State != "completed" || calls != 2 || run.Document == nil || run.Document.Checks[3].EvidenceIDs[0] != "E4" {
		t.Fatalf("corrected report not accepted: state %s, calls %d", run.State, calls)
	}
	if !strings.Contains(repairPrompt, "checks[3] (memory)") {
		t.Fatalf("repair prompt did not name the problem: %q", repairPrompt)
	}
	corrected := 0
	for _, step := range run.Trace {
		if step.Kind == "report_validation" && step.State == "corrected" && strings.Contains(step.Output, "E77") {
			corrected++
		}
	}
	if corrected != 2 {
		t.Fatalf("raw answers missing from trace: %#v", run.Trace)
	}
}

func TestReportMarkdownEscapesRemoteDataAndSafeFilename(t *testing.T) {
	run := reportRun("en")
	run.Target = "../bad:host|name"
	run.Document = fallbackDocument(run)
	run.Document.Summary = "<script>alert(1)</script> | fake table"
	run.Evidence[0].Output = "# forged heading\n```\nmalicious prose"
	md := ReportMarkdown(run)
	if strings.Contains(md, "\n# forged heading") || strings.Contains(md, "<script>") || !strings.Contains(md, "\n    # forged heading") {
		t.Fatal("remote data escaped the evidence block")
	}
	name := ExportFilename(run)
	if strings.ContainsAny(name, "/\\:|") || !strings.HasSuffix(name, ".md") {
		t.Fatalf("unsafe filename: %s", name)
	}
}

func TestInspectionRepairsWrongLanguageWithoutMoreQueries(t *testing.T) {
	calls, queries := 0, 0
	manager, err := NewManager(t.TempDir(), func(context.Context, string, Query) Evidence {
		queries++
		return Evidence{Status: "collected", Output: "example"}
	},
		func(_ context.Context, _ ai.Config, req ai.ChatRequest, onChunk func(ai.ChatResponse)) error {
			if !strings.Contains(req.Instructions, "简体中文") {
				t.Error("interface language missing from model instruction")
			}
			if calls == 0 {
				onChunk(ai.ChatResponse{Content: testReportJSON("en", Checks)})
			} else {
				if !onlyReportTool(req) {
					t.Error("repair can execute tools")
				}
				onChunk(ai.ChatResponse{Content: testReportJSON("zh-CN", Checks)})
			}
			calls++
			onChunk(ai.ChatResponse{Finish: true, PromptTk: 3, CompleteTk: 2})
			return nil
		}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	started, err := manager.Start(context.Background(), "session", "profile", "主机", "Chinese", ai.Config{Model: "test"})
	if err != nil {
		t.Fatal(err)
	}
	run := awaitRun(t, manager, started.ID)
	if run.State != "completed" || run.Document == nil || calls != 2 || queries != 7 || run.PromptTokens != 6 || strings.Contains(run.Report, "Inspection completed") {
		t.Fatal("bounded language repair failed")
	}
	saved, err := os.ReadFile(filepath.Join(manager.dir, run.ID+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var disk Run
	if json.Unmarshal(saved, &disk) != nil || disk.Document == nil || disk.Report != run.Report {
		t.Fatal("structured report was not persisted")
	}
}

func TestServiceDiagnosisPinsInputsAndBoundedLocalProbe(t *testing.T) {
	for _, port := range []int{0, -1, 65536} {
		if ValidateDiagnosis("nginx.service", port) == nil {
			t.Fatal("accepted invalid port")
		}
	}
	if ValidateDiagnosis("nginx;reboot", 80) == nil {
		t.Fatal("accepted injected service")
	}
	run := Run{Workflow: "service_diagnosis", Service: "nginx.service", Port: 8080, Language: "en"}
	queries := runQueries(run)
	if len(queries) != 6 || queries[5].Port != 8080 || queries[3].Service != "nginx.service" {
		t.Fatal("diagnosis inputs not pinned")
	}
	command, err := Command(queries[5])
	if err != nil || !strings.Contains(command, "127.0.0.1 8080") || !strings.Contains(command, "timeout 4") {
		t.Fatalf("unexpected local probe: %s %v", command, err)
	}
	call := ai.ToolCall{Function: ai.FunctionCall{Name: "inspect_service", Arguments: `{"service":"nginx.service","view":"logs","reason":"核实服务错误"}`}}
	query, reason, err := decodeQueryReason(call)
	if err != nil || reason != "核实服务错误" || query.Service != "nginx.service" {
		t.Fatal("query reason lost")
	}
}

func TestServiceDiagnosisCompletesWithStoredEvidence(t *testing.T) {
	queries := []Query{}
	manager, err := NewManager(t.TempDir(), func(_ context.Context, _ string, q Query) Evidence {
		queries = append(queries, q)
		return Evidence{Status: "collected", Output: "example"}
	},
		func(_ context.Context, _ ai.Config, req ai.ChatRequest, onChunk func(ai.ChatResponse)) error {
			if !strings.Contains(req.Instructions, "nginx.service") || !strings.Contains(req.Instructions, "8080") || !strings.Contains(req.Instructions, "127.0.0.1") {
				t.Error("diagnosis scope missing from model input")
			}
			doc := ReportDocument{Version: 2, Analysis: testAnalysis("en"), Verdict: "unknown", Summary: "Local evidence collected; external access is unconfirmed.", Checks: []ReportCheck{}, Findings: []Finding{}, Unknowns: []Uncertainty{{Title: "External access", Detail: "The local TCP probe does not establish public reachability.", EvidenceIDs: []string{"E6"}}}}
			for _, check := range RunChecks(Run{Workflow: "service_diagnosis"}) {
				for i, q := range queries {
					if q.Check == check {
						doc.Checks = append(doc.Checks, ReportCheck{Check: check, Status: "normal", Reading: "Collected evidence reviewed.", EvidenceIDs: []string{fmt.Sprintf("E%d", i+1)}})
						break
					}
				}
			}
			data, _ := json.Marshal(doc)
			onChunk(ai.ChatResponse{Content: string(data)})
			onChunk(ai.ChatResponse{Finish: true})
			return nil
		}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	started, err := manager.StartDiagnosis(context.Background(), "ssh", "profile", "Server", "en", ai.Config{Model: "test"}, "nginx.service", 8080)
	if err != nil {
		t.Fatal(err)
	}
	run := awaitRun(t, manager, started.ID)
	if run.State != "completed" || run.Workflow != "service_diagnosis" || run.Service != "nginx.service" || run.Port != 8080 || len(run.Evidence) != 6 || run.Document == nil || !strings.Contains(run.Report, "Service connectivity diagnosis") {
		t.Fatalf("unexpected diagnosis: %s %s", run.State, run.Error)
	}
	reopened, err := NewManager(manager.dir, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	saved, _ := reopened.Get(run.ID)
	if saved.Workflow != run.Workflow || saved.Document == nil {
		t.Fatal("diagnosis history not restored")
	}
}

func TestServiceReportIgnoresEvidenceForRelatedService(t *testing.T) {
	run := Run{
		Workflow: "service_diagnosis", Service: "nginx.service", Language: "zh-CN",
		Evidence: []Evidence{
			{ID: "target", Query: Query{Check: "service", Service: "nginx.service", View: "status"}, Status: "collected", Output: "LoadState=loaded\nActiveState=active"},
			{ID: "log", Query: Query{Check: "service", Service: "nginx.service", View: "logs"}, Status: "collected", Output: "Old entry: ActiveState=failed"},
			{ID: "related", Query: Query{Check: "service", Service: "php-fpm.service", View: "status"}, Status: "collected", Output: "LoadState=loaded\nActiveState=inactive"},
		},
	}
	doc := fallbackDocument(run)
	if len(doc.Findings) != 0 {
		t.Fatalf("logs or related service changed the target conclusion: %+v", doc.Findings)
	}
	if got := evidenceFor(run, "service").ID; got != "target" {
		t.Fatalf("evidenceFor selected %q", got)
	}
	for _, wrongID := range []string{"related", "log"} {
		for i := range doc.Checks {
			if doc.Checks[i].Check == "service" {
				doc.Checks[i].Status, doc.Checks[i].Reading = "critical", "服务已停止"
				doc.Checks[i].EvidenceIDs = []string{wrongID}
			}
		}
		data, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		corrected, _, err := normalizeReport(string(data), run)
		if err != nil {
			t.Fatal(err)
		}
		for _, check := range corrected.Checks {
			if check.Check == "service" && (check.Status != "unknown" || check.Reading == "服务已停止" || !containsCheck(check.EvidenceIDs, "target") || containsCheck(check.EvidenceIDs, "related")) {
				t.Fatalf("incorrect attribution after repairing %s: %+v", wrongID, check)
			}
		}
	}
}

func TestMeasurementsComeFromEvidence(t *testing.T) {
	for _, test := range []struct{ check, output, want string }{
		{"disk", "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/vda1 100 90 10 90% /\ntmpfs 100 0 100 0% /run", "/ · 90%"},
		{"load", "up 9 hours, load average: 0.00, 0.12, 0.25", "0.00 / 0.12 / 0.25"},
		{"memory", "Mem: 937 280 17 1 640 657", "已用 280 / 937 MiB · 可用 657 MiB"},
	} {
		e := Evidence{Query: Query{Check: test.check}, Status: "collected", Output: test.output}
		if got := observedValues(e, "zh-CN"); got != test.want {
			t.Fatalf("wrong source values: %q", got)
		}
		e.Truncated = true
		if observedValues(e, "zh-CN") != "" {
			t.Fatal("displayed incomplete output as a full measurement")
		}
	}
}

func TestStructuredHistoryFitsBoundedEvidence(t *testing.T) {
	run := reportRun("en")
	for len(run.Evidence) < 16 {
		run.Evidence = append(run.Evidence, Evidence{ID: fmt.Sprintf("E%d", len(run.Evidence)+1), Query: Query{Check: "service"}, Status: "collected"})
	}
	for i := range run.Evidence {
		run.Evidence[i].Output = strings.Repeat("\x00", maxOutput)
	}
	run.Document = fallbackDocument(run)
	run.Report = ReportMarkdown(run)
	manager, err := NewManager(t.TempDir(), nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := manager.save(&run); err != nil {
		t.Fatalf("bounded structured report exceeded history capacity: %v", err)
	}
}
