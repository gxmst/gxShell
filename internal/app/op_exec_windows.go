//go:build windows

package app

import (
	"os/exec"
	"syscall"
)

// configureHiddenSubprocess prevents CLI helpers such as op.exe from flashing
// a console window when invoked by the desktop GUI process.
func configureHiddenSubprocess(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x08000000,
	}
}
