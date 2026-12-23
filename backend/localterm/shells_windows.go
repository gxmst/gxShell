//go:build windows

package localterm

import "syscall"

// hideWindowSysProcAttr prevents wsl.exe from flashing a console window when
// invoked by the GUI process. CREATE_NO_WINDOW (0x08000000) suppresses console
// allocation; HideWindow covers shells that still spawn one.
func hideWindowSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x08000000,
	}
}
