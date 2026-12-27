import { useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { BookOpen, Command, Edit3, Play, Plus, Search, Trash2, Zap } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import type { RunbookLaunch, Tab } from "../../types";
import { t } from "../../i18n";
import { useActiveIndicator } from "../../hooks/useActiveIndicator";
import { isRemoteSession, tabLabel } from "../../utils/sessionIdentity";
import { commandTargetCount } from "../../utils/batchCommand";

type CommandPanelProps = {
  commands: types.CommandTemplate[];
  tabs: Tab[];
  active?: Tab;
  locale: string;
  onRun: (cmd: types.CommandTemplate) => void;
  onRunInSession: (cmd: types.CommandTemplate, sessionId: string) => void;
  onRunAll: (cmd: types.CommandTemplate) => void;
  onEdit: (cmd: types.CommandTemplate) => void;
  onDelete: (id: string) => void;
  onNew: () => void;
  onOpenRunbooks?: (launch: RunbookLaunch) => void;
};

export function CommandPanel(props: CommandPanelProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [target, setTarget] = useState("active");
  const categoryStripRef = useRef<HTMLDivElement>(null);
  const connectedTabs = useMemo(
    () => props.tabs.filter((tab) => tab.type !== "markdown" && tab.state === "connected"),
    [props.tabs],
  );
  const broadcastTabs = useMemo(() => connectedTabs.filter(isRemoteSession), [connectedTabs]);
  const categories = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const cmd of props.commands) {
      const name = String(cmd.category || "").trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        list.push(name);
      }
    }
    return list;
  }, [props.commands]);
  const activeCategory = category && categories.includes(category) ? category : "";
  const categoryIndicator = useActiveIndicator(categoryStripRef, ".cmd-category-chip-active", `${activeCategory}:${categories.length}`);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return props.commands.filter((cmd) => {
      if (activeCategory && String(cmd.category || "").trim() !== activeCategory) return false;
      if (!needle) return true;
      return [cmd.name, cmd.command, cmd.category, cmd.description, ...(cmd.tags || [])]
        .some((value) => String(value || "").toLowerCase().includes(needle));
    });
  }, [props.commands, query, activeCategory]);

  const run = (cmd: types.CommandTemplate) => {
    if (target === "all") props.onRunAll(cmd);
    else if (target === "active") props.onRun(cmd);
    else props.onRunInSession(cmd, target);
  };
  const runLabel = t(props.locale, target === "all" ? "runAll" : "run");
  const newLabel = t(props.locale, "newCommand");
  const canRun = target === "all" ? broadcastTabs.length > 0 : target === "active" ? !!props.active && props.active.state === "connected" && props.active.type !== "markdown" : connectedTabs.some((tab) => tab.id === target);

  return (
    <div className="panel-page command-panel">
      <div className="panel-page-header">
        <div className="panel-page-heading">
          <span className="panel-page-icon"><Command size={14} /></span>
          <span><strong>{t(props.locale, "cmd")}</strong><small>{t(props.locale, "commandTemplateCount", { count: `${filtered.length}/${props.commands.length}` })}</small></span>
        </div>
        <div className="panel-page-actions">
          {props.onOpenRunbooks && <button type="button" className="panel-page-primary" onClick={() => props.onOpenRunbooks?.({
            query: query.trim(), sessionId: target === "active" ? props.active?.id : target === "all" ? undefined : target,
          })}><BookOpen size={13} />{t(props.locale, "runbookTitle")}</button>}
          <button type="button" className="panel-page-primary" aria-label={newLabel} title={newLabel} onClick={props.onNew}>
            <Plus size={13} /><span>{newLabel}</span>
          </button>
        </div>
      </div>
      <div className="flex gap-2">
        <label className="relative flex-1 min-w-0">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input compact-input w-full command-search-input" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t(props.locale, "search")} placeholder={t(props.locale, "search")} />
        </label>
        <select className="input compact-input min-w-0 max-w-[45%]" value={target} onChange={(event) => setTarget(event.target.value)} title={t(props.locale, "runTarget")}>
          <option value="active">{t(props.locale, "activeSession")}</option>
          <option value="all">{t(props.locale, "allSshCount", { count: commandTargetCount(props.locale, broadcastTabs) })}</option>
          {target !== "active" && target !== "all" && !canRun && <option value={target} disabled>{t(props.locale, "targetSessionDisconnected")}</option>}
          {connectedTabs.map((tab) => <option key={tab.id} value={tab.id}>{tabLabel(tab)}</option>)}
        </select>
      </div>
      {categories.length > 0 && (
        <div
          className="cmd-category-strip"
          ref={categoryStripRef}
          data-indicator-ready={categoryIndicator.ready ? "true" : "false"}
          role="tablist"
          aria-label={t(props.locale, "cmd")}
        >
          <span
            className={clsx("cmd-category-indicator", categoryIndicator.animated && "sliding-indicator-animated")}
            aria-hidden="true"
            style={categoryIndicator.style}
          />
          <button
            type="button"
            role="tab"
            aria-selected={!activeCategory}
            className={clsx("cmd-category-chip", !activeCategory && "cmd-category-chip-active")}
            onClick={() => setCategory("")}
          >
            {t(props.locale, "allGroups")}
          </button>
          {categories.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={activeCategory === item}
              className={clsx("cmd-category-chip", activeCategory === item && "cmd-category-chip-active")}
              onClick={() => setCategory(activeCategory === item ? "" : item)}
            >
              {item}
            </button>
          ))}
        </div>
      )}
      <div className="panel-list">
        {filtered.map((cmd) => (
          <div key={cmd.id} className="command-row panel-item">
            <span className="panel-item-icon"><Command size={12} /></span>
            <div className="panel-item-copy">
              <div className="panel-item-title">{cmd.name}</div>
              <div className="panel-item-meta">{cmd.command}</div>
            </div>
            <div className="panel-item-actions">
              <button className="mini-btn" disabled={!canRun} onClick={() => run(cmd)} title={runLabel} aria-label={runLabel + " · " + cmd.name}>
                {target === "all" ? <Zap size={10} /> : <Play size={10} />}
              </button>
              <button className="mini-btn" title={t(props.locale, "editCommand")} aria-label={t(props.locale, "editCommand") + " · " + cmd.name}
                onClick={() => props.onEdit(new types.CommandTemplate(cmd))}><Edit3 size={10} /></button>
              <button className="mini-btn danger" title={t(props.locale, "delete")} aria-label={t(props.locale, "delete") + " · " + cmd.name}
                onClick={() => props.onDelete(cmd.id)}><Trash2 size={10} /></button>
            </div>
          </div>
        ))}
        {!filtered.length && <div className="panel-empty"><Command size={20} /><span>{query || activeCategory ? t(props.locale, "noMatchingCommands") : t(props.locale, "noCommandTemplates")}</span></div>}
      </div>
    </div>
  );
}
