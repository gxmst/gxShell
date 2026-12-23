import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Check, Command, Edit3, Play, Plus, Search, Trash2, Zap } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { t } from "../../i18n";
import { useActiveIndicator } from "../../hooks/useActiveIndicator";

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
};

export function CommandPanel(props: CommandPanelProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [target, setTarget] = useState("active");
  const [ranId, setRanId] = useState("");
  const ranTimerRef = useRef<number | null>(null);
  const categoryStripRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => {
    if (ranTimerRef.current !== null) window.clearTimeout(ranTimerRef.current);
  }, []);
  const connectedTabs = useMemo(
    () => props.tabs.filter((tab) => tab.type !== "markdown" && tab.state === "connected"),
    [props.tabs],
  );
  const broadcastTabs = useMemo(() => connectedTabs.filter((tab) => !tab.local), [connectedTabs]);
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
    setRanId(cmd.id);
    if (ranTimerRef.current !== null) window.clearTimeout(ranTimerRef.current);
    ranTimerRef.current = window.setTimeout(() => {
      ranTimerRef.current = null;
      setRanId("");
    }, 950);
  };
  const canRun = target === "all" ? broadcastTabs.length > 0 : target === "active" ? !!props.active && props.active.state === "connected" && props.active.type !== "markdown" : connectedTabs.some((tab) => tab.id === target);

  return (
    <div className="panel-page command-panel">
      <div className="panel-page-header">
        <div className="panel-page-heading">
          <span className="panel-page-icon"><Command size={14} /></span>
          <span><strong>{t(props.locale, "cmd")}</strong><small>{t(props.locale, "commandTemplateCount", { count: `${filtered.length}/${props.commands.length}` })}</small></span>
        </div>
        <button className="panel-page-primary" onClick={props.onNew}><Plus size={12} /> {t(props.locale, "newCommand")}</button>
      </div>
      <div className="flex gap-2">
        <label className="relative flex-1 min-w-0">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input compact-input w-full command-search-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t(props.locale, "search")} />
        </label>
        <select className="input compact-input min-w-0 max-w-[45%]" value={target} onChange={(event) => setTarget(event.target.value)} title={t(props.locale, "runTarget")}>
          <option value="active">{t(props.locale, "activeSession")}</option>
          <option value="all">{t(props.locale, "allSshCount", { count: String(broadcastTabs.length) })}</option>
          {connectedTabs.map((tab) => <option key={tab.id} value={tab.id}>{tab.title}</option>)}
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
              <button className="mini-btn" disabled={!canRun} onClick={(event) => { event.stopPropagation(); run(cmd); }} title={target === "all" ? t(props.locale, "runAll") : t(props.locale, "run")}>
                {ranId === cmd.id ? <span className="action-feedback-pop"><Check size={10} /></span> : target === "all" ? <Zap size={10} /> : <Play size={10} />}
              </button>
              <button className="mini-btn" onClick={(event) => { event.stopPropagation(); props.onEdit(new types.CommandTemplate(cmd)); }}><Edit3 size={10} /></button>
              <button className="mini-btn danger" onClick={(event) => { event.stopPropagation(); props.onDelete(cmd.id); }}><Trash2 size={10} /></button>
            </div>
          </div>
        ))}
        {!filtered.length && <div className="panel-empty"><Command size={20} /><span>{query || activeCategory ? t(props.locale, "noMatchingCommands") : t(props.locale, "noCommandTemplates")}</span></div>}
      </div>
    </div>
  );
}
