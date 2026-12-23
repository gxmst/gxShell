package app

import (
	"errors"
	"strings"

	"gxShell/backend/runbook"
	runtime "gxShell/internal/desktop"
)

// SelectRunbookDir opens a native folder picker so the user can add a local
// read-only runbook/documentation directory.
func (a *App) SelectRunbookDir() (string, error) {
	ctx := a.ctx.Get()
	if ctx == nil {
		return "", errors.New("desktop unavailable")
	}
	return runtime.OpenDirectoryDialog(ctx, runtime.OpenDialogOptions{
		Title: "Select Runbook Directory",
	})
}

// SearchRunbooks searches the user's configured local runbook directories and
// returns verbatim line-numbered excerpts.
func (a *App) SearchRunbooks(query string) ([]runbook.Match, error) {
	if a.store == nil {
		return []runbook.Match{}, nil
	}
	settings, err := a.store.GetSettings()
	if err != nil {
		return nil, err
	}
	return runbook.Search(settings.RunbookDirs, query, 12)
}

// ReadRunbookSlice reads a verbatim line range from a file inside the
// configured runbook directories.
func (a *App) ReadRunbookSlice(filePath string, startLine, endLine int) (runbook.Slice, error) {
	if a.store == nil {
		return runbook.Slice{}, errors.New("settings store unavailable")
	}
	settings, err := a.store.GetSettings()
	if err != nil {
		return runbook.Slice{}, err
	}
	return runbook.ReadSlice(settings.RunbookDirs, filePath, startLine, endLine)
}

func (a *App) executeLocalRunbookSearch(query string) string {
	matches, err := a.SearchRunbooks(strings.TrimSpace(query))
	if err != nil {
		return "Error searching local runbooks: " + err.Error()
	}
	return runbook.FormatSearchMatches(matches)
}
