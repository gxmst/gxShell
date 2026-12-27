import { Pause, Play, RotateCcw, Square, X } from "lucide-react";
import { t } from "../../i18n";
import type { TransferBatch } from "./useTransferQueue";

export function TransferBatchPanel({ batch, lang, canRetry, onPause, onStop, onRetry, onDismiss }: {
  batch: TransferBatch; lang: string; canRetry: boolean;
  onPause: () => void; onStop: () => void; onRetry: () => void; onDismiss: () => void;
}) {
  const status = batch.stopped ? "sftpBatchStopped" : batch.paused
    ? (batch.currentName ? "sftpBatchPausing" : "sftpBatchPaused")
    : batch.running ? "sftpBatchRunning" : "sftpBatchFinished";
  return <section className="sftp-batch" aria-label={t(lang, "sftpBatchTitle")}>
    <div className="sftp-batch-heading">
      <span role="status">{t(lang, status)} · {batch.completed} / {batch.total}</span>
      <div className="sftp-batch-controls">
        {batch.running ? <>
          <button className="mini-btn" disabled={batch.stopped} onClick={onPause}
            title={t(lang, batch.paused ? "sftpQueueResume" : "sftpQueuePause")}
            aria-label={t(lang, batch.paused ? "sftpQueueResume" : "sftpQueuePause")}>
            {batch.paused ? <Play size={14} /> : <Pause size={14} />}
          </button>
          <button className="mini-btn" disabled={batch.stopped} onClick={onStop}
            title={t(lang, "sftpStopPending")} aria-label={t(lang, "sftpStopPending")}><Square size={13} /></button>
        </> : <>
          {batch.failures.some(failure => !failure.requiresReview) && <button className="sftp-batch-retry" disabled={!canRetry} onClick={onRetry}
            title={!canRetry ? t(lang, "sftpBatchRetryLocation") : undefined}>
            <RotateCcw size={13} />{t(lang, "sftpRetryFailed")}
          </button>}
          <button className="mini-btn" onClick={onDismiss} title={t(lang, "close")} aria-label={t(lang, "close")}><X size={14} /></button>
        </>}
      </div>
    </div>
    <div className="sftp-batch-path" title={batch.source + " → " + batch.destination}>{batch.source} → {batch.destination}</div>
    {batch.currentName && <div className="sftp-batch-current">{batch.currentName}</div>}
    {batch.stopped && batch.pendingFiles.length > 0 && <details className="sftp-batch-failures">
      <summary>{t(lang, "sftpBatchPending", { count: String(batch.pendingFiles.length) })}</summary>
      <ul>{batch.pendingFiles.map((name, index) => <li key={name + index}><strong>{name}</strong></li>)}</ul>
    </details>}
    <div className="xfer-center-track" role="progressbar" aria-label={t(lang, "sftpBatchTitle")}
      aria-valuemin={0} aria-valuemax={batch.total} aria-valuenow={batch.completed}>
      <div className="xfer-center-fill" style={{ width: (100 * batch.completed / batch.total) + "%" }} />
    </div>
    <div className="sftp-batch-result">{t(lang, "sftpBatchResult", {
      succeeded: String(batch.succeeded), failed: String(batch.failures.length), skipped: String(batch.skipped),
    })}</div>
    {batch.failures.length > 0 && <details className="sftp-batch-failures">
      <summary>{t(lang, "sftpBatchFailures", { count: String(batch.failures.length) })}</summary>
      <ul>{batch.failures.map((failure, index) => <li key={failure.file.path + ":" + index}>
        <strong>{failure.file.name}</strong><span>{failure.error}</span>
      </li>)}</ul>
    </details>}
  </section>;
}
