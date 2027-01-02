import clsx from "clsx";
import type { ReactNode } from "react";
import { Activity, Cpu, Gauge, HardDrive, Network, TerminalSquare } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import { formatBytes } from "../../utils/format";
import { useSessionMetrics } from "../../hooks/useSessionMetrics";
import { useMetricsHistory, type MetricsSample } from "../../hooks/useMetricsHistory";
import { Sparkline } from "../Sparkline/Sparkline";
import { t } from "../../i18n";
import { LoadAverages, ConnectionQuality } from "../MonitorPanel/MonitorReadings";
import { FloatingCard } from "../FloatingCard/FloatingCard";

export type MonitorDetailKind = "cpu" | "disk" | "network";

interface MonitorDetailCardProps {
  kind: MonitorDetailKind;
  sessionId?: string;
  initialLeft: number;
  initialTop: number;
  locale: string;
  onClose: () => void;
}

const COMMANDS: Record<MonitorDetailKind, string[]> = {
  cpu: [
    "cat /proc/stat",
    "cat /proc/loadavg",
    "ps aux --sort=-%cpu | head -n 6",
  ],
  disk: [
    "df -hP /",
    "lsblk -f",
    "du -xhd1 / 2>/dev/null | sort -h",
  ],
  network: [
    "ip route get 1.1.1.1",
    "cat /proc/net/dev",
    "ping -c 4 <host>",
  ],
};

const WINDOWS_COMMANDS: Record<MonitorDetailKind, string[]> = {
  cpu: [
    "Get-CimInstance Win32_Processor | Select-Object LoadPercentage, NumberOfLogicalProcessors",
    "Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Sort-Object PercentProcessorTime -Descending | Select-Object -First 8",
  ],
  disk: [
    "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID, Size, FreeSpace",
    "Get-ChildItem $env:SystemDrive\\ -Force",
  ],
  network: [
    "Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1",
    "Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface | Select-Object Name, BytesReceivedPersec, BytesSentPersec",
    "Test-NetConnection <host>",
  ],
};

export function MonitorDetailCard({ kind, sessionId, initialLeft, initialTop, locale, onClose }: MonitorDetailCardProps) {
  // Own monitor:update subscription; ticks re-render only this floating card.
  const metrics = useSessionMetrics(sessionId);
  // The card has room for a real curve, so it gets the same rolling history the
  // sidebar sparklines use, drawn taller.
  const history = useMetricsHistory(sessionId);
  const lang = locale || "en";
  const title = kind === "cpu" ? t(lang, "cpuDetail") : kind === "disk" ? t(lang, "diskDetail") : t(lang, "networkDetail");
  const icon = kind === "cpu" ? <Cpu size={14} /> : kind === "disk" ? <HardDrive size={14} /> : <Network size={14} />;
  const windows = metrics?.os === "windows";

  return (
    <FloatingCard locale={lang} initialLeft={initialLeft} initialTop={initialTop} width={340} onClose={onClose}>
      <div className="detail-card-header">
        <span className="detail-card-icon text-accent">{icon}</span>
        <span className="text-[12px] font-semibold">{title}</span>
      </div>

      {kind === "cpu" && <CpuDetail metrics={metrics} history={history} lang={lang} />}
      {kind === "disk" && <DiskDetail metrics={metrics} lang={lang} />}
      {kind === "network" && <NetworkDetail metrics={metrics} history={history} lang={lang} />}

      <CommandSection commands={windows ? WINDOWS_COMMANDS[kind] : COMMANDS[kind]} lang={lang} windows={windows} />
    </FloatingCard>
  );
}

function CpuDetail({ metrics, history, lang }: { metrics?: types.Metrics; history: MetricsSample[]; lang: string }) {
  const cpuPct = metrics?.cpuPercent || 0;
  const procs = [...(metrics?.topProcesses || [])].sort((a, b) => (b.cpu || 0) - (a.cpu || 0)).slice(0, 8);
  return (
    <>
      <DetailStatGrid>
        <DetailStat label={t(lang, "cpuUsage")} value={`${cpuPct.toFixed(0)}%`} tone={tone(cpuPct)} />
      </DetailStatGrid>
      <LoadAverages metrics={metrics} lang={lang} />
      <HistoryChart
        values={history.map((s) => s.cpuPercent)}
        max={100}
        label={t(lang, "historyLabel", { metric: t(lang, "cpu") })}
        tone={tone(cpuPct)}
        lang={lang}
      />
      <div className="detail-section">
        <div className="detail-section-title">
          <Gauge size={11} />
          <span>{t(lang, "topCpuProcesses")}</span>
        </div>
        <ProcessList rows={procs} metric="cpu" />
      </div>
    </>
  );
}

function DiskDetail({ metrics, lang }: { metrics?: types.Metrics; lang: string }) {
  const diskPct = metrics?.diskPercent || 0;
  return (
    <>
      <DetailStatGrid>
        <DetailStat label={t(lang, "diskUsage")} value={`${diskPct.toFixed(0)}%`} tone={tone(diskPct)} />
        {metrics?.diskPath && <DetailStat label={t(lang, "systemDrive")} value={metrics.diskPath} />}
        <DetailStat label={t(lang, "used")} value={metrics?.diskUsed || "-"} />
        <DetailStat label={t(lang, "total")} value={metrics?.diskTotal || "-"} />
      </DetailStatGrid>
      <div className="detail-section">
        <div className="detail-meter">
          <div className={clsx("meter-fill", `meter-${tone(diskPct)}`)} style={{ width: `${Math.min(100, diskPct)}%` }} />
        </div>
        <div className="detail-hint">{t(lang, metrics?.diskPath ? "windowsDiskHint" : "rootDiskHint")}</div>
      </div>
    </>
  );
}

function NetworkDetail({ metrics, history, lang }: { metrics?: types.Metrics; history: MetricsSample[]; lang: string }) {
  return (
    <>
      <DetailStatGrid>
        <DetailStat label={t(lang, "down")} value={formatBytes(metrics?.networkRxPerSec || 0)} />
        <DetailStat label={t(lang, "up")} value={formatBytes(metrics?.networkTxPerSec || 0)} />
      </DetailStatGrid>
      <ConnectionQuality metrics={metrics} lang={lang} />
      {/* Throughput auto-scales to its own peak (no max): unlike a percentage it
          has no ceiling, so a fixed scale would flatten every line on a link
          that is not saturated. The peak is labelled so the shape is readable. */}
      <HistoryChart
        values={history.map((s) => s.networkRxPerSec)}
        label={t(lang, "historyLabel", { metric: t(lang, "down") })}
        tone="ok"
        lang={lang}
        formatPeak={formatBytes}
      />
    </>
  );
}

// A labelled sparkline for the detail cards: taller than the sidebar version and
// annotated with the window's peak, which is the one number a curve alone cannot
// convey.
function HistoryChart({ values, max, label, tone: chartTone, lang, formatPeak }: { values: number[]; max?: number; label: string; tone: "ok" | "warn" | "bad"; lang: string; formatPeak?: (value: number) => string }) {
  if (values.length < 2) {
    return <div className="detail-hint">{t(lang, "historyCollecting")}</div>;
  }
  const peak = Math.max(...values);
  return (
    <div className="detail-section">
      <div className="detail-section-title">
        <Activity size={11} />
        <span>{label}</span>
        <span className="detail-chart-peak">{formatPeak ? formatPeak(peak) : `${peak.toFixed(0)}%`}</span>
      </div>
      <Sparkline className={`detail-chart detail-chart-${chartTone}`} values={values} max={max} height={40} />
    </div>
  );
}

function DetailStatGrid({ children }: { children: ReactNode }) {
  return <div className="detail-stat-grid">{children}</div>;
}

function DetailStat({ label, value, tone: itemTone }: { label: string; value: string; tone?: "ok" | "warn" | "bad" }) {
  return (
    <div className="detail-stat">
      <span className="detail-stat-label">{label}</span>
      <span className={clsx("detail-stat-value", itemTone && `text-${itemTone}`)}>{value}</span>
    </div>
  );
}

function ProcessList({ rows, metric }: { rows: types.ProcessInfo[]; metric: "cpu" | "memory" }) {
  if (!rows.length) return <div className="detail-empty">-</div>;
  return (
    <div className="detail-process-list">
      {rows.map((p, i) => {
        const value = metric === "cpu" ? p.cpu : p.memory;
        return (
          <div key={`${p.pid}-${i}`} className="detail-process-row">
            <span className="detail-process-pid">{p.pid}</span>
            <span className="detail-process-name truncate">{p.command}</span>
            <span className={clsx("detail-process-value", value >= 20 ? "text-bad" : value >= 10 ? "text-warn" : "text-ok")}>{value.toFixed(1)}%</span>
          </div>
        );
      })}
    </div>
  );
}

function CommandSection({ commands, lang, windows }: { commands: string[]; lang: string; windows: boolean }) {
  return (
    <div className="detail-section">
      <div className="detail-section-title">
        <TerminalSquare size={11} />
        <span>{t(lang, windows ? "windowsCommands" : "linuxCommands")}</span>
      </div>
      <div className="detail-command-list">
        {commands.map((cmd) => <code key={cmd}>{cmd}</code>)}
      </div>
    </div>
  );
}

function tone(pct: number): "ok" | "warn" | "bad" {
  if (pct >= 85) return "bad";
  if (pct >= 60) return "warn";
  return "ok";
}
