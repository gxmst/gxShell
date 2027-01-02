import "./workbench-styles.css";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RunbookLaunch } from "./types";
import { types } from "../wailsjs/go/models";
import { ClearChangeAudit, ListChangeAudit, ListLocalShells, OpenConnectionWindow, OpenDockerExecTerminal, OpenSettingsWindow, FinishQuickConnection, TakeQuickConnection, OpenSessionPanel, OpenRemoteDocumentWindow, AnswerKeyboardInteractive, ApplyBackup, CloseWindow, CreateCommand, DeleteCommand, ExportProfiles, ImportOpenSSHConfig, ImportProfiles, IsRecording, ListCommands, OpenDataDir, ReadLocalFile, ReadLogFile, ReadRemoteTextFile, RegisterApprovalPanel, RevokeCliTrust, SendCommandToTerminal, StartMonitor, StartRecording, StopRecording, UpdateCommand, UpdateProfile } from "../wailsjs/go/app/App";
import type { ConnectionForm } from "./components/ConnectionWindow/ConnectionWindow";
import type { AutomationActivityEvent, AutomationActivityRecord, AutomationIndicator, CliApprovalEvent, Drawer, SplitDirection, SplitPane, Tab } from "./types";
import { useAppThemeSync } from "./hooks/useAppThemeSync";
import { useToasts } from "./hooks/useToasts";
import { useProfiles } from "./hooks/useProfiles";
import { useTerminal, type AppContextMenu, type TerminalPasteRequest } from "./hooks/useTerminal";
import { useTerminalOutputFlow, useTerminalOutputReplay } from "./hooks/useTerminalOutputFlow";
import { useSessions } from "./hooks/useSessions";
import { useWorkbenchTabs } from "./hooks/useWorkbenchTabs";
import { useSessionWindows } from "./hooks/useSessionWindows";
import { ShowWorkbench } from "../wailsjs/go/app/App";
import { useAppFileEvents } from "./hooks/useAppFileEvents";
import { useSidebarResize } from "./hooks/useSidebarResize";
import { useTerminalBroadcast } from "./hooks/useTerminalBroadcast";
import { useSftp } from "./hooks/useSftp";
import { useHotkeys } from "./hooks/useHotkeys";
import { useMarkdownTabs } from "./hooks/useMarkdownTabs";
import { useContextualSidebar } from "./hooks/useContextualSidebar";
import { usePersistedState } from "./hooks/usePersistedState";
import { useUpdateCheck } from "./hooks/useUpdateCheck";
import { useRenderedLinkGuard } from "./hooks/useRenderedLinkGuard";
import { Sidebar } from "./components/Sidebar/Sidebar";
import { AppTopBar } from "./components/AppTopBar/AppTopBar";
import { TabBar } from "./components/TabBar/TabBar";
import { filterTabsByHost, tabHostKey } from "./components/TabBar/tabLayout";
import { TerminalArea } from "./components/TerminalArea/TerminalArea";
import { NativeTerminalHost } from "./components/NativeTerminal/NativeTerminalHost";
import { CommandModal } from "./components/modals/CommandModal";
import { CommandVarsDialog } from "./components/modals/CommandVarsDialog";
import { DeployKeyDialog } from "./components/modals/DeployKeyDialog";
import { DiffModal } from "./components/MarkdownViewer/DiffModal";
import { detectEol } from "./utils/eol";
import { extractPlaceholderSpecs, fillPlaceholders, usesCommandDirectory, type CommandContext, type CommandPlaceholder } from "./utils/commandVars";
import { isDangerousProdCommand, isProdProfile } from "./utils/prodGuard";
import { useTerminalAlerts } from "./hooks/useTerminalAlerts";
import { SecretModal } from "./components/modals/SecretModal";
import { UnsavedChangesDialog } from "./components/modals/UnsavedChangesDialog";
import { KeyboardInteractiveDialog, type KiRequest } from "./components/modals/KeyboardInteractiveDialog";
import { GlobalSearchModal, TerminalSearchModal } from "./components/modals/SearchModals";
import { UpdateDialog } from "./components/modals/UpdateDialog";
import { ConfirmDialog } from "./components/modals/ConfirmDialog";
import { ToastStack } from "./components/ToastStack";
import { TransfersProvider } from "./hooks/TransfersProvider";
import { BrowserOpenURL, EventsOn } from "../wailsjs/runtime/runtime";
import { ReadSessionLogFile } from "../wailsjs/go/app/App";
import { reconcileSplit, replaceSplitIds, splitPaneIds } from "./utils/splitPane";
import { useNamedWorkspaces } from "./hooks/useNamedWorkspaces";
import { WorkspacesModal } from "./components/modals/WorkspacesModal";
import { BackupModal } from "./components/modals/BackupModal";
import { PanelsTopLeft } from "lucide-react";
import type { DocumentOutline } from "./utils/documentPresentation";
import { shellQuote } from "./utils/shellQuote";
import { paletteGroupLabel, t, type LangKey } from "./i18n";
import { AutomationResults, type AutomationSummary, executionSummaryTitle, formatAutomationTerminalEvent } from "./utils/automation";
import { CliApprovalQueue } from "./components/CliApprovalQueue/CliApprovalQueue";
import { PasteConfirmDialog } from "./components/modals/PasteConfirmDialog";
import { isHostTerminal, isRemoteSession, matchesEndpoint, sameLiveSession, sessionProfile, sessionTargetLabel, tabLabel, workbenchTabKey } from "./utils/sessionIdentity";
import { sameTerminalPasteTargets, terminalPasteTargets } from "./utils/terminalPaste";
import { TextInputDialog } from "./components/modals/TextInputDialog";
import { ActivityCenter } from "./components/ActivityCenter/ActivityCenter";
import { isValidOsType, saveStoredServerOs, type ServerOsType } from "./utils/serverOs";
import { OpenTerminalWindow } from "../wailsjs/go/app/App";
import { appThemes, themeDisplayName } from "./constants";
import { createDefaultActionRegistry, type ActionContext } from "./actions/actionRegistry";
import { PanelLeftOpen, Type as TypeIcon } from "lucide-react";
import { BatchCommandDialog, type BatchCommandRequest } from "./components/modals/BatchCommandDialog";
import { sameBatchTarget, sameBatchTargets, sendBatchCommandDetailed, type BatchCommandOptions, type ExecutionSummary } from "./utils/batchCommand";
import { commandTarget, sendCheckedCommand } from "./utils/terminalCommand";
import { ShortcutHelpDialog } from "./components/modals/ShortcutHelpDialog";
import { ContextMenu } from "./components/ContextMenu";
import { hasActiveOverlay, subscribeOverlays } from "./utils/overlayManager";

const RunbookDialog = lazy(() => import("./components/Runbooks/RunbookDialog"));

function App() {
  const {
    toasts,
    activities,
    unreadActivityCount,
    notify,
    recordActivity,
    dismissToast,
    setToastsPaused,
    markActivityRead,
    markAllActivitiesRead,
    removeActivity,
    clearActivities,
  } = useToasts({ attentionDurationMs: 7500 });
  const profileState = useProfiles(notify);
  const { settings: profileSettings, reload: profileReload, saveSettings: profileSaveSettings } = profileState;
  // Confirm dialogs and notifications all follow the settings language. `lang`
  // and `tr` exist so those call sites read as a key plus its parameters instead
  // of repeating the `settings?.language === "zh-CN"` ternary inline.
  const lang = profileSettings?.language || "en";
  const tr = useCallback((key: LangKey, params?: Record<string, string>) => t(lang, key, params), [lang]);
  const openConnectionForm = useCallback((kind: ConnectionForm, profile?: types.Profile) => {
    const label = { new: "newServer", edit: "editServer", quick: "quickConnect", bulk: "bulkEditServers" } as const;
    const title = profile ? tr(label[kind]) + " · " + (profile.name || profile.host) : tr(label[kind]);
    void OpenConnectionWindow(kind, profile?.id || "", title).catch(err => notify(String(err), "error"));
  }, [notify, tr]);
  const handleNewConnection = useCallback(() => openConnectionForm("new"), [openConnectionForm]);
  const handleQuickConnect = useCallback(() => openConnectionForm("quick"), [openConnectionForm]);
  const handleOpenGlobalSearch = useCallback(() => setGlobalSearchOpen(true), []);
  const updateCheck = useUpdateCheck();
  const [drawer, setDrawer] = usePersistedState<Drawer>("gx:drawer", "monitor");
  // Preferences only take effect on save, and leaving the drawer unmounts the
  // panel along with its draft. Everything that navigates the drawer goes
  // through requestDrawer below so the edits get a chance to be kept.
  const settingsDirtyRef = useRef<{ dirty: boolean; save: () => Promise<boolean> }>({ dirty: false, save: async () => true });
  const [settingsPrompt, setSettingsPrompt] = useState<{ next: Drawer } | null>(null);
  const handleSettingsDirtyChange = useCallback((dirty: boolean, save: () => Promise<boolean>) => {
    settingsDirtyRef.current = { dirty, save };
  }, []);
  const requestDrawer = useCallback((next: Drawer) => {
    if (next !== "settings" && settingsDirtyRef.current.dirty) {
      setSettingsPrompt({ next });
      return;
    }
    setDrawer(next);
  }, [setDrawer]);
  const [workspacesOpen, setWorkspacesOpen] = useState(false);
  const [backupMode, setBackupMode] = useState<"export" | "import" | null>(null);
  const backupBusyRef = useRef(false);
  const handleBackupBusyChange = useCallback((busy: boolean) => { backupBusyRef.current = busy; }, []);
  const [revokingCliTrustID, setRevokingCliTrustID] = useState("");
  const [commandModal, setCommandModal] = useState<types.CommandTemplate | null>(null);
  const [deleteProfileRequest, setDeleteProfileRequest] = useState<{ id: string; name: string } | null>(null);
  const [deleteCommandRequest, setDeleteCommandRequest] = useState<{ id: string; name: string } | null>(null);
  const [commandVars, setCommandVars] = useState<{ commandName: string; template: string; context: CommandContext; placeholders: string[]; placeholderSpecs: CommandPlaceholder[]; send: (command: string) => void } | null>(null);
  const [prodCommandConfirm, setProdCommandConfirm] = useState<{ commandName: string; command: string; targetTitle: string; run: () => Promise<void> } | null>(null);
  const [auditEntries, setAuditEntries] = useState<types.ChangeAuditEntry[]>([]);
  const auditRevision = useRef(0);
  const auditDuringClear = useRef<Set<string> | null>(null);
  const [localShells, setLocalShells] = useState<types.LocalShellOption[]>([]);
  const localShellsLoadedRef = useRef(false);
  const [deployKeyTab, setDeployKeyTab] = useState<Tab | null>(null);
  const [compareDiff, setCompareDiff] = useState<{ leftTitle: string; rightTitle: string; leftText: string; rightText: string; leftEol: string; rightEol: string } | null>(null);
  const markdownDraftsRef = useRef<Record<string, { text: string; eol: string }>>({});
  const comparisonRequest = useRef(0);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [terminalSearchOpen, setTerminalSearchOpen] = useState(false);
  const [terminalSearch, setTerminalSearch] = useState("");
  // The session the search bar acts on. Ctrl+F from a focused floating terminal
  // must search that terminal, not whichever tab is active in the main area.
  const [terminalSearchTab, setTerminalSearchTab] = useState("");
  const [terminalSearchResult, setTerminalSearchResult] = useState<{ id: string; index: number; count: number } | null>(null);
  const [zenMode, setZenMode] = useState(false);
  const toggleZenMode = useCallback(() => setZenMode(value => !value), []);
  const [replay, setReplay] = useState<string | null>(null);
  const [logViewer, setLogViewer] = useState<{ name: string; content: string } | null>(null);
  const logRequest = useRef(0);
  const dismissViewer = useCallback(() => {
    logRequest.current++;
    setLogViewer(null);
    setReplay(null);
  }, []);
  const { floatingTabIds, floatingTabIdsRef, detach, dock, prune, onSessionReplaced } = useSessionWindows(notify);
  const [requestedScope, setRequestedScope] = useState("");
  const [storedSplit, setSplitPane] = useState<SplitPane | null>(null);
  const [zoomedPane, setZoomedPane] = useState("");
  const layoutTabsRef = useRef<Tab[]>([]);
  const [ctxMenu, setCtxMenu] = useState<AppContextMenu | null>(null);
  const [pasteRequest, setPasteRequest] = useState<TerminalPasteRequest | null>(null);
  const [batchCommandRequest, setBatchCommandRequest] = useState<BatchCommandRequest | null>(null);
  const [runbook, setRunbook] = useState<RunbookLaunch | null>(null);
  const [batchCommandProgress, setBatchCommandProgress] = useState({ running: false, sent: 0, total: 0 });
  const [executionSummary, setExecutionSummary] = useState<ExecutionSummary | null>(null);
  const executionSummaryTimer = useRef<number | null>(null);
  const showExecutionSummary = useCallback((summary: ExecutionSummary) => {
    setExecutionSummary(summary);
    if (executionSummaryTimer.current !== null) window.clearTimeout(executionSummaryTimer.current);
    // Auto-dismiss completed or queued summaries after 9s; keep partial/failed visible until dismissed.
    if (summary.status === "succeeded" || summary.status === "queued") {
      executionSummaryTimer.current = window.setTimeout(() => {
        executionSummaryTimer.current = null;
        setExecutionSummary((current) => current?.id === summary.id ? null : current);
      }, 9000);
    }
  }, []);
  const dismissExecutionSummary = useCallback(() => {
    if (executionSummaryTimer.current !== null) {
      window.clearTimeout(executionSummaryTimer.current);
      executionSummaryTimer.current = null;
    }
    setExecutionSummary(null);
  }, []);
  useEffect(() => () => {
    if (executionSummaryTimer.current !== null) window.clearTimeout(executionSummaryTimer.current);
  }, []);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const batchCommandAbort = useRef<AbortController | null>(null);
  const [renameTabRequest, setRenameTabRequest] = useState<Tab | null>(null);
  const [activityCenterOpen, setActivityCenterOpen] = useState(false);
  const [windowMaximized, setWindowMaximized] = useState(false);
  const [fontSizeHud, setFontSizeHud] = useState<number | null>(null);
  const fontSizeHudTimer = useRef<number | null>(null);
  const [snippetBarOpen, setSnippetBarOpen] = usePersistedState("gx:snippetBarOpen", false);
  const toggleSnippetBar = useCallback(() => setSnippetBarOpen((v) => !v), [setSnippetBarOpen]);
  const [detectedOsMap, setDetectedOsMap] = useState<Record<string, ServerOsType>>({});
  const detectedOsRef = useRef<Map<string, ServerOsType>>(new Map());
  // Session ids currently recording. Backend owns the real state; this mirror
  // drives the TabBar toggle. Cleared for a session when it stops or closes.
  const [recordingIds, setRecordingIds] = useState<string[]>([]);
  const recordingCheckedRef = useRef<Set<string>>(new Set());
  const [automationActivity, setAutomationActivity] = useState<Record<string, AutomationIndicator>>({});
  const [activityHistory, setActivityHistory] = useState<AutomationActivityRecord[]>([]);
  const [automationResults] = useState(() => new AutomationResults());
  const [cliApprovals, setCliApprovals] = useState<CliApprovalEvent[]>([]);
  const automationRunningRef = useRef<Record<string, Map<string, AutomationIndicator["source"]>>>({});
  const automationClearTimers = useRef<Record<string, number>>({});
  const dirtyDocumentsRef = useRef<Record<string, { save: () => Promise<boolean>; discard?: () => Promise<void> }>>({});
  const [dirtyTabIds, setDirtyTabIds] = useState<string[]>([]);
  const [documentOutline, setDocumentOutline] = useState<{ tabId: string; outline: DocumentOutline } | null>(null);
  const handleDocumentOutlineChange = useCallback((tabId: string, outline: DocumentOutline | null) => {
    setDocumentOutline((current) => outline ? { tabId, outline } : current?.tabId === tabId ? null : current);
  }, []);
  const [unsavedPrompt, setUnsavedPrompt] = useState<{ tab: Tab; resolve: (close: boolean) => void } | null>(null);
  const [disconnectPrompt, setDisconnectPrompt] = useState<{ tab: Tab; resolve: (close: boolean) => void } | null>(null);

  const beforeCloseTab = useCallback((tab: Tab): boolean | Promise<boolean> => {
    if (dirtyDocumentsRef.current[tab.id]) {
      return new Promise<boolean>((resolve) => {
        setUnsavedPrompt({ tab, resolve });
      });
    }
    if (profileSettings?.confirmOnDisconnect && tab.state === "connected" && !tab.local && tab.type !== "markdown") {
      return new Promise<boolean>((resolve) => {
        setDisconnectPrompt({ tab, resolve });
      });
    }
    return true;
  }, [profileSettings?.confirmOnDisconnect]);

  const handleMarkdownDirtyChange = useCallback((id: string, dirty: boolean, save: () => Promise<boolean>, discard?: () => Promise<void>) => {
    if (dirty) dirtyDocumentsRef.current[id] = { save, discard };
    else delete dirtyDocumentsRef.current[id];
    setDirtyTabIds((prev) => {
      const has = prev.includes(id);
      if (dirty && !has) return [...prev, id];
      if (!dirty && has) return prev.filter((item) => item !== id);
      return prev;
    });
  }, []);
  const handleMarkdownDraftChange = useCallback((id: string, text: string | null, eol: string) => {
    if (text === null) delete markdownDraftsRef.current[id];
    else markdownDraftsRef.current[id] = { text, eol };
  }, []);

  const terminalBridge = useRef<{ disposeTerminal: (id: string) => void; activateTab: (id: string, markerId?: number) => void }>({
    disposeTerminal: () => undefined, activateTab: () => undefined,
  });
  const sessions = useSessions({
    profiles: profileState.profiles,
    notify,
    reload: profileReload,
    disposeTerminal: (id) => terminalBridge.current.disposeTerminal(id),
    floatingTabIds,
    isTabInScope: (tab) => !requestedScope || tabHostKey(tab) === requestedScope,
    onSelectExisting: (id) => terminalBridge.current.activateTab(id),
    onSessionReplaced,
    restoreWorkspace: profileSettings?.restoreWorkspace,
    language: profileSettings?.language,
    beforeCloseTab,
  });
  const {
    sessionsHydrated,
    activeTab: sessionActiveTab,
    setActiveTab: sessionSetActiveTab,
    setTabs: sessionSetTabs,
    restoreActiveTab: sessionRestoreActiveTab,
    isCurrentRuntimeEvent: sessionIsCurrentRuntimeEvent,
    closeTab: sessionCloseTab,
    closedTabCount: sessionClosedTabCount,
    reopenClosedTab: sessionReopenClosedTab,
    connectLocal: sessionConnectLocal,
    connectLocalShell: sessionConnectLocalShell,
    openAttachedSession: sessionOpenAttached,
    connectProfile: sessionConnectProfile,
    closeTabs: sessionCloseTabs,
    closingTabs: sessionClosingTabs,
    reconnectTab: sessionReconnectTab,
    reorderTabs: sessionReorderTabs,
    beginFocusRequest: sessionBeginFocusRequest,
    connectQuick: sessionConnectQuick,
    connectProfileWithSecrets: sessionConnectProfileWithSecrets,
    secretRequest: sessionSecretRequest,
    cancelSecretRequest: sessionCancelSecretRequest,
    submitSecret: sessionSubmitSecret,
    setSecretRequest: sessionSetSecretRequest,
  } = sessions;
  const { sessionTabs, sessionActive, mainTabs, visibleTabs, hostScope, mostRecentTab } = useWorkbenchTabs(
    sessions.tabs, sessionActiveTab, floatingTabIds, requestedScope,
  );
  useLayoutEffect(() => {
    if (hostScope !== requestedScope) setRequestedScope(hostScope);
  }, [hostScope, requestedScope]);
  const tabsRef = useRef(sessionTabs);
  tabsRef.current = sessionTabs;
  const actionTab = replay || logViewer ? undefined : sessionActive;
  useEffect(dismissViewer, [dismissViewer, sessionActiveTab]);
  const activeTabIdRef = useRef(sessionActiveTab);
  activeTabIdRef.current = sessionActiveTab;
  // Filtering and zoom only change presentation. Keep the complete layout for
  // restore, workspace snapshots, and reconciliation after a reconnect.
  const splitPane = useMemo(() => reconcileSplit(storedSplit, layoutTabsRef.current, sessionTabs, floatingTabIds),
    [storedSplit, sessionTabs, floatingTabIds]);
  useLayoutEffect(() => {
    layoutTabsRef.current = sessionTabs;
    if (storedSplit !== splitPane) setSplitPane(splitPane);
  }, [sessionTabs, splitPane, storedSplit]);
  const paneIds = splitPaneIds(splitPane);
  const scopedSplit = paneIds.every(id => visibleTabs.some(tab => tab.id === id)) ? splitPane : null;
  const activePane = scopedSplit && sessionActive && paneIds.includes(sessionActiveTab) ? workbenchTabKey(sessionActive) : "";
  const zoomed = !!zoomedPane && zoomedPane === activePane;
  const renderedSplit = activePane && !zoomed ? scopedSplit : null;
  const splitPaneRef = useRef(renderedSplit);
  splitPaneRef.current = renderedSplit;
  useLayoutEffect(() => {
    if (zoomedPane && !zoomed) setZoomedPane("");
  }, [zoomedPane, zoomed]);
  const visibleOutput = useMemo(() => {
    const ids = new Set(floatingTabIds);
    if (actionTab && actionTab.type !== "markdown") {
      ids.add(actionTab.id);
      const panes = splitPaneIds(renderedSplit);
      if (panes.includes(actionTab.id)) panes.forEach(id => ids.add(id));
    }
    return ids;
  }, [actionTab, floatingTabIds, renderedSplit]);
  const visibleOutputRef = useRef(visibleOutput);
  visibleOutputRef.current = visibleOutput;
  const previousSessionStates = useRef<Record<string, string>>({});

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const tab of sessionTabs) {
      if (tab.local || tab.type === "markdown") continue;
      const identity = workbenchTabKey(tab);
      next[identity] = tab.state;
      const previous = previousSessionStates.current[identity];
      if (!previous || previous === tab.state) continue;
      const severity = tab.state === "connected" ? "success" : tab.state === "error" ? "error" : tab.state === "connecting" || tab.state === "reconnecting" ? "info" : "warning";
      const stateText: Record<string, string> = {
        connected: tr("connectionStateConnected"),
        connecting: tr("connectionStateConnecting"),
        reconnecting: tr("connectionStateReconnecting"),
        restoring: tr("connectionStateRestoring"),
        disconnected: tr("connectionStateDisconnected"),
        error: tr("connectionStateError"),
      };
      recordActivity({
        text: tab.error || stateText[tab.state] || tab.state,
        title: tabLabel(tab),
        tone: severity,
        category: "connection",
        scope: identity,
        scopeLabel: tabLabel(tab),
        dedupeKey: `connection-state:${identity}:${tab.state}`,
        toast: false,
      });
    }
    previousSessionStates.current = next;
  }, [tr, recordActivity, sessionTabs]);

  const profileById = useMemo(
    () => new Map(profileState.profiles.map((p) => [p.id, p])),
    [profileState.profiles],
  );
  const prodSessionIds = useMemo(() => new Set(sessionTabs
    .filter(tab => isProdProfile(sessionProfile(tab, profileById.get(tab.profileId))))
    .map(tab => tab.id)), [sessionTabs, profileById]);
  const getSessionProdInfo = useCallback((sessionId: string) => {
    const tab = tabsRef.current.find((item) => item.id === sessionId);
    const address = tab && !tab.local ? sessionTargetLabel(tab, profileById.get(tab.profileId), lang) : tab?.title;
    const name = tab?.displayTitle && address && address !== tab.title ? tab.displayTitle + " · " + address : tab?.displayTitle || address;
    return { isProd: prodSessionIds.has(sessionId), name };
  }, [lang, prodSessionIds, profileById]);

  const {
    connectedSshTabs, batchTargets, broadcastTargets, connectedSshCount, excludedProdCount, includeProd, toggleIncludeProd,
    broadcastAvailable, broadcastRef, broadcastInput, handleToggleBroadcast, handleSendBroadcast,
  } = useTerminalBroadcast(sessionTabs, floatingTabIds, notify, tr, showExecutionSummary, profileById);

  const navigateTerminal = useCallback((id: string, markerId?: number) => terminalBridge.current.activateTab(id, markerId), []);
  const { commands: shellCommands, watchedTabIds, toggleWatchTab, onShellCommand, trackOutput } = useTerminalAlerts({
    tabs: sessionTabs, visible: visibleOutputRef, keywords: profileSettings?.terminal?.alertKeywords,
    automatic: profileSettings?.terminal?.notifyOnLongCommand, tr, navigate: navigateTerminal, notify, recordActivity,
  });

  // Drop recording flags for sessions that no longer exist (closed/disconnected).
  useEffect(() => {
    // A session records only while connected. Drop ids whose tab is gone OR is no
    // longer connected (the backend stops and finalizes the recording on
    // disconnect/error), so the toolbar toggle never shows a stale "recording"
    // state on a dropped session.
    const connected = new Set(
      sessionTabs.filter((tab) => tab.state === "connected").map((tab) => tab.id)
    );
    setRecordingIds((prev) => {
      const next = prev.filter((id) => connected.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [sessionTabs]);

  useEffect(() => {
    for (const tab of sessionTabs) {
      if (tab.local || tab.type === "markdown" || tab.state !== "connected" || recordingCheckedRef.current.has(tab.id)) continue;
      recordingCheckedRef.current.add(tab.id);
      IsRecording(tab.id).then((recording) => {
        if (recording) setRecordingIds((prev) => prev.includes(tab.id) ? prev : [...prev, tab.id]);
      }).catch(() => undefined);
    }
  }, [sessionTabs]);

  const toggleRecording = useCallback(async (sessionId: string) => {
    const tab = tabsRef.current.find((item) => item.id === sessionId);
    if (!tab || tab.local || tab.type === "markdown") return;
    const isRecording = recordingIds.includes(sessionId);
    try {
      if (isRecording) {
        const file = await StopRecording(sessionId);
        setRecordingIds((prev) => prev.filter((id) => id !== sessionId));
        notify(t(profileSettings?.language || "en", "recordingSaved", { name: file }), "success");
      } else {
        const title = tabLabel(tab) || "session";
        await StartRecording(sessionId, title);
        setRecordingIds((prev) => prev.includes(sessionId) ? prev : [...prev, sessionId]);
        notify(t(profileSettings?.language || "en", "recordingStarted"), "info");
      }
    } catch (err) {
      notify(String(err), "error");
    }
  }, [recordingIds, notify, profileSettings?.language]);

  const activeRecording = !!sessionActiveTab && recordingIds.includes(sessionActiveTab);

  const sftp = useSftp(sessionActive, drawer, text => {
    recordActivity({ text, tone: "error", category: "transfer", scope: sessionActive?.id, dedupeKey: text });
  });
  const { refreshSftp: sftpRefreshSftp } = sftp;

  // Clickable terminal links. Kept in a ref so useTerminal's per-terminal link
  // provider always calls the current handlers. openUrl opens the system browser;
  // openPath reveals the clicked path's directory in the SFTP drawer for the
  // session that produced the link, which matters in split view.
  const linkHandlersRef = useRef<{ openUrl: (url: string) => void; openPath: (sessionId: string, path: string) => void }>({ openUrl: () => undefined, openPath: () => undefined });
  linkHandlersRef.current = {
    openUrl: (url) => { BrowserOpenURL(url); },
    openPath: (sessionId, path) => {
      const tab = tabsRef.current.find((item) => item.id === sessionId);
      if (!isRemoteSession(tab)) return;
      const dir = path.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
      activateTab(sessionId);
      showDrawer("sftp");
      sftpRefreshSftp(dir, sessionId);
    },
  };

  const activeIsTerminal = !!sessionActive && sessionActive.type !== "markdown";
  useContextualSidebar(sessionActive, drawer, requestDrawer);
  const handleTerminalSearchResults = useCallback((id: string, index: number, count: number) => {
    setTerminalSearchResult({ id, index, count });
  }, []);
  const terminalPreferences = useMemo(() => new Map(profileState.profiles.map((profile) => [profile.id, profile.terminal])), [profileState.profiles]);
  const terminalOverrides = useMemo(() => Object.fromEntries(sessionTabs.flatMap((tab) => {
    const terminal = terminalPreferences.get(tab.profileId);
    return terminal ? [[tab.id, terminal]] : [];
  })), [sessionTabs, terminalPreferences]);
  const acknowledgeOutput = useTerminalOutputFlow();
  // Restored window IDs can arrive before ListSessions renders their hosts.
  // Attach each mirror once the corresponding DOM node is available.
  const detachedIds = useMemo(() => {
    const mounted = floatingTabIds.filter(id => sessionTabs.some(tab => tab.id === id));
    return mounted.length === floatingTabIds.length ? floatingTabIds : mounted;
  }, [floatingTabIds, sessionTabs]);
  const activeTerminal = useTerminal(sessionActiveTab, activeIsTerminal, profileSettings, notify, {
    splitPane: renderedSplit, broadcastRef, linkHandlersRef, setContextMenu: setCtxMenu, onSearchResults: handleTerminalSearchResults,
    onPasteRequest: setPasteRequest, terminalOverrides, detachedIds, onOutputConsumed: acknowledgeOutput,
    getSessionProdInfo, onShellCommand,
  });
  const { adjustFontSize: terminalAdjustFontSize, resetFontSize: terminalResetFontSize, getCurrentDirectory: terminalGetCurrentDirectory } = activeTerminal;
  const { writeOutput, commandToken, disposeTerminal, findNext, findPrev, focusTerminal, refitTerminal } = activeTerminal;
  // Transfer input in the same commit as the active pane. Even a short timer
  // can send the next key to the previously focused, still-mounted xterm.
  const tabFocusRequest = useRef<{ id: string; keepFocus?: boolean }>();
  const lastTerminal = useRef("");
  useLayoutEffect(() => {
    const id = actionTab && actionTab.type !== "markdown" ? actionTab.id : "";
    const changed = lastTerminal.current !== id;
    lastTerminal.current = id;
    const request = tabFocusRequest.current;
    tabFocusRequest.current = undefined;
    if (!id) {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused.closest(".terminal-host .xterm")) focused.blur();
      return;
    }
    if (request?.id === id ? request.keepFocus : !changed) return;
    if (!hasActiveOverlay()) {
      focusTerminal(id);
      return;
    }
    // Palette actions run before their dialog unregisters. A later selection
    // cancels this subscription before it can return focus to a stale pane.
    const unsubscribe = subscribeOverlays(() => {
      if (hasActiveOverlay()) return;
      unsubscribe();
      focusTerminal(id);
    });
    return () => {
      unsubscribe();
    };
  });
  const activateTab = useCallback((id: string, options: { keepFocus?: boolean; preserveSplit?: boolean } = {}) => {
    const target = tabsRef.current.find((tab) => tab.id === id);
    if (!target) {
      notify(tr("navigationTabClosed"), "info");
      return;
    }
    if (floatingTabIdsRef.current.includes(id)) {
      sessionBeginFocusRequest();
      void OpenTerminalWindow(id, tabLabel(target)).catch(error => notify(String(error), "error"));
      return;
    }
    dismissViewer();
    const split = splitPaneRef.current;
    if (split && !options.preserveSplit && target.type !== "markdown" && !splitPaneIds(split).includes(id)) {
      const ids = splitPaneIds(split);
      ids[Math.max(0, ids.indexOf(activeTabIdRef.current))] = id;
      setSplitPane(replaceSplitIds(split, ids));
    }
    tabFocusRequest.current = { id, keepFocus: options.keepFocus };
    sessionSetActiveTab(id);
    sessionSetTabs((items) => items.map((tab) => tab.id === id && tab.unread ? { ...tab, unread: false } : tab));
  }, [dismissViewer, floatingTabIdsRef, notify, sessionBeginFocusRequest, sessionSetActiveTab, sessionSetTabs, tr]);
  terminalBridge.current = {
    disposeTerminal,
    activateTab: (id, markerId) => {
      activateTab(id);
      if (markerId === undefined || floatingTabIdsRef.current.includes(id) || !tabsRef.current.some(tab => tab.id === id)) return;
      requestAnimationFrame(() => {
        if (activeTabIdRef.current === id && !activeTerminal.revealOutput(id, markerId)) notify(tr("shellOutputExpired"), "info");
      });
    },
  };
  const changeHostScope = useCallback((scope: string) => {
    const candidates = filterTabsByHost(mainTabs, scope);
    const target = mostRecentTab(candidates) || candidates[0];
    if (!target) return;
    setRequestedScope(scope);
    activateTab(target.id, { preserveSplit: true });
  }, [activateTab, mainTabs, mostRecentTab]);
  const togglePaneZoom = useCallback(() => {
    if (!activePane || !actionTab) return;
    tabFocusRequest.current = { id: actionTab.id };
    setZoomedPane(zoomed ? "" : activePane);
  }, [activePane, actionTab, zoomed]);
  const {
    effectiveSidebarWidth, sidebarResizing, beginSidebarResize, resetSidebarResize,
    adjustSidebarWidth, sidebarPanelMin, sidebarPanelMax, needsDocumentDrawer,
  } = useSidebarResize({ settings: profileSettings, tabsRef, refitTerminal });
  // A temporary drawer must not overwrite the regular workbench preference.
  const [preferredCollapsed, setPreferredCollapsed] = usePersistedState("gx:sidebarCollapsed", false);
  const [drawerCollapsed, setDrawerCollapsed] = useState(true);
  const documentDrawer = needsDocumentDrawer && sessionActive?.type === "markdown";
  const sidebarCollapsed = documentDrawer ? drawerCollapsed : preferredCollapsed;
  const setSidebarCollapsed = documentDrawer ? setDrawerCollapsed : setPreferredCollapsed;
  useEffect(() => { setDrawerCollapsed(true); }, [documentDrawer, sessionActiveTab]);
  // Explicit navigation should reveal the requested panel. Automatic tab
  // changes still use requestDrawer and respect the user's collapsed layout.
  const showDrawer = useCallback((next: Drawer) => {
    setZenMode(false);
    setSidebarCollapsed(false);
    requestDrawer(next);
  }, [requestDrawer, setSidebarCollapsed]);
  const openSettingsWindow = useCallback(() => {
    void OpenSettingsWindow(tr("settings")).catch(() => showDrawer("settings"));
  }, [showDrawer, tr]);

  const {
    markdownSiblings,
    markdownSiblingsBusy,
    markdownSiblingsError,
    refreshMarkdownSiblings,
    recentMarkdown,
    openMarkdownFile,
    rememberRemote,
    openMarkdownTarget,
    createMarkdown,
    handleOpenMarkdown,
    handleOpenRecentMarkdown,
    handleRemoveRecentMarkdown,
    handleOpenMarkdownSibling,
  } = useMarkdownTabs({
    tabs: sessionTabs,
    activeTab: sessionActiveTab,
    profiles: profileState.profiles,
    setTabs: sessionSetTabs,
    setActiveTab: sessionSetActiveTab,
    restoreActiveTab: sessionRestoreActiveTab,
    setDrawer: requestDrawer,
    notify,
    language: profileSettings?.language || "en",
  });

  // Language for toasts fired from long-lived event listeners; a ref avoids
  // resubscribing those listeners whenever the language setting changes.
  useEffect(() => EventsOn("connection:submit", async (id: string) => {
    let profile: types.Profile;
    try { profile = await TakeQuickConnection(id); }
    catch { return; } // The window closed or this request was already claimed.
    let message = "";
    try {
      if (profile.id.startsWith("quick-")) await sessionConnectQuick(profile);
      else await sessionConnectProfileWithSecrets(profile, profile.password || "", profile.privateKeyPassphrase || "");
    } catch (error) {
      message = String(error);
    }
    await FinishQuickConnection(id, message);
  }), [sessionConnectQuick, sessionConnectProfileWithSecrets]);

  const langRef = useRef(profileSettings?.language || "en");
  langRef.current = profileSettings?.language || "en";

  const handleConnectProfileById = useCallback((profileId: string) => {
    const profile = profilesRef.current.find((item) => item.id === profileId);
    if (profile) void sessionConnectProfile(profile);
  }, [sessionConnectProfile]);

  const { kiRequests, setKiRequests } = useAppFileEvents({
    openMarkdownFile, handleOpenMarkdown, setDrawer, onOpenSettings: openSettingsWindow, onConnectProfileById: handleConnectProfileById, handleNewConnection, notify,
    sessionIsCurrentRuntimeEvent, sessionTabs, language: lang,
  });

  useEffect(() => EventsOn("workspace:remote-opened", ({ id, path }: { id: string; path: string }) => {
    rememberRemote(id, path);
  }), [rememberRemote]);

  const handleTearOff = useCallback((tab: Tab) => {
    detach(tab.id);
    if (sessionActiveTab === tab.id) {
      const remaining = visibleTabs.filter(item => item.id !== tab.id);
      const next = mostRecentTab(remaining) || remaining[0] || mainTabs.find(item => item.id !== tab.id);
      sessionSetActiveTab(next?.id || "");
    }
    setTimeout(() => refitTerminal(tab.id), 50);
  }, [refitTerminal, sessionActiveTab, visibleTabs, mainTabs, mostRecentTab, sessionSetActiveTab, detach]);

  const handleDockFloating = useCallback((id: string) => {
    dock([id]);
    sessionSetActiveTab(id);
  }, [sessionSetActiveTab, dock]);

  const reconnectFloating = useCallback((tab: Tab) => {
    return sessionReconnectTab(tab, { preserveActiveTab: true });
  }, [sessionReconnectTab]);

  useEffect(() => {
    const tabIds = new Set(sessionTabs.map((t) => t.id));
    // A document or a CLI event may arrive before the initial session list.
    if (sessionsHydrated) prune(tabIds);
    setAutomationActivity((prev) => {
      const next = Object.fromEntries(Object.entries(prev).filter(([id]) => tabIds.has(id)));
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });
    for (const id of Object.keys(automationRunningRef.current)) {
      if (tabIds.has(id)) continue;
      delete automationRunningRef.current[id];
      if (automationClearTimers.current[id]) {
        window.clearTimeout(automationClearTimers.current[id]);
        delete automationClearTimers.current[id];
      }
    }
  }, [sessionTabs, sessionsHydrated, prune]);

  const outputSessionIds = useMemo(() => sessionTabs.filter(tab => tab.type !== "markdown").map(tab => tab.id), [sessionTabs]);
  const receiveTerminalOutput = useTerminalOutputReplay(outputSessionIds, writeOutput);

  useEffect(() => {
    const offData = EventsOn("terminal:data", (payload: { sessionId: string; data: string; seq?: number; outputOffset?: number; runtimeId?: string; generation?: number }) => {
      if (!sessionIsCurrentRuntimeEvent(payload)) return;
      receiveTerminalOutput(payload.sessionId, payload.data, payload.seq, payload.outputOffset);
      const visibleInWorkspace = visibleOutputRef.current.has(payload.sessionId);
      const userCanSeeOutput = document.visibilityState === "visible" && document.hasFocus() && visibleInWorkspace;
      if (!userCanSeeOutput) {
        sessionSetTabs((items) => {
          let changed = false;
          const next = items.map((tab) => {
            if (tab.id !== payload.sessionId || tab.unread) return tab;
            changed = true;
            return { ...tab, unread: true };
          });
          return changed ? next : items;
        });
      }
      trackOutput(payload.sessionId, payload.data, payload.outputOffset);
    });
    const offNotice = EventsOn("terminal:notice", (payload: { message?: string }) => {
      if (payload?.message) notify(payload.message, "info");
    });
    return () => {
      offData();
      offNotice();
    };
  }, [sessionIsCurrentRuntimeEvent, sessionSetTabs, receiveTerminalOutput, notify, trackOutput]);

  useEffect(() => {
    let active = true;
    const revision = auditRevision.current;
    const offAudit = EventsOn("audit:recorded", (entry: types.ChangeAuditEntry) => {
      if (!entry?.id) return;
      auditDuringClear.current?.add(entry.id);
      setAuditEntries(prev => {
        const index = prev.findIndex(item => item.id === entry.id);
        if (index < 0) return [entry, ...prev].slice(0, 200);
        if (prev[index].runbook?.review && !entry.runbook?.review) return prev;
        return prev.map((item, i) => i === index ? entry : item);
      });
    });
    void ListChangeAudit(200).then(items => {
      if (!active || revision !== auditRevision.current) return;
      setAuditEntries(current => {
        const seen = new Set(current.map(entry => entry.id));
        return [...current, ...(items || []).filter(entry => !seen.has(entry.id))].slice(0, 200);
      });
    }).catch(() => undefined);
    return () => { active = false; offAudit(); };
  }, []);

  useEffect(() => {
    // Only monitor probes identify the remote OS; terminal output is arbitrary.
    const offMonitor = EventsOn("monitor:update", (metrics: types.Metrics) => {
      if (!metrics?.sessionId || !isValidOsType(metrics.os)) return;
      const tab = tabsRef.current.find((t) => t.id === metrics.sessionId);
      const saved = tab && profilesRef.current.find(profile => profile.id === tab.profileId);
      if (tab && saved && matchesEndpoint(tab, saved) && detectedOsRef.current.get(tab.profileId) !== metrics.os) {
        const os = metrics.os;
        detectedOsRef.current.set(tab.profileId, os);
        saveStoredServerOs(tab.profileId, os);
        setDetectedOsMap((prev) => prev[tab.profileId!] === os ? prev : { ...prev, [tab.profileId!]: os });
      }
    });
    return () => offMonitor();
  }, []);

  const clearVisibleUnread = useCallback(() => {
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    const visible = visibleOutputRef.current;
    sessionSetTabs((items) => {
      let changed = false;
      const next = items.map((tab) => {
        if (!tab.unread || !visible.has(tab.id)) return tab;
        changed = true;
        return { ...tab, unread: false };
      });
      return changed ? next : items;
    });
  }, [sessionSetTabs]);

  useEffect(() => {
    clearVisibleUnread();
  }, [clearVisibleUnread, visibleOutput]);

  useEffect(() => {
    window.addEventListener("focus", clearVisibleUnread);
    document.addEventListener("visibilitychange", clearVisibleUnread);
    return () => {
      window.removeEventListener("focus", clearVisibleUnread);
      document.removeEventListener("visibilitychange", clearVisibleUnread);
    };
  }, [clearVisibleUnread]);

  useEffect(() => {
    // Retain only the summary for replay, never the terminal output payload.
    const publishResult = (summary: AutomationSummary) => {
      showExecutionSummary(summary);
      const { highlighted } = summary;
      const tone = highlighted.status === "failed" ? "error"
        : highlighted.status === "unverified" ? "warning"
        : highlighted.status === "cancelled" || summary.pending ? "info" : "success";
      recordActivity({
        text: summary.command,
        title: `${summary.source.toUpperCase()} · ${executionSummaryTitle(langRef.current, summary)}`,
        tone,
        category: "automation",
        scope: highlighted.sessionId,
        scopeLabel: highlighted.title,
        detail: highlighted.error,
        actions: [{
          id: "switch-tab", label: t(langRef.current, "switchToTab"),
          onClick: () => {
            setActivityCenterOpen(false);
            showExecutionSummary({ ...summary });
            activateTab(highlighted.sessionId);
          },
        }],
      }, `automation:${summary.id}`);
    };

    const offAutomation = EventsOn("terminal:automation", (event: AutomationActivityEvent) => {
      if (!event?.sessionId || !event.activityId) return;
      // A reconnect can overtake a completion. Finish the original batch but
      // keep the old transport's output and status out of the new terminal.
      const current = sessionIsCurrentRuntimeEvent(event);
      if (!current && !automationResults.isKnownBatchResult(event)) return;
      const tab = current && tabsRef.current.find((item) => item.id === event.sessionId);
      const title = tab ? tabLabel(tab) : undefined;
      const { payload, summary, duplicate } = automationResults.accept(event, title);
      if (duplicate) return;
      if (summary) publishResult(summary);
      if (!current) return;
      writeOutput(payload.sessionId, formatAutomationTerminalEvent(payload, commandToken(payload.sessionId)));
      setActivityHistory((previous) => [{
        ...payload,
        command: payload.command?.slice(0, 400),
        output: undefined,
        error: payload.error?.slice(0, 400),
        timestamp: Date.now(),
        title,
      }, ...previous].slice(0, 60));

      const running = automationRunningRef.current[payload.sessionId] || new Map<string, AutomationIndicator["source"]>();
      automationRunningRef.current[payload.sessionId] = running;
      if (payload.phase === "started") running.set(payload.activityId, payload.source);
      else running.delete(payload.activityId);

      const existingTimer = automationClearTimers.current[payload.sessionId];
      if (existingTimer) {
        window.clearTimeout(existingTimer);
        delete automationClearTimers.current[payload.sessionId];
      }

      const updatedAt = Date.now();
      const runningCount = running.size;
      const runningSources = Array.from(running.values());
      const runningSource = runningCount > 0
        ? runningSources[runningSources.length - 1] || payload.source
        : payload.source;
      const failedOnSession = summary?.targets.some(target => target.sessionId === payload.sessionId && target.status === "failed");
      setAutomationActivity((prev) => ({
        ...prev,
        [payload.sessionId]: {
          source: runningSource,
          phase: runningCount > 0 ? "started" : failedOnSession ? "failed" : payload.phase,
          running: runningCount,
          updatedAt,
        },
      }));

      if (runningCount === 0) {
        automationClearTimers.current[payload.sessionId] = window.setTimeout(() => {
          setAutomationActivity((prev) => {
            if (prev[payload.sessionId]?.updatedAt !== updatedAt) return prev;
            const next = { ...prev };
            delete next[payload.sessionId];
            return next;
          });
          delete automationClearTimers.current[payload.sessionId];
        }, 8000);
      }
    });
    return () => offAutomation();
  }, [activateTab, automationResults, recordActivity, sessionIsCurrentRuntimeEvent, showExecutionSummary, writeOutput, commandToken]);

  useEffect(() => {
    const offApproval = EventsOn("cli:approval", (payload: CliApprovalEvent) => {
      if (!payload?.id) return;
      setCliApprovals((previous) => {
        if (payload.phase !== "pending") return previous.filter((item) => item.id !== payload.id);
        const next = previous.filter((item) => item.id !== payload.id);
        return [...next, payload].slice(-8);
      });
    });
    return () => offApproval();
  }, []);

  useEffect(() => { void RegisterApprovalPanel(); }, []);

  // Rendered HTML — the Markdown preview, the AI assistant's replies, tool
  // output — can carry links, and the window is frameless, so following one
  // would replace the app with no way back. The document viewer routes its own
  // (it resolves relative paths against the file it is showing); this is the net
  // for everything else, including surfaces that have no handler of their own.
  const handleBlockedRenderedLink = useCallback(() => {
    notify(t(langRef.current, "linkBlocked"), "info");
  }, [notify]);
  useRenderedLinkGuard(handleBlockedRenderedLink);

  useEffect(() => () => {
    Object.values(automationClearTimers.current).forEach((timer) => window.clearTimeout(timer));
  }, []);

  // The close gate. Wails routes every close path — the top-bar button,
  // Alt+F4, the taskbar — through app:close-requested, because a DOM
  // beforeunload cannot reliably intercept a native quit; the confirmed path
  // finishes with CloseWindow. A tray quit also checks for open native
  // connection forms, whose drafts belong to their own renderers.
  const [quitConfirmOpen, setQuitConfirmOpen] = useState(false);
  const quitConfirmOpenRef = useRef(false);
  const [quitWithEditors, setQuitWithEditors] = useState(false);
  const commandDirtyRef = useRef(false);
  const handleCommandDirtyChange = useCallback((dirty: boolean) => { commandDirtyRef.current = dirty; }, []);
  useEffect(() => {
    const offCloseRequest = EventsOn("app:close-requested", (hasEditors = false) => {
      if (backupBusyRef.current) {
        notify(tr("waitForBackupBeforeClose"), "info");
        return;
      }
      const hasUnsavedWork =
        Object.keys(dirtyDocumentsRef.current).length > 0 ||
        settingsDirtyRef.current.dirty ||
        hasEditors ||
        commandDirtyRef.current;
      if (!hasUnsavedWork) {
        CloseWindow();
        return;
      }
      // Repeated requests while the dialog is up (a second Alt+F4) must not
      // stack prompts or quit behind the user's back.
      if (quitConfirmOpenRef.current) return;
      setQuitWithEditors(hasEditors);
      quitConfirmOpenRef.current = true;
      setQuitConfirmOpen(true);
    });
    return () => offCloseRequest();
  }, [notify, tr]);

  // Keyboard tab navigation walks the tab strip, so it has to see the same order
  // and the same membership the strip shows: torn-off terminals live in their own
  // windows and are not in it.

  const activateTabByOffset = useCallback((offset: number) => {
    const visible = visibleTabs;
    if (!visible.length) return;
    const current = visible.findIndex((tab) => tab.id === sessionActiveTab);
    // Wrap around; from an unknown/floating active tab, step in from the edge.
    const next = current === -1
      ? (offset > 0 ? 0 : visible.length - 1)
      : (current + offset + visible.length) % visible.length;
    const target = visible[next];
    activateTab(target.id);
  }, [activateTab, visibleTabs, sessionActiveTab]);

  const activateTabByIndex = useCallback((index: number) => {
    const target = visibleTabs[index];
    if (!target) return;
    activateTab(target.id);
  }, [activateTab, visibleTabs]);

  const togglePinTab = useCallback((tab: Tab) => {
    sessionSetTabs((items) => {
      const next = items.map((item) => item.id === tab.id ? { ...item, pinned: !item.pinned } : item);
      return [...next.filter((item) => item.pinned), ...next.filter((item) => !item.pinned)];
    });
  }, [sessionSetTabs]);

  const namedWorkspaces = useNamedWorkspaces({
    sessions, profiles: profileState.profiles, floating: floatingTabIds, split: splitPane,
    setSplit: split => {
      setRequestedScope("");
      setZoomedPane("");
      setSplitPane(split);
    },
    dock,
    language: profileSettings?.language || "en",
  });
  const workspaceEligible = mainTabs.filter((tab) => tab.type === "markdown"
    ? tab.markdownSource !== "remote" && !!tab.filePath
    : isHostTerminal(tab) && profileState.profiles.some((profile) => profile.id === tab.profileId && matchesEndpoint(tab, profile))).length;

  // Split toggling moved up here with the tab strip. Toggling off refits both
  // panes after the layout settles; toggling on picks the neighbour that is not
  // already the active tab so the split never pairs a tab with itself.
  const handleSplitToggle = useCallback((tabId: string, direction: SplitDirection) => {
    const visible = visibleTabs.filter((tab) => tab.type !== "markdown");
    if (!visible.some((tab) => tab.id === tabId)) return;
    setZoomedPane("");
    const current = scopedSplit;
    if (current?.direction === direction && splitPaneIds(current).includes(tabId)) {
      setSplitPane(null);
      window.setTimeout(() => splitPaneIds(current).forEach(refitTerminal), 80);
      return;
    }
    if (direction === "grid") {
      const ids = [tabId, ...visible.filter((tab) => tab.id !== tabId).map((tab) => tab.id)].slice(0, 4);
      if (ids.length < 4) return;
      setSplitPane({ left: ids[0], right: ids[1], bottom: [ids[2], ids[3]], direction, ratio: 0.5, rowRatio: 0.5 });
      return;
    }
    const other = visible.find((tab) => tab.id !== tabId && tab.id !== activeTabIdRef.current);
    const rightId = other?.id || visible.find((tab) => tab.id !== tabId)?.id;
    if (!rightId) return;
    setSplitPane({ left: tabId, right: rightId, direction, ratio: 0.5 });
    window.setTimeout(() => { refitTerminal(tabId); refitTerminal(rightId); }, 120);
  }, [refitTerminal, scopedSplit, visibleTabs]);

  // ── Sidebar width ─────────────────────────────────────────────────────────
  // Runtime font changes are deliberately session-local: they update every
  // open xterm immediately without rewriting preferences until the user saves
  // the terminal settings. A small HUD makes the otherwise invisible action
  // discoverable and confirms the effective (clamped) value.
  const showFontSizeHud = useCallback((value: number) => {
    setFontSizeHud(value);
    if (fontSizeHudTimer.current !== null) window.clearTimeout(fontSizeHudTimer.current);
    fontSizeHudTimer.current = window.setTimeout(() => {
      fontSizeHudTimer.current = null;
      setFontSizeHud(null);
    }, 1400);
  }, []);

  useEffect(() => () => {
    if (fontSizeHudTimer.current !== null) window.clearTimeout(fontSizeHudTimer.current);
  }, []);

  const adjustTerminalFontSize = useCallback((delta: number) => {
    if (!sessionActive || sessionActive.type === "markdown") return;
    showFontSizeHud(terminalAdjustFontSize(delta));
  }, [terminalAdjustFontSize, sessionActive, showFontSizeHud]);

  const resetTerminalFontSize = useCallback(() => {
    if (!sessionActive || sessionActive.type === "markdown") return;
    showFontSizeHud(terminalResetFontSize());
  }, [terminalResetFontSize, sessionActive, showFontSizeHud]);

  const reopenClosedTab = useCallback(async () => {
    const hadClosedTab = sessionClosedTabCount > 0;
    const restored = await sessionReopenClosedTab();
    if (!restored && !hadClosedTab) {
      notify(tr("noClosedTabs"), "info");
    }
  }, [notify, tr, sessionClosedTabCount, sessionReopenClosedTab]);

  const renameActiveTab = useCallback(() => {
    const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
    if (tab) setRenameTabRequest(tab);
  }, []);

  // This is the sole action registry for the keyboard, command palette, menus,
  // conflict detection, and future shortcut help/customization.
  const appActionRegistry = useMemo(() => {
    const registry = createDefaultActionRegistry({
      onGlobalSearch: () => setGlobalSearchOpen(true),
      onTerminalSearch: (tabId) => { setTerminalSearchTab(tabId); setTerminalSearchOpen(true); },
      onCloseTab: (tabId) => { void sessionCloseTab(tabId); },
      onNextTab: () => activateTabByOffset(1),
      onPrevTab: () => activateTabByOffset(-1),
      onSelectTab: activateTabByIndex,
      locale: lang,
    });
    registry.registerMany([
      {
        id: "workspace.last-used-tab",
        label: tr("actionLastTab"),
        category: "Tabs",
        scope: "global",
        defaultShortcuts: ["Ctrl+Shift+E"],
        shortcuts: [{ key: "e", mod: true, shift: true }],
        allowInEditable: true,
        availability: context => context.isTerminalInput || !!mostRecentTab(visibleTabs, sessionActiveTab),
        run: () => {
          const target = mostRecentTab(visibleTabs, sessionActiveTab);
          if (target) activateTab(target.id);
        },
      },
      {
        id: "workspace.zoom-pane",
        label: tr(zoomed ? "actionRestorePanes" : "actionZoomPane"),
        category: "Layout",
        scope: "workspace",
        defaultShortcuts: ["Ctrl+Shift+Enter"],
        shortcuts: [{ key: "Enter", mod: true, shift: true }],
        // A single pane still owns this chord. Letting it reach xterm would
        // submit the current input as if the user had pressed plain Enter.
        availability: context => context.isTerminalInput || (!!activePane && !!context.activeTab),
        run: togglePaneZoom,
      },
      {
        id: "workspace.reopen-closed-tab",
        label: tr("actionReopenClosedTab"),
        category: "Tabs",
        scope: "global",
        defaultShortcuts: ["Ctrl+Shift+T"],
        shortcuts: [{ key: "t", mod: true, shift: true }],
        allowInEditable: true,
        run: () => { void reopenClosedTab(); },
      },
      {
        id: "terminal.increase-font-size",
        label: tr("actionIncreaseFont"),
        category: "Terminal",
        scope: "terminal",
        defaultShortcuts: ["Ctrl+="],
        // Some keyboard layouts report the shifted plus key as `+` instead of
        // `=`. `matches` keeps both physical forms ergonomic without claiming
        // Ctrl+Alt combinations used by international layouts.
        matches: (event, context) => !!context.activeTab
          && !context.activeIsMarkdown
          && (event.ctrlKey || event.metaKey)
          && !event.altKey
          && (event.key === "=" || event.key === "+"),
        run: () => adjustTerminalFontSize(1),
      },
      {
        id: "terminal.decrease-font-size",
        label: tr("actionDecreaseFont"),
        category: "Terminal",
        scope: "terminal",
        defaultShortcuts: ["Ctrl+-"],
        matches: (event, context) => !!context.activeTab
          && !context.activeIsMarkdown
          && (event.ctrlKey || event.metaKey)
          && !event.altKey
          && event.key === "-",
        run: () => adjustTerminalFontSize(-1),
      },
      {
        id: "terminal.reset-font-size",
        label: tr("actionResetFont"),
        category: "Terminal",
        scope: "terminal",
        defaultShortcuts: ["Ctrl+0"],
        shortcuts: [{ key: "0", mod: true }],
        availability: (context) => !!context.activeTab && !context.activeIsMarkdown,
        run: resetTerminalFontSize,
      },
      {
        id: "workspace.rename-tab",
        label: tr("actionRenameTab"),
        category: "Tabs",
        scope: "workspace",
        defaultShortcuts: ["F2"],
        shortcuts: [{ key: "F2" }],
        // xterm forwards F2 to the host. The SFTP grid uses it to rename the selected file.
        availability: (context) => !!context.activeTab && !context.isTerminalInput
          && !context.target?.closest(".sftp-panel, .sftp-dual-panel"),
        run: renameActiveTab,
      },
      {
        id: "workspace.toggle-zen-mode",
        label: zenMode
          ? tr("exitZenMode")
          : tr("enterZenMode"),
        category: "Workspace",
        scope: "global",
        defaultShortcuts: ["Ctrl+Shift+F11"],
        shortcuts: [{ key: "F11", mod: true, shift: true }],
        allowInEditable: true,
        run: toggleZenMode,
      },
      {
        id: "workspace.toggle-activity-center",
        label: activityCenterOpen
          ? tr("closeNotificationCenter")
          : tr("openNotificationCenter"),
        category: "Workspace",
        scope: "global",
        // Ctrl+Shift+N is a widely established new-window/incognito binding.
        // The center already has a persistent bell trigger, so keep this as a
        // palette/menu action instead of stealing that accelerator.
        defaultShortcuts: [],
        run: () => setActivityCenterOpen((value) => !value),
      },
      {
        id: "workspace.open-settings",
        label: tr("actionOpenSettings"),
        category: "Workspace",
        scope: "global",
        defaultShortcuts: ["Ctrl+,"],
        shortcuts: [{ key: ",", mod: true }],
        allowInEditable: true,
        run: openSettingsWindow,
      },
      {
        id: "workspace.shortcut-help",
        label: tr("actionKeyboardShortcuts"),
        category: "Workspace",
        scope: "global",
        defaultShortcuts: [],
        run: () => setShortcutHelpOpen(true),
      },
    ]);
    return registry;
  }, [activityCenterOpen, activateTab, activateTabByIndex, activateTabByOffset, activePane, adjustTerminalFontSize, mostRecentTab, sessionActiveTab, sessionCloseTab, lang, tr, openSettingsWindow, renameActiveTab, reopenClosedTab, resetTerminalFontSize, setActivityCenterOpen, togglePaneZoom, toggleZenMode, visibleTabs, zenMode, zoomed]);

  useHotkeys({
    activeTab: actionTab?.id || "",
    activeIsMarkdown: actionTab?.type === "markdown",
    registry: appActionRegistry,
  });

  const automationByProfile = useMemo(() => {
    const byProfile: Record<string, AutomationIndicator> = {};
    for (const tab of sessionTabs) {
      const activity = automationActivity[tab.id];
      const saved = profileById.get(tab.profileId);
      if (!activity || !saved || !matchesEndpoint(tab, saved)) continue;
      const current = byProfile[tab.profileId];
      const activityRunning = activity.phase === "started";
      const currentRunning = current?.phase === "started";
      if (!current || (activityRunning && !currentRunning) || (activityRunning === currentRunning && activity.updatedAt > current.updatedAt)) {
        byProfile[tab.profileId] = activity;
      }
    }
    return byProfile;
  }, [automationActivity, profileById, sessionTabs]);

  const profileStates = useMemo(() => {
    const states: Record<string, { state: string; count: number; error?: string }> = {};
    const priority: Record<string, number> = {
      disconnected: 1,
      error: 2,
      connecting: 3,
      reconnecting: 3,
      restoring: 3,
      connected: 4,
    };
    for (const tab of sessionTabs) {
      const saved = profileById.get(tab.profileId);
      if (!saved || !isHostTerminal(tab) || !matchesEndpoint(tab, saved)) continue;
      const current = states[tab.profileId];
      const count = (current?.count || 0) + 1;
      if (!current || (priority[tab.state] || 0) > (priority[current.state] || 0)) {
        states[tab.profileId] = { state: tab.state, count, error: tab.error };
      } else {
        states[tab.profileId] = { ...current, count, error: current.error || tab.error };
      }
    }
    return states;
  }, [profileById, sessionTabs]);

  const importProfiles = useCallback(async (openSSH = false) => {
    try {
      const result = openSSH ? await ImportOpenSSHConfig() : await ImportProfiles();
      if (!result || result.cancelled) return;
      await profileReload();
      notify(t(profileSettings?.language || "en", "profilesImported", {
        added: String(result.added || 0),
        updated: String(result.updated || 0),
        skipped: String(result.skipped || 0),
      }), "success");
    } catch (err) {
      notify(String(err), "error");
    }
  }, [notify, profileReload, profileSettings?.language]);

  const importOpenSSHProfiles = useCallback(() => { void importProfiles(true); }, [importProfiles]);
  const openLocalTerminal = useCallback(() => {
    sessionConnectLocal().catch((err) => notify(String(err), "error"));
  }, [notify, sessionConnectLocal]);

  const exportProfiles = useCallback(async () => {
    try {
      const filePath = await ExportProfiles(false);
      if (filePath) notify(t(profileSettings?.language || "en", "profilesExported", { path: filePath }), "success");
    } catch (err) {
      notify(String(err), "error");
    }
  }, [notify, profileSettings?.language]);

  const openBackup = useCallback((mode: "export" | "import") => {
    if (settingsDirtyRef.current.dirty || namedWorkspaces.busy) {
      notify(tr("saveSettingsAndWorkspaceFirst"), "info");
      return;
    }
    setBackupMode(mode);
  }, [namedWorkspaces.busy, notify, tr]);

  const saveCommand = async (command: types.CommandTemplate) => {
    try {
      if (command.id) await UpdateCommand(command);
      else await CreateCommand(command);
      setCommandModal(null);
      profileState.setCommands(await ListCommands());
    } catch (err) {
      notify(String(err), "error");
      throw err;
    }
  };

  const profilesRef = useRef(profileState.profiles);
  profilesRef.current = profileState.profiles;

  const themeName = useAppThemeSync(profileSettings);

  const handleRequestLocalShells = useCallback(() => {
    if (localShellsLoadedRef.current) return;
    localShellsLoadedRef.current = true;
    void ListLocalShells()
      .then((list) => setLocalShells(list || []))
      .catch(() => { localShellsLoadedRef.current = false; });
  }, []);

  const handleClearAudit = useCallback(() => {
    if (auditDuringClear.current) return;
    const incoming = new Set<string>();
    auditDuringClear.current = incoming;
    void ClearChangeAudit()
      .then(() => {
        auditRevision.current++;
        setAuditEntries(current => current.filter(entry => incoming.has(entry.id)));
      })
      .catch((err) => notify(String(err), "error"))
      .finally(() => { auditDuringClear.current = null; });
  }, [notify]);

  const handleExecContainer = useCallback(async (container: types.ContainerInfo) => {
    if (!isRemoteSession(sessionActive)) {
      notify(tr("selectConnectedTerminal"), "error");
      return;
    }
    try {
      await sessionOpenAttached(sessionActive, () =>
        OpenDockerExecTerminal(sessionActive.id, container.id, container.names?.[0] || container.id, 120, 36));
    } catch (err) {
      notify(String(err), "error");
    }
  }, [notify, sessionActive, sessionOpenAttached, tr]);

  const handleCompareDocuments = useCallback(async (leftTab: Tab, rightTab: Tab, savedOnly: boolean) => {
    const request = ++comparisonRequest.current;
    const readTab = async (tab: Tab) => {
      const draft = !savedOnly && markdownDraftsRef.current[tab.id];
      const title = leftTab.title === rightTab.title ? tab.remotePath || tab.filePath || tab.title : tab.title;
      if (draft) return { ...draft, title: title + " · " + tr("diffDraft") };
      const remote = tab.markdownSource === "remote" || !!tab.remotePath;
      const result = remote
        ? tab.remoteSessionId && tab.remotePath && await ReadRemoteTextFile(tab.remoteSessionId, tab.remotePath)
        : tab.filePath && await ReadLocalFile(tab.filePath);
      if (!result) throw new Error(tr("documentProcessingFailed"));
      return { text: result.content, eol: detectEol(result.content), title: title + " · " + tr("diffOriginal") };
    };
    try {
      const [left, right] = await Promise.all([readTab(leftTab), readTab(rightTab)]);
      if (request !== comparisonRequest.current) return;
      setCompareDiff({ leftTitle: left.title, rightTitle: right.title, leftText: left.text, rightText: right.text, leftEol: left.eol, rightEol: right.eol });
    } catch (err) {
      if (request === comparisonRequest.current) notify(String(err), "error");
    }
  }, [notify, tr]);

  // Parse the original template only. A directory containing "<name>" or
  // "{{host}}" is literal text, even when the user also fills in parameters.
  const runCommandTemplate = useCallback((cmd: types.CommandTemplate, context: CommandContext, send: (command: string) => void) => {
    const template = cmd.command;
    const specs = extractPlaceholderSpecs(template, "all", context);
    if (specs.length === 0) {
      send(fillPlaceholders(template, {}, context));
      return;
    }
    setCommandVars({
      commandName: cmd.name,
      template,
      context,
      placeholders: specs.map((spec) => spec.name),
      placeholderSpecs: specs,
      send,
    });
  }, []);

  const runCommandInTab = useCallback((cmd: types.CommandTemplate, target: Tab | undefined, activate: boolean) => {
    if (!target || target.type === "markdown" || target.state !== "connected") {
      notify(tr(activate ? "targetSessionDisconnected" : "selectConnectedTerminal"), "error");
      return;
    }
    const saved = profileById.get(target.profileId);
    const approved = commandTarget(target, saved);
    const usesDirectory = usesCommandDirectory(cmd.command);
    const context = {
      ...approved.context,
      cwd: usesDirectory ? terminalGetCurrentDirectory(target.id)?.path : undefined,
    };
    const targetTitle = approved.title;
    const stillCurrent = () => {
      const current = tabsRef.current.find(tab => tab.id === target.id);
      const latest = profilesRef.current.find(item => item.id === target.profileId);
      if (!sameLiveSession(target, current) || !sameBatchTarget(approved, commandTarget(current, latest))) {
        notify(tr("commandTargetChanged"), "error");
        return false;
      }
      if (usesDirectory && context.cwd !== terminalGetCurrentDirectory(target.id)?.path) {
        notify(tr("commandDirectoryChanged"), "error");
        return false;
      }
      return true;
    };
    runCommandTemplate(cmd, context, (command) => {
      const deliver = async () => {
        if (!stillCurrent()) return;
        try {
          await sendCheckedCommand(approved, command, tr);
          notify(tr("commandQueuedOn", { name: cmd.name, host: targetTitle }), "info");
          if (activate) activateTab(target.id);
          else setTimeout(() => {
            if (activeTabIdRef.current === target.id) focusTerminal(target.id);
          }, 10);
        } catch (err) {
          notify(String(err), "error");
        }
      };
      if (isProdProfile(approved) && isDangerousProdCommand(command)) {
        if (stillCurrent()) setProdCommandConfirm({ commandName: cmd.name, command, targetTitle, run: deliver });
        return;
      }
      void deliver();
    });
  }, [activateTab, runCommandTemplate, profileById, terminalGetCurrentDirectory, focusTerminal, notify, tr]);

  const runOnActive = useCallback((cmd: types.CommandTemplate) => {
    runCommandInTab(cmd, actionTab, false);
  }, [runCommandInTab, actionTab]);

  const runInSession = useCallback((cmd: types.CommandTemplate, sessionId: string) => {
    runCommandInTab(cmd, tabsRef.current.find(tab => tab.id === sessionId), true);
  }, [runCommandInTab]);

  const batchTargetsRef = useRef(batchTargets);
  batchTargetsRef.current = batchTargets;
  const snapshotBatchTargets = useCallback((command: string) => {
    if (!usesCommandDirectory(command)) return batchTargets;
    return batchTargets.map(target => ({
      ...target, context: { ...target.context, cwd: terminalGetCurrentDirectory(target.id)?.path },
    }));
  }, [batchTargets, terminalGetCurrentDirectory]);
  useEffect(() => {
    if (!batchCommandRequest || batchCommandProgress.running || sameBatchTargets(batchCommandRequest.targets, batchTargets)) return;
    setBatchCommandRequest({ ...batchCommandRequest, targets: snapshotBatchTargets(batchCommandRequest.command) });
    setBatchCommandProgress({ running: false, sent: 0, total: 0 });
    notify(tr("onlineTargetsChanged"), "error");
  }, [batchCommandProgress.running, batchCommandRequest, batchTargets, notify, snapshotBatchTargets, tr]);

  const runOnAll = useCallback((cmd: types.CommandTemplate) => {
    const targets = snapshotBatchTargets(cmd.command);
    if (targets.length === 0) {
      notify(tr("noConnectedSshSessions"), "error");
      return;
    }
    setBatchCommandProgress({ running: false, sent: 0, total: 0 });
    setBatchCommandRequest({ commandName: cmd.name, command: cmd.command, targets });
  }, [notify, snapshotBatchTargets, tr]);

  const startBatchCommand = useCallback(async (options: BatchCommandOptions, commands: ReadonlyMap<string, string>) => {
    const request = batchCommandRequest;
    if (!request || batchCommandProgress.running || batchCommandAbort.current) return;
    if (!sameBatchTargets(request.targets, batchTargets)) return;
    const chosenIds = batchTargets.filter(target => commands.has(target.id)).map(target => target.id);
    if (chosenIds.length === 0) return;
    const usesDirectory = usesCommandDirectory(request.command);
    const latest = snapshotBatchTargets(request.command);
    if (latest.some(target => commands.has(target.id) && target.context?.cwd !== request.targets.find(item => item.id === target.id)?.context?.cwd)) {
      setBatchCommandRequest({ ...request, targets: latest });
      notify(tr("commandDirectoryChanged"), "error");
      return;
    }

    const controller = new AbortController();
    batchCommandAbort.current = controller;
    setBatchCommandProgress({ running: true, sent: 0, total: 0 });
    try {
      const result = await sendBatchCommandDetailed({
        command: commands,
        targetIds: chosenIds,
        options,
        signal: controller.signal,
        send: async (id, command) => {
          const approved = request.targets.find(target => target.id === id);
          const live = batchTargetsRef.current.find(target => target.id === id);
          if (!approved || !live || !sameBatchTarget(approved, live)) throw new Error(tr("commandTargetChanged"));
          if (usesDirectory && approved.context?.cwd !== terminalGetCurrentDirectory(id)?.path) throw new Error(tr("commandDirectoryChanged"));
          return sendCheckedCommand(approved, command, tr);
        },
        onProgress: (sent, total) => setBatchCommandProgress({ running: true, sent, total }),
      });
      const titleMap = new Map(request.targets.map((target) => [target.id, target.title]));
      const commonCommand = new Set(commands.values()).size === 1;
      const targetOutcomes = result.targets.map((item) => ({
        ...item,
        command: commonCommand ? undefined : commands.get(item.sessionId),
        title: titleMap.get(item.sessionId) || item.sessionId,
      }));
      showExecutionSummary({
        id: `batch-${Date.now()}`,
        source: "batch",
        label: request.commandName,
        command: commonCommand ? commands.get(chosenIds[0])! : request.commandName,
        status: result.status,
        targets: targetOutcomes,
        finishedAt: Date.now(),
      });
      if (result.cancelled) {
        notify(tr("broadcastStopped", { sent: String(result.sent), total: String(result.total) }), "info");
        setBatchCommandProgress({ running: false, sent: result.sent, total: result.total });
      } else {
        const failCount = result.failed;
        if (failCount === 0) {
          notify(tr("broadcastCompleted", { sent: String(result.sent) }), "success");
        } else {
          notify(tr("batchQueuePartial", { sent: String(result.sent), failed: String(failCount), skipped: String(result.skipped) }), "error");
        }
        setBatchCommandRequest(null);
        setBatchCommandProgress({ running: false, sent: result.sent, total: result.total });
      }
    } catch (err) {
      notify(String(err), "error");
      setBatchCommandProgress((current) => ({ ...current, running: false }));
    } finally {
      if (batchCommandAbort.current === controller) batchCommandAbort.current = null;
    }
  }, [batchCommandProgress.running, batchCommandRequest, batchTargets, notify, showExecutionSummary, snapshotBatchTargets, terminalGetCurrentDirectory, tr]);

  const stopBatchCommand = useCallback(() => {
    batchCommandAbort.current?.abort();
  }, []);

  useEffect(() => () => batchCommandAbort.current?.abort(), []);

  // From SFTP: jump the session terminal into the browsed directory and focus it.
  // OSC 7 is an enhancement here, not a prerequisite: a default server bash
  // never reports it, so requiring it would disable this action almost
  // everywhere. It is only consulted to veto the POSIX `cd` when the shell has
  // told us it uses a different path syntax (a Windows drive path).
  const handleOpenTerminalInDir = useCallback(async (sessionId: string, dirPath: string) => {
    const reportedDirectory = terminalGetCurrentDirectory(sessionId)?.path || "";
    if (reportedDirectory && !reportedDirectory.startsWith("/")) {
      notify(tr("remoteNonPosixPaths"), "error");
      return false;
    }
    const cmd = dirPath && dirPath !== "."
      ? `cd ${shellQuote(dirPath)}\n`
      : "pwd\n";
    try {
      await SendCommandToTerminal(sessionId, cmd);
    } catch (err) {
      notify(String(err), "error");
      return false;
    }
    activateTab(sessionId);
    return true;
  }, [terminalGetCurrentDirectory, activateTab, notify, tr]);
  const handleOpenCurrentDirectory = useCallback((sessionId: string, dirPath: string) => {
    const tab = tabsRef.current.find((item) => item.id === sessionId);
    if (!isRemoteSession(tab)) return;
    activateTab(sessionId);
    showDrawer("sftp");
    void sftpRefreshSftp(dirPath, sessionId);
  }, [showDrawer, activateTab, sftpRefreshSftp]);
  const openRunbooks = useCallback((launch: RunbookLaunch) => {
    sessionBeginFocusRequest();
    setRunbook(launch);
  }, [sessionBeginFocusRequest]);
  // Stable identities so an App re-render does not break the memo(TerminalArea)
  // boundary and re-render the whole terminal/markdown subtree. (Metrics no
  // longer live in App state; monitor:update consumers subscribe individually
  // via useSessionMetrics.)
  const playRecording = useCallback((name: string) => {
    sessionBeginFocusRequest();
    logRequest.current++;
    setLogViewer(null);
    setReplay(name);
  }, [sessionBeginFocusRequest]);
  const openLog = useCallback(async (name: string, sessionLog?: boolean) => {
    sessionBeginFocusRequest();
    const request = ++logRequest.current;
    try {
      const content = await (sessionLog ? ReadSessionLogFile(name) : ReadLogFile(name));
      if (request !== logRequest.current) return;
      setReplay(null);
      setLogViewer({ name, content });
    } catch {
      if (request === logRequest.current) notify(tr("logReadFailed"), "error");
    }
  }, [notify, sessionBeginFocusRequest, tr]);
  const activeKiRequest = kiRequests[0] || null;
  useEffect(() => {
    if (sessionSecretRequest?.preserveActiveTab || (activeKiRequest && floatingTabIds.length > 0)) {
      void ShowWorkbench().catch(error => notify(String(error), "error"));
    }
  }, [sessionSecretRequest, activeKiRequest, floatingTabIds.length, notify]);
  const answerKiRequest = useCallback((request: KiRequest, answers: string[], cancelled: boolean) => {
    setKiRequests((prev) => prev.filter((item) => item.requestId !== request.requestId));
    AnswerKeyboardInteractive(request.requestId, answers, cancelled).catch(() => {});
  }, [setKiRequests]);
  const searchConnectLocal = sessionConnectLocal;
  const searchConnectProfile = sessionConnectProfile;
  const searchSetActiveTab = activateTab;
  const searchTabs = sessionTabs;
  const openSessionPanel = useCallback((kind: "sftp" | "monitor", tab: Tab) => {
    const title = tabLabel(tab) + " · " + (kind === "sftp" ? "SFTP" : tr("monitor"));
    void OpenSessionPanel(kind, tab.id, title).catch(error => notify(String(error), "error"));
  }, [notify, tr]);

  const globalResults = useMemo(() => {
    if (!globalSearchOpen) return [];
    const paletteContext: ActionContext = {
      event: new KeyboardEvent("keydown"),
      target: null,
      isTerminalInput: false,
      isEditable: false,
      isOverlay: false,
      activeTab: actionTab?.id || "",
      activeIsMarkdown: actionTab?.type === "markdown",
      floatingTabId: "",
    };
    const registeredActionResults = appActionRegistry.list()
      .filter(action => action.id !== "workspace.select-tab" && action.id !== "workspace.search")
      .filter((action) => !action.availability || action.availability(paletteContext))
      .map((action) => ({
        type: "action",
        title: action.label,
        subtitle: tr("actionSubtitle", { category: paletteGroupLabel(lang, action.category) }),
        keywords: `${action.id} ${action.category} ${action.label}`,
        category: action.category,
        scope: action.scope,
        defaultShortcuts: action.defaultShortcuts,
        mruKey: `action:${action.id}`,
        action: () => action.run({ ...paletteContext, event: new KeyboardEvent("keydown") }),
      }));
    const openSessionWindow = (kind: "sftp" | "monitor", tab?: Tab) => {
      if (isRemoteSession(tab)) {
        openSessionPanel(kind, tab);
      } else {
        showDrawer(kind);
      }
    };
    const powerActionResults = [
      {
        type: "action",
        title: tr("runbookTitle"),
        subtitle: tr("runbookSearch"),
        keywords: "runbooks playbook markdown 运维手册 具名步骤",
        category: "Commands",
        mruKey: "action:workspace.runbooks",
        action: () => openRunbooks({ sessionId: isRemoteSession(actionTab) ? actionTab.id : undefined }),
      },
      {
        type: "action",
        title: tr("paletteOpenSftpWindow"),
        subtitle: "SFTP",
        keywords: "sftp files transfer 远程 文件 传输",
        category: "Workspace",
        action: () => openSessionWindow("sftp", actionTab),
      },
      {
        type: "action",
        title: tr("paletteOpenMonitorWindow"),
        subtitle: t(lang, "monitor"),
        keywords: "monitor metrics cpu memory 监控 性能",
        category: "Workspace",
        action: () => openSessionWindow("monitor", actionTab),
      },
      {
        type: "action",
        title: tr("paletteToggleSnippetBar"),
        subtitle: t(lang, "snippetsLabel"),
        keywords: "snippet quick bar commands 快捷 命令栏",
        category: "Terminal",
        action: toggleSnippetBar,
      },
      ...(broadcastAvailable ? [{
        type: "action",
        title: tr("paletteToggleBroadcast"),
        subtitle: `${connectedSshCount} SSH`,
        keywords: "broadcast sync input multi 群发 广播 同步输入",
        category: "Terminal",
        action: handleToggleBroadcast,
      }] : []),
      ...(sessionActive && sessionActive.type !== "markdown" && visibleTabs.filter((tab) => tab.type !== "markdown").length >= 2 ? [
        {
          type: "action",
          title: tr("paletteSplitHorizontal"),
          subtitle: tr("paletteLayout"),
          keywords: "split horizontal side by side 分屏 左右",
          category: "Layout",
          action: () => handleSplitToggle(sessionActive.id, "horizontal"),
        },
        {
          type: "action",
          title: tr("paletteSplitVertical"),
          subtitle: tr("paletteLayout"),
          keywords: "split vertical top bottom 分屏 上下",
          category: "Layout",
          action: () => handleSplitToggle(sessionActive.id, "vertical"),
        },
      ] : []),
      ...(activePane && actionTab ? [{
        type: "action",
        title: tr("paletteSplitClose"),
        subtitle: tr("paletteLayout"),
        keywords: "split close unsplit 关闭 分屏",
        category: "Layout",
        action: () => setSplitPane(null),
      }] : []),
      ...appThemes.map((theme) => ({
        type: "action",
        title: tr("paletteSwitchTheme", { theme: themeDisplayName(theme, lang) }),
        subtitle: tr("paletteSwitchThemeSub"),
        keywords: `theme ${theme} ${themeDisplayName(theme, lang)} 主题 外观 配色`,
        category: "Theme",
        action: () => {
          if (!profileSettings) return;
          const synced = [profileSettings.themeName, "gx Dark", ...appThemes].includes(profileSettings.terminal?.themeName);
          const next = new types.AppSettings({
            ...profileSettings,
            themeName: theme,
            terminal: synced ? { ...profileSettings.terminal, themeName: theme } : profileSettings.terminal,
          });
          void profileSaveSettings(next).catch((err) => notify(String(err), "error"));
        },
      })),
    ];

    const actionResults = [
      { type: "action", title: t(lang, "newConnection"), subtitle: tr("paletteNewConnection"), keywords: "new connection server ssh 新建 连接 服务器", action: handleNewConnection },
      { type: "action", title: t(lang, "quickConnect"), subtitle: t(lang, "quickConnectHint"), keywords: "quick connect temporary 快速 临时 连接", action: () => openConnectionForm("quick") },
      { type: "action", title: t(lang, "localTerminal"), subtitle: tr("paletteLocalTerminal"), keywords: "local terminal shell 本地 终端", action: () => { searchConnectLocal().catch((err) => notify(String(err), "error")); } },
      { type: "action", title: t(lang, "openDocument"), subtitle: tr("paletteOpenDocument"), keywords: "open document pdf text markdown file 打开 文档 PDF 文本 文件", action: handleOpenMarkdown },
    ];

    const serverResults = profileState.profiles
      .slice()
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || String(b.lastConnectedAt || "").localeCompare(String(a.lastConnectedAt || "")))
      .map((profile) => ({
        type: "server",
        mruKey: `profile:${profile.id}`,
        title: profile.name || profile.host,
        subtitle: [profile.group, `${profile.username}@${profile.host}:${profile.port || 22}`].filter(Boolean).join(" · "),
        searchFields: [profile.group, profile.host, profile.username, `${profile.username}@${profile.host}:${profile.port || 22}`, ...(profile.tags || [])],
        action: () => searchConnectProfile(profile),
      }));

    // Keep palette history across launches for a unique SSH runtime. Two
    // coexisting tabs can share that runtime after a disconnect and reopen.
    const runtimeCounts = new Map<string, number>();
    for (const tab of searchTabs) {
      if (isHostTerminal(tab) && tab.runtimeId) runtimeCounts.set(tab.runtimeId, (runtimeCounts.get(tab.runtimeId) || 0) + 1);
    }
    const tabResults = searchTabs.map((tab) => ({
      type: "terminal",
      mruKey: "tab:" + (isHostTerminal(tab) && tab.runtimeId && runtimeCounts.get(tab.runtimeId) === 1 ? tab.runtimeId : workbenchTabKey(tab)),
      title: tabLabel(tab),
      subtitle: floatingTabIds.includes(tab.id) ? tr("paletteDetached") : tab.filePath || tab.remotePath || (tab.host ? sessionTargetLabel(tab, profileById.get(tab.profileId), lang) : tr("paletteSwitchTab")),
      keywords: `${tab.title} ${tab.local ? "local terminal 本地终端" : "terminal session 终端 会话"}`,
      action: () => searchSetActiveTab(tab.id),
    }));

    const commandResults = profileState.commands
      .map((cmd) => ({
        type: "command",
        mruKey: `command:${cmd.id}`,
        title: cmd.name,
        subtitle: cmd.command,
        keywords: [cmd.name, cmd.command, cmd.category, cmd.description, ...(cmd.tags || [])].filter(Boolean).join(" "),
        action: () => runOnActive(cmd),
      }));

    const drawerMeta: Array<{ drawer: Drawer; title: string; keywords: string }> = [
      { drawer: "monitor", title: t(lang, "monitor"), keywords: "monitor metrics cpu memory 监控 指标" },
      { drawer: "sftp", title: "SFTP", keywords: "files remote transfer 文件 远程 传输" },
      { drawer: "documents", title: tr("documentsNav"), keywords: "documents recent outline 文档 最近 大纲" },
      { drawer: "commands", title: tr("paletteCommands"), keywords: "commands templates 命令 模板" },
      { drawer: "tunnels", title: t(lang, "sshTunnels"), keywords: "tunnel forwarding socks 隧道 转发" },
      { drawer: "containers", title: t(lang, "containers"), keywords: "docker containers 容器" },
      { drawer: "services", title: t(lang, "services"), keywords: "systemd service 服务" },
      { drawer: "firewall", title: t(lang, "firewall"), keywords: "firewall ufw iptables 防火墙" },
      { drawer: "cron", title: t(lang, "cronJobs"), keywords: "cron schedule jobs 定时 任务" },
      { drawer: "websites", title: t(lang, "websites"), keywords: "website nginx web 站点 网站" },
      { drawer: "logs", title: t(lang, "logs"), keywords: "logs history activity 日志 历史" },
      { drawer: "recordings", title: t(lang, "recordings"), keywords: "recordings cast video 录制 回放" },
      { drawer: "ai", title: t(lang, "ai"), keywords: "ai assistant model 助手 模型" },
      { drawer: "settings", title: t(lang, "settings"), keywords: "settings preferences 设置 偏好" },
    ];
    const areaResults = drawerMeta.map((item) => ({
      type: "area",
      title: item.title,
      subtitle: tr("paletteOpenWorkspace"),
      keywords: `${item.title} ${item.drawer} ${item.keywords}`,
      action: () => {
        if (item.drawer === "settings") openSettingsWindow();
        else showDrawer(item.drawer);
      },
    }));

    return [...actionResults, ...tabResults, ...registeredActionResults, ...powerActionResults, ...serverResults, ...commandResults, ...areaResults];
  }, [actionTab, activePane, appActionRegistry, broadcastAvailable, connectedSshCount, floatingTabIds, globalSearchOpen, handleNewConnection, handleOpenMarkdown, handleSplitToggle, handleToggleBroadcast, lang, notify, openConnectionForm, openRunbooks, openSessionPanel, openSettingsWindow, profileById, profileSaveSettings, profileSettings, profileState.commands, profileState.profiles, showDrawer, runOnActive, searchConnectLocal, searchConnectProfile, searchSetActiveTab, searchTabs, sessionActive, toggleSnippetBar, tr, visibleTabs]);

  const openPaletteTarget = useCallback((target: string) => {
    void OpenConnectionWindow("quick", target, tr("quickConnect")).catch(error => notify(String(error), "error"));
  }, [notify, tr]);

  return (
    <TransfersProvider sessions={connectedSshTabs}>
    <div
      className="app-shell"
      onContextMenu={() => setCtxMenu(null)}
      data-theme={themeName}
      data-document-active={sessionActive?.type === 'markdown' ? 'true' : 'false'}
      data-collapsed={sidebarCollapsed ? "true" : "false"}
      data-document-drawer={documentDrawer && !zenMode || undefined}
      data-zen={zenMode ? "true" : "false"}
      data-maximized={windowMaximized ? "true" : "false"}
      data-resizing={sidebarResizing ? "true" : "false"}
      style={{ ["--sidebar-panel-width" as string]: `${effectiveSidebarWidth}px` } as React.CSSProperties}
    >
      {zenMode && (
        <button
          type="button"
          className="zen-mode-exit"
          aria-label={tr("exitZenMode")}
          title={tr("exitZenMode")}
          onClick={() => setZenMode(false)}
        >
          <PanelLeftOpen size={15} />
        </button>
      )}
      {fontSizeHud !== null && (
        <div className="terminal-font-hud" role="status" aria-live="polite">
          <TypeIcon size={14} aria-hidden="true" />
          <span>{fontSizeHud}px</span>
        </div>
      )}
      <AppTopBar
        language={profileSettings?.language || "en"}
        onMaximizedChange={setWindowMaximized}
        tabbar={<TabBar
          tabs={mainTabs}
          hostScope={hostScope}
          onHostScopeChange={changeHostScope}
          activeTab={sessionActiveTab}
          profiles={profileState.profiles}
          detectedOsMap={detectedOsMap}
          onActive={activateTab}
          onClose={sessionCloseTab}
          onCloseMany={sessionCloseTabs}
          closingTabs={sessionClosingTabs}
          onReconnect={sessionReconnectTab}
          onNewTerminal={(tab) => {
            const profile = profileById.get(tab.profileId);
            if (!profile || !matchesEndpoint(tab, profile)) { notify(tr("sessionTargetChanged"), "error"); return; }
            void sessionConnectProfile(profile, { instanceId: crypto.randomUUID() });
          }}
          onTearOff={handleTearOff}
          onOpenPanel={openSessionPanel}
          onReorder={sessionReorderTabs}
          onSplitToggle={handleSplitToggle}
          onNewConnection={handleNewConnection}
          onNewLocal={sessionConnectLocal}
          localShells={localShells}
          onRequestLocalShells={handleRequestLocalShells}
          onNewLocalShell={(shellId) => { void sessionConnectLocalShell(shellId).catch((err) => notify(String(err), "error")); }}
          onDeployKey={setDeployKeyTab}
          onCompareDocuments={handleCompareDocuments}
          onOpenMarkdown={handleOpenMarkdown}
          onRename={setRenameTabRequest}
          onTogglePin={togglePinTab}
          broadcastInput={broadcastInput}
          broadcastAvailable={broadcastAvailable}
          onToggleBroadcast={handleToggleBroadcast}
          recording={activeRecording}
          onToggleRecording={toggleRecording}
          automationActivity={automationActivity}
          dirtyTabIds={dirtyTabIds}
          language={profileSettings?.language || "en"}
          rightAccessory={<><button className="tab-action" title={tr("workspacesTitle")} aria-label={tr("workspacesTitle")} onClick={() => { sessionBeginFocusRequest(); setWorkspacesOpen(true); }}><PanelsTopLeft size={15} /></button><ActivityCenter
            activities={activities}
            unreadCount={unreadActivityCount}
            locale={profileSettings?.language || "en"}
            open={activityCenterOpen}
            onOpenChange={setActivityCenterOpen}
            onMarkRead={markActivityRead}
            onMarkAllRead={markAllActivitiesRead}
            onDismiss={removeActivity}
            onClear={clearActivities}
            auditEntries={auditEntries}
            onReviewRunbook={entry => openRunbooks({ entry })}
            onClearAudit={handleClearAudit}
            onJumpToSession={(sid) => activateTab(sid)}
          /></>}
        />}
      />
      <main className="workspace" onClick={documentDrawer && !sidebarCollapsed ? event => {
        const target = event.target;
        if (target instanceof Element && target.closest('.markdown-viewer, .document-panel-heading, .text-file-row, .document-recent-main, .md-folder-hit')) {
          setDrawerCollapsed(true);
        }
      } : undefined}>
        <Sidebar
          collapsed={sidebarCollapsed}
          setCollapsed={setSidebarCollapsed}
          onResizeStart={beginSidebarResize}
          onResizeReset={resetSidebarResize}
          onResizeAdjust={adjustSidebarWidth}
          panelWidth={effectiveSidebarWidth}
          panelWidthMin={sidebarPanelMin}
          panelWidthMax={sidebarPanelMax}
          setCtxMenu={setCtxMenu}
          drawer={drawer}
          setDrawer={requestDrawer}
          onSettingsDirtyChange={handleSettingsDirtyChange}
          profiles={profileState.profiles}
          commands={profileState.commands}
          settings={profileSettings}
          appInfo={profileState.appInfo}
          active={sessionActive}
          remotePath={sftp.remotePath}
          remoteFiles={sftp.remoteFiles}
          remoteError={sftp.remoteError}
          sftpBusy={sftp.sftpBusy}
          markdownSiblings={markdownSiblings}
          markdownSiblingsBusy={markdownSiblingsBusy}
          markdownSiblingsError={markdownSiblingsError}
          documentOutline={documentOutline?.tabId === sessionActiveTab ? documentOutline.outline : undefined}
          onRefreshMarkdownSiblings={refreshMarkdownSiblings}
          recentMarkdown={recentMarkdown}
          onOpenMarkdownFile={handleOpenMarkdownSibling}
          onOpenRemoteMarkdownFile={(id, path) => void OpenRemoteDocumentWindow(id, path).catch(err => notify(String(err), "error"))}
          onPickTextFile={handleOpenMarkdown}
          onNewMarkdown={() => void createMarkdown()}
          onOpenRecentMarkdown={handleOpenRecentMarkdown}
          onRemoveRecentMarkdown={handleRemoveRecentMarkdown}
          onNewProfile={handleNewConnection}
          onBulkProfiles={() => openConnectionForm("bulk")}
          onQuickConnect={() => openConnectionForm("quick")}
          onEditProfile={(profile) => openConnectionForm("edit", profile)}
          onConnectProfile={sessionConnectProfile}
          onToggleFavorite={async (profile) => {
            try { await profileState.saveProfile(new types.Profile({ ...profile, favorite: !profile.favorite })); }
            catch (err) { notify(String(err), "error"); }
          }}
          revokingCliTrustID={revokingCliTrustID}
          onRevokeCliTrust={async (profileID) => {
            setRevokingCliTrustID(profileID);
            try {
              await RevokeCliTrust(profileID);
              await profileReload();
              notify(t(profileSettings?.language || "en", "cliTrustRevoked"), "success");
            } catch (err) {
              notify(String(err), "error");
            } finally {
              setRevokingCliTrustID("");
            }
          }}
          onDeleteProfile={(id) => {
            const profile = profileState.profiles.find((item) => item.id === id);
            if (profile) setDeleteProfileRequest({ id, name: profile.name || profile.host });
          }}
          onImportProfiles={() => importProfiles(false)}
          onImportOpenSSH={() => importProfiles(true)}
          onExportProfiles={exportProfiles}
          onExportBackup={() => openBackup("export")}
          onImportBackup={() => openBackup("import")}
          onOpenSearch={() => setGlobalSearchOpen(true)}
          onStartMonitor={() => sessionActive && StartMonitor(sessionActive.id)}
          onRefreshSftp={sftpRefreshSftp}
          onOpenTerminalInDir={handleOpenTerminalInDir}
          onNotify={notify}
          onRunCommand={runOnActive}
          onRunCommandInSession={runInSession}
          onOpenRunbooks={openRunbooks}
          onRunCommandAll={runOnAll}
          onEditCommand={(cmd) => setCommandModal(cmd)}
          onDeleteCommand={(id) => {
            const command = profileState.commands.find((item) => item.id === id);
            if (command) setDeleteCommandRequest({ id, name: command.name });
          }}
          onNewCommand={() => setCommandModal(new types.CommandTemplate({ id: "", name: "", command: "", category: "Custom", description: "", tags: [] }))}
          onSaveSettings={async (next) => {
            // Failures propagate: SettingsPanel awaits this to decide whether
            // the unsaved-changes prompt may close, and it owns the error toast.
            const saved = await profileSaveSettings(next);
            if (next.terminal?.notifyOnLongCommand) {
              try {
                if (typeof Notification !== "undefined" && Notification.permission === "default") {
                  void Notification.requestPermission();
                }
              } catch { /* ignore notification permission errors */ }
            }
            notify(t(profileSettings?.language || "en", "settingsSaved"), "success");
            return saved;
          }}
          onOpenSettingsWindow={openSettingsWindow}
          onSelectTab={activateTab}
          mainTabs={mainTabs}
          hostScope={hostScope}
          onHostScopeChange={changeHostScope}
          onOpenSessionPanel={openSessionPanel}
          onOpenData={OpenDataDir}
          onPlayRecording={playRecording}
          onExecContainer={(container) => { void handleExecContainer(container); }}
          onOpenLog={openLog}
          getTerminalLines={activeTerminal.getTerminalLines}
          activeTabId={sessionActiveTab}
          tabs={sessionTabs}
          profileStates={profileStates}
          detectedOsMap={detectedOsMap}
          activityHistory={activityHistory}
          automationByProfile={automationByProfile}
        />
        <TerminalArea
          tabs={sessionTabs}
          activeTab={sessionActiveTab}
          profiles={profileState.profiles}
          detectedOsMap={detectedOsMap}
          terminalHosts={activeTerminal.terminalHosts}
          getDimensions={activeTerminal.getDimensions}
          getCurrentDirectory={terminalGetCurrentDirectory}
          onOpenCurrentDirectory={handleOpenCurrentDirectory}
          onActive={activateTab}
          onClose={sessionCloseTab}
          onReconnect={sessionReconnectTab}
          onNewConnection={handleNewConnection}
          onQuickConnect={handleQuickConnect}
          onNewLocal={openLocalTerminal}
          onOpenDocument={handleOpenMarkdown}
          onConnectProfile={sessionConnectProfile}
          onOpenSearch={handleOpenGlobalSearch}
          onImportOpenSSH={importOpenSSHProfiles}
          onOpenMarkdownFile={openMarkdownTarget}
          onSaveMarkdownCopy={createMarkdown}
          onToggleDocumentFocus={toggleZenMode}
          onNotify={notify}
          language={profileSettings?.language || "en"}
          replay={replay}
          settings={profileSettings}
          onCloseReplay={dismissViewer}
          logViewer={logViewer}
          onCloseLogViewer={dismissViewer}
          floatingTabIds={floatingTabIds}
          splitPane={renderedSplit}
          paneZoomed={zoomed}
          onTogglePaneZoom={activePane ? togglePaneZoom : undefined}
          onSplitChange={setSplitPane}
          refitTerminal={refitTerminal}
          broadcastInput={broadcastInput}
          broadcastCount={connectedSshCount}
          broadcastTargets={broadcastTargets}
          broadcastOutsideScope={hostScope ? broadcastTargets.filter(target => !visibleTabs.some(tab => tab.id === target.id)).length : 0}
          broadcastExcludedProd={excludedProdCount}
          broadcastIncludeProd={includeProd}
          onToggleBroadcastIncludeProd={toggleIncludeProd}
          onToggleBroadcast={handleToggleBroadcast}
          onSendBroadcast={handleSendBroadcast}
          watchedTabIds={watchedTabIds}
          shellCommand={shellCommands.get(sessionActiveTab)}
          onRevealCommand={navigateTerminal}
          onToggleWatchTab={toggleWatchTab}
          commands={profileState.commands}
          onRunCommand={runOnActive}
          snippetBarOpen={snippetBarOpen}
          onToggleSnippetBar={toggleSnippetBar}
          executionSummary={executionSummary}
          onDismissExecutionSummary={dismissExecutionSummary}
          onMarkdownDirtyChange={handleMarkdownDirtyChange}
          onMarkdownDraftChange={handleMarkdownDraftChange}
          onDocumentOutlineChange={handleDocumentOutlineChange}
          onQuickOpenSftp={(tab) => {
            activateTab(tab.id);
            showDrawer("sftp");
            sftpRefreshSftp("", tab.id);
          }}
          onQuickSplit={visibleTabs.filter(tab => tab.type !== "markdown").length > 1 ? (tabId) => handleSplitToggle(tabId, "horizontal") : undefined}
        />
      </main>
      <CliApprovalQueue approvals={cliApprovals} locale={profileSettings?.language || "en"} />
      {detachedIds.map((id) => {
        const tab = sessionTabs.find((t) => t.id === id);
        if (!tab) return null;
        if (!profileSettings) return null;
        const target = getSessionProdInfo(id);
        return <NativeTerminalHost key={id} tab={tab} settings={profileSettings} override={terminalOverrides[id]} isProd={target.isProd} target={target.name}
          terminal={activeTerminal} onDock={handleDockFloating} onReconnect={reconnectFloating} notify={notify} />;
      })}
      {globalSearchOpen && <GlobalSearchModal results={globalResults} onQuickConnect={openPaletteTarget} onClose={() => setGlobalSearchOpen(false)} locale={lang} />}
      {terminalSearchOpen && <TerminalSearchModal
        query={terminalSearch}
        onQuery={(value) => {
          setTerminalSearch(value);
          if (value) findNext(terminalSearchTab, value);
          else setTerminalSearchResult(null);
        }}
        onNext={() => findNext(terminalSearchTab, terminalSearch)}
        onPrev={() => findPrev(terminalSearchTab, terminalSearch)}
        onClose={() => {
          tabFocusRequest.current = { id: terminalSearchTab };
          setTerminalSearchOpen(false);
          setTerminalSearchResult(null);
        }}
        matchIndex={terminalSearchResult?.id === terminalSearchTab ? terminalSearchResult.index : undefined}
        matchCount={terminalSearchResult?.id === terminalSearchTab ? terminalSearchResult.count : undefined}
        locale={profileSettings?.language || "en"}
      />}
      {pasteRequest && <PasteConfirmDialog
        request={pasteRequest}
        language={profileSettings?.language || "en"}
        onCancel={() => setPasteRequest(null)}
        onConfirm={() => {
          const request = pasteRequest;
          setPasteRequest(null);
          const connected = new Set(tabsRef.current.filter((tab) => tab.state === "connected").map((tab) => tab.id));
          const currentTargets = request.broadcast
            ? (broadcastRef.current.enabled ? terminalPasteTargets(request.sessionId, broadcastRef.current) : [])
            : [request.sessionId];
          const currentProdTargets = currentTargets.filter(id => prodSessionIds.has(id));
          const targetsChanged = !sameTerminalPasteTargets(request.targetIds, currentTargets)
            || request.targetIds.some((id) => !connected.has(id) || floatingTabIdsRef.current.includes(id))
            || !sameTerminalPasteTargets(request.prodTargetIds, currentProdTargets);
          if (targetsChanged) {
            notify(tr("pasteTargetsChanged"), "error");
            return;
          }
          request.commit();
        }}
      />}
      {runbook && <Suspense fallback={null}><RunbookDialog
        launch={runbook} locale={profileSettings?.language || "en"} tabs={sessionTabs} profiles={profileState.profiles}
        onClose={() => setRunbook(null)} onJump={id => { setRunbook(null); activateTab(id); }}
      /></Suspense>}
      {batchCommandRequest && <BatchCommandDialog
        request={batchCommandRequest}
        language={profileSettings?.language || "en"}
        running={batchCommandProgress.running}
        sent={batchCommandProgress.sent}
        total={batchCommandProgress.total}
        onClose={() => setBatchCommandRequest(null)}
        onStart={startBatchCommand}
        onStop={stopBatchCommand}
      />}
      {shortcutHelpOpen && <ShortcutHelpDialog
        actions={appActionRegistry.list()}
        conflicts={appActionRegistry.conflicts()}
        language={profileSettings?.language || "en"}
        onClose={() => setShortcutHelpOpen(false)}
      />}
      {renameTabRequest && <TextInputDialog
        title={tr("renameTab")}
        label={tr("tabName")}
        initialValue={renameTabRequest.title}
        locale={profileSettings?.language || "en"}
        onClose={() => setRenameTabRequest(null)}
        onSubmit={(title) => {
          sessionSetTabs((items) => items.map((tab) => tab.id === renameTabRequest.id ? { ...tab, title, customTitle: true } : tab));
          setRenameTabRequest(null);
        }}
      />}
      {workspacesOpen && <WorkspacesModal manager={namedWorkspaces} language={profileSettings?.language || "en"} eligible={workspaceEligible} excluded={mainTabs.length - workspaceEligible} onClose={() => setWorkspacesOpen(false)} />}
      {backupMode && <BackupModal
        mode={backupMode}
        language={profileSettings?.language || "en"}
        onClose={() => setBackupMode(null)}
        onBusyChange={handleBackupBusyChange}
        onApply={(token, previous, workspaces) => namedWorkspaces.restoreBackup(previous, workspaces, () => ApplyBackup(token, previous || "[]"))}
        onImported={() => {
          notify(tr("backupRestored"), "success");
          void profileReload().catch((err) => notify(`${tr("backupRestoredRefreshFailed")}: ${String(err)}`, "error"));
        }}
        onExported={(path) => notify(tr("backupExported", { path }), "success")}
      />}
      {commandModal && <CommandModal command={commandModal} language={profileSettings?.language || "en"} onClose={() => setCommandModal(null)} onSave={saveCommand} onDirtyChange={handleCommandDirtyChange} />}
      {deleteProfileRequest && <ConfirmDialog
        locale={profileSettings?.language || "en"}
        title={tr("deleteProfileConfirm")}
        body={tr("deleteProfileConfirmBody", { name: deleteProfileRequest.name })}
        confirmText={t(profileSettings?.language || "en", "delete")}
        onClose={() => setDeleteProfileRequest(null)}
        onConfirm={async () => {
          await profileState.deleteProfile(deleteProfileRequest.id);
          setDeleteProfileRequest(null);
          notify(tr("profileDeleted"), "success");
        }}
      />}
      {deleteCommandRequest && <ConfirmDialog
        locale={profileSettings?.language || "en"}
        title={tr("deleteCommandConfirm")}
        body={tr("deleteCommandConfirmBody", { name: deleteCommandRequest.name })}
        confirmText={t(profileSettings?.language || "en", "delete")}
        onClose={() => setDeleteCommandRequest(null)}
        onConfirm={async () => {
          await DeleteCommand(deleteCommandRequest.id);
          profileState.setCommands(await ListCommands());
          setDeleteCommandRequest(null);
          notify(tr("commandDeleted"), "success");
        }}
      />}
      {quitConfirmOpen && <ConfirmDialog
        locale={profileSettings?.language || "en"}
        title={tr("quitConfirm")}
        body={tr(quitWithEditors ? "quitWithEditors" : "quitConfirmBody")}
        confirmText={tr("quitAction")}
        onClose={() => { quitConfirmOpenRef.current = false; setQuitConfirmOpen(false); }}
        onConfirm={async () => {
          await Promise.all(Object.values(dirtyDocumentsRef.current).map(handle => handle.discard?.()));
          await CloseWindow();
        }}
      />}
      {commandVars && <CommandVarsDialog {...commandVars} locale={profileSettings?.language || "en"} onClose={() => setCommandVars(null)} onSubmit={(resolved) => { setCommandVars(null); commandVars.send(resolved); }} />}
      {prodCommandConfirm && <ConfirmDialog
        locale={profileSettings?.language || "en"}
        title={tr("prodCmdConfirmTitle", { host: prodCommandConfirm.targetTitle })}
        body={`${prodCommandConfirm.commandName}\n\n${prodCommandConfirm.command}`}
        confirmText={tr("prodCmdConfirmAction")}
        onClose={() => setProdCommandConfirm(null)}
        onConfirm={async () => {
          const pending = prodCommandConfirm;
          setProdCommandConfirm(null);
          await pending.run();
        }}
      />}
      {deployKeyTab && <DeployKeyDialog
        sessionId={deployKeyTab.id}
        hostTitle={tabLabel(deployKeyTab)}
        profile={sessionProfile(deployKeyTab, profileById.get(deployKeyTab.profileId))}
        locale={profileSettings?.language || "en"}
        onNotify={notify}
        onClose={() => setDeployKeyTab(null)}
        onSwitchToKeyAuth={async (privateKeyPath) => {
          const profile = profilesRef.current.find(item => item.id === deployKeyTab.profileId);
          if (!profile || !matchesEndpoint(deployKeyTab, profile)) throw new Error(tr("sessionTargetChanged"));
          await UpdateProfile(new types.Profile({ ...profile, authType: "privateKey", privateKeyPath }));
          await profileReload();
          notify(tr("deployKeyAuthSwitched"), "success");
        }}
      />}
      {compareDiff && <DiffModal
        mode="compare"
        title={tr("diffCompareTitle")}
        leftLabel={compareDiff.leftTitle}
        rightLabel={compareDiff.rightTitle}
        oldText={compareDiff.leftText}
        newText={compareDiff.rightText}
        oldEol={compareDiff.leftEol}
        newEol={compareDiff.rightEol}
        locale={profileSettings?.language || "en"}
        onClose={() => setCompareDiff(null)}
      />}
      {sessionSecretRequest && <SecretModal request={sessionSecretRequest} language={profileSettings?.language || "en"} onClose={sessionCancelSecretRequest} onSubmit={async (password, passphrase) => { const request = sessionSecretRequest; if (!request) return; await sessionSubmitSecret(request, password, passphrase); sessionSetSecretRequest(null); }} />}
      {activeKiRequest && <KeyboardInteractiveDialog key={activeKiRequest.requestId} request={activeKiRequest} language={profileSettings?.language || "en"} onSubmit={(answers) => answerKiRequest(activeKiRequest, answers, false)} onCancel={() => answerKiRequest(activeKiRequest, [], true)} />}
      {settingsPrompt && <UnsavedChangesDialog
        title={t(profileSettings?.language || "en", "unsavedSettingsTitle")}
        body={t(profileSettings?.language || "en", "unsavedSettingsBody")}
        locale={profileSettings?.language || "en"}
        onCancel={() => setSettingsPrompt(null)}
        onDiscard={() => {
          const next = settingsPrompt.next;
          settingsDirtyRef.current = { dirty: false, save: async () => true };
          setSettingsPrompt(null);
          setDrawer(next);
        }}
        onSave={async () => {
          const ok = await settingsDirtyRef.current.save();
          if (ok) {
            const next = settingsPrompt.next;
            settingsDirtyRef.current = { dirty: false, save: async () => true };
            setSettingsPrompt(null);
            setDrawer(next);
          }
          return ok;
        }}
      />}
      {unsavedPrompt && <UnsavedChangesDialog
        key={unsavedPrompt.tab.id}
        title={unsavedPrompt.tab.title}
        locale={profileSettings?.language || "en"}
        onCancel={() => { unsavedPrompt.resolve(false); setUnsavedPrompt(null); }}
        onDiscard={async () => {
          const id = unsavedPrompt.tab.id;
          await dirtyDocumentsRef.current[id]?.discard?.();
          delete dirtyDocumentsRef.current[id];
          setDirtyTabIds((prev) => prev.filter(item => item !== id));
          unsavedPrompt.resolve(true);
          setUnsavedPrompt(null);
        }}
        onSave={async () => {
          const handle = dirtyDocumentsRef.current[unsavedPrompt.tab.id];
          const ok = !!handle && await handle.save();
          if (ok) {
            delete dirtyDocumentsRef.current[unsavedPrompt.tab.id];
            setDirtyTabIds((prev) => prev.filter((id) => id !== unsavedPrompt.tab.id));
            unsavedPrompt.resolve(true);
            setUnsavedPrompt(null);
          }
          return ok;
        }}
      />}
      {disconnectPrompt && <ConfirmDialog
        locale={profileSettings?.language || "en"}
        title={tr("disconnectConfirm")}
        body={tr("disconnectConfirmBody", { title: tabLabel(sessionTabs.find(tab => tab.id === disconnectPrompt.tab.id) || disconnectPrompt.tab) })}
        confirmText={tr("disconnectAction")}
        onClose={() => { disconnectPrompt.resolve(false); setDisconnectPrompt(null); }}
        onConfirm={() => { disconnectPrompt.resolve(true); setDisconnectPrompt(null); }}
      />}
      {updateCheck.promptOpen && updateCheck.result && <UpdateDialog
        result={updateCheck.result}
        locale={profileSettings?.language || "en"}
        onSkip={updateCheck.skipVersion}
        onClose={updateCheck.dismissPrompt}
      />}
      <ToastStack toasts={toasts} onDismiss={dismissToast} onPauseChange={setToastsPaused} locale={lang} />
      <ContextMenu menu={ctxMenu} setMenu={setCtxMenu} />
    </div>
    </TransfersProvider>
  );
}

export default App;
