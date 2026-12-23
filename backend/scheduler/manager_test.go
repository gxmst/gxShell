package scheduler

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"testing"
	"time"

	sshmanager "gxShell/backend/ssh"
)

type cronTestSSH struct {
	read       sshmanager.CommandExecutionResult
	cmd, input string
}

func (s *cronTestSSH) ExecuteCommandResult(_ context.Context, _, _ string, _ time.Duration, _ int64) (sshmanager.CommandExecutionResult, error) {
	return s.read, nil
}

func (s *cronTestSSH) Exec(_, _ string, _ time.Duration) (string, error) {
	return "", fmt.Errorf("unexpected plain exec")
}

func (s *cronTestSSH) ExecWithInput(_, cmd, input string, _ time.Duration) (string, error) {
	s.cmd, s.input = cmd, input
	return "", nil
}

func TestCreateCronRequiresCompleteRead(t *testing.T) {
	for _, result := range []sshmanager.CommandExecutionResult{
		{RemoteExitObserved: true, ExitCode: 1, Stderr: "permission denied"},
		{RemoteExitObserved: true, ExitCode: 1, Stderr: "no crontab for ops\nread error"},
		{RemoteExitObserved: true, Stdout: "partial", Truncated: true},
		{TimedOut: true}, {},
	} {
		ssh := &cronTestSSH{read: result}
		err := NewManager(ssh, nil).Save("id", "", "@daily", "uptime", true)
		if err == nil || ssh.cmd != "" {
			t.Fatalf("unexpected write for %+v: %v", result, err)
		}
	}
	ssh := &cronTestSSH{read: sshmanager.CommandExecutionResult{RemoteExitObserved: true, ExitCode: 1, Stderr: "no crontab for ops\n"}}
	if err := NewManager(ssh, nil).Save("id", "", "@daily", "uptime", true); err != nil {
		t.Fatal(err)
	}
	if ssh.input != "@daily uptime\n" || strings.Contains(ssh.cmd, "uptime") {
		t.Fatal("expected complete table on stdin")
	}
}

func TestCronInstallRejectsIncompleteInput(t *testing.T) {
	shell, err := exec.LookPath("sh")
	if err != nil {
		t.Skip("requires a POSIX shell")
	}
	ssh := &cronTestSSH{read: sshmanager.CommandExecutionResult{RemoteExitObserved: true, Stdout: "# previous\n@daily date\n"}}
	if err := NewManager(ssh, nil).Save("id", "", "@daily", "echo 温度", true); err != nil {
		t.Fatal(err)
	}
	for _, input := range []string{"", "# previous\n", ssh.input} {
		cmd := exec.Command(shell, "-c", "crontab() { echo installed; cat; }\n"+ssh.cmd)
		cmd.Stdin = strings.NewReader(input)
		output, err := cmd.Output()
		if input == ssh.input {
			if err != nil || string(output) != "installed\n# previous\n@daily date\n\n@daily echo 温度\n" {
				t.Fatalf("install: %v %q", err, output)
			}
		} else if err == nil || len(output) != 0 {
			t.Fatalf("installed partial input: %v %q", err, output)
		}
	}
}

func TestDeleteLastCronInstallsEmptyTable(t *testing.T) {
	ssh := &cronTestSSH{read: sshmanager.CommandExecutionResult{RemoteExitObserved: true, Stdout: "@daily date\n"}}
	manager := NewManager(ssh, nil)
	jobs, err := manager.List("session")
	if err != nil || len(jobs) != 1 {
		t.Fatalf("list: %v %v", jobs, err)
	}
	if err := manager.Delete("session", jobs[0].ID); err != nil || ssh.cmd == "" || ssh.input != "" {
		t.Fatalf("delete: %v %q", err, ssh.input)
	}
}

func TestParseCronJobsPreservesEnabledStateAndCommands(t *testing.T) {
	lines := []string{
		"SHELL=/bin/bash",
		"# comment",
		"*/5 * * * * /usr/local/bin/check --flag 'two words'",
		"# gxShell-disabled: @daily /opt/backup.sh",
	}
	jobs := parseCronJobs(lines)
	if len(jobs) != 2 {
		t.Fatalf("jobs = %#v", jobs)
	}
	if jobs[0].Schedule != "*/5 * * * *" || jobs[0].Command != "/usr/local/bin/check --flag 'two words'" || !jobs[0].Enabled {
		t.Fatalf("first job = %+v", jobs[0])
	}
	if jobs[1].Schedule != "@daily" || jobs[1].Command != "/opt/backup.sh" || jobs[1].Enabled {
		t.Fatalf("second job = %+v", jobs[1])
	}
	if findJobLine(lines, jobs[1].ID) != 3 {
		t.Fatal("disabled job id did not resolve to its source line")
	}
}

func TestValidateJob(t *testing.T) {
	for _, schedule := range []string{"*/5 * * * *", "0 3 * * 1-5", "@reboot"} {
		if err := validateJob(schedule, "echo ok", "en"); err != nil {
			t.Errorf("valid schedule %q: %v", schedule, err)
		}
	}
	for _, schedule := range []string{"* * * *", "@sometimes", "* * * * *;id"} {
		if err := validateJob(schedule, "echo ok", "en"); err == nil {
			t.Errorf("invalid schedule %q accepted", schedule)
		}
	}
	if err := validateJob("@daily", "echo a\necho b", "en"); err == nil {
		t.Fatal("multiline command accepted")
	}
}

// A rejected schedule is shown to the user verbatim, so each reason has to
// follow the interface language. Checking one message per branch is enough to
// catch a branch that was left rendering the Chinese pair unconditionally.
func TestValidateJobMessagesFollowLanguage(t *testing.T) {
	cases := []struct {
		name     string
		schedule string
		command  string
		zh       string
		en       string
	}{
		{
			name:     "bad command",
			schedule: "*/5 * * * *",
			command:  "",
			zh:       "任务命令不能为空、不能换行，且长度不能超过 8192 个字符",
			en:       "The job command must not be empty, must not contain newlines, and must not exceed 8192 characters",
		},
		{
			name:     "unknown macro",
			schedule: "@sometimes",
			command:  "echo ok",
			zh:       "不支持的计划表达式",
			en:       "Unsupported schedule expression",
		},
		{
			name:     "wrong field count",
			schedule: "* * * *",
			command:  "echo ok",
			zh:       "Cron 表达式必须包含 5 个字段",
			en:       "The cron expression must contain 5 fields",
		},
		{
			name:     "invalid character",
			schedule: "* * * * *;id",
			command:  "echo ok",
			zh:       "Cron 表达式包含无效字符",
			en:       "The cron expression contains invalid characters",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateJob(tc.schedule, tc.command, "zh-CN")
			if err == nil || err.Error() != tc.zh {
				t.Fatalf("zh error = %v, want %q", err, tc.zh)
			}
			err = validateJob(tc.schedule, tc.command, "en")
			if err == nil || err.Error() != tc.en {
				t.Fatalf("en error = %v, want %q", err, tc.en)
			}
		})
	}
}
