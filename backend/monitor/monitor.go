package monitor

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"gxShell/backend/termio"
	"gxShell/backend/types"
)

type Executor interface {
	Exec(sessionID string, command string, timeout time.Duration) (string, error)
}

// InputExecutor runs a command and sends a separate stdin payload. Windows
// OpenSSH commonly uses cmd.exe as its exec shell, whose command-line limit is
// 8191 characters. The PowerShell monitor therefore sends its script through
// stdin instead of embedding it in an EncodedCommand argument.
type InputExecutor interface {
	ExecWithInput(sessionID string, command string, input string, timeout time.Duration) (string, error)
}

// SessionLiveness is an optional capability of an Executor: reporting whether a
// session still exists. A poller uses it to retire itself when its session went
// away without the disconnect callback reaching Stop — a connection that drops
// between Connect and Start leaves onClosed's Stop running before the poller is
// registered, i.e. as a no-op. Without this the poller survives, Exec fails on
// every tick, and the UI receives an "offline" frame per interval forever.
// Executors that cannot answer simply do not implement it.
type SessionLiveness interface {
	HasSession(sessionID string) bool
}

type Manager struct {
	exec    Executor
	alive   SessionLiveness
	emit    func(event string, data any)
	mu      sync.RWMutex
	running map[string]*poller
	latest  map[string]types.Metrics
	lastCPU map[string]cpuSample
	lastNet map[string]netSample
}

// poller identifies one concrete monitoring loop. Keeping the interval and a
// stable identity together lets Start/RestartAll replace a running loop
// without allowing a slow result from the old loop to overwrite fresh data.
type poller struct {
	stop        chan struct{}
	intervalSec int
}

type cpuSample struct {
	idle  uint64
	total uint64
}

type netSample struct {
	rx uint64
	tx uint64
	at time.Time
}

func NewManager(exec Executor, emit func(event string, data any)) *Manager {
	m := &Manager{
		exec:    exec,
		emit:    emit,
		running: map[string]*poller{},
		latest:  map[string]types.Metrics{},
		lastCPU: map[string]cpuSample{},
		lastNet: map[string]netSample{},
	}
	if liveness, ok := exec.(SessionLiveness); ok {
		m.alive = liveness
	}
	return m
}

func (m *Manager) Start(sessionID string, intervalSec int) {
	if sessionID == "" {
		return
	}
	if intervalSec <= 0 {
		intervalSec = 5
	}
	m.mu.Lock()
	if current := m.running[sessionID]; current != nil && current.intervalSec == intervalSec {
		m.mu.Unlock()
		return
	}
	if current := m.running[sessionID]; current != nil {
		close(current.stop)
	}
	run := &poller{stop: make(chan struct{}), intervalSec: intervalSec}
	m.running[sessionID] = run
	m.mu.Unlock()
	m.startPoller(sessionID, run)
}

func (m *Manager) startPoller(sessionID string, run *poller) {
	go func() {
		ticker := time.NewTicker(time.Duration(run.intervalSec) * time.Second)
		defer ticker.Stop()
		m.collectAndEmit(sessionID, run)
		for {
			select {
			case <-ticker.C:
				m.collectAndEmit(sessionID, run)
			case <-run.stop:
				return
			}
		}
	}()
}

func (m *Manager) Stop(sessionID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if run := m.running[sessionID]; run != nil {
		close(run.stop)
		delete(m.running, sessionID)
	}
	m.dropLocked(sessionID)
}

// retire stops a poller only if it is still the registered one. Stop alone
// would close whichever poller is current, so a replacement installed between
// the caller's identity check and the call would be torn down by its own
// predecessor. A poller that has already been replaced has nothing to retire.
func (m *Manager) retire(sessionID string, run *poller) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.running[sessionID] != run {
		return
	}
	close(run.stop)
	delete(m.running, sessionID)
	m.dropLocked(sessionID)
}

// dropLocked clears the per-session sample history. Session IDs are unique per
// connection, so these entries are dead weight once the poller stops; without
// this the maps grow forever.
func (m *Manager) dropLocked(sessionID string) {
	delete(m.latest, sessionID)
	delete(m.lastCPU, sessionID)
	delete(m.lastNet, sessionID)
}

// StopAll stops every active poller. It is used when monitoring is disabled in
// settings, so a renderer reconnect event cannot leave background collectors
// running against the user's explicit preference.
func (m *Manager) StopAll() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for sessionID, run := range m.running {
		close(run.stop)
		delete(m.running, sessionID)
	}
	clear(m.latest)
	clear(m.lastCPU)
	clear(m.lastNet)
}

// RestartAll applies a new interval to active sessions. Sessions already using
// the requested interval are left alone; replaced pollers collect immediately
// at the new cadence.
func (m *Manager) RestartAll(intervalSec int) {
	if intervalSec <= 0 {
		intervalSec = 5
	}
	type restart struct {
		sessionID string
		run       *poller
	}
	restarts := make([]restart, 0)
	m.mu.Lock()
	for sessionID, current := range m.running {
		if current.intervalSec == intervalSec {
			continue
		}
		close(current.stop)
		run := &poller{stop: make(chan struct{}), intervalSec: intervalSec}
		m.running[sessionID] = run
		restarts = append(restarts, restart{sessionID: sessionID, run: run})
	}
	m.mu.Unlock()
	for _, item := range restarts {
		m.startPoller(item.sessionID, item.run)
	}
}

func (m *Manager) Latest(sessionID string) types.Metrics {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.latest[sessionID]
}

func (m *Manager) collectAndEmit(sessionID string, run *poller) {
	m.mu.RLock()
	current := m.running[sessionID]
	m.mu.RUnlock()
	if current != run {
		return
	}
	// The session can be gone before the first tick: a connection that drops
	// between Connect and Start has already run onClosed's Stop, which found no
	// poller to stop. Retire quietly instead of polling a session that no longer
	// exists and reporting it offline on every interval.
	if m.alive != nil && !m.alive.HasSession(sessionID) {
		m.retire(sessionID, run)
		return
	}
	var probeResult chan *types.ProbeSample
	if prober, ok := m.exec.(interface {
		ProbeConnection(string) *types.ProbeSample
	}); ok {
		probeResult = make(chan *types.ProbeSample, 1)
		go func() { probeResult <- prober.ProbeConnection(sessionID) }()
	}
	start := time.Now()
	if windows, ok := m.exec.(interface{ IsWindowsSession(string) bool }); ok && windows.IsWindowsSession(sessionID) {
		encodingName := "utf-8"
		if configured, ok := m.exec.(interface{ RemoteEncoding(string) string }); ok {
			encodingName = configured.RemoteEncoding(sessionID)
		}
		m.collectWindowsAndEmit(sessionID, run, start, probeResult, encodingName)
		return
	}
	script := `gx_section() { printf 'GX_BEGIN_%s_9b7c2d\n' "$1"; sh -c "$2"; printf 'GX_END_%s_9b7c2d\n' "$1"; }
	gx_section OS 'LC_ALL=C cat /etc/os-release 2>/dev/null || LC_ALL=C uname -s 2>/dev/null'
	gx_section UPTIME 'LC_ALL=C uptime -p 2>/dev/null || LC_ALL=C uptime 2>/dev/null'
	gx_section LOAD 'LC_ALL=C cat /proc/loadavg 2>/dev/null'
	gx_section MEM 'LC_ALL=C cat /proc/meminfo 2>/dev/null'
	gx_section DISK 'LC_ALL=C df -kP / 2>/dev/null | tail -n 1'
	gx_section CPU 'LC_ALL=C head -n 1 /proc/stat 2>/dev/null'
	gx_section CPUS 'LC_ALL=C grep -c "^cpu[0-9]" /proc/stat 2>/dev/null'
	gx_section DEFAULT_IFACE "LC_ALL=C ip route get 1.1.1.1 2>/dev/null | awk '\''{for(i=1;i<=NF;i++) if(\$i==\"dev\") {print \$(i+1); exit}}'\''"
	gx_section NET 'LC_ALL=C cat /proc/net/dev 2>/dev/null'
	gx_section PROC 'LC_ALL=C ps aux --sort=-%mem 2>/dev/null | head -n 6 || LC_ALL=C ps -eo user,pid,%cpu,%mem,vsz,rss,tty,stat,start,time,args --sort=-%mem 2>/dev/null | head -n 6'`
	out, err := m.exec.Exec(sessionID, script, 5*time.Second)
	encodingName := remoteEncoding(m.exec, sessionID)
	metrics := parseMetrics(sessionID, decodeRemoteText(out, encodingName))
	metrics.Online = err == nil
	metrics.LatencyMs = time.Since(start).Milliseconds()
	metrics.UpdatedAt = time.Now()
	if err != nil {
		metrics.Error = decodeRemoteText(err.Error(), remoteEncoding(m.exec, sessionID))
	}

	var sample *types.ProbeSample
	if probeResult != nil {
		select {
		case sample = <-probeResult:
		case <-run.stop:
			return
		}
	}

	m.mu.Lock()
	// A settings update may have replaced this poller while Exec was in flight.
	// Discard that stale sample rather than publishing it under the new cadence.
	if m.running[sessionID] != run {
		m.mu.Unlock()
		return
	}
	if cpu, ok := parseCPU(section(out, "CPU")); ok {
		// Skip the delta when counters went backwards (remote reboot resets
		// /proc/stat); a uint64 underflow would produce one frame of garbage.
		if prev, exists := m.lastCPU[sessionID]; exists && cpu.total >= prev.total && cpu.idle >= prev.idle {
			totalDelta := cpu.total - prev.total
			idleDelta := cpu.idle - prev.idle
			if totalDelta > 0 {
				metrics.CPUPercent = float64(totalDelta-idleDelta) / float64(totalDelta) * 100
			}
		}
		m.lastCPU[sessionID] = cpu
	}
	if netNow, ok := parseNet(section(out, "NET"), strings.TrimSpace(section(out, "DEFAULT_IFACE"))); ok {
		if prev, exists := m.lastNet[sessionID]; exists && netNow.rx >= prev.rx && netNow.tx >= prev.tx {
			seconds := netNow.at.Sub(prev.at).Seconds()
			if seconds > 0 {
				metrics.NetworkRxPerSec = int64(float64(netNow.rx-prev.rx) / seconds)
				metrics.NetworkTxPerSec = int64(float64(netNow.tx-prev.tx) / seconds)
			}
		}
		m.lastNet[sessionID] = netNow
	}
	history := m.latest[sessionID].ProbeHistory
	if sample != nil {
		const limit = 20
		// Published metrics can still be read by other windows.
		history = append(append([]types.ProbeSample(nil), history[max(0, len(history)-limit+1):]...), *sample)
	}
	metrics.ProbeHistory = history
	m.latest[sessionID] = metrics
	m.mu.Unlock()
	if m.emit != nil {
		m.emit("monitor:update", metrics)
	}
}

const windowsMonitorMarker = "GX_WINDOWS_METRICS_9b7c2d:"

// Read the entire script before executing it. PowerShell's -Command - mode
// can exit successfully without running a multiline block at stdin EOF.
const windowsMonitorCommandLine = "powershell.exe -NoLogo -NoProfile -NonInteractive -Command \"& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))\""

const windowsMonitorScript = `$ErrorActionPreference = 'Stop'
$os = Get-CimInstance -ClassName Win32_OperatingSystem
$processors = @(Get-CimInstance -ClassName Win32_Processor)
$cpuCount = [int]$env:NUMBER_OF_PROCESSORS
if ($cpuCount -lt 1) { $cpuCount = [Environment]::ProcessorCount }
$cpuPercent = 0.0
if ($processors.Count -gt 0) {
    $cpuPercent = [double](($processors | Measure-Object -Property LoadPercentage -Average).Average)
}

$memoryTotalKB = [double]$os.TotalVisibleMemorySize
$memoryFreeKB = [double]$os.FreePhysicalMemory
$memoryTotalBytes = [int64]($memoryTotalKB * 1024)
$memoryTotalMB = [int64][Math]::Round($memoryTotalKB / 1024)
$memoryUsedMB = [int64][Math]::Round(($memoryTotalKB - $memoryFreeKB) / 1024)
$swapTotalKB = [Math]::Max(0, [double]$os.TotalVirtualMemorySize - $memoryTotalKB)
$swapUsedKB = [Math]::Max(0, ([double]$os.TotalVirtualMemorySize - [double]$os.FreeVirtualMemory) - ($memoryTotalKB - $memoryFreeKB))
$uptime = New-TimeSpan -Start $os.LastBootUpTime -End (Get-Date)
$uptimeText = '{0}d {1}h {2}m' -f [int]$uptime.TotalDays, $uptime.Hours, $uptime.Minutes

$drive = [string]$env:SystemDrive
$disk = Get-CimInstance -ClassName Win32_LogicalDisk -Filter ("DeviceID='{0}'" -f $drive)
$networkRx = 0.0
$networkTx = 0.0
try {
    $networkStats = @(Get-CimInstance -ClassName Win32_PerfFormattedData_Tcpip_NetworkInterface | Where-Object { $_.Name -notmatch 'Loopback|isatap|Teredo' })
    $networkRx = [double](($networkStats | Measure-Object -Property BytesReceivedPersec -Sum).Sum)
    $networkTx = [double](($networkStats | Measure-Object -Property BytesSentPersec -Sum).Sum)
} catch { }

$processes = @()
try {
    $processes = @(Get-CimInstance -ClassName Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.IDProcess -gt 0 -and $_.Name -ne '_Total' } | Sort-Object -Property PercentProcessorTime -Descending | Select-Object -First 8 | ForEach-Object {
        @{ user = ''; pid = [string]$_.IDProcess; cpu = [double]$_.PercentProcessorTime; memory = [double][Math]::Round(([double]$_.WorkingSetPrivate / $memoryTotalBytes) * 100, 1); command = [string]$_.Name }
    })
} catch { }
if ($processes.Count -eq 0) {
    $processes = @(Get-Process | Sort-Object -Property WorkingSet64 -Descending | Select-Object -First 8 | ForEach-Object {
        @{ user = ''; pid = [string]$_.Id; cpu = 0.0; memory = [double][Math]::Round(([double]$_.WorkingSet64 / $memoryTotalBytes) * 100, 1); command = [string]$_.ProcessName }
    })
}

$payload = [ordered]@{
    os = 'windows'
    uptime = $uptimeText
    cpuCount = $cpuCount
    cpuPercent = $cpuPercent
    memoryUsedMb = $memoryUsedMB
    memoryTotalMb = $memoryTotalMB
    swapUsedMb = [int64][Math]::Round($swapUsedKB / 1024)
    swapTotalMb = [int64][Math]::Round($swapTotalKB / 1024)
    diskPath = $drive
    diskFreeBytes = [int64]$disk.FreeSpace
    diskTotalBytes = [int64]$disk.Size
    networkRxPerSec = [int64][Math]::Max(0, $networkRx)
    networkTxPerSec = [int64][Math]::Max(0, $networkTx)
    topProcesses = $processes
}
$json = ConvertTo-Json -InputObject $payload -Depth 4 -Compress
$encoded = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))
Write-Output ('GX_WINDOWS_METRICS_9b7c2d:' + $encoded)`

type windowsMonitorPayload struct {
	Uptime          string              `json:"uptime"`
	CPUCount        int                 `json:"cpuCount"`
	CPUPercent      float64             `json:"cpuPercent"`
	MemoryUsedMB    int64               `json:"memoryUsedMb"`
	MemoryTotalMB   int64               `json:"memoryTotalMb"`
	SwapUsedMB      int64               `json:"swapUsedMb"`
	SwapTotalMB     int64               `json:"swapTotalMb"`
	DiskPath        string              `json:"diskPath"`
	DiskFreeBytes   int64               `json:"diskFreeBytes"`
	DiskTotalBytes  int64               `json:"diskTotalBytes"`
	NetworkRxPerSec int64               `json:"networkRxPerSec"`
	NetworkTxPerSec int64               `json:"networkTxPerSec"`
	TopProcesses    []types.ProcessInfo `json:"topProcesses"`
}

func (m *Manager) collectWindowsAndEmit(sessionID string, run *poller, start time.Time, probeResult <-chan *types.ProbeSample, encodingName string) {
	var out string
	var err error
	if inputExec, ok := m.exec.(InputExecutor); ok {
		out, err = inputExec.ExecWithInput(sessionID, windowsMonitorCommandLine, windowsMonitorScript, 8*time.Second)
	} else {
		err = fmt.Errorf("Windows monitor requires an SSH executor with stdin support")
	}
	decodedOut := decodeRemoteText(out, encodingName)
	metrics, parseErr := parseWindowsMetrics(sessionID, decodedOut)
	metrics.Online = err == nil && parseErr == nil
	metrics.LatencyMs = time.Since(start).Milliseconds()
	metrics.UpdatedAt = time.Now()
	if parseErr != nil {
		metrics.Error = parseErr.Error()
	}
	if err != nil {
		metrics.Error = decodeWindowsError(err.Error(), encodingName)
	}

	var sample *types.ProbeSample
	if probeResult != nil {
		select {
		case sample = <-probeResult:
		case <-run.stop:
			return
		}
	}

	m.mu.Lock()
	if m.running[sessionID] != run {
		m.mu.Unlock()
		return
	}
	history := m.latest[sessionID].ProbeHistory
	if sample != nil {
		const limit = 20
		history = append(append([]types.ProbeSample(nil), history[max(0, len(history)-limit+1):]...), *sample)
	}
	metrics.ProbeHistory = history
	m.latest[sessionID] = metrics
	m.mu.Unlock()
	if m.emit != nil {
		m.emit("monitor:update", metrics)
	}
}

func parseWindowsMetrics(sessionID, output string) (types.Metrics, error) {
	metrics := types.Metrics{SessionID: sessionID, OS: "windows", TopProcesses: []types.ProcessInfo{}}
	marker := strings.LastIndex(output, windowsMonitorMarker)
	if marker < 0 {
		return metrics, fmt.Errorf("Windows monitor returned no metrics payload")
	}
	encoded := strings.Fields(output[marker+len(windowsMonitorMarker):])
	if len(encoded) == 0 {
		return metrics, fmt.Errorf("Windows monitor returned an empty metrics payload")
	}
	data, err := base64.StdEncoding.DecodeString(encoded[0])
	if err != nil {
		return metrics, fmt.Errorf("Windows monitor returned invalid metrics encoding")
	}
	var payload windowsMonitorPayload
	if err := json.Unmarshal(data, &payload); err != nil {
		return metrics, fmt.Errorf("Windows monitor returned invalid metrics data")
	}
	metrics.Uptime = payload.Uptime
	metrics.CPUCount = payload.CPUCount
	metrics.CPUPercent = payload.CPUPercent
	metrics.MemoryUsedMB = payload.MemoryUsedMB
	metrics.MemoryTotalMB = payload.MemoryTotalMB
	metrics.MemoryPercent = safePercent(payload.MemoryUsedMB, payload.MemoryTotalMB)
	metrics.SwapUsedMB = payload.SwapUsedMB
	metrics.SwapTotalMB = payload.SwapTotalMB
	metrics.DiskPath = payload.DiskPath
	metrics.DiskUsed = humanBytes(payload.DiskTotalBytes - payload.DiskFreeBytes)
	metrics.DiskTotal = humanBytes(payload.DiskTotalBytes)
	metrics.DiskPercent = safePercent(payload.DiskTotalBytes-payload.DiskFreeBytes, payload.DiskTotalBytes)
	metrics.NetworkRxPerSec = payload.NetworkRxPerSec
	metrics.NetworkTxPerSec = payload.NetworkTxPerSec
	metrics.TopProcesses = payload.TopProcesses
	return metrics, nil
}

func humanBytes(bytes int64) string {
	megabytes := float64(max(0, bytes)) / 1024 / 1024
	if megabytes >= 1024 {
		return fmt.Sprintf("%.1f GB", megabytes/1024)
	}
	return fmt.Sprintf("%.0f MB", megabytes)
}

func safePercent(value, total int64) float64 {
	if total <= 0 || value <= 0 {
		return 0
	}
	return float64(value) / float64(total) * 100
}

func decodeRemoteText(value, encodingName string) string {
	decoded, err := termio.DecodeBytes([]byte(value), encodingName)
	if err != nil {
		return value
	}
	return strings.ToValidUTF8(decoded, "�")
}

func decodeWindowsError(value, encodingName string) string {
	if types.NormalizeTerminalEncoding(encodingName) == "utf-8" && !utf8.ValidString(value) {
		return decodeRemoteText(value, "gbk")
	}
	return decodeRemoteText(value, encodingName)
}

func remoteEncoding(exec Executor, sessionID string) string {
	if configured, ok := exec.(interface{ RemoteEncoding(string) string }); ok {
		return configured.RemoteEncoding(sessionID)
	}
	return "utf-8"
}

func parseOS(text string) string {
	lower := strings.ToLower(text)
	if strings.Contains(lower, "ubuntu") {
		return "ubuntu"
	}
	if strings.Contains(lower, "debian") {
		return "debian"
	}
	if strings.Contains(lower, "rocky") || strings.Contains(lower, "alma") {
		return "rocky"
	}
	if strings.Contains(lower, "centos") {
		return "centos"
	}
	if strings.Contains(lower, "alpine") {
		return "alpine"
	}
	if strings.Contains(lower, "arch") {
		return "arch"
	}
	if strings.Contains(lower, "fedora") || strings.Contains(lower, "red hat") || strings.Contains(lower, "rhel") {
		return "redhat"
	}
	if strings.Contains(lower, "darwin") {
		return "macos"
	}
	if strings.Contains(lower, "windows") || strings.Contains(lower, "microsoft") {
		return "windows"
	}
	if strings.Contains(lower, "freebsd") {
		return "freebsd"
	}
	if strings.Contains(lower, "linux") {
		return "linux"
	}
	return ""
}

func parseMetrics(sessionID, out string) types.Metrics {
	metrics := types.Metrics{SessionID: sessionID}
	metrics.CPUCount, _ = strconv.Atoi(section(out, "CPUS"))
	metrics.OS = parseOS(section(out, "OS"))
	metrics.Uptime = strings.TrimSpace(section(out, "UPTIME"))
	load := strings.Fields(section(out, "LOAD"))
	if len(load) >= 3 {
		metrics.LoadAverage = strings.Join(load[:3], " ")
	}
	parseMem(section(out, "MEM"), &metrics)
	parseDisk(section(out, "DISK"), &metrics)
	metrics.TopProcesses = parseProcesses(section(out, "PROC"))
	return metrics
}

func section(out, name string) string {
	begin := "GX_BEGIN_" + name + "_9b7c2d"
	end := "GX_END_" + name + "_9b7c2d"
	start := strings.Index(out, begin)
	if start < 0 {
		return ""
	}
	start += len(begin)
	rest := out[start:]
	stop := strings.Index(rest, end)
	if stop < 0 {
		return strings.TrimSpace(rest)
	}
	return strings.TrimSpace(rest[:stop])
}

func parseMem(text string, metrics *types.Metrics) {
	values := map[string]int64{}
	for _, line := range strings.Split(text, "\n") {
		fields := strings.Fields(strings.ReplaceAll(line, ":", ""))
		if len(fields) >= 2 {
			v, _ := strconv.ParseInt(fields[1], 10, 64)
			values[fields[0]] = v / 1024
		}
	}
	total := values["MemTotal"]
	available := values["MemAvailable"]
	if total > 0 {
		used := total - available
		metrics.MemoryTotalMB = total
		metrics.MemoryUsedMB = used
		metrics.MemoryPercent = float64(used) / float64(total) * 100
	}
	swapTotal := values["SwapTotal"]
	swapFree := values["SwapFree"]
	if swapTotal > 0 {
		metrics.SwapTotalMB = swapTotal
		metrics.SwapUsedMB = swapTotal - swapFree
	}
}

func parseDisk(text string, metrics *types.Metrics) {
	fields := strings.Fields(text)
	if len(fields) < 5 {
		return
	}
	used, _ := strconv.ParseFloat(fields[2], 64)
	total, _ := strconv.ParseFloat(fields[1], 64)
	metrics.DiskUsed = humanKB(fields[2])
	metrics.DiskTotal = humanKB(fields[1])
	if total > 0 {
		metrics.DiskPercent = used / total * 100
	}
}

func humanKB(s string) string {
	kb, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return s
	}
	gb := kb / 1024 / 1024
	if gb >= 1 {
		return fmt.Sprintf("%.1f GB", gb)
	}
	return fmt.Sprintf("%.0f MB", kb/1024)
}

func parseCPU(text string) (cpuSample, bool) {
	fields := strings.Fields(text)
	if len(fields) < 5 || fields[0] != "cpu" {
		return cpuSample{}, false
	}
	var nums []uint64
	for _, field := range fields[1:] {
		v, _ := strconv.ParseUint(field, 10, 64)
		nums = append(nums, v)
	}
	var total uint64
	for _, v := range nums {
		total += v
	}
	return cpuSample{idle: nums[3], total: total}, true
}

func parseNet(text string, defaultIface string) (netSample, bool) {
	var rx, tx uint64
	for _, line := range strings.Split(text, "\n") {
		if !strings.Contains(line, ":") {
			continue
		}
		parts := strings.SplitN(line, ":", 2)
		iface := strings.TrimSpace(parts[0])
		if defaultIface != "" && iface != defaultIface {
			continue
		}
		if shouldIgnoreInterface(iface) {
			continue
		}
		fields := strings.Fields(parts[1])
		if len(fields) < 16 {
			continue
		}
		r, _ := strconv.ParseUint(fields[0], 10, 64)
		t, _ := strconv.ParseUint(fields[8], 10, 64)
		rx += r
		tx += t
	}
	return netSample{rx: rx, tx: tx, at: time.Now()}, rx > 0 || tx > 0
}

func shouldIgnoreInterface(iface string) bool {
	if iface == "lo" {
		return true
	}
	prefixes := []string{"docker", "br-", "veth", "tun", "tap", "wg", "virbr", "zt", "tailscale"}
	for _, prefix := range prefixes {
		if strings.HasPrefix(iface, prefix) {
			return true
		}
	}
	return false
}

func parseProcesses(text string) []types.ProcessInfo {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	if len(lines) <= 1 {
		return []types.ProcessInfo{}
	}
	items := []types.ProcessInfo{}
	for _, line := range lines[1:] {
		fields := strings.Fields(line)
		if len(fields) < 11 {
			continue
		}
		cpu, _ := strconv.ParseFloat(fields[2], 64)
		mem, _ := strconv.ParseFloat(fields[3], 64)
		items = append(items, types.ProcessInfo{
			User:    fields[0],
			PID:     fields[1],
			CPU:     cpu,
			Memory:  mem,
			Command: strings.Join(fields[10:], " "),
		})
	}
	return items
}
