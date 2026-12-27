package localterm

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"gxShell/backend/termio"
)

func TestLocalShellStreamsAndClosesAfterExit(t *testing.T) {
	data := make(chan string, 256)
	exited := make(chan struct{}, 1)
	m := NewManager(func(event string, payload any) {
		if event == "terminal:data" {
			data <- payload.(map[string]any)["data"].(string)
		}
		if event == "terminal:disconnected" {
			exited <- struct{}{}
		}
	})
	shell := "/bin/sh"
	ready := "printf 'GXSHELL_%s\\n' READY\n"
	finish := "printf 'GXSHELL_FINAL_%s\\n' OUTPUT; exit\n"
	if runtime.GOOS == "windows" {
		shell = "cmd.exe"
		ready = "echo GXSHELL_^READY\r\n"
		finish = "echo GXSHELL_FINAL_^OUTPUT & exit\r\n"
	}
	info, err := m.ConnectWithOptions(shell, t.TempDir(), 100, 30)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Shutdown)
	// Observe output before exit so an early process-wait failure cannot pass.
	if err := m.Write(info.ID, ready); err != nil {
		t.Fatal(err)
	}
	var output strings.Builder
	timeout := time.NewTimer(5 * time.Second)
	defer timeout.Stop()
	for !strings.Contains(output.String(), "GXSHELL_READY") {
		select {
		case chunk := <-data:
			output.WriteString(chunk)
		case <-exited:
			t.Fatal("local shell closed before it produced command output")
		case <-timeout.C:
			t.Fatal("local shell did not produce output")
		}
	}
	if _, err := m.Get(info.ID); err != nil {
		t.Fatalf("running shell disappeared: %v", err)
	}
	if err := m.Write(info.ID, finish); err != nil {
		t.Fatal(err)
	}
	select {
	case <-exited:
	case <-time.After(5 * time.Second):
		t.Fatal("exited shell remained registered")
	}
	if len(m.List()) != 0 {
		t.Fatal("exited shell was not removed")
	}
	for {
		select {
		case chunk := <-data:
			output.WriteString(chunk)
		default:
			if !strings.Contains(output.String(), "GXSHELL_FINAL_OUTPUT") {
				t.Fatalf("final shell output lost: %q", output.String())
			}
			return
		}
	}
}

func TestLocalShellFlowControlRecoversAndDisconnectsWithoutCredit(t *testing.T) {
	for _, acknowledge := range []bool{true, false} {
		t.Run(fmt.Sprintf("acknowledge=%t", acknowledge), func(t *testing.T) {
			data := make(chan map[string]any, 128)
			exited := make(chan struct{}, 1)
			m := NewManager(func(event string, payload any) {
				if event == "terminal:data" {
					data <- payload.(map[string]any)
				}
				if event == "terminal:disconnected" {
					exited <- struct{}{}
				}
			})
			m.EnableOutputFlowControl()
			shell, command := "/bin/sh", "cat payload.txt; printf 'GXSHELL_%s\\n' COMPLETE\n"
			if runtime.GOOS == "windows" {
				shell = "cmd.exe"
				command = "type payload.txt\r\necho GXSHELL_^COMPLETE\r\n"
			}
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "payload.txt"), []byte(strings.Repeat("0123456789012345678901234567890123456789\r\n", 20000)), 0600); err != nil {
				t.Fatal(err)
			}
			info, err := m.ConnectWithOptions(shell, dir, 100, 30)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(m.Shutdown)
			if err := m.Write(info.ID, command); err != nil {
				t.Fatal(err)
			}
			var received uint64
			// ConPTY renders screen updates, so its output rate depends on host
			// load. Detect a stalled reader independently of total throughput.
			deadline := time.NewTimer(10 * time.Second)
			defer deadline.Stop()
			for received < termio.OutputWindow-64*1024 {
				select {
				case event := <-data:
					received = event["outputOffset"].(uint64)
					deadline.Reset(10 * time.Second)
				case <-deadline.C:
					t.Fatalf("local shell did not fill its output window: received %d bytes", received)
				}
			}
			if acknowledge {
				var replay string
				for _, chunk := range m.ReplayOutput(info.ID) {
					replay += chunk.Data
				}
				if len(replay) == 0 || len(replay) > termio.OutputWindow {
					t.Fatalf("invalid replay size %d", len(replay))
				}
				m.AcknowledgeOutput(info.ID, received, "")
				deadline.Reset(10 * time.Second)
				var tail strings.Builder
				for !strings.Contains(tail.String(), "GXSHELL_COMPLETE") {
					select {
					case event := <-data:
						tail.WriteString(event["data"].(string))
						m.AcknowledgeOutput(info.ID, event["outputOffset"].(uint64), "")
						deadline.Reset(10 * time.Second)
					case <-deadline.C:
						t.Fatal("renderer acknowledgement did not resume output")
					}
				}
			}
			closed := make(chan error, 1)
			go func() { closed <- m.Disconnect(info.ID) }()
			select {
			case err := <-closed:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("closing a local shell waited on renderer credit")
			}
			select {
			case <-exited:
			default:
				t.Fatal("close returned before terminal:disconnected")
			}
			if len(m.List()) != 0 {
				t.Fatal("closed shell remained registered")
			}
		})
	}
}

func TestLocalShellClosesWithAnIdleOutputReader(t *testing.T) {
	m := NewManager(func(string, any) {})
	shell := "/bin/sh"
	if runtime.GOOS == "windows" {
		shell = "cmd.exe"
	}
	info, err := m.ConnectWithOptions(shell, t.TempDir(), 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Shutdown)
	closed := make(chan error, 1)
	go func() { closed <- m.Disconnect(info.ID) }()
	select {
	case err := <-closed:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("idle output reader prevented close")
	}
}

func TestLocalShellClosesDuringInputAndResize(t *testing.T) {
	m := NewManager(func(string, any) {})
	m.EnableOutputFlowControl()
	shell := "/bin/sh"
	if runtime.GOOS == "windows" {
		shell = "cmd.exe"
	}
	info, err := m.ConnectWithOptions(shell, t.TempDir(), 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Shutdown)
	// Queue more input than the pipe can buffer, without submitting a command.
	if err := m.Write(info.ID, strings.Repeat(" ", 512*1024)); err != nil {
		t.Fatal(err)
	}
	started := make(chan error, 2)
	finished := make(chan error, 3)
	for width := 80; width <= 81; width++ {
		go func() {
			started <- m.Resize(info.ID, width, 24)
			for m.Resize(info.ID, width, 24) == nil {
				runtime.Gosched()
			}
			finished <- nil
		}()
	}
	deadline := time.After(5 * time.Second)
	wait := func(result <-chan error) {
		t.Helper()
		select {
		case err := <-result:
			if err != nil {
				t.Fatal(err)
			}
		case <-deadline:
			t.Fatal("terminal stalled during concurrent input, resize and close")
		}
	}
	for range 2 {
		wait(started)
	}
	go func() { finished <- m.Disconnect(info.ID) }()
	for range 3 {
		wait(finished)
	}
}
