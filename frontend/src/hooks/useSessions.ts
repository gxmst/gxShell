import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EventsOn } from "../../wailsjs/runtime/runtime";
import { Connect, ConnectTerminal, ConnectTerminalAt, ConnectQuick, ConnectWithSecrets, ConnectLocal, ConnectLocalShell, Disconnect, ListSessions, Reconnect, ReconnectWithSecrets, StopMonitor } from "../../wailsjs/go/app/App";
import { types } from "../../wailsjs/go/models";
import type { SecretRequest, Tab } from "../types";
import { needsSecret, tabTitle } from "../utils/format";
import { isAttachedExecSession, isHostTerminal, matchesEndpoint, sameLiveSession, sameTerminal, terminalKey, workbenchTabKey } from "../utils/sessionIdentity";
import { t, type LangKey } from "../i18n";
import { orderTabs } from "../components/TabBar/tabLayout";

type UseSessionsOptions = {
  profiles: types.Profile[];
  notify: (text: string, tone?: "info" | "error" | "success") => void;
  reload: () => Promise<void>;
  disposeTerminal: (id: string) => void;
  restoreWorkspace?: boolean;
  language?: string;
  beforeCloseTab?: (tab: Tab) => boolean | Promise<boolean>;
  onSessionReplaced?: (oldID: string, newID: string) => void;
  floatingTabIds?: readonly string[];
  isTabInScope?: (tab: Tab) => boolean;
  onSelectExisting?: (id: string) => void;
};

const isSessionNotFoundError = (err: unknown) => String(err).toLowerCase().includes("session not found");

// Errors that waiting cannot fix. A rejected or changed host key needs a human
// decision, and a rejected credential needs a new secret, so retrying only
// repeats the same prompt on every backoff step — and for password auth it also
// risks tripping the server's own brute-force protection. The messages are
// matched on the Go and golang.org/x/crypto wording, which is what the backend
// returns for these cases.
const isPermanentConnectError = (message: string) => {
  const text = message.toLowerCase();
  return [
    "host key",                    // changed, or rejected by the user
    "unable to authenticate",
    "authentication failed",
    "no supported methods remain",
    "permission denied",
    "no such host",                // DNS
    "ssh target changed",
  ].some((marker) => text.includes(marker));
};


// A profile can be present in the tab strip while its transport is being
// replaced or restored. Treat those states as occupied so a second connect
// cannot race the recovery path and create duplicate sessions.
const isSessionBusy = (state: string) => (
  state === "connecting"
  || state === "connected"
  || state === "reconnecting"
  || state === "restoring"
);

type RuntimeEvent = {
  sessionId?: string;
  runtimeId?: string;
  generation?: number;
};

// Once removed, an ID cannot claim another reply. A replacement already has
// an owner, whereas an explicit close may leave a new session unclaimed.
type SessionUpdate = Partial<Pick<Tab, "state" | "error" | "encoding">> & {
  removed?: "closed" | "replaced";
};

type ClosedTabRecord = {
  tab: Tab;
  quickProfile?: types.Profile;
};

type PendingRestoreMetadata = Pick<Tab, "title" | "customTitle" | "pinned"> & {
  closedRecord?: ClosedTabRecord;
};

type SessionOpenOptions = {
  preserveActiveTab?: boolean;
  focusRevision?: number;
  instanceId?: string;
};

const rememberRuntimeGeneration = (generations: Map<string, number>, runtimeID: string, generation: number) => {
  const current = generations.get(runtimeID) || 0;
  if (generation <= current) return;
  // Refresh insertion order so the bounded map behaves like a small LRU. Late
  // transport events are short-lived; 512 runtimes leaves a generous fence
  // without growing forever during a long-running app session.
  generations.delete(runtimeID);
  generations.set(runtimeID, generation);
  if (generations.size > 512) {
    const oldest = generations.keys().next().value;
    if (oldest) generations.delete(oldest);
  }
};

// Only the fields the backend actually reported are returned, so spreading the
// result onto an existing tab can never blank out an identity it already has.
const runtimeFields = (info: types.SessionInfo) => {
  const generation = Number(info.generation || 0);
  const runtimeId = info.runtimeId || (info.profileId ? `profile:${terminalKey(info.profileId, info.instanceId)}` : "");
  return {
    instanceId: info.instanceId || "",
    ...(info.encoding ? { encoding: info.encoding } : {}),
    ...(info.endpointId ? { endpointId: info.endpointId } : {}),
    ...(info.host ? { host: info.host, port: info.port, username: info.username, connectedName: info.name, connectedColor: info.color } : {}),
    ...(runtimeId ? { runtimeId } : {}),
    ...(generation > 0 ? { connectionGeneration: generation } : {}),
  };
};

// A connect reply can arrive after the connected event and a user-selected
// encoding. Only a snapshot for a different physical ID can reset the codec.
function mergeRuntime(tab: Tab, runtime: ReturnType<typeof runtimeFields>) {
  return { ...tab, ...runtime, encoding: tab.encoding ?? runtime.encoding };
}

function sessionTitle(profile: types.Profile | undefined, info: types.SessionInfo) {
  return tabTitle(profile && matchesEndpoint(info, profile) ? profile : undefined, info.name || info.host);
}

function connectSaved(profile: Pick<types.Profile, "id" | "endpointId">, instanceId = "", secrets?: { password: string; passphrase: string }) {
  const { password = "", passphrase = "" } = secrets || {};
  if (profile.endpointId) return ConnectTerminalAt(profile.id, instanceId, profile.endpointId, password, passphrase, 120, 36);
  if (instanceId) return ConnectTerminal(profile.id, instanceId, password, passphrase, 120, 36);
  return secrets ? ConnectWithSecrets(profile.id, password, passphrase, 120, 36) : Connect(profile.id, 120, 36);
}

function replaceSessionTabs(items: Tab[], oldID: string, info: types.SessionInfo, title: string): Tab[] {
  const runtime = runtimeFields(info);
  const original = items.find(tab => tab.id === oldID);
  const encoding = items.find(tab => tab.id === info.id)?.encoding ?? info.encoding;
  return items.filter((tab) => tab.id !== info.id || tab.id === oldID).map((tab) => {
    if (tab.type === "markdown" && tab.remoteSessionId === oldID) {
      if ((tab.endpointId || original?.endpointId) !== info.endpointId) return tab;
      return { ...tab, ...runtime, profileId: info.profileId, remoteSessionId: info.id };
    }
    return tab.id === oldID
      ? { ...tab, workbenchId: workbenchTabKey(tab), id: info.id, ...runtime, encoding, profileId: info.profileId, title: tab.customTitle ? tab.title : title, state: info.state, error: info.error }
      : tab;
  });
}

type WorkspaceConnection = { profileId: string; instanceId?: string; endpointId?: string };

const readWorkspaceProfiles = (): { items: WorkspaceConnection[]; activeProfileId: string } => {
  try {
    const parsed = JSON.parse(localStorage.getItem("gx:workspaceProfiles") || "[]");
    const items: WorkspaceConnection[] = [];
    for (const value of Array.isArray(parsed) ? parsed.slice(0, 20) : []) {
      const item = typeof value === "string" ? { profileId: value } : value;
      if (!item || typeof item.profileId !== "string" || !item.profileId || item.profileId.length > 256 || (item.instanceId !== undefined && (typeof item.instanceId !== "string" || !/^[a-zA-Z0-9-]{0,64}$/.test(item.instanceId)))) continue;
      if (!items.some((prior) => sameTerminal(prior, item.profileId, item.instanceId))) items.push({ profileId: item.profileId, instanceId: item.instanceId, endpointId: item.endpointId });
    }
    return { items, activeProfileId: localStorage.getItem("gx:workspaceActiveProfile") || "" };
  } catch {
    return { items: [], activeProfileId: "" };
  }
};

export async function restoreProfilesInBatches<T>(
  profiles: T[],
  connect: (profile: T) => void | Promise<void>,
  batchSize = 3,
) {
  const size = Math.max(1, Math.floor(batchSize));
  for (let index = 0; index < profiles.length; index += size) {
    await Promise.all(profiles.slice(index, index + size).map((profile) => connect(profile)));
  }
}

export function useSessions(options: UseSessionsOptions) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [selectedId, setActiveTabState] = useState("");
  const floatingTabIds = useRef(options.floatingTabIds);
  floatingTabIds.current = options.floatingTabIds;
  const isTabInScope = useRef(options.isTabInScope);
  isTabInScope.current = options.isTabInScope;
  const isVisibleTab = useCallback((tab: Tab) =>
    !floatingTabIds.current?.includes(tab.id) && isTabInScope.current?.(tab) !== false, []);
  // Hydration and window ownership can change in the same render. Never expose
  // a hidden ID to workbench actions, even before the first effect runs.
  const activeTab = useMemo(() => {
    const floating = options.floatingTabIds;
    if (!floating && !options.isTabInScope) return selectedId;
    // An explicit selection outside the filter lets App reveal that host.
    if (!floating?.includes(selectedId) && tabs.some(tab => tab.id === selectedId)) return selectedId;
    const mainTabs = orderTabs(tabs.filter(tab => !floating?.includes(tab.id)));
    const scopedTab = options.isTabInScope && mainTabs.find(options.isTabInScope);
    return scopedTab?.id || mainTabs[0]?.id || "";
  }, [options.floatingTabIds, options.isTabInScope, selectedId, tabs]);
  const focusRevision = useRef(0);
  const beginFocusRequest = useCallback(() => ++focusRevision.current, []);
  const isFocusRequestCurrent = useCallback((revision: number) => focusRevision.current === revision, []);
  const setActiveTab = useCallback((value: React.SetStateAction<string>) => {
    focusRevision.current += 1;
    setActiveTabState(value);
  }, []);
  const selectExisting = useRef(options.onSelectExisting ?? setActiveTab);
  selectExisting.current = options.onSelectExisting ?? setActiveTab;
  const finishFocusRequest = useCallback((id: string, revision: number) => {
    setActiveTabState((current) => focusRevision.current === revision ? id : current);
  }, []);
  const restoreActiveTab = useCallback((id: string) => {
    finishFocusRequest(id, 0);
  }, [finishFocusRequest]);
  const [secretRequest, setSecretRequest] = useState<SecretRequest | null>(null);
  const workspaceProfiles = useRef(readWorkspaceProfiles());
  const workspaceRestoreStarted = useRef(false);
  const pendingWorkspaceActiveProfile = useRef("");
  const [workspaceRestoreReady, setWorkspaceRestoreReady] = useState(false);
  const [sessionsHydrated, setSessionsHydrated] = useState(false);
  const runtimeGenerations = useRef<Map<string, number>>(new Map());
  const closedTabs = useRef<ClosedTabRecord[]>([]);
  const [closedTabCount, setClosedTabCount] = useState(0);
  const closeQueue = useRef<Promise<boolean> | null>(null);
  const bulkClosing = useRef(false);
  const [closingTabs, setClosingTabs] = useState(false);
  const beforeCloseTabRef = useRef(options.beforeCloseTab);
  beforeCloseTabRef.current = options.beforeCloseTab;
  const pendingRestoreMetadata = useRef<Map<string, PendingRestoreMetadata>>(new Map());

  const active = useMemo(() => tabs.find((tab) => tab.id === activeTab), [tabs, activeTab]);

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const notifyRef = useRef(options.notify);
  notifyRef.current = options.notify;
  // Every notification in this hook is user-facing. Resolve the locale once so
  // the callbacks below read as a key plus its parameters instead of repeating
  // the `options.language || "en"` fallback (and the zh/en ternaries) inline.
  const language = options.language || "en";
  const tr = useCallback((key: LangKey, params?: Record<string, string>) => t(language, key, params), [language]);
  const reloadRef = useRef(options.reload);
  reloadRef.current = options.reload;
  const disposeTerminalRef = useRef(options.disposeTerminal);
  disposeTerminalRef.current = options.disposeTerminal;
  const onSessionReplaced = useRef(options.onSessionReplaced);
  onSessionReplaced.current = options.onSessionReplaced;
  // Events can precede the Wails reply that first supplies a session ID.
  // Retain changes only for the lifetime of each outstanding snapshot.
  const pendingSnapshots = useRef(new Set<Map<string, SessionUpdate>>());
  const recordSessionUpdate = useCallback((id: string, update: SessionUpdate) => {
    for (const changes of pendingSnapshots.current) {
      const previous = changes.get(id);
      if (!previous?.removed) changes.set(id, { ...previous, ...update });
    }
  }, []);
  const replaceTerminal = useCallback((oldID: string, newID: string) => {
    if (oldID === newID) return;
    recordSessionUpdate(oldID, { removed: "replaced" });
    disposeTerminalRef.current(oldID);
    onSessionReplaced.current?.(oldID, newID);
  }, [recordSessionUpdate]);
  const profilesRef = useRef(options.profiles);
  profilesRef.current = options.profiles;

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  // Keep the last color assigned to this endpoint if the profile is later
  // removed or redirected. A new server's color cannot relabel the old one.
  useEffect(() => {
    const byId = new Map(options.profiles.map(profile => [profile.id, profile]));
    setTabs(current => {
      let changed = false;
      const next = current.map(tab => {
        const profile = byId.get(tab.profileId);
        if (!tab.endpointId || !profile || !matchesEndpoint(tab, profile) || profile.color === tab.connectedColor) return tab;
        changed = true;
        return { ...tab, connectedColor: profile.color };
      });
      return changed ? next : current;
    });
  }, [options.profiles]);

  // One-off quick connections intentionally never reach profiles.json. Keep
  // their connection material in renderer memory so a tab can still be
  // manually reconnected during this app run.
  const quickProfiles = useRef<Map<string, types.Profile>>(new Map());

  // Only UI-initiated fresh connections create an optimistic "connecting"
  // tab from the backend event. External gxshell-cli connections emit the same
  // low-level event and must not steal focus from the user's current work.
  const creatingProfiles = useRef<Set<string>>(new Set());
  // Workspace restoration creates the same optimistic connecting tabs as a
  // user initiated connection. Keep those events from moving focus away from
  // a local document that was opened during startup.
  const preserveFocusProfiles = useRef<Set<string>>(new Set());
  const connectionFocus = useRef<Map<string, number>>(new Map());
  const connectingSessionProfiles = useRef<Map<string, string>>(new Map());
  // Connect failures are delivered both as terminal:error and as a rejected
  // Connect promise. Remember the profile whose event was already surfaced so
  // the Promise catch does not show the same message a second time.
  const recentConnectionErrorProfiles = useRef<Map<string, number>>(new Map());

  // Auto-reconnect bookkeeping. Keyed by the tab id that owned the session that
  // dropped. userClosing marks ids the user is intentionally closing so their
  // disconnect does not trigger a reconnect.
  const autoReconnect = useRef<Record<string, { attempts: number; timer: number; inFlight?: boolean; gaveUp?: boolean; cancelledByClose?: boolean }>>({});
  const userClosing = useRef<Set<string>>(new Set());
  // Session ids whose backend-owned reconnect this renderer observed on a live
  // tab. The cli-session-replaced handler consumes the record to tell a
  // user-closed tab (tab gone, record present: honor the close, disconnect the
  // unclaimed replacement) from a session this renderer never showed (reload
  // race: keep the session visible rather than killing live CLI work).
  const recoveringTabs = useRef(new Map<string, "open" | "closed">());
  const scheduleAutoReconnectRef = useRef<(tabId: string) => void>(() => undefined);

  const clearAutoReconnect = useCallback((tabId: string) => {
    const entry = autoReconnect.current[tabId];
    if (entry) {
      window.clearTimeout(entry.timer);
      delete autoReconnect.current[tabId];
    }
  }, []);

  const acceptRuntimeEvent = useCallback((event: RuntimeEvent) => {
    const runtimeID = event.runtimeId;
    const generation = Number(event.generation || 0);
    if (!runtimeID || generation <= 0) return true;
    const current = runtimeGenerations.current.get(runtimeID) || 0;
    if (generation < current) return false;
    if (generation > current) rememberRuntimeGeneration(runtimeGenerations.current, runtimeID, generation);
    return true;
  }, []);

  const rememberSessionInfo = useCallback((info: types.SessionInfo) => {
    const fields = runtimeFields(info);
    if (fields.runtimeId && fields.connectionGeneration) {
      rememberRuntimeGeneration(runtimeGenerations.current, fields.runtimeId, fields.connectionGeneration);
    }
    return fields;
  }, []);

  useEffect(() => {
    const offConnecting = EventsOn("terminal:connecting", (info: types.SessionInfo) => {
      const key = terminalKey(info?.profileId, info?.instanceId);
      if (!info?.id || !acceptRuntimeEvent(info) || !creatingProfiles.current.has(key)) return;
      const runtime = rememberSessionInfo(info);
      connectingSessionProfiles.current.set(info.id, info.profileId);
      const profile = profilesRef.current.find((item) => item.id === info.profileId) || quickProfiles.current.get(info.profileId);
      setTabs((items) => items.some((tab) => tab.id === info.id)
        ? items
        : [...items, { id: info.id, ...runtime, profileId: info.profileId, title: sessionTitle(profile, info), state: "connecting" }]);
      const preserveActiveTab = preserveFocusProfiles.current.has(key);
      const revision = connectionFocus.current.get(key);
      if (preserveActiveTab) setActiveTabState((current) => current || info.id);
      else if (revision !== undefined) finishFocusRequest(info.id, revision);
      else setActiveTab(info.id);
    });
    const offConnected = EventsOn("terminal:connected", (info: types.SessionInfo) => {
      if (!acceptRuntimeEvent(info)) return;
      // An attached channel connects once. Its initial reply owns the tab,
      // and a delayed connected event must never revive an exited command.
      if (isAttachedExecSession(info)) return;
      const runtime = rememberSessionInfo(info);
      connectingSessionProfiles.current.delete(info.id);
      // A disconnected physical session never connects again. A reconnect
      // receives a new ID, even when the saved profile stays the same.
      setTabs(items => items.map(tab => tab.id === info.id && (tab.state === "connecting" || tab.state === "connected" || tab.state === "restoring")
        ? { ...mergeRuntime(tab, runtime), state: "connected", error: undefined }
        : tab));
      // No toast for the ordinary outcome: the tab's own state is the feedback,
      // and App records every connection state change in the activity history
      // already. Failures still toast, from terminal:error below.
    });
    const offDisconnected = EventsOn("terminal:disconnected", (info: types.SessionInfo) => {
      if (!acceptRuntimeEvent(info)) return;
      recordSessionUpdate(info.id, { state: "disconnected" });
      connectingSessionProfiles.current.delete(info.id);
      setTabs((items) => items.map((tab) => tab.id === info.id ? { ...tab, state: "disconnected" } : tab));
      scheduleAutoReconnectRef.current(info.id);
    });
    const offError = EventsOn("terminal:error", (payload: { sessionId: string; error: string; runtimeId?: string; generation?: number }) => {
      if (!acceptRuntimeEvent(payload)) return;
      recordSessionUpdate(payload.sessionId, { state: "error", error: payload.error });
      const failedTab = tabsRef.current.find((tab) => tab.id === payload.sessionId);
      const failedProfileId = failedTab?.profileId || connectingSessionProfiles.current.get(payload.sessionId);
      if (failedProfileId && !isAttachedExecSession(failedTab)) {
        recentConnectionErrorProfiles.current.set(failedProfileId, Date.now());
      }
      connectingSessionProfiles.current.delete(payload.sessionId);
      setTabs((items) => items.map((tab) => tab.id === payload.sessionId ? { ...tab, state: "error", error: payload.error } : tab));
      notifyRef.current(payload.error, "error");
      scheduleAutoReconnectRef.current(payload.sessionId);
    });
    const offEncoding = EventsOn("terminal:encoding", (payload: RuntimeEvent & { sessionId: string; encoding: string }) => {
      if (!acceptRuntimeEvent(payload)) return;
      recordSessionUpdate(payload.sessionId, { encoding: payload.encoding });
      setTabs((items) => items.map((tab) => tab.id === payload.sessionId ? { ...tab, encoding: payload.encoding } : tab));
    });
    const offCliSession = EventsOn("terminal:cli-session", (info: types.SessionInfo) => {
      if (!info?.id || !acceptRuntimeEvent(info)) return;
      const runtime = rememberSessionInfo(info);
      const profile = profilesRef.current.find((item) => item.id === info.profileId) || quickProfiles.current.get(info.profileId);
      const title = sessionTitle(profile, info);
      setTabs((items) => {
        const existing = items.find((tab) => tab.id === info.id);
        if (existing) {
          if (existing.profileId === info.profileId && existing.title === title && existing.state === info.state && !existing.error) return items;
          return items.map((tab) => tab.id === info.id
            ? { ...mergeRuntime(tab, runtime), profileId: info.profileId, title: tab.customTitle ? tab.title : title, state: info.state, error: undefined }
            : tab);
        }
        return [...items, { id: info.id, ...runtime, profileId: info.profileId, title, state: info.state }];
      });
      // Do not steal focus from the user's current terminal. If the CLI session
      // is the first tab, make it active so its buffered output has a visible
      // host immediately.
      setActiveTabState((current) => current || info.id);
    });
    const offCliSessionRecovering = EventsOn("terminal:cli-session-recovering", (payload: { sessionId: string; runtimeId?: string; generation?: number }) => {
      if (!payload?.sessionId || !acceptRuntimeEvent(payload)) return;
      clearAutoReconnect(payload.sessionId);
      // The backend owns this reconnect. Suppress the normal disconnected
      // event path so it cannot start a second connection in parallel.
      userClosing.current.add(payload.sessionId);
      // Record that this renderer showed a live tab for the reconnect — see
      // recoveringTabs above for how the replaced handler consumes it.
      if (tabsRef.current.some((tab) => tab.id === payload.sessionId)) {
        recoveringTabs.current.set(payload.sessionId, "open");
      }
      setTabs((items) => items.map((tab) => tab.id === payload.sessionId
        ? { ...tab, state: "reconnecting", error: undefined }
        : tab));
    });
    const offCliSessionReplaced = EventsOn("terminal:cli-session-replaced", (payload: { oldSessionId: string; session: types.SessionInfo }) => {
      const info = payload?.session;
      if (!payload?.oldSessionId || !info?.id || !acceptRuntimeEvent(info)) return;
      const runtime = rememberSessionInfo(info);
      clearAutoReconnect(payload.oldSessionId);
      userClosing.current.delete(payload.oldSessionId);
      // A closing tab may still be visible while its monitor is stopping.
      const recovery = recoveringTabs.current.get(payload.oldSessionId);
      recoveringTabs.current.delete(payload.oldSessionId);
      if (recovery === "closed" || (recovery === "open" && !tabsRef.current.some(tab => tab.id === payload.oldSessionId))) {
        if (!tabsRef.current.some(tab => tab.id === info.id)) void Disconnect(info.id).catch(() => undefined);
        return;
      }
      replaceTerminal(payload.oldSessionId, info.id);
      const profile = profilesRef.current.find((item) => item.id === info.profileId);
      setTabs((items) => {
        const oldTab = items.find((tab) => tab.id === payload.oldSessionId);
        const replaced = replaceSessionTabs(items, payload.oldSessionId, info, sessionTitle(profile, info));
        if (!oldTab) {
          return [...replaced, {
            id: info.id, ...runtime, encoding: items.find(tab => tab.id === info.id)?.encoding ?? info.encoding,
            profileId: info.profileId, title: sessionTitle(profile, info), state: info.state,
          }];
        }
        return replaced;
      });
      setActiveTabState((current) => current === payload.oldSessionId ? info.id : current);
    });
    return () => {
      offConnecting(); offConnected(); offDisconnected(); offError(); offEncoding(); offCliSession(); offCliSessionRecovering(); offCliSessionReplaced();
    };
  }, [acceptRuntimeEvent, clearAutoReconnect, rememberSessionInfo, finishFocusRequest, setActiveTab, replaceTerminal, recordSessionUpdate]);

  // A renderer reload should not make still-running backend sessions vanish.
  // Hydrate the tab strip from the authoritative managers, while merging with
  // any CLI/session events that arrived during startup.
  useEffect(() => {
    let cancelled = false;
    const snapshots = pendingSnapshots.current;
    const changes = new Map<string, SessionUpdate>();
    snapshots.add(changes);
    ListSessions().then((items) => {
      if (cancelled || !items?.length) return;
      const available = items.filter(info => info?.id && !changes.get(info.id)?.removed && acceptRuntimeEvent(info));
      setTabs((current) => {
        const byID = new Map(current.map((tab) => [tab.id, tab]));
        for (const info of available) {
          const profile = profilesRef.current.find((item) => item.id === info.profileId) || quickProfiles.current.get(info.profileId);
          const prior = byID.get(info.id);
          const runtime = rememberSessionInfo(info);
          byID.set(info.id, {
            ...(prior || {}),
            id: info.id,
            ...runtime,
            profileId: info.profileId || "",
            title: prior?.title || (isAttachedExecSession(info) ? info.name : sessionTitle(profile, info)),
            state: info.state,
            local: !info.profileId,
            type: !info.profileId ? "local" : "ssh",
            error: info.error || undefined,
            ...changes.get(info.id),
          });
        }
        return Array.from(byID.values());
      });
      const firstVisible = available.find(info => !floatingTabIds.current?.includes(info.id));
      setActiveTabState((current) => current || firstVisible?.id || "");
    }).catch((err) => notifyRef.current(String(err), "error"))
      .finally(() => {
        snapshots.delete(changes);
        if (!cancelled) setSessionsHydrated(true);
      });
    return () => {
      cancelled = true;
      snapshots.delete(changes);
    };
  }, [acceptRuntimeEvent, rememberSessionInfo]);

  const appendSession = useCallback(async (profile: types.Profile, info: types.SessionInfo, sessionOptions: SessionOpenOptions = {}) => {
    const runtime = rememberSessionInfo(info);
    const key = terminalKey(profile.id, info.instanceId);
    const restore = pendingRestoreMetadata.current.get(key);
    pendingRestoreMetadata.current.delete(key);
    setTabs(items => {
      const existing = items.find(tab => tab.id === info.id);
      const tab: Tab = {
        ...(existing ? mergeRuntime(existing, runtime) : runtime),
        id: info.id,
        profileId: info.profileId,
        title: restore?.customTitle ? restore.title : existing?.customTitle ? existing.title : sessionTitle(profile, info),
        customTitle: restore?.customTitle || existing?.customTitle,
        pinned: restore?.pinned || existing?.pinned,
        state: existing?.state === "reconnecting" ? existing.state : info.state,
        error: info.error,
      };
      return existing ? items.map(item => item.id === info.id ? tab : item) : [...items, tab];
    });
    if (sessionOptions.preserveActiveTab) setActiveTabState((current) => current || info.id);
    else if (sessionOptions.focusRevision !== undefined) finishFocusRequest(info.id, sessionOptions.focusRevision);
    else setActiveTab(info.id);
    if (restore?.closedRecord) {
      const index = closedTabs.current.indexOf(restore.closedRecord);
      if (index >= 0) closedTabs.current.splice(index, 1);
      setClosedTabCount(closedTabs.current.length);
    }
    await reloadRef.current();
  }, [rememberSessionInfo, finishFocusRequest, setActiveTab]);

  // A reconnect can finish after the user closes its old tab. Do not leave the
  // newly-created backend session running without a renderer owner. If the new
  // id is already represented by another tab, that tab owns the session and it
  // must not be disconnected here.
  const disconnectUnclaimed = useCallback((info: types.SessionInfo) => {
    if (info.id && !tabsRef.current.some(item => item.id === info.id) && !creatingProfiles.current.has(terminalKey(info.profileId, info.instanceId))) {
      void Disconnect(info.id).catch(() => undefined);
    }
  }, []);

  // The RPC returns a snapshot from the handshake. An exit, encoding change,
  // or explicit close can arrive while the backend finishes startup actions.
  const requestSession = useCallback(async (open: () => Promise<types.SessionInfo>, oldID?: string) => {
    const changes = new Map<string, SessionUpdate>();
    pendingSnapshots.current.add(changes);
    try {
      const info = await open();
      const update = changes.get(info.id);
      if (update?.removed || !acceptRuntimeEvent(info)) {
        const staleID = oldID || info.id;
        setTabs(items => items.map(tab => tab.id === staleID && isSessionBusy(tab.state) ? { ...tab, state: "disconnected" } : tab));
        return null;
      }
      const removed = oldID && changes.get(oldID)?.removed;
      if (removed) {
        if (removed === "closed" && !update?.state) disconnectUnclaimed(info);
        return null;
      }
      return update ? new types.SessionInfo({ ...info, ...update }) : info;
    } finally {
      pendingSnapshots.current.delete(changes);
    }
  }, [acceptRuntimeEvent, disconnectUnclaimed]);

  const openSession = useCallback(async (profile: types.Profile, password: string, passphrase: string, sessionOptions: SessionOpenOptions = {}) => {
    const request = { ...sessionOptions, focusRevision: sessionOptions.preserveActiveTab ? undefined : sessionOptions.focusRevision ?? beginFocusRequest() };
    const key = terminalKey(profile.id, request.instanceId);
    notifyRef.current(tr("connectingTo", { name: profile.name || profile.host }), "info");
    creatingProfiles.current.add(key);
    if (sessionOptions.preserveActiveTab) preserveFocusProfiles.current.add(key);
    if (request.focusRevision !== undefined) connectionFocus.current.set(key, request.focusRevision);
    try {
      const secrets = profile.rememberPassword && !password && !passphrase ? undefined : { password, passphrase };
      const info = await requestSession(() => connectSaved(profile, request.instanceId, secrets));
      if (!info) {
        pendingRestoreMetadata.current.delete(key);
        return "";
      }
      await appendSession(profile, info, request);
      return info.state === "connected" ? info.id : "";
    } finally {
      creatingProfiles.current.delete(key);
      preserveFocusProfiles.current.delete(key);
      connectionFocus.current.delete(key);
    }
  }, [appendSession, beginFocusRequest, requestSession, tr]);

  const connectWorkspaceProfile = useCallback(async (profile: types.Profile, password = "", passphrase = "", instanceId = "") => {
    const existing = tabsRef.current.find((tab) => sameTerminal(tab, profile.id, instanceId) && isSessionBusy(tab.state));
    if (existing && !matchesEndpoint(existing, profile)) throw new Error(tr("sessionTargetChanged"));
    if (existing) return existing.id;
    if (creatingProfiles.current.has(terminalKey(profile.id, instanceId))) throw new Error(tr("connectionInProgress", { name: profile.name || profile.host }));
    return openSession(profile, password, passphrase, { preserveActiveTab: true, instanceId });
  }, [openSession, tr]);

  const connectProfile = useCallback(async (profile: types.Profile, sessionOptions: SessionOpenOptions = {}) => {
    if (creatingProfiles.current.has(terminalKey(profile.id, sessionOptions.instanceId))) {
      notifyRef.current(tr("connectionInProgress", { name: profile.name || profile.host }), "info");
      return;
    }
    const existing = tabsRef.current.find((tab) => sameTerminal(tab, profile.id, sessionOptions.instanceId) && isSessionBusy(tab.state));
    if (existing) {
      if (!matchesEndpoint(existing, profile)) {
        notifyRef.current(tr("sessionTargetChanged"), "error");
        return;
      }
      if (!sessionOptions.preserveActiveTab) selectExisting.current(existing.id);
      notifyRef.current(tr(existing.state !== "connected" ? "connectionInProgress" : "alreadyConnected", { name: existing.title }), "info");
      return;
    }
    if (needsSecret(profile)) {
      setSecretRequest({ profile, mode: "connect", instanceId: sessionOptions.instanceId });
      return;
    }
    try {
      await openSession(profile, "", "", sessionOptions);
    } catch (err) {
      // The backend also emits terminal:error after a low-level SSH failure,
      // which updates the optimistic tab. This catch closes the Promise path
      // for failures that happen before a session id exists (profile/secrets,
      // rate limiting, etc.) instead of leaving an unhandled rejection.
      const eventAt = recentConnectionErrorProfiles.current.get(profile.id) || 0;
      const alreadySurfaced = Date.now() - eventAt < 2000;
      recentConnectionErrorProfiles.current.delete(profile.id);
      if (!alreadySurfaced && !String(err).toLowerCase().includes("connection cancelled")) {
        notifyRef.current(`${profile.name || profile.host}: ${String(err)}`, "error");
      }
    }
  }, [openSession, tr]);

  useEffect(() => {
    if (!sessionsHydrated || workspaceRestoreStarted.current || options.restoreWorkspace === undefined) return;
    if (!options.restoreWorkspace) {
      workspaceRestoreStarted.current = true;
      try {
        localStorage.removeItem("gx:workspaceProfiles");
        localStorage.removeItem("gx:workspaceActiveProfile");
      } catch {}
      setWorkspaceRestoreReady(true);
      return;
    }
    workspaceRestoreStarted.current = true;
    const matched = workspaceProfiles.current.items.flatMap((item) => {
      const profile = options.profiles.find((profile) => profile.id === item.profileId);
      return profile && (!item.endpointId || item.endpointId === profile.endpointId) ? [{ profile, instanceId: item.instanceId }] : [];
    });
    const alreadyLive = new Set(tabsRef.current
      .filter((tab) => isHostTerminal(tab) && isSessionBusy(tab.state))
      .map((tab) => terminalKey(tab.profileId, tab.instanceId)));
    const pending = matched.filter((item) => !alreadyLive.has(terminalKey(item.profile.id, item.instanceId)));
    const restorable = pending.filter((item) => !needsSecret(item.profile));
    const skipped = pending.length - restorable.length;
    if (skipped > 0) {
      notifyRef.current(tr("workspaceNeedsCredentials", { count: String(skipped) }), "info");
    }
    if (restorable.length > 0) {
      notifyRef.current(tr("workspaceRestoring", { count: String(restorable.length) }), "info");
    }
    restoreProfilesInBatches(restorable, (item) => connectProfile(item.profile, { preserveActiveTab: true, instanceId: item.instanceId })).finally(() => {
      pendingWorkspaceActiveProfile.current = workspaceProfiles.current.activeProfileId;
      setWorkspaceRestoreReady(true);
    });
  }, [connectProfile, tr, options.profiles, options.restoreWorkspace, sessionsHydrated]);

  useEffect(() => {
    if (!workspaceRestoreReady || !pendingWorkspaceActiveProfile.current) return;
    // Read committed tabs. A zero-delay timer can beat React's batched updates
    // and miss the saved session, leaving the first restored tab selected.
    const activeProfileId = pendingWorkspaceActiveProfile.current;
    pendingWorkspaceActiveProfile.current = "";
    const restoredActive = tabs.find((tab) => isHostTerminal(tab) && terminalKey(tab.profileId, tab.instanceId) === activeProfileId && tab.state === "connected");
    if (restoredActive && !floatingTabIds.current?.includes(restoredActive.id)) restoreActiveTab(restoredActive.id);
  }, [workspaceRestoreReady, tabs, restoreActiveTab]);

  useEffect(() => {
    if (!workspaceRestoreReady || options.restoreWorkspace !== true) return;
    const savedProfiles = new Map(options.profiles.map((profile) => [profile.id, profile]));
    const open = tabs.filter((tab) => {
      const profile = savedProfiles.get(tab.profileId);
      return isHostTerminal(tab) && profile && matchesEndpoint(tab, profile) && isSessionBusy(tab.state);
    });
    const ids = open.map((tab) => tab.instanceId || tab.endpointId ? { profileId: tab.profileId, instanceId: tab.instanceId, endpointId: tab.endpointId } : tab.profileId);
    const active = open.find((tab) => tab.id === activeTab);
    try {
      localStorage.setItem("gx:workspaceProfiles", JSON.stringify(ids));
      localStorage.setItem("gx:workspaceActiveProfile", active ? terminalKey(active.profileId, active.instanceId) : "");
    } catch {}
  }, [activeTab, options.profiles, options.restoreWorkspace, tabs, workspaceRestoreReady]);

  const connectProfileWithSecrets = useCallback(async (profile: types.Profile, password: string, passphrase: string, instanceId = "") => {
    if (creatingProfiles.current.has(terminalKey(profile.id, instanceId))) return;
    const existing = tabsRef.current.find((tab) => sameTerminal(tab, profile.id, instanceId) && isSessionBusy(tab.state));
    if (existing) {
      if (!matchesEndpoint(existing, profile)) throw new Error(tr("sessionTargetChanged"));
      selectExisting.current(existing.id);
      return;
    }
    await openSession(profile, password, passphrase, { instanceId });
  }, [openSession, tr]);

  const connectQuick = useCallback(async (input: types.Profile) => {
    const revision = beginFocusRequest();
    const profile = new types.Profile({
      ...input,
      id: input.id && input.id.startsWith("quick-") ? input.id : `quick-${crypto.randomUUID()}`,
      rememberPassword: false,
    });
    quickProfiles.current.set(profile.id, profile);
    const staleTab = tabsRef.current.find((tab) => sameTerminal(tab, profile.id) && (tab.state === "error" || tab.state === "disconnected"));
    if (!staleTab) creatingProfiles.current.add(profile.id);
    connectionFocus.current.set(profile.id, revision);
    notifyRef.current(tr("connectingTo", { name: profile.name || profile.host }), "info");
    try {
      const info = await requestSession(() => ConnectQuick(profile, 120, 36), staleTab?.id);
      if (!info) return;
      if (staleTab) {
        rememberSessionInfo(info);
        replaceTerminal(staleTab.id, info.id);
        setTabs((items) => replaceSessionTabs(items, staleTab.id, info, sessionTitle(profile, info)));
        finishFocusRequest(info.id, revision);
      } else {
        await appendSession(profile, info, { focusRevision: revision });
      }
    } finally {
      creatingProfiles.current.delete(profile.id);
      connectionFocus.current.delete(profile.id);
    }
  }, [appendSession, rememberSessionInfo, beginFocusRequest, finishFocusRequest, replaceTerminal, requestSession, tr]);

  const replaceReconnectedTab = useCallback((oldID: string, info: types.SessionInfo) => {
    // A reconnect answered with the same session id means the backend reused a
    // healthy transport. Tearing the xterm down in that case would throw away
    // the scrollback of a connection that never actually changed.
    if (!tabsRef.current.some(item => item.id === oldID)) {
      disconnectUnclaimed(info);
      return false;
    }
    replaceTerminal(oldID, info.id);
    const profile = profilesRef.current.find((item) => item.id === info.profileId);
    rememberSessionInfo(info);
    setTabs((items) => {
      // A concurrent CLI attach can already represent info.id — the backend
      // reuses a healthy session for the same profile. Drop that tab rather
      // than producing two tabs with one session id: the survivor adopts the
      // session's terminal, which is keyed by id.
      return replaceSessionTabs(items, oldID, info, sessionTitle(profile, info));
    });
    setActiveTabState((current) => current === oldID ? info.id : current);
    return true;
  }, [disconnectUnclaimed, rememberSessionInfo, replaceTerminal]);

  const openLocal = useCallback(async (shellId?: string, restore?: Tab) => {
    const revision = beginFocusRequest();
    if (!restore) notifyRef.current(tr("openingLocalTerminal"), "info");
    const info = await requestSession(() => shellId === undefined ? ConnectLocal(120, 36) : ConnectLocalShell(shellId, 120, 36));
    if (!info) return false;
    const runtime = rememberSessionInfo(info);
    setTabs(items => items.some(tab => tab.id === info.id) ? items : [...items, {
      id: info.id, ...runtime, profileId: "", local: true, state: info.state, error: info.error,
      title: restore?.customTitle ? restore.title : info.name || "Local Terminal",
      customTitle: restore?.customTitle, pinned: restore?.pinned,
    }]);
    finishFocusRequest(info.id, revision);
    return true;
  }, [rememberSessionInfo, beginFocusRequest, finishFocusRequest, requestSession, tr]);

  const connectLocal = useCallback(async () => { await openLocal(); }, [openLocal]);
  const connectLocalShell = useCallback(async (shellId: string) => { await openLocal(shellId); }, [openLocal]);

  const openAttachedSession = useCallback(async (parent: Tab, open: () => Promise<types.SessionInfo>) => {
    const revision = beginFocusRequest();
    const changes = new Map<string, SessionUpdate>();
    pendingSnapshots.current.add(changes);
    let info: types.SessionInfo;
    try {
      info = await open();
    } finally {
      pendingSnapshots.current.delete(changes);
    }
    const childUpdate = changes.get(info.id);
    if (childUpdate?.removed) return;
    const parentUpdate = changes.get(parent.id);
    const current = tabsRef.current.find(tab => tab.id === parent.id);
    if (parentUpdate?.removed || parentUpdate?.state || userClosing.current.has(parent.id) || !sameLiveSession(parent, current)) {
      // The backend also closes child channels on parent disconnect. Drop
      // unclaimed output even if the child already exited on the server.
      if (!tabsRef.current.some(tab => tab.id === info.id)) {
        if (!childUpdate?.state) await Disconnect(info.id).catch(() => undefined);
        disposeTerminalRef.current(info.id);
      }
      return;
    }
    const runtime = rememberSessionInfo(info);
    setTabs((items) => items.some((tab) => tab.id === info.id)
      ? items
      : [...items, { id: info.id, ...runtime, profileId: info.profileId || "", title: info.name || info.id, state: info.state, ...childUpdate }]);
    if (activeTabRef.current === parent.id) finishFocusRequest(info.id, revision);
  }, [rememberSessionInfo, beginFocusRequest, finishFocusRequest]);

  const reopenClosedTab = useCallback(async () => {
    const record = closedTabs.current[0];
    if (!record) return false;
    const tab = record.tab;
    if (tab.local) {
      try {
        if (!await openLocal(undefined, tab)) return false;
        const index = closedTabs.current.indexOf(record);
        if (index >= 0) closedTabs.current.splice(index, 1);
        setClosedTabCount(closedTabs.current.length);
        return true;
      } catch (err) {
        notifyRef.current(String(err), "error");
        return false;
      }
    }

    const revision = beginFocusRequest();
    const profile = profilesRef.current.find((item) => item.id === tab.profileId);
    const quickProfile = record.quickProfile;
    if (!profile && !quickProfile) {
      notifyRef.current(tr("closedProfileUnavailable"), "error");
      return false;
    }
    const target = quickProfile || profile!;
    if (!quickProfile && !matchesEndpoint(tab, target)) {
      notifyRef.current(tr("sessionTargetChanged"), "error");
      return false;
    }
    pendingRestoreMetadata.current.set(terminalKey(target.id, tab.instanceId), { title: tab.title, customTitle: tab.customTitle, pinned: tab.pinned, closedRecord: record });
    if (quickProfile) quickProfiles.current.set(target.id, new types.Profile(quickProfile));
    if (!quickProfile && needsSecret(target)) {
      setSecretRequest({ profile: target, mode: "connect", instanceId: tab.instanceId });
      return true;
    }
    try {
      if (quickProfile) {
        const info = await requestSession(() => ConnectQuick(target, 120, 36));
        if (!info) {
          pendingRestoreMetadata.current.delete(terminalKey(target.id, tab.instanceId));
          return false;
        }
        await appendSession(target, info, { focusRevision: revision });
      } else {
        return !!await openSession(target, "", "", { focusRevision: revision, instanceId: tab.instanceId });
      }
      return true;
    } catch (err) {
      pendingRestoreMetadata.current.delete(terminalKey(target.id, tab.instanceId));
      notifyRef.current(String(err), "error");
      return false;
    }
  }, [appendSession, openSession, openLocal, requestSession, beginFocusRequest, tr]);

  const reconnectSaved = useCallback(async (
    id: string,
    profile: Pick<types.Profile, "id" | "endpointId">,
    instanceId?: string,
    secrets?: { password: string; passphrase: string },
  ) => {
    userClosing.current.add(id);
    try {
      const info = await requestSession(async () => {
        try {
          return await (secrets ? ReconnectWithSecrets(id, secrets.password, secrets.passphrase) : Reconnect(id));
        } catch (err) {
          if (!isSessionNotFoundError(err)) throw err;
          return connectSaved(profile, instanceId, secrets);
        }
      }, id);
      if (info && replaceReconnectedTab(id, info)) await reloadRef.current();
    } finally {
      userClosing.current.delete(id);
    }
  }, [replaceReconnectedTab, requestSession]);

  const reconnectTab = useCallback(async (tab: Tab, { preserveActiveTab = false } = {}) => {
    if (tab.type === "markdown" || isAttachedExecSession(tab)) return;
    if (!preserveActiveTab) setActiveTab(tab.id);
    // A manual reconnect supersedes any pending auto-reconnect for this tab.
    clearAutoReconnect(tab.id);
    if (tab.local) {
      await connectLocal();
      return;
    }
    const quickProfile = quickProfiles.current.get(tab.profileId);
    if (quickProfile) {
      notifyRef.current(tr("reconnectingTo", { name: tab.title }), "info");
      setTabs((items) => items.map((item) => item.id === tab.id ? { ...item, state: "reconnecting", error: undefined } : item));
      try {
        // Drop the current transport first. The backend hands a caller the
        // existing session while one is still healthy for this profile, so
        // reconnecting without disconnecting would come back with the same
        // session and only replay its post-connect actions. The saved-profile
        // path below gets this for free from the backend's Reconnect.
        userClosing.current.add(tab.id);
        const info = await requestSession(async () => {
          await Disconnect(tab.id).catch(() => undefined);
          return ConnectQuick(quickProfile, 120, 36);
        }, tab.id);
        if (info) replaceReconnectedTab(tab.id, info);
      } catch (err) {
        const message = String(err);
        setTabs((items) => items.map((item) => item.id === tab.id ? { ...item, state: "error", error: message } : item));
        notifyRef.current(tr("reconnectFailed", { name: tab.title, message }), "error");
      } finally {
        userClosing.current.delete(tab.id);
      }
      return;
    }
    const profile = profilesRef.current.find((item) => item.id === tab.profileId);
    if (profile && !matchesEndpoint(tab, profile)) {
      if (tab.state === "reconnecting") setTabs(items => items.map(item => item.id === tab.id ? { ...item, state: "disconnected" } : item));
      notifyRef.current(tr("sessionTargetChanged"), "error");
      return;
    }
    if (profile && needsSecret(profile)) {
      setSecretRequest({ profile, mode: "reconnect", sessionId: tab.id, instanceId: tab.instanceId, preserveActiveTab });
      return;
    }
    notifyRef.current(tr("reconnectingTo", { name: tab.title }), "info");
    setTabs((items) => items.map((item) => item.id === tab.id ? { ...item, state: "reconnecting", error: undefined } : item));
    try {
      await reconnectSaved(tab.id, { id: tab.profileId, endpointId: tab.endpointId || profile?.endpointId }, tab.instanceId);
    } catch (err) {
      const message = String(err);
      setTabs((items) => items.map((item) => item.id === tab.id ? { ...item, state: "error", error: message } : item));
      notifyRef.current(tr("reconnectFailed", { name: tab.title, message }), "error");
    }
  }, [connectLocal, reconnectSaved, replaceReconnectedTab, requestSession, clearAutoReconnect, setActiveTab, tr]);

  const submitSecret = useCallback(async (request: SecretRequest, password: string, passphrase: string) => {
    const current = profilesRef.current.find(item => item.id === request.profile.id);
    if (request.profile.endpointId && current?.endpointId !== request.profile.endpointId) {
      pendingRestoreMetadata.current.delete(terminalKey(request.profile.id, request.instanceId));
      notifyRef.current(tr("sessionTargetChanged"), "error");
      return;
    }
    if (request.mode === "connect") {
      await openSession(request.profile, password, passphrase, { instanceId: request.instanceId });
      return;
    }
    if (!request.sessionId) return;
    if (!request.preserveActiveTab) setActiveTab(request.sessionId);
    try {
      await reconnectSaved(request.sessionId, request.profile, request.instanceId, { password, passphrase });
    } catch (err) {
      notifyRef.current(tr("reconnectFailed", { name: request.profile.name || request.profile.host, message: String(err) }), "error");
      throw err;
    }
  }, [openSession, reconnectSaved, setActiveTab, tr]);

  const cancelSecretRequest = useCallback(() => {
    const request = secretRequest;
    if (request?.mode === "connect") {
      pendingRestoreMetadata.current.delete(terminalKey(request.profile.id, request.instanceId));
    }
    setSecretRequest(null);
  }, [secretRequest]);

  // scheduleAutoReconnect fires when a session drops unexpectedly (disconnect or
  // error event). It only acts when the owning profile opted into AutoReconnect
  // and the tab still exists and was not closed by the user. Reconnect goes
  // through Connect(profile) — not Reconnect(oldId) — because the backend has
  // already removed the dropped session, so the old id no longer resolves. On
  // success the tab id is replaced in place, preserving tab order. Backoff is
  // 3s / 6s / 12s with a hard cap of 3 attempts; a successful reconnect resets
  // the counter via the terminal:connected handler path.
  const AUTO_RECONNECT_MAX = 3;
  const autoReconnectBackoffMs = (attempt: number) => 3000 * Math.pow(2, attempt);

  const scheduleAutoReconnect = useCallback((tabId: string) => {
    if (userClosing.current.has(tabId)) {
      userClosing.current.delete(tabId);
      return;
    }
    // A single drop can surface as both terminal:error and terminal:disconnected.
    // If a reconnect timer is already pending for this tab, do not schedule a
    // second one — that would double-Connect and race two id replacements. The
    // failed-attempt path stores timer: 0, so retries are not blocked by this.
    const pending = autoReconnect.current[tabId];
    if (pending?.timer || pending?.inFlight || pending?.gaveUp || navigator.onLine === false) return;
    const tab = tabsRef.current.find((item) => item.id === tabId);
    if (!tab || !isHostTerminal(tab)) return;
    const profile = profilesRef.current.find((item) => item.id === tab.profileId);
    // Only silently reconnect profiles that can connect without prompting for a
    // secret; anything needing a password is left for the user to reconnect.
    if (!profile || !profile.autoReconnect || needsSecret(profile) || !matchesEndpoint(tab, profile)) return;

    const prior = autoReconnect.current[tabId]?.attempts ?? 0;
    if (prior >= AUTO_RECONNECT_MAX) {
      autoReconnect.current[tabId] = { attempts: prior, timer: 0, gaveUp: true };
      const message = tr("autoReconnectGaveUp", { count: String(AUTO_RECONNECT_MAX) });
      setTabs((items) => items.map((item) => item.id === tabId
        ? { ...item, state: "error", error: message }
        : item));
      notifyRef.current(`${tab.title}: ${message}`, "error");
      return;
    }
    const attempt = prior;
    const delay = autoReconnectBackoffMs(attempt);
    setTabs((items) => items.map((item) => item.id === tabId ? { ...item, state: "reconnecting" } : item));
    notifyRef.current(`${tab.title}: ${tr("autoReconnectAttempt", { attempt: String(attempt + 1), count: String(AUTO_RECONNECT_MAX) })}`, "info");

    const timer = window.setTimeout(async () => {
      const attemptState = autoReconnect.current[tabId];
      if (!attemptState) return;
      attemptState.timer = 0;
      // The tab may have been closed while we waited.
      const currentTab = tabsRef.current.find((item) => item.id === tabId);
      const currentProfile = profilesRef.current.find((item) => item.id === tab.profileId);
      if (!currentTab || currentTab.state === "connected" || !currentProfile || !currentProfile.autoReconnect || needsSecret(currentProfile) || !matchesEndpoint(currentTab, currentProfile)) {
        clearAutoReconnect(tabId);
        setTabs((items) => items.map((item) => item.id === tabId && item.state === "reconnecting" ? { ...item, state: "disconnected" } : item));
        return;
      }
      if (navigator.onLine === false) {
        // A timer that never started a connection does not consume an attempt.
        setTabs((items) => items.map((item) => item.id === tabId ? { ...item, state: "disconnected" } : item));
        return;
      }
      attemptState.inFlight = true;
      attemptState.attempts = attempt + 1;
      try {
        const info = await requestSession(() => connectSaved(currentProfile, tab.instanceId));
        if (!info) {
          if (autoReconnect.current[tabId] === attemptState) {
            clearAutoReconnect(tabId);
            setTabs(items => items.map(item => item.id === tabId && item.state === "reconnecting" ? { ...item, state: "disconnected" } : item));
          }
          return;
        }
        if (autoReconnect.current[tabId] !== attemptState) {
          // A closing tab stays mounted during backend cleanup, but can no
          // longer claim the replacement. Other consumers may still own it.
          if (attemptState.cancelledByClose || !tabsRef.current.some(item => item.id === tabId)) disconnectUnclaimed(info);
          return;
        }
        if (info.state !== "connected") throw new Error(info.error || tr("targetSessionDisconnected"));
        // Keep the old screen during backoff. Manual and automatic reconnects
        // transfer window ownership only after the new session is available.
        const replaced = replaceReconnectedTab(tabId, info);
        clearAutoReconnect(tabId);
        if (!replaced) return;
        await reloadRef.current();
      } catch (err) {
        if (autoReconnect.current[tabId] !== attemptState || !tabsRef.current.some((item) => item.id === tabId)) return;
        const message = String(err);
        setTabs((items) => items.map((item) => item.id === tabId
          ? { ...item, state: "error", error: message }
          : item));
        if (isPermanentConnectError(message)) {
          // Give up rather than re-prompting on every backoff step. gaveUp also
          // stops the online/visibility retry path from scheduling another one;
          // a manual reconnect still works once the cause is fixed.
          autoReconnect.current[tabId] = { attempts: AUTO_RECONNECT_MAX, timer: 0, gaveUp: true };
          return;
        }
        // Keep failures eligible for the online/visibility retry path when the
        // network disappears during the request and no new timer can start.
        autoReconnect.current[tabId] = { attempts: attempt + 1, timer: 0 };
        scheduleAutoReconnectRef.current(tabId);
      }
    }, delay);

    autoReconnect.current[tabId] = { attempts: attempt, timer };
  }, [clearAutoReconnect, disconnectUnclaimed, replaceReconnectedTab, requestSession, tr]);

  scheduleAutoReconnectRef.current = scheduleAutoReconnect;

  useEffect(() => {
    const reconnects = autoReconnect.current;
    const retry = () => {
      if (navigator.onLine === false || document.visibilityState === "hidden") return;
      for (const tab of tabsRef.current) {
        if (!isHostTerminal(tab) || !["error", "disconnected"].includes(tab.state)) continue;
        if (autoReconnect.current[tab.id]?.inFlight || autoReconnect.current[tab.id]?.gaveUp) continue;
        scheduleAutoReconnectRef.current(tab.id);
      }
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
      Object.keys(reconnects).forEach(clearAutoReconnect);
    };
  }, [clearAutoReconnect]);

  const reorderTabs = useCallback((draggedId: string, targetId: string) => {
    if (draggedId === targetId) return;
    setTabs((items) => {
      const dragged = items.find(tab => tab.id === draggedId);
      if (!dragged) return items;
      // A drag changes only this lane's visible slots. Hidden and detached
      // tabs must return to their old positions when the filter is cleared.
      const inLane = (tab: Tab) => !!tab.pinned === !!dragged.pinned && isVisibleTab(tab);
      const lane = items.filter(inLane);
      const from = lane.indexOf(dragged);
      const to = lane.findIndex(tab => tab.id === targetId);
      if (from < 0 || to < 0) return items;
      lane.splice(from, 1);
      lane.splice(to, 0, dragged);
      let next = 0;
      return items.map(tab => inLane(tab) ? lane[next++] : tab);
    });
  }, [isVisibleTab]);

  const closeTab = useCallback((id: string, skipConfirm = false, closeOptions?: { preservePinned?: boolean }): Promise<boolean> => {
    const requested = tabsRef.current.find((item) => item.id === id);
    if (!requested || !isVisibleTab(requested)) return Promise.resolve(true);
    // A tab can leave the current host filter or move to a native window
    // while this request is queued or awaiting confirmation.
    const findRequested = () => {
      const current = tabsRef.current;
      let tab = current.find(item => item.id === id);
      if (!tab && isHostTerminal(requested)) {
        tab = current.find(item => item.workbenchId === workbenchTabKey(requested) && item.endpointId === requested.endpointId);
      }
      if (!tab || !isVisibleTab(tab) || (closeOptions?.preservePinned && tab.pinned)) return;
      return tab;
    };
    const close = async () => {
      let tab = findRequested();
      if (!tab) return true;
      const beforeCloseTab = beforeCloseTabRef.current;
      if (!skipConfirm && beforeCloseTab && !(await beforeCloseTab(tab))) {
        // The user cancelled the confirmation. Report that nothing was closed so
        // callers do not run their own post-close cleanup for a live tab.
        return false;
      }
      tab = findRequested();
      if (!tab) return true;
      id = tab.id;
      const isMarkdown = tab.type === "markdown";
      if (!isMarkdown && !isAttachedExecSession(tab)) {
        const quickProfile = tab.profileId ? quickProfiles.current.get(tab.profileId) : undefined;
        closedTabs.current = [{ tab: { ...tab }, quickProfile: quickProfile ? new types.Profile(quickProfile) : undefined }, ...closedTabs.current].slice(0, 20);
        setClosedTabCount(closedTabs.current.length);
      }
      // Mark this id as intentionally closing so the resulting
      // terminal:disconnected event does not schedule an auto-reconnect, and
      // cancel any reconnect already pending for it.
      recordSessionUpdate(id, { removed: "closed" });
      if (recoveringTabs.current.has(id)) recoveringTabs.current.set(id, "closed");
      userClosing.current.add(id);
      const pending = autoReconnect.current[id];
      if (pending) {
        pending.cancelledByClose = true;
        window.clearTimeout(pending.timer);
        delete autoReconnect.current[id];
      }
      if (!isMarkdown) {
        // Dispatch both before another window can take ownership. The SSH
        // close callback also stops the monitor, so their order is immaterial.
        await Promise.allSettled([StopMonitor(id), Disconnect(id)]);
        disposeTerminalRef.current(id);
      }
      if (tab?.profileId && quickProfiles.current.has(tab.profileId)) {
        const otherQuickTab = tabsRef.current.some((item) => item.id !== id && item.profileId === tab.profileId);
        if (!otherQuickTab) quickProfiles.current.delete(tab.profileId);
      }
      setTabs((items) => {
        if (activeTabRef.current === id) {
          const main = orderTabs(items.filter(tab => !floatingTabIds.current?.includes(tab.id)));
          const visible = main.filter(isVisibleTab);
          const index = visible.findIndex(tab => tab.id === id);
          if (index >= 0) {
            const next = visible[index + 1] || visible[index - 1] || main.find(tab => tab.id !== id);
            setActiveTab(next?.id || "");
          }
        }
        return items.filter((tab) => tab.id !== id);
      });
      return true;
    };
    // The app has one confirmation slot. Serialize all closes, including
    // individual clicks during a batch, so a later dialog cannot replace it.
    const request = closeQueue.current ? closeQueue.current.then(close, close) : close();
    const result = request.then((value) => {
      if (closeQueue.current === result) closeQueue.current = null;
      return value;
    }, (error) => {
      if (closeQueue.current === result) closeQueue.current = null;
      throw error;
    });
    closeQueue.current = result;
    return result;
  }, [isVisibleTab, recordSessionUpdate, setActiveTab]);

  const closeTabs = useCallback(async (ids: string[]): Promise<boolean> => {
    if (bulkClosing.current) return false;
    bulkClosing.current = true;
    setClosingTabs(true);
    try {
      // A later scope change may protect a tab, never add a new target.
      const eligible = new Set(tabsRef.current.filter(tab => isVisibleTab(tab) && !tab.pinned).map(tab => tab.id));
      for (const id of new Set(ids)) {
        if (!eligible.has(id)) continue;
        if (!(await closeTab(id, false, { preservePinned: true }))) return false;
      }
      return true;
    } catch (error) {
      notifyRef.current(String(error), "error");
      return false;
    } finally {
      bulkClosing.current = false;
      setClosingTabs(false);
    }
  }, [closeTab, isVisibleTab]);

  return {
    tabs,
    sessionsHydrated,
    setTabs,
    activeTab,
    active,
    setActiveTab,
    restoreActiveTab,
    beginFocusRequest,
    isFocusRequestCurrent,
    finishFocusRequest,
    secretRequest,
    setSecretRequest,
    cancelSecretRequest,
    connectProfile,
    connectWorkspaceProfile,
    connectProfileWithSecrets,
    connectQuick,
    connectLocal,
    connectLocalShell,
    openAttachedSession,
    reconnectTab,
    reorderTabs,
    submitSecret,
    closeTab,
    closeTabs,
    closingTabs,
    isCurrentRuntimeEvent: acceptRuntimeEvent,
    reopenClosedTab,
    closedTabCount,
  };
}
