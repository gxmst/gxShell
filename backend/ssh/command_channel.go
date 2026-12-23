package sshmanager

import (
	"context"
	"fmt"

	"golang.org/x/crypto/ssh"
)

// SSH channel opens have no context in x/crypto. Only transfer ownership on
// an unbuffered handoff so a late response cannot leak a channel or run an
// abandoned command. The underlying transport belongs to the user's terminal.
func openCommandSession(ctx context.Context, client *ssh.Client) (*ssh.Session, error) {
	type opened struct {
		channel *ssh.Session
		err     error
	}
	ready := make(chan opened)
	go func() {
		channel, err := client.NewSession()
		select {
		case ready <- opened{channel, err}:
		case <-ctx.Done():
			if channel != nil {
				_ = channel.Close()
			}
		}
	}()
	select {
	case result := <-ready:
		if err := ctx.Err(); err != nil {
			if result.channel != nil {
				go result.channel.Close()
			}
			return nil, &CommandNotStartedError{Stage: "channel_open", Err: err}
		}
		if result.err != nil {
			return nil, &CommandNotStartedError{
				Stage:     "channel_open",
				Err:       fmt.Errorf("failed to create SSH session: %w", result.err),
				Retryable: isRetryableChannelOpenError(result.err),
			}
		}
		return result.channel, nil
	case <-ctx.Done():
		return nil, &CommandNotStartedError{Stage: "channel_open", Err: ctx.Err()}
	}
}

// All round trips consume the same budget, including PTY setup and writes.
func runSSHStep(ctx context.Context, step func() error) error {
	done := make(chan error, 1)
	go func() {
		if err := ctx.Err(); err != nil {
			done <- err
			return
		}
		done <- step()
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func closeCommandSession(ctx context.Context, channel *ssh.Session) {
	// Closing a channel writes to the same connection that may be stalled.
	closed := make(chan struct{})
	go func() {
		_ = channel.Close()
		close(closed)
	}()
	select {
	case <-closed:
	case <-ctx.Done():
	}
}

func (r *CommandExecutionResult) markTimeout() {
	r.TimedOut = true
	r.ExitCode = 124
	r.Error = "remote command timeout"
}

func (r CommandExecutionResult) Unverified() bool {
	return !r.RemoteExitObserved && !r.TimedOut && r.Error == "" && r.ExitCode == 0
}
