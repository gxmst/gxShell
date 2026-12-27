package scheduler

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

type cronTestSSH struct {
	read       sshmanager.CommandExecutionResult
	cmd, input string
	install    func(cmd, input string) (string, error)
}

func (s *cronTestSSH) ExecuteCommandResult(_ context.Context, _, _ string, _ time.Duration, _ int64) (sshmanager.CommandExecutionResult, error) {
	return s.read, nil
}

func (s *cronTestSSH) Exec(_, _ string, _ time.Duration) (string, error) {
	return "", fmt.Errorf("unexpected plain exec")
}

func (s *cronTestSSH) ExecWithInput(_, cmd, input string, _ time.Duration) (string, error) {
	s.cmd, s.input = cmd, input
	if s.install != nil {
		return s.install(cmd, input)
	}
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

type concurrentCronSSH struct {
	cronTestSSH
	reading chan struct{}
	resume  chan struct{}
}

func (s *concurrentCronSSH) Get(id string) (types.SessionInfo, error) {
	endpoint := "ops@shared"
	if id == "other" {
		endpoint = "ops@other"
	}
	return types.SessionInfo{ID: id, ProfileID: "profile-" + id, EndpointID: endpoint}, nil
}

func (s *concurrentCronSSH) ExecuteCommandResult(_ context.Context, id, _ string, _ time.Duration, _ int64) (sshmanager.CommandExecutionResult, error) {
	if id == "first" {
		close(s.reading)
		<-s.resume
	}
	return s.read, nil
}

func TestCronEditsCoordinateAcrossProfilesByConnectedEndpoint(t *testing.T) {
	ssh := &concurrentCronSSH{reading: make(chan struct{}), resume: make(chan struct{})}
	ssh.read = sshmanager.CommandExecutionResult{RemoteExitObserved: true, Stdout: "@daily initial\n"}
	manager := NewManager(ssh, nil)
	first := make(chan error, 1)
	go func() { first <- manager.Save("first", "", "@daily", "first", true) }()
	<-ssh.reading
	id := cronJobID("@daily initial", 0)
	for _, err := range []error{
		manager.Save("alias", "", "@daily", "second", true),
		manager.SetEnabled("alias", id, false),
		manager.Delete("alias", id),
	} {
		if err == nil || err.Error() != manager.busyError().Error() {
			t.Errorf("same endpoint should report a busy table, got %v", err)
		}
	}
	if err := manager.Save("other", "", "@hourly", "other", true); err != nil {
		t.Errorf("independent endpoint blocked: %v", err)
	}
	close(ssh.resume)
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	ssh.read.Stdout = ssh.input
	if err := manager.Save("alias", "", "@daily", "second", true); err != nil || ssh.input != "@daily initial\n\n@daily first\n\n@daily second\n" {
		t.Fatalf("retry: %v %q", err, ssh.input)
	}
}

func cronTestShell(t *testing.T) string {
	t.Helper()
	shell, err := exec.LookPath("sh")
	if err != nil && runtime.GOOS == "windows" {
		// Git for Windows usually puts only git.exe on PATH.
		if git, gitErr := exec.LookPath("git"); gitErr == nil {
			shell = filepath.Join(filepath.Dir(git), "..", "usr", "bin", "sh.exe")
			if _, err = os.Stat(shell); err == nil {
				t.Setenv("PATH", filepath.Dir(shell)+string(os.PathListSeparator)+os.Getenv("PATH"))
			}
		}
	}
	if err != nil {
		t.Skip("requires a POSIX shell")
	}
	return shell
}

// Exercise the actual installation script with an isolated stand-in for
// crontab. The read at installation time can differ from the first SSH read.
func cronInstall(t *testing.T, shell, script, input string, current sshmanager.CommandExecutionResult, busy bool) (string, error) {
	t.Helper()
	dir := t.TempDir()
	stub := `HOME="$PWD/test home"
mkdir "$HOME" || exit 1
fixture="$HOME/.gxshell-crontab-$(id -u)"
if [ "$TEST_CRON_BUSY" = true ]; then
    (umask 077 && mkdir "$fixture" "$fixture/fallback") || exit 1
fi
crontab() {
    [ -d "$fixture/flocked" ] || [ -d "$fixture/fallback" ] || return 99
    if [ "$1" = -l ]; then
        printf '%s' "$TEST_CRON_TABLE"
        printf '%s' "$TEST_CRON_ERROR" >&2
        return "$TEST_CRON_STATUS"
    fi
    echo installed
    cat
}
`
	if runtime.GOOS == "windows" {
		// Git for Windows synthesizes Unix file modes from NTFS.
		stub += `stat() { echo "$(id -u):700"; }
`
	}
	cmd := exec.Command(shell, "-c", stub+script)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "TMPDIR=.", fmt.Sprintf("TEST_CRON_BUSY=%t", busy), "TEST_CRON_TABLE="+current.Stdout,
		"TEST_CRON_ERROR="+current.Stderr, fmt.Sprintf("TEST_CRON_STATUS=%d", current.ExitCode))
	cmd.Stdin = strings.NewReader(input)
	output, err := cmd.Output()
	if exit, ok := err.(*exec.ExitError); ok && len(exit.Stderr) > 0 {
		t.Logf("remote shell: %s", exit.Stderr)
	}
	files, readErr := os.ReadDir(dir)
	if readErr != nil || len(files) != 1 || files[0].Name() != "test home" {
		t.Fatalf("unexpected staging cleanup: %v %v", readErr, files)
	}
	for _, marker := range []string{"flocked", "fallback"} {
		matches, err := filepath.Glob(filepath.Join(dir, "test home", ".gxshell-crontab-*", marker))
		if err != nil || (len(matches) != 0) != (busy && marker == "fallback") {
			t.Fatalf("unexpected %s lock cleanup: %v %v", marker, err, matches)
		}
	}
	return string(output), err
}

func TestCronInstallRejectsIncompleteInput(t *testing.T) {
	shell := cronTestShell(t)
	ssh := &cronTestSSH{read: sshmanager.CommandExecutionResult{RemoteExitObserved: true, Stdout: "# previous\n@daily date\n"}}
	if err := NewManager(ssh, nil).Save("id", "", "@daily", "echo 温度", true); err != nil {
		t.Fatal(err)
	}
	for _, input := range []string{"", "# previous\n", ssh.input} {
		output, err := cronInstall(t, shell, ssh.cmd, input, ssh.read, false)
		if input == ssh.input {
			if err != nil || output != "installed\n# previous\n@daily date\n\n@daily echo 温度\n" {
				t.Fatalf("install: %v %q", err, output)
			}
		} else if err == nil || len(output) != 0 {
			t.Fatalf("installed partial input: %v %q", err, output)
		}
	}
}

func TestCronInstallLockProtocols(t *testing.T) {
	shell := cronTestShell(t)
	ssh := &cronTestSSH{read: sshmanager.CommandExecutionResult{RemoteExitObserved: true}}
	if err := NewManager(ssh, nil).Save("id", "", "@daily", "date", true); err != nil {
		t.Fatal(err)
	}
	// Exercise both PATHs even on Git for Windows, which lacks flock.
	const withFlock = `flock() { [ "$1" = -n ] && [ "$2" = 9 ] && [ -f "$fixture/lock" ] && echo held >&9; }
`
	const withoutFlock = `command() { [ "$2" != flock ] && type "$2"; }
`
	for _, tc := range []struct {
		name, setup  string
		fallbackHeld bool
		want         string
	}{
		{"kernel lock busy", "flock() { return 1; }\n", false, "GXSHELL_CRON_BUSY"},
		{"kernel lock respects fallback", withFlock, true, "GXSHELL_CRON_BUSY"},
		{"reuses interrupted kernel marker", withFlock + `(umask 077 && mkdir "$fixture" "$fixture/flocked") || exit 1
`, false, "installed"},
		{"no flock", withoutFlock, false, "installed"},
		{"fallback busy", withoutFlock, true, "GXSHELL_CRON_BUSY"},
		{"unsafe directory", "stat() { echo \"$(id -u):755\"; }\n", false, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out, err := cronInstall(t, shell, tc.setup+ssh.cmd, ssh.input, ssh.read, tc.fallbackHeld)
			first, _, _ := strings.Cut(out, "\n")
			if first != tc.want || (err == nil) != (tc.want == "installed") {
				t.Fatalf("install: %v %q, want %q", err, out, tc.want)
			}
		})
	}
}

func TestCronInstallChecksBaselineUnderAccountLock(t *testing.T) {
	shell := cronTestShell(t)
	existing := sshmanager.CommandExecutionResult{RemoteExitObserved: true, Stdout: "@daily date\n"}
	missing := sshmanager.CommandExecutionResult{RemoteExitObserved: true, ExitCode: 1, Stderr: "no crontab for ops\n"}
	empty := sshmanager.CommandExecutionResult{RemoteExitObserved: true}
	changed := sshmanager.CommandExecutionResult{RemoteExitObserved: true, Stdout: "@daily echo\n"}
	denied := sshmanager.CommandExecutionResult{RemoteExitObserved: true, ExitCode: 1, Stderr: "permission denied\n"}
	for _, tc := range []struct {
		name          string
		before, after sshmanager.CommandExecutionResult
		busy          bool
		wantError     string
	}{
		{"same size edit", existing, changed, false, "refresh and try again"},
		{"created by another client", missing, existing, false, "refresh and try again"},
		{"empty table removed", empty, missing, false, "refresh and try again"},
		{"read now fails", missing, denied, false, "refresh and try again"},
		{"lock held", existing, existing, true, "update is in progress"},
		{"still absent", missing, missing, false, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ssh := &cronTestSSH{read: tc.before}
			var out string
			ssh.install = func(script, input string) (string, error) {
				var err error
				out, err = cronInstall(t, shell, script, input, tc.after, tc.busy)
				return out, err
			}
			err := NewManager(ssh, nil).Save("id", "", "@daily", "next", true)
			if tc.wantError == "" {
				if err != nil || out != "installed\n@daily next\n" {
					t.Fatalf("install: %v %q", err, out)
				}
			} else if err == nil || !strings.Contains(err.Error(), tc.wantError) || strings.Contains(out, "installed") {
				t.Fatalf("save: %v %q, want %q", err, out, tc.wantError)
			}
		})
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
