import { useState } from "react";
import { ArrowDownUp, Download, RotateCcw, Upload, X } from "lucide-react";
import { t } from "../../i18n";
import { transferName, useTransfers, type Transfer } from "../../hooks/useTransfers";

function percent(transfer: Transfer) {
  return transfer.total > 0 ? Math.min(100, Math.round((transfer.done / transfer.total) * 100)) : 0;
}

// Keep frequent progress events local to the label and the open list.
export function TransferIndicator({ locale }: { locale: string }) {
  const { transfers, activeCount } = useTransfers();
  if (!activeCount) return null;
  const single = activeCount === 1 ? Object.values(transfers)[0] : null;
  const label = single ? transferName(single.path) : t(locale, "transferActiveCount", { n: String(activeCount) });
  return (
    <span className="transfer-indicator" title={label}>
      <ArrowDownUp size={13} />
      {single && single.total > 0 ? percent(single) + "%" : activeCount}
    </span>
  );
}

export function ProgressBar({ locale }: { locale: string }) {
  const { transfers, cancelTransfer } = useTransfers();
  const [failed, setFailed] = useState("");
  const items = Object.entries(transfers);
  if (!items.length) return null;

  return (
    <div className="transfer-progress-stack" role="group" aria-label={t(locale, "transferProgress")}>
      {transfers[failed] && <div className="text-bad text-xs" role="alert">{t(locale, "transferActionFailed")}</div>}
      {items.map(([key, tr]) => {
        const pct = percent(tr);
        const name = transferName(tr.path);
        const isUpload = tr.direction === "upload";
        return (
          <div key={key} className="transfer-progress-chip">
            <div className="transfer-progress-chip-main">
              {isUpload
                ? <Upload size={12} className="text-warn shrink-0" />
                : <Download size={12} className="text-accent shrink-0" />}
              <span className="transfer-progress-chip-name" title={tr.path}>{name}</span>
            </div>
            <div className="transfer-progress-chip-meta">
              <div className="transfer-progress-chip-track">
                <div
                  className={isUpload ? "transfer-progress-chip-fill upload" : "transfer-progress-chip-fill"}
                  style={{ width: `${pct}%` }}
                />
              </div>
              {/* A resumed transfer starts its bar part-filled; without a marker
                  that reads as a stalled transfer rather than a continued one. */}
              {tr.resumedAt ? <RotateCcw size={9} className="text-ok shrink-0" /> : null}
              <span className="transfer-progress-chip-pct">{tr.paused ? t(locale, "paused") : pct + "%"}</span>
              <button type="button" className="transfer-progress-chip-close" aria-label={t(locale, "cancel") + " " + name} title={t(locale, "cancel")}
                onClick={async () => {
                  setFailed("");
                  if (!await cancelTransfer(tr.jobId)) setFailed(tr.jobId);
                }}>
                <X size={10} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
