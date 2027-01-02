import clsx from "clsx";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Circle, CircleAlert, Columns2, CopyPlus, FileText, Funnel, GitCompareArrows, Grid2X2, KeyRound, List, PanelsTopLeft, Pin, PinOff, Plus, Radio, RefreshCw, Rows2, Search, Server, SlidersHorizontal, Square, SquareCheck, Terminal, X } from "lucide-react";
import type { AutomationIndicator, SplitDirection, Tab } from "../../types";
import { stateClass } from "../../utils/format";
import { ServerOsIcon } from "../common/ServerOsIcon";
import { detectServerOs, type ServerOsType } from "../../utils/serverOs";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { isImeComposing } from "../../utils/ime";
import { useAnimatedPresence } from "../../hooks/useAnimatedPresence";
import { isAttachedExecSession, isHostTerminal, matchesEndpoint, sessionProfile, tabLabel } from "../../utils/sessionIdentity";
import { HostScopeButton } from "./HostScopeButton";
import { TabStrip } from "./TabStrip";
import { closeTabTargets, filterTabsByHost, orderTabs, selectStripTabs, tabHostKey } from "./tabLayout";

function tabContext(tab: Tab, saved?: types.Profile) {
  const profile = sessionProfile(tab, saved);
  if (tab.type === "markdown") return [tab.markdownSource === "remote" && profile?.host ? `${profile.username || ""}@${profile.host}:${profile.port || 22}` : "", tab.remotePath || tab.filePath].filter(Boolean).join(" · ");
  return profile?.host ? `${profile.username || ""}@${profile.host}:${profile.port || 22}` : "";
}

function tabHostName(tab: Tab, saved?: types.Profile) {
  if (saved && matchesEndpoint(tab, saved)) return saved.name || saved.host || tab.title;
  if (tab.host) return [tab.username, tab.host].filter(Boolean).join("@") + ":" + (tab.port || 22);
  return tab.connectedName || tab.title;
}

function hasConnectionIssue(tab: Tab) {
  return tab.state === "error" || tab.state === "disconnected";
}

type TabBarProps = {
  tabs: Tab[];
  hostScope?: string;
  onHostScopeChange?: (scope: string) => void;
  activeTab: string;
  profiles: types.Profile[];
  detectedOsMap?: Record<string, ServerOsType>;
  onActive: (id: string, options?: { keepFocus?: boolean }) => void;
  onClose: (id: string) => void;
  onCloseMany?: (ids: string[]) => void | Promise<unknown>;
  closingTabs?: boolean;
  onReconnect: (tab: Tab) => void;
  onTearOff?: (tab: Tab) => void;
  onOpenPanel?: (kind: "sftp" | "monitor", tab: Tab) => void;
  onReorder?: (draggedId: string, targetId: string) => void;
  onSplitToggle?: (tabId: string, direction: SplitDirection) => void;
  onNewConnection?: () => void;
  onNewLocal?: () => void;
  localShells?: types.LocalShellOption[];
  onRequestLocalShells?: () => void;
  onNewLocalShell?: (shellId: string) => void;
  onDeployKey?: (tab: Tab) => void;
  onCompareDocuments?: (leftTab: Tab, rightTab: Tab, savedOnly: boolean) => void;
  onNewTerminal?: (tab: Tab) => void;
  onOpenMarkdown?: () => void;
  onRename?: (tab: Tab) => void;
  onTogglePin?: (tab: Tab) => void;
  rightAccessory?: ReactNode;
  broadcastInput?: boolean;
  broadcastAvailable?: boolean;
  onToggleBroadcast?: () => void;
  recording?: boolean;
  onToggleRecording?: (id: string) => void;
  automationActivity?: Record<string, AutomationIndicator>;
  dirtyTabIds?: string[];
  language?: string;
};

// The tab strip. It is mounted inside AppTopBar, so it owns no window chrome
// and no sidebar affordance: the activity rail is always visible and carries
// the only panel toggle.
export function TabBar({
  tabs, hostScope = "", onHostScopeChange, activeTab, profiles, detectedOsMap,
  onActive, onClose, onCloseMany, closingTabs, onReconnect, onTearOff, onOpenPanel,
  onReorder, onSplitToggle, onNewConnection, onNewLocal, localShells, onRequestLocalShells,
  onNewLocalShell, onDeployKey, onCompareDocuments, onNewTerminal, onOpenMarkdown,
  onRename, onTogglePin, rightAccessory, broadcastInput, broadcastAvailable, onToggleBroadcast,
  recording, onToggleRecording, automationActivity, dirtyTabIds, language,
}: TabBarProps) {
  const allTabs = useMemo(() => orderTabs(tabs), [tabs]);
  const orderedTabs = useMemo(() => filterTabsByHost(allTabs, hostScope), [allTabs, hostScope]);
  const active = orderedTabs.find((tab) => tab.id === activeTab);
  const terminalCount = orderedTabs.filter((tab) => tab.type !== "markdown").length;
  const pinnedTabs = orderedTabs.filter((tab) => tab.pinned);
  const regularTabs = orderedTabs.filter((tab) => !tab.pinned);
  const lang = language || "en";
  const dragRef = useRef<{ tabId: string; startX: number; startY: number; active: boolean } | null>(null);
  const tabsRef = useRef(orderedTabs);
  tabsRef.current = orderedTabs;
  const onTearOffRef = useRef(onTearOff);
  onTearOffRef.current = onTearOff;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const [dragState, setDragState] = useState<{ draggedId: string; overId: string | null } | null>(null);
  const dragStateRef = useRef(dragState);
  dragStateRef.current = dragState;

  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [tabsMenuOpen, setTabsMenuOpen] = useState(false);
  const [tabsQuery, setTabsQuery] = useState("");
  const [pinnedMenuOnly, setPinnedMenuOnly] = useState(false);
  const [tabsMenuPosition, setTabsMenuPosition] = useState({ left: 12, top: 40, maxHeight: 480 });
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [contextTabId, setContextTabId] = useState("");
  const [compareQuery, setCompareQuery] = useState("");
  const [compareSaved, setCompareSaved] = useState(false);
  const [contextPosition, setContextPosition] = useState({ left: 0, top: 0 });
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const newMenuButtonRef = useRef<HTMLButtonElement>(null);
  const tabsMenuButtonRef = useRef<HTMLButtonElement>(null);
  const pinnedMenuButtonRef = useRef<HTMLButtonElement>(null);
  const tabsFilterRef = useRef<HTMLInputElement>(null);
  const toolsMenuButtonRef = useRef<HTMLButtonElement>(null);
  const tabsLanesRef = useRef<HTMLDivElement>(null);
  const pendingTabFocus = useRef("");
  const [stripLayout, setStripLayout] = useState({ capacity: Infinity, compactPinned: false });
  const hasTabs = tabs.length > 0;
  const hasPinnedPicker = pinnedTabs.length > 0 && regularTabs.length > 0;
  const shownTabs = selectStripTabs(pinnedTabs, regularTabs, activeTab, stripLayout.capacity, hasPinnedPicker && stripLayout.compactPinned);
  const shownIds = new Set([...shownTabs.pinned, ...shownTabs.regular].map((tab) => tab.id));
  const hiddenTabs = tabs.filter((tab) => !shownIds.has(tab.id));
  const hiddenCount = hiddenTabs.length;
  const hiddenUnread = hiddenTabs.filter((tab) => tab.unread && tab.id !== activeTab).length;
  const hiddenIssues = hiddenTabs.filter(hasConnectionIssue).length;
  const tabStopId = active?.id ?? (shownTabs.pinned[0] || shownTabs.regular[0])?.id;
  const tabsMenuTitle = [
    hiddenCount ? t(lang, "tabsOverflowCount", { count: String(hiddenCount) }) : t(lang, "allTabs"),
    hiddenUnread && t(lang, "tabsHiddenUnread", { count: String(hiddenUnread) }),
    hiddenIssues && t(lang, "tabsHiddenIssues", { count: String(hiddenIssues) }),
  ].filter(Boolean).join("\n");

  useLayoutEffect(() => {
    const lanes = tabsLanesRef.current;
    if (!hasTabs || !lanes) return;
    const measure = () => {
      const style = getComputedStyle(lanes);
      const tabWidth = Number.parseFloat(style.getPropertyValue("--tab-width-min"));
      const gap = Number.parseFloat(style.columnGap) || 0;
      if (!tabWidth || !lanes.clientWidth) return;
      const capacity = Math.max(1, Math.floor((lanes.clientWidth + gap) / (tabWidth + gap)));
      const compactPinned = Boolean(pinnedMenuButtonRef.current?.offsetWidth);
      setStripLayout((previous) => previous.capacity === capacity && previous.compactPinned === compactPinned ? previous : { capacity, compactPinned });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(lanes);
    return () => observer.disconnect();
  }, [hasTabs, hasPinnedPicker]);

  const focusStripTab = useCallback((id: string) => {
    const buttons = tabsLanesRef.current?.querySelectorAll<HTMLButtonElement>(".tab-main");
    const button = Array.from(buttons ?? []).find((item) => item.closest<HTMLElement>(".tab")?.dataset.tabId === id);
    if (!button) return false;
    button.focus({ preventScroll: true });
    return true;
  }, []);

  // A keyboard selection can bring a previously hidden tab into the strip.
  useLayoutEffect(() => {
    if (activeTab && pendingTabFocus.current === activeTab && focusStripTab(activeTab)) pendingTabFocus.current = "";
  }, [activeTab, focusStripTab, stripLayout]);

  const profileByID = useMemo(() => new Map(profiles.map((profile) => [profile.id, profile])), [profiles]);
  const scopedTab = hostScope ? orderedTabs[0] : undefined;
  const scopeName = scopedTab ? tabHostName(scopedTab, profileByID.get(scopedTab.profileId)) : "";
  const clearScopeLabel = t(lang, "tabsClearHost", { host: scopeName });
  const dirtySet = useMemo(() => new Set(dirtyTabIds || []), [dirtyTabIds]);
  // The all-tabs picker is also the way out of a scope. Only the dedicated
  // pinned picker follows the narrower list represented by its counter.
  const filteredTabs = useMemo(() => {
    const query = tabsQuery.trim().toLocaleLowerCase();
    return (pinnedMenuOnly ? orderedTabs : allTabs).filter((tab) => {
      if (pinnedMenuOnly && !tab.pinned) return false;
      if (!query) return true;
      const profile = sessionProfile(tab, profileByID.get(tab.profileId));
      return [tabLabel(tab), tabContext(tab, profile), profile?.name, profile?.host, profile?.username, profile?.group].join(" ").toLocaleLowerCase().includes(query);
    });
  }, [allTabs, orderedTabs, tabsQuery, profileByID, pinnedMenuOnly]);
  const tabGroups = useMemo(() => {
    const groups = new Map<string, { key: string; title: string; scope: string; tabs: Tab[] }>();
    for (const tab of filteredTabs) {
      const scope = tabHostKey(tab);
      const key = scope ? "server:" + scope : tab.type === "markdown" ? "documents" : "local";
      if (!groups.has(key)) {
        const title = scope ? tabHostName(tab, profileByID.get(tab.profileId)) : t(lang, key === "documents" ? "documentsNav" : "localTerminal");
        groups.set(key, { key, scope, title, tabs: [] });
      }
      groups.get(key)!.tabs.push(tab);
    }
    return [...groups.values()];
  }, [filteredTabs, profileByID, lang]);
  const menuTabs = tabGroups.flatMap((group) => group.tabs);
  const contextTab = orderedTabs.find((tab) => tab.id === contextTabId);
  const tabsMenuPresence = useAnimatedPresence(tabsMenuOpen);
  const newMenuPresence = useAnimatedPresence(newMenuOpen);
  const toolsMenuPresence = useAnimatedPresence(toolsMenuOpen);
  const contextMenuPresence = useAnimatedPresence(contextTab);
  const visibleContextTab = contextMenuPresence.rendered;

  // Reopening during the exit reuses the same input, so autoFocus alone
  // would leave the keyboard on the toolbar after the first dismissal.
  useLayoutEffect(() => {
    if (tabsMenuOpen) tabsFilterRef.current?.focus();
  }, [tabsMenuOpen, pinnedMenuOnly]);

  const toggleTabsMenu = (event: React.MouseEvent<HTMLButtonElement>, pinnedOnly = false) => {
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    const width = Math.min(440, window.innerWidth - 24);
    const top = bounds.bottom + 7;
    setTabsMenuPosition({ left: Math.max(12, Math.min(bounds.right - width, window.innerWidth - width - 12)), top, maxHeight: Math.max(0, window.innerHeight - top - 12) });
    setNewMenuOpen(false); setToolsMenuOpen(false); setContextTabId(""); setTabsQuery("");
    setTabsMenuOpen((value) => !value || pinnedMenuOnly !== pinnedOnly);
    setPinnedMenuOnly(pinnedOnly);
  };

  useLayoutEffect(() => {
    const menu = contextMenuRef.current;
    if (!contextTabId || !menu) return;
    const rect = menu.getBoundingClientRect();
    setContextPosition((position) => {
      const next = { left: Math.max(8, Math.min(position.left, window.innerWidth - rect.width - 8)), top: Math.max(8, Math.min(position.top, window.innerHeight - rect.height - 8)) };
      return next.left === position.left && next.top === position.top ? position : next;
    });
  }, [contextTabId]);

  useEffect(() => {
    if (!newMenuOpen && !tabsMenuOpen && !toolsMenuOpen && !contextTabId) return;
    const close = (e: MouseEvent) => {
      const target = e.target;
      if (target instanceof Element && (!actionsRef.current?.contains(target) || target.closest(".activity-center"))) {
        setNewMenuOpen(false);
        setTabsMenuOpen(false);
        setToolsMenuOpen(false);
        setContextTabId("");
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeComposing(event) || event.defaultPrevented) return;
      event.preventDefault();
      const tabsTrigger = pinnedMenuOnly ? pinnedMenuButtonRef.current : tabsMenuButtonRef.current;
      const returnFocus = toolsMenuOpen ? toolsMenuButtonRef.current : tabsMenuOpen ? tabsTrigger : newMenuButtonRef.current;
      setNewMenuOpen(false);
      setTabsMenuOpen(false);
      setToolsMenuOpen(false);
      setContextTabId("");
      returnFocus?.focus();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [contextTabId, newMenuOpen, tabsMenuOpen, toolsMenuOpen, pinnedMenuOnly]);

  const onTabsMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    const target = event.target as HTMLElement;
    const input = target instanceof HTMLInputElement;
    if (input && event.key === "Enter" && menuTabs[0]) {
      event.preventDefault();
      onActive(menuTabs[0].id);
      setTabsMenuOpen(false);
      return;
    }
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".tab-overflow-main"));
    if (!buttons.length) return;
    const row = target.closest(".tab-overflow-row");
    const index = buttons.findIndex((button) => button.closest(".tab-overflow-row") === row);
    let next = -1;
    if (event.key === "ArrowDown") next = input ? 0 : (index + 1) % buttons.length;
    if (event.key === "ArrowUp") next = input ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length;
    if (!input && event.key === "Home") next = 0;
    if (!input && event.key === "End") next = buttons.length - 1;
    if (next < 0) return;
    event.preventDefault();
    buttons[next].focus();
    buttons[next].scrollIntoView?.({ block: "nearest" });
  };

  useEffect(() => {
    const close = () => { setTabsMenuOpen(false); setContextTabId(""); };
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, []);

  const activateTabByIndex = useCallback((index: number) => {
    const tab = orderedTabs[index];
    if (!tab) return;
    // Keep successive arrow keys on the strip as the active terminal changes.
    pendingTabFocus.current = focusStripTab(tab.id) ? "" : tab.id;
    onActive(tab.id, { keepFocus: true });
  }, [focusStripTab, onActive, orderedTabs]);

  const onTabKeyDown = useCallback((event: React.KeyboardEvent, index: number) => {
    if (isImeComposing(event)) return;
    const count = orderedTabs.length;
    let nextIndex = -1;
    if (event.key === "ArrowLeft") nextIndex = (index - 1 + count) % count;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % count;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = count - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    activateTabByIndex(nextIndex);
  }, [activateTabByIndex, orderedTabs.length]);

  const onTabMouseDown = useCallback((e: React.MouseEvent, tab: Tab) => {
    if (e.button !== 0) return;
    dragRef.current = { tabId: tab.id, startX: e.clientX, startY: e.clientY, active: false };
  }, []);

  useEffect(() => {
    const tabAtPoint = (x: number, y: number): string | null => {
      const el = document.elementFromPoint(x, y);
      const tabEl = el?.closest<HTMLElement>(".tab[data-tab-id]");
      const id = tabEl?.dataset.tabId;
      const dragging = tabsRef.current.find((tab) => tab.id === dragRef.current?.tabId);
      const target = tabsRef.current.find((tab) => tab.id === id);
      return target && !!target.pinned === !!dragging?.pinned ? target.id : null;
    };

    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (!d.active && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        d.active = true;
        setDragState({ draggedId: d.tabId, overId: null });
      }
      if (!d.active) return;
      const overId = tabAtPoint(e.clientX, e.clientY);
      const prev = dragStateRef.current;
      if (prev && prev.overId !== overId) {
        setDragState({ draggedId: d.tabId, overId: overId && overId !== d.tabId ? overId : null });
      }
    };
    const onUp = (e: MouseEvent) => {
      const d = dragRef.current;
      dragRef.current = null;
      if (d && d.active) {
        const tabbar = document.querySelector(".tabbar");
        const rect = tabbar?.getBoundingClientRect();
        const outside = rect && (e.clientY < rect.top || e.clientY > rect.bottom || e.clientX < rect.left || e.clientX > rect.right);
        if (outside) {
          const tab = tabsRef.current.find((t) => t.id === d.tabId);
          if (tab && tab.type !== "markdown" && onTearOffRef.current) {
            onTearOffRef.current(tab);
            setDragState(null);
            return;
          }
        } else {
          const targetId = tabAtPoint(e.clientX, e.clientY);
          if (targetId && targetId !== d.tabId && onReorderRef.current) {
            onReorderRef.current(d.tabId, targetId);
          }
        }
      }
      setDragState(null);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const renderTab = (tab: Tab) => {
    const index = orderedTabs.findIndex((item) => item.id === tab.id);
    const profile = sessionProfile(tab, profileByID.get(tab.profileId));
    const serverOs = profile ? detectServerOs(profile, detectedOsMap?.[profile.id]) : "server";
    const automation = automationActivity?.[tab.id];
    const hostInfo = tabContext(tab, profile);
    const label = tabLabel(tab);
    const numberSuffix = label === tab.title ? "" : label.slice(tab.title.length).trim();
    const full = [label, tab.type !== "markdown" && profile?.name !== tab.title ? profile?.name : "", hostInfo].filter(Boolean).join("\n");
    const tooltip = tab.error ? `${full}\n${tab.error}` : full;
    const isDragging = dragState?.draggedId === tab.id;
    const isDragOver = dragState?.overId === tab.id;
    const envColor = tab.type !== "markdown" && !tab.local ? (profile?.color || "") : "";
    return (
      <div
        key={tab.id}
        data-tab-id={tab.id}
        title={tooltip}
        className={clsx(
          "tab",
          tab.type === "markdown" ? "tab-kind-doc" : tab.local ? "tab-kind-local" : "tab-kind-ssh",
          envColor && `tab-env-${envColor}`,
          activeTab === tab.id && "tab-active",
          tab.unread && activeTab !== tab.id && "tab-unread",
          tab.pinned && "tab-pinned",
          automation && "tab-automation",
          isDragging && "tab-dragging",
          isDragOver && "tab-drag-over",
        )}
        onMouseDown={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            onClose(tab.id);
            return;
          }
          onTabMouseDown(e, tab);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setNewMenuOpen(false);
          setTabsMenuOpen(false);
          setToolsMenuOpen(false);
          setContextPosition({ left: event.clientX, top: event.clientY });
          setCompareQuery("");
          setCompareSaved(false);
          setContextTabId(tab.id);
        }}
      >
        <button className="tab-main" role="tab" aria-selected={activeTab === tab.id} aria-label={label} tabIndex={tabStopId === tab.id ? 0 : -1} onClick={() => onActive(tab.id)} onKeyDown={(event) => onTabKeyDown(event, index)}>
          {tab.type === "markdown" ? <span className="tab-doc-icon"><FileText size={12} /></span> : tab.local ? <Terminal size={13} className="text-accent shrink-0" /> : <span className="tab-server-icon" title={t(lang, tab.state === "connected" ? "serverStatusConnected" : tab.state === "error" ? "serverStatusError" : tab.state === "disconnected" ? "serverStatusDisconnected" : "terminalStateConnecting")}><ServerOsIcon os={serverOs} size={13} /><span className={clsx("status-dot", stateClass(tab.state))} /></span>}
          <span className="tab-title">{tab.title}</span>
          {numberSuffix && <span className="tab-number">{numberSuffix}</span>}
          {tab.pinned && <Pin size={10} className="tab-pin-mark" aria-label={t(lang, "tabPinned")} />}
          {tab.unread && activeTab !== tab.id && <span className="tab-unread-dot" title={t(lang, "tabNewOutput")} />}
          {dirtySet.has(tab.id) && <span className="tab-dirty-dot" title={t(lang, "tabUnsaved")} />}
          {automation && <span className={clsx("automation-badge tab-automation-badge", `automation-${automation.source}`, automation.phase === "started" && "automation-running", automation.phase === "failed" && "automation-failed")}>{automation.source.toUpperCase()}</span>}
        </button>
        <button className="tab-close" tabIndex={activeTab === tab.id ? 0 : -1} aria-label={`${t(lang, "close")} ${label}`} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onClose(tab.id); }}><X size={13} /></button>

      </div>
    );
  };

  const renderMenuTab = (tab: Tab) => {
    const label = tabLabel(tab);
    const issue = hasConnectionIssue(tab) ? t(lang, tab.state === "error" ? "serverStatusError" : "serverStatusDisconnected") : "";
    const context = tabContext(tab, profileByID.get(tab.profileId));
    const title = [label, context, issue, tab.error].filter(Boolean).join("\n");
    return (
      <div key={tab.id} className={clsx("tab-overflow-row", activeTab === tab.id && "active")}>
        <button className="tab-overflow-main" aria-label={label} title={title} onClick={() => { onActive(tab.id); setTabsMenuOpen(false); }}>
          {tab.type === "markdown" ? <FileText size={12} /> : tab.local ? <Terminal size={12} /> : <span className={clsx("status-dot", stateClass(tab.state))} />}
          <span className="tab-overflow-text">
            <strong>{label}</strong>
            <small><span className="tab-kind">{t(lang, tab.type === "markdown" ? "tabKindDocument" : "tabKindTerminal")}</span>{context}</small>
          </span>
          {tab.pinned && <Pin size={10} aria-label={t(lang, "tabPinned")} />}
          {issue && <CircleAlert className="tab-hidden-issues" size={13} aria-label={issue} />}
          {tab.unread && activeTab !== tab.id && <span className="tab-unread-dot" title={t(lang, "tabNewOutput")} />}
          {dirtySet.has(tab.id) && <span className="tab-dirty-dot" title={t(lang, "tabUnsaved")} />}
        </button>
        {(!hostScope || tabHostKey(tab) === hostScope) && (
          <button className="tab-overflow-close" aria-label={t(lang, "close") + " " + label} onClick={() => onClose(tab.id)}><X size={12} /></button>
        )}
      </div>
    );
  };

  return (
    <div className="tabbar" data-dragging={dragState ? "true" : "false"}>
      <div className="tabs-regions" role="tablist" aria-label={t(lang, "openTabs")}>
        {hasPinnedPicker && <div className={clsx("tabs-pinned-compact", active?.pinned && "active")}>
          <button ref={pinnedMenuButtonRef} className="tab-action" aria-label={t(lang, "pinnedTabs")} title={t(lang, "pinnedTabs")} aria-haspopup="dialog" aria-expanded={tabsMenuOpen && pinnedMenuOnly} onClick={(event) => toggleTabsMenu(event, true)} onKeyDown={(event) => onTabKeyDown(event, orderedTabs.findIndex((tab) => tab.id === activeTab))}><Pin size={13} /><span className="tab-count">{pinnedTabs.length}</span></button>
        </div>}
        <div className="tabs-lanes" ref={tabsLanesRef}>
          {shownTabs.pinned.length > 0 && <TabStrip pinned onlyPinned={!shownTabs.regular.length} activeTab={activeTab} orderKey={shownTabs.pinned.map((tab) => tab.id).join("|")}>{shownTabs.pinned.map(renderTab)}</TabStrip>}
          {shownTabs.regular.length > 0 && <TabStrip activeTab={activeTab} orderKey={shownTabs.regular.map((tab) => tab.id).join("|")}>{shownTabs.regular.map(renderTab)}</TabStrip>}
        </div>
      </div>
      <div className="tab-actions" ref={actionsRef}>
        {scopedTab && onHostScopeChange && (
          <button
            type="button"
            className="tab-action tab-host-clear"
            aria-label={clearScopeLabel}
            title={clearScopeLabel}
            onClick={() => {
              setTabsMenuOpen(false);
              setToolsMenuOpen(false);
              setNewMenuOpen(false);
              onHostScopeChange("");
            }}
          >
            <Funnel size={12} /><span>{scopeName}</span><X size={12} />
          </button>
        )}
        {hasTabs && <div className="relative">
          <button ref={tabsMenuButtonRef} className={clsx("tab-action tab-list-toggle", hiddenCount > 0 && "tab-list-overflow")} aria-label={t(lang, "allTabs")} aria-description={hiddenCount ? tabsMenuTitle : undefined} aria-haspopup="dialog" aria-expanded={tabsMenuOpen && !pinnedMenuOnly} onClick={(event) => toggleTabsMenu(event)} title={tabsMenuTitle}>
            <List size={14} />
            <span className="tab-count" data-max-count={`+${tabs.length}`}><span>{hiddenCount ? `+${hiddenCount}` : tabs.length}</span></span>
            {hiddenUnread > 0 && <span className="tab-unread-dot" />}
            {hiddenIssues > 0 && <CircleAlert className="tab-hidden-issues" size={12} />}
          </button>
          {tabsMenuPresence.present && <div className="tab-action-dropdown tab-overflow-dropdown" {...tabsMenuPresence.exitProps} role="dialog" aria-label={t(lang, "allTabs")} style={tabsMenuPosition} onClick={(event) => event.stopPropagation()} onKeyDown={onTabsMenuKeyDown}>
            <div className="tab-overflow-heading">{pinnedMenuOnly ? `${t(lang, "pinnedTabs")} · ${pinnedTabs.length}` : t(lang, "tabsCount", { count: String(tabs.length) })}</div>
            <label className="tab-overflow-filter"><Search size={13} /><input ref={tabsFilterRef} value={tabsQuery} onChange={(event) => setTabsQuery(event.target.value)} aria-label={t(lang, "filterTabs")} placeholder={t(lang, "filterTabs")} /></label>
            <div className="tab-overflow-list">
              {tabGroups.map((group) => <div className="tab-overflow-group" key={group.key}>
                <div className="tab-overflow-group-heading">
                  <strong>{group.title}</strong><span>{group.tabs.length}</span>
                  {group.scope && onHostScopeChange && <HostScopeButton
                    host={group.title}
                    scope={group.scope}
                    selected={group.scope === hostScope}
                    lang={lang}
                    onChange={(scope) => {
                      setTabsMenuOpen(false);
                      onHostScopeChange(scope);
                    }}
                  />}
                </div>
                {group.tabs.map(renderMenuTab)}
              </div>)}
              {!filteredTabs.length && <div className="tab-overflow-empty" role="status">{t(lang, "noMatchingTabs")}</div>}
            </div>
          </div>}
        </div>}
        <div className="relative">
          <button ref={newMenuButtonRef} className="tab-action" aria-label={t(lang, "new")} aria-haspopup="menu" aria-expanded={newMenuOpen} onClick={(e) => { e.stopPropagation(); setTabsMenuOpen(false); setToolsMenuOpen(false); setNewMenuOpen((v) => { const next = !v; if (next) onRequestLocalShells?.(); return next; }); }} title={t(lang, "new")}>
            <Plus size={14} />
            <ChevronDown size={10} className="opacity-50 ml-px" />
          </button>
          {newMenuPresence.present && (
            <div className="tab-action-dropdown" {...newMenuPresence.exitProps} role="menu" onClick={(e) => e.stopPropagation()}>
              {active && isHostTerminal(active) && profileByID.has(active.profileId) && onNewTerminal && <button className="tab-action-item" role="menuitem" onClick={() => { setNewMenuOpen(false); onNewTerminal(active); }}><CopyPlus size={12} />{t(lang, "openInNewTerminal")}</button>}
              <button className="tab-action-item" role="menuitem" onClick={() => { setNewMenuOpen(false); onNewConnection?.(); }}>
                <Server size={12} />
                {t(lang, "sshConnection")}
              </button>
              <button className="tab-action-item" role="menuitem" onClick={() => { setNewMenuOpen(false); onNewLocal?.(); }}>
                <Terminal size={12} />
                {t(lang, "localTerminal")}
              </button>
              {onNewLocalShell && localShells && localShells.length > 0 && (
                <div className="tab-shell-submenu">
                  <div className="tab-context-divider" />
                  <div className="tab-shell-heading">{t(lang, "localShellsLabel")}</div>
                  {localShells.map((shell) => (
                    <button
                      key={shell.id}
                      type="button"
                      className="tab-action-item tab-shell-item"
                      role="menuitem"
                      onClick={() => { setNewMenuOpen(false); onNewLocalShell(shell.id); }}
                    >
                      <Terminal size={11} />
                      <span className="truncate">{shell.label}</span>
                    </button>
                  ))}
                </div>
              )}
              <button className="tab-action-item" role="menuitem" onClick={() => { setNewMenuOpen(false); onOpenMarkdown?.(); }}>
                <FileText size={12} />
                {t(lang, "openDocument")}
              </button>
            </div>
          )}
        </div>
        <div className="relative">
          <button
            ref={toolsMenuButtonRef}
            className={clsx("tab-action tab-tools-toggle", toolsMenuOpen && "tab-action-on")}
            aria-label={t(lang, "terminalTools")}
            aria-haspopup="menu"
            aria-expanded={toolsMenuOpen}
            onClick={(e) => {
              e.stopPropagation();
              setTabsMenuOpen(false);
              setNewMenuOpen(false);
              setToolsMenuOpen((v) => !v);
            }}
            title={t(lang, "terminalTools")}
          >
            <SlidersHorizontal size={13} />
            {(broadcastInput || recording) && <span className="tab-tools-active-dot" />}
          </button>
          {toolsMenuPresence.present && (
            <div className="tab-action-dropdown tab-tools-popup" {...toolsMenuPresence.exitProps} role="menu" onClick={(e) => e.stopPropagation()}>
              <button
                className="tab-action-item"
                role="menuitem"
                disabled={!active || active.type === "markdown" || terminalCount < 2}
                onClick={() => { setToolsMenuOpen(false); if (active) onSplitToggle?.(active.id, "horizontal"); }}
                title={t(lang, "splitHorizontal")}
              >
                <Columns2 size={13} />
                <span>{t(lang, "splitHorizontal")}</span>
              </button>
              <button
                className="tab-action-item"
                role="menuitem"
                disabled={!active || active.type === "markdown" || terminalCount < 2}
                onClick={() => { setToolsMenuOpen(false); if (active) onSplitToggle?.(active.id, "vertical"); }}
                title={t(lang, "splitVertical")}
              >
                <Rows2 size={13} />
                <span>{t(lang, "splitVertical")}</span>
              </button>
              <button
                className="tab-action-item"
                role="menuitem"
                disabled={!active || active.type === "markdown" || terminalCount < 4}
                onClick={() => { setToolsMenuOpen(false); if (active) onSplitToggle?.(active.id, "grid"); }}
              ><Grid2X2 size={13} /><span>{t(lang, "fourPanes")}</span></button>
              <button
                className={clsx("tab-action-item", broadcastInput && "active")}
                role="menuitem"
                disabled={!broadcastAvailable && !broadcastInput}
                onClick={() => { setToolsMenuOpen(false); onToggleBroadcast?.(); }}
                title={t(lang, "broadcastToggle")}
              >
                <Radio size={13} />
                <span>{t(lang, "broadcastToggle")}</span>
                {broadcastInput && <span className="tab-tools-state-on">{t(lang, "tabToolsOn")}</span>}
              </button>
              <button
                className="tab-action-item"
                role="menuitem"
                disabled={!active || active.local || active.type === "markdown" || active.state !== "connected"}
                onClick={() => { setToolsMenuOpen(false); if (active) onToggleRecording?.(active.id); }}
                title={t(lang, recording ? "stopRecording" : "startRecording")}
              >
                <Circle size={13} fill={recording ? "currentColor" : "none"} />
                <span>{t(lang, recording ? "stopRecording" : "startRecording")}</span>
                {recording && <span className="tab-tools-state-rec">{t(lang, "tabToolsRecording")}</span>}
              </button>
              {onDeployKey && (
                <button
                  className="tab-action-item"
                  role="menuitem"
                  disabled={!active || active.local || active.type === "markdown" || isAttachedExecSession(active) || active.state !== "connected"}
                  onClick={() => { setToolsMenuOpen(false); if (active) onDeployKey(active); }}
                  title={t(lang, "deployKeyMenuItem")}
                >
                  <KeyRound size={13} />
                  <span>{t(lang, "deployKeyMenuItem")}</span>
                </button>
              )}
              <button
                className="tab-action-item"
                role="menuitem"
                disabled={!active || active.local || active.type === "markdown" || isAttachedExecSession(active)}
                onClick={() => { setToolsMenuOpen(false); if (active) onReconnect(active); }}
                title={t(lang, "reconnect")}
              >
                <RefreshCw size={13} />
                <span>{t(lang, "reconnect")}</span>
              </button>
            </div>
          )}
        </div>
        {rightAccessory}
      </div>
      {contextMenuPresence.present && visibleContextTab && <div className="tab-context-menu" {...contextMenuPresence.exitProps} ref={contextMenuRef} role="menu" style={contextPosition} onClick={(event) => event.stopPropagation()}>
        {onTearOff && visibleContextTab.type !== "markdown" && <button role="menuitem" onClick={() => { setContextTabId(""); onTearOff(visibleContextTab); }}><PanelsTopLeft size={12} />{t(lang, "detachTerminal")}</button>}
        {onOpenPanel && !visibleContextTab.local && visibleContextTab.type !== "markdown" && !isAttachedExecSession(visibleContextTab) && visibleContextTab.state === "connected" && (["sftp", "monitor"] as const).map(kind =>
          <button key={kind} role="menuitem" onClick={() => { setContextTabId(""); onOpenPanel(kind, visibleContextTab); }}><PanelsTopLeft size={12}/>{t(lang, kind === "sftp" ? "detachSftp" : "detachMonitor")}</button>)}
        {onNewTerminal && isHostTerminal(visibleContextTab) && profileByID.has(visibleContextTab.profileId) && <button role="menuitem" onClick={() => { setContextTabId(""); onNewTerminal(visibleContextTab); }}><CopyPlus size={12} />{t(lang, "openInNewTerminal")}</button>}
        {onCompareDocuments && visibleContextTab.type === "markdown" && (() => {
          const comparable = (tab: Tab) => tab.type === "markdown" && (tab.remotePath || tab.filePath) && !(tab.remotePath || tab.filePath || "").toLowerCase().endsWith(".pdf");
          if (!comparable(visibleContextTab)) return null;
          const candidates = allTabs.filter(tab => tab.id !== visibleContextTab.id && comparable(tab));
          if (candidates.length === 0) return null;
          const hasDraft = dirtySet.has(visibleContextTab.id) || candidates.some(tab => dirtySet.has(tab.id));
          const query = compareQuery.trim().toLowerCase();
          const description = (tab: Tab) => tabContext(tab, profileByID.get(tab.profileId));
          const matches = candidates.filter(tab => !query || (tab.title + " " + description(tab)).toLowerCase().includes(query));
          const compare = (other: Tab) => {
            setContextTabId("");
            onCompareDocuments(visibleContextTab, other, hasDraft && compareSaved);
          };
          return (
            <>
              <div className="tab-context-divider" />
              <div className="tab-shell-heading">{t(lang, "diffCompareWith")}</div>
              {hasDraft && <button role="menuitemcheckbox" aria-checked={compareSaved} onClick={() => setCompareSaved(!compareSaved)}>
                {compareSaved ? <SquareCheck size={13} aria-hidden="true" /> : <Square size={13} aria-hidden="true" />}
                {t(lang, "diffSavedOnly")}
              </button>}
              {(candidates.length > 6 || compareQuery) && <input className="input tab-compare-filter"
                aria-label={t(lang, "diffFilterDocuments")} placeholder={t(lang, "diffFilterDocuments")}
                value={compareQuery} onChange={event => setCompareQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key !== "Enter" || isImeComposing(event) || matches.length !== 1) return;
                  event.preventDefault();
                  compare(matches[0]);
                }} />}
              <div className="tab-compare-list">
                {matches.map(other => (
                  <button key={other.id} role="menuitem" title={description(other)} onClick={() => compare(other)}>
                    <GitCompareArrows size={12} />
                    <span className="truncate">{other.title}</span>
                    {!compareSaved && dirtySet.has(other.id) && <small>{t(lang, "diffDraft")}</small>}
                  </button>
                ))}
                {!matches.length && <div className="tab-shell-heading">{t(lang, "noMatchingFiles")}</div>}
              </div>
            </>
          );
        })()}
        {onRename && <button role="menuitem" onClick={() => { setContextTabId(""); onRename(visibleContextTab); }}>{t(lang, "renameTab")}</button>}
        {onTogglePin && <button role="menuitem" onClick={() => { setContextTabId(""); onTogglePin(visibleContextTab); }}>{visibleContextTab.pinned ? <PinOff size={12} /> : <Pin size={12} />}{t(lang, visibleContextTab.pinned ? "unpinTab" : "pinTab")}</button>}
        <button role="menuitem" onClick={() => { setContextTabId(""); onClose(visibleContextTab.id); }}><X size={12} />{t(lang, "close")}</button>
        {onCloseMany && <>
          <div className="tab-context-divider" />
          <button role="menuitem" disabled={closingTabs || !closeTabTargets(orderedTabs, visibleContextTab.id, "others").length} onClick={() => { setContextTabId(""); void onCloseMany(closeTabTargets(orderedTabs, visibleContextTab.id, "others")); }}>{t(lang, "closeOtherTabs")}</button>
          <button role="menuitem" disabled={closingTabs || !closeTabTargets(orderedTabs, visibleContextTab.id, "right").length} onClick={() => { setContextTabId(""); void onCloseMany(closeTabTargets(orderedTabs, visibleContextTab.id, "right")); }}>{t(lang, "closeTabsToRight")}</button>
        </>}
      </div>}
    </div>
  );
}
