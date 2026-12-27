package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRequestIDScope(t *testing.T) {
	for _, command := range []string{"exec", "exec-file", "exec-stdin", "copy", "transfer", "tunnel", "secret", "job", "ping"} {
		want := command == "exec" || command == "exec-file" || command == "exec-stdin"
		if err := validateRequestIDScope(cliOptions{command: command, requestID: "retry-1"}); (err == nil) != want {
			t.Fatalf("command %s: %v", command, err)
		}
		if err := validateRequestIDScope(cliOptions{command: command}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestOptionalRequestIDParsing(t *testing.T) {
	for _, args := range [][]string{
		{"--request-id", "deploy-1", "exec", "web", "true"},
		{"exec", "web", "true", "--request-id", "deploy-1"},
	} {
		rest, opts, err := parseLeadingFlags(args, cliOptions{})
		if err != nil {
			t.Fatal(err)
		}
		rest, opts, err = stripTrailingFlags(rest, opts)
		if err != nil || opts.requestID != "deploy-1" || len(rest) != 3 {
			t.Fatalf("rest=%v opts=%+v err=%v", rest, opts, err)
		}
	}
	for _, id := range []string{"", "bad id", "line\nbreak"} {
		if _, _, err := parseLeadingFlags([]string{"--request-id", id}, cliOptions{}); err == nil {
			t.Fatalf("accepted %q", id)
		}
	}
}

type followTransport string

func (scenario followTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	header := http.Header{}
	var body string
	switch req.URL.Path {
	case "/cli/exec":
		id := req.Header.Get("X-GxShell-Request-ID")
		header.Set("X-GxShell-Request-ID", id)
		body = fmt.Sprintf(`{"jobId":"job-%s","state":"queued"}`, id)
	case "/cli/jobs":
		if req.Header.Get("X-GxShell-Request-ID") != "" {
			return nil, fmt.Errorf("unexpected request ID on job poll")
		}
		switch scenario {
		case "disconnect":
			return nil, io.ErrUnexpectedEOF
		case "missing":
			body = `{"error":"job not found","errorKind":"daemon"}`
		case "success":
			body = `{"state":"succeeded","events":[{"sequence":1,"data":"ok"}]}`
		}
	default:
		return nil, fmt.Errorf("unexpected path %q", req.URL.Path)
	}
	return &http.Response{StatusCode: http.StatusOK, Header: header, Body: io.NopCloser(strings.NewReader(body))}, nil
}

// Run the CLI in a child so failure paths exercise their real JSON and exit codes.
func TestExecFollowKeepsSubmission(t *testing.T) {
	if scenario := os.Getenv("GXSHELL_TEST_FOLLOW"); scenario != "" {
		httpClient.Transport = followTransport(scenario)
		execRequest("fixture", "true", "", cliOptions{command: "exec", follow: true, json: true})
		os.Exit(0)
	}
	dir := t.TempDir()
	t.Setenv("AppData", dir)
	t.Setenv("XDG_CONFIG_HOME", dir)
	if base, err := os.UserConfigDir(); err != nil || base != dir {
		t.Skip("test requires an isolated AppData or XDG config directory")
	}
	path, err := cliTokenPath()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ scenario, kind string }{{"success", ""}, {"disconnect", "cli"}, {"missing", "daemon"}} {
		t.Run(tc.scenario, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			child := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestExecFollowKeepsSubmission$")
			child.Env = append(os.Environ(), "GXSHELL_TEST_FOLLOW="+tc.scenario)
			out, err := child.Output()
			if (err != nil) != (tc.kind != "") {
				t.Fatalf("unexpected exit: %v, %s", err, out)
			}
			var result map[string]any
			if err := json.Unmarshal(out, &result); err != nil {
				t.Fatalf("invalid JSON: %v, %s", err, out)
			}
			id := stringField(result, "requestId")
			if id == "" || result["jobId"] != "job-"+id || result["requestProtected"] != true || result["replayed"] != false {
				t.Fatalf("submission metadata lost: %s", out)
			}
			if stringField(result, "errorKind") != tc.kind || tc.kind == "" && result["state"] != "succeeded" {
				t.Fatalf("wrong follow result: %s", out)
			}
		})
	}
}
