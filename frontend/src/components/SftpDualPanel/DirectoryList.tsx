import { useId, useLayoutEffect, useRef, useState } from "react";
import clsx from "clsx";
import { File, Folder } from "lucide-react";
import { t } from "../../i18n";
import { formatFileSize } from "../../utils/format";
import { isImeComposing } from "../../utils/ime";
import type { SftpDiffStatus } from "../../utils/sftpDiff";
import type { Entry, useDirectoryPane } from "./useDirectoryPane";

const overscan = 6;

const diffLabels = {
  newer: "sftpDiffNewer",
  older: "sftpDiffOlder",
  diff: "sftpDiffChanged",
  metadataMatch: "sftpDiffMetadataMatch",
  unknown: "sftpDiffUnknown",
} as const;

export function DirectoryList<T extends Entry>({ pane, side, lang, standalone, dropping, diffMap, onDrag }: {
  pane: ReturnType<typeof useDirectoryPane<T>>;
  side: "local" | "remote";
  lang: string;
  standalone: boolean;
  dropping: boolean;
  diffMap?: Map<string, SftpDiffStatus> | null;
  onDrag: (side: "local" | "remote", entry: T, event: React.DragEvent) => void;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(360);
  const [cursor, setCursor] = useState(0);
  const rowHeight = standalone ? 34 : 24;
  const { visible, busy, filter } = pane;
  const pageSize = Math.max(1, Math.floor(height / rowHeight));
  const first = Math.max(0, Math.floor(top / rowHeight) - overscan);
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
    setCursor(0);
  }, [visible]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event) || !pane.ready || !visible.length || event.altKey) return;
    const additive = event.ctrlKey || event.metaKey;
    if (additive && event.key.toLowerCase() === "a") {
      event.preventDefault();
      pane.toggleSelectAll();
      return;
    }
    const entry = visible[cursor];
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (event.key === "Enter" && entry.isDir) void pane.load(entry.path);
      else pane.select(entry, cursor, { ctrlKey: true, metaKey: false, shiftKey: event.shiftKey });
      return;
    }
    const moves: Record<string, number> = {
      ArrowUp: cursor - 1, ArrowDown: cursor + 1, Home: 0, End: visible.length - 1,
      PageDown: cursor + pageSize, PageUp: cursor - pageSize,
    };
    if (!Object.hasOwn(moves, event.key)) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(visible.length - 1, moves[event.key]));
    setCursor(next);
    if (!additive || event.shiftKey) pane.select(visible[next], next, event);
    const element = event.currentTarget;
    const y = next * rowHeight;
    if (y < element.scrollTop) element.scrollTop = y;
    if (y + rowHeight > element.scrollTop + height) element.scrollTop = y + rowHeight - height;
    setTop(element.scrollTop);
  };

  return (
    <div ref={list} className="sftp-dual-list" tabIndex={0} role="listbox"
      aria-label={t(lang, side)} aria-multiselectable="true" aria-busy={busy}
      aria-activedescendant={!busy && cursor >= first && cursor < last ? `${id}-${cursor}` : undefined}
      onScroll={event => setTop(event.currentTarget.scrollTop)} onKeyDown={onKeyDown}>
      {dropping && <div className="sftp-dual-drop-banner">{t(lang, side === "local" ? "sftpDropToDownload" : "sftpDropToUpload")}</div>}
      {busy || !visible.length ? (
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
              <div key={file.path} id={`${id}-${index}`} role="option" title={file.name}
                aria-selected={selected} aria-posinset={index + 1} aria-setsize={visible.length}
                className={clsx(
                  "sftp-dual-item",
                  selected && "sftp-dual-item-selected",
                  cursor === index && "sftp-dual-cursor",
                  diffStatus && diffStatus !== "same" && `sftp-diff-${diffStatus}`,
                  diffStatus === "same" && "sftp-diff-same",
                )}
                style={{ height: rowHeight }} draggable={!file.isDir}
                onDragStart={event => onDrag(side, file, event)}
                onClick={event => { setCursor(index); pane.select(file, index, event); }}
                onDoubleClick={() => { if (file.isDir) void pane.load(file.path); }}>
                {file.isDir ? <Folder size={14} className="text-accent shrink-0" /> : <File size={14} className="text-muted shrink-0" />}
                <span className="min-w-0 flex-1 truncate text-[11px]">{file.name}</span>
                {diffLabel && <span className={clsx("sftp-diff-badge", `sftp-diff-badge-${diffStatus}`)}>{diffLabel}</span>}
                <span className="text-[10px] text-muted shrink-0">{!file.isDir && formatFileSize(file.size)}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
