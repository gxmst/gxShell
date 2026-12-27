package core

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

type tmuxTestSSH struct {
	info     types.SessionInfo
	result   sshmanager.CommandExecutionResult
	commands []string
	children []sshmanager.AttachedCommand
}

func (s *tmuxTestSSH) Get(string) (types.SessionInfo, error) { return s.info, nil }

func (s *tmuxTestSSH) ExecuteCommandResult(_ context.Context, id, cmd string, timeout time.Duration, limit int64) (sshmanager.CommandExecutionResult, error) {
	if id != s.info.ID || timeout <= 0 || timeout > 10*time.Second || limit != 128<<10 {
		panic("unexpected SSH target or bounds")
	}
	s.commands = append(s.commands, cmd)
	return s.result, nil
}

func (s *tmuxTestSSH) OpenAttachedCommand(_ context.Context, id string, spec sshmanager.AttachedCommand) (types.SessionInfo, error) {
	if s.info.ID != id {
		panic("wrong parent")
	}
	s.children = append(s.children, spec)
	return types.SessionInfo{ID: "exec-child", Name: spec.Name, AttachedKind: spec.Kind}, nil
}

func tmuxTestCall(t *testing.T, s *tmuxTestSSH, action string, req tmuxRequest, status int) string {
	t.Helper()
	data, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(data))
	r.SetPathValue("action", action)
	r.SetPathValue("id", s.info.ID)
	w := httptest.NewRecorder()
	tmuxHandler(s)(w, r)
	if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%s returned %d: %s", action, w.Code, w.Body.String())
	}
	return w.Body.String()
}

func tmuxFixture() (*tmuxTestSSH, tmuxRequest) {
	s := &tmuxTestSSH{
		info:   types.SessionInfo{ID: "ssh-a", Generation: 2, EndpointID: "route", State: types.SessionConnected, Cols: 81, Rows: 30},
		result: sshmanager.CommandExecutionResult{RemoteExitObserved: true},
	}
	return s, tmuxRequest{EndpointID: "route", Generation: 2, Key: "518:1750000000:$14", Pane: "%3", Name: "测试 '$(date) build"}
}

func TestTmuxListPreviewAndExplicitAttach(t *testing.T) {
	s, req := tmuxFixture()
	header := req.Key + " %3 2 1 " + req.Name + "\n"
	s.result.Stdout = header + "518:1750000000:$5 %5 1 0 idle\n"
	body := tmuxTestCall(t, s, "list", req, 200)
	var items []tmuxSession
	if err := json.Unmarshal([]byte(body), &items); err != nil || len(items) != 2 || items[0].Name != req.Name ||
		items[0].Windows != 2 || items[0].Clients != 1 || items[1].Clients != 0 {
		t.Fatalf("list: %s", body)
	}

	s.result.Stdout = header + "  compiling\n完成\n\n"
	body = tmuxTestCall(t, s, "preview", req, 200)
	var preview struct {
		Session tmuxSession
		Output  string
	}
	if err := json.Unmarshal([]byte(body), &preview); err != nil || preview.Session != items[0] || preview.Output != "  compiling\n完成" {
		t.Fatalf("preview: %s", body)
	}
	if len(s.children) != 0 || len(s.commands) != 2 || s.commands[0] != tmuxList ||
		!strings.Contains(s.commands[1], "capture-pane -p -S -100 -t '$14:'") || strings.Contains(s.commands[1], req.Name) {
		t.Fatalf("preview must only capture the selected session: %+v", s)
	}

	s.result.Stdout = header
	body = tmuxTestCall(t, s, "attach", req, 200)
	if len(s.children) != 1 || !strings.Contains(body, `"attachedKind":"tmux"`) {
		t.Fatalf("attach: %s", body)
	}
	spec := s.children[0]
	if spec.Kind != "tmux" || spec.Cols != 81 || spec.Rows != 30 || spec.Name != "tmux · "+req.Name ||
		strings.Contains(spec.Command, req.Name) || !strings.Contains(spec.Command, `attach-session -E -f ignore-size -t \$14`) ||
		!strings.Contains(spec.Command, "518:1750000000:%3") {
		t.Fatalf("unexpected interactive command: %+v", spec)
	}
}

func TestTmuxRejectsInvalidOrStaleTargets(t *testing.T) {
	for _, change := range []func(*types.SessionInfo, *tmuxRequest){
		func(i *types.SessionInfo, _ *tmuxRequest) { i.Generation++ },
		func(i *types.SessionInfo, _ *tmuxRequest) { i.EndpointID = "other" },
		func(i *types.SessionInfo, _ *tmuxRequest) { i.State = types.SessionDisconnected },
		func(i *types.SessionInfo, _ *tmuxRequest) { i.ID = "exec-child" },
		func(i *types.SessionInfo, _ *tmuxRequest) { i.CliMode = "raw-cli" },
	} {
		s, req := tmuxFixture()
		change(&s.info, &req)
		tmuxTestCall(t, s, "list", req, 409)
		tmuxTestCall(t, s, "attach", req, 409)
		if len(s.commands)+len(s.children) != 0 {
			t.Fatal("stale SSH target was used")
		}
	}
	s, req := tmuxFixture()
	bad := req
	bad.Key += "'"
	tmuxTestCall(t, s, "preview", bad, 400)
	bad = req
	bad.Pane += " extra"
	tmuxTestCall(t, s, "attach", bad, 400)
	if len(s.commands) != 0 {
		t.Fatal("invalid selector reached SSH")
	}

	for _, header := range []string{
		"519:1750000000:$14 %3 2 1 " + req.Name,
		"518:1750000001:$14 %3 2 1 " + req.Name,
		req.Key + " %8 2 1 " + req.Name,
		req.Key + " %3 2 1 renamed",
	} {
		s.result.Stdout = header + "\n"
		tmuxTestCall(t, s, "attach", req, 409)
	}
	if len(s.children) != 0 {
		t.Fatal("opened changed tmux target")
	}
}

func TestTmuxNoServerAndUnverifiedOrIncompleteOutput(t *testing.T) {
	s, req := tmuxFixture()
	if body := tmuxTestCall(t, s, "list", req, 200); strings.TrimSpace(body) != "[]" {
		t.Fatalf("empty list: %s", body)
	}
	s.result.ExitCode = 1
	s.result.Stderr = "error connecting to /tmp/tmux-1000/default (No such file or directory)"
	if body := tmuxTestCall(t, s, "list", req, 200); strings.TrimSpace(body) != "[]" || !strings.Contains(s.commands[0], "LC_MESSAGES=C") {
		t.Fatalf("missing socket: %s, command %s", body, s.commands[0])
	}
	s.result.Stderr = "no server running on /tmp/tmux-1000/default"
	if body := tmuxTestCall(t, s, "list", req, 200); strings.TrimSpace(body) != "[]" {
		t.Fatal(body)
	}
	tmuxTestCall(t, s, "preview", req, 409)
	s.result.ExitCode = 127
	if body := tmuxTestCall(t, s, "list", req, 502); !strings.Contains(body, "tmuxMissing") {
		t.Fatal(body)
	}
	s.result = sshmanager.CommandExecutionResult{RemoteExitObserved: true, Stdout: "unexpected format\n"}
	tmuxTestCall(t, s, "list", req, 502)
	s.result.Stdout = req.Key + " %3 2 1 " + req.Name + "\n"
	s.result.Truncated = true
	tmuxTestCall(t, s, "preview", req, 502)
	s.result.Truncated = false
	s.result.RemoteExitObserved = false
	tmuxTestCall(t, s, "attach", req, 502)
	if len(s.children) != 0 {
		t.Fatal("unverified response opened a child")
	}
}
