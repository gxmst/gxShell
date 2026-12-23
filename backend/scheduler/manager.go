package scheduler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"gxShell/backend/i18n"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

type schedulerSSH interface {
	Exec(sessionID, command string, timeout time.Duration) (string, error)
	ExecWithInput(sessionID, command, input string, timeout time.Duration) (string, error)
	ExecuteCommandResult(ctx context.Context, sessionID, command string, timeout time.Duration, maxOutput int64) (sshmanager.CommandExecutionResult, error)
}

type Manager struct {
	ssh      schedulerSSH
	language func() string
	editing  sync.Map // one read/modify/install per session
}

// NewManager builds a manager whose error messages are rendered in the language
// returned by language. The getter is read per message so a language change in
// settings applies without rebuilding the manager. A nil getter renders English,
// matching the frontend's own default for an unset language.
func NewManager(ssh schedulerSSH, language func() string) *Manager {
	if language == nil {
		language = func() string { return "" }
	}
	return &Manager{ssh: ssh, language: language}
}

// tr renders one of the two writings of a message. See backend/i18n for why the
// pairs live at the call site instead of in a table.
func (m *Manager) tr(zh, en string) string { return i18n.Text(m.language(), zh, en) }

const maxCronBytes = 4 << 20
const disabledPrefix = "# gxShell-disabled: "

var (
	noCrontab   = regexp.MustCompile(`^(?:crontab: )?no crontab for [^[:space:]]+$`)
	cronFieldRe = regexp.MustCompile(`^[A-Za-z0-9*/?,#L\-]+$`)
	cronMacros  = map[string]bool{
		"@reboot": true, "@yearly": true, "@annually": true,
		"@monthly": true, "@weekly": true, "@daily": true,
		"@midnight": true, "@hourly": true,
	}
)

func (m *Manager) List(sessionID string) ([]types.CronJob, error) {
	lines, err := m.readLines(sessionID)
	if err != nil {
		return nil, err
	}
	return parseCronJobs(lines), nil
}

func (m *Manager) edit(sessionID string, change func([]string) ([]string, error)) error {
	if _, busy := m.editing.LoadOrStore(sessionID, struct{}{}); busy {
		return errors.New(m.tr("正在更新计划任务，请稍后重试", "A scheduled job update is in progress, try again shortly"))
	}
	defer m.editing.Delete(sessionID)
	lines, err := m.readLines(sessionID)
	if err != nil {
		return err
	}
	next, err := change(lines)
	if err != nil || next == nil {
		return err
	}
	return m.writeLines(sessionID, next)
}

func (m *Manager) Save(sessionID, id, schedule, command string, enabled bool) error {
	schedule = strings.TrimSpace(schedule)
	command = strings.TrimSpace(command)
	if err := validateJob(schedule, command, m.language()); err != nil {
		return err
	}
	line := schedule + " " + command
	if !enabled {
		line = disabledPrefix + line
	}
	return m.edit(sessionID, func(lines []string) ([]string, error) {
		if id == "" {
			if len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) != "" {
				lines = append(lines, "")
			}
			return append(lines, line), nil
		}
		index := findJobLine(lines, id)
		if index < 0 {
			return nil, m.staleJobError()
		}
		lines[index] = line
		return lines, nil
	})
}

func (m *Manager) staleJobError() error {
	return errors.New(m.tr("计划任务已发生变化，请刷新后重试", "The scheduled jobs changed; refresh and try again"))
}

func (m *Manager) Delete(sessionID, id string) error {
	return m.edit(sessionID, func(lines []string) ([]string, error) {
		index := findJobLine(lines, id)
		if index < 0 {
			return nil, m.staleJobError()
		}
		return append(lines[:index], lines[index+1:]...), nil
	})
}

func (m *Manager) SetEnabled(sessionID, id string, enabled bool) error {
	return m.edit(sessionID, func(lines []string) ([]string, error) {
		index := findJobLine(lines, id)
		if index < 0 {
			return nil, m.staleJobError()
		}
		raw := strings.TrimSpace(lines[index])
		if enabled == !strings.HasPrefix(raw, disabledPrefix) {
			return nil, nil
		}
		if enabled {
			lines[index] = strings.TrimPrefix(raw, disabledPrefix)
		} else {
			lines[index] = disabledPrefix + raw
		}
		return lines, nil
	})
}

func (m *Manager) Run(sessionID, id string) (string, error) {
	lines, err := m.readLines(sessionID)
	if err != nil {
		return "", err
	}
	jobs := parseCronJobs(lines)
	for _, job := range jobs {
		if job.ID == id {
			out, runErr := m.ssh.Exec(sessionID, job.Command, 5*time.Minute)
			if runErr != nil {
				if strings.TrimSpace(out) != "" {
					return out, fmt.Errorf("%s: %v: %s", m.tr("计划任务执行失败", "Failed to run the scheduled job"), runErr, strings.TrimSpace(out))
				}
				return out, fmt.Errorf("%s: %w", m.tr("计划任务执行失败", "Failed to run the scheduled job"), runErr)
			}
			return out, nil
		}
	}
	return "", errors.New(m.tr("计划任务已发生变化，请刷新后重试", "The scheduled jobs changed; refresh and try again"))
}

func (m *Manager) readLines(sessionID string) ([]string, error) {
	// Separate stdout from diagnostics. Only the explicit C-locale missing
	// table response is a safe starting point for creating a new crontab.
	result, err := m.ssh.ExecuteCommandResult(context.Background(), sessionID, "LC_ALL=C crontab -l", 20*time.Second, maxCronBytes)
	if err != nil {
		return nil, err
	}
	if result.Truncated || !result.RemoteExitObserved || result.TimedOut || result.Error != "" {
		return nil, errors.New(m.tr("无法完整读取计划任务", "Could not read the complete crontab"))
	}
	if result.ExitCode == 127 {
		return nil, errors.New(m.tr("远程主机未安装 crontab", "crontab is not installed on the remote host"))
	}
	if result.ExitCode != 0 {
		detail := strings.TrimSpace(result.Stderr)
		if result.ExitCode == 1 && result.Stdout == "" && noCrontab.MatchString(detail) {
			return []string{}, nil
		}
		return nil, fmt.Errorf("%s (%d): %s", m.tr("读取计划任务失败", "Failed to read crontab"), result.ExitCode, detail)
	}
	out := strings.ReplaceAll(result.Stdout, "\r\n", "\n")
	out = strings.TrimSuffix(out, "\n")
	if out == "" {
		return []string{}, nil
	}
	return strings.Split(out, "\n"), nil
}

func (m *Manager) writeLines(sessionID string, lines []string) error {
	content := strings.Join(lines, "\n")
	if content != "" && !strings.HasSuffix(content, "\n") {
		content += "\n"
	}
	if len(content) > maxCronBytes {
		return errors.New(m.tr("计划任务文件过大", "Crontab exceeds the size limit"))
	}
	// EOF on an interrupted SSH stream can look like a valid, shorter
	// crontab. Stage and check the exact byte count before installing it.
	cmd := fmt.Sprintf(`umask 077
f=$(mktemp) || exit 1
trap 'rm -f "$f"' EXIT
cat > "$f" && [ "$(wc -c < "$f")" -eq %d ] && crontab - < "$f"`, len(content))
	out, err := m.ssh.ExecWithInput(sessionID, cmd, content, 20*time.Second)
	if err != nil {
		if strings.TrimSpace(out) != "" {
			return fmt.Errorf("%s: %v: %s", m.tr("保存计划任务失败", "Failed to save the scheduled job"), err, strings.TrimSpace(out))
		}
		return fmt.Errorf("%s: %w", m.tr("保存计划任务失败", "Failed to save the scheduled job"), err)
	}
	return nil
}

func parseCronJobs(lines []string) []types.CronJob {
	jobs := make([]types.CronJob, 0)
	seen := make(map[string]int)
	for _, original := range lines {
		raw := strings.TrimSpace(original)
		if raw == "" {
			continue
		}
		enabled := true
		if strings.HasPrefix(raw, disabledPrefix) {
			enabled = false
			raw = strings.TrimSpace(strings.TrimPrefix(raw, disabledPrefix))
		} else if strings.HasPrefix(raw, "#") {
			continue
		}
		schedule, command, ok := splitCronLine(raw)
		if !ok {
			continue
		}
		occurrence := seen[raw]
		seen[raw] = occurrence + 1
		jobs = append(jobs, types.CronJob{
			ID:       cronJobID(raw, occurrence),
			Schedule: schedule,
			Command:  command,
			Enabled:  enabled,
		})
	}
	return jobs
}

func splitCronLine(raw string) (string, string, bool) {
	fields := strings.Fields(raw)
	if len(fields) < 2 {
		return "", "", false
	}
	if strings.HasPrefix(fields[0], "@") {
		if !cronMacros[strings.ToLower(fields[0])] {
			return "", "", false
		}
		return fields[0], strings.TrimSpace(strings.TrimPrefix(raw, fields[0])), true
	}
	if len(fields) < 6 {
		return "", "", false
	}
	schedule := strings.Join(fields[:5], " ")
	// Locate the command after the fifth field without normalizing its spacing.
	rest := raw
	for i := 0; i < 5; i++ {
		rest = strings.TrimLeft(rest, " \t")
		pos := strings.IndexAny(rest, " \t")
		if pos < 0 {
			return "", "", false
		}
		rest = rest[pos:]
	}
	return schedule, strings.TrimSpace(rest), strings.TrimSpace(rest) != ""
}

func validateJob(schedule, command, language string) error {
	if command == "" || len(command) > 8192 || strings.ContainsAny(command, "\r\n\x00") {
		return errors.New(i18n.Text(language, "任务命令不能为空、不能换行，且长度不能超过 8192 个字符", "The job command must not be empty, must not contain newlines, and must not exceed 8192 characters"))
	}
	if strings.HasPrefix(schedule, "@") {
		if !cronMacros[strings.ToLower(schedule)] {
			return errors.New(i18n.Text(language, "不支持的计划表达式", "Unsupported schedule expression"))
		}
		return nil
	}
	fields := strings.Fields(schedule)
	if len(fields) != 5 || strings.ContainsAny(schedule, "\r\n") {
		return errors.New(i18n.Text(language, "Cron 表达式必须包含 5 个字段", "The cron expression must contain 5 fields"))
	}
	for _, field := range fields {
		if !cronFieldRe.MatchString(field) {
			return errors.New(i18n.Text(language, "Cron 表达式包含无效字符", "The cron expression contains invalid characters"))
		}
	}
	return nil
}

func cronJobID(raw string, occurrence int) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%d", raw, occurrence)))
	return hex.EncodeToString(sum[:8])
}

func findJobLine(lines []string, id string) int {
	seen := make(map[string]int)
	for index, original := range lines {
		raw := strings.TrimSpace(original)
		if strings.HasPrefix(raw, disabledPrefix) {
			raw = strings.TrimSpace(strings.TrimPrefix(raw, disabledPrefix))
		} else if raw == "" || strings.HasPrefix(raw, "#") {
			continue
		}
		if _, _, ok := splitCronLine(raw); !ok {
			continue
		}
		occurrence := seen[raw]
		seen[raw] = occurrence + 1
		if cronJobID(raw, occurrence) == id {
			return index
		}
	}
	return -1
}
