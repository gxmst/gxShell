import clsx from "clsx";
import { CheckSquare, CornerLeftUp, Home, Search, X } from "lucide-react";
import { DirectoryAction } from "../FileEntry";
import { t } from "../../i18n";
import { isImeComposing } from "../../utils/ime";
import type { Entry, useDirectoryPane } from "./useDirectoryPane";

export function DirectoryControls<T extends Entry>({ pane, parent, lang, side, focusList, changes, children }: {
  focusList: () => void;
  changes?: string[];
  children?: React.ReactNode;
  pane: ReturnType<typeof useDirectoryPane<T>>;
  parent: string;
  lang: string;
  side: "local" | "remote";
}) {
  const prefix = t(lang, side) + " ";
  const action = side === "remote" ? prefix : "";
  const homeLabel = t(lang, side === "remote" ? "goHomeRoot" : "sftpHomeDir");
  const count = pane.selectedEntries.length;
  return <div className="sftp-dual-header">
    <div className="sftp-dual-head-top">
      <strong>{t(lang, side)}</strong>
      <div className="sftp-dual-head-actions">
        {count > 0 && <span className="sftp-dual-pane-badge">{t(lang, "sftpSelectedCount", { count: String(count) })}</span>}
        {!!changes?.length && <button type="button" className="sftp-diff-select-btn" onClick={() => pane.selectPaths(changes)}>
          {t(lang, "sftpSelectChanged")}
        </button>}
        <button type="button" className="sftp-dual-icon-btn" disabled={!pane.ready || !pane.visible.length}
          onClick={pane.toggleSelectAll} title={t(lang, "selectAll")} aria-label={t(lang, "selectAll")}>
          <CheckSquare size={12} />
        </button>
        {children}
      </div>
    </div>
    <div className="sftp-dual-path-row">
      <button type="button" className="sftp-dual-icon-btn" onClick={() => void pane.load(parent)} disabled={!parent || parent === pane.path}
        title={t(lang, "sftpParentDir")} aria-label={action + t(lang, "sftpParentDir")}><CornerLeftUp size={13} /></button>
      <button type="button" className="sftp-dual-icon-btn" onClick={() => void pane.load(pane.homePath)} disabled={!pane.homePath}
        title={homeLabel} aria-label={action + homeLabel}><Home size={13} /></button>
      <input className="sftp-dual-input" data-file-location="" aria-keyshortcuts="Control+L Meta+L" value={pane.draft} title={pane.draft} aria-label={prefix + t(lang, "sftpLocation")}
        onFocus={event => event.currentTarget.select()}
        onChange={e => pane.edit(e.target.value)} spellCheck={false}
        onKeyDown={event => {
          if (isImeComposing(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            pane.retry();
            focusList();
          }
          if (event.key === "Escape") {
            event.stopPropagation();
            if (pane.path && pane.draft !== pane.path) pane.edit(pane.path);
            focusList();
          }
        }} />
      <DirectoryAction className="sftp-dual-icon-btn" locale={lang} prefix={action}
        changed={!!pane.draft && pane.draft !== pane.path} busy={pane.busy} onClick={pane.retry} />
    </div>
    <div className="sftp-dual-filter-row">
      <div className="sftp-dual-filter-wrap">
        <Search size={12} aria-hidden="true" />
        <input className="sftp-dual-filter-input" data-file-filter="" aria-keyshortcuts="Control+F Meta+F" value={pane.filter} onChange={e => pane.setFilter(e.target.value)}
          placeholder={t(lang, "sftpFilterFiles")} aria-label={prefix + t(lang, "sftpFilterFiles")} spellCheck={false}
          onKeyDown={event => {
            if (isImeComposing(event)) return;
            if (event.key === "Escape") {
              event.stopPropagation();
              if (pane.filter) pane.setFilter("");
              else focusList();
            }
            if (event.key === "ArrowDown" || event.key === "Enter") {
              event.preventDefault();
              focusList();
            }
          }} />
        {pane.filter && <button type="button" className="sftp-dual-icon-btn" onMouseDown={e => e.preventDefault()}
          onClick={() => pane.setFilter("")} aria-label={t(lang, "clearFilter")}><X size={12} /></button>}
      </div>
      {(["name", "size"] as const).map(key => <button key={key} type="button"
        className={clsx("sftp-dual-sort-btn", pane.sort.key === key && "sftp-dual-sort-active")}
        aria-pressed={pane.sort.key === key} onClick={() => pane.toggleSort(key)}>
        {t(lang, key === "name" ? "sftpSortName" : "sftpSortSize")}{pane.sort.key === key && (pane.sort.asc ? " ↑" : " ↓")}
      </button>)}
    </div>
  </div>;
}
