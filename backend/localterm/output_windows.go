//go:build windows

package localterm

import (
	"fmt"
	"io"
	"os"

	"github.com/charmbracelet/x/xpty"
	"golang.org/x/sys/windows"
)

var releasePseudoConsole = windows.NewLazySystemDLL("kernel32.dll").NewProc("ReleasePseudoConsole")

func prepareOutputReader(pty xpty.Pty) (io.ReadCloser, error) {
	console := pty.(*xpty.ConPty)
	var handle windows.Handle
	process := windows.CurrentProcess()
	if err := windows.DuplicateHandle(process, windows.Handle(console.OutPipeFd()), process, &handle, 0, false, windows.DUPLICATE_SAME_ACCESS); err != nil {
		return nil, err
	}
	reader := os.NewFile(uintptr(handle), "local-terminal-output")
	// Windows 11 24H2 can keep the console alive after its initial process
	// exits. Release ownership so it flushes and closes its pipes once all
	// attached clients have exited. Closing it immediately can lose that frame.
	if releasePseudoConsole.Find() == nil {
		result, _, _ := releasePseudoConsole.Call(pty.Fd())
		if int32(result) < 0 {
			_ = reader.Close()
			return nil, fmt.Errorf("release pseudoconsole: HRESULT %#x", uint32(result))
		}
	}
	return reader, nil
}

func finishPTYOutput(pty xpty.Pty) {
	// Older Windows versions flush synchronously during ClosePseudoConsole.
	// Keep the duplicate output handle open so the reader can drain to EOF.
	if releasePseudoConsole.Find() != nil {
		_ = pty.Close()
	}
}

func closePTY(pty xpty.Pty, reader io.Closer) {
	if reader != nil {
		_ = reader.Close()
	}
	if console, ok := pty.(*xpty.ConPty); ok {
		// Forced close must break the output pipe before ClosePseudoConsole,
		// which can otherwise wait on a renderer that has stopped consuming.
		_ = console.OutPipe().Close()
	}
	if pty != nil {
		_ = pty.Close()
	}
}
