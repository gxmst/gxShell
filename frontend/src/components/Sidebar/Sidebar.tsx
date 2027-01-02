import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { ArrowUpRight, Bot, ChevronDown, ChevronRight, Clock, Edit3, FileText, Folder, FolderOpen, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Play, Plus, Search, Server, Settings, Star, Trash2, X, Zap } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import { TraceRoute, PingHost, UpdateSidebarLayout } from "../../../wailsjs/go/app/App";
import type { AutomationActivityRecord, AutomationIndicator, Drawer, RecentMarkdownItem, RunbookLaunch, Tab, Toast } from "../../types";
import type { AppContextMenu } from "../../hooks/useTerminal";
import { drawerIcon } from "../../constants";
import { compareNames, stateClass } from "../../utils/format";
import { filterProfiles } from "../../utils/connectionAddress";
import { isHostTerminal, isRemoteSession, matchesEndpoint, tabLabel } from "../../utils/sessionIdentity";
import { isImeComposing } from "../../utils/ime";
import { handleTabKeyDown } from "../../utils/tabNavigation";
import { t, navLabel } from "../../i18n";
import { DocumentPanel } from "./DocumentPanel";
import { HostScopeButton } from "../TabBar/HostScopeButton";
import { tabHostKey } from "../TabBar/tabLayout";
import type { DocumentOutline } from "../../utils/documentPresentation";
import { MonitorPanel } from "../MonitorPanel/MonitorPanel";
import { FleetOverview } from "../MonitorPanel/FleetOverview";
import { NetworkPathCard } from "../NetworkPathCard/NetworkPathCard";
import { MemoryCard } from "../MemoryCard/MemoryCard";
import { MonitorDetailCard, type MonitorDetailKind } from "../MonitorDetailCard/MonitorDetailCard";
import { CliTrustIndicator } from "../CliTrustIndicator/CliTrustIndicator";
import { ServerOsIcon } from "../common/ServerOsIcon";
import { detectServerOs, type ServerOsType } from "../../utils/serverOs";
import { useActiveIndicator } from "../../hooks/useActiveIndicator";
import { useAnimatedPresence } from "../../hooks/useAnimatedPresence";

type FloatKey = "path" | "memory" | MonitorDetailKind;
type PrimaryNav = "connections" | "files" | "documents" | "tools";
type ServerSegment = "all" | "favorites" | "recent";

// Tool drawers are not part of the terminal startup path. Loading them on first
// use keeps the initial WebView bundle smaller without changing navigation.
const SftpPanel = lazy(() => import("../SftpPanel/SftpPanel").then((mod) => ({ default: mod.SftpPanel })));
const CommandPanel = lazy(() => import("../CommandPanel/CommandPanel").then((mod) => ({ default: mod.CommandPanel })));
const SettingsPanel = lazy(() => import("../SettingsPanel/SettingsPanel").then((mod) => ({ default: mod.SettingsPanel })));
const TunnelPanel = lazy(() => import("../TunnelPanel/TunnelPanel").then((mod) => ({ default: mod.TunnelPanel })));
const LogsPanel = lazy(() => import("../LogsPanel/LogsPanel").then((mod) => ({ default: mod.LogsPanel })));
const AiPanel = lazy(() => import("../AiPanel/AiPanel").then((mod) => ({ default: mod.AiPanel })));
const ContainerPanel = lazy(() => import("../ContainerPanel/ContainerPanel").then((mod) => ({ default: mod.ContainerPanel })));
const ServicePanel = lazy(() => import("../ServicePanel/ServicePanel").then((mod) => ({ default: mod.ServicePanel })));
const FirewallPanel = lazy(() => import("../FirewallPanel/FirewallPanel").then((mod) => ({ default: mod.FirewallPanel })));
const CronPanel = lazy(() => import("../CronPanel/CronPanel").then((mod) => ({ default: mod.CronPanel })));
const WebsitePanel = lazy(() => import("../WebsitePanel/WebsitePanel").then((mod) => ({ default: mod.WebsitePanel })));
const RecordingsPanel = lazy(() => import("../RecordingsPanel/RecordingsPanel").then((mod) => ({ default: mod.RecordingsPanel })));

function DrawerFallback() {
  return <div className="drawer-loading"><span className="drawer-loading-dot" /></div>;
}

const toolDrawers: Drawer[] = ["commands", "tunnels", "containers", "services", "firewall", "cron", "websites", "logs", "recordings"];

function ToolNavigation({ drawer, select, lang }: { drawer: Drawer; select: (item: Drawer) => void; lang: string }) {
  const strip = useRef<HTMLDivElement>(null);
  const indicator = useActiveIndicator(strip, ".subnav-chip-active", drawer);
  return (
    <div ref={strip} className="subnav-strip" data-indicator-ready={indicator.ready}>
      <span className={clsx("subnav-indicator", indicator.animated && "sliding-indicator-animated")} style={indicator.style} aria-hidden="true" />
      {toolDrawers.map((item) => (
        <button key={item} className={clsx("subnav-chip", drawer === item && "subnav-chip-active")} aria-pressed={drawer === item} onClick={() => select(item)} title={navLabel(item, lang)}>
          {drawerIcon(item, 13)}
          <span>{navLabel(item, lang)}</span>
        </button>
      ))}
    </div>
  );
}

function ServerGroupItems({ open, children }: { open: boolean; children: () => React.ReactNode }) {
  const items = useAnimatedPresence(open);
  return (
    <div className="srv-group-items" data-expanded={open}>
      {items.present && <div {...items.exitProps}>{children()}</div>}
    </div>
  );
}

const FOLDED_GROUPS_KEY = "gx:foldedServerGroups";
const MONITOR_COLLAPSED_KEY = "gx:monitorCollapsed";
const RECENT_SECTION_LIMIT = 24;

function primaryForDrawer(drawer: Drawer): PrimaryNav | "ai" | "settings" {
  if (drawer === "monitor") return "connections";
  if (drawer === "sftp") return "files";
  if (drawer === "documents") return "documents";
  if (drawer === "ai") return "ai";
  if (drawer === "settings") return "settings";
  return "tools";
}

export function Sidebar(props: {
  collapsed: boolean;
  setCollapsed: (value: boolean | ((value: boolean) => boolean)) => void;
  /** Starts a horizontal drag of the panel width. Owned by App, which holds the width. */
  onResizeStart?: (event: React.PointerEvent<HTMLDivElement>) => void;
  /** Restores the default panel width, bound to a double-click on the edge. */
  onResizeReset?: () => void;
  /** Keyboard resize: applied as a width delta in pixels (negative narrows). */
  onResizeAdjust?: (delta: number) => void;
  /** Current panel width and its clamp bounds, for the separator's aria-value*. */
  panelWidth?: number;
  panelWidthMin?: number;
  panelWidthMax?: number;
  setCtxMenu: (menu: AppContextMenu | null) => void;
  drawer: Drawer;
  setDrawer: (drawer: Drawer) => void;
  profiles: types.Profile[];
  commands: types.CommandTemplate[];
  settings: types.AppSettings | null;
  appInfo: Record<string, string>;
  active?: Tab;
  remotePath: string;
  remoteFiles: types.RemoteFile[];
  remoteError?: string;
  sftpBusy: boolean;
  markdownSiblings?: string[];
  markdownSiblingsBusy?: boolean;
  markdownSiblingsError?: string;
  documentOutline?: DocumentOutline;
  onRefreshMarkdownSiblings?: () => void;
  recentMarkdown?: RecentMarkdownItem[];
  onOpenMarkdownFile?: (path: string, match?: Tab["documentMatch"]) => void;
  onOpenRemoteMarkdownFile?: (sessionId: string, path: string) => void;
  onPickTextFile?: () => void;
  onNewMarkdown?: () => void;
  onOpenRecentMarkdown?: (item: RecentMarkdownItem) => void;
  onRemoveRecentMarkdown?: (id: string) => void;
  onNewProfile: () => void;
  onBulkProfiles?: () => void;
  onQuickConnect: () => void;
  onEditProfile: (profile: types.Profile) => void;
  onConnectProfile: (profile: types.Profile) => void;
  onToggleFavorite: (profile: types.Profile) => void;
  revokingCliTrustID?: string;
  onRevokeCliTrust?: (profileID: string) => void;
  onDeleteProfile: (id: string) => void;
  onImportProfiles: () => void;
  onImportOpenSSH: () => void;
  onExportProfiles: () => void;
  onExportBackup?: () => void;
  onImportBackup?: () => void;
  onOpenSearch: () => void;
  onStartMonitor: () => void;
  onRefreshSftp: (path?: string) => void;
  onOpenTerminalInDir?: (sessionId: string, path: string) => boolean | void | Promise<boolean | void>;
  onNotify: (text: string, tone?: Toast["tone"]) => void;
  onRunCommand: (command: types.CommandTemplate) => void;
  onOpenRunbooks?: (launch: RunbookLaunch) => void;
  onRunCommandInSession: (command: types.CommandTemplate, sessionId: string) => void;
  onRunCommandAll: (command: types.CommandTemplate) => void;
  onEditCommand: (command: types.CommandTemplate) => void;
  onDeleteCommand: (id: string) => void;
  onNewCommand: () => void;
  onSaveSettings: (settings: types.AppSettings) => void | Promise<void | types.AppSettings>;
  onOpenSettingsWindow?: () => void;
  onSelectTab?: (id: string) => void;
  onOpenSessionPanel?: (kind: "sftp" | "monitor", tab: Tab) => void;
  onSettingsDirtyChange?: (dirty: boolean, save: () => Promise<boolean>) => void;
  onOpenData: () => void;
  onPlayRecording: (name: string) => void;
  onExecContainer?: (container: types.ContainerInfo) => void;
  onOpenLog: (name: string, sessionLog?: boolean) => void;
  getTerminalLines: (id: string, lineCount: number) => string;
  activeTabId: string;
  tabs: Tab[];
  mainTabs?: Tab[];
  hostScope?: string;
  onHostScopeChange?: (scope: string) => void;
  profileStates?: Record<string, { state: string; count: number; error?: string }>;
  detectedOsMap?: Record<string, ServerOsType>;
  activityHistory?: AutomationActivityRecord[];
  automationByProfile?: Record<string, AutomationIndicator>;
}) {
  const lang = props.settings?.language || "en";
  const [customSplitPct, setCustomSplitPct] = useState<number | null>(() =>
    props.settings?.sidebarSplitPct ? props.settings.sidebarSplitPct : null,
  );
  const defaultSplitPct = props.profiles.length > 0 && props.profiles.length <= 4 ? 44 : 52;
  const splitPct = customSplitPct ?? defaultSplitPct;
  const [serverSegment, setServerSegment] = useState<ServerSegment>("all");
  const serverTabsId = useId();
  const [filterQuery, setFilterQuery] = useState("");
  const serverFilterRef = useRef<HTMLInputElement>(null);
  const serverListRef = useRef<HTMLDivElement>(null);
  const railNavRef = useRef<HTMLElement>(null);
  const segmentControlRef = useRef<HTMLDivElement>(null);
  const fleetSwitchRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef({ active: false, startY: 0, startPct: 0 });
  const splitRef = useRef(splitPct);
  splitRef.current = splitPct;

  const [floats, setFloats] = useState<Record<FloatKey, boolean>>({ path: false, memory: false, cpu: false, disk: false, network: false });

  // Folded server groups, persisted across launches.
  const [foldedGroups, setFoldedGroups] = useState<Set<string>>(() => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(FOLDED_GROUPS_KEY) || "null");
      if (Array.isArray(parsed)) return new Set(parsed.filter((item): item is string => typeof item === "string"));
    } catch {
      /* unreadable storage falls back to expanded groups */
    }
    return new Set();
  });
  const [monitorCollapsed, setMonitorCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(MONITOR_COLLAPSED_KEY) !== "false";
    } catch {
      return true;
    }
  });
  const [monitorView, setMonitorView] = useState<"current" | "fleet">("current");
  const connectedSshTabs = useMemo(
    () => props.tabs.filter(isRemoteSession),
    [props.tabs],
  );
  const showFleetSwitch = connectedSshTabs.length >= 2;
  const activeMonitorView = showFleetSwitch && monitorView === "fleet" ? "fleet" : "current";
  const inConnectionsView = primaryForDrawer(props.drawer) === "connections";
  const railIndicatorKey = !props.onOpenSettingsWindow && props.drawer === "settings" ? "settings" : primaryForDrawer(props.drawer);
  const railIndicator = useActiveIndicator(railNavRef, ".rail-btn-active", railIndicatorKey);
  const segmentIndicator = useActiveIndicator(
    segmentControlRef,
    ".segment-btn-active",
    inConnectionsView && props.profiles.length > 0 ? serverSegment : "",
  );
  const fleetIndicator = useActiveIndicator(
    fleetSwitchRef,
    ".fleet-mode-btn-active",
    inConnectionsView && showFleetSwitch && !monitorCollapsed ? activeMonitorView : "",
  );

  const toggleMonitorCollapsed = useCallback(() => {
    setMonitorCollapsed((previous) => {
      const next = !previous;
      try {
        localStorage.setItem(MONITOR_COLLAPSED_KEY, String(next));
      } catch {
        /* storage may be unavailable */
      }
      return next;
    });
  }, []);

  const [aiMounted, setAiMounted] = useState(props.drawer === "ai");

  useEffect(() => {
    if (props.drawer === "ai") setAiMounted(true);
  }, [props.drawer]);

  // A panel's request outlives the panel. The drawers below are keyed by
  // session, so switching hosts unmounts the old one - which is what keeps a
  // late reply out of the new host's list - but the closure that request was
  // issued from still holds the props it was called with, and a toast is not
  // React state: without this, a failure that arrived after the switch raised
  // an unlabelled "container not found" while a different host was on screen.
  // Compared against the session that owns the call, not the drawer, because
  // moving between drawers of the same host is not a change of subject.
  const activeSessionId = props.active?.id || "";
  const { onNotify } = props;
  const activeIdRef = useRef(activeSessionId);
  activeIdRef.current = activeSessionId;
  const notifyForSession = useMemo(() => {
    const ownerId = activeSessionId;
    return (text: string, tone?: Toast["tone"]) => {
      if (ownerId !== activeIdRef.current) return;
      onNotify(text, tone);
    };
  }, [activeSessionId, onNotify]);

  const lastConnectedValue = useCallback((profile: types.Profile) => {
    const value = Date.parse(String(profile.lastConnectedAt || ""));
    return Number.isFinite(value) && value > Date.UTC(1970, 0, 1) ? value : 0;
  }, []);

  const normalizedQuery = filterQuery.trim().toLowerCase();

  const filteredProfiles = useMemo(() => filterProfiles(props.profiles, normalizedQuery), [props.profiles, normalizedQuery]);

  // Grouped server list ("All" segment): no duplicate Favorites/Recent blocks above groups.
  const groupedSections = useMemo(() => {
    const byGroup = new Map<string, types.Profile[]>();
    filteredProfiles.forEach((profile) => {
      const raw = (profile.group || "").trim();
      const key = (!raw || raw.toLowerCase() === "default" || raw === "默认") ? "" : raw;
      const existing = byGroup.get(key);
      if (existing) existing.push(profile);
      else byGroup.set(key, [profile]);
    });
    // Named groups alphabetically; the unnamed default group sorts last.
    return Array.from(byGroup.keys())
      .sort((left, right) => (left === "" ? 1 : right === "" ? -1 : compareNames(left, right)))
      .map((key) => ({
        key: `group:${key}`,
        isDefault: key === "",
        label: key || t(lang, "defaultGroup"),
        profiles: (byGroup.get(key) || []).slice().sort((left, right) => (
          Number(right.favorite) - Number(left.favorite)
          || compareNames(left.name || left.host, right.name || right.host)
        )),
      }));
  }, [lang, filteredProfiles]);

  const favoriteProfiles = useMemo(
    () => filteredProfiles
      .filter((profile) => profile.favorite)
      .sort((left, right) => compareNames(left.name || left.host, right.name || right.host)),
    [filteredProfiles],
  );

  const recentProfiles = useMemo(
    () => filteredProfiles
      .filter((profile) => lastConnectedValue(profile) > 0)
      .sort((left, right) => lastConnectedValue(right) - lastConnectedValue(left))
      .slice(0, RECENT_SECTION_LIMIT),
    [lastConnectedValue, filteredProfiles],
  );

  const toggleGroup = useCallback((key: string) => {
    setFoldedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(FOLDED_GROUPS_KEY, JSON.stringify(Array.from(next)));
      } catch {
        /* storage can be unavailable; the fold still applies this session */
      }
      return next;
    });
  }, []);

  const openFloat = useCallback((key: FloatKey) => setFloats((prev) => ({ ...prev, [key]: true })), []);
  const closeFloat = useCallback((key: FloatKey) => setFloats((prev) => ({ ...prev, [key]: false })), []);

  useEffect(() => {
    if (props.settings?.sidebarSplitPct) {
      setCustomSplitPct(props.settings.sidebarSplitPct);
    }
  }, [props.settings?.sidebarSplitPct]);

  const onDragStart = useCallback((e: React.MouseEvent) => {
    dragRef.current = { active: true, startY: e.clientY, startPct: splitPct };
    e.preventDefault();
  }, [splitPct]);

  const onDragMove = useCallback((e: MouseEvent) => {
    if (!dragRef.current.active) return;
    const parent = document.querySelector(".side-content");
    if (!parent || parent.clientHeight <= 0) return;
    const dy = e.clientY - dragRef.current.startY;
    const maxPct = Math.max(20, Math.min(75, dragRef.current.startPct + (dy / parent.clientHeight) * 100));
    setCustomSplitPct(maxPct);
  }, []);

  const onDragEnd = useCallback(() => {
    // This listener is on window, so it fires for every mouseup in the app, not
    // just the divider drag. Without the guard, any click wrote settings.json
    // from a renderer snapshot that may be minutes old — re-running log-dir
    // retention and restarting every monitor poller for nothing.
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    if (props.settings) {
      UpdateSidebarLayout(0, Math.round(splitRef.current)).catch(() => {});
    }
  }, [props.settings]);

  useEffect(() => {
    const move = (e: MouseEvent) => onDragMove(e);
    const end = () => onDragEnd();
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
    };
  }, [onDragMove, onDragEnd]);

  const sidebarEl = useRef<HTMLElement>(null);
  const floatLeft = () => {
    if (sidebarEl.current) {
      const r = sidebarEl.current.getBoundingClientRect();
      return r.right + 8;
    }
    return 300;
  };

  const activePrimary = primaryForDrawer(props.drawer);
  const canBrowseRemote = isRemoteSession(props.active);
  const fileSessions = props.drawer === "sftp" && !canBrowseRemote && props.onSelectTab
    ? (props.mainTabs || props.tabs).filter(isRemoteSession) : [];
  const currentServer = props.active && isHostTerminal(props.active) ? props.active : undefined;
  const showMonitor = inConnectionsView && (!!currentServer || showFleetSwitch);
  useLayoutEffect(() => {
    if (!showMonitor || monitorCollapsed) return;
    const panel = sidebarEl.current?.querySelector<HTMLElement>(".side-content");
    if (!panel) return;
    // When the panes no longer fit, keep the expanded monitor in view unless
    // the user is working in the server list or its filter.
    const revealMonitor = () => {
      if (panel.querySelector(".side-panel-top:focus-within, .server-list:focus-within")) return;
      if (panel.scrollHeight > panel.clientHeight) panel.scrollTop = panel.scrollHeight;
    };
    revealMonitor();
    const observer = new ResizeObserver(revealMonitor);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [monitorCollapsed, showMonitor]);
  const hasAutomationActivity = useMemo(
    () => Object.values(props.automationByProfile || {}).some((activity) => activity.phase === "started"),
    [props.automationByProfile]
  );
  const titleText = {
    connections: t(lang, "connect"),
    files: t(lang, "files"),
    documents: t(lang, "documentsNav"),
    tools: t(lang, "navTools"),
  };
  const sectionKey = props.drawer === "ai" || props.drawer === "settings" ? props.drawer : activePrimary;
  const openPrimary = (nav: PrimaryNav) => {
    if (nav === "connections") props.setDrawer("monitor");
    if (nav === "files") props.setDrawer("sftp");
    if (nav === "documents") props.setDrawer("documents");
    if (nav === "tools") props.setDrawer(toolDrawers.includes(props.drawer) ? props.drawer : "commands");
  };
  // Rail behaviour follows the established activity-bar idiom: clicking the
  // section you are already in folds the panel away, clicking any other section
  // switches to it and unfolds. Without the unfold, clicking the rail while
  // collapsed would appear to do nothing.
  const activateSection = (isActive: boolean, open: () => void) => {
    if (isActive && !props.collapsed) {
      props.setCollapsed(true);
      return;
    }
    open();
    if (props.collapsed) props.setCollapsed(false);
  };
  const openProfileTools = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    props.setCtxMenu({
      x: Math.min(rect.left, window.innerWidth - 210),
      y: rect.bottom + 5,
      items: [
        ...(props.onBulkProfiles ? [{ label: t(lang, "bulkEditServers"), action: props.onBulkProfiles }] : []),
        { label: t(lang, "importProfiles"), action: props.onImportProfiles },
        { label: t(lang, "importOpenSSH"), action: props.onImportOpenSSH },
        { label: t(lang, "exportProfiles"), action: props.onExportProfiles },
      ],
    });
  };

  useEffect(() => {
    if (serverListRef.current) serverListRef.current.scrollTop = 0;
  }, [normalizedQuery, serverSegment]);

  const clearServerFilter = () => {
    setFilterQuery("");
    serverFilterRef.current?.focus();
  };

  const navigateServers = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented || isImeComposing(event) || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Escape" && filterQuery) {
      event.preventDefault();
      event.stopPropagation();
      clearServerFilter();
      return;
    }
    const fromFilter = event.target === serverFilterRef.current;
    const down = event.key === "ArrowDown" || (fromFilter && event.key === "Enter");
    if (!down && event.key !== "ArrowUp") return;
    const rows = Array.from(serverListRef.current?.querySelectorAll<HTMLButtonElement>(
      ".server-row-main:not(.srv-group-items[data-expanded=false] *)",
    ) || []);
    const index = rows.indexOf(event.target as HTMLButtonElement);
    if (!fromFilter && index === -1 && event.target !== serverListRef.current) return;
    event.preventDefault();
    if (!down && index === 0) {
      serverFilterRef.current?.focus();
      return;
    }
    const target = down ? index + 1 : (index < 0 ? rows.length : index) - 1;
    rows[target]?.focus();
  };

  const renderServerRow = (profile: types.Profile) => {
    const automation = props.automationByProfile?.[profile.id];
    const session = props.profileStates?.[profile.id];
    const mainTab = props.mainTabs?.find((tab) => tab.profileId === profile.id && matchesEndpoint(tab, profile) && tabHostKey(tab));
    const scope = mainTab && tabHostKey(mainTab);
    const isActiveTab = !!props.active && !props.active.local && props.active.profileId === profile.id && matchesEndpoint(props.active, profile);
    const isConnected = session?.state === "connected";
    const osType = detectServerOs(profile, props.detectedOsMap?.[profile.id]);
    const statusLabel = session?.state === "connected"
      ? t(lang, "serverStatusConnected")
      : session?.state === "connecting" || session?.state === "reconnecting" || session?.state === "restoring"
        ? t(lang, "connecting")
        : session?.state === "error"
          ? t(lang, "serverStatusError")
          : t(lang, "serverStatusDisconnected");
    // English needs a singular form; Chinese does not, so both keys carry the
    // same zh-CN text.
    const sessionCountTitle = session?.count
      ? t(lang, session.count === 1 ? "activeSessionCountOne" : "activeSessionCountMany", { count: String(session.count) })
      : undefined;
    const count = session?.count ? <span className="server-session-count" title={sessionCountTitle}>{session.count}</span> : null;
    const scopeButton = scope && props.onHostScopeChange && (
      <HostScopeButton
        host={profile.name || profile.host}
        scope={scope}
        selected={props.hostScope === scope}
        onChange={props.onHostScopeChange}
        lang={lang}
      >
        {count}
      </HostScopeButton>
    );
    const fullTarget = `${profile.username}@${profile.host}:${profile.port}`;
    return (
      <div
        key={profile.id}
        className={clsx(
          "server-row group",
          isActiveTab && "server-row-active",
          isConnected && "server-row-connected",
          automation && "server-row-automation",
          profile.color && `env-accent-${profile.color}`,
        )}
        title={`${profile.name ? `${profile.name}
` : ""}${fullTarget} (${statusLabel})`}
      >
        <button
          type="button"
          className="server-row-main"
          aria-label={`${t(lang, "connect")} ${profile.name || profile.host}, ${statusLabel}`}
          onClick={() => props.onConnectProfile(profile)}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.focus({ preventScroll: true });
            props.setCtxMenu({
              x: event.clientX, y: event.clientY,
              items: [
                { label: t(lang, "connect"), action: () => props.onConnectProfile(profile) },
                { label: t(lang, "editServer"), action: () => props.onEditProfile(profile) },
                { label: t(lang, profile.favorite ? "removeFavorite" : "addFavorite"), action: () => props.onToggleFavorite(profile) },
                { label: t(lang, "delete"), danger: true, action: () => props.onDeleteProfile(profile.id) },
              ],
            });
          }}
        >
          <span className="server-avatar" title={session ? `${statusLabel} · ${t(lang, session.count === 1 ? "sessionCountOne" : "sessionCountMany", { count: String(session.count) })}${session.error ? ` · ${session.error}` : ""}` : statusLabel}>
            <ServerOsIcon os={osType} size={20} />
            <span className={clsx("status-dot", stateClass(session?.state || "disconnected"))} />
          </span>
          <div className="server-row-text">
            <div className="server-title-line">
              <div className="server-title-group">
                <div className="server-title">{profile.name || profile.host}</div>
                {!scopeButton && count}
                {profile.favorite && <Star size={10} className="server-favorite-indicator" />}
              </div>
              {automation && <span className={clsx("automation-badge", `automation-${automation.source}`, automation.phase === "started" && "automation-running", automation.phase === "failed" && "automation-failed")}>{automation.source.toUpperCase()}</span>}
            </div>
            <div className="server-subtitle" title={fullTarget}>
              <span className="server-sub-user">{profile.username}@</span>
              <span className="server-sub-host">{profile.host}</span>
              {profile.port !== 22 && <span className="server-sub-port">:{profile.port}</span>}
              {profile.proxyJumpId && <ArrowUpRight size={10} className="inline ml-1 opacity-50" />}
            </div>
          </div>
        </button>
        {scopeButton}
        {props.onRevokeCliTrust && (
          <CliTrustIndicator
            key={profile.cliTrustUntil}
            profile={profile}
            locale={lang}
            revoking={props.revokingCliTrustID === profile.id}
            onRevoke={props.onRevokeCliTrust}
          />
        )}
        <div className="row-actions">
          <button className={clsx("mini-btn", profile.favorite && "favorite-active")} aria-label={profile.favorite ? t(lang, "removeFavorite") : t(lang, "addFavorite")} onClick={(event) => { event.stopPropagation(); props.onToggleFavorite(profile); }} title={profile.favorite ? t(lang, "removeFavorite") : t(lang, "addFavorite")}><Star size={12} fill={profile.favorite ? "currentColor" : "none"} /></button>
          <button className="mini-btn server-connect-action" aria-label={`${t(lang, "connect")} ${profile.name || profile.host}`} onClick={() => props.onConnectProfile(profile)} title={t(lang, "connect")}><Play size={13} /></button>
          <button className="mini-btn" aria-label={`${t(lang, "editServer")} ${profile.name || profile.host}`} onClick={() => props.onEditProfile(profile)} title={t(lang, "editServer")}><Edit3 size={13} /></button>
          <button className="mini-btn danger" aria-label={`${t(lang, "delete")} ${profile.name || profile.host}`} onClick={(e) => { e.stopPropagation(); props.onDeleteProfile(profile.id); }} title={t(lang, "delete")}><Trash2 size={12} /></button>
        </div>
      </div>
    );
  };

  return (
    <aside className="left-rail" ref={sidebarEl}>
      {/* The border between the panel and the terminal doubles as the resize
          grip. Hidden while collapsed: there is no panel to size then, and the
          rail's own toggle is what brings it back. */}
      {props.onResizeStart && props.onResizeAdjust && !props.collapsed && (
        <div
          className="rail-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t(lang, "resizeSidebar")}
          title={t(lang, "resizeSidebarHint")}
          tabIndex={0}
          aria-valuenow={props.panelWidth}
          aria-valuemin={props.panelWidthMin}
          aria-valuemax={props.panelWidthMax}
          onPointerDown={props.onResizeStart}
          onDoubleClick={props.onResizeReset}
          onKeyDown={(event) => {
            if (!props.onResizeAdjust) return;
            const RESIZE_STEP = 16;
            // Home/End target the clamp bounds, so they need the current value
            // to express the jump as the delta API the App-side handler takes.
            const target = event.key === "Home" ? props.panelWidthMin : event.key === "End" ? props.panelWidthMax : undefined;
            const delta = target !== undefined && props.panelWidth !== undefined
              ? target - props.panelWidth
              : event.key === "ArrowLeft" ? -RESIZE_STEP
              : event.key === "ArrowRight" ? RESIZE_STEP
              : 0;
            if (delta === 0) return;
            event.preventDefault();
            props.onResizeAdjust(delta);
          }}
        />
      )}
      <nav className="activity-rail" ref={railNavRef} data-indicator-ready={railIndicator.ready ? "true" : "false"} aria-label={t(lang, "primaryNavigation")}>
        <span
          className={clsx("rail-active-indicator", railIndicator.animated && "sliding-indicator-animated")}
          aria-hidden="true"
          style={railIndicator.style}
        />
        {(["connections", "files", "documents", "tools"] as PrimaryNav[]).map((item) => (
          <button
            key={item}
            type="button"
            className={clsx("rail-btn", activePrimary === item && "rail-btn-active")}
            aria-label={titleText[item]}
            aria-current={activePrimary === item ? "page" : undefined}
            title={titleText[item]}
            onClick={() => activateSection(activePrimary === item, () => openPrimary(item))}
          >
            {item === "connections" ? <Server size={17} /> : item === "files" ? <Folder size={17} /> : item === "documents" ? <FileText size={17} /> : drawerIcon("commands", 17)}
          </button>
        ))}
        <span className="rail-spacer" />
        <span className="rail-divider" aria-hidden="true" />
        <button
          type="button"
          className={clsx("rail-btn", props.drawer === "ai" && "rail-btn-active")}
          aria-label={navLabel("ai", lang)}
          aria-current={props.drawer === "ai" ? "page" : undefined}
          title={navLabel("ai", lang)}
          onClick={() => activateSection(props.drawer === "ai", () => props.setDrawer("ai"))}
        >
          <Bot size={17} />
          {hasAutomationActivity && <span className="automation-nav-dot" />}
        </button>
        <button
          type="button"
          className={clsx("rail-btn", !props.onOpenSettingsWindow && props.drawer === "settings" && "rail-btn-active")}
          aria-label={navLabel("settings", lang)}
          aria-current={!props.onOpenSettingsWindow && props.drawer === "settings" ? "page" : undefined}
          title={navLabel("settings", lang)}
          onClick={() => {
            if (props.onOpenSettingsWindow) {
              props.onOpenSettingsWindow();
              return;
            }
            activateSection(props.drawer === "settings", () => props.setDrawer("settings"));
          }}
        >
          <Settings size={17} />
        </button>
        <button
          type="button"
          className="rail-btn"
          aria-label={props.collapsed ? t(lang, "showSidebar") : t(lang, "collapse")}
          aria-expanded={!props.collapsed}
          title={props.collapsed ? t(lang, "showSidebar") : t(lang, "collapse")}
          onClick={() => props.setCollapsed((value) => !value)}
        >
          {props.collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      </nav>
      <section
        className={clsx("side-content", !inConnectionsView && "side-content-tool",
          inConnectionsView && !showMonitor && "side-content-servers",
          showMonitor && monitorCollapsed && "side-content-monitor-collapsed",
        )}
        ref={element => { if (element) element.inert = props.collapsed; }}
        data-section={sectionKey}
        style={showMonitor && !monitorCollapsed ? ({ ["--side-split" as string]: `${splitPct}%` } as React.CSSProperties) : undefined}
      >
        {activePrimary === "connections" && (
          <>
            <div className="side-panel-top">
              <div className="panel-head">
                <span className="panel-head-title">{t(lang, "servers")}</span>
                <span className="panel-head-count">{props.profiles.length}</span>
                <span className="panel-head-spacer" />
                <button type="button" className="icon-btn" onClick={props.onQuickConnect} aria-label={t(lang, "quickConnect")} title={t(lang, "quickConnect")}><Zap size={14} /></button>
                <button type="button" className="icon-btn" onClick={props.onOpenSearch} aria-label={t(lang, "search")} title={t(lang, "search")}><Search size={14} /></button>
                <button type="button" className="icon-btn" onClick={openProfileTools} aria-haspopup="menu" aria-label={t(lang, "profileTools")} title={t(lang, "profileTools")}><MoreHorizontal size={14} /></button>
                <button type="button" className="btn-primary panel-head-primary panel-head-icon-only" onClick={props.onNewProfile} aria-label={t(lang, "newConnection")} title={t(lang, "newConnection")}><Plus size={15} strokeWidth={2.25} /></button>
              </div>
              {props.profiles.length > 0 && (
                <div className="server-controls">
                  <label className="sidebar-filter">
                    <Search size={13} aria-hidden="true" />
                    <input
                      ref={serverFilterRef}
                      value={filterQuery}
                      onKeyDown={navigateServers}
                      onChange={(event) => setFilterQuery(event.target.value)}
                      aria-label={t(lang, "filterServers")}
                      placeholder={t(lang, "filterServersPlaceholder")}
                    />
                    {filterQuery && (
                      <button
                        type="button"
                        onClick={clearServerFilter}
                        aria-label={t(lang, "clearServerFilter")}
                        title={t(lang, "clearServerFilter")}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </label>
                  <div className="segment-control" ref={segmentControlRef} data-indicator-ready={segmentIndicator.ready ? "true" : "false"} role="tablist" aria-label={t(lang, "servers")} onKeyDown={handleTabKeyDown}>
                    <span
                      className={clsx("segment-indicator", segmentIndicator.animated && "sliding-indicator-animated")}
                      aria-hidden="true"
                      style={segmentIndicator.style}
                    />
                    {([
                      ["all", t(lang, "allGroups")],
                      ["favorites", t(lang, "favorites")],
                      ["recent", t(lang, "recentConnections")],
                    ] as const).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        id={`${serverTabsId}-${key}`}
                        aria-controls={`${serverTabsId}-panel`}
                        aria-selected={serverSegment === key}
                        tabIndex={serverSegment === key ? 0 : -1}
                        className={clsx("segment-btn", serverSegment === key && "segment-btn-active")}
                        onClick={() => setServerSegment(key)}
                      >
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="server-list" ref={serverListRef} onKeyDown={navigateServers} id={`${serverTabsId}-panel`} role={props.profiles.length ? "tabpanel" : undefined} aria-labelledby={props.profiles.length ? `${serverTabsId}-${serverSegment}` : undefined} tabIndex={props.profiles.length ? 0 : undefined}>
              <div className="server-list-transition ui-enter" key={serverSegment}>
                {props.profiles.length === 0 ? (
                  <div className="empty-state">
                    <div className="empty-state-icon"><Server size={22} /></div>
                    <div className="empty-state-title">{t(lang, "emptyServersTitle")}</div>
                    <div className="empty-state-text">{t(lang, "emptyServersHint")}</div>
                    <button className="btn-primary empty-state-action" onClick={props.onNewProfile}><Plus size={13} /> {t(lang, "newConnection")}</button>
                  </div>
                ) : serverSegment === "favorites" ? (
                  favoriteProfiles.length > 0 ? favoriteProfiles.map((profile) => renderServerRow(profile)) : (
                    <div className="server-list-empty">
                      <Star size={18} />
                      <span>{t(lang, normalizedQuery ? "noMatchingServers" : "noFavorites")}</span>
                      {normalizedQuery && <button type="button" className="btn-secondary" onClick={clearServerFilter}>{t(lang, "clearFilter")}</button>}
                    </div>
                  )
                ) : serverSegment === "recent" ? (
                  recentProfiles.length > 0 ? recentProfiles.map((profile) => renderServerRow(profile)) : (
                    <div className="server-list-empty">
                      <Clock size={18} />
                      <span>{t(lang, normalizedQuery ? "noMatchingServers" : "noRecentConnections")}</span>
                      {normalizedQuery && <button type="button" className="btn-secondary" onClick={clearServerFilter}>{t(lang, "clearFilter")}</button>}
                    </div>
                  )
                ) : groupedSections.length === 1 && groupedSections[0].isDefault ? (
                  groupedSections[0].profiles.map((profile) => renderServerRow(profile))
                ) : groupedSections.length > 0 ? (
                  groupedSections.map((section) => {
                    const folded = !normalizedQuery && foldedGroups.has(section.key);
                    return (
                      <div key={section.key} className="srv-group">
                        <button
                          type="button"
                          className="srv-group-head"
                          aria-expanded={!folded}
                          disabled={!!normalizedQuery}
                          onClick={() => toggleGroup(section.key)}
                          title={section.label}
                        >
                          <ChevronRight size={11} className={clsx("srv-group-chev", !folded && "srv-group-chev-open")} aria-hidden="true" />
                          <span className="srv-group-title">{section.label}</span>
                          <span className="srv-group-count">{section.profiles.length}</span>
                        </button>
                        <ServerGroupItems open={!folded}>
                          {() => section.profiles.map(renderServerRow)}
                        </ServerGroupItems>
                      </div>
                    );
                  })
                ) : (
                  <div className="server-list-empty">
                    <Search size={18} />
                    <span>{t(lang, "noMatchingServers")}</span>
                    <button type="button" className="btn-secondary" onClick={clearServerFilter}>{t(lang, "clearFilter")}</button>
                  </div>
                )}
              </div>
            </div>

            {showMonitor && !monitorCollapsed && <div className="split-handle" onMouseDown={onDragStart} />}

            {showMonitor && <div className={clsx("current-server-block", monitorCollapsed && "current-server-block-collapsed")}>
              <div className="section-title subtle current-server-title-bar">
                {showFleetSwitch && !monitorCollapsed && (
                  <div className="fleet-mode-switch" ref={fleetSwitchRef} data-indicator-ready={fleetIndicator.ready ? "true" : "false"} role="tablist" aria-label={t(lang, "fleetOverview")} onKeyDown={handleTabKeyDown}>
                    <span
                      className={clsx("fleet-mode-indicator", fleetIndicator.animated && "sliding-indicator-animated")}
                      aria-hidden="true"
                      style={fleetIndicator.style}
                    />
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeMonitorView === "current"} tabIndex={activeMonitorView === "current" ? 0 : -1}
                      className={clsx("fleet-mode-btn", activeMonitorView === "current" && "fleet-mode-btn-active")}
                      onClick={() => setMonitorView("current")}
                    >
                      {t(lang, "fleetSingle")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeMonitorView === "fleet"} tabIndex={activeMonitorView === "fleet" ? 0 : -1}
                      className={clsx("fleet-mode-btn", activeMonitorView === "fleet" && "fleet-mode-btn-active")}
                      onClick={() => setMonitorView("fleet")}
                    >
                      {t(lang, "fleetOverview")} ({connectedSshTabs.length})
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="current-server-toggle-btn" aria-expanded={!monitorCollapsed}
                  onClick={toggleMonitorCollapsed}
                  title={t(lang, monitorCollapsed ? "expandMonitor" : "collapseMonitor")}
                  aria-label={t(lang, monitorCollapsed ? "expandMonitor" : "collapseMonitor")}
                >
                  {(monitorCollapsed || !showFleetSwitch) && <span>{activeMonitorView === "fleet" ? `${t(lang, "fleetOverview")} (${connectedSshTabs.length})` : t(lang, "currentServer")}</span>}
                  <ChevronDown size={13} className={clsx("current-server-toggle-icon", monitorCollapsed && "current-server-toggle-collapsed")} />
                </button>
              </div>
              <div className="tool-body">
                {activeMonitorView === "fleet" && !monitorCollapsed ? (
                  <FleetOverview
                    tabs={connectedSshTabs}
                    activeTabId={props.activeTabId}
                    locale={lang}
                    onFocusTab={props.onSelectTab}
                    onOpenSftp={props.onOpenSessionPanel ? (tab) => props.onOpenSessionPanel!("sftp", tab) : undefined}
                    onOpenMonitor={props.onOpenSessionPanel ? (tab) => props.onOpenSessionPanel!("monitor", tab) : undefined}
                  />
                ) : (
                  <MonitorPanel
                    active={currentServer}
                    locale={lang}
                    collapsed={monitorCollapsed}
                    onExpand={toggleMonitorCollapsed}
                    onStart={props.onStartMonitor}
                    onCpuClick={currentServer ? () => openFloat("cpu") : undefined}
                    onPingClick={currentServer ? () => openFloat("path") : undefined}
                    onNetworkClick={currentServer ? () => openFloat("network") : undefined}
                    onDiskClick={currentServer ? () => openFloat("disk") : undefined}
                    onMemClick={currentServer ? () => openFloat("memory") : undefined}
                  />
                )}
              </div>
            </div>}
          </>
        )}

        {activePrimary !== "connections" && props.drawer !== "ai" && <div className={clsx("tool-body-full", props.drawer === "settings" && "settings-host", props.drawer === "documents" && "documents-host", props.drawer === "sftp" && "files-host", activePrimary === "tools" && "tools-host")} key={activePrimary}>
          {activePrimary === "tools" && <ToolNavigation drawer={props.drawer} select={props.setDrawer} lang={lang} />}
          <Suspense fallback={<DrawerFallback />}>
          {props.drawer === "documents" && <DocumentPanel
            active={props.active} siblings={props.markdownSiblings || []}
            busy={props.markdownSiblingsBusy} error={props.markdownSiblingsError}
            outline={props.documentOutline}
            recent={props.recentMarkdown || []} collapsed={props.collapsed} language={lang}
            host={props.active?.host || props.profiles.find((profile) => profile.id === props.active?.profileId)?.host}
            onOpen={props.onOpenMarkdownFile} onPick={props.onPickTextFile} onNew={props.onNewMarkdown} onRefresh={props.onRefreshMarkdownSiblings}
            onOpenRecent={props.onOpenRecentMarkdown} onRemoveRecent={props.onRemoveRecentMarkdown}
          />}
          {props.drawer === "sftp" && (
            <div className="file-workspace">
              {!canBrowseRemote ? (
                <>
                  <div className="panel-head">
                    <span className="panel-head-title">{titleText.files}</span>
                  </div>
                  {fileSessions.length ? <div className="file-session-picker">
                    <strong>{t(lang, "sftpChooseSession")}</strong>
                    {fileSessions.map(tab => <button key={tab.id} type="button" title={tabLabel(tab)} onClick={() => props.onSelectTab?.(tab.id)}>
                      <FolderOpen size={15} aria-hidden="true" />
                      <span>{tabLabel(tab)}</span>
                      <ChevronRight size={13} aria-hidden="true" />
                    </button>)}
                  </div> : <div className="file-workspace-empty">
                    <FolderOpen size={24} />
                    <span>{t(lang, "connectFirstSftp")}</span>
                    <button type="button" className="btn-secondary" onClick={props.profiles.length ? () => openPrimary("connections") : props.onQuickConnect}>
                      {t(lang, props.profiles.length ? "sftpChooseProfile" : "quickConnect")}
                    </button>
                  </div>}
                </>
              ) : (
                <div className="file-workspace-body">
                  <SftpPanel active={props.active} path={props.remotePath} files={props.remoteFiles} error={props.remoteError} busy={props.sftpBusy} locale={lang} onRefresh={props.onRefreshSftp} onNotify={props.onNotify} setCtxMenu={props.setCtxMenu} onOpenMarkdownFile={props.onOpenRemoteMarkdownFile} onOpenTerminalInDir={props.onOpenTerminalInDir} />
                </div>
              )}
            </div>
          )}
          {activePrimary === "tools" && (
            <>
              {/* Keyed by the session as well as the drawer. These panels issue
                  commands against a specific session and then write the reply
                  back into their own state, so a reply that arrives after the
                  user switched hosts must not land in the new host's list —
                  and a "force this through" dialog opened for host A must not
                  still be on screen (and confirmable) while host B is showing.
                  Remounting per session removes that whole class of leak. */}
              <div className="tool-panel-body" key={`${props.drawer}:${props.active?.id || ""}`}>
                {props.drawer === "commands" && <CommandPanel commands={props.commands} tabs={props.tabs} active={props.active} locale={lang} onOpenRunbooks={props.onOpenRunbooks} onRun={props.onRunCommand} onRunInSession={props.onRunCommandInSession} onRunAll={props.onRunCommandAll} onEdit={props.onEditCommand} onDelete={props.onDeleteCommand} onNew={props.onNewCommand} />}
                {props.drawer === "tunnels" && <TunnelPanel active={props.active} locale={lang} onNotify={notifyForSession} />}
                {props.drawer === "logs" && <LogsPanel locale={lang} onOpenLog={props.onOpenLog} activities={props.activityHistory || []} />}
                {props.drawer === "containers" && <ContainerPanel active={props.active} locale={lang} onNotify={notifyForSession} onExecContainer={props.onExecContainer} />}
                {props.drawer === "services" && <ServicePanel active={props.active} locale={lang} onNotify={notifyForSession} />}
                {props.drawer === "firewall" && <FirewallPanel active={props.active} locale={lang} onNotify={notifyForSession} />}
                {props.drawer === "cron" && <CronPanel active={props.active} locale={lang} onNotify={notifyForSession} />}
                {props.drawer === "websites" && <WebsitePanel active={props.active} locale={lang} onNotify={notifyForSession} />}
                {props.drawer === "recordings" && <RecordingsPanel locale={lang} onNotify={notifyForSession} onPlay={props.onPlayRecording} />}
              </div>
            </>
          )}
          {props.drawer === "settings" && props.settings && <SettingsPanel settings={props.settings} language={lang} onSave={props.onSaveSettings} onOpenData={props.onOpenData} dataDir={props.appInfo.dataDir || ""} onNotify={props.onNotify} onDirtyChange={props.onSettingsDirtyChange} onExportBackup={props.onExportBackup} onImportBackup={props.onImportBackup} />}
        </Suspense></div>}
        {aiMounted && (
          <div className="tool-body-full ai-persistent-host" style={{ display: props.drawer === "ai" ? undefined : "none" }}>
            <Suspense fallback={<DrawerFallback />}>
              <AiPanel locale={lang} onOpenRunbooks={props.onOpenRunbooks} onNotify={props.onNotify} getTerminalLines={props.getTerminalLines} activeTabId={props.activeTabId} tabs={props.tabs} />
            </Suspense>
          </div>
        )}
      </section>

      {floats.path && currentServer && (
        <NetworkPathCard
          sessionId={currentServer.id}
          initialLeft={floatLeft()}
          initialTop={60}
          locale={lang}
          onClose={() => closeFloat("path")}
          onTraceRoute={TraceRoute}
          onPingHost={PingHost}
        />
      )}

      {floats.memory && currentServer && (
        <MemoryCard
          sessionId={currentServer.id}
          initialLeft={floatLeft()}
          initialTop={60}
          locale={lang}
          onClose={() => closeFloat("memory")}
        />
      )}

      {currentServer && (["cpu", "disk", "network"] as MonitorDetailKind[]).map((kind) => floats[kind] ? (
        <MonitorDetailCard
          key={kind}
          kind={kind}
          sessionId={currentServer.id}
          initialLeft={floatLeft()}
          initialTop={kind === "cpu" ? 60 : kind === "disk" ? 90 : 120}
          locale={lang}
          onClose={() => closeFloat(kind)}
        />
      ) : null)}
    </aside>
  );
}
