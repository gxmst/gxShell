import { useEffect, useMemo, useRef, useState } from "react";
import type { AppContextMenu } from "../../hooks/useTerminal";
import clsx from "clsx";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  FileCheck2,
  FolderPlus,
  GitCompareArrows,
  LoaderCircle,
  PackageOpen,
  Trash2,
} from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import {
  CompareSftpTextFiles,
  CreateRemoteDir,
  DeleteRemoteFile,
  type SftpTextDigests,
} from "../../../wailsjs/go/app/App";
import type { Tab, Toast } from "../../types";
import { formatFileSize } from "../../utils/format";
import { handleFilePaneKey } from "../../utils/sftpEntries";
import { computeSftpDiff } from "../../utils/sftpDiff";
import { t } from "../../i18n";
import { CompressRemoteDialog } from "../modals/CompressRemoteDialog";
import { ExtractRemoteDialog } from "../SftpPanel/ExtractRemoteDialog";
import { ConfirmDialog } from "../modals/ConfirmDialog";
import { TextInputDialog } from "../modals/TextInputDialog";
import { DialogHeader, ModalShell } from "../modals/ModalShell";
import { TransferBatchPanel } from "./TransferBatchPanel";
import { useLocalDirectory, type useRemoteDirectory } from "./useDirectoryPane";
import { DirectoryList } from "./DirectoryList";
import { joinRemotePath, useTransferQueue } from "./useTransferQueue";
import "../../styles/sftp-dual.css";

function conflictBody(
  direction: "upload" | "download",
  source: types.LocalFile | types.RemoteFile,
  destination: types.LocalFile | types.RemoteFile,
  lang: string,
) {
  const formatTime = (value: unknown) => {
    const date = new Date(value as string | number | Date);
    return Number.isFinite(date.getTime()) ? date.toLocaleString(lang === "zh-CN" ? "zh-CN" : "en") : "—";
  };
  const label = direction === "upload" ? t(lang, "transferConflictUpload") : t(lang, "transferConflictDownload");
  const kind = (entry: { isDir: boolean }) => (entry.isDir ? t(lang, "folder") : t(lang, "file"));
  return `${label}\n${source.name}\n${kind(source)} → ${kind(destination)}\n${formatFileSize(source.size)} → ${formatFileSize(destination.size)}\n${formatTime(source.modTime)} → ${formatTime(destination.modTime)}`;
}

const DRAG_MIME = "application/x-gxshell-sftp";
// Limit the number of simultaneous local and remote document reads.
const VERIFY_BATCH_SIZE = 3;

export function SftpDualPanel({
  active,
  remote,
  onOpenDocument,
  setMenu,
  locale,
  standalone = false,
  onNotify,
}: {
  active?: Tab;
  remote: ReturnType<typeof useRemoteDirectory>;
  onOpenDocument?: (path: string) => void;
  setMenu?: (menu: AppContextMenu | null) => void;
  locale?: string;
  standalone?: boolean;
  onNotify: (text: string, tone?: Toast["tone"]) => void;
}) {
  const lang = locale || "en";
  const activeSessionId = active?.id || "";
  const local = useLocalDirectory(onNotify);
  const [contentChecks, setContentChecks] = useState<ReadonlyMap<string, SftpTextDigests>>(new Map());
  const [checkingContents, setCheckingContents] = useState(false);
  const { run, conflict, resolveConflict, canTransfer: queueReady, batch, togglePause, stopPending,
    retryFailures, dismissBatch, canRetryFailures } = useTransferQueue(activeSessionId, local, remote, lang, onNotify, contentChecks);
  const canTransfer = queueReady && !checkingContents;
  const selectedLocalFiles = local.selectedEntries.filter(file => !file.isDir);
  const selectedRemoteFiles = remote.selectedEntries.filter(file => !file.isDir);
  const [newDirOpen, setNewDirOpen] = useState(false);
  const [compressOpen, setCompressOpen] = useState(false);
  const [extractTarget, setExtractTarget] = useState<types.RemoteFile | null>(null);
  const [diffEnabled, setDiffEnabled] = useState(false);
  const verification = useRef(0);
  const [deleteTargets, setDeleteTargets] = useState<types.RemoteFile[] | null>(null);
  const [dragOrigin, setDragOrigin] = useState<"local" | "remote" | null>(null);
  const [dropTarget, setDropTarget] = useState<"local" | "remote" | null>(null);
  useEffect(() => {
    setNewDirOpen(false);
    setCompressOpen(false);
    setDeleteTargets(null);
  }, [activeSessionId, remote.path, remote.ready]);
  useEffect(() => {
    verification.current++;
    setContentChecks(new Map());
    setCheckingContents(false);
  }, [activeSessionId, local.path, remote.path, local.files, remote.files, diffEnabled]);
  // A refresh after a partial merge must keep the failure details visible.
  useEffect(() => { setExtractTarget(null); }, [activeSessionId, remote.path]);

  const diffResult = useMemo(() => {
    if (!diffEnabled || !local.ready || !remote.ready) return null;
    const matches = new Map<string, boolean>();
    for (const [name, digest] of contentChecks) matches.set(name, digest.local === digest.remote);
    return computeSftpDiff(local.files, remote.files, matches);
  }, [diffEnabled, local.ready, local.files, remote.ready, remote.files, contentChecks]);
  const localChanges = useMemo(() => diffResult
    ? local.visible.filter(file => diffResult.changedLocalNames.has(file.name)).map(file => file.path) : [],
  [diffResult, local.visible]);
  const remoteChanges = useMemo(() => diffResult
    ? remote.visible.filter(file => diffResult.changedRemoteNames.has(file.name)).map(file => file.path) : [],
  [diffResult, remote.visible]);

  const checkDirectoryContents = async () => {
    if (checkingContents || !diffResult?.hasSameSizeFiles) return;
    const remoteByName = new Map(remote.files.map(file => [file.name, file]));
    const candidates = local.files.filter(file => {
      const counterpart = remoteByName.get(file.name);
      return !file.isDir && !!counterpart && !counterpart.isDir && file.size === counterpart.size;
    });
    const revision = ++verification.current;
    const current = () => revision === verification.current && local.isCurrent() && remote.isCurrent();
    const checked = new Map<string, SftpTextDigests>();
    setCheckingContents(true);
    try {
      for (let start = 0; start < candidates.length; start += VERIFY_BATCH_SIZE) {
        const batch = candidates.slice(start, start + VERIFY_BATCH_SIZE);
        const results = await Promise.allSettled(batch.map(file =>
          CompareSftpTextFiles(activeSessionId, local.path, remote.path, file.name, file.size)));
        if (!current()) return;
        results.forEach((result, index) => {
          if (result.status === "fulfilled") checked.set(batch[index].name, result.value);
        });
      }
      // A failed recheck must not keep a previous match for the same name.
      setContentChecks(checked);
      const unavailable = candidates.length - checked.size;
      onNotify(t(lang, "sftpVerifyResult", { checked: String(checked.size), unavailable: String(unavailable) }), unavailable ? "warning" : "info");
    } catch (error) {
      if (current()) onNotify(String(error), "error");
    } finally {
      if (revision === verification.current) setCheckingContents(false);
    }
  };
  const isExtractable = (name: string) => /\.(tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|tar|zip)$/i.test(name);
  const selectedArchive = remote.selectedEntries.length === 1 && !remote.selectedEntries[0].isDir && isExtractable(remote.selectedEntries[0].name)
    ? remote.selectedEntries[0]
    : null;

  const handleCreateRemoteDir = async (name: string) => {
    if (!active || !remote.ready) return;
    await CreateRemoteDir(active.id, joinRemotePath(remote.path, name));
    if (!remote.isCurrent()) return;
    setNewDirOpen(false);
    onNotify(t(lang, "sftpFolderCreated"), "success");
    remote.refresh();
  };

  const handleDeleteRemote = async (targets: types.RemoteFile[]) => {
    if (!active || !remote.ready || targets.length === 0) return;
    setDeleteTargets(null);
    let deleted = 0;
    try {
      for (const item of targets) {
        await DeleteRemoteFile(active.id, item.path);
        if (!remote.isCurrent()) return;
        deleted += 1;
      }
      onNotify(
        deleted === 1 ? t(lang, "sftpDeleted") : t(lang, "sftpDeletedCount", { count: String(deleted) }),
        "success",
      );
      remote.refresh();
    } catch (err) {
      onNotify(String(err), "error");
      if (deleted > 0) remote.refresh();
    }
  };

  const startDrag = (pane: "local" | "remote", entry: types.LocalFile | types.RemoteFile, event: React.DragEvent) => {
    if (!canTransfer || entry.isDir) {
      event.preventDefault();
      return;
    }
    const selected = pane === "local" ? local.selected : remote.selected;
    const paths = selected.has(entry.path)
      ? Array.from(selected)
      : [entry.path];
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(DRAG_MIME, JSON.stringify({ pane, paths }));
    setDragOrigin(pane);
  };

  const handleDragOverPane = (targetPane: "local" | "remote", event: React.DragEvent) => {
    if (!dragOrigin || dragOrigin === targetPane) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (dropTarget !== targetPane) setDropTarget(targetPane);
  };

  const handleDropOnPane = (targetPane: "local" | "remote", event: React.DragEvent) => {
    event.preventDefault();
    setDropTarget(null);
    setDragOrigin(null);
    const raw = event.dataTransfer.getData(DRAG_MIME);
    if (!canTransfer || !raw) return;
    try {
      const payload = JSON.parse(raw) as { pane: "local" | "remote"; paths: string[] };
      if (payload.pane === targetPane || !Array.isArray(payload.paths)) return;
      const wanted = new Set(payload.paths);
      if (payload.pane === "local" && targetPane === "remote") {
        const files = local.visible.filter((f) => wanted.has(f.path) && !f.isDir);
        void run("upload", files);
      } else if (payload.pane === "remote" && targetPane === "local") {
        const files = remote.visible.filter((f) => wanted.has(f.path) && !f.isDir);
        void run("download", files);
      }
    } catch {
      /* ignore malformed drag data */
    }
  };

  if (!active) return <div className="empty compact">{t(lang, "connectFirstSftp")}</div>;

  return (
    <div className="sftp-dual-workspace">
    <div
      className={clsx("sftp-dual", standalone && "sftp-dual-standalone")}
      onDragEnd={() => {
        setDragOrigin(null);
        setDropTarget(null);
      }}
    >
      {/* Local pane */}
      <div
        className={clsx("sftp-dual-panel", dropTarget === "local" && "sftp-dual-panel-drop")}
        onKeyDown={handleFilePaneKey}
        onDragOver={(e) => handleDragOverPane("local", e)}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dropTarget === "local") setDropTarget(null);
        }}
        onDrop={(e) => handleDropOnPane("local", e)}
      >
        <DirectoryList side="local" pane={local} standalone={standalone} lang={lang} changes={localChanges}
          setMenu={setMenu} dropping={dropTarget === "local"} diffMap={diffResult?.local} onDrag={startDrag} />
      </div>

      {/* Center transfer controls */}
      <div className="sftp-dual-actions">
        <button
          type="button"
          className={clsx("sftp-dual-transfer-btn", diffEnabled && "sftp-dual-diff-active")}
          onClick={() => setDiffEnabled(!diffEnabled)}
          title={t(lang, "sftpCompareDirs")}
          aria-label={t(lang, "sftpCompareDirs")}
          aria-pressed={diffEnabled}
        >
          <GitCompareArrows size={12} />
        </button>
        {diffEnabled && <button type="button" className="sftp-dual-transfer-btn"
          onClick={() => void checkDirectoryContents()} disabled={!canTransfer || !diffResult?.hasSameSizeFiles}
          aria-busy={checkingContents}
          title={t(lang, "sftpVerifyContents")} aria-label={t(lang, "sftpVerifyContents")}>
          {checkingContents ? <LoaderCircle className="sftp-spin" size={14} /> : <FileCheck2 size={14} />}
        </button>}
        <button
          type="button"
          className="sftp-dual-transfer-btn"
          onClick={() => void run("upload", selectedLocalFiles)}
          disabled={!canTransfer || selectedLocalFiles.length === 0}
          title={t(lang, "upload")}
          aria-label={t(lang, "upload")}
        >
          <ArrowRight size={15} />
          {selectedLocalFiles.length > 1 && <span className="sftp-dual-transfer-badge">{selectedLocalFiles.length}</span>}
        </button>
        <button
          type="button"
          className="sftp-dual-transfer-btn"
          onClick={() => void run("download", selectedRemoteFiles)}
          disabled={!canTransfer || selectedRemoteFiles.length === 0}
          title={t(lang, "download")}
          aria-label={t(lang, "download")}
        >
          <ArrowLeft size={15} />
          {selectedRemoteFiles.length > 1 && <span className="sftp-dual-transfer-badge">{selectedRemoteFiles.length}</span>}
        </button>
      </div>

      {/* Remote pane */}
      <div
        className={clsx("sftp-dual-panel", dropTarget === "remote" && "sftp-dual-panel-drop")}
        onKeyDown={handleFilePaneKey}
        onDragOver={(e) => handleDragOverPane("remote", e)}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dropTarget === "remote") setDropTarget(null);
        }}
        onDrop={(e) => handleDropOnPane("remote", e)}
      >
        <DirectoryList side="remote" pane={remote} standalone={standalone} lang={lang} changes={remoteChanges}
          sessionId={activeSessionId} setMenu={setMenu} onOpenDocument={onOpenDocument}
          dropping={dropTarget === "remote"} diffMap={diffResult?.remote} onDrag={startDrag}>
          <button
            type="button"
            className="sftp-dual-icon-btn"
            disabled={!remote.ready || remote.selectedEntries.length === 0}
            onClick={() => setCompressOpen(true)}
            title={t(lang, "sftpCompressAction")}
            aria-label={t(lang, "sftpCompressAction")}
          >
            <Archive size={11} />
          </button>
          <button
            type="button"
            className="sftp-dual-icon-btn"
            disabled={!remote.ready || !selectedArchive}
            onClick={() => { if (selectedArchive) setExtractTarget(selectedArchive); }}
            title={t(lang, "sftpExtractAction")}
            aria-label={t(lang, "sftpExtractAction")}
          >
            <PackageOpen size={11} />
          </button>
          <button
            type="button"
            className="sftp-dual-icon-btn"
            disabled={!remote.ready}
            onClick={() => setNewDirOpen(true)}
            title={t(lang, "newFolder")}
            aria-label={t(lang, "newFolder")}
          >
            <FolderPlus size={11} />
          </button>
          <button
            type="button"
            className="sftp-dual-icon-btn text-bad"
            disabled={!remote.ready || remote.selectedEntries.length === 0}
            onClick={() => setDeleteTargets(remote.selectedEntries)}
            title={t(lang, "delete")}
            aria-label={t(lang, "delete")}
          >
            <Trash2 size={11} />
          </button>
        </DirectoryList>
      </div>

      {conflict && (
        <ModalShell compact onClose={stopPending} ariaLabel={t(lang, "overwriteTitle")}>
          <DialogHeader title={t(lang, "overwriteTitle")} />
          <div className="dialog-body-copy">{conflictBody(conflict.direction, conflict.file, conflict.destination, lang)}</div>
          <div className="dialog-footer">
            <button className="btn-secondary" onClick={stopPending}>{t(lang, "sftpStopPending")}</button>
            <button className="btn-secondary" onClick={() => resolveConflict(false)}>{t(lang, "sftpSkipFile")}</button>
            <button className="btn-danger" onClick={() => resolveConflict(true)}>{t(lang, "overwriteConfirm")}</button>
          </div>
        </ModalShell>
      )}

      {newDirOpen && (
        <TextInputDialog
          title={t(lang, "newFolder")}
          label={t(lang, "folderName")}
          confirmText={t(lang, "sftpCreate")}
          locale={lang}
          onSubmit={handleCreateRemoteDir}
          onClose={() => setNewDirOpen(false)}
        />
      )}

      {compressOpen && remote.ready && (
        <CompressRemoteDialog
          locale={lang}
          sessionId={activeSessionId}
          directory={remote.path}
          names={remote.selectedEntries.map(item => item.name)}
          onNotify={onNotify}
          onRefresh={remote.refresh}
          onClose={() => setCompressOpen(false)}
        />
      )}

      {extractTarget && remote.path && (
        <ExtractRemoteDialog
          key={JSON.stringify([activeSessionId, remote.path, extractTarget.path])}
          locale={lang}
          sessionId={activeSessionId}
          archive={extractTarget}
          onClose={() => setExtractTarget(null)}
          onNotify={onNotify}
          onRefresh={remote.refresh}
        />
      )}

      {deleteTargets && (
        <ConfirmDialog
          locale={lang}
          title={t(lang, "delete")}
          body={
            deleteTargets.length === 1
              ? `${deleteTargets[0].name} (${deleteTargets[0].path})`
              : t(lang, "sftpDeleteSelectedConfirm", { count: String(deleteTargets.length) })
          }
          confirmText={t(lang, "delete")}
          onClose={() => setDeleteTargets(null)}
          onConfirm={() => void handleDeleteRemote(deleteTargets)}
        />
      )}
    </div>
    {batch && <TransferBatchPanel batch={batch} lang={lang} canRetry={canRetryFailures}
      onPause={togglePause} onStop={stopPending} onRetry={retryFailures} onDismiss={dismissBatch} />}
    </div>
  );
}
