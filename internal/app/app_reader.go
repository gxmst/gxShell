package app

import (
	"context"
	"path/filepath"
	"sync"

	"gxShell/internal/desktop"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const readerName = "reader"

func readerLaunch(paths []string) bool {
	for _, path := range paths {
		if !isMarkdownPath(path) {
			return false
		}
	}
	return len(paths) > 0
}

func readerOptions() application.WebviewWindowOptions {
	return application.WebviewWindowOptions{
		Name: readerName, Title: "gxShell · Markdown", URL: "/?reader=1",
		Width: 1040, Height: 800, MinWidth: 390, MinHeight: 320,
		Hidden: true, EnableFileDrop: true,
	}
}

func workbenchOptions() application.WebviewWindowOptions {
	return application.WebviewWindowOptions{
		Name: "main", Title: "gxShell", Width: 1180, Height: 760, MinWidth: 900, MinHeight: 620,
		Frameless: true, EnableFileDrop: true,
	}
}

// Each native window gets its own queue. The first empty read hands off to
// live events under the same lock as enqueue, including during a cold launch.
type documentQueue struct {
	mu    sync.Mutex
	paths []string
	ready bool
	open  map[string]bool
}

// Registry entries are routing hints only. They never authorize file access.
// Each window owns its own list, including tabs with unsaved drafts.
func (a *App) SetOpenMarkdownFiles(ctx context.Context, paths []string) {
	win := callerWindow(ctx)
	if win == nil {
		return
	}
	open := make(map[string]bool)
	for _, path := range paths {
		path = filepath.Clean(path)
		if isMarkdownPath(path) && a.isFileAllowed(path) {
			open[allowedFileKey(path)] = true
		}
	}
	a.windowMu.Lock()
	defer a.windowMu.Unlock()
	if reader := a.viewWindows[readerName]; reader != nil && win == reader.window {
		reader.files.open = open
	} else if win == desktop.MainWindow(a.ctx.Get()) && win.Name() == "main" {
		a.workbenchFiles.open = open
	}
}

func (a *App) readerHasFile(key string) bool {
	a.windowMu.Lock()
	defer a.windowMu.Unlock()
	reader := a.viewWindows[readerName]
	return reader != nil && reader.files.open[key]
}

func (a *App) workbenchHasFile(path string) bool {
	a.windowMu.Lock()
	defer a.windowMu.Unlock()
	return a.workbenchFiles.open[allowedFileKey(filepath.Clean(path))]
}

func (q *documentQueue) enqueue(path string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.ready {
		return false
	}
	q.paths = append(q.paths, path)
	return true
}

func (q *documentQueue) next() string {
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.paths) == 0 {
		q.ready = true
		q.paths = nil
		return ""
	}
	path := q.paths[0]
	q.paths = q.paths[1:]
	return path
}

func (a *App) GetReaderFile(ctx context.Context) string {
	win := callerWindow(ctx)
	// A reused WebView2 environment can load the page before openView has
	// installed its window record. Wait for registration before draining.
	a.openViewMu.Lock()
	defer a.openViewMu.Unlock()
	a.windowMu.Lock()
	defer a.windowMu.Unlock()
	view := a.viewWindows[readerName]
	if win == nil || view == nil || view.window != win {
		return ""
	}
	return view.files.next()
}

func (a *App) openReader(paths []string) bool {
	// Second-instance launches run on the desktop thread. Hold registration
	// through the first enqueue so GetReaderFile cannot observe an empty queue.
	a.openViewMu.Lock()
	defer a.openViewMu.Unlock()
	if err := a.openViewLocked(readerOptions(), true, false, nil); err != nil {
		return false
	}
	a.windowMu.Lock()
	view := a.viewWindows[readerName]
	a.windowMu.Unlock()
	for _, path := range paths {
		allowed := a.allowFile(path)
		if allowed == "" {
			continue
		}
		a.windowMu.Lock()
		if view == nil || a.viewWindows[readerName] != view || view.closing {
			a.windowMu.Unlock()
			return false
		}
		if !view.files.enqueue(allowed) {
			view.window.DispatchWailsEvent(&application.CustomEvent{Name: "file:open-external", Data: allowed})
		}
		a.windowMu.Unlock()
	}
	return true
}
