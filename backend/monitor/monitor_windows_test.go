package monitor

import (
	"context"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestWindowsMonitorRunsMultilineScriptAtStdinEOF(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "cmd.exe")
	// cmd.exe uses its own argument quoting rules. Pass the same command
	// text the default Windows OpenSSH shell receives.
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: "cmd.exe /d /s /c " + windowsMonitorCommandLine}
	cmd.Stdin = strings.NewReader("if ($true) {\n    Write-Output 'metrics'\n}")
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PowerShell launcher failed: %v\n%s", err, output)
	}
	if got := strings.TrimSpace(string(output)); got != "metrics" {
		t.Fatalf("PowerShell output = %q, want %q", got, "metrics")
	}
}
