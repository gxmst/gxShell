package sshmanager

import (
	"context"
	"errors"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
	"net"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

func TestChannelOpenSharesDeadlineAndDropsLateReplies(t *testing.T) {
	for _, mode := range []string{"cancel", "timeout", "raw-cli", "probe"} {
		t.Run(mode, func(t *testing.T) {
			opened, release := make(chan struct{}), make(chan struct{})
			var requests atomic.Int32
			profile, known, _ := echoSSHServer(t, echoSSHObservation{
				openChannel: func() { close(opened); <-release },
				request:     func(req *ssh.Request) { requests.Add(1) },
			})
			callback, err := knownhosts.New(known)
			if err != nil {
				t.Fatal(err)
			}
			client, err := ssh.Dial("tcp", net.JoinHostPort(profile.Host, strconv.Itoa(profile.Port)), &ssh.ClientConfig{User: "test", HostKeyCallback: callback, Timeout: time.Second})
			if err != nil {
				t.Fatal(err)
			}
			defer client.Close()
			defer close(release)
			m := NewManager(known, nil, nil)
			m.sessions["test"] = &Session{client: client, cliMode: mode}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			finished := make(chan error, 1)
			go func() {
				budget := 150 * time.Millisecond
				if mode == "probe" {
					_, err := m.Exec("test", "uptime", budget)
					finished <- err
					return
				}
				if mode == "cancel" {
					budget = 10 * time.Second
				}
				result, err := m.ExecuteCommandResult(ctx, "test", "uptime", budget, 512)
				if mode != "cancel" && (!result.TimedOut || result.ExitCode != 124) {
					t.Errorf("timeout status: %+v", result)
				}
				finished <- err
			}()
			select {
			case <-opened:
			case <-time.After(2 * time.Second):
				t.Fatal("no channel request")
			}
			if mode == "cancel" {
				cancel()
			}
			select {
			case err := <-finished:
				target := context.DeadlineExceeded
				if mode == "cancel" {
					target = context.Canceled
				}
				if !errors.Is(err, target) || !IsCommandNotStartedError(err) || IsRetryableCommandStartError(err) {
					t.Fatalf("unexpected result: %v", err)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("blocked opening channel")
			}
			t.Cleanup(func() {
				if requests.Load() != 0 {
					t.Errorf("sent %d requests after cancellation", requests.Load())
				}
			})
		})
	}
}

func TestCancelledCommandDoesNotLookupSession(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	m := NewManager("", nil, nil)
	_, err := m.ExecuteCommandResultStream(ctx, "absent", "uptime", nil, time.Second, 1024, nil)
	var notStarted *CommandNotStartedError
	if !errors.Is(err, context.Canceled) || !errors.As(err, &notStarted) || notStarted.Retryable {
		t.Fatalf("cancelled command: %v", err)
	}
}

func TestCancellationDuringChannelOpenDoesNotSendExec(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var commands atomic.Int32
	profile, known, _ := echoSSHServer(t, echoSSHObservation{
		openChannel: cancel,
		request: func(r *ssh.Request) {
			if r.Type == "exec" {
				commands.Add(1)
			}
		},
	})
	callback, err := knownhosts.New(known)
	if err != nil {
		t.Fatal(err)
	}
	client, err := ssh.Dial("tcp", net.JoinHostPort(profile.Host, strconv.Itoa(profile.Port)), &ssh.ClientConfig{User: "test", HostKeyCallback: callback, Timeout: time.Second})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	m := NewManager(known, nil, nil)
	m.sessions["test"] = &Session{client: client}
	_, err = m.ExecuteCommandResultStream(ctx, "test", "uptime", nil, time.Second, 1024, nil)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("command error: %v", err)
	}
	if commands.Load() != 0 {
		t.Fatal("exec sent after cancellation during channel open")
	}
}
