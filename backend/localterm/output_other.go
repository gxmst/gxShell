//go:build !windows

package localterm

import (
	"io"

	"github.com/charmbracelet/x/xpty"
)

func prepareOutputReader(pty xpty.Pty) (io.ReadCloser, error) {
	// The child owns its inherited slave descriptor after Start. Releasing the
	// parent's copy allows the master to reach EOF when the child exits.
	if terminal, ok := pty.(*xpty.UnixPty); ok {
		_ = terminal.Slave().Close()
	}
	return pty, nil
}

func finishPTYOutput(xpty.Pty) {}

func closePTY(pty xpty.Pty, _ io.Closer) {
	if pty != nil {
		_ = pty.Close()
	}
}
