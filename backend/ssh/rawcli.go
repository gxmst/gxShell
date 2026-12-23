package sshmanager

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	rawCLIInitialBannerQuiet = 350 * time.Millisecond
	rawCLICommandQuietWindow = 650 * time.Millisecond
	rawCLIMaxZeroOutputTicks = 4
	rawCLIMaxPagerAdvances   = 64
)

var rawCLIPagerMarkers = []string{
	"---- more ----",
	"--more--",
	"-- more --",
	"press any key to continue",
	"<--- more --->",
}

// isRawCLIPagerPrompt reports whether the tail of device output looks like a
// network-device pager prompt waiting for a space bar to advance.
func isRawCLIPagerPrompt(tail string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(tail))
	if trimmed == "" {
		return false
	}
	if idx := strings.LastIndexAny(trimmed, "\r\n"); idx >= 0 {
		trimmed = strings.TrimSpace(trimmed[idx+1:])
	}
	for _, marker := range rawCLIPagerMarkers {
		if strings.Contains(trimmed, marker) {
			return true
		}
	}
	return false
}

// stripRawCLIArtifacts removes the echoed command line (when present) and
// residual pager control sequences so callers see clean device output.
func stripRawCLIArtifacts(raw, command string) string {
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	lines := strings.Split(normalized, "\n")
	cmd := strings.TrimSpace(command)
	if len(lines) > 0 && cmd != "" && strings.TrimSpace(lines[0]) == cmd {
		lines = lines[1:]
	}
	cleaned := make([]string, 0, len(lines))
	for _, line := range lines {
		lower := strings.ToLower(strings.TrimSpace(line))
		skip := false
		for _, marker := range rawCLIPagerMarkers {
			if lower == marker {
				skip = true
				break
			}
		}
		if skip {
			continue
		}
		cleaned = append(cleaned, line)
	}
	return strings.TrimSpace(strings.Join(cleaned, "\n"))
}

// executeRawCLICommand runs one raw interactive CLI command over a dedicated
// PTY shell channel on the existing SSH client. Used only when a profile opts
// into cliMode="raw-cli" for non-POSIX network devices; standard Linux/POSIX
// sessions never enter this path.
func executeRawCLICommand(
	ctx context.Context,
	sshSession *ssh.Session,
	command string,
	maxOutput int64,
	onOutput func(stream string, chunk []byte),
) (CommandExecutionResult, error) {
	var result CommandExecutionResult
	modes := ssh.TerminalModes{
		ssh.ECHO:          0,
		ssh.TTY_OP_ISPEED: 38400,
		ssh.TTY_OP_OSPEED: 38400,
	}
	if err := runSSHStep(ctx, func() error { return sshSession.RequestPty("xterm", 40, 200, modes) }); err != nil {
		return result, &CommandNotStartedError{Stage: "pty", Err: fmt.Errorf("raw-cli pty failed: %w", err)}
	}
	stdinPipe, err := sshSession.StdinPipe()
	if err != nil {
		return result, &CommandNotStartedError{Stage: "stdin", Err: err}
	}
	stdoutPipe, err := sshSession.StdoutPipe()
	if err != nil {
		return result, &CommandNotStartedError{Stage: "stdout", Err: err}
	}
	if err := runSSHStep(ctx, sshSession.Shell); err != nil {
		return result, &CommandNotStartedError{Stage: "shell", Err: fmt.Errorf("raw-cli shell failed: %w", err)}
	}

	chunks := make(chan []byte, 64)
	done := make(chan struct{})
	defer close(done)
	go func() {
		defer close(chunks)
		buf := make([]byte, 4096)
		for {
			n, rerr := stdoutPipe.Read(buf)
			if n > 0 {
				cp := append([]byte(nil), buf[:n]...)
				select {
				case chunks <- cp:
				case <-done:
					return
				case <-ctx.Done():
					return
				}
			}
			if rerr != nil {
				return
			}
		}
	}()

	// A closed channel is consumed only after its buffered frames. A separate
	// EOF signal could win the select and discard the final output.
	bannerTimer := time.NewTimer(rawCLIInitialBannerQuiet)
	defer bannerTimer.Stop()
drainBanner:
	for {
		select {
		case _, ok := <-chunks:
			if !ok {
				return result, &CommandNotStartedError{Stage: "banner", Err: errors.New("device closed the shell before accepting input")}
			}
			bannerTimer.Reset(rawCLIInitialBannerQuiet)
		case <-bannerTimer.C:
			break drainBanner
		case <-ctx.Done():
			return result, &CommandNotStartedError{Stage: "banner", Err: ctx.Err()}
		}
	}
	write := func(input string) error {
		return runSSHStep(ctx, func() error {
			_, err := io.WriteString(stdinPipe, input)
			return err
		})
	}
	if err := write(strings.TrimSpace(command) + "\n"); err != nil {
		return result, fmt.Errorf("failed to write raw-cli command: %w", err)
	}
	outBuf := newLimitedBuffer(maxOutput)
	writer := commandOutputWriter{stream: "stdout", buffer: outBuf, callback: onOutput}
	finish := func(err error) (CommandExecutionResult, error) {
		result.Stdout = stripRawCLIArtifacts(outBuf.String(), command)
		result.Output = result.Stdout
		result.Truncated = outBuf.Truncated()
		if result.Truncated {
			result.Summary = fmt.Sprintf("(output truncated after %d bytes)", maxOutput)
		}
		if err != nil {
			result.Error = err.Error()
			result.ExitCode = 1
		} else {
			result.Summary = appendLine(result.Summary, "(Raw CLI: remote exit status unverified)")
		}
		return result, err
	}
	var tailBuf bytes.Buffer
	pagerCount := 0
	gotOutput := false
	zeroOutputTicks := 0
	quiet := time.NewTimer(rawCLICommandQuietWindow)
	defer quiet.Stop()

	for {
		select {
		case chunk, ok := <-chunks:
			if !ok {
				return finish(nil)
			}
			gotOutput = true
			_, _ = writer.Write(chunk)
			tailBuf.Write(chunk)
			if tailBuf.Len() > 256 {
				b := tailBuf.Bytes()
				tailBuf.Reset()
				tailBuf.Write(b[len(b)-256:])
			}
			if pagerCount < rawCLIMaxPagerAdvances && isRawCLIPagerPrompt(tailBuf.String()) {
				pagerCount++
				tailBuf.Reset()
				if err := write(" "); err != nil {
					return finish(err)
				}
			}
			quiet.Reset(rawCLICommandQuietWindow)
		case <-quiet.C:
			if gotOutput || zeroOutputTicks+1 >= rawCLIMaxZeroOutputTicks {
				return finish(nil)
			}
			zeroOutputTicks++
			quiet.Reset(rawCLICommandQuietWindow)
		case <-ctx.Done():
			return finish(ctx.Err())
		}
	}
}
