//go:build windows

package localterm

import (
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestLocalShellExitKeepsAttachedChildInput(t *testing.T) {
	if releasePseudoConsole.Find() != nil {
		t.Skip("requires ReleasePseudoConsole")
	}
	var output strings.Builder
	exited := make(chan struct{})
	m := NewManager(func(event string, payload any) {
		switch event {
		case "terminal:data":
			output.WriteString(payload.(map[string]any)["data"].(string))
		case "terminal:disconnected":
			close(exited)
		}
	})
	info, err := m.ConnectCommand("cmd.exe", []string{"/d", "/q"}, "CMD", t.TempDir(), 100, 30)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Shutdown)
	session, err := m.get(info.ID)
	if err != nil {
		t.Fatal(err)
	}
	parent, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(session.cmd.Process.Pid))
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(parent)
	if err := m.Write(info.ID, "start /b cmd.exe /d /q & exit\r\n"); err != nil {
		t.Fatal(err)
	}
	if status, err := windows.WaitForSingleObject(parent, 5000); err != nil || status != windows.WAIT_OBJECT_0 {
		t.Fatalf("parent did not exit: status=%d, error=%v", status, err)
	}
	if err := m.Write(info.ID, "echo GXSHELL_CHILD_^OUTPUT & exit\r\n"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-exited:
		if !strings.Contains(output.String(), "GXSHELL_CHILD_OUTPUT") {
			t.Fatalf("child did not receive input: %q", output.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("attached child did not exit")
	}
}

func TestLocalShellExitDrainsOutputAfterLateInput(t *testing.T) {
	if releasePseudoConsole.Find() != nil {
		t.Skip("requires ReleasePseudoConsole")
	}
	resume := make(chan struct{})
	data := make(chan string, 32)
	failed := make(chan string, 1)
	exited := make(chan struct{})
	m := NewManager(func(event string, payload any) {
		switch event {
		case "terminal:data":
			data <- payload.(map[string]any)["data"].(string)
			<-resume
		case "terminal:error":
			failed <- payload.(map[string]any)["error"].(string)
		case "terminal:disconnected":
			close(exited)
		}
	})
	m.EnableOutputFlowControl()
	info, err := m.ConnectCommand("cmd.exe", []string{"/d", "/q"}, "CMD", t.TempDir(), 100, 30)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Shutdown)
	// Hold the first delivery so the final frame stays queued after cmd exits.
	deadline := time.After(5 * time.Second)
	func() {
		defer close(resume)
		select {
		case <-data:
		case <-deadline:
			t.Fatal("missing initial console output")
		}
		if err := m.Write(info.ID, "echo GXSHELL_FINAL_^OUTPUT & exit\r\n"); err != nil {
			t.Fatal(err)
		}
		for {
			select {
			case <-time.After(5 * time.Millisecond):
				if m.Write(info.ID, " ") != nil {
					return
				}
			case <-deadline:
				t.Fatal("console input remained open after exit")
			}
		}
	}()
	select {
	case <-exited:
	case <-deadline:
		t.Fatal("console did not finish draining output")
	}
	close(data)
	var tail strings.Builder
	for text := range data {
		tail.WriteString(text)
	}
	select {
	case message := <-failed:
		t.Errorf("late input raised a terminal error: %s", message)
	default:
	}
	if !strings.Contains(tail.String(), "GXSHELL_FINAL_OUTPUT") {
		t.Fatalf("final shell output lost: %q", tail.String())
	}
}
