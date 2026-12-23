package monitor

import (
	"encoding/base64"
	"encoding/json"
	"testing"
	"time"

	"gxShell/backend/termio"
	"gxShell/backend/types"
)

type recordingExecutor struct {
	calls chan string
}

func (e *recordingExecutor) Exec(sessionID string, _ string, _ time.Duration) (string, error) {
	e.calls <- sessionID
	return "", nil
}

func waitForMonitorCall(t *testing.T, calls <-chan string) string {
	t.Helper()
	select {
	case sessionID := <-calls:
		return sessionID
	case <-time.After(time.Second):
		t.Fatal("monitor did not collect within one second")
		return ""
	}
}

func waitForMonitorRetire(t *testing.T, m *Manager, sessionID string) {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		m.mu.RLock()
		_, running := m.running[sessionID]
		m.mu.RUnlock()
		if !running {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatal("poller for a removed session was not retired")
}

// livenessExecutor answers HasSession from a fixed flag, which is what the
// monitor sees when a connection drops between Connect and Start: the session
// is already gone by the time the poller exists. alive is set before Start and
// never mutated afterwards, so concurrent reads need no synchronisation.
type livenessExecutor struct {
	calls chan string
	alive bool
}

func (e *livenessExecutor) Exec(sessionID string, _ string, _ time.Duration) (string, error) {
	e.calls <- sessionID
	return "", nil
}

func (e *livenessExecutor) HasSession(string) bool { return e.alive }

func TestPollerRetiresWhenItsSessionIsGone(t *testing.T) {
	executor := &livenessExecutor{calls: make(chan string, 4), alive: false}
	events := make(chan types.Metrics, 4)
	m := NewManager(executor, func(_ string, data any) {
		if metrics, ok := data.(types.Metrics); ok {
			events <- metrics
		}
	})
	defer m.StopAll()

	m.Start("session-1", 3600)
	waitForMonitorRetire(t, m, "session-1")

	select {
	case <-executor.calls:
		t.Fatal("retired poller still ran the monitoring script")
	default:
	}
	select {
	case metrics := <-events:
		t.Fatalf("retired poller emitted a frame for a removed session: %#v", metrics)
	default:
	}
}

func TestPollerKeepsRunningWhileTheSessionExists(t *testing.T) {
	executor := &livenessExecutor{calls: make(chan string, 4), alive: true}
	m := NewManager(executor, nil)
	defer m.StopAll()

	m.Start("session-1", 3600)
	if got := waitForMonitorCall(t, executor.calls); got != "session-1" {
		t.Fatalf("collection session = %q", got)
	}
	m.mu.RLock()
	_, running := m.running["session-1"]
	m.mu.RUnlock()
	if !running {
		t.Fatal("poller for a live session was retired")
	}
}

func TestRetireLeavesAReplacementPollerAlone(t *testing.T) {
	executor := &livenessExecutor{calls: make(chan string, 8), alive: true}
	m := NewManager(executor, nil)
	defer m.StopAll()

	m.Start("session-1", 3600)
	waitForMonitorCall(t, executor.calls)
	m.mu.RLock()
	stale := m.running["session-1"]
	m.mu.RUnlock()

	m.Start("session-1", 120)
	waitForMonitorCall(t, executor.calls)
	m.mu.RLock()
	current := m.running["session-1"]
	m.mu.RUnlock()
	if current == stale {
		t.Fatal("changed interval did not replace the poller")
	}

	m.retire("session-1", stale)
	m.mu.RLock()
	survivor := m.running["session-1"]
	m.mu.RUnlock()
	if survivor != current {
		t.Fatal("retiring a stale poller removed its replacement")
	}
}

func TestStartReplacesPollerWhenIntervalChanges(t *testing.T) {
	executor := &recordingExecutor{calls: make(chan string, 4)}
	m := NewManager(executor, nil)
	defer m.StopAll()

	m.Start("session-1", 3600)
	if got := waitForMonitorCall(t, executor.calls); got != "session-1" {
		t.Fatalf("first collection session = %q", got)
	}
	m.mu.RLock()
	first := m.running["session-1"]
	m.mu.RUnlock()

	// Starting at the same cadence is idempotent.
	m.Start("session-1", 3600)
	m.mu.RLock()
	same := m.running["session-1"]
	m.mu.RUnlock()
	if same != first {
		t.Fatal("same interval unexpectedly replaced the poller")
	}

	// A changed cadence replaces the loop and collects immediately.
	m.Start("session-1", 120)
	if got := waitForMonitorCall(t, executor.calls); got != "session-1" {
		t.Fatalf("replacement collection session = %q", got)
	}
	m.mu.RLock()
	replacement := m.running["session-1"]
	m.mu.RUnlock()
	if replacement == first || replacement.intervalSec != 120 {
		t.Fatalf("poller was not replaced at the new interval: %#v", replacement)
	}
	select {
	case <-first.stop:
	default:
		t.Fatal("old poller was not stopped")
	}
}

func TestRestartAllAndStopAll(t *testing.T) {
	executor := &recordingExecutor{calls: make(chan string, 8)}
	m := NewManager(executor, nil)
	m.Start("session-1", 3600)
	m.Start("session-2", 3600)
	waitForMonitorCall(t, executor.calls)
	waitForMonitorCall(t, executor.calls)

	m.RestartAll(90)
	waitForMonitorCall(t, executor.calls)
	waitForMonitorCall(t, executor.calls)
	m.mu.RLock()
	for sessionID, run := range m.running {
		if run.intervalSec != 90 {
			t.Fatalf("%s interval = %d, want 90", sessionID, run.intervalSec)
		}
	}
	m.mu.RUnlock()

	m.StopAll()
	m.mu.RLock()
	defer m.mu.RUnlock()
	if len(m.running) != 0 || len(m.latest) != 0 || len(m.lastCPU) != 0 || len(m.lastNet) != 0 {
		t.Fatalf("StopAll left state behind: running=%d latest=%d cpu=%d net=%d", len(m.running), len(m.latest), len(m.lastCPU), len(m.lastNet))
	}
}

func TestSection(t *testing.T) {
	input := `GX_BEGIN_UPTIME_9b7c2d
10:30:00 up 5 days
GX_END_UPTIME_9b7c2d
GX_BEGIN_LOAD_9b7c2d
0.50 0.40 0.30
GX_END_LOAD_9b7c2d`

	got := section(input, "UPTIME")
	want := "10:30:00 up 5 days"
	if got != want {
		t.Errorf("section(UPTIME) = %q, want %q", got, want)
	}

	gotLoad := section(input, "LOAD")
	wantLoad := "0.50 0.40 0.30"
	if gotLoad != wantLoad {
		t.Errorf("section(LOAD) = %q, want %q", gotLoad, wantLoad)
	}

	gotMissing := section(input, "MISSING")
	if gotMissing != "" {
		t.Errorf("section(MISSING) = %q, want empty", gotMissing)
	}
}

func TestParseMem(t *testing.T) {
	text := `MemTotal:       16384000 kB
MemAvailable:    8192000 kB
SwapTotal:       4096000 kB
SwapFree:        2048000 kB`

	var m types.Metrics
	parseMem(text, &m)

	if m.MemoryTotalMB != 16000 {
		t.Errorf("MemoryTotalMB = %d, want 16000", m.MemoryTotalMB)
	}
	if m.MemoryUsedMB != 8000 {
		t.Errorf("MemoryUsedMB = %d, want 8000", m.MemoryUsedMB)
	}
	if m.SwapTotalMB != 4000 {
		t.Errorf("SwapTotalMB = %d, want 4000", m.SwapTotalMB)
	}
	if m.SwapUsedMB != 2000 {
		t.Errorf("SwapUsedMB = %d, want 2000", m.SwapUsedMB)
	}
}

func TestParseCPU(t *testing.T) {
	text := "cpu  100 200 300 400 500 600"
	sample, ok := parseCPU(text)
	if !ok {
		t.Fatal("parseCPU returned false")
	}
	if sample.idle != 400 {
		t.Errorf("idle = %d, want 400", sample.idle)
	}
	if sample.total != 2100 {
		t.Errorf("total = %d, want 2100", sample.total)
	}

	_, ok = parseCPU("invalid")
	if ok {
		t.Error("parseCPU should return false for invalid input")
	}

	_, ok = parseCPU("cpu 100")
	if ok {
		t.Error("parseCPU should return false for insufficient fields")
	}
}

func TestParseNet(t *testing.T) {
	text := `eth0: 1000 0 0 0 0 0 0 0 2000 0 0 0 0 0 0 0
lo: 500 0 0 0 0 0 0 0 500 0 0 0 0 0 0 0`

	sample, ok := parseNet(text, "")
	if !ok {
		t.Fatal("parseNet returned false")
	}
	if sample.rx != 1000 {
		t.Errorf("rx = %d, want 1000", sample.rx)
	}
	if sample.tx != 2000 {
		t.Errorf("tx = %d, want 2000", sample.tx)
	}
}

func TestParseNetDefaultIface(t *testing.T) {
	text := `eth0: 1000 0 0 0 0 0 0 0 2000 0 0 0 0 0 0 0
eth1: 500 0 0 0 0 0 0 0 500 0 0 0 0 0 0 0`

	sample, _ := parseNet(text, "eth1")
	if sample.rx != 500 {
		t.Errorf("rx = %d, want 500 (only eth1)", sample.rx)
	}
}

func TestShouldIgnoreInterface(t *testing.T) {
	tests := []struct {
		iface string
		want  bool
	}{
		{"lo", true},
		{"docker0", true},
		{"br-abc", true},
		{"veth123", true},
		{"tun0", true},
		{"wg0", true},
		{"eth0", false},
		{"ens33", false},
		{"wlan0", false},
	}

	for _, tt := range tests {
		got := shouldIgnoreInterface(tt.iface)
		if got != tt.want {
			t.Errorf("shouldIgnoreInterface(%q) = %v, want %v", tt.iface, got, tt.want)
		}
	}
}

func TestParseProcesses(t *testing.T) {
	text := `USER       PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND
root         1  0.5  1.2 123456 78900 ?        Ss   10:00   0:05 /sbin/init
user      1234  2.5  3.8 234567 89012 ?        Sl   10:01   0:30 node app.js`

	procs := parseProcesses(text)
	if len(procs) != 2 {
		t.Fatalf("expected 2 processes, got %d", len(procs))
	}
	if procs[0].User != "root" {
		t.Errorf("procs[0].User = %q, want %q", procs[0].User, "root")
	}
	if procs[0].CPU != 0.5 {
		t.Errorf("procs[0].CPU = %f, want 0.5", procs[0].CPU)
	}
	if procs[1].Command != "node app.js" {
		t.Errorf("procs[1].Command = %q, want %q", procs[1].Command, "node app.js")
	}
}

func TestParseProcessesEmpty(t *testing.T) {
	procs := parseProcesses("")
	if len(procs) != 0 {
		t.Errorf("expected 0 processes for empty input, got %d", len(procs))
	}
}

func TestParseMetrics(t *testing.T) {
	out := `GX_BEGIN_UPTIME_9b7c2d
10:30:00 up 5 days
GX_END_UPTIME_9b7c2d
GX_BEGIN_LOAD_9b7c2d
0.50 0.40 0.30
GX_END_LOAD_9b7c2d
GX_BEGIN_MEM_9b7c2d
MemTotal:       16384000 kB
MemAvailable:    8192000 kB
SwapTotal:       4096000 kB
SwapFree:        2048000 kB
GX_END_MEM_9b7c2d
GX_BEGIN_DISK_9b7c2d
/dev/sda1       50000000 20000000 30000000  40% /
GX_END_DISK_9b7c2d
GX_BEGIN_PROC_9b7c2d
USER       PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND
root         1  0.5  1.2 123456 78900 ?        Ss   10:00   0:05 /sbin/init
GX_END_PROC_9b7c2d`

	m := parseMetrics("test-session", out)
	if m.SessionID != "test-session" {
		t.Errorf("SessionID = %q, want %q", m.SessionID, "test-session")
	}
	if m.Uptime != "10:30:00 up 5 days" {
		t.Errorf("Uptime = %q, want %q", m.Uptime, "10:30:00 up 5 days")
	}
	if m.LoadAverage != "0.50 0.40 0.30" {
		t.Errorf("LoadAverage = %q, want %q", m.LoadAverage, "0.50 0.40 0.30")
	}
	if m.MemoryTotalMB != 16000 {
		t.Errorf("MemoryTotalMB = %d, want 16000", m.MemoryTotalMB)
	}
}

type windowsInputExecutor struct {
	output  string
	command string
	input   string
}

func (e *windowsInputExecutor) Exec(string, string, time.Duration) (string, error) {
	return "", nil
}

func (e *windowsInputExecutor) ExecWithInput(_ string, command, input string, _ time.Duration) (string, error) {
	e.command = command
	e.input = input
	return e.output, nil
}

func (*windowsInputExecutor) IsWindowsSession(string) bool { return true }
func (*windowsInputExecutor) RemoteEncoding(string) string { return "utf-8" }

func TestWindowsCollectorSendsPowerShellScriptOnStdin(t *testing.T) {
	payload := windowsMonitorPayload{CPUCount: 4, CPUPercent: 25, DiskPath: "C:", DiskTotalBytes: 100, DiskFreeBytes: 40}
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	executor := &windowsInputExecutor{output: windowsMonitorMarker + base64.StdEncoding.EncodeToString(data)}
	events := make(chan types.Metrics, 1)
	manager := NewManager(executor, func(_ string, data any) {
		metrics, ok := data.(types.Metrics)
		if ok {
			events <- metrics
		}
	})
	run := &poller{stop: make(chan struct{})}
	manager.running["windows-session"] = run
	manager.collectAndEmit("windows-session", run)

	if executor.command != windowsMonitorCommandLine || len(executor.command) >= 8191 {
		t.Fatalf("Windows command is not short: %q", executor.command)
	}
	if executor.input != windowsMonitorScript {
		t.Fatal("Windows monitoring script was not sent intact on stdin")
	}
	select {
	case metrics := <-events:
		if !metrics.Online || metrics.OS != "windows" || metrics.CPUCount != 4 {
			t.Fatalf("unexpected Windows monitor update: %+v", metrics)
		}
	case <-time.After(time.Second):
		t.Fatal("Windows collector did not emit a monitor update")
	}
}

func TestParseWindowsMetrics(t *testing.T) {
	payload := windowsMonitorPayload{
		Uptime: "3d 4h 5m", CPUCount: 8, CPUPercent: 12.5,
		MemoryUsedMB: 6144, MemoryTotalMB: 16384, SwapUsedMB: 1024, SwapTotalMB: 8192,
		DiskPath: "C:", DiskFreeBytes: 40 << 30, DiskTotalBytes: 100 << 30,
		NetworkRxPerSec: 4096, NetworkTxPerSec: 2048,
		TopProcesses: []types.ProcessInfo{{PID: "412", CPU: 7.5, Memory: 1.25, Command: "服务主机"}},
	}
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	output := "warning before payload\n" + windowsMonitorMarker + base64.StdEncoding.EncodeToString(data) + "\n"
	metrics, err := parseWindowsMetrics("windows-session", output)
	if err != nil {
		t.Fatal(err)
	}
	if metrics.SessionID != "windows-session" || metrics.OS != "windows" || metrics.Uptime != payload.Uptime {
		t.Fatalf("identity and uptime were not parsed: %+v", metrics)
	}
	if metrics.CPUCount != 8 || metrics.CPUPercent != 12.5 {
		t.Fatalf("CPU metrics were not parsed: %+v", metrics)
	}
	if metrics.MemoryUsedMB != 6144 || metrics.MemoryTotalMB != 16384 || metrics.MemoryPercent != 37.5 {
		t.Fatalf("memory metrics were not parsed: %+v", metrics)
	}
	if metrics.DiskPath != "C:" || metrics.DiskPercent != 60 || metrics.DiskUsed != "60.0 GB" || metrics.DiskTotal != "100.0 GB" {
		t.Fatalf("disk metrics were not parsed: %+v", metrics)
	}
	if metrics.NetworkRxPerSec != 4096 || metrics.NetworkTxPerSec != 2048 {
		t.Fatalf("network metrics were not parsed: %+v", metrics)
	}
	if len(metrics.TopProcesses) != 1 || metrics.TopProcesses[0].Command != "服务主机" {
		t.Fatalf("process metrics were not parsed: %+v", metrics.TopProcesses)
	}
	if metrics.LoadAverage != "" {
		t.Fatalf("Windows metrics should not fabricate load averages: %q", metrics.LoadAverage)
	}
}

func TestDecodeRemoteTextGBK(t *testing.T) {
	const want = "错误：'gx_section' 不是内部或外部命令"
	wire, err := termio.EncodeInput(want, "gbk")
	if err != nil {
		t.Fatal(err)
	}
	if got := decodeRemoteText(string(wire), "gbk"); got != want {
		t.Fatalf("GBK error decoded as %q, want %q", got, want)
	}
	if got := decodeWindowsError(string(wire), "utf-8"); got != want {
		t.Fatalf("Windows GBK error with legacy UTF-8 preference decoded as %q, want %q", got, want)
	}
	if got := decodeWindowsError(want, "utf-8"); got != want {
		t.Fatalf("valid UTF-8 Windows error was changed to %q", got)
	}
}

func TestParseOS(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  string
	}{
		{name: "rocky takes precedence over rhel compatibility", input: "NAME=\"Rocky Linux\"\nID_LIKE=\"rhel centos fedora\"", want: "rocky"},
		{name: "alma takes precedence over rhel compatibility", input: "NAME=\"AlmaLinux\"\nID_LIKE=\"rhel centos fedora\"", want: "rocky"},
		{name: "windows is detected", input: "Microsoft Windows Server", want: "windows"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := parseOS(tt.input); got != tt.want {
				t.Fatalf("parseOS(%q) = %q, want %q", tt.input, got, tt.want)
			}
		})
	}
}

type probeExecutor struct{ count int }

func (*probeExecutor) Exec(string, string, time.Duration) (string, error) { return "", nil }
func (p *probeExecutor) ProbeConnection(string) *types.ProbeSample {
	p.count++
	return &types.ProbeSample{Method: "icmp", State: "reply", RTTMs: float64(p.count)}
}

func TestProbeHistoryFollowsSessionAndDoesNotMutatePublishedFrames(t *testing.T) {
	m := NewManager(&probeExecutor{}, nil)
	run := &poller{stop: make(chan struct{})}
	m.running["s"] = run
	for i := 0; i < 20; i++ {
		m.collectAndEmit("s", run)
	}
	previous := m.Latest("s")
	m.collectAndEmit("s", run)
	history := m.Latest("s").ProbeHistory
	if len(history) != 20 || history[0].RTTMs != 2 || history[19].RTTMs != 21 || previous.ProbeHistory[0].RTTMs != 1 {
		t.Fatalf("invalid rolling history: %#v", history)
	}
	m.Stop("s")
	if len(m.Latest("s").ProbeHistory) != 0 {
		t.Fatal("stopped session retained probes")
	}
}
