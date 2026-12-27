import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import "../../styles/sftp.css";
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Columns2,
  Download,
  File,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Home,
  Link2,
  MoreHorizontal,
  RefreshCw,
  Search,
  Terminal,
  Upload,
  ArrowUpDown,
  X,
} from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import {
  CreateRemoteDir,
  DeleteRemoteFile,
  DownloadFileWithPolicy,
  DownloadFolder,
  ListRemoteDir,
  RenameRemoteFile,
  SelectDownloadPath,
  SelectUploadFile,
  OpenSessionPanel,
  UploadFileWithPolicy,
} from "../../../wailsjs/go/app/App";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import type { Tab, Toast } from "../../types";
import { tabLabel } from "../../utils/sessionIdentity";
import type { AppContextMenu } from "../../hooks/useTerminal";
import { writeClipboardText } from "../../utils/clipboard";
import { formatFileSize } from "../../utils/format";
import { joinRemotePath, parentRemotePath, pathSegments } from "../../utils/shellQuote";
import { formatSkippedEntries, remoteEntryTitle, skipReasonLabelKey } from "../../utils/sftpEntries";
import { isSupportedDocumentPath } from "../../utils/textFiles";
import { useTransfers } from "../../hooks/useTransfers";
import { CompressRemoteDialog } from "../modals/CompressRemoteDialog";
import { ConfirmDialog } from "../modals/ConfirmDialog";
import { TextInputDialog } from "../modals/TextInputDialog";
import { TransferModal } from "../modals/TransferModal";
import { TransferCenter } from "./TransferCenter";
import { ExtractRemoteDialog } from "./ExtractRemoteDialog";
import { t } from "../../i18n";
import { isImeComposing } from "../../utils/ime";

type DialogState =
  | { type: "mkdir" }
  | { type: "rename"; file: types.RemoteFile }
  | { type: "delete"; file: types.RemoteFile }
  | { type: "compress"; file: types.RemoteFile }
  | { type: "extract"; file: types.RemoteFile }
  | { type: "overwrite-upload"; sessionId: string; remoteDir: string; localPath: string; name: string; target: string }
  | null;

type PathSuggest = { path: string; name: string; source: "cwd" | "parent" | "segment" };
type SortKey = "name" | "size" | "modified";

function modifiedTime(value: unknown): number {
  const time = new Date(value as string).getTime();
  return Number.isFinite(time) ? time : 0;
}

function formatModified(value: unknown, formatter: Intl.DateTimeFormat): string {
  const time = modifiedTime(value);
  if (!time) return "—";
  return formatter.format(new Date(time));
}

function parsePathInput(input: string): { base: string; prefix: string; absolute: boolean } {
  const raw = input || "";
  const absolute = raw.startsWith("/");
  if (raw.endsWith("/") || raw === "") {
    const base = raw === "" || raw === "/" ? (absolute || raw === "/" ? "/" : ".") : raw.replace(/\/+$/, "") || "/";
    return { base: base === "" ? "/" : base, prefix: "", absolute };
  }
  const idx = raw.lastIndexOf("/");
  if (idx < 0) return { base: ".", prefix: raw, absolute: false };
  if (idx === 0) return { base: "/", prefix: raw.slice(1), absolute: true };
  return { base: raw.slice(0, idx), prefix: raw.slice(idx + 1), absolute };
}

// Windowed rendering constants: rows are fixed-height (see .sftp-file-row
// min-height in sftp.css); the fallback is used until the first row has been
// measured. Overscan keeps scrolling smooth between rAF-throttled updates.
const ROW_HEIGHT_FALLBACK = 35;
const OVERSCAN_ROWS = 10;

type FileRowActions = {
  select: (file: types.RemoteFile) => void;
  open: (file: types.RemoteFile) => void;
  menu: (file: types.RemoteFile, x: number, y: number) => void;
  openDir: (file: types.RemoteFile) => void;
  openText: (file: types.RemoteFile) => void;
  download: (file: types.RemoteFile) => void;
};

// One file-list row. Memoized so the rAF-throttled scrollTop updates that
// re-render SftpPanel while scrolling do not re-render every mounted row;
// the action callbacks passed in are identity-stable trampolines.
const FileRow = memo(function FileRow(props: {
  file: types.RemoteFile;
  selected: boolean;
  lang: string;
  formatter: Intl.DateTimeFormat;
  onSelect: (file: types.RemoteFile) => void;
  onOpen: (file: types.RemoteFile) => void;
  onMenu: (file: types.RemoteFile, x: number, y: number) => void;
  onOpenDir: (file: types.RemoteFile) => void;
  onOpenText: (file: types.RemoteFile) => void;
  onDownload: (file: types.RemoteFile) => void;
}) {
  const { file, lang } = props;
  const isTextFile = !file.isDir && isSupportedDocumentPath(file.name);
  return (
    <div
      className={clsx("sftp-file-row", props.selected && "selected")}
      tabIndex={0}
      onClick={() => props.onSelect(file)}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        props.onOpen(file);
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && event.key === "Enter") props.onOpen(file);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        props.onMenu(file, e.clientX, e.clientY);
      }}
    >
      <span className="sftp-file-main">
        <span className="sftp-file-icon">
          {file.isDir ? (
            <Folder size={14} className="text-accent" />
          ) : isTextFile ? (
            <FileText size={14} className="text-accent" />
          ) : (
            <File size={14} className="text-muted" />
          )}
          {/* The folder or file shape says what opening the row does; this
              marker says the row is a link, so a directory link is not read as
              an ordinary directory. */}
          {file.isLink && <Link2 size={10} className="sftp-file-link" />}
        </span>
        <span className="sftp-file-name" title={remoteEntryTitle(file)}>{file.name}</span>
      </span>
      <span className="sftp-file-perms">{file.permissions || file.mode || "—"}</span>
      <span className="sftp-file-size">{file.isDir ? "—" : formatFileSize(file.size)}</span>
      <span className="sftp-file-modified">{formatModified(file.modTime, props.formatter)}</span>
      <div className="sftp-file-actions">
        {file.isDir ? (
          <button className="mini-btn" onClick={(event) => { event.stopPropagation(); props.onOpenDir(file); }} title={t(lang, "open")}>
            <ChevronRight size={12} />
          </button>
        ) : isTextFile ? (
          <button className="mini-btn" onClick={(event) => { event.stopPropagation(); props.onOpenText(file); }} title={t(lang, "openDocument")}><FileText size={12} /></button>
        ) : (
          <button className="mini-btn" onClick={(event) => { event.stopPropagation(); props.onDownload(file); }} title={t(lang, "download")}>
            <Download size={12} />
          </button>
        )}
        <button
          className="mini-btn"
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            props.onMenu(file, rect.right, rect.bottom + 3);
          }}
          title={t(lang, "moreActions")}
        >
          <MoreHorizontal size={12} />
        </button>
      </div>
    </div>
  );
});

export function SftpPanel(props: {
  active?: Tab;
  path: string;
  files: types.RemoteFile[];
  busy: boolean;
  locale?: string;
  standalone?: boolean;
  onRefresh: (path?: string) => void;
  onNotify: (text: string, tone?: Toast["tone"]) => void;
  setCtxMenu?: (menu: AppContextMenu | null) => void;
  onOpenMarkdownFile?: (sessionId: string, path: string) => void;
  /**
   * Send `cd` into the active terminal and focus it. Returns false when the
   * handler declined, so the panel does not claim success it did not get. The
   * Promise form lets the panel wait for the command to be accepted by Wails.
   */
   onOpenTerminalInDir?: (sessionId: string, path: string) => boolean | void | Promise<boolean | void>;
}) {
  const { active, path, files, busy, locale, onRefresh, onNotify } = props;
  const lang = locale || "en";
  const activeSessionId = active?.id || "";
  const { activeCount } = useTransfers();

  const [draftPathState, setDraftPathState] = useState({ sessionId: activeSessionId, value: path });
  const [pathFocus, setPathFocus] = useState(false);
  const [suggestDirs, setSuggestDirs] = useState<types.RemoteFile[]>([]);
  const [suggestSessionId, setSuggestSessionId] = useState(activeSessionId);
  const [suggestBusy, setSuggestBusy] = useState(false);
  const [suggestBusySessionId, setSuggestBusySessionId] = useState(activeSessionId);
  const [dialog, setDialog] = useState<DialogState>(null);
  const transferContextRef = useRef({ sessionId: active?.id || "", remoteDir: path });
  const remoteFilesRef = useRef(files);
  transferContextRef.current = { sessionId: active?.id || "", remoteDir: path };
  remoteFilesRef.current = files;
  const [panel, setPanel] = useState<"manager" | "explorer" | null>(null);
  const [filter, setFilter] = useState("");
  const [selectedPathState, setSelectedPathState] = useState({ sessionId: activeSessionId, value: "" });
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortAsc, setSortAsc] = useState(true);
  const modifiedFormatter = useMemo(() => new Intl.DateTimeFormat(lang, { month: "short", day: "2-digit" }), [lang]);
  const pathWrapRef = useRef<HTMLDivElement>(null);
  const suggestSeq = useRef(0);

  // Windowed rendering state for the file list. Only the rows intersecting the
  // viewport (plus OVERSCAN_ROWS on each side) are mounted; spacer divs above
  // and below preserve the natural scroll height.
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(480);
  const [rowHeight, setRowHeight] = useState(ROW_HEIGHT_FALLBACK);
  const scrollFrame = useRef(0);

  const onListScroll = useCallback(() => {
    if (scrollFrame.current) return;
    scrollFrame.current = window.requestAnimationFrame(() => {
      scrollFrame.current = 0;
      if (listEl) setScrollTop(listEl.scrollTop);
    });
  }, [listEl]);

  useEffect(() => () => {
    if (scrollFrame.current) window.cancelAnimationFrame(scrollFrame.current);
  }, []);

  useEffect(() => {
    if (!listEl) return;
    const measure = () => setViewportH(listEl.clientHeight || 480);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(listEl);
    return () => observer.disconnect();
  }, [listEl]);

  // Rows are fixed-height by CSS; measure the first mounted one so the spacer
  // math tracks the real value instead of hardcoding it.
  useEffect(() => {
    if (!listEl) return;
    const measure = () => {
      const row = listEl.querySelector<HTMLElement>(".sftp-file-row");
      const height = row?.getBoundingClientRect().height || 0;
      if (height > 0) setRowHeight((prev) => (Math.abs(prev - height) < 0.5 ? prev : height));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(listEl);
    return () => observer.disconnect();
  }, [listEl, files]);

  const draftPath = draftPathState.sessionId === activeSessionId ? draftPathState.value : path;
  const selectedPath = selectedPathState.sessionId === activeSessionId ? selectedPathState.value : "";
  const visibleSuggestBusy = suggestBusySessionId === activeSessionId && suggestBusy;
  const setDraftPath = useCallback((value: string) => setDraftPathState({ sessionId: activeSessionId, value }), [activeSessionId]);
  const setSelectedPath = useCallback((value: string) => setSelectedPathState({ sessionId: activeSessionId, value }), [activeSessionId]);

  useEffect(() => {
    setDraftPath(path);
    setDialog(null);
  }, [setDraftPath, path]);

  // Close suggestions when clicking outside.
  useEffect(() => {
    if (!pathFocus) return;
    const onDoc = (e: MouseEvent) => {
      if (!pathWrapRef.current?.contains(e.target as Node)) setPathFocus(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [pathFocus]);

  const { base: suggestBase, prefix: suggestPrefix } = useMemo(
    () => parsePathInput(draftPath),
    [draftPath],
  );

  // Load directory listing for autocomplete base path.
  useEffect(() => {
    const seq = ++suggestSeq.current;
    if (!pathFocus || !activeSessionId || active?.type === "markdown") return;
    const base = suggestBase || ".";
    // Current listing is enough when suggesting under the open folder.
    if (base === path || base === path.replace(/\/$/, "") || (base === "." && (path === "." || path === ""))) {
      setSuggestSessionId(activeSessionId);
      setSuggestDirs(files.filter((f) => f.isDir));
      setSuggestBusySessionId(activeSessionId);
      setSuggestBusy(false);
      return;
    }
    setSuggestBusySessionId(activeSessionId);
    setSuggestBusy(true);
    ListRemoteDir(activeSessionId, base)
      .then((list) => {
        if (seq !== suggestSeq.current) return;
        setSuggestSessionId(activeSessionId);
        setSuggestDirs((list || []).filter((f) => f.isDir));
      })
      .catch(() => {
        if (seq !== suggestSeq.current) return;
        setSuggestSessionId(activeSessionId);
        setSuggestDirs([]);
      })
      .finally(() => {
        if (seq === suggestSeq.current) setSuggestBusy(false);
      });
  }, [pathFocus, suggestBase, activeSessionId, active?.type, path, files]);

  const suggestions = useMemo(() => {
    const visibleSuggestDirs = suggestSessionId === activeSessionId ? suggestDirs : [];
    const out: PathSuggest[] = [];
    const q = suggestPrefix.toLowerCase();
    const dirs = visibleSuggestDirs
      .filter((d) => !q || d.name.toLowerCase().includes(q) || d.name.toLowerCase().startsWith(q))
      .slice(0, 24);
    for (const d of dirs) {
      out.push({ path: d.path, name: d.name, source: "cwd" });
    }
    // When input is empty / root-ish, offer quick anchors from current tree.
    if (!draftPath || draftPath === "." || draftPath === "/") {
      const segs = pathSegments(path);
      for (const s of segs.slice(0, 6)) {
        if (!out.some((x) => x.path === s.path)) {
          out.push({ path: s.path, name: s.label, source: "segment" });
        }
      }
    }
    return out;
  }, [suggestSessionId, activeSessionId, suggestDirs, suggestPrefix, draftPath, path]);

  const breadcrumbs = useMemo(() => pathSegments(path), [path]);

  const visibleFiles = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = [...files].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let result = 0;
      if (sortKey === "size") result = a.size - b.size;
      else if (sortKey === "modified") result = modifiedTime(a.modTime) - modifiedTime(b.modTime);
      else result = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      if (result === 0) result = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      return sortAsc ? result : -result;
    });
    if (!q) return list;
    return list.filter((f) => f.name.toLowerCase().includes(q));
  }, [files, filter, sortKey, sortAsc]);

  useEffect(() => {
    if (selectedPath && !files.some((file) => file.path === selectedPath)) setSelectedPath("");
  }, [files, selectedPath, setSelectedPath]);

  const goTo = useCallback(
    (next: string) => {
      setDraftPath(next);
      setSelectedPath("");
      setPathFocus(false);
      onRefresh(next);
    },
    [onRefresh, setDraftPath, setSelectedPath],
  );

  const goUp = () => goTo(parentRemotePath(path));

  useEffect(() => EventsOn("sftp:drop-result", (result: {sessionId: string; directory: string; uploaded: number; skipped: number; errors: string[]}) => {
    if (transferContextRef.current.sessionId !== result.sessionId) return;
    if (result.uploaded && transferContextRef.current.remoteDir === result.directory) onRefresh(result.directory);
    const summary = t(lang, "dropUploadResult", { done: String(result.uploaded), skipped: String(result.skipped) });
    onNotify([summary, ...(result.errors || [])].join("\n"), result.errors?.length ? "error" : "info");
  }), [lang, onNotify, onRefresh]);

  const openTransferWindow = () => {
    if (!active) return;
    void OpenSessionPanel("transfers", active.id, tabLabel(active) + " · " + t(lang, "transferManager"))
      .catch(err => onNotify(String(err), "error"));
  };

  const upload = async () => {
    if (!active) return;
    const context = { sessionId: active.id, remoteDir: path };
    try {
      const local = await SelectUploadFile();
      if (!local) return;
      if (transferContextRef.current.sessionId !== context.sessionId || transferContextRef.current.remoteDir !== context.remoteDir) return;
      const name = local.split(/[\\/]/).pop() || "upload.bin";
      const target = joinRemotePath(context.remoteDir, name);
      const existing = remoteFilesRef.current.find((file) => file.name === name);
      if (existing?.isDir) {
        onNotify(t(lang, "overwriteDirectoryBody", { names: name }), "error");
        return;
      }
      if (existing) {
        setDialog({ type: "overwrite-upload", ...context, localPath: local, name, target });
        return;
      }
      await UploadFileWithPolicy(context.sessionId, local, target, false);
      if (transferContextRef.current.sessionId === context.sessionId && transferContextRef.current.remoteDir === context.remoteDir) onRefresh(context.remoteDir);
      setPanel("manager");
    } catch (err) {
      onNotify(String(err), "error");
    }
  };

  const download = async (file: types.RemoteFile) => {
    if (!active) return;
    const context = { sessionId: active.id, remoteDir: path };
    try {
      const target = await SelectDownloadPath(file.name);
      if (!target) return;
      if (transferContextRef.current.sessionId !== context.sessionId || transferContextRef.current.remoteDir !== context.remoteDir) return;
      await DownloadFileWithPolicy(context.sessionId, file.path, target, true);
      onNotify(t(lang, "downloadFinished"), "success");
      setPanel("manager");
    } catch (err) {
      onNotify(String(err), "error");
    }
  };

  const downloadFolder = async (file: types.RemoteFile) => {
    if (!active) return;
    const context = { sessionId: active.id, remoteDir: path };
    try {
      const target = await SelectDownloadPath(file.name + ".d");
      if (!target) return;
      if (transferContextRef.current.sessionId !== context.sessionId || transferContextRef.current.remoteDir !== context.remoteDir) return;
      const result = await DownloadFolder(context.sessionId, file.path, target);
      // "Finished" is not "complete": links are not followed and the server may
      // refuse entries. Saying only "finished" is what made a backup of
      // /etc/nginx look good while sites-enabled was missing from it.
      if (result.skipped.length > 0) {
        onNotify(
          t(lang, "folderDownloadIncomplete", {
            count: String(result.skipped.length),
            names: formatSkippedEntries(result.skipped, (reason) => t(lang, skipReasonLabelKey(reason))),
          }),
          "warning",
        );
      } else {
        onNotify(t(lang, "folderDownloadFinished"), "success");
      }
      setPanel("manager");
    } catch (err) {
      onNotify(String(err), "error");
    }
  };

  const openTerminalHere = async () => {
    if (!active) return;
    // The handler owns the failure message, so only confirm when it did not
    // decline. Reporting "opened" next to its own error toast is worse than
    // saying nothing.
    try {
      if (await props.onOpenTerminalInDir?.(active.id, path) === false) return;
      onNotify(t(lang, "openTerminalInDirDone", { path }), "info");
    } catch (err) {
      onNotify(String(err), "error");
    }
  };

  const openEntry = (file: types.RemoteFile) => {
    if (file.isDir) goTo(file.path);
    else if (isSupportedDocumentPath(file.name)) props.onOpenMarkdownFile?.(active?.id || "", file.path);
    else download(file);
  };

  const fileMenuItems = (file: types.RemoteFile) => {
    const isTextFile = !file.isDir && isSupportedDocumentPath(file.name);
    return [
      ...(file.isDir
        ? [
            { label: t(lang, "open"), action: () => goTo(file.path) },
            { label: t(lang, "downloadFolder"), action: () => downloadFolder(file) },
          ]
        : [
            ...(isTextFile
              ? [{ label: t(lang, "openDocument"), action: () => props.onOpenMarkdownFile?.(active?.id || "", file.path) }]
              : []),
            { label: t(lang, "download"), action: () => download(file) },
          ]),
      {
        label: t(lang, "copyPath"),
        action: () => {
          writeClipboardText(file.path)
            .then(() => onNotify(t(lang, "copyToClipboard"), "success"))
            .catch(() => onNotify(t(lang, "copyFailed"), "error"));
        },
      },
      { label: t(lang, "sftpCompressAction"), action: () => setDialog({ type: "compress", file }) },
      ...(!file.isDir && /\.(tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|tar|zip)$/i.test(file.name)
        ? [{ label: t(lang, "sftpExtractAction"), action: () => setDialog({ type: "extract", file }) }]
        : []),
      { label: t(lang, "renameFile"), action: () => setDialog({ type: "rename", file }) },
      { label: t(lang, "delete"), action: () => setDialog({ type: "delete", file }), danger: true },
    ];
  };

  const showFileMenu = (file: types.RemoteFile, x: number, y: number) => {
    // The window owns this menu and may keep it open across navigation.
    // Its file belongs to the original terminal and directory.
    const items = fileMenuItems(file).map(item => ({
      ...item,
      action: () => {
        const current = transferContextRef.current;
        if (current.sessionId === activeSessionId && current.remoteDir === path) item.action();
      },
    }));
    const menuWidth = 168;
    const menuHeight = items.length * 31 + 10;
    setSelectedPath(file.path);
    props.setCtxMenu?.({
      x: Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - menuHeight - 8)),
      items,
    });
  };

  // Row actions routed through a ref so the callbacks handed to memo(FileRow)
  // are identity-stable across renders (scrolling updates state every frame);
  // the ref always points at the latest closures.
  const rowActionsRef = useRef<FileRowActions>();
  rowActionsRef.current = {
    select: (file) => setSelectedPath(file.path),
    open: openEntry,
    menu: showFileMenu,
    openDir: (file) => goTo(file.path),
    openText: (file) => props.onOpenMarkdownFile?.(activeSessionId, file.path),
    download,
  };
  const onRowSelect = useCallback((file: types.RemoteFile) => rowActionsRef.current?.select(file), []);
  const onRowOpen = useCallback((file: types.RemoteFile) => rowActionsRef.current?.open(file), []);
  const onRowMenu = useCallback((file: types.RemoteFile, x: number, y: number) => rowActionsRef.current?.menu(file, x, y), []);
  const onRowOpenDir = useCallback((file: types.RemoteFile) => rowActionsRef.current?.openDir(file), []);
  const onRowOpenText = useCallback((file: types.RemoteFile) => rowActionsRef.current?.openText(file), []);
  const onRowDownload = useCallback((file: types.RemoteFile) => rowActionsRef.current?.download(file), []);

  const changeSort = (next: SortKey) => {
    if (sortKey === next) setSortAsc((value) => !value);
    else {
      setSortKey(next);
      setSortAsc(true);
    }
  };

  const sortIndicator = (key: SortKey) => sortKey === key
    ? (sortAsc ? <ChevronUp size={9} /> : <ChevronDown size={9} />)
    : null;

  if (!active) return <div className="empty compact">{t(lang, "connectFirstSftp")}</div>;

  // Visible slice of the (sorted, filtered) listing. scrollTop is clamped so a
  // stale value from a longer previous listing cannot push the window past the
  // end after navigation or filtering.
  const totalRows = visibleFiles.length;
  const effScrollTop = Math.min(scrollTop, Math.max(0, totalRows * rowHeight - viewportH));
  const startRow = Math.max(0, Math.floor(effScrollTop / rowHeight) - OVERSCAN_ROWS);
  const endRow = Math.min(totalRows, Math.ceil((effScrollTop + viewportH) / rowHeight) + OVERSCAN_ROWS);
  const windowedFiles = visibleFiles.slice(startRow, endRow);
  const topPad = startRow * rowHeight;
  const bottomPad = Math.max(0, (totalRows - endRow) * rowHeight);

  return (
    <div className={clsx("sftp-panel", props.standalone && "sftp-panel-standalone")} data-file-drop-target="" data-gx-drop="sftp"
      data-session={active.state === "connected" && !active.local ? active.id : ""} data-directory={path}>
      <header className="sftp-browser-header" ref={pathWrapRef}>
        <div className="sftp-browser-topline">
          <div className="sftp-browser-title">
            <span className="sftp-browser-icon"><FolderOpen size={14} /></span>
            <span>
              <strong>{t(lang, "remoteFiles")}</strong>
              {!props.standalone && <small>{tabLabel(active) || t(lang, "currentConnection")}</small>}
            </span>
          </div>
          <div className="sftp-quick-actions">
            <button onClick={upload} title={t(lang, "upload")}><Upload size={12} /></button>
            <button onClick={() => setDialog({ type: "mkdir" })} title={t(lang, "newFolder")}><FolderPlus size={12} /></button>
            <button className={clsx(activeCount > 0 && "active")} onClick={openTransferWindow} title={t(lang, "transferManager")}>
              <ArrowUpDown size={12} />
              {activeCount > 0 && <span className="sftp-action-badge">{activeCount}</span>}
            </button>
            {!props.standalone && <button onClick={() => setPanel("explorer")} title={t(lang, "dualPaneTransfer")}><Columns2 size={12} /></button>}
          </div>
        </div>

        <div className="sftp-path-input-row">
          <button className="sftp-location-btn" onClick={goUp} title={t(lang, "parentDir")} disabled={path === "/" }>
            <ArrowUp size={13} />
          </button>
          <button className="sftp-location-btn" onClick={() => goTo("/")} title={t(lang, "goHomeRoot")}>
            <Home size={13} />
          </button>
          <div className="sftp-path-field">
            <input
              className="input compact-input sftp-path-input"
              value={draftPath}
              onChange={(e) => setDraftPath(e.target.value)}
              onFocus={() => setPathFocus(true)}
              onKeyDown={(e) => {
                // Enter commits an IME candidate while composing, so navigating
                // here would go to the half-typed path.
                if (isImeComposing(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  goTo(draftPath.trim() || ".");
                }
                if (e.key === "Escape") {
                  setDraftPath(path);
                  setPathFocus(false);
                }
              }}
              placeholder={t(lang, "pathPlaceholder")}
              spellCheck={false}
              autoComplete="off"
            />
            {pathFocus && (
              <div className="sftp-suggest">
                <div className="sftp-suggest-head">
                  <FolderOpen size={12} />
                  <span>
                    {visibleSuggestBusy
                      ? t(lang, "loading")
                      : t(lang, "pathSuggestions", { path: suggestBase || path })}
                  </span>
                </div>
                {suggestions.length === 0 && !visibleSuggestBusy && (
                  <div className="sftp-suggest-empty">{t(lang, "noPathSuggestions")}</div>
                )}
                {suggestions.map((s) => (
                  <button
                    key={`${s.source}-${s.path}`}
                    type="button"
                    className="sftp-suggest-item"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => goTo(s.path)}
                  >
                    <Folder size={13} className="text-accent shrink-0" />
                    <span className="sftp-suggest-name">{s.name}</span>
                    <span className="sftp-suggest-path">{s.path}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <button className="sftp-location-btn" onClick={() => goTo(draftPath.trim() || path)} title={t(lang, "refresh")} disabled={busy}>
            <RefreshCw size={13} className={clsx(busy && "sftp-spin")} />
          </button>
        </div>

        <div className="sftp-crumbs">
          {breadcrumbs.map((seg, i) => (
            <span key={seg.path + i} className="sftp-crumb-wrap">
              {i > 0 && <ChevronRight size={11} className="sftp-crumb-sep" />}
              <button
                type="button"
                className={clsx("sftp-crumb", i === breadcrumbs.length - 1 && "sftp-crumb-current")}
                onClick={() => goTo(seg.path)}
                title={seg.path}
              >
                {seg.label}
              </button>
            </span>
          ))}
        </div>
        <div className="sftp-list-controls">
          <label className="sftp-search">
            <Search size={11} />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t(lang, "filterFiles")} />
            {filter && <button type="button" onClick={() => setFilter("")} title={t(lang, "clearFilter")}><X size={10} /></button>}
          </label>
          <span className="sftp-item-count">{visibleFiles.length}{filter ? ` / ${files.length}` : ""}</span>
        </div>
      </header>

      <div className="sftp-file-table">
        <div className="sftp-file-head" role="group" aria-label={t(lang, "sftpSortBy")}>
          <button className="sftp-col-name" aria-pressed={sortKey === "name"} onClick={() => changeSort("name")}>{t(lang, "name")}{sortIndicator("name")}</button>
          <span className="sftp-col-perms">{t(lang, "sftpColPerms")}</span>
          <button className="sftp-col-size" aria-pressed={sortKey === "size"} onClick={() => changeSort("size")}>{t(lang, "fileSizeCol")}{sortIndicator("size")}</button>
          <button className="sftp-col-modified" aria-pressed={sortKey === "modified"} onClick={() => changeSort("modified")}>{t(lang, "fileModifiedCol")}{sortIndicator("modified")}</button>
          <span className="sftp-col-actions" />
        </div>
        <div className="sftp-file-body" ref={setListEl} onScroll={onListScroll}>
          {busy && files.length === 0 && <div className="sftp-list-state"><RefreshCw size={15} className="sftp-spin" />{t(lang, "loading")}</div>}
          {!busy && visibleFiles.length === 0 && (
            <div className="sftp-list-state"><FolderOpen size={18} />{filter ? t(lang, "noMatchingFiles") : t(lang, "emptyFolder")}</div>
          )}
          {topPad > 0 && <div style={{ height: topPad }} aria-hidden="true" />}
          {
            windowedFiles.map((file) => (
              <FileRow
                key={file.path}
                file={file}
                selected={selectedPath === file.path}
                lang={lang}
                formatter={modifiedFormatter}
                onSelect={onRowSelect}
                onOpen={onRowOpen}
                onMenu={onRowMenu}
                onOpenDir={onRowOpenDir}
                onOpenText={onRowOpenText}
                onDownload={onRowDownload}
              />
            ))}
          {bottomPad > 0 && <div style={{ height: bottomPad }} aria-hidden="true" />}
        </div>
      </div>

      <div className="sftp-footer">
        <span className="sftp-footer-status">
          {selectedPath
            ? selectedPath.split("/").pop()
            : t(lang, files.length === 1 ? "sftpItemCountOne" : "sftpItemCountMany", { count: String(files.length) })}
        </span>
        {props.onOpenTerminalInDir && (
          <button className="sftp-terminal-btn" onClick={openTerminalHere} title={t(lang, "openTerminalInDir")}>
            <Terminal size={12} />
            <span>{t(lang, "openTerminalInDir")}</span>
          </button>
        )}
      </div>

      {dialog?.type === "mkdir" && (
        <TextInputDialog
          title={t(lang, "newFolder")}
          label={t(lang, "folderName")}
          locale={lang}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              await CreateRemoteDir(active.id, joinRemotePath(path, name));
              setDialog(null);
              onRefresh(path);
            } catch (err) {
              onNotify(String(err), "error");
            }
          }}
        />
      )}
      {dialog?.type === "rename" && (
        <TextInputDialog
          title={t(lang, "renameFile")}
          label={t(lang, "newName")}
          initialValue={dialog.file.name}
          locale={lang}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              await RenameRemoteFile(active.id, dialog.file.path, joinRemotePath(path, name));
              setDialog(null);
              onRefresh(path);
            } catch (err) {
              onNotify(String(err), "error");
            }
          }}
        />
      )}
      {dialog?.type === "delete" && (
        <ConfirmDialog
          locale={locale}
          title={t(lang, "deleteRemoteFile")}
          body={t(lang, "deleteRemoteFileBody", { name: dialog.file.name })}
          confirmText={t(lang, "delete")}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            try {
              await DeleteRemoteFile(active.id, dialog.file.path);
              setDialog(null);
              onRefresh(path);
            } catch (err) {
              onNotify(String(err), "error");
            }
          }}
        />
      )}
      {dialog?.type === "compress" && (
        <CompressRemoteDialog
          locale={lang}
          sessionId={active.id}
          directory={parentRemotePath(dialog.file.path)}
          names={[dialog.file.name]}
          onNotify={onNotify}
          onRefresh={() => onRefresh(path)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "extract" && (
        <ExtractRemoteDialog
          key={JSON.stringify([active.id, path, dialog.file.path])}
          locale={lang}
          sessionId={active.id}
          archive={dialog.file}
          onClose={() => setDialog(null)}
          onNotify={onNotify}
          onRefresh={() => onRefresh(path)}
        />
      )}
      {dialog?.type === "overwrite-upload" && (
        <ConfirmDialog
          locale={locale}
          title={t(lang, "overwriteTitle")}
          body={t(lang, "overwriteBody", { names: dialog.name })}
          confirmText={t(lang, "overwriteConfirm")}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const pending = dialog;
            if (transferContextRef.current.sessionId !== pending.sessionId || transferContextRef.current.remoteDir !== pending.remoteDir) {
              setDialog(null);
              return;
            }
            try {
              await UploadFileWithPolicy(pending.sessionId, pending.localPath, pending.target, true);
              setDialog(null);
              if (transferContextRef.current.sessionId === pending.sessionId && transferContextRef.current.remoteDir === pending.remoteDir) onRefresh(pending.remoteDir);
              setPanel("manager");
            } catch (err) {
              onNotify(String(err), "error");
            }
          }}
        />
      )}

      {panel === "manager" && (
        <TransferCenter
          locale={lang}
          sessionId={active.id}
          runtimeId={active.runtimeId}
          onClose={() => setPanel(null)}
          onOpenWindow={openTransferWindow}
          onError={message => onNotify(message, "error")}
          onOpenExplorer={() => setPanel("explorer")}
          onUpload={upload}
        />
      )}
      {panel === "explorer" && (
        <TransferModal
          active={active}
          locale={lang}
          onClose={() => setPanel(null)}
        />
      )}
    </div>
  );
}
