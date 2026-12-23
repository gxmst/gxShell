//go:build !windows

package localterm

import "syscall"

func hideWindowSysProcAttr() *syscall.SysProcAttr {
	return nil
}
