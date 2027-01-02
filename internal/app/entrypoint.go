package app

import (
	"context"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// This file is the seam between the root Wails entry point (package main) and
// the application implementation, which lives here so the repository root stays
// readable.
//
// Everything below is a PACKAGE-LEVEL FUNCTION on purpose, and that choice is
// load-bearing rather than stylistic. main.go registers *App as a Wails service, and Wails binds every exported method of a bound struct as a callable
// the webview can invoke by name. Exporting lifecycle plumbing as App methods
// so main.go could reach it would therefore also hand it to the renderer.
//
// That is not hypothetical. HandleSecondInstanceLaunch feeds its arguments to
// allowFile, which is what authorizes a path for ReadLocalFile/WriteLocalFile.
// Bound to the frontend, it lets a compromised renderer authorize any path
// whose extension is in the supported text list -- .env, .json, .conf, .yaml
// among them -- and then read it, or overwrite a .ps1/.bat/.sh/.service file.
// The allowedFileSet doc comment promises exactly the opposite.
//
// Package-level functions are not part of any bound struct, so they stay
// invisible to the webview while remaining callable from main.go.

// Hooks carries the Wails lifecycle callbacks for one App. Fields are plain
// funcs rather than methods so that handing them to options.App never widens
// the bound surface.
type Hooks struct {
	Startup              func(ctx context.Context) error
	PrepareWindow        func(ctx context.Context)
	Shutdown             func(ctx context.Context)
	CanLaunch            func() bool
	SecondInstanceLaunch func(args []string)
}

// NewHooks returns the lifecycle callbacks for a. Call it once, after any
// SetTrayIcon/SetStartupFilePath, and wire the fields into options.App.
func NewHooks(a *App) Hooks {
	return Hooks{
		Startup:              a.startup,
		PrepareWindow:        a.prepareWindow,
		Shutdown:             a.shutdown,
		CanLaunch:            a.canLaunch,
		SecondInstanceLaunch: a.handleSecondInstanceLaunch,
	}
}

// SetTrayIcon supplies the tray icon bytes. The icon is embedded in main.go
// because //go:embed cannot reference a parent directory, so internal/app
// cannot reach build/windows/icon.png on its own.
func SetTrayIcon(a *App, icon []byte) {
	a.trayIcon = append([]byte(nil), icon...)
}

// LaunchDocuments also handles older Wails senders that pass relative paths.
func LaunchDocuments(args []string, workingDir string) []string {
	var paths []string
	for _, path := range args {
		if path == "" || strings.HasPrefix(path, "-") || !isSupportedDocumentPath(path) {
			continue
		}
		if !filepath.IsAbs(path) && filepath.IsAbs(workingDir) {
			path = filepath.Join(workingDir, path)
		}
		if abs, err := filepath.Abs(path); err == nil {
			paths = append(paths, abs)
		}
	}
	return paths
}

// SetStartupFilePath records a document the OS passed on the command line (an
// "Open with" or double-click launch). prepareWindow authorizes and stashes it.
//
// Never expose this to the frontend: it is an input to the allowFile decision
// in prepareWindow, and a renderer that could set it would be choosing what the app
// treats as a genuine user file choice.
func SetStartupFilePath(a *App, path string) {
	a.startupFilePaths = append(a.startupFilePaths, path)
}

// InitialWindowOptions creates only one WebView for an Explorer launch. File
// names are delivered through the native queue, never through the URL.
func InitialWindowOptions(a *App) application.WebviewWindowOptions {
	options := workbenchOptions()
	if readerLaunch(a.startupFilePaths) {
		options = readerOptions()
	} else if len(a.startupFilePaths) > 0 {
		options.URL = "/?openDocument=1"
	}
	ApplyInitialMainWindowTheme(&options)
	return options
}

// SetupSystemTray installs the Wails tray menu for the workbench.
func SetupSystemTray(a *App) {
	a.setupSystemTray()
}
