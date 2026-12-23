//go:build !windows

package app

import "os/exec"

func configureHiddenSubprocess(cmd *exec.Cmd) {}
