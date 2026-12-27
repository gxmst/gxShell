//go:build windows

package localterm

import (
	"errors"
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

// With ReleasePseudoConsole the last attached process can close the input pipe
// while its final output is still draining. The original shell may exit earlier
// than its children, so keep forwarding input until the pipe itself closes.
func isConsoleInputEOF(err error) bool {
	return releasePseudoConsole.Find() == nil && (errors.Is(err, windows.ERROR_NO_DATA) ||
		errors.Is(err, windows.ERROR_BROKEN_PIPE) || errors.Is(err, windows.ERROR_PIPE_NOT_CONNECTED))
}

func (s *Session) finishPTYOutput() {
	// Older Windows versions flush synchronously during ClosePseudoConsole.
	// Keep the duplicate output handle open so the reader can drain to EOF.
	if releasePseudoConsole.Find() != nil {
		s.closePTY()
	}
}

func (s *Session) forceClosePTY() {
	if s.outputReader != nil {
		_ = s.outputReader.Close()
	}
	if console, ok := s.pty.(*xpty.ConPty); ok {
		// Forced close must break the output pipe before ClosePseudoConsole,
		// which can otherwise wait on a renderer that has stopped consuming.
		_ = console.OutPipe().Close()
	}
	s.closePTY()
}
