import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Link2, Pencil } from "lucide-react";
import { DirectoryError, FileIcon, FileName } from "../FileEntry";
import { DirectoryControls } from "./DirectoryControls";
import { RenameRemoteDialog } from "../SftpPanel/RenameRemoteDialog";
import type { AppContextMenu } from "../../hooks/useTerminal";
import { copyPathItem, remoteEntryTitle } from "../../utils/sftpEntries";
import { parentRemotePath } from "../../utils/shellQuote";
import { isSupportedDocumentPath } from "../../utils/textFiles";
import { t } from "../../i18n";
import { formatFileSize } from "../../utils/format";
import { isImeComposing } from "../../utils/ime";
import { moveListCursor } from "../../utils/tabNavigation";
import type { SftpDiffStatus } from "../../utils/sftpDiff";
import type { Entry, useDirectoryPane } from "./useDirectoryPane";

function parentLocalPath(dir: string): string {
  const trimmed = dir.trim();
  if (!trimmed) return "";
  // Windows drive root, e.g. C:\ or C:/
  if (/^[A-Za-z]:[\\/]?$/.test(trimmed)) return trimmed.slice(0, 2) + "\\";
  if (trimmed === "/") return "/";
  const sep = trimmed.includes("\\") ? "\\" : "/";
  const withoutTrailing = trimmed.replace(/[\\/]+$/, "");
  const lastSep = Math.max(withoutTrailing.lastIndexOf("\\"), withoutTrailing.lastIndexOf("/"));
  if (lastSep < 0) return trimmed;
  const parent = withoutTrailing.slice(0, lastSep);
  if (/^[A-Za-z]:$/.test(parent)) return parent + "\\";
  return parent || sep;
}

const overscan = 6;

const diffLabels = {
  newer: "sftpDiffNewer",
  older: "sftpDiffOlder",
  diff: "sftpDiffChanged",
  metadataMatch: "sftpDiffMetadataMatch",
  unknown: "sftpDiffUnknown",
} as const;

export function DirectoryList<T extends Entry>({
  pane, side, lang, standalone, dropping, diffMap, onDrag, changes, sessionId, setMenu, onOpenDocument, children,
}: {
  pane: ReturnType<typeof useDirectoryPane<T>>;
  side: "local" | "remote";
  lang: string;
  standalone: boolean;
  dropping?: boolean;
  diffMap?: Map<string, SftpDiffStatus>;
  onDrag?: (side: "local" | "remote", entry: T, event: React.DragEvent) => void;
  changes?: string[];
  sessionId?: string;
  setMenu?: (menu: AppContextMenu | null) => void;
  onOpenDocument?: (path: string) => void;
  children?: React.ReactNode;
}) {
  const parent = side === "remote" ? parentRemotePath(pane.path) : parentLocalPath(pane.path);
  const [rename, setRename] = useState<T | null>(null);
  useLayoutEffect(() => setRename(null), [sessionId, pane.path]);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(360);
  const [focus, setFocus] = useState({ index: 0, path: "" });
  const rowHeight = standalone ? 27 : 25;
  const { visible, busy, filter } = pane;
  const cursor = useMemo(() => {
    if (!focus.path || visible[focus.index]?.path === focus.path) return focus.index;
    const found = visible.findIndex(file => file.path === focus.path);
    return found >= 0 ? found : Math.max(0, Math.min(focus.index, visible.length - 1));
  }, [focus, visible]);
  const pageSize = Math.max(1, Math.floor(height / rowHeight));
  const scrollTop = Math.min(top, Math.max(0, visible.length * rowHeight - height));
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(visible.length, first + pageSize + overscan * 2 + 2);

  useLayoutEffect(() => {
    const element = list.current!;
    const measure = () => setHeight(element.clientHeight || 360);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    list.current!.scrollTop = 0;
    setTop(0);
    setFocus({ index: 0, path: "" });
  }, [pane.path, filter, pane.sort]);

  const focusList = () => list.current?.focus({ preventScroll: true });
  const canOpen = (entry: T) => entry.isDir || (onOpenDocument && isSupportedDocumentPath(entry.name));
  const open = (entry: T) => {
    if (entry.isDir) void pane.load(entry.path);
    else if (isSupportedDocumentPath(entry.name)) onOpenDocument?.(entry.path);
  };
  const showMenu = (entry: T, index: number, x: number, y: number) => {
    if (!setMenu || !pane.ready) return;
    focusList();
    setFocus({ index, path: entry.path });
    if (!pane.selected.has(entry.path)) pane.selectPaths([entry.path]);
    const items: AppContextMenu["items"] = [];
    if (canOpen(entry)) items.push({ label: t(lang, entry.isDir ? "open" : "openDocument"), action: () => open(entry) });
    items.push(copyPathItem(entry.path, lang, pane.notify));
    if (sessionId) items.push({ label: t(lang, "renameFile"), action: () => setRename(entry) });
    setMenu({ x, y, items: items.map(item => ({ ...item, action: () => { if (pane.isCurrent()) item.action(); } })) });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event) || !pane.ready || event.altKey) return;
    if (event.key === "Backspace" && parent && parent !== pane.path) {
      event.preventDefault();
      void pane.load(parent);
      return;
    }
    if (!visible.length) return;
    const additive = event.ctrlKey || event.metaKey;
    if (additive && event.key.toLowerCase() === "a") {
      event.preventDefault();
      pane.toggleSelectAll();
      return;
    }
    const entry = visible[cursor];
    if (sessionId && event.key === "F2" && !additive && !event.shiftKey) {
      event.preventDefault();
      if (pane.selectedEntries.length === 1) setRename(pane.selectedEntries[0]);
      return;
    }
    if (setMenu && (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      showMenu(entry, cursor, rect.left + 28, rect.top + (cursor + 1) * rowHeight - event.currentTarget.scrollTop);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (event.key === "Enter" && canOpen(entry)) open(entry);
      else pane.select(entry, cursor, { ctrlKey: true, metaKey: false, shiftKey: event.shiftKey });
      return;
    }
    const next = moveListCursor(event.key, cursor, visible.length, pageSize);
    if (next === undefined) return;
    event.preventDefault();
    setFocus({ index: next, path: visible[next].path });
    if (!additive || event.shiftKey) pane.select(visible[next], next, event);
    const element = event.currentTarget;
    const y = next * rowHeight;
    if (y < element.scrollTop) element.scrollTop = y;
    if (y + rowHeight > element.scrollTop + height) element.scrollTop = y + rowHeight - height;
    setTop(element.scrollTop);
  };

  return <>
    <DirectoryControls pane={pane} side={side} lang={lang} parent={parent} changes={changes} focusList={focusList}>
      {sessionId && <button type="button" className="sftp-dual-icon-btn" title={t(lang, "renameFile") + " (F2)"}
        disabled={!pane.ready || pane.selectedEntries.length !== 1} aria-label={t(lang, "renameFile")}
        onClick={() => setRename(pane.selectedEntries[0])}><Pencil size={12} /></button>}
      {children}
    </DirectoryControls>
    {pane.error && <DirectoryError error={pane.error} cached={!!pane.files.length} locale={lang} retry={pane.retry} />}
    <div ref={list} className="sftp-dual-list" tabIndex={0} role="listbox"
      aria-label={t(lang, side)} aria-multiselectable="true" aria-busy={busy}
      aria-keyshortcuts={sessionId ? "F2 Shift+F10" : undefined}
      aria-activedescendant={!busy && cursor >= first && cursor < last ? `${id}-${cursor}` : undefined}
      onScroll={event => setTop(event.currentTarget.scrollTop)} onKeyDown={onKeyDown}>
      {dropping && <div className="sftp-dual-drop-banner">{t(lang, side === "local" ? "sftpDropToDownload" : "sftpDropToUpload")}</div>}
      {pane.error && !visible.length ? null : !visible.length ? (
        <div className="sftp-dual-loading">{t(lang, busy ? "loading" : filter ? "sftpEmptyFiltered" : "sftpEmptyDir")}</div>
      ) : (
        <div style={{ height: visible.length * rowHeight, paddingTop: first * rowHeight, boxSizing: "border-box" }}>
          {visible.slice(first, last).map((file, offset) => {
            const index = first + offset;
            const selected = pane.selected.has(file.path);
            const diffStatus = diffMap?.get(file.name);
            const diffLabel = diffStatus === "only"
              ? t(lang, side === "local" ? "sftpDiffLocalOnly" : "sftpDiffRemoteOnly")
              : diffStatus && diffStatus !== "same" ? t(lang, diffLabels[diffStatus]) : "";
            return (
              <div key={file.path} id={`${id}-${index}`} role="option" title={side === "remote" ? remoteEntryTitle(file) : file.name}
                aria-label={file.name} aria-description={[diffLabel, file.isDir ? t(lang, "folder") : formatFileSize(file.size)].filter(Boolean).join(" · ")}
                aria-selected={selected} aria-posinset={index + 1} aria-setsize={visible.length}
                className={clsx(
                  "sftp-dual-item",
                  selected && "sftp-dual-item-selected",
                  cursor === index && "sftp-dual-cursor",
                  diffStatus && diffStatus !== "same" && `sftp-diff-${diffStatus}`,
                  diffStatus === "same" && "sftp-diff-same",
                )}
                style={{ height: rowHeight }} draggable={!!onDrag && pane.ready && !file.isDir}
                onDragStart={event => onDrag?.(side, file, event)}
                onContextMenu={event => {
                  if (!setMenu) return;
                  event.preventDefault();
                  event.stopPropagation();
                  showMenu(file, index, event.clientX, event.clientY);
                }}
                onClick={event => {
                  if (busy) return;
                  setFocus({ index, path: file.path });
                  pane.select(file, index, event);
                }}
                onDoubleClick={() => { if (pane.ready) open(file); }}>
                <FileIcon name={file.name} directory={file.isDir} />
                {"isLink" in file && file.isLink && <Link2 size={11} className="text-muted shrink-0" />}
                <FileName name={file.name} directory={file.isDir} />
                {diffLabel && <span className={clsx("sftp-diff-badge", `sftp-diff-badge-${diffStatus}`)}>{diffLabel}</span>}
                <span className="sftp-dual-size">{!file.isDir && formatFileSize(file.size)}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
    {rename && sessionId && <RenameRemoteDialog file={rename} directory={pane.path} sessionId={sessionId} locale={lang}
      onClose={() => setRename(null)} onRenamed={() => {
        setRename(current => current === rename ? null : current);
        pane.refresh();
      }} />}
  </>;
}
