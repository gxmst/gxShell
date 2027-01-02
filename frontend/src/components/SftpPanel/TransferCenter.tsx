import { ArrowDownToLine, ArrowUpFromLine, Columns2, Download, ExternalLink, FolderOpen, Pause, Play, Upload, X } from "lucide-react";
import { useState } from "react";
import { useTransfers } from "../../hooks/useTransfers";
import { t } from "../../i18n";
import { formatBytes, formatFileSize } from "../../utils/format";
import { FloatingCard } from "../FloatingCard/FloatingCard";
import { TransferHistory } from "./TransferHistory";
import { ConfirmDialog } from "../modals/ConfirmDialog";
import { inTransferScope } from "../../utils/transferScope";
import "../../styles/sftp.css";

function formatEta(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (minutes < 60) return `${minutes}m ${rest}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export function TransferCenter(props: {
  locale: string;
  sessionId?: string;
  runtimeId?: string;
  initialLeft?: number;
  initialTop?: number;
  onOpenWindow?: () => void;
  onOpenFiles?: () => void;
  onError?: (message: string) => void;
  onOpenExplorer?: () => void;
  onUpload?: () => void;
} & ({ standalone: true } | { standalone?: false; onClose: () => void })) {
  const lang = props.locale;
  const { transfers, activeCount, speedLimit, setSpeedLimit, cancelTransfer, pauseTransfer, resumeTransfer } = useTransfers();
  const [busy, setBusy] = useState(false);
  const [cancelJobs, setCancelJobs] = useState<string[] | null>(null);

  const active = Object.entries(transfers).filter(([, tr]) => !props.sessionId || inTransferScope(tr, props.sessionId, props.runtimeId));
  const visibleActiveCount = props.sessionId ? active.length : activeCount;

  const control = async (operation: Promise<boolean>) => {
    if (!await operation) props.onError?.(t(lang, "transferActionFailed"));
  };
  const controlAll = async (operation: (id: string) => Promise<boolean>, ids: string[]) => {
    setBusy(true);
    try {
      const results = await Promise.all(ids.map(operation));
      if (results.some(ok => !ok)) props.onError?.(t(lang, "transferActionFailed"));
    } finally { setBusy(false); }
  };
  const speedOptions = [0, 256 * 1024, 1024 * 1024, 5 * 1024 * 1024, 10 * 1024 * 1024, 25 * 1024 * 1024, 50 * 1024 * 1024];
  if (!speedOptions.includes(speedLimit)) speedOptions.push(speedLimit);
  const content = (
      <div className={props.standalone ? "xfer-center xfer-center-standalone" : "xfer-center"}>
        <div className="xfer-center-header">
          <div>
            <div className="xfer-center-title">{t(lang, "transferManager")}</div>
            <div className="xfer-center-sub">
              {visibleActiveCount > 0
                ? t(lang, "transferActiveCount", { n: String(visibleActiveCount) })
                : t(lang, "noActiveTransfer")}
            </div>
          </div>
          {props.onOpenWindow && <button className="mini-btn" title={t(lang, "detachTerminal")} onClick={props.onOpenWindow}><ExternalLink size={14}/></button>}
        </div>

        <div className="xfer-center-actions">
          {props.onUpload && <button className="btn-secondary xfer-action" onClick={props.onUpload}>
            <Upload size={13} /> {t(lang, "upload")}
          </button>}
          {props.onOpenExplorer && <button className="btn-secondary xfer-action" onClick={props.onOpenExplorer}>
            <Columns2 size={13} /> {t(lang, "dualPaneTransfer")}
          </button>}
          {props.onOpenFiles && <button className="btn-secondary xfer-action" onClick={props.onOpenFiles}><FolderOpen size={13}/> {t(lang, "remoteFiles")}</button>}
        </div>

        <label className="xfer-speed-limit" title={t(lang, "transferSpeedLimitHint")}>
          <span>{t(lang, "transferSpeedLimit")}</span>
          <select value={speedLimit} disabled={busy} onChange={async event => {
            setBusy(true);
            try { await control(setSpeedLimit(Number(event.target.value))); }
            finally { setBusy(false); }
          }}>
            {speedOptions.sort((a, b) => a - b).map(value => <option key={value} value={value}>
              {value === 0 ? t(lang, "transferUnlimited") : value < 1024 * 1024 ? (value / 1024) + " KiB/s" : (value / (1024 * 1024)) + " MiB/s"}
            </option>)}
          </select>
        </label>
        {active.length > 1 && <div className="xfer-bulk-actions">
          <button disabled={busy || active.every(([, tr]) => tr.paused)} onClick={() => void controlAll(pauseTransfer, active.filter(([, tr]) => !tr.paused).map(([id]) => id))}>
            <Pause size={13} />{t(lang, "transferPauseAll")}
          </button>
          <button disabled={busy || active.every(([, tr]) => !tr.paused)} onClick={() => void controlAll(resumeTransfer, active.filter(([, tr]) => tr.paused).map(([id]) => id))}>
            <Play size={13} />{t(lang, "transferResumeAll")}
          </button>
          <button disabled={busy} onClick={() => setCancelJobs(active.map(([id]) => id))}>
            <X size={13} />{t(lang, "transferCancelAll")}
          </button>
        </div>}

        <div className="xfer-center-section">
          <div className="xfer-center-section-title">{t(lang, "transferProgress")}</div>
          {active.length === 0 ? (
            <div className="xfer-center-empty">
              <Download size={18} className="opacity-50" />
              <span>{t(lang, "noActiveTransferHint")}</span>
            </div>
          ) : (
            <div className="xfer-center-list">
              {active.map(([key, tr]) => {
                const pct = tr.total > 0 ? Math.max(0, Math.min(100, Math.round((tr.done / tr.total) * 100))) : 0;
                const name = tr.path.split(/[\\/]/).pop() || tr.path;
                const isUp = tr.direction === "upload";
                const speed = !tr.paused && tr.speed && tr.speed > 0 ? formatBytes(tr.speed) : "—";
                const eta = !tr.paused && tr.eta && tr.eta > 0 ? formatEta(tr.eta) : "—";
                return (
                  <div key={key} className="xfer-center-item">
                    <div className="xfer-center-item-top">
                      {isUp
                        ? <ArrowUpFromLine size={13} className="text-warn shrink-0" />
                        : <ArrowDownToLine size={13} className="text-accent shrink-0" />}
                      <span className="xfer-center-item-name" title={tr.path}>{name}</span>
                      <span className="xfer-center-item-pct">{tr.total > 0 ? pct + "%" : "—"}</span>
                      <button
                        className="mini-btn"
                        disabled={busy}
                        onClick={() => void control(tr.paused ? resumeTransfer(tr.jobId) : pauseTransfer(tr.jobId))}
                        title={tr.paused ? t(lang, "resume") : t(lang, "pause")}
                        aria-label={tr.paused ? t(lang, "resume") : t(lang, "pause")}
                      >
                        {tr.paused ? <Play size={11} /> : <Pause size={11} />}
                      </button>
                      <button className="mini-btn" disabled={busy} onClick={() => void control(cancelTransfer(tr.jobId))} title={t(lang, "cancel")} aria-label={t(lang, "cancel")}>
                        <X size={11} />
                      </button>
                    </div>
                    <div className="xfer-center-track" role="progressbar" aria-label={name}
                      aria-valuemin={0} aria-valuemax={100} aria-valuenow={tr.total > 0 ? pct : undefined}>
                      <div
                        className={isUp ? "xfer-center-fill upload" : "xfer-center-fill"}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="xfer-center-item-meta">
                      <span>{formatFileSize(tr.done)} / {tr.total > 0 ? formatFileSize(tr.total) : "—"}</span>
                      <span>{speed}</span>
                      <span>{eta !== "—" ? `${eta} ${t(lang, "remaining")}` : "—"}</span>
                      {tr.paused && <span className="xfer-paused-label">{t(lang, "paused")}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <TransferHistory key={props.sessionId} sessionId={props.sessionId || ""} runtimeId={props.runtimeId}
          lang={lang} allowAll={!props.standalone} />
        {cancelJobs && <ConfirmDialog locale={lang} title={t(lang, "transferCancelAll")}
          body={t(lang, "transferCancelAllBody", { count: String(cancelJobs.length) })}
          confirmText={t(lang, "transferCancelAll")}
          onClose={() => setCancelJobs(null)} onConfirm={async () => {
            // Cancel only the jobs shown when the user opened the dialog.
            await controlAll(cancelTransfer, cancelJobs.filter(id => id in transfers));
            setCancelJobs(null);
          }} />}
      </div>
  );
  if (props.standalone) return content;
  return <FloatingCard locale={lang} center initialLeft={props.initialLeft} initialTop={props.initialTop} width={420} onClose={props.onClose}>{content}</FloatingCard>;
}
