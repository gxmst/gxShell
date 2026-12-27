import { useState } from "react";
import clsx from "clsx";
import { Activity, AlertTriangle, ChevronDown, ChevronRight, Cpu, Download, Gauge, HardDrive, MemoryStick, Upload, Wifi } from "lucide-react";
import type { Tab } from "../../types";
import { tabLabel } from "../../utils/sessionIdentity";
import type { types } from "../../../wailsjs/go/models";
import { formatBytes, stateClass } from "../../utils/format";
import { useSessionMetrics } from "../../hooks/useSessionMetrics";
import { useMetricsHistory } from "../../hooks/useMetricsHistory";
import { Sparkline } from "../Sparkline/Sparkline";
import { ServerOsIcon } from "../common/ServerOsIcon";
import { isValidOsType } from "../../utils/serverOs";
import { LoadAverages, ConnectionQuality } from "./MonitorReadings";
import { t } from "../../i18n";
import "../../styles/monitor.css";

export function MonitorPanel({
  active,
  locale,
  collapsed,
  standalone = false,
  onExpand,
  onStart,
  onCpuClick,
  onPingClick,
  onDiskClick,
  onMemClick,
  onNetworkClick,
}: {
  active?: Tab;
  locale?: string;
  collapsed?: boolean;
  standalone?: boolean;
  onExpand?: () => void;
  onStart: () => void;
  onCpuClick?: () => void;
  onPingClick?: () => void;
  onDiskClick?: () => void;
  onMemClick?: () => void;
  onNetworkClick?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  // Subscribes to monitor:update itself so each collection tick re-renders
  // only this panel, not the whole Sidebar tree it lives in.
  const metrics = useSessionMetrics(active?.id);
  const history = useMetricsHistory(standalone ? active?.id : undefined);
  const lang = locale || "en";
  const serverOs = isValidOsType(metrics?.os) ? metrics.os : "server";
  if (!active) return <div className="empty compact">{t(lang, "openTerminal")}</div>;

  if (standalone) {
    const statusLabel = active.state === "connected"
      ? t(lang, "serverStatusConnected")
      : active.state === "error"
        ? t(lang, "serverStatusError")
        : active.state === "disconnected"
          ? t(lang, "serverStatusDisconnected")
          : t(lang, "connecting");
    return (
      <div className="monitor-standalone">
        <header className="monitor-standalone-header">
          <div className="monitor-standalone-host">
            <span className="monitor-standalone-icon"><ServerOsIcon os={serverOs} size={16} /></span>
            <div className="monitor-standalone-heading">
              <div className="monitor-standalone-title-row">
                <strong>{tabLabel(active)}</strong>
                <span className={clsx("monitor-standalone-badge", active.state === "connected" && "is-online")}>
                  <span className={clsx("status-dot", stateClass(active.state))} />
                  {statusLabel}
                </span>
              </div>
              <small>
                {[metrics?.host, metrics?.os?.toUpperCase(), metrics?.uptime].filter(Boolean).join(" · ") || active.id}
              </small>
            </div>
          </div>
          {!metrics && (
            <button type="button" className="btn-primary" onClick={onStart}>
              <Activity size={13} /> {t(lang, "startMonitor")}
            </button>
          )}
        </header>

        {metrics && metrics.error && (
          <div className="monitor-standalone-alert">
            <AlertTriangle size={14} className="shrink-0" />
            <span>{t(lang, "monitorError", { error: metrics.error })}</span>
          </div>
        )}

        {!metrics || metrics.error ? (
          <div className="monitor-standalone-empty">
            <AlertTriangle size={24} />
            <span>{metrics?.error ? t(lang, "monitorRetryHint") : t(lang, "historyCollecting")}</span>
            {metrics?.error && (
              <button type="button" className="btn-secondary" onClick={onStart}>
                <Activity size={13} /> {t(lang, "startMonitor")}
              </button>
            )}
          </div>
        ) : (
          <div className="monitor-standalone-grid">
            <section className="monitor-standalone-card">
              <div className="monitor-standalone-card-head">
                <Cpu size={14} />
                <span>{t(lang, "monitorStandaloneResources")}</span>
              </div>
              <div className="monitor-standalone-card-body">
                <MetricRow icon={<Gauge size={13} />} label={t(lang, "cpu")} value={metrics.cpuPercent} clickable={Boolean(onCpuClick)} onClick={onCpuClick} />
                <MetricRow icon={<MemoryStick size={13} />} label={t(lang, "mem")} value={metrics.memoryPercent} detail={`${metrics.memoryUsedMb || 0} / ${metrics.memoryTotalMb || 0} MB`} clickable={Boolean(onMemClick)} onClick={onMemClick} />
                <MetricRow icon={<HardDrive size={13} />} label={t(lang, "disk")} value={metrics.diskPercent} detail={diskDetail(metrics)} clickable={Boolean(onDiskClick)} onClick={onDiskClick} />
                <LoadAverages metrics={metrics} lang={lang} onClick={onCpuClick} />
                <div className="monitor-trend-grid">
                  <div className="monitor-trend-box">
                    <div className="monitor-trend-head">
                      <span>{t(lang, "monitorTrendCpu")}</span>
                      <strong>{Math.round(metrics.cpuPercent || 0)}%</strong>
                    </div>
                    {history.length >= 2
                      ? <Sparkline className="monitor-trend-spark monitor-trend-spark-cpu" values={history.map((s) => s.cpuPercent)} max={100} height={30} label={t(lang, "monitorTrendCpu")} />
                      : <div className="monitor-trend-waiting">{t(lang, "monitorTrendWaiting")}</div>}
                  </div>
                  <div className="monitor-trend-box">
                    <div className="monitor-trend-head">
                      <span>{t(lang, "monitorTrendMemory")}</span>
                      <strong>{Math.round(metrics.memoryPercent || 0)}%</strong>
                    </div>
                    {history.length >= 2
                      ? <Sparkline className="monitor-trend-spark monitor-trend-spark-mem" values={history.map((s) => s.memoryPercent)} max={100} height={30} label={t(lang, "monitorTrendMemory")} />
                      : <div className="monitor-trend-waiting">{t(lang, "monitorTrendWaiting")}</div>}
                  </div>
                </div>
              </div>
            </section>

            <section className="monitor-standalone-card">
              <div className="monitor-standalone-card-head">
                <Wifi size={14} />
                <span>{t(lang, "monitorStandaloneNetwork")}</span>
              </div>
              <div className="monitor-standalone-card-body">
                <div className="chip-grid monitor-standalone-net-grid">
                  <MiniMetric icon={<Download size={12} />} label={t(lang, "down")} value={formatBytes(metrics.networkRxPerSec)} tone={speedTone(metrics.networkRxPerSec)} clickable={Boolean(onNetworkClick)} onClick={onNetworkClick} />
                  <MiniMetric icon={<Upload size={12} />} label={t(lang, "up")} value={formatBytes(metrics.networkTxPerSec)} tone={speedTone(metrics.networkTxPerSec)} clickable={Boolean(onNetworkClick)} onClick={onNetworkClick} />
                </div>
                <div className="monitor-trend-grid">
                  <div className="monitor-trend-box">
                    <div className="monitor-trend-head">
                      <span>{t(lang, "monitorTrendDown")}</span>
                      <strong>{formatBytes(metrics.networkRxPerSec)}</strong>
                    </div>
                    {history.length >= 2
                      ? <Sparkline className="monitor-trend-spark monitor-trend-spark-rx" values={history.map((s) => s.networkRxPerSec)} height={30} label={t(lang, "monitorTrendDown")} />
                      : <div className="monitor-trend-waiting">{t(lang, "monitorTrendWaiting")}</div>}
                  </div>
                  <div className="monitor-trend-box">
                    <div className="monitor-trend-head">
                      <span>{t(lang, "monitorTrendUp")}</span>
                      <strong>{formatBytes(metrics.networkTxPerSec)}</strong>
                    </div>
                    {history.length >= 2
                      ? <Sparkline className="monitor-trend-spark monitor-trend-spark-tx" values={history.map((s) => s.networkTxPerSec)} height={30} label={t(lang, "monitorTrendUp")} />
                      : <div className="monitor-trend-waiting">{t(lang, "monitorTrendWaiting")}</div>}
                  </div>
                </div>
                <ConnectionQuality metrics={active.state === "connected" ? metrics : undefined} lang={lang} />
              </div>
            </section>

            <section className="monitor-standalone-card monitor-standalone-card-wide">
              <div className="monitor-standalone-card-head">
                <Activity size={14} />
                <span>{t(lang, "monitorStandaloneProcesses")}</span>
                <span className="monitor-standalone-count">{metrics.topProcesses?.length || 0}</span>
              </div>
              {metrics.topProcesses?.length ? (
                <div className="monitor-process-table">
                  <div className="monitor-process-head">
                    <span>PID</span>
                    <span>USER</span>
                    <span>COMMAND</span>
                    <span className="text-right">CPU</span>
                    <span className="text-right">MEM</span>
                  </div>
                  {metrics.topProcesses.slice(0, 10).map((p) => (
                    <div key={`${p.pid}-${p.command}`} className="monitor-process-item">
                      <span className="monitor-process-mono">{p.pid}</span>
                      <span className="monitor-process-muted">{p.user || "—"}</span>
                      <span className="monitor-process-cmd" title={p.command}>{p.command}</span>
                      <span className="monitor-process-mono text-right">{(p.cpu || 0).toFixed(1)}%</span>
                      <span className="monitor-process-mono monitor-process-mem text-right">{(p.memory || 0).toFixed(1)}%</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="monitor-standalone-subempty">{t(lang, "monitorNoProcesses")}</div>
              )}
            </section>
          </div>
        )}
      </div>
    );
  }

  if (collapsed) {
    return (
      <div
        className="monitor-compact-bar"
        onClick={onExpand}
        title={t(lang, "expandMonitor")}
        role="button"
        aria-label={`${t(lang, "expandMonitor")} · ${tabLabel(active)}`}
        aria-expanded={false}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onExpand?.();
          }
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <span className="flex shrink-0 items-center"><ServerOsIcon os={serverOs} size={13} /></span>
          <span className={clsx("status-dot shrink-0", stateClass(active.state))} />
          <span className="truncate text-[11px] font-medium text-[color:var(--text)]">{tabLabel(active)}</span>
        </div>
        {metrics && (
          <div className="monitor-summary-metrics">
            <span className={clsx("compact-pill", metrics.cpuPercent >= 85 ? "text-bad" : metrics.cpuPercent >= 60 ? "text-warn" : "text-ok")}>
              CPU {metrics.cpuPercent.toFixed(0)}%
            </span>
            <span className={clsx("compact-pill", metrics.memoryPercent >= 85 ? "text-bad" : metrics.memoryPercent >= 60 ? "text-warn" : "text-muted")}>
              MEM {metrics.memoryPercent.toFixed(0)}%
            </span>
            <span className="monitor-summary-network" title={`${t(lang, "down")} / ${t(lang, "up")}`}>
              ↓ {formatBytes(metrics.networkRxPerSec)} · ↑ {formatBytes(metrics.networkTxPerSec)}
            </span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="monitor-panel">
      <div className="current-card">
        <button className="mini-btn" onClick={onPingClick} disabled={!onPingClick} title={t(lang, "networkPath")}><Wifi size={13} className={clsx(active.state === "connected" ? "text-ok" : "text-muted")} /></button>
        <span className="flex shrink-0 items-center"><ServerOsIcon os={serverOs} size={14} /></span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{tabLabel(active)}</span>
        <span className={clsx("status-dot", stateClass(active.state))} />
      </div>
      {!metrics && <button className="btn-secondary w-full text-[11px]" onClick={onStart}><Activity size={13} /> {t(lang, "startMonitor")}</button>}
      {metrics && metrics.error && (
        <div className="flex items-start gap-1.5 rounded bg-warn/10 px-2 py-1.5 text-[10px] text-warn">
          <AlertTriangle size={11} className="mt-0.5 shrink-0" />
          <span>{t(lang, "monitorError", { error: metrics.error })}</span>
        </div>
      )}
      {metrics && !metrics.error && (
        <>
          <MetricRow icon={<Gauge size={12} />} label={t(lang, "cpu")} value={metrics.cpuPercent} clickable={Boolean(onCpuClick)} onClick={onCpuClick} />
          <MetricRow icon={<MemoryStick size={12} />} label={t(lang, "mem")} value={metrics.memoryPercent} detail={`${metrics.memoryUsedMb || 0}/${metrics.memoryTotalMb || 0} MB`} clickable={Boolean(onMemClick)} onClick={onMemClick} />
          <MetricRow icon={<HardDrive size={12} />} label={t(lang, "disk")} value={metrics.diskPercent} detail={diskDetail(metrics)} clickable={Boolean(onDiskClick)} onClick={onDiskClick} />
          <LoadAverages metrics={metrics} lang={lang} onClick={onCpuClick} />
          <ConnectionQuality metrics={active.state === "connected" ? metrics : undefined} lang={lang} />
          <div className="chip-grid compact-chip-grid">
            <MiniMetric icon={<Download size={11} />} label={t(lang, "down")} value={formatBytes(metrics.networkRxPerSec)} tone={speedTone(metrics.networkRxPerSec)} clickable={Boolean(onNetworkClick)} onClick={onNetworkClick} />
            <MiniMetric icon={<Upload size={11} />} label={t(lang, "up")} value={formatBytes(metrics.networkTxPerSec)} tone={speedTone(metrics.networkTxPerSec)} clickable={Boolean(onNetworkClick)} onClick={onNetworkClick} />
          </div>
          <div className="pt-1 border-t border-border/50">
            <button className="process-toggle" onClick={() => setExpanded((value) => !value)}>
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {t(lang, "topProcesses")}
            </button>
            {expanded && metrics.topProcesses?.slice(0, 5).map((p) => (
              <div key={`${p.pid}-${p.command}`} className="process-row">
                <span className="truncate font-mono">{p.command}</span><span className="font-mono font-semibold">{(p.memory || 0).toFixed(1)}%</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function diskDetail(metrics: types.Metrics): string {
  const usage = `${metrics.diskUsed || "-"} / ${metrics.diskTotal || "-"}`;
  return metrics.diskPath ? `${metrics.diskPath} · ${usage}` : usage;
}

function speedTone(bps: number): "ok" | "warn" | "bad" | undefined {
  return bps > 0 ? "ok" : undefined;
}

function MetricRow({ icon, label, value, detail, clickable, onClick }: { icon: JSX.Element; label: string; value: number; detail?: string; clickable?: boolean; onClick?: () => void }) {
  const safe = Math.max(0, Math.min(100, value || 0));
  const tone = safe >= 85 ? "bad" : safe >= 60 ? "warn" : "ok";
  return (
    <div className={clsx("metric-row", clickable && "metric-row-clickable")} onClick={clickable ? onClick : undefined} title={clickable ? `${label}: ${detail || `${safe.toFixed(0)}%`}` : undefined}>
      <div className={clsx("metric-icon", `metric-${tone}`)}>{icon}</div>
      <div className="metric-row-content">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-medium">{label}</span>
          <span className="truncate font-mono text-muted text-[10.5px] tabular-nums">{detail || `${safe.toFixed(0)}%`}</span>
        </div>
        <div className="meter w-full"><div className={clsx("meter-fill", `meter-${tone}`)} style={{ width: `${safe}%` }} /></div>
      </div>
    </div>
  );
}

function MiniMetric({ icon, label, value, tone, clickable, onClick }: { icon: JSX.Element; label: string; value: string; tone?: "ok" | "warn" | "bad"; clickable?: boolean; onClick?: () => void }) {
  const toneClass = tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : tone === "ok" ? "text-ok" : "";
  return (
    <div className={clsx("mini-metric", clickable && "mini-metric-clickable")} onClick={clickable ? onClick : undefined}>
      {clickable && <div className="mini-metric-hint" />}
      <div className="flex items-center gap-1 text-[10px] text-muted">{icon}{label}</div>
      <div className={clsx("truncate text-[11px] font-mono font-semibold mt-0.5", toneClass)}>{value}</div>
    </div>
  );
}
