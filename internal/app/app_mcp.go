package app

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"unicode"

	"gxShell/backend/mcpserver"
)

type MCPConnectionInfo struct {
	Running         bool   `json:"running"`
	AuthorizedCount *int   `json:"authorizedCount"`
	URL             string `json:"url"`
	CLIPath         string `json:"cliPath"`
	GuidePath       string `json:"guidePath"`
	SkillReadmePath string `json:"skillReadmePath"`
	CodexConfig     string `json:"codexConfig"`
	ClaudeConfig    string `json:"claudeConfig"`
}

// GetMCPConnectionInfo reports this instance's listener, not the saved switch
// or the presence of a process on the same port. Never send profile details.
func (a *App) GetMCPConnectionInfo() (MCPConnectionInfo, error) {
	exe, _ := os.Executable()
	info, err := mcpConnectionInfo(exe)
	if err != nil {
		return MCPConnectionInfo{}, err
	}
	info.Running = a.cliServer.Load() != nil
	if a.store != nil {
		if profiles, err := a.store.ListProfiles(); err == nil {
			count := 0
			for _, profile := range profiles {
				if profile.CliEnabled && cliProfileName(profile) != "" {
					count++
				}
			}
			info.AuthorizedCount = &count
		}
	}
	return info, nil
}

func mcpConnectionInfo(exe string) (MCPConnectionInfo, error) {
	info := MCPConnectionInfo{URL: "http://" + cliAddress + "/mcp", CLIPath: findCLIExecutable(exe)}
	root := desktopRoot(exe)
	info.SkillReadmePath = firstGuide(filepath.Join(root, "skills", "README.md"))
	transport := "http"
	if info.CLIPath != "" {
		transport = "stdio"
		cliDir := filepath.Dir(info.CLIPath)
		info.GuidePath = firstGuide(
			filepath.Join(cliDir, "agent-guide.md"),
			filepath.Join(cliDir, "docs", "agent-guide.md"),
			filepath.Join(root, "CLI", "agent-guide.md"),
			filepath.Join(root, "docs", "agent-guide.md"),
			filepath.Join(root, "skills", "gxshell", "references", "agent-guide.md"),
		)
	}
	var codex, claude strings.Builder
	if err := mcpserver.WriteClientConfig(&codex, "codex", transport, info.CLIPath, info.URL); err != nil {
		return MCPConnectionInfo{}, err
	}
	if err := mcpserver.WriteClientConfig(&claude, "claude", transport, info.CLIPath, info.URL); err != nil {
		return MCPConnectionInfo{}, err
	}
	info.CodexConfig, info.ClaudeConfig = codex.String(), claude.String()
	return info, nil
}

func firstGuide(paths ...string) string {
	for _, path := range paths {
		if filepath.IsAbs(path) && strings.IndexFunc(path, unicode.IsControl) < 0 {
			if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
				return path
			}
		}
	}
	return ""
}

func desktopRoot(exe string) string {
	dir := filepath.Dir(exe)
	// scripts/build.ps1 places the GUI in build/bin and the CLI at the repo root.
	if filepath.Base(dir) == "bin" && filepath.Base(filepath.Dir(dir)) == "build" {
		return filepath.Dir(filepath.Dir(dir))
	}
	return dir
}

func findCLIExecutable(exe string) string {
	name := "gxshell-cli"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	var candidates []string
	if filepath.IsAbs(exe) {
		dir := filepath.Dir(exe)
		candidates = append(candidates, filepath.Join(dir, "CLI", name), filepath.Join(dir, name))
		if root := desktopRoot(exe); root != dir {
			candidates = append(candidates, filepath.Join(root, name))
		}
	}
	for _, candidate := range append(candidates, name) {
		path, err := exec.LookPath(candidate)
		if err == nil && filepath.IsAbs(path) && strings.IndexFunc(path, unicode.IsControl) < 0 {
			return path
		}
	}
	return ""
}
