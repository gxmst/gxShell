import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { Activity, FolderOpen, TerminalSquare } from "lucide-react";
import { GetLatestMetrics } from "../../../wailsjs/go/app/App";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import type { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { tabLabel } from "../../utils/sessionIdentity";
import { probeLatency } from "../../utils/format";
import { isValidOsType } from "../../utils/serverOs";
import { ServerOsIcon } from "../common/ServerOsIcon";
import { t } from "../../i18n";
import "../../styles/monitor.css";

function barTone(pct: number): string {
  if (pct >= 90) return "fleet-bar-bad";
  if (pct >= 75) return "fleet-bar-warn";
  return "fleet-bar-ok";
}

function clampPct(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function FleetOverview({
  tabs,
  activeTabId,
  locale,
  onFocusTab,
  onOpenSftp,
  onOpenMonitor,
}: {
  tabs: Tab[];
  activeTabId?: string;
  locale: string;
  onFocusTab?: (id: string) => void;
  onOpenSftp?: (tab: Tab) => void;
  onOpenMonitor?: (tab: Tab) => void;
}) {
  const [metricsById, setMetricsById] = useState<Record<string, types.Metrics>>({});
  const sessionKey = useMemo(() => tabs.map((tab) => tab.id).sort().join("|"), [tabs]);
  const sessionIds = useMemo(() => new Set(tabs.map((tab) => tab.id)), [tabs]);

  useEffect(() => {
    let live = true;
    const ids = sessionKey ? sessionKey.split("|") : [];
    for (const id of ids) {
      GetLatestMetrics(id)
        .then((metrics) => {
          if (!live || !metrics || !metrics.sessionId) return;
          setMetricsById((prev) => ({ ...prev, [id]: metrics }));
        })
        .catch(() => {});
    }
    let off: (() => void) | undefined;
    try {
      off = EventsOn("monitor:update", (metrics?: types.Metrics) => {
        if (!live || !metrics?.sessionId || !sessionIds.has(metrics.sessionId)) return;
        setMetricsById((prev) => ({ ...prev, [metrics.sessionId]: metrics }));
      });
    } catch {
      /* runtime absent in tests */
    }
    return () => {
      live = false;
      off?.();
    };
  }, [sessionKey, sessionIds]);

  return (
    <div className="fleet-list" role="list" aria-label={t(locale, "fleetOverview")}>
      {tabs.map((tab) => {
        const metrics = metricsById[tab.id];
        const cpu = clampPct(metrics?.cpuPercent);
        const mem = clampPct(metrics?.memoryPercent);
        const disk = clampPct(metrics?.diskPercent);
        const probe = metrics?.probeHistory?.at(-1);
        const os = isValidOsType(metrics?.os) ? metrics.os : "server";
        const hasMetrics = Boolean(metrics && (metrics.updatedAt || metrics.cpuPercent || metrics.memoryTotalMb || metrics.diskTotal));
        return (
          <div
            key={tab.id}
            role="listitem"
            className={clsx("fleet-card", tab.id === activeTabId && "fleet-card-active")}
          >
            <div className="fleet-card-head">
              <button
                type="button"
                className="fleet-card-title"
                onClick={() => onFocusTab?.(tab.id)}
                title={t(locale, "fleetFocusTab")}
              >
                <span className="fleet-card-os-icon" data-os={os}><ServerOsIcon os={os} size={13} /></span>
                <span className="status-dot connected" />
                <span className="truncate">{tabLabel(tab)}</span>
              </button>
              {probe?.state === "reply" && (
                <span className="fleet-card-latency">{probeLatency(probe.rttMs)}</span>
              )}
              <div className="fleet-card-actions">
                {onFocusTab && (
                  <button type="button" className="mini-btn" onClick={() => onFocusTab(tab.id)} title={t(locale, "fleetFocusTab")} aria-label={`${t(locale, "fleetFocusTab")} ${tabLabel(tab)}`}>
                    <TerminalSquare size={11} />
                  </button>
                )}
                {onOpenSftp && (
                  <button type="button" className="mini-btn" onClick={() => onOpenSftp(tab)} title={t(locale, "fleetOpenSftp")} aria-label={`${t(locale, "fleetOpenSftp")} ${tabLabel(tab)}`}>
                    <FolderOpen size={11} />
                  </button>
                )}
                {onOpenMonitor && (
                  <button type="button" className="mini-btn" onClick={() => onOpenMonitor(tab)} title={t(locale, "fleetOpenMonitor")} aria-label={`${t(locale, "fleetOpenMonitor")} ${tabLabel(tab)}`}>
                    <Activity size={11} />
                  </button>
                )}
              </div>
            </div>
            {hasMetrics ? (
              <div className="fleet-metrics">
                <div className="fleet-metric-item">
                  <span>CPU</span>
                  <div className="fleet-bar-track"><div className={clsx("fleet-bar-fill", barTone(cpu))} style={{ width: `${cpu}%` }} /></div>
                  <strong>{cpu}%</strong>
                </div>
                <div className="fleet-metric-item">
                  <span>MEM</span>
                  <div className="fleet-bar-track"><div className={clsx("fleet-bar-fill", barTone(mem))} style={{ width: `${mem}%` }} /></div>
                  <strong>{mem}%</strong>
                </div>
                <div className="fleet-metric-item">
                  <span>DSK</span>
                  <div className="fleet-bar-track"><div className={clsx("fleet-bar-fill", barTone(disk))} style={{ width: `${disk}%` }} /></div>
                  <strong>{disk}%</strong>
                </div>
              </div>
            ) : (
              <div className="fleet-waiting">{t(locale, "fleetWaitingMetrics")}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
