package sshmanager

import (
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func TestSSHAddress(t *testing.T) {
	tests := []struct {
		name string
		host string
		port int
		want string
	}{
		{"hostname", "example.com", 22, "example.com:22"},
		{"ipv4", "127.0.0.1", 2222, "127.0.0.1:2222"},
		{"ipv6", "2001:db8::1", 22, "[2001:db8::1]:22"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := sshAddress(tt.host, tt.port); got != tt.want {
				t.Errorf("sshAddress(%q, %d) = %q, want %q", tt.host, tt.port, got, tt.want)
			}
		})
	}
}

func TestIsWindowsOpenSSHVersion(t *testing.T) {
	for _, tc := range []struct {
		version string
		want    bool
	}{
		{version: "SSH-2.0-OpenSSH_for_Windows_9.5", want: true},
		{version: "SSH-2.0-OpenSSH-Windows_8.1", want: true},
		{version: "SSH-2.0-OpenSSH_9.5", want: false},
	} {
		if got := IsWindowsOpenSSHVersion(tc.version); got != tc.want {
			t.Errorf("IsWindowsOpenSSHVersion(%q) = %v, want %v", tc.version, got, tc.want)
		}
	}
}

func TestLimitedBufferTruncates(t *testing.T) {
	buf := newLimitedBuffer(5)
	if n, err := buf.Write([]byte("hello")); err != nil || n != 5 {
		t.Fatalf("first Write n=%d err=%v, want n=5 err=nil", n, err)
	}
	if buf.Truncated() {
		t.Fatal("buffer should not be truncated at exact limit")
	}
	if n, err := buf.Write([]byte(" world")); err != nil || n != 6 {
		t.Fatalf("second Write n=%d err=%v, want n=6 err=nil", n, err)
	}
	if got := buf.String(); got != "hello" {
		t.Errorf("buffer content = %q, want %q", got, "hello")
	}
	if !buf.Truncated() {
		t.Fatal("buffer should report truncation after limit is exceeded")
	}
}

func TestLimitedBufferPartialWrite(t *testing.T) {
	buf := newLimitedBuffer(5)
	if n, err := buf.Write([]byte("hello world")); err != nil || n != len("hello world") {
		t.Fatalf("Write n=%d err=%v, want n=%d err=nil", n, err, len("hello world"))
	}
	if got := buf.String(); got != "hello" {
		t.Errorf("buffer content = %q, want %q", got, "hello")
	}
	if !buf.Truncated() {
		t.Fatal("buffer should report truncation after partial write")
	}
}

func TestLimitedBufferLenReportsCapturedBytes(t *testing.T) {
	buf := newLimitedBuffer(5)
	if _, err := buf.Write([]byte("hello world")); err != nil {
		t.Fatalf("Write error: %v", err)
	}
	if got := buf.Len(); got != 5 {
		t.Errorf("Len = %d, want 5 (the capped length)", got)
	}
	if got := buf.String(); got != "hello" {
		t.Errorf("String = %q, want %q", got, "hello")
	}
}

func TestHasSessionReportsRegistration(t *testing.T) {
	m := &Manager{sessions: map[string]*Session{"session-1": {}}}
	if !m.HasSession("session-1") {
		t.Fatal("HasSession reported a registered session as gone")
	}
	if m.HasSession("session-2") {
		t.Fatal("HasSession reported an unknown session as present")
	}
	// Disconnect deletes the session before firing onClosed, so a consumer that
	// missed the callback still learns the session is gone.
	m.remove("session-1")
	if m.HasSession("session-1") {
		t.Fatal("HasSession reported a removed session as present")
	}
}

func TestAppendLine(t *testing.T) {
	if got := appendLine("", "stderr"); got != "stderr" {
		t.Errorf("appendLine empty base = %q, want stderr", got)
	}
	if got := appendLine("stdout", "stderr"); got != "stdout\nstderr" {
		t.Errorf("appendLine with base = %q, want stdout newline stderr", got)
	}
	if got := appendLine("stdout", ""); got != "stdout" {
		t.Errorf("appendLine empty line = %q, want stdout", got)
	}
}

func TestCommandExecutionResultDisplayOutput(t *testing.T) {
	result := CommandExecutionResult{
		Output:  "stdout\nstderr",
		Summary: "(exit code: 1)",
	}
	if got := result.Output; got != "stdout\nstderr" {
		t.Fatalf("Output = %q", got)
	}
	if got := result.DisplayOutput(); got != "stdout\nstderr\n(exit code: 1)" {
		t.Fatalf("DisplayOutput = %q", got)
	}
}

func TestLimitedBufferZeroLimitUsesLargeLimit(t *testing.T) {
	buf := newLimitedBuffer(0)
	data := strings.Repeat("x", 1024)
	if _, err := buf.Write([]byte(data)); err != nil {
		t.Fatalf("Write error: %v", err)
	}
	if got := buf.String(); got != data {
		t.Errorf("buffer content length = %d, want %d", len(got), len(data))
	}
	if buf.Truncated() {
		t.Fatal("zero limit should be treated as unlimited")
	}
}

func TestBenignShellWaitError(t *testing.T) {
	if !isBenignShellWaitError(&ssh.ExitMissingError{}) {
		t.Fatal("missing SSH exit status should be treated as a benign shell close")
	}
	if !isBenignShellWaitError(io.EOF) {
		t.Fatal("EOF should be treated as a benign shell close")
	}
	if isBenignShellWaitError(errors.New("permission denied")) {
		t.Fatal("unrelated errors should not be treated as benign")
	}
}

func TestCommandNotStartedErrorClassification(t *testing.T) {
	retryable := fmt.Errorf("wrapped: %w", &CommandNotStartedError{
		Stage: "channel_open", Err: io.EOF, Retryable: true,
	})
	if !IsCommandNotStartedError(retryable) || !IsRetryableCommandStartError(retryable) {
		t.Fatalf("retryable start error was not classified: %v", retryable)
	}

	refused := &CommandNotStartedError{
		Stage: "channel_open", Err: errors.New("administratively prohibited"),
	}
	if !IsCommandNotStartedError(refused) {
		t.Fatal("non-retryable start error should still prove the command did not start")
	}
	if IsRetryableCommandStartError(refused) {
		t.Fatal("server channel refusal should not replace the transport")
	}
	if IsCommandNotStartedError(errors.New("command may have started")) {
		t.Fatal("ordinary execution errors must not be classified as safe to retry")
	}
}

func TestRetryableChannelOpenError(t *testing.T) {
	if !isRetryableChannelOpenError(io.EOF) {
		t.Fatal("transport EOF should allow a fresh connection retry")
	}
	refused := &ssh.OpenChannelError{Reason: ssh.Prohibited, Message: "administratively prohibited"}
	if isRetryableChannelOpenError(refused) {
		t.Fatal("explicit server channel refusal should not replace the transport")
	}
}
