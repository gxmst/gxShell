import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Pause, Play, X } from "lucide-react";
import { TransferHistory } from "../SftpPanel/TransferHistory";
import { DirectoryList } from "../SftpDualPanel/DirectoryList";
import { useLocalDirectory, useRemoteDirectory, type Entry } from "../SftpDualPanel/useDirectoryPane";
import { ToastStack } from "../ToastStack";
import { useToasts } from "../../hooks/useToasts";
import type { AppContextMenu } from "../../hooks/useTerminal";
import { handleFilePaneKey } from "../../utils/sftpEntries";
import { DownloadFileWithPolicy, UploadFileWithPolicy } from "../../../wailsjs/go/app/App";
import { useTransfers } from "../../hooks/useTransfers";
import { isWindowsPlatform } from "../../utils/clipboard";
import { formatFileSize } from "../../utils/format";
import { describeTransferConflicts, excludeTransferNames, findTransferConflicts, type TransferConflictDetail } from "../../utils/transferConflict";
import { runQueue } from "../../utils/transferQueue";
import { t } from "../../i18n";
import { FloatingCard } from "../FloatingCard/FloatingCard";
import { DialogHeader, ModalShell } from "./ModalShell";
import "../../styles/sftp-dual.css";

type TransferContext = {
  sessionId: string;
  localPath: string;
  remotePath: string;
};

type PendingConflict = {
  direction: "upload" | "download";
  context: TransferContext;
  files: Entry[];
  replaceable: string[];
  directories: string[];
  caseInsensitive: boolean;
  details: TransferConflictDetail[];
};

function formatConflictTime(value: unknown, locale: string): string {
  if (!value) return "—";
  const date = new Date(value as string | number | Date);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en", {
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function formatRate(value: number): string {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB/s`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB/s`;
  return `${Math.round(value)} B/s`;
}

function formatEta(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return minutes < 60 ? `${minutes}m ${rest}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const transferNameKey = (name: string, caseInsensitive: boolean) => (
  caseInsensitive ? name.toLowerCase() : name
);

export function TransferModal({ active, locale, initialLeft, initialTop, initialRemotePath = "/", onClose, onRemoteChange, setMenu, onOpenDocument }: {
  active?: { id: string; runtimeId?: string };
  locale: string;
  initialLeft?: number;
  initialTop?: number;
  initialRemotePath?: string;
  onClose: () => void;
  onRemoteChange?: () => void;
  setMenu?: (menu: AppContextMenu | null) => void;
  onOpenDocument?: (path: string) => void;
}) {
  const lang = locale;
  const activeSessionId = active?.id || "";
  const { notify, toasts, dismissToast, setToastsPaused } = useToasts({ attentionDurationMs: 9000 });
  const local = useLocalDirectory(notify);
  const remote = useRemoteDirectory(activeSessionId, notify, initialRemotePath);
  const localFiles = local.selectedEntries.filter(entry => !entry.isDir);
  const remoteFiles = remote.selectedEntries.filter(entry => !entry.isDir);
  const [conflict, setConflict] = useState<PendingConflict | null>(null);
  const { transfers, cancelTransfer, pauseTransfer, resumeTransfer } = useTransfers();
  const [running, setRunning] = useState(false);
  const owner = useRef<TransferContext>();
  const ready = local.ready && remote.ready && !running;

  useEffect(() => {
    setConflict(null);
  }, [activeSessionId, local.path, remote.path, local.ready, remote.ready]);
  useEffect(() => {
    setRunning(false);
    owner.current = undefined;
  }, [activeSessionId]);

  const refreshRemote = () => {
    remote.refresh();
    onRemoteChange?.();
  };

  // Pin the reviewed paths and overwrite choices to this batch. A later folder
  // change may affect what we refresh, never where we put a queued file.
  const runTransfer = async (direction: PendingConflict["direction"], files: Entry[], context: TransferContext,
    overwriteNames: readonly string[], caseInsensitive: boolean, skipped = 0) => {
    if (owner.current || !ready || !files.length || activeSessionId !== context.sessionId
      || local.path !== context.localPath || remote.path !== context.remotePath) return;
    owner.current = context;
    setRunning(true);
    const upload = direction === "upload";
    const destination = (upload ? context.remotePath : context.localPath).replace(/\/$/, "");
    const overwriteSet = new Set(overwriteNames.map(name => transferNameKey(name, caseInsensitive)));
    const signal = { get cancelled() { return owner.current !== context; } };
    try {
      const results = await runQueue(files, file => {
        const target = destination + "/" + file.name;
        const replace = overwriteSet.has(transferNameKey(file.name, caseInsensitive));
        return upload ? UploadFileWithPolicy(context.sessionId, file.path, target, replace)
          : DownloadFileWithPolicy(context.sessionId, file.path, target, replace);
      }, { signal });
      if (signal.cancelled) return;
      const failures = results.filter(result => result.error !== undefined);
      if (failures.length) notify(t(lang, "sftpBatchResult", {
        succeeded: String(results.length - failures.length), failed: String(failures.length), skipped: String(skipped),
      }), "error");
      if (results.length > failures.length) {
        if (upload) refreshRemote();
        else local.refresh();
      }
    } finally {
      if (owner.current === context) {
        owner.current = undefined;
        setRunning(false);
      }
    }
  };

  const startTransfer = (direction: PendingConflict["direction"]) => {
    if (!ready || conflict) return;
    const upload = direction === "upload";
    const files = upload ? localFiles : remoteFiles;
    if (!files.length) return;
    const destination = upload ? remote.files : local.files;
    const caseInsensitive = !upload && isWindowsPlatform();
    const context = { sessionId: activeSessionId, localPath: local.path, remotePath: remote.path };
    const { replaceable, directories } = findTransferConflicts(files, destination, caseInsensitive);
    if (replaceable.length || directories.length) {
      setConflict({ direction, context, files, replaceable, directories, caseInsensitive,
        details: describeTransferConflicts(files, destination, caseInsensitive) });
    } else void runTransfer(direction, files, context, [], caseInsensitive);
  };

  const resolveConflict = (mode: "overwrite" | "skip") => {
    if (!conflict) return;
    setConflict(null);
    const { direction, replaceable, directories, caseInsensitive, files, context } = conflict;
    const excluded = mode === "overwrite" ? directories : [...replaceable, ...directories];
    const remaining = excludeTransferNames(files, excluded, caseInsensitive);
    void runTransfer(direction, remaining, context, mode === "overwrite" ? replaceable : [], caseInsensitive, files.length - remaining.length);
  };

  // The collision prompt. Three outcomes rather than the usual two, so this
  // does not reuse ConfirmDialog: cancel keeps the selection untouched, skip
  // transfers only non-clashing files, and overwrite still rejects folders.
  const conflictDialog = conflict && (
    <ModalShell onClose={() => setConflict(null)} compact ariaLabel={t(lang, "overwriteTitle")}>
      <DialogHeader icon={<AlertTriangle size={15} />} title={t(lang, "overwriteTitle")} />
      <div className="transfer-conflict-direction">
        {conflict.direction === "upload" ? t(lang, "transferConflictUpload") : t(lang, "transferConflictDownload")}
      </div>
      {conflict.details.length > 0 && (
        <div className="transfer-conflict-list">
          {conflict.details.map((detail) => (
            <div key={detail.name} className="transfer-conflict-row">
              <span className="transfer-conflict-name" title={detail.name}>{detail.name}</span>
              <span>
                {detail.source.isDir ? t(lang, "folder") : t(lang, "file")}
                {" → "}
                {detail.destination.isDir ? t(lang, "folder") : t(lang, "file")}
              </span>
              <span>{formatFileSize(detail.source.size || 0)} → {formatFileSize(detail.destination.size || 0)}</span>
              <span>{formatConflictTime(detail.source.modTime, lang)} → {formatConflictTime(detail.destination.modTime, lang)}</span>
            </div>
          ))}
        </div>
      )}
      {conflict.replaceable.length > 0 && (
        <div className="dialog-body-copy">
          {t(lang, "overwriteBody", { names: conflict.replaceable.join(", ") })}
        </div>
      )}
      {conflict.directories.length > 0 && (
        <div className="dialog-body-copy">
          {t(lang, "overwriteDirectoryBody", { names: conflict.directories.join(", ") })}
        </div>
      )}
      <div className="dialog-footer">
        <button className="btn-secondary" onClick={() => setConflict(null)}>{t(lang, "cancel")}</button>
        <button className="btn-secondary" onClick={() => resolveConflict("skip")}>{t(lang, "overwriteSkipAll")}</button>
        {conflict.replaceable.length > 0 && (
          <button className="btn-danger" onClick={() => resolveConflict("overwrite")}>{t(lang, "overwriteAll")}</button>
        )}
      </div>
    </ModalShell>
  );

  const activeTransfers = Object.entries(transfers).filter(([, transfer]) => transfer.sessionId === activeSessionId);

  return (
    <FloatingCard locale={lang} center={initialLeft == null || initialTop == null} initialLeft={initialLeft} initialTop={initialTop} width={860} onClose={onClose}>
      <div className="transfer-modal-header">
        <span className="text-sm font-semibold">{t(lang, "transferTitle")}</span>
      </div>

      <div className="sftp-dual sftp-dual-standalone transfer-modal-body">
        <div className="sftp-dual-panel" onKeyDown={handleFilePaneKey}>
          <DirectoryList side="local" pane={local} lang={lang} standalone setMenu={setMenu} />
        </div>
        <div className="sftp-dual-actions">
          <button className="sftp-dual-transfer-btn" onClick={() => startTransfer("upload")} disabled={!ready || !localFiles.length}
            title={t(lang, "upload")} aria-label={t(lang, "upload")}><ArrowRight size={16} /></button>
          <button className="sftp-dual-transfer-btn" onClick={() => startTransfer("download")} disabled={!ready || !remoteFiles.length}
            title={t(lang, "download")} aria-label={t(lang, "download")}><ArrowLeft size={16} /></button>
        </div>
        <div className="sftp-dual-panel" onKeyDown={handleFilePaneKey}>
          <DirectoryList side="remote" pane={{ ...remote, refresh: refreshRemote }} lang={lang} standalone
            sessionId={activeSessionId} setMenu={setMenu} onOpenDocument={onOpenDocument} />
        </div>
      </div>
      <ToastStack toasts={toasts} onDismiss={dismissToast} onPauseChange={setToastsPaused} locale={lang} />

      {activeTransfers.length > 0 && (
        <div className="transfer-progress-section">
          <div className="transfer-progress-header">
            <span className="text-[10px] font-semibold" style={{ color: "var(--muted)" }}>{t(lang, "transferProgress")}</span>
            {activeTransfers.length > 0 && <span className="text-[10px] text-accent">{activeTransfers.length}</span>}
          </div>
          {activeTransfers.map(([key, tr]) => {
            const pct = tr.total > 0 ? Math.round((tr.done / tr.total) * 100) : 0;
            const name = tr.path.split(/[\\/]/).pop() || tr.path;
            return (
              <div key={key} className="transfer-progress-item">
                {tr.direction === "upload" ? <ArrowUp size={11} className="text-accent shrink-0" /> : <ArrowDown size={11} className="text-accent shrink-0" />}
                <span className="min-w-0 flex-1 truncate text-[10px]">{name}</span>
                <div className="transfer-progress-bar-wrap">
                  <div className="transfer-progress-bar" style={{ width: `${pct}%` }} />
                </div>
                {/* Without this, a resumed transfer looks like one that
                    inexplicably started at 40%. */}
                {tr.resumedAt ? <span className="text-[9px] text-ok shrink-0">{t(lang, "transferResumed")}</span> : null}
                {tr.speed && tr.speed > 0 ? <span className="text-[9px] text-muted shrink-0">{formatRate(tr.speed)}</span> : null}
                {tr.eta && tr.eta > 0 ? <span className="text-[9px] text-muted shrink-0">{formatEta(tr.eta)}</span> : null}
                <span className="text-[9px] text-muted shrink-0 w-8 text-right tabular-nums">{pct}%</span>
                <button className="mini-btn" onClick={() => void (tr.paused ? resumeTransfer(tr.jobId) : pauseTransfer(tr.jobId))} title={tr.paused ? t(lang, "resume") : t(lang, "pause")}>
                  {tr.paused ? <Play size={10} /> : <Pause size={10} />}
                </button>
                <button className="mini-btn" onClick={() => void cancelTransfer(tr.jobId)} title={t(lang, "cancel")}><X size={10} /></button>
              </div>
            );
          })}
        </div>
      )}
      {activeSessionId && <TransferHistory key={activeSessionId} sessionId={activeSessionId}
        runtimeId={active?.runtimeId} lang={lang} compact />}
      {conflictDialog}
    </FloatingCard>
  );
}
