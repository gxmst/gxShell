package sshmanager

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestRawCLIOutputIsVisibleButUnverified(t *testing.T) {
	p, known, _ := echoSSHServer(t)
	p.CliMode = "raw-cli"
	m := NewManager(known, func(string, any) {}, nil)
	t.Cleanup(m.Shutdown)
	info, err := m.Connect(p, 3, 120, 34)
	if err != nil {
		t.Fatal(err)
	}
	result, err := m.ExecuteCommandResult(context.Background(), info.ID, "show version\nexample-output", 4*time.Second, 4096)
	if err != nil {
		t.Fatal(err)
	}
	if result.Stdout == "" || result.Stdout != result.Output || !strings.Contains(result.DisplayOutput(), "example-output") || !result.Unverified() {
		t.Fatalf("incorrect device result: %+v", result)
	}
	if !strings.Contains(result.DisplayOutput(), "unverified") {
		t.Fatal("missing unverified status")
	}
}

func TestAttachedCommandHasNoHostClient(t *testing.T) {
	p, known, _ := echoSSHServer(t)
	m := NewManager(known, func(string, any) {}, nil)
	t.Cleanup(m.Shutdown)
	parent, err := m.Connect(p, 3, 120, 34)
	if err != nil {
		t.Fatal(err)
	}
	child, err := m.OpenAttachedCommandSession(parent.ID, "test", "noop", 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Client(child.ID); err == nil {
		t.Fatal("container exposed host client")
	}
	if _, err := m.ExecuteCommandResult(context.Background(), child.ID, "date", time.Second, 512); !IsCommandNotStartedError(err) || IsRetryableCommandStartError(err) {
		t.Fatalf("unexpected attached exec result: %v", err)
	}
	if err := m.Disconnect(parent.ID); err != nil {
		t.Fatal(err)
	}
	if m.HasSession(child.ID) {
		t.Fatal("child survived the parent")
	}
}

func TestAttachedTmuxClosesOnlyItsChannel(t *testing.T) {
	p, known, _ := echoSSHServer(t)
	m := NewManager(known, func(string, any) {}, nil)
	t.Cleanup(m.Shutdown)
	parent, err := m.Connect(p, 3, 120, 34)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	child, err := m.OpenAttachedCommand(ctx, parent.ID, AttachedCommand{Kind: "tmux", Name: "tmux · build", Command: "noop"})
	cancel() // The request has finished. The child should remain usable.
	if err != nil {
		t.Fatal(err)
	}
	if child.AttachedKind != "tmux" || child.EndpointID != parent.EndpointID || !m.HasSession(child.ID) {
		t.Fatalf("bad attached child: %+v", child)
	}
	if err := m.Disconnect(child.ID); err != nil {
		t.Fatal(err)
	}
	if !m.HasSession(parent.ID) || m.HasSession(child.ID) {
		t.Fatal("detaching closed the wrong session")
	}
	if err := m.Write(parent.ID, "still here"); err != nil {
		t.Fatal(err)
	}
}

func TestRawCLIPagerPromptDetection(t *testing.T) {
	positives := []string{
		"interface GigabitEthernet0/0/1\r\n  ---- More ----",
		"some output\n --More-- ",
		"Press any key to continue",
		"<--- More --->",
	}
	for _, sample := range positives {
		if !isRawCLIPagerPrompt(sample) {
			t.Fatalf("expected pager detection for %q", sample)
		}
	}
	negatives := []string{
		"",
		"<Huawei>display version",
		"More than 100 packets received\n<Huawei>",
	}
	for _, sample := range negatives {
		if isRawCLIPagerPrompt(sample) {
			t.Fatalf("unexpected pager detection for %q", sample)
		}
	}
}

func TestStripRawCLIArtifacts(t *testing.T) {
	raw := "display ip interface brief\r\nInterface  IP Address\r\n  ---- More ----\r\nGE0/0/1    10.0.0.1\r\n"
	got := stripRawCLIArtifacts(raw, "display ip interface brief")
	want := "Interface  IP Address\nGE0/0/1    10.0.0.1"
	if got != want {
		t.Fatalf("stripRawCLIArtifacts = %q, want %q", got, want)
	}
}
