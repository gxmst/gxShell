package core

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

// Names are display text only. A tmux server can reuse $0 after a restart,
// so retain its PID and the creation time as part of the selection.
const tmuxFormat = "#{pid}:#{session_created}:#{session_id} #{pane_id} #{session_windows} #{session_attached} #{session_name}"

// Stabilize missing-socket diagnostics without forcing session names into ASCII.
const tmuxList = "LC_ALL= LC_MESSAGES=C tmux -N list-sessions -F '" + tmuxFormat + "'"
const tmuxOutputLimit = 128 << 10

var tmuxKey = regexp.MustCompile(`^([0-9]{1,10}:[0-9]{1,12}):(\$[0-9]{1,10})$`)
var tmuxPane = regexp.MustCompile(`^%[0-9]{1,10}$`)

type tmuxSession struct {
	Key     string `json:"key"`
	Pane    string `json:"pane"`
	Windows int    `json:"windows"`
	Clients int    `json:"clients"`
	Name    string `json:"name"`
}

type tmuxRequest struct {
	EndpointID string `json:"endpointId"`
	Generation uint64 `json:"generation"`
	Key        string `json:"key"`
	Pane       string `json:"pane"`
	Name       string `json:"name"`
}

type tmuxSSH interface {
	Get(string) (types.SessionInfo, error)
	ExecuteCommandResult(context.Context, string, string, time.Duration, int64) (sshmanager.CommandExecutionResult, error)
	OpenAttachedCommand(context.Context, string, sshmanager.AttachedCommand) (types.SessionInfo, error)
}

func parseTmuxSession(line string) (tmuxSession, bool) {
	fields := strings.SplitN(strings.TrimSuffix(line, "\r"), " ", 5)
	if len(fields) != 5 || !tmuxKey.MatchString(fields[0]) || !tmuxPane.MatchString(fields[1]) {
		return tmuxSession{}, false
	}
	windows, errW := strconv.Atoi(fields[2])
	clients, errC := strconv.Atoi(fields[3])
	if errW != nil || errC != nil || windows < 1 || clients < 0 || fields[4] == "" || strings.IndexFunc(fields[4], unicode.IsControl) >= 0 {
		return tmuxSession{}, false
	}
	return tmuxSession{Key: fields[0], Pane: fields[1], Windows: windows, Clients: clients, Name: fields[4]}, true
}

func tmuxCheckResult(w http.ResponseWriter, action string, result sshmanager.CommandExecutionResult, err error) bool {
	switch {
	case err != nil || !result.RemoteExitObserved || result.TimedOut || result.Error != "":
		writeJSONError(w, http.StatusBadGateway, "tmuxFailed")
	case result.Truncated:
		writeJSONError(w, http.StatusBadGateway, "tmuxTooLarge")
	case result.ExitCode == 0:
		return true
	case result.ExitCode == 127:
		writeJSONError(w, http.StatusBadGateway, "tmuxMissing")
	case action != "list":
		writeJSONError(w, http.StatusConflict, "tmuxTargetChanged")
	case strings.Contains(result.Stderr, "no server running") || strings.Contains(result.Stderr, "no sessions") ||
		(strings.Contains(result.Stderr, "error connecting to") && strings.Contains(result.Stderr, "No such file or directory")):
		writeJSON(w, http.StatusOK, []tmuxSession{})
	default:
		writeJSONError(w, http.StatusBadGateway, "tmuxFailed")
	}
	return false
}

// Opening the PTY takes another round trip. Recheck the server, creation time
// and active pane inside tmux. Escape $ for the second parse by if-shell.
func tmuxAttachCommand(id, stamp, pane string) string {
	return fmt.Sprintf(`exec tmux -N if-shell -F -t '%[1]s:' `+
		`'#{==:#{pid}:#{session_created}:#{pane_id},%[2]s:%[3]s}' `+
		`'attach-session -E -f ignore-size -t \%[1]s' 'display-message -p "tmux target changed"'`, id, stamp, pane)
}

func tmuxHandler(ssh tmuxSSH) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req tmuxRequest
		id, action := r.PathValue("id"), r.PathValue("action")
		if err := decodeJSON(r, &req); err != nil || req.EndpointID == "" || req.Generation == 0 {
			writeJSONError(w, http.StatusBadRequest, "invalid tmux request")
			return
		}
		info, err := ssh.Get(id)
		if err != nil || info.State != types.SessionConnected || info.Generation != req.Generation ||
			info.EndpointID != req.EndpointID || info.AttachedKind != "" || strings.HasPrefix(id, "exec-") || info.CliMode == "raw-cli" {
			writeJSONError(w, http.StatusConflict, "tmuxTargetChanged")
			return
		}

		command := tmuxList
		key := tmuxKey.FindStringSubmatch(req.Key)
		switch action {
		case "list":
		case "preview", "attach":
			if key == nil || (action == "attach" && !tmuxPane.MatchString(req.Pane)) {
				writeJSONError(w, http.StatusBadRequest, "invalid tmux target")
				return
			}
			// A single command queue reads the active pane and its identity
			// together. -p prints plain text without touching any paste buffer.
			command = "tmux -N display-message -p -t '" + key[2] + ":' '" + tmuxFormat + "'"
			if action == "preview" {
				command += ` \; capture-pane -p -S -100 -t '` + key[2] + ":'"
			}
		default:
			writeJSONError(w, http.StatusNotFound, "unknown tmux action")
			return
		}
		result, err := ssh.ExecuteCommandResult(r.Context(), id, command, 8*time.Second, tmuxOutputLimit)
		if !tmuxCheckResult(w, action, result, err) {
			return
		}
		if action == "list" {
			list := []tmuxSession{}
			if strings.TrimSpace(result.Stdout) == "" {
				writeJSON(w, http.StatusOK, list)
				return
			}
			for line := range strings.SplitSeq(strings.TrimSuffix(result.Stdout, "\n"), "\n") {
				item, ok := parseTmuxSession(line)
				if !ok {
					writeJSONError(w, http.StatusBadGateway, "tmuxFailed")
					return
				}
				list = append(list, item)
			}
			writeJSON(w, http.StatusOK, list)
			return
		}
		header, output, found := strings.Cut(result.Stdout, "\n")
		item, ok := parseTmuxSession(header)
		if !found || !ok || item.Key != req.Key || (action == "attach" && (item.Pane != req.Pane || item.Name != req.Name)) {
			writeJSONError(w, http.StatusConflict, "tmuxTargetChanged")
			return
		}
		if action == "preview" {
			writeJSON(w, http.StatusOK, struct {
				Session tmuxSession `json:"session"`
				Output  string      `json:"output"`
			}{item, strings.TrimRight(output, "\r\n")})
			return
		}

		child, err := ssh.OpenAttachedCommand(r.Context(), id, sshmanager.AttachedCommand{
			Kind: "tmux", Name: "tmux · " + item.Name, Cols: info.Cols, Rows: info.Rows,
			Command: tmuxAttachCommand(key[2], key[1], item.Pane),
		})
		if err != nil {
			writeJSONError(w, http.StatusBadGateway, "tmuxFailed")
			return
		}
		writeJSON(w, http.StatusOK, child)
	}
}
