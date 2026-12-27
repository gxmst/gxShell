import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, Check, ChevronDown, CircleAlert, CircleCheck, Folder, Info, LoaderCircle, Plus, Server, Settings, Terminal, WifiOff } from "lucide-react";
import {
  api, isAttachedSession, matchesProfile, MobileApiError, MobileWSClient, sessionAddress, SessionEndedError, sessionKey,
  type CommandTarget, type EndedSession, type Metrics, type Profile, type ProfilePayload,
  type QuickConnectPayload, type SessionInfo,
} from "./api";
import { FilesTab } from "./components/FilesTab";
import { HostsTab } from "./components/HostsTab";
import { OpsTab } from "./components/OpsTab";
import { PromptModal } from "./components/PromptModal";
import { SettingsTab } from "./components/SettingsTab";
import { errorText, NoSession, Sheet, type Notify } from "./components/UI";
import { detectLocale, t, type Locale } from "./i18n";
import { readDisplayPreference, saveDisplayPreference } from "./displayPreferences";

const TerminalTab = lazy(() => import("./components/TerminalTab").then(module => ({ default: module.TerminalTab })));
const RecentTerminal = lazy(() => import("./components/RecentTerminal").then(module => ({ default: module.RecentTerminal })));

const tabs = [
  ["hosts", "tabHosts", Server], ["terminal", "tabTerminal", Terminal], ["files", "tabFiles", Folder],
  ["ops", "tabOps", Activity], ["settings", "tabSettings", Settings],
] as const;
type Tab = (typeof tabs)[number][0];
type Theme = "dark" | "light";
type Toast = { msg: string; kind: "ok" | "error" | "info" };

function useList<T>(fetchList: () => Promise<T[]>, notify: Notify) {
  const [items, setItems] = useState<T[]>([]);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const revision = ++request.current;
    try {
      const result = await fetchList();
      if (revision === request.current) setItems(result || []);
    } catch (error) {
      if (revision === request.current) notify(errorText(error), "error");
    }
  }, [fetchList, notify]);
  const update = useCallback((apply: (prev: T[]) => T[]) => {
    request.current++;
    setItems(apply);
  }, []);
  useEffect(() => () => { request.current++; }, []);
  return [items, refresh, update] as const;
}

function ToastMessage({ toast }: { toast: Toast }) {
  const Icon = toast.kind === "error" ? CircleAlert : toast.kind === "ok" ? CircleCheck : Info;
  const [host, setHost] = useState<HTMLElement>(document.body);
  useLayoutEffect(() => {
    const syncHost = () => {
      const dialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
      setHost(dialogs[dialogs.length - 1] || document.body);
    };
    syncHost();
    const observer = new MutationObserver(syncHost);
    observer.observe(document.body, { childList: true });
    return () => observer.disconnect();
  }, []);
  return createPortal(<div className={`toast ${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
    <Icon size={18} /><span>{toast.msg}</span>
  </div>, host);
}

export function App() {
  const [tab, setTab] = useState<Tab>("hosts");
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set());
  const [theme, setTheme] = useState<Theme>(() => readDisplayPreference("theme") === "light" ? "light" : "dark");
  const [locale, setLocale] = useState<Locale>(detectLocale);
  const [toast, setToast] = useState<Toast | null>(null);
  const notify = useCallback<Notify>((msg, kind = "info") => setToast({ msg, kind }), []);
  const [profiles, refreshProfiles] = useList(api.listProfiles, notify);
  const [commands, refreshCommands] = useList(api.listCommands, notify);
  const [allSessions, refreshSessions, updateSessions] = useList(api.listSessions, notify);
  const [prompts, refreshPrompts, updatePrompts] = useList(api.listPrompts, notify);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [recent, setRecent] = useState<EndedSession[]>([]);
  const [review, setReview] = useState<EndedSession>();
  const [unread, setUnread] = useState(() => new Set<string>());
  const [openImport, setOpenImport] = useState(false);
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState<boolean | null>(null);
  const [ws] = useState(() => new MobileWSClient());
  const [history, setHistory] = useState<Record<string, Metrics[]>>({});
  const sessions = allSessions.filter(session => session.state === "connected");
  // Only the initial load may choose a default target. A disconnect must
  // never redirect keystrokes, pending edits or actions to another host.
  const active = sessions.find(session => sessionKey(session) === activeKey) ?? (activeKey === null ? sessions[0] : undefined);
  const hostSessions = sessions.filter(s => !isAttachedSession(s));
  const attached = active && isAttachedSession(active);
  const activeId = attached ? "" : active?.id || "";
  const activeProfile = profiles.find(profile => profile.id === active?.profileId);
  const activeLabel = active && !attached && activeProfile && !matchesProfile(active, activeProfile)
    ? sessionAddress(active) || active.name : active?.name;
  const current = tabs.findIndex(([id]) => id === tab);
  const sessionView = tab === "ops" || tab === "files" || tab === "terminal";
  const navigation = useRef(0);
  const select = (session: SessionInfo) => setActiveKey(sessionKey(session));
  const go = (next: Tab) => {
    navigation.current++;
    setTab(next);
    setOpenImport(false);
    setPicker(false);
    if ((next === "files" || next === "terminal") && !visited.has(next)) {
      setVisited(prev => new Set(prev).add(next));
    }
  };
  const goHosts = () => go("hosts");
  const goSession = (session: SessionInfo, next: Tab) => { select(session); go(next); };

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = locale;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f4f5f8" : "#101114");
    window.AndroidBridge?.setLightTheme?.(theme === "light");
    saveDisplayPreference("theme", theme);
    saveDisplayPreference("lang", locale);
  }, [theme, locale]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.kind === "error" ? 4800 : 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    window.onGxBack = () => {
      const dialogs = document.querySelectorAll("dialog[open]");
      if (dialogs.length) {
        dialogs[dialogs.length - 1].dispatchEvent(new Event("cancel", { cancelable: true }));
        return true;
      }
      if (!window.dispatchEvent(new Event("gx-back", { cancelable: true }))) return true;
      if (tab === "hosts") return false;
      navigation.current++;
      setTab("hosts");
      return true;
    };
    return () => { delete window.onGxBack; };
  }, [tab]);

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshProfiles(), refreshCommands(), refreshSessions(), refreshPrompts()]);
  }, [refreshCommands, refreshProfiles, refreshPrompts, refreshSessions]);

  const recordMetric = useCallback((sample: Metrics) => {
    if (!sample?.sessionId) return;
    setHistory(prev => ({ ...prev, [sample.sessionId]: [...(prev[sample.sessionId] || []), sample].slice(-20) }));
  }, []);

  useEffect(() => {
    const live = new Set(allSessions.map(session => session.id));
    setHistory(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => live.has(id))));
    if (activeKey === null && active) select(active);
    if (!live.size && !recent.length) setPicker(false);
  }, [allSessions, active, activeKey, recent]);

  useEffect(() => {
    if (!activeId) return;
    let valid = true;
    void api.getMetrics(activeId).then(sample => {
      if (valid && sample?.online) recordMetric(sample);
    }).catch(() => { /* The next monitor event supplies the sample. */ });
    return () => { valid = false; };
  }, [activeId, recordMetric, online]);

  useEffect(() => {
    let valid = true;
    void refreshAll().then(() => { if (valid) setLoading(false); });
    const unsubscribe = ws.subscribe((type, data) => {
      if (type === "mobile:online") {
        setOnline(true);
        void refreshSessions();
        void refreshPrompts();
      } else if (type === "mobile:offline") {
        setOnline(false);
        // A close event can be missed offline. Reconnect replays every pending prompt.
        updatePrompts(() => []);
      } else if (type === "monitor:update") {
        recordMetric(data);
      } else if (type === "mobile:prompt" && data?.id) {
        updatePrompts(prev => prev.some(p => p.id === data.id) ? prev : [...prev, data]);
      } else if (type === "mobile:prompt-closed" && data?.id) {
        updatePrompts(prev => prev.filter(p => p.id !== data.id));
      } else if (type === "terminal:recent" && Array.isArray(data)) {
        setRecent(data);
      } else if (type === "terminal:unread" && data?.sessionId) {
        setUnread(prev => new Set(prev).add(data.sessionId));
      } else if (type === "terminal:watching") {
        setUnread(prev => {
          if (!prev.has(data.sessionId)) return prev;
          const next = new Set(prev);
          next.delete(data.sessionId);
          return next;
        });
      } else if (type === "terminal:disconnected" || type === "terminal:connected") {
        if (type === "terminal:disconnected" && data?.id) {
          updateSessions(prev => prev.filter(session => session.id !== data.id ||
            (data.generation != null && session.generation !== data.generation)));
          setUnread(prev => {
            const next = new Set(prev);
            next.delete(data.id);
            return next;
          });
          if (data.endedAt) setRecent(prev => [data, ...prev.filter(item => item.id !== data.id)].slice(0, 8));
        }
        void refreshSessions();
      } else if (type === "terminal:error" && data?.error) notify(data.error, "error");
    });
    ws.connect();
    const onResume = () => {
      if (document.visibilityState !== "visible") return;
      ws.connect();
      void refreshProfiles();
      void refreshSessions();
      void refreshPrompts();
    };
    document.addEventListener("visibilitychange", onResume);
    return () => {
      valid = false;
      unsubscribe();
      ws.close();
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [notify, recordMetric, refreshAll, refreshProfiles, refreshPrompts, refreshSessions, updatePrompts, updateSessions, ws]);

  const connect = async (pending: Promise<SessionInfo>) => {
    // An SSH handshake may finish long after the user moved to another host.
    const origin = navigation.current;
    // A short-lived child may exit before the HTTP response arrives.
    const ended = new Set<string>();
    const stop = ws.subscribe((type, data) => {
      if (type === "terminal:disconnected" && data?.id) ended.add(data.id);
    });
    let info: SessionInfo;
    try { info = await pending; } finally { stop(); }
    if (ended.has(info.id)) {
      void refreshSessions();
      throw new SessionEndedError(t(locale, "sessionEnded"));
    }
    updateSessions(prev => [...prev.filter(s => s.id !== info.id), info]);
    if (origin === navigation.current) goSession(info, "terminal");
    else notify(info.name + " · " + t(locale, "connected"), "ok");
    void refreshSessions();
    void refreshProfiles();
  };
  const handleConnect = async (profile: Profile, password?: string) => {
    const saved = profiles.find(p => p.id === profile.id);
    if (!saved || saved.endpointId !== profile.endpointId) throw new Error(t(locale, "endpointChanged"));
    const existing = hostSessions.find(s => s.profileId === profile.id);
    if (existing) {
      if (!matchesProfile(existing, profile)) throw new Error(t(locale, "endpointChanged"));
      return goSession(existing, "terminal");
    }
    try {
      await connect(api.connect({ profileId: profile.id, endpointId: profile.endpointId, password, cols: 80, rows: 24 }));
    } catch (err) {
      if (err instanceof MobileApiError && err.status === 409) {
        void refreshSessions();
        void refreshProfiles();
      }
      throw err;
    }
  };
  const handleQuickConnect = async (payload: QuickConnectPayload) => {
    await connect(api.quickConnect({ ...payload, cols: 80, rows: 24 }));
  };
  const handleSaveProfile = async (id: string | null, payload: ProfilePayload) => {
    navigation.current++;
    if (id) await api.updateProfile(id, payload);
    else await api.createProfile(payload);
    await Promise.all([refreshProfiles(), refreshSessions()]);
    notify(t(locale, "saved"), "ok");
  };
  const handleDeleteProfile = async (id: string) => {
    await api.deleteProfile(id);
    await refreshProfiles();
    notify(t(locale, "deleted"), "ok");
  };
  const handleDisconnect = async (id: string) => {
    await api.disconnect(id);
    updateSessions(prev => prev.filter(s => s.id !== id));
    void refreshSessions();
  };
  const handleDisconnectAll = async () => {
    // Disconnect children first. Closing their parent also removes them.
    const results = [];
    for (const group of [sessions.filter(isAttachedSession), hostSessions]) {
      results.push(...await Promise.allSettled(group.map(session => api.disconnect(session.id))));
    }
    await refreshSessions();
    for (const result of results) if (result.status === "rejected") throw result.reason;
  };
  const runInTerminal = async (sessionId: string, command: string, target?: CommandTarget) => {
    if (!active || active.id !== sessionId) throw new Error(t(locale, "writeFailed"));
    const origin = navigation.current;
    try {
      await api.writeSession(sessionId, command + "\r", target || { generation: active.generation, endpointId: active.endpointId });
    } catch (err) {
      if (err instanceof MobileApiError && err.status === 409) {
        await Promise.all([refreshSessions(), refreshProfiles()]);
        throw new Error(t(locale, "commandTargetChanged"));
      }
      throw err;
    }
    if (navigation.current === origin) go("terminal");
    notify(active.name + " · " + t(locale, "sentToTerminal"), "ok");
  };
  const openContainer = async (cid: string, name: string) => {
    if (!activeId) return;
    await connect(api.dockerTerminal(activeId, cid, name));
  };
  const resolvePrompt = async (id: string, approved: boolean, answers?: string[]) => {
    try {
      await api.resolvePrompt(id, approved, answers);
      updatePrompts(prev => prev.filter(p => p.id !== id));
    } catch (err) {
      notify(errorText(err), "error");
      void refreshPrompts();
    }
  };
  const chooseSession = sessions.length || recent.length ? () => setPicker(true) : undefined;
  const empty = <NoSession locale={locale} onGoHosts={goHosts} onChoose={chooseSession} />;

  return <div className={`app tab-${tab}`}>
    <header className="topbar">
      {tab === "hosts" ? <div className="brand"><span><Terminal size={18} strokeWidth={2.6} /></span>gxShell</div>
        : <h1 key={tab}>{t(locale, tabs[current][1])}</h1>}
      {(sessions.length > 0 || recent.length > 0) && <button className="session-picker" type="button" onClick={() => setPicker(true)}
        aria-label={t(locale, "switchSession")} aria-haspopup="dialog">
        {sessions.length > 0 && <span className={online === false ? "live-dot paused" : "live-dot"} />}
        <span className="truncate">{!sessions.length ? t(locale, "recentTerminals") : sessionView ? activeLabel || t(locale, "selectSession") : `${sessions.length} ${t(locale, "fleetActive")}`}</span>
        {sessions.some(s => unread.has(s.id)) && <span className="dirty" role="img" aria-label={t(locale, "unreadOutput")} />}
        <ChevronDown size={15} /></button>}
    </header>
    {online === false && <div className="offline-bar" role="status"><WifiOff size={14} />{t(locale, "offline")}</div>}
    <main className="page-area">
      {tab === "hosts" && <div className="page">
        {loading ? <LoaderCircle className="spin center" aria-label={t(locale, "loading")} /> :
          <HostsTab profiles={profiles} sessions={hostSessions} locale={locale} onConnect={handleConnect}
            onQuickConnect={handleQuickConnect} onSaveProfile={handleSaveProfile} onDeleteProfile={handleDeleteProfile}
            onGoBackup={() => { go("settings"); setOpenImport(true); }} onOpenOps={s => goSession(s, "ops")} notify={notify} />}
      </div>}
      {visited.has("terminal") && <div className="page" hidden={tab !== "terminal"}>
        {active ? <Suspense fallback={<LoaderCircle className="spin center" aria-label={t(locale, "loading")} />}>
          <TerminalTab key={sessionKey(active)} session={active} profile={activeProfile} visible={tab === "terminal"}
            onDisconnect={handleDisconnect} wsClient={ws} online={online === true} commands={commands} locale={locale} onRunInTerminal={runInTerminal}
            onAttachTmux={target => connect(api.attachTmux(active, target))}
            onOpenOps={() => go("ops")} onOpenFiles={() => go("files")} notify={notify} />
        </Suspense> : empty}
      </div>}
      {visited.has("files") && <div className="page" hidden={tab !== "files"}>
        <FilesTab activeSession={attached ? undefined : active} attached={attached} visible={tab === "files"} onRunInTerminal={runInTerminal}
          onGoHosts={goHosts} onChoose={chooseSession} locale={locale} notify={notify} />
      </div>}
      {tab === "ops" && <div className="page">
        {attached ? <NoSession locale={locale} onGoHosts={goHosts} onChoose={chooseSession} attached /> : active ? <OpsTab key={sessionKey(active)} session={active} profile={activeProfile}
          metricsHistory={history[active.id] || []} commands={commands} onCommandsChanged={refreshCommands}
          locale={locale} onRunInTerminal={runInTerminal} onOpenContainer={openContainer} notify={notify} /> : empty}
      </div>}
      {tab === "settings" && <div className="page">
        <SettingsTab sessions={sessions} initialImport={openImport} theme={theme} onThemeChange={setTheme} locale={locale} onLocaleChange={setLocale}
          onBackupApplied={refreshAll} onDisconnect={handleDisconnect} onDisconnectAll={handleDisconnectAll} notify={notify} />
      </div>}
    </main>
    <nav className="bottom-nav">
      <div className="nav-inner">
        <span className="nav-indicator" aria-hidden="true" style={{ transform: `translateX(${current * 100}%)` }} />
        {tabs.map(([id, label, Icon]) => <button key={id} type="button" aria-current={id === tab ? "page" : undefined}
          className="nav-btn" onClick={() => go(id)}><Icon size={22} /><span>{t(locale, label)}</span></button>)}
      </div>
    </nav>
    {picker && <Sheet locale={locale} title={t(locale, "switchSession")} onClose={() => setPicker(false)}>
      <div className="list">
        {sessions.map(s => {
          const address = sessionAddress(s);
          return <button key={sessionKey(s)} type="button" className="list-row" onClick={() => goSession(s, sessionView && !isAttachedSession(s) ? tab : "terminal")}>
            <span className="live-dot" />
            <span className="grow two-lines"><strong>{s.name}</strong>
              {address && <small>{address}</small>}
            </span>
            {unread.has(s.id) && <span className="unread-output">{t(locale, "unreadOutput")}</span>}
            {s === active && <Check size={18} className="accent" />}
          </button>;
        })}
      </div>
      {recent.length > 0 && <>
        <h3>{t(locale, "recentTerminals")}</h3>
        <small>{t(locale, "recentHint")}</small>
        <div className="list">
          {recent.map(s => <button key={sessionKey(s)} type="button" className="list-row" onClick={() => { setPicker(false); setReview(s); }}>
            <span className="grow two-lines">
              <strong>{s.name} · {new Date(s.endedAt).toLocaleTimeString(locale)}</strong>
              <small>{s.error || sessionAddress(s) || t(locale, "lastOutput")}</small>
            </span>
          </button>)}
        </div>
      </>}
      <button type="button" className="btn" onClick={goHosts}><Plus size={17}/>{t(locale, "switchHost")}</button>
    </Sheet>}
    {review && <Suspense fallback={null}><RecentTerminal session={review} locale={locale} onClose={() => setReview(undefined)} /></Suspense>}
    {prompts[0] && <PromptModal key={prompts[0].id} prompt={prompts[0]} locale={locale} onResolve={resolvePrompt} />}
    {toast && <ToastMessage toast={toast} />}
  </div>;
}
