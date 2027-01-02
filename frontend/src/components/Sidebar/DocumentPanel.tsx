import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FilePlus2, FolderOpen, ListTree, LocateFixed, RefreshCw, Search, TextSearch, X } from "lucide-react";
import clsx from "clsx";
import type { RecentMarkdownItem, Tab } from "../../types";
import { t } from "../../i18n";
import { isWindowsPlatform } from "../../utils/clipboard";
import { documentDirectory } from "../../utils/textFiles";
import { isImeComposing } from "../../utils/ime";
import { useListNavigation } from "../../utils/tabNavigation";
import { FileIcon, FileName } from "../FileEntry";
import type { DocumentOutline } from "../../utils/documentPresentation";

import { MarkdownFolderSearch } from "./MarkdownFolderSearch";

const fileName = (path: string) => path.split(/[\\/]/).pop() || path;
const PAGE_SIZE = 200;
function pathKey(path: string, remote: boolean) {
  if (remote) return path;
  const value = path.replace(/\\/g, "/");
  return isWindowsPlatform() ? value.toLowerCase() : value;
}

type FileItem = { path: string; name: string };
const DocumentFileRow = memo(function DocumentFileRow({ file, current, tabbable, onFocus, onOpen }: {
  file: FileItem;
  current: boolean;
  tabbable: boolean;
  onFocus: (file: FileItem) => void;
  onOpen?: (path: string) => void;
}) {
  return <button className={clsx("text-file-row", current && "active")} tabIndex={tabbable ? 0 : -1}
    onFocus={() => onFocus(file)} aria-current={current ? "page" : undefined}
    aria-label={file.name} title={file.path} onClick={() => onOpen?.(file.path)}>
    <FileIcon name={file.name} /><FileName name={file.name} />
  </button>;
});

export function DocumentPanel({ active, siblings, busy, error, recent, collapsed, language, host, outline, onOpen, onPick, onNew, onRefresh, onOpenRecent, onRemoveRecent }: {
  active?: Tab; siblings: string[]; busy?: boolean; error?: string;
  recent: RecentMarkdownItem[]; collapsed: boolean; language: string; host?: string;
  outline?: DocumentOutline;
  onOpen?: (path: string, match?: Tab["documentMatch"]) => void; onPick?: () => void; onRefresh?: () => void;
  onNew?: () => void;
  onOpenRecent?: (item: RecentMarkdownItem) => void; onRemoveRecent?: (id: string) => void;
}) {
  const remote = active?.markdownSource === "remote";
  const hasRecent = recent.length > 0;
  const path = active?.type === "markdown" ? (remote ? active.remotePath : active.filePath) || "" : "";
  const folder = path ? documentDirectory(path) : "";
  const folderKey = JSON.stringify([remote ? active?.remoteSessionId : "local", pathKey(folder, remote)]);
  const [filter, setFilter] = useState({ folder: folderKey, query: "" });
  const query = filter.folder === folderKey ? filter.query : "";
  const [searchFolder, setSearchFolder] = useState("");
  const searching = !remote && searchFolder === folderKey;
  const [recentOpen, setRecentOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(true);
  const [outlineOpen, setOutlineOpen] = useState(true);
  const hasOutline = !!outline?.items.length;
  const [reveal, setReveal] = useState(0);
  const activeOutlineRow = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [pagination, setPagination] = useState({ key: "", page: 0 });
  const locale = language === "zh-CN" ? "zh-CN" : "en";
  const allFiles = useMemo(() => {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
    return siblings.map(path => ({ path, name: fileName(path) }))
      .sort((left, right) => collator.compare(left.name, right.name));
  }, [siblings, locale]);
  const files = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase(locale);
    return needle ? allFiles.filter(file => file.name.toLocaleLowerCase(locale).includes(needle)) : allFiles;
  }, [allFiles, query, locale]);
  const pageKey = JSON.stringify([folderKey, query, path]);
  const currentKey = pathKey(path, remote);
  const currentIndex = useMemo(() => files.findIndex(file => pathKey(file.path, remote) === currentKey),
    [files, remote, currentKey]);
  const defaultPage = Math.floor(Math.max(0, currentIndex) / PAGE_SIZE);
  const pageCount = Math.max(1, Math.ceil(files.length / PAGE_SIZE));
  const page = Math.min(pageCount - 1, pagination.key === pageKey ? pagination.page : defaultPage);
  const visibleFiles = useMemo(() => files.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE), [files, page]);
  const current = visibleFiles[currentIndex - page * PAGE_SIZE];
  const fileNav = useListNavigation(visibleFiles, current);
  const outlineNav = useListNavigation(outline?.items || [], outline?.items.find(item => item.id === outline.activeId));

  const revealCurrent = () => {
    setSearchFolder("");
    setFilesOpen(true);
    setFilter({ folder: folderKey, query: "" });
    setPagination({ key: "", page: 0 });
    setReveal((value) => value + 1);
  };

  useLayoutEffect(() => {
    if (collapsed || (!filesOpen && hasOutline)) return;
    const frame = requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = 0;
      listRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [path, collapsed, siblings, query, reveal, page, filesOpen, hasOutline]);

  useLayoutEffect(() => {
    if (collapsed || !outlineOpen) return;
    const frame = requestAnimationFrame(() => {
      activeOutlineRow.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [path, outline?.activeId, collapsed, outlineOpen, filesOpen]);

  return <div className="document-panel">
    <div className="panel-head document-panel-head">
      <span className="panel-head-title">{t(language, "documentsNav")}</span>
      <span className="panel-head-spacer" />
      {path && <>
        <button className="icon-btn" title={t(language, "revealCurrentDocument")} aria-label={t(language, "revealCurrentDocument")} onClick={revealCurrent}><LocateFixed size={14} /></button>
        <button className="icon-btn" disabled={busy} title={t(language, "refreshDocumentFolder")} aria-label={t(language, "refreshDocumentFolder")} onClick={onRefresh}><RefreshCw size={14} className={busy ? "animate-spin" : undefined} /></button>
        {onNew && <button type="button" className="icon-btn" onClick={onNew} aria-label={t(language, "markdownCreate")} title={t(language, "markdownCreate")}><FilePlus2 size={15} /></button>}
        <button type="button" className="btn-primary panel-head-primary panel-head-icon-only" onClick={onPick} aria-label={t(language, "openDocument")} title={t(language, "openDocument")}><FolderOpen size={15} /></button>
      </>}
    </div>
    {path ? <>
      <div className="document-folder" title={folder}>
        <FolderOpen size={17} />
        <div><strong>{fileName(folder)}</strong><small>{folder}</small></div>
        <span className="document-source" title={remote ? host : undefined}>{t(language, remote ? "remote" : "local")}</span>
      </div>
      {remote && host && <div className="document-host" title={host}>{host}</div>}
      {searching ? <MarkdownFolderSearch key={folderKey} path={path} initial={query} language={language}
        onClose={() => setSearchFolder("")} onOpen={onOpen} /> : <>
      {(filesOpen || !hasOutline) && <div className="sidebar-filter document-filter">
        <Search size={13} />
        <input value={query} onChange={(event) => setFilter({ folder: folderKey, query: event.target.value })}
          onKeyDown={event => {
            if (isImeComposing(event)) return;
            if (event.key === "Escape" && query) {
              event.stopPropagation();
              setFilter({ folder: folderKey, query: "" });
            }
            if (event.key === "ArrowDown" || event.key === "Enter") {
              event.preventDefault();
              listRef.current?.querySelector<HTMLButtonElement>(".text-file-row")?.focus();
            }
          }} aria-label={t(language, "filterDocumentFiles")} placeholder={t(language, "filterDocumentFiles")} />
        {query && <button type="button" onClick={() => setFilter({ folder: folderKey, query: "" })} aria-label={t(language, "clearDocumentFilter")}><X size={12} /></button>}
        {!remote && <button type="button" title={t(language, "mdSearchFolder")} aria-label={t(language, "mdSearchFolder")}
          onClick={() => setSearchFolder(folderKey)}><TextSearch size={14} /></button>}
      </div>}
      <section className={clsx("document-files text-file-section-current", hasOutline && "document-files-with-outline", hasOutline && !filesOpen && "document-files-folded")} aria-label={t(language, "siblingDocuments")} aria-busy={!!busy}>
        <button className="document-section-title document-section-toggle" disabled={!hasOutline} aria-expanded={filesOpen || !hasOutline} onClick={() => setFilesOpen((open) => !open)}>
          {hasOutline && <ChevronRight size={12} className={filesOpen ? "document-chevron-open" : undefined} />}<span>{t(language, "siblingDocuments")}</span><span>{files.length}{query ? ` / ${siblings.length}` : ""}</span>
        </button>
        {(filesOpen || !hasOutline) && <>
        <div className="text-file-list text-file-list-scroll" ref={listRef} {...fileNav.listProps}>
          {visibleFiles.map(file => <DocumentFileRow key={file.path} file={file} current={file === current}
            tabbable={file === fileNav.tabStop} onFocus={fileNav.setFocused} onOpen={onOpen} />)}
          {error && <div className="document-folder-error" role="alert"><strong>{t(language, "documentFolderError")}</strong><span>{error}</span><button className="btn-secondary" onClick={onRefresh}>{t(language, "refreshDocumentFolder")}</button></div>}
          {!files.length && !error && <div className="document-empty" role="status">{t(language, busy ? "documentFolderLoading" : query ? "documentFilterEmpty" : "documentFolderEmpty")}</div>}
        </div>
        {pageCount > 1 && <div className="document-pagination">
          <span role="status">{t(language, "documentPageRange", { from: String(page * PAGE_SIZE + 1), to: String(Math.min(files.length, (page + 1) * PAGE_SIZE)), total: String(files.length) })}</span>
          <button className="icon-btn" disabled={page === 0} aria-label={t(language, "documentPreviousPage")} title={t(language, "documentPreviousPage")} onClick={() => setPagination({ key: pageKey, page: page - 1 })}><ChevronLeft size={14} /></button>
          <button className="icon-btn" disabled={page === pageCount - 1} aria-label={t(language, "documentNextPage")} title={t(language, "documentNextPage")} onClick={() => setPagination({ key: pageKey, page: page + 1 })}><ChevronRight size={14} /></button>
        </div>}
        </>}
      </section>
      </>}
    </> : <div className={clsx("document-start", hasRecent && "document-start-compact")}>
      {!hasRecent && <>
        <FolderOpen size={24} />
        <strong>{t(language, "documentNavigatorTitle")}</strong>
        <span>{t(language, "documentNavigatorHint")}</span>
      </>}
      {onPick && <button className="btn-primary" type="button" onClick={onPick}><FolderOpen size={14} />{t(language, "openDocument")}</button>}
      {onNew && <button className="btn-secondary" type="button" onClick={onNew}><FilePlus2 size={14} />{t(language, "markdownCreate")}</button>}
    </div>}
    {!searching && hasOutline && <section className={clsx("document-panel-outline", !outlineOpen && "document-panel-outline-folded")} aria-label={t(language, "outline")}>
      <button className="document-section-title document-section-toggle" aria-expanded={outlineOpen} onClick={() => setOutlineOpen((open) => !open)}>
        <ChevronRight size={12} className={outlineOpen ? "document-chevron-open" : undefined} /><ListTree size={13} /><span>{t(language, "outline")}</span><span>{outline.items.length}{outline.truncated ? "+" : ""}</span>
      </button>
      {outlineOpen && <nav className="document-panel-outline-list" aria-label={t(language, "outline")} {...outlineNav.listProps}>
        {outline.items.map((item) => <button
          key={item.id}
          tabIndex={outlineNav.tabStop === item ? 0 : -1}
          onFocus={() => outlineNav.setFocused(item)}
          ref={item.id === outline.activeId ? activeOutlineRow : undefined}
          className={clsx("document-panel-heading", item.id === outline.activeId && "active")}
          style={{ paddingLeft: 8 + (item.depth - 1) * 10 }}
          title={item.text}
          aria-current={item.id === outline.activeId ? "location" : undefined}
          onClick={() => outline.navigate(item.id)}
        >{item.text}</button>)}
        {outline.truncated && <span className="document-outline-limit">{t(language, "documentOutlineLimit", { count: String(outline.items.length) })}</span>}
      </nav>}
    </section>}
    {(path || hasRecent) && <section className={clsx("document-recents", (recentOpen || !path) && "document-recents-open", !path && "document-recents-full")}>
      <button className="document-section-title document-recents-toggle" aria-expanded={recentOpen || !path} onClick={() => setRecentOpen((value) => !value)} disabled={!path}>
        {path && <ChevronRight size={12} />}<span>{t(language, "recentTextFiles")}</span><span>{recent.length}</span>
      </button>
      {(recentOpen || !path) && <div className="text-file-list text-file-list-scroll">
        {recent.map((item) => <div key={item.id} className="document-recent-row">
          <button className="document-recent-main" onClick={() => onOpenRecent?.(item)} title={item.path}><FileIcon name={item.title} /><span><strong>{item.title}</strong><small>{item.source === "remote" ? item.host || t(language, "remote") : t(language, "local")} · {item.path}</small></span></button>
          <button className="icon-btn" onClick={() => onRemoveRecent?.(item.id)} aria-label={`${t(language, "remove")} ${item.title}`} title={t(language, "remove")}><X size={12} /></button>
        </div>)}
        {!recent.length && <div className="document-empty">{t(language, "noRecentTextFiles")}</div>}
      </div>}
    </section>}
  </div>;
}
