package localterm

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode/utf16"

	"gxShell/backend/types"
)

// DiscoverShells enumerates allowlisted local shells installed on this host.
// Frontend callers pass only the option ID back to ConnectLocalShell so the
// webview can never launch arbitrary executables.
func DiscoverShells() []types.LocalShellOption {
	if runtime.GOOS == "windows" {
		return discoverWindowsShells()
	}
	return discoverUnixShells()
}

func discoverWindowsShells() []types.LocalShellOption {
	var options []types.LocalShellOption
	if p, err := exec.LookPath("pwsh.exe"); err == nil {
		options = append(options, types.LocalShellOption{
			ID: "pwsh", Label: "PowerShell 7", Command: p, Kind: "powershell",
		})
	}
	if p, err := exec.LookPath("powershell.exe"); err == nil {
		options = append(options, types.LocalShellOption{
			ID: "powershell", Label: "Windows PowerShell", Command: p, Kind: "powershell",
		})
	}
	if p, err := exec.LookPath("cmd.exe"); err == nil {
		options = append(options, types.LocalShellOption{
			ID: "cmd", Label: "Command Prompt (CMD)", Command: p, Kind: "cmd",
		})
	}
	if gitBash := findWindowsGitBash(); gitBash != "" {
		options = append(options, types.LocalShellOption{
			ID: "git-bash", Label: "Git Bash", Command: gitBash, Args: []string{"--login", "-i"}, Kind: "bash",
		})
	}
	if wslPath, err := exec.LookPath("wsl.exe"); err == nil {
		for _, distro := range listWSLDistros(wslPath) {
			options = append(options, types.LocalShellOption{
				ID: "wsl:" + distro, Label: "WSL · " + distro, Command: wslPath, Args: []string{"-d", distro}, Kind: "wsl",
			})
		}
	}
	return options
}

func findWindowsGitBash() string {
	candidates := []string{}
	for _, env := range []string{"ProgramFiles", "ProgramFiles(x86)"} {
		if root := os.Getenv(env); root != "" {
			candidates = append(candidates, filepath.Join(root, "Git", "bin", "bash.exe"))
		}
	}
	if local := os.Getenv("LocalAppData"); local != "" {
		candidates = append(candidates, filepath.Join(local, "Programs", "Git", "bin", "bash.exe"))
	}
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

func listWSLDistros(wslPath string) []string {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, wslPath, "--list", "--quiet")
	cmd.SysProcAttr = hideWindowSysProcAttr()
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	return parseWSLDistroList(out)
}

// parseWSLDistroList decodes UTF-16LE (default on Windows wsl.exe) or UTF-8
// output, trims BOM/NUL/CRLF, and skips internal docker-desktop distros.
func parseWSLDistroList(raw []byte) []string {
	if len(raw) == 0 {
		return nil
	}
	text := decodeWSLOutput(raw)
	text = strings.TrimPrefix(text, "\ufeff")
	lines := strings.FieldsFunc(text, func(r rune) bool {
		return r == '\r' || r == '\n'
	})
	var distros []string
	seen := map[string]bool{}
	for _, line := range lines {
		name := strings.TrimSpace(strings.ReplaceAll(line, "\x00", ""))
		if name == "" {
			continue
		}
		lower := strings.ToLower(name)
		if strings.HasPrefix(lower, "docker-desktop") {
			continue
		}
		if seen[lower] {
			continue
		}
		seen[lower] = true
		distros = append(distros, name)
	}
	return distros
}

func decodeWSLOutput(raw []byte) string {
	// Detect UTF-16LE via BOM or presence of zero bytes.
	if len(raw) >= 2 && raw[0] == 0xFF && raw[1] == 0xFE {
		raw = raw[2:]
		return decodeUTF16LE(raw)
	}
	if bytes.IndexByte(raw, 0) >= 0 && len(raw)%2 == 0 {
		return decodeUTF16LE(raw)
	}
	return string(raw)
}

func decodeUTF16LE(raw []byte) string {
	u16 := make([]uint16, 0, len(raw)/2)
	for i := 0; i+1 < len(raw); i += 2 {
		u16 = append(u16, uint16(raw[i])|uint16(raw[i+1])<<8)
	}
	return string(utf16.Decode(u16))
}

func discoverUnixShells() []types.LocalShellOption {
	var options []types.LocalShellOption
	seen := map[string]bool{}
	add := func(id, label, candidate, kind string) {
		if candidate == "" {
			return
		}
		resolved, err := exec.LookPath(candidate)
		if err != nil || seen[resolved] {
			return
		}
		seen[resolved] = true
		options = append(options, types.LocalShellOption{
			ID: id, Label: label, Command: resolved, Kind: kind,
		})
	}
	if sh := os.Getenv("SHELL"); sh != "" {
		base := filepath.Base(sh)
		add("default", base+" (default)", sh, "shell")
	}
	add("zsh", "Zsh", "zsh", "shell")
	add("bash", "Bash", "bash", "bash")
	add("fish", "Fish", "fish", "shell")
	add("sh", "sh", "sh", "shell")
	return options
}
