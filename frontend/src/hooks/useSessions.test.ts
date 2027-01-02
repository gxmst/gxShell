import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectLocal } from "../../wailsjs/go/app/App";
import { types } from "../../wailsjs/go/models";
import { useMarkdownTabs } from "./useMarkdownTabs";
import { restoreProfilesInBatches, useSessions } from "./useSessions";
import { useSessionWindows } from "./useSessionWindows";

const appMocks = vi.hoisted(() => ({
  connect: vi.fn(),
  connectQuick: vi.fn(),
  connectWithSecrets: vi.fn(),
  connectTerminal: vi.fn(),
  connectTerminalAt: vi.fn(),
  reconnect: vi.fn(),
  disconnect: vi.fn(),
  stopMonitor: vi.fn(),
  listSessions: vi.fn(),
  events: new Map<string, (payload: unknown) => void>(),
  reopenPanels: vi.fn(async () => undefined),
}));

vi.mock("../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn((name: string, callback: (payload: unknown) => void) => {
    appMocks.events.set(name, callback);
    return () => {
      if (appMocks.events.get(name) === callback) appMocks.events.delete(name);
    };
  }),
}));

vi.mock("../../wailsjs/go/app/App", () => ({
  Connect: appMocks.connect,
  ConnectQuick: appMocks.connectQuick,
  ConnectWithSecrets: appMocks.connectWithSecrets,
  ConnectTerminal: appMocks.connectTerminal,
  ConnectTerminalAt: appMocks.connectTerminalAt,
  ConnectLocal: vi.fn(),
  Disconnect: appMocks.disconnect,
  ListSessions: appMocks.listSessions,
  Reconnect: appMocks.reconnect,
  ReopenSessionPanels: appMocks.reopenPanels,
  ReconnectWithSecrets: vi.fn(),
  StopMonitor: appMocks.stopMonitor,
  ListRemoteTextFilesInDir: vi.fn().mockResolvedValue([]),
  ListTextFilesInDir: vi.fn().mockResolvedValue([]),
  OpenRecentTextFile: vi.fn(),
  RestoreTextFiles: vi.fn().mockResolvedValue([]),
  SelectTextFile: vi.fn(),
  SetOpenMarkdownFiles: vi.fn(),
}));

const makeProfile = (id: string) => new types.Profile({
  id,
  name: id,
  group: "Default",
  host: `${id}.test`,
  port: 22,
  username: "root",
  authType: "agent",
  rememberPassword: false,
  description: "",
  tags: [],
  favorite: false,
  cliEnabled: false,
  tunnels: [],
  autoReconnect: false,
});

describe("useSessions workspace restore", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => { values.clear(); },
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size; },
    });
    appMocks.connect.mockReset();
    appMocks.connectQuick.mockReset();
    appMocks.connectWithSecrets.mockReset();
    appMocks.connectTerminal.mockReset();
    appMocks.connectTerminalAt.mockReset();
    appMocks.reconnect.mockReset();
    appMocks.disconnect.mockReset();
    appMocks.stopMonitor.mockReset();
    appMocks.stopMonitor.mockResolvedValue(undefined);
    appMocks.listSessions.mockReset();
    appMocks.listSessions.mockResolvedValue([]);
    appMocks.events.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the actual route across edits and blocks stale navigation, manual and scheduled reconnect", async () => {
    const first = new types.Profile({ ...makeProfile("db"), endpointId: "a", autoReconnect: true });
    const second = new types.Profile({ ...first, endpointId: "b", host: "other.test" });
    const notify = vi.fn();
    const select = vi.fn();
    appMocks.connectTerminalAt.mockResolvedValue({ id: "on-a", profileId: "db", name: first.name, host: first.host, username: first.username,
      port: first.port, endpointId: "a", runtimeId: "profile:db", generation: 1, state: "connected" });
    const { result, rerender } = renderHook((profile: types.Profile) => useSessions({
      profiles: [profile], notify, reload: vi.fn(), disposeTerminal: vi.fn(), onSelectExisting: select, restoreWorkspace: false,
    }), { initialProps: first });
    await act(async () => result.current.connectProfile(first));
    expect(appMocks.connectTerminalAt).toHaveBeenCalledWith("db", "", "a", "", "", 120, 36);
    const renamed = new types.Profile({ ...first, name: "renamed", color: "red" });
    rerender(renamed);
    await act(async () => result.current.connectProfile(renamed));
    expect(select).toHaveBeenCalledWith("on-a");
    rerender(second);
    await act(async () => result.current.connectProfile(second));
    await expect(result.current.connectWorkspaceProfile(second)).rejects.toThrow("target changed");
    await expect(result.current.connectProfileWithSecrets(second, "", "")).rejects.toThrow("target changed");
    await act(async () => result.current.reconnectTab(result.current.tabs[0]));
    expect(select).toHaveBeenCalledTimes(1);
    expect(appMocks.reconnect).not.toHaveBeenCalled();
    expect(result.current.tabs[0]).toMatchObject({ state: "connected", endpointId: "a", host: first.host, connectedColor: "red" });
    rerender(renamed);
    vi.useFakeTimers();
    act(() => appMocks.events.get("terminal:disconnected")?.({ id: "on-a", runtimeId: "profile:db", generation: 1 }));
    expect(result.current.tabs[0].state).toBe("reconnecting");
    rerender(second);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(result.current.tabs[0].state).toBe("disconnected");
    expect(appMocks.connectTerminalAt).toHaveBeenCalledTimes(1);
    expect(appMocks.connect).not.toHaveBeenCalled();
  });

  it("cancels an outstanding secret request if the profile changed destination", async () => {
    const first = new types.Profile({ ...makeProfile("db"), authType: "password", endpointId: "a" });
    const notify = vi.fn();
    const { result, rerender } = renderHook((profile: types.Profile) => useSessions({
      profiles: [profile], notify, reload: vi.fn(), disposeTerminal: vi.fn(), restoreWorkspace: false,
    }), { initialProps: first });
    await act(async () => result.current.connectProfile(first));
    const request = result.current.secretRequest!;
    rerender(new types.Profile({ ...first, endpointId: "b" }));
    await act(async () => result.current.submitSecret(request, "", ""));
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("target changed"), "error");
    expect(appMocks.connectTerminalAt).not.toHaveBeenCalled();
    expect(appMocks.connectWithSecrets).not.toHaveBeenCalled();
  });

  it.each(["queued", "confirming"])("skips a terminal detached while its workbench close is %s", async phase => {
    let approve!: (value: boolean) => void;
    const beforeCloseTab = vi.fn().mockResolvedValue(true)
      .mockImplementationOnce(() => new Promise<boolean>(resolve => { approve = resolve; }));
    appMocks.disconnect.mockResolvedValue(undefined);
    const { result, rerender } = renderHook((floatingTabIds: string[]) => useSessions({
      profiles: [], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn(),
      restoreWorkspace: false, beforeCloseTab, floatingTabIds,
    }), { initialProps: [] as string[] });
    act(() => {
      result.current.setTabs([
        { id: "doc", type: "markdown", profileId: "", title: "Notes", state: "connected" },
        { id: "db", profileId: "db", title: "db", state: "connected" },
        { id: "last", type: "markdown", profileId: "", title: "Last", state: "connected" },
      ]);
      result.current.setActiveTab("db");
    });
    let batch!: Promise<boolean>;
    act(() => {
      if (phase === "queued") void result.current.closeTab("doc");
      batch = result.current.closeTabs(["db", "last"]);
    });
    rerender(["db"]);
    await act(async () => {
      approve(true);
      expect(await batch).toBe(true);
    });
    expect(appMocks.disconnect).not.toHaveBeenCalled();
    expect(appMocks.stopMonitor).not.toHaveBeenCalled();
    expect(result.current.closedTabCount).toBe(0);
    expect(result.current.tabs.map(tab => tab.id)).toEqual(phase === "queued" ? ["db"] : ["doc", "db"]);
    expect(result.current.activeTab).toBe(phase === "queued" ? "" : "doc");
  });

  it("prefers the exact visible tab to an older detached instance with the same runtime", async () => {
    appMocks.disconnect.mockResolvedValue(undefined);
    const { result } = renderHook(() => useSessions({
      profiles: [], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn(),
      restoreWorkspace: false, floatingTabIds: ["old"],
    }));
    const old = { id: "old", profileId: "db", title: "db", state: "disconnected", runtimeId: "profile:db", endpointId: "A" };
    act(() => {
      result.current.setTabs([old, { ...old, id: "live", endpointId: "B", state: "connected" }]);
      result.current.setActiveTab("live");
    });
    await act(async () => { await result.current.closeTab(result.current.activeTab); });
    expect(appMocks.disconnect.mock.calls).toEqual([["live"]]);
    expect(result.current.tabs).toEqual([old]);
    expect(result.current.activeTab).toBe("");
  });

  it("moves and closes only the current host's main-window tabs and falls back when none remain", async () => {
    appMocks.disconnect.mockResolvedValue(undefined);
    const { result } = renderHook(() => useSessions({
      profiles: [], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn(),
      floatingTabIds: ["detached"], isTabInScope: tab => tab.profileId === "db",
    }));
    act(() => {
      result.current.setTabs(["a", "web", "b", "detached", "pin", "c"].map(id => ({
        id, profileId: id === "web" ? "web" : "db", title: id, state: "connected", pinned: id === "pin",
      })));
      result.current.setActiveTab("b");
    });
    act(() => {
      result.current.reorderTabs("a", "c");
      result.current.reorderTabs("b", "web");
      result.current.reorderTabs("detached", "a");
    });
    expect(result.current.tabs.map(tab => tab.id)).toEqual(["b", "web", "c", "detached", "pin", "a"]);
    await act(async () => { await result.current.closeTab("web"); });
    await act(async () => { await result.current.closeTab("b"); });
    expect(result.current.activeTab).toBe("c");
    await act(async () => { await result.current.closeTabs(["c", "web", "detached", "a", "pin"]); });
    expect(result.current.activeTab).toBe("pin");
    await act(async () => { await result.current.closeTab("pin"); });
    expect(result.current.activeTab).toBe("web");
    expect(appMocks.disconnect.mock.calls).toEqual([["b"], ["c"], ["a"], ["pin"]]);
  });

  it("rechecks the host scope after confirmation without adding previously hidden batch targets", async () => {
    let approve!: (value: boolean) => void;
    const beforeCloseTab = vi.fn(() => new Promise<boolean>(resolve => { approve = resolve; }));
    const { result, rerender } = renderHook((scope: string) => useSessions({
      profiles: [], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn(), beforeCloseTab,
      isTabInScope: tab => tab.profileId === scope,
    }), { initialProps: "db" });
    act(() => result.current.setTabs(["db", "web"].map(id => ({ id, profileId: id, title: id, state: "connected" }))));
    let batch!: Promise<boolean>;
    act(() => { batch = result.current.closeTabs(["db", "web"]); });
    rerender("web");
    await act(async () => { approve(true); await batch; });
    expect(beforeCloseTab).toHaveBeenCalledTimes(1);
    expect(appMocks.disconnect).not.toHaveBeenCalled();
    expect(result.current.tabs).toHaveLength(2);
  });

  it("does not transfer a pending close to a different destination on the same runtime", async () => {
    let approve!: (value: boolean) => void;
    const beforeCloseTab = () => new Promise<boolean>(resolve => { approve = resolve; });
    const { result } = renderHook(() => useSessions({
      profiles: [], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn(),
      restoreWorkspace: false, beforeCloseTab, floatingTabIds: [],
    }));
    const old = { id: "old", profileId: "db", title: "db", state: "connected", runtimeId: "profile:db", endpointId: "A" };
    act(() => result.current.setTabs([old]));
    let closing!: Promise<boolean>;
    act(() => { closing = result.current.closeTab(old.id); });
    act(() => result.current.setTabs([{ ...old, id: "new", endpointId: "B" }]));
    await act(async () => { approve(true); await closing; });
    expect(appMocks.disconnect).not.toHaveBeenCalled();
    expect(result.current.activeTab).toBe("new");
    expect(result.current.closedTabCount).toBe(0);
  });

  it("reconnects an expired detached session and retains its instance, window and workbench focus", async () => {
    const profile = makeProfile("one");
    const notify = vi.fn();
    const disposeTerminal = vi.fn();
    const { result } = renderHook(() => {
      const windows = useSessionWindows(notify);
      const sessions = useSessions({
        profiles: [profile], notify, reload: async () => undefined, disposeTerminal,
        restoreWorkspace: false, onSessionReplaced: windows.onSessionReplaced, floatingTabIds: windows.floatingTabIds,
      });
      return { windows, sessions };
    });
    const old = { id: "old", title: "db", profileId: profile.id, instanceId: "second", state: "disconnected" };
    const visible = { id: "work", title: "work", profileId: "work", state: "connected" };
    act(() => {
      result.current.sessions.setTabs([old, visible]);
      result.current.sessions.setActiveTab(visible.id);
      result.current.windows.detach(old.id);
    });
    appMocks.reconnect.mockRejectedValueOnce(new Error("session not found"));
    appMocks.connectTerminal.mockResolvedValueOnce(new types.SessionInfo({ ...old, id: "new", state: "connected" }));
    await act(async () => { await result.current.sessions.reconnectTab(old, { preserveActiveTab: true }); });
    expect(appMocks.connectTerminal).toHaveBeenCalledWith(profile.id, "second", "", "", 120, 36);
    expect(disposeTerminal).toHaveBeenCalledWith("old");
    expect(result.current.sessions.tabs.map(tab => tab.id)).toEqual(["new", "work"]);
    expect(result.current.sessions.activeTab).toBe("work");
    expect(result.current.windows.floatingTabIds).toEqual(["new"]);
    expect(localStorage.getItem("gx:floatingTabIds")).toBe('["new"]');
    expect(appMocks.reopenPanels).toHaveBeenCalledWith("old", "new");
  });

  it("preserves a later tab selection when a manual connection finishes", async () => {
    const profile = makeProfile("one");
    profile.rememberPassword = true;
    let complete!: (info: types.SessionInfo) => void;
    appMocks.connect.mockReturnValue(new Promise<types.SessionInfo>((resolve) => { complete = resolve; }));
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), restoreWorkspace: false }));
    let connecting!: Promise<void>;
    act(() => { connecting = result.current.connectProfile(profile); });
    act(() => { result.current.setActiveTab("other-server"); });
    await act(async () => {
      complete(new types.SessionInfo({ id: "new", profileId: profile.id, state: "connected" }));
      await connecting;
    });
    expect(result.current.tabs.some((tab) => tab.id === "new")).toBe(true);
    expect(result.current.activeTab).toBe("other-server");
    act(() => result.current.restoreActiveTab("saved-server"));
    expect(result.current.activeTab).toBe("other-server");
  });

  it.each(["saved", "quick"])("keeps an optimistic %s tab closed when its successful reply arrives late", async mode => {
    const profile = makeProfile(mode === "quick" ? "quick-1" : "one");
    profile.rememberPassword = true;
    const info = new types.SessionInfo({ id: "early", profileId: profile.id, state: "connected" });
    let finish!: (info: types.SessionInfo) => void;
    const pending = new Promise<types.SessionInfo>(resolve => { finish = resolve; });
    appMocks.connect.mockReturnValue(pending);
    appMocks.connectQuick.mockReturnValue(pending);
    appMocks.disconnect.mockResolvedValue(undefined);
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    let connecting!: Promise<void>;
    act(() => {
      connecting = mode === "quick" ? result.current.connectQuick(profile) : result.current.connectProfile(profile);
      appMocks.events.get("terminal:connecting")?.({ ...info, state: "connecting" });
    });
    expect(result.current.activeTab).toBe(info.id);
    await act(async () => { await result.current.closeTab(info.id); });
    await act(async () => { finish(info); await connecting; });
    expect(result.current.tabs).toHaveLength(0);
    expect(result.current.activeTab).toBe("");
    expect(appMocks.disconnect).toHaveBeenCalledOnce();
  });

  it.each(["disconnected", "error"])("keeps an early %s ahead of a late connect reply and connected event", async state => {
    const profile = makeProfile("one");
    profile.rememberPassword = true;
    const info = new types.SessionInfo({ id: "early", profileId: profile.id, state: "connected" });
    appMocks.connect.mockImplementation(async () => {
      appMocks.events.get("terminal:connecting")?.({ ...info, state: "connecting" });
      appMocks.events.get("terminal:" + state)?.({ ...info, sessionId: info.id, state, error: "closed early" });
      return info;
    });
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    await act(async () => { await result.current.connectProfile(profile); });
    act(() => appMocks.events.get("terminal:connected")?.(info));
    expect(result.current.active).toMatchObject({ id: info.id, state });
    if (state === "error") expect(result.current.active?.error).toBe("closed early");
  });

  it("rejects a stale profile reply and startup snapshot after a newer generation arrives", async () => {
    const profile = makeProfile("one");
    profile.rememberPassword = true;
    const old = new types.SessionInfo({ id: "old", profileId: profile.id, state: "connected", runtimeId: "profile:one", generation: 1 });
    const next = new types.SessionInfo({ ...old, id: "next", generation: 2 });
    appMocks.listSessions.mockResolvedValue([old]);
    appMocks.connect.mockResolvedValue(old);
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    await act(async () => {
      const opening = result.current.connectProfile(profile);
      appMocks.events.get("terminal:cli-session")?.(next);
      await opening;
    });
    expect(result.current.tabs.map(tab => tab.id)).toEqual([next.id]);
    expect(result.current.activeTab).toBe(next.id);
  });

  it("keeps a manual reconnect from claiming a tab while backend close is still pending", async () => {
    const profile = makeProfile("one");
    const old = { id: "old", profileId: profile.id, state: "disconnected", title: profile.id };
    const next = new types.SessionInfo({ ...old, id: "next", state: "connected" });
    let finishClose!: () => void;
    appMocks.stopMonitor.mockReturnValue(new Promise<void>(resolve => { finishClose = resolve; }));
    appMocks.disconnect.mockResolvedValue(undefined);
    appMocks.reconnect.mockResolvedValue(next);
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    act(() => result.current.setTabs([old]));
    let closing!: Promise<boolean>;
    await act(async () => {
      const reconnecting = result.current.reconnectTab(old);
      closing = result.current.closeTab(old.id);
      await reconnecting;
    });
    await act(async () => { finishClose(); await closing; });
    expect(result.current.tabs).toHaveLength(0);
    expect(appMocks.disconnect).toHaveBeenCalledWith(next.id);
  });

  it("leaves a replacement claimed by a CLI event alive when the manual reconnect resolves in the same frame", async () => {
    const profile = makeProfile("one");
    const old = { id: "old", profileId: profile.id, state: "disconnected", title: profile.id };
    const next = new types.SessionInfo({ ...old, id: "next", state: "connected" });
    appMocks.disconnect.mockResolvedValue(undefined);
    appMocks.reconnect.mockResolvedValue(next);
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    act(() => result.current.setTabs([old]));
    await act(async () => {
      const reconnecting = result.current.reconnectTab(old);
      appMocks.events.get("terminal:cli-session-replaced")?.({ oldSessionId: old.id, session: next });
      await reconnecting;
    });
    expect(result.current.tabs.map(tab => tab.id)).toEqual([next.id]);
    expect(appMocks.disconnect).not.toHaveBeenCalledWith(next.id);
  });

  it("continues the automatic retry schedule when the replacement exits before the RPC returns", async () => {
    vi.useFakeTimers();
    const profile = makeProfile("one");
    profile.autoReconnect = true;
    const session = new types.SessionInfo({ id: "short", profileId: profile.id, state: "connected", runtimeId: "profile:one", generation: 2 });
    appMocks.connect.mockImplementationOnce(async () => {
      appMocks.events.get("terminal:disconnected")?.({ ...session, state: "disconnected" });
      return session;
    }).mockResolvedValue(new types.SessionInfo({ ...session, id: "live", generation: 3 }));
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    act(() => result.current.setTabs([{ id: "old", profileId: profile.id, state: "connected", title: profile.id }]));
    act(() => appMocks.events.get("terminal:disconnected")?.({ id: "old", state: "disconnected" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(result.current.tabs[0]).toMatchObject({ id: "old", state: "reconnecting" });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(result.current.tabs[0]).toMatchObject({ id: "live", state: "connected" });
  });

  it("opens a second terminal instance without reusing the default session", async () => {
    const profile = makeProfile("one");
    appMocks.connectTerminal.mockResolvedValue(new types.SessionInfo({ id: "second", profileId: profile.id, instanceId: "terminal-2", state: "connected", runtimeId: "profile:one:terminal:terminal-2", generation: 1 }));
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), restoreWorkspace: false }));
    act(() => result.current.setTabs([{ id: "default", profileId: profile.id, title: profile.name, state: "connected" }]));
    await act(async () => { await result.current.connectProfile(profile, { instanceId: "terminal-2" }); });
    expect(appMocks.connectTerminal).toHaveBeenCalledWith(profile.id, "terminal-2", "", "", 120, 36);
    expect(result.current.tabs.map((tab) => tab.id)).toEqual(["default", "second"]);
    expect(result.current.tabs[1].instanceId).toBe("terminal-2");
  });

  it("does not restore focus after the user deliberately reselects the current tab", async () => {
    const { result } = renderHook(() => useSessions({ profiles: [], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), restoreWorkspace: false }));
    act(() => result.current.restoreActiveTab("initial"));
    act(() => result.current.setActiveTab("initial"));
    act(() => result.current.restoreActiveTab("saved"));
    expect(result.current.activeTab).toBe("initial");
  });

  it("opens a late container in the background after a newer selection or another container request", async () => {
    const parent = { id: "parent", profileId: "one", title: "host", state: "connected" };
    const other = { id: "other", profileId: "two", title: "other", state: "connected" };
    const { result } = renderHook(() => useSessions({ profiles: [], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    act(() => {
      result.current.setTabs([parent, other]);
      result.current.setActiveTab(parent.id);
    });
    let resolve!: (info: types.SessionInfo) => void;
    const pending = new Promise<types.SessionInfo>(done => { resolve = done; });
    let first!: Promise<void>;
    act(() => { first = result.current.openAttachedSession(parent, () => pending); });
    act(() => result.current.setActiveTab(other.id));
    await act(async () => {
      resolve(new types.SessionInfo({ id: "exec-1", profileId: "one", state: "connected" }));
      await first;
    });
    expect(result.current.activeTab).toBe(other.id);
    act(() => result.current.setActiveTab(parent.id));
    await act(async () => {
      const older = result.current.openAttachedSession(parent, () => new Promise(done => { resolve = done; }));
      await result.current.openAttachedSession(parent, async () => new types.SessionInfo({ id: "exec-3", state: "connected" }));
      resolve(new types.SessionInfo({ id: "exec-2", state: "connected" }));
      await older;
    });
    expect(result.current.activeTab).toBe("exec-3");
    expect(result.current.tabs.map(tab => tab.id)).toEqual(["parent", "other", "exec-1", "exec-3", "exec-2"]);
  });

  it.each(["disconnect", "error", "both"])("preserves a container's early %s across its open reply and late connected event", async phase => {
    const parent = { id: "parent", profileId: "one", title: "host", state: "connected" };
    const child = new types.SessionInfo({ id: "exec-1", profileId: "one", runtimeId: "exec:exec-1", generation: 1, state: "connected" });
    const { result } = renderHook(() => useSessions({ profiles: [], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    act(() => {
      result.current.setTabs([parent]);
      result.current.setActiveTab(parent.id);
    });
    await act(async () => {
      await result.current.openAttachedSession(parent, async () => {
        if (phase !== "disconnect") appMocks.events.get("terminal:error")?.({ ...child, sessionId: child.id, error: "exited 1" });
        if (phase !== "error") appMocks.events.get("terminal:disconnected")?.({ ...child, state: "disconnected" });
        return child;
      });
      appMocks.events.get("terminal:connected")?.(child);
    });
    expect(result.current.activeTab).toBe(child.id);
    expect(result.current.active?.state).toBe(phase === "error" ? "error" : "disconnected");
    expect(result.current.active?.error).toBe(phase === "disconnect" ? undefined : "exited 1");
    expect(result.current.tabs[0]).toEqual(parent);
  });

  it.each(["closed", "disconnected", "replaced"])("discards an unclaimed container when its parent is %s while opening", async phase => {
    const parent = { id: "parent", profileId: "one", title: "host", state: "connected" };
    const disposeTerminal = vi.fn();
    appMocks.disconnect.mockResolvedValue(undefined);
    const { result } = renderHook(() => useSessions({ profiles: [], notify: vi.fn(), reload: vi.fn(), disposeTerminal }));
    act(() => {
      result.current.setTabs([parent]);
      result.current.setActiveTab(parent.id);
    });
    await act(async () => {
      await result.current.openAttachedSession(parent, async () => {
        if (phase === "closed") await result.current.closeTab(parent.id);
        if (phase === "disconnected") appMocks.events.get("terminal:disconnected")?.(parent);
        if (phase === "replaced") appMocks.events.get("terminal:cli-session-replaced")?.({ oldSessionId: parent.id, session: { ...parent, id: "new" } });
        return new types.SessionInfo({ id: "exec-1", profileId: "one", state: "connected" });
      });
    });
    expect(result.current.tabs.some(tab => tab.id === "exec-1")).toBe(false);
    expect(appMocks.disconnect).toHaveBeenCalledWith("exec-1");
    expect(disposeTerminal).toHaveBeenCalledWith("exec-1");
  });

  it("keeps an attached command out of host restore, reconnect and closed history", async () => {
    vi.useFakeTimers();
    const profile = makeProfile("one");
    profile.autoReconnect = true;
    appMocks.disconnect.mockResolvedValue(undefined);
    const { result } = renderHook(() => useSessions({
      profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(), restoreWorkspace: true,
    }));
    const parent = { id: "parent", profileId: "one", title: "host", state: "connected" };
    act(() => {
      result.current.setTabs([parent]);
      result.current.setActiveTab(parent.id);
    });
    const child = new types.SessionInfo({ id: "exec-123", profileId: "one", name: "container", state: "connected" });
    await act(async () => result.current.openAttachedSession(parent, async () => child));
    expect(localStorage.getItem("gx:workspaceProfiles")).toBe('["one"]');
    act(() => appMocks.events.get("terminal:disconnected")?.({ ...child, state: "disconnected" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(result.current.tabs[1].state).toBe("disconnected");
    await act(async () => result.current.reconnectTab(result.current.tabs[1]));
    await act(async () => { await result.current.closeTab(child.id); });
    expect(result.current.closedTabCount).toBe(0);
    expect(appMocks.connect).not.toHaveBeenCalled();
    expect(appMocks.reconnect).not.toHaveBeenCalled();
  });

  it("keeps a live encoding change ahead of a delayed connection reply and repeated connected events", async () => {
    const profile = makeProfile("db");
    profile.rememberPassword = true;
    const initial = new types.SessionInfo({ id: "host", profileId: profile.id, runtimeId: "profile:db", generation: 1, state: "connected", encoding: "utf-8" });
    let finish!: (info: types.SessionInfo) => void;
    appMocks.connect.mockReturnValue(new Promise<types.SessionInfo>(resolve => { finish = resolve; }));
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    let connecting!: Promise<void>;
    act(() => {
      connecting = result.current.connectProfile(profile);
      appMocks.events.get("terminal:connecting")?.({ ...initial, state: "connecting" });
      appMocks.events.get("terminal:connected")?.(initial);
    });
    expect(result.current.active?.encoding).toBe("utf-8");
    act(() => appMocks.events.get("terminal:encoding")?.({ ...initial, sessionId: initial.id, encoding: "gbk" }));
    expect(result.current.active?.encoding).toBe("gbk");
    await act(async () => {
      finish(initial);
      await connecting;
    });
    expect(result.current.active?.encoding).toBe("gbk");
    act(() => appMocks.events.get("terminal:connected")?.(initial));
    expect(result.current.active?.encoding).toBe("gbk");
    appMocks.reconnect.mockResolvedValue(initial);
    await act(async () => { await result.current.reconnectTab(result.current.active!); });
    expect(result.current.active?.encoding).toBe("gbk");
  });

  it("merges an early container exit and encoding change into hydration and rejects a stale encoding after reconnect", async () => {
    const host = { id: "old", profileId: "one", name: "host", runtimeId: "profile:one", generation: 1, state: "connected", encoding: "utf-8" };
    const child = { ...host, id: "exec-123", runtimeId: "exec:exec-123", name: "container" };
    appMocks.listSessions.mockResolvedValue([host, child]);
    const { result, unmount } = renderHook(() => useSessions({ profiles: [], notify: vi.fn(), reload: vi.fn(), disposeTerminal: vi.fn() }));
    await act(async () => {
      appMocks.events.get("terminal:disconnected")?.({ ...child, state: "disconnected" });
      appMocks.events.get("terminal:encoding")?.({ ...host, sessionId: host.id, encoding: "gbk" });
    });
    expect(result.current.active?.encoding).toBe("gbk");
    expect(result.current.tabs[1]).toMatchObject({ id: child.id, state: "disconnected", encoding: "utf-8" });
    const replacement = { ...host, id: "new", generation: 2 };
    appMocks.reconnect.mockResolvedValue(replacement);
    await act(async () => { await result.current.reconnectTab(result.current.active!); });
    expect(result.current.active).toMatchObject({ id: "new", encoding: "utf-8" });
    act(() => {
      appMocks.events.get("terminal:encoding")?.({ ...replacement, sessionId: replacement.id, encoding: "gbk" });
      appMocks.events.get("terminal:encoding")?.({ ...host, sessionId: host.id });
      appMocks.events.get("terminal:encoding")?.({ ...host, sessionId: replacement.id });
    });
    expect(result.current.active?.encoding).toBe("gbk");
    expect(result.current.tabs[1].encoding).toBe("utf-8");
    unmount();
    expect(appMocks.events.has("terminal:encoding")).toBe(false);
  });

  it("keeps a shared replacement alive when manual reconnect supersedes an automatic attempt", async () => {
    vi.useFakeTimers();
    const profile = makeProfile("one");
    profile.autoReconnect = true;
    let finish!: (info: types.SessionInfo) => void;
    const pending = new Promise<types.SessionInfo>((resolve) => { finish = resolve; });
    appMocks.connect.mockReturnValue(pending);
    appMocks.reconnect.mockReturnValue(pending);
    appMocks.disconnect.mockResolvedValue(undefined);
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), restoreWorkspace: false }));
    act(() => result.current.setTabs([{ id: "old", profileId: "one", title: "one", state: "connected" }]));
    act(() => appMocks.events.get("terminal:disconnected")?.({ id: "old", state: "disconnected" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    let manual!: Promise<void>;
    act(() => { manual = result.current.reconnectTab(result.current.tabs[0]); });
    await act(async () => { finish(new types.SessionInfo({ id: "new", profileId: "one", state: "connected" })); await manual; });
    expect(result.current.tabs[0].id).toBe("new");
    expect(appMocks.disconnect).not.toHaveBeenCalledWith("new");
  });

  it("retries after the network returns and stops pending retries on unmount", async () => {
    vi.useFakeTimers();
    const profile = makeProfile("one");
    profile.autoReconnect = true;
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { result, unmount } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), restoreWorkspace: false }));
    act(() => result.current.setTabs([{ id: "old", profileId: "one", title: "one", state: "connected" }]));
    act(() => appMocks.events.get("terminal:disconnected")?.({ id: "old", state: "disconnected" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(appMocks.connect).not.toHaveBeenCalled();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    act(() => window.dispatchEvent(new Event("online")));
    expect(result.current.tabs[0].state).toBe("reconnecting");
    unmount();
    await vi.advanceTimersByTimeAsync(60000);
    expect(appMocks.connect).not.toHaveBeenCalled();
  });

  it("recovers when the network drops during an automatic reconnect", async () => {
    vi.useFakeTimers();
    const profile = makeProfile("one");
    profile.autoReconnect = true;
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    let fail!: (error: Error) => void;
    appMocks.connect.mockReturnValueOnce(new Promise<types.SessionInfo>((_, reject) => { fail = reject; }));
    appMocks.connect.mockResolvedValue(new types.SessionInfo({ id: "new", profileId: "one", state: "connected" }));
    const { result } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), restoreWorkspace: false }));
    act(() => {
      result.current.setTabs([{ id: "old", profileId: "one", title: "one", state: "connected" }]);
      result.current.setActiveTab("old");
    });
    act(() => appMocks.events.get("terminal:disconnected")?.({ id: "old", state: "disconnected" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(appMocks.connect).toHaveBeenCalledTimes(1);
    online.mockReturnValue(false);
    await act(async () => { fail(new Error("network unavailable")); });
    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event("online")));
    // The failed request still counts; recovery continues at the second delay.
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(appMocks.connect).toHaveBeenCalledTimes(2);
    expect(result.current.tabs[0]).toMatchObject({ id: "new", state: "connected" });
    expect(result.current.activeTab).toBe("new");
  });

  it("keeps the retry limit across visibility and online events until manual reconnect", async () => {
    vi.useFakeTimers();
    const profile = makeProfile("one");
    profile.autoReconnect = true;
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    appMocks.connect.mockRejectedValue(new Error("host unavailable"));
    appMocks.reconnect.mockResolvedValue(new types.SessionInfo({ id: "recovered", profileId: "one", state: "connected" }));
    const notify = vi.fn();
    const { result, unmount } = renderHook(() => useSessions({ profiles: [profile], notify, reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), restoreWorkspace: false }));
    await act(async () => {});
    act(() => result.current.setTabs([{ id: "old", profileId: "one", title: "one", state: "connected" }]));
    act(() => appMocks.events.get("terminal:disconnected")?.({ id: "old", state: "disconnected" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(21000); });
    expect(appMocks.connect).toHaveBeenCalledTimes(3);
    expect(result.current.tabs[0].error).toContain("gave up after 3 attempts");
    for (let index = 0; index < 3; index++) {
      act(() => { window.dispatchEvent(new Event("online")); document.dispatchEvent(new Event("visibilitychange")); });
      await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    }
    expect(appMocks.connect).toHaveBeenCalledTimes(3);
    expect(notify.mock.calls.filter(([message]) => message.includes("gave up"))).toHaveLength(1);
    await act(async () => { await result.current.reconnectTab(result.current.tabs[0]); });
    expect(result.current.tabs[0].id).toBe("recovered");
    act(() => appMocks.events.get("terminal:disconnected")?.({ id: "recovered", state: "disconnected" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(appMocks.connect).toHaveBeenCalledTimes(4);
    unmount();
  });

  it("preserves completed attempts when the network goes offline before a retry timer fires", async () => {
    vi.useFakeTimers();
    const profile = makeProfile("one");
    profile.autoReconnect = true;
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    appMocks.connect.mockRejectedValue(new Error("host unavailable"));
    const { result, unmount } = renderHook(() => useSessions({ profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), restoreWorkspace: false }));
    await act(async () => {});
    act(() => result.current.setTabs([{ id: "old", profileId: "one", title: "one", state: "connected" }]));
    act(() => appMocks.events.get("terminal:disconnected")?.({ id: "old", state: "disconnected" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(appMocks.connect).toHaveBeenCalledTimes(1);
    online.mockReturnValue(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(appMocks.connect).toHaveBeenCalledTimes(1);
    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event("online")));
    await act(async () => { await vi.advanceTimersByTimeAsync(5999); });
    expect(appMocks.connect).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1 + 12000); });
    expect(appMocks.connect).toHaveBeenCalledTimes(3);
    expect(result.current.tabs[0].error).toContain("gave up after 3 attempts");
    unmount();
  });

  it("honors disabling automatic reconnect while its timer is pending", async () => {
    vi.useFakeTimers();
    const profile = makeProfile("one");
    profile.autoReconnect = true;
    const { result, rerender, unmount } = renderHook(({ profiles }) => useSessions({ profiles, notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), restoreWorkspace: false }), { initialProps: { profiles: [profile] } });
    await act(async () => {});
    act(() => result.current.setTabs([{ id: "old", profileId: "one", title: "one", state: "connected" }]));
    act(() => appMocks.events.get("terminal:disconnected")?.({ id: "old", state: "disconnected" }));
    rerender({ profiles: [new types.Profile({ ...profile, autoReconnect: false })] });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(appMocks.connect).not.toHaveBeenCalled();
    expect(result.current.tabs[0].state).toBe("disconnected");
    unmount();
  });

  it.each(["manual", "cli", "automatic", "quick"])("rebinds remote documents after %s reconnect", async (mode) => {
    const profile = makeProfile(mode === "quick" ? "quick-one" : "one");
    profile.autoReconnect = true;
    const replacement = new types.SessionInfo({
      id: "new", profileId: profile.id, name: profile.name, state: "connected", runtimeId: `profile:${profile.id}`, generation: 2,
    });
    appMocks.reconnect.mockResolvedValue(replacement);
    appMocks.connect.mockResolvedValue(replacement);
    appMocks.connectQuick.mockResolvedValue(replacement);
    const { result } = renderHook(() => useSessions({
      profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(), restoreWorkspace: false, language: "en",
    }));
    await waitFor(() => expect(appMocks.events.has("terminal:cli-session-replaced")).toBe(true));
    act(() => result.current.setTabs([
      { id: "old", profileId: profile.id, title: "Custom title", customTitle: true, state: mode === "quick" ? "disconnected" : "connected" },
      { id: "doc", profileId: profile.id, title: "notes", type: "markdown", state: "connected", markdownSource: "remote", remotePath: "/notes.txt", remoteSessionId: "old" },
      { id: "other-doc", profileId: "other", title: "other", type: "markdown", state: "connected", markdownSource: "remote", remotePath: "/notes.txt", remoteSessionId: "other" },
    ]));
    if (mode === "manual") {
      await act(async () => result.current.reconnectTab(result.current.tabs[0]));
    } else if (mode === "cli") {
      act(() => appMocks.events.get("terminal:cli-session-replaced")?.({ oldSessionId: "old", session: replacement }));
    } else if (mode === "quick") {
      await act(async () => result.current.connectQuick(profile));
    } else {
      vi.useFakeTimers();
      act(() => appMocks.events.get("terminal:disconnected")?.({ id: "old", profileId: profile.id, state: "disconnected" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    }
    expect(result.current.tabs.find((tab) => tab.id === "new")?.title).toBe("Custom title");
    expect(result.current.tabs.find((tab) => tab.id === "doc")).toMatchObject({
      remoteSessionId: "new", runtimeId: `profile:${profile.id}`, connectionGeneration: 2,
    });
    expect(result.current.tabs.find((tab) => tab.id === "other-doc")?.remoteSessionId).toBe("other");
  });

  it("removes legacy workspace state when restore is disabled", async () => {
    localStorage.setItem("gx:workspaceProfiles", JSON.stringify(["one"]));
    localStorage.setItem("gx:workspaceActiveProfile", "one");

    renderHook(() => useSessions({
      profiles: [makeProfile("one")],
      notify: vi.fn(),
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "en",
    }));

    await waitFor(() => expect(localStorage.getItem("gx:workspaceProfiles")).toBeNull());
    expect(localStorage.getItem("gx:workspaceActiveProfile")).toBeNull();
    expect(appMocks.connect).not.toHaveBeenCalled();
  });

  it.each(["before", "during"])("keeps a local file opened %s session restoration active", async (timing) => {
    vi.useFakeTimers();
    const profiles = [makeProfile("one"), makeProfile("two")];
    profiles.forEach((profile) => { profile.rememberPassword = true; });
    localStorage.setItem("gx:workspaceProfiles", JSON.stringify(profiles.map((profile) => profile.id)));
    localStorage.setItem("gx:workspaceActiveProfile", "two");
    let hydrate!: (items: types.SessionInfo[]) => void;
    appMocks.listSessions.mockReturnValue(new Promise<types.SessionInfo[]>((resolve) => { hydrate = resolve; }));
    const complete = new Map<string, () => void>();
    appMocks.connect.mockImplementation((id: string) => {
      const info = new types.SessionInfo({ id: `session-${id}`, profileId: id, name: id, state: "connected" });
      appMocks.events.get("terminal:connecting")?.({ ...info, state: "connecting" });
      return new Promise<types.SessionInfo>((resolve) => { complete.set(id, () => resolve(info)); });
    });
    const { result } = renderHook(() => {
      const sessions = useSessions({
        profiles, notify: vi.fn(), reload: vi.fn(async () => undefined),
        disposeTerminal: vi.fn(), restoreWorkspace: true, language: "en",
      });
      const documents = useMarkdownTabs({
        tabs: sessions.tabs, activeTab: sessions.activeTab, profiles, language: "en",
        setTabs: sessions.setTabs, setActiveTab: sessions.setActiveTab, setDrawer: vi.fn(), notify: vi.fn(),
      });
      return { sessions, documents };
    });

    if (timing === "before") {
      await act(async () => { await result.current.documents.openMarkdownFile("C:\\docs\\current.md"); });
    }
    await act(async () => { hydrate([]); });
    expect(appMocks.connect).toHaveBeenCalledTimes(2);
    if (timing === "during") {
      await act(async () => { await result.current.documents.openMarkdownFile("C:\\docs\\current.md"); });
    }
    expect(result.current.sessions.active?.filePath).toBe("C:\\docs\\current.md");
    const openedTab = result.current.sessions.activeTab;

    await act(async () => { complete.get("one")!(); });
    expect(result.current.sessions.activeTab).toBe(openedTab);
    await act(async () => { complete.get("two")!(); });
    await act(async () => { await vi.runAllTimersAsync(); });

    expect(result.current.sessions.tabs.filter((tab) => tab.type !== "markdown").every((tab) => tab.state === "connected")).toBe(true);
    expect(result.current.sessions.activeTab).toBe(openedTab);
  });

  it.each(["two", ""])("selects a restored server with saved active profile '%s' when no document was opened", async (activeProfile) => {
    vi.useFakeTimers();
    const profiles = [makeProfile("one"), makeProfile("two")];
    profiles.forEach((profile) => { profile.rememberPassword = true; });
    localStorage.setItem("gx:workspaceProfiles", JSON.stringify(profiles.map((profile) => profile.id)));
    localStorage.setItem("gx:workspaceActiveProfile", activeProfile);
    appMocks.connect.mockImplementation(async (id: string) => new types.SessionInfo({
      id: `session-${id}`, profileId: id, name: id, state: "connected",
    }));
    const { result } = renderHook(() => useSessions({
      profiles, notify: vi.fn(), reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(), restoreWorkspace: true, language: "en",
    }));

    // Both connections finish in one batch; selection must follow the committed
    // tabs without a timer racing React's render.
    await act(async () => {});
    expect(result.current.activeTab).toBe(`session-${activeProfile || "one"}`);
    expect(result.current.tabs).toHaveLength(2);
  });

  it.each(["saved", "secrets"])("does not mistake a remote document for a %s connection", async (mode) => {
    const profile = makeProfile("one");
    profile.rememberPassword = true;
    const info = new types.SessionInfo({ id: "new", profileId: profile.id, name: profile.name, state: "connected" });
    appMocks.connect.mockResolvedValue(info);
    appMocks.connectWithSecrets.mockResolvedValue(info);
    const { result } = renderHook(() => useSessions({
      profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(), restoreWorkspace: false, language: "en",
    }));
    act(() => {
      result.current.setTabs([
        { id: "doc", profileId: profile.id, title: "notes", type: "markdown", state: "connected", markdownSource: "remote", remotePath: "/notes.txt", remoteSessionId: "old" },
      ]);
      result.current.setActiveTab("doc");
    });
    await act(async () => {
      if (mode === "saved") await result.current.connectProfile(profile);
      else await result.current.connectProfileWithSecrets(profile, "", "");
    });
    expect(result.current.tabs.find((tab) => tab.id === "new")?.state).toBe("connected");
    expect(result.current.tabs.find((tab) => tab.id === "doc")?.remotePath).toBe("/notes.txt");
    expect(result.current.activeTab).toBe("new");
  });

  it("restores at most three profiles concurrently", async () => {
    const profiles = Array.from({ length: 7 }, (_, index) => makeProfile(`profile-${index + 1}`));

    let inFlight = 0;
    let maxInFlight = 0;
    const pending: Array<() => void> = [];
    const connect = vi.fn((_profile: types.Profile) => new Promise<void>((resolve) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      pending.push(() => {
        inFlight -= 1;
        resolve();
      });
    }));

    const restoring = restoreProfilesInBatches(profiles, connect);

    expect(connect).toHaveBeenCalledTimes(3);
    pending.splice(0, 3).forEach((resolve) => resolve());
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(6));
    pending.splice(0, 3).forEach((resolve) => resolve());
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(7));
    pending.splice(0, 1).forEach((resolve) => resolve());
    await restoring;

    expect(maxInFlight).toBe(3);
  });

  it("ignores terminal events from an older transport generation", async () => {
    const notify = vi.fn();
    const { result } = renderHook(() => useSessions({
      profiles: [makeProfile("one")],
      notify,
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "en",
    }));

    await waitFor(() => expect(appMocks.events.has("terminal:connected")).toBe(true));
    act(() => {
      result.current.setTabs([{
        id: "session-new",
        profileId: "one",
        title: "one",
        state: "connecting",
        runtimeId: "profile:one",
        connectionGeneration: 1,
      }]);
      appMocks.events.get("terminal:connected")?.({
        id: "session-new",
        profileId: "one",
        name: "one",
        state: "connected",
        runtimeId: "profile:one",
        generation: 2,
      });
    });
    await waitFor(() => expect(result.current.tabs[0]?.state).toBe("connected"));

    act(() => {
      appMocks.events.get("terminal:error")?.({
        sessionId: "session-new",
        runtimeId: "profile:one",
        generation: 1,
        error: "late error from old socket",
      });
      appMocks.events.get("terminal:disconnected")?.({
        id: "session-new",
        runtimeId: "profile:one",
        generation: 1,
        state: "disconnected",
      });
    });

    await waitFor(() => expect(result.current.tabs[0]?.state).toBe("connected"));
    expect(result.current.tabs[0]?.error).toBeUndefined();
    expect(notify).not.toHaveBeenCalledWith("late error from old socket", "error");
    expect(result.current.isCurrentRuntimeEvent({ runtimeId: "profile:one", generation: 1 })).toBe(false);
  });

  it.each(["reconnecting", "restoring"])("does not duplicate a profile while it is %s", async (state) => {
    const notify = vi.fn();
    const profile = makeProfile("one");
    const { result } = renderHook(() => useSessions({
      profiles: [profile],
      notify,
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "en",
    }));

    act(() => {
      result.current.setTabs([{
        id: "session-existing",
        profileId: profile.id,
        title: profile.name,
        state,
      }]);
    });
    await waitFor(() => expect(result.current.tabs[0]?.state).toBe(state));

    await act(async () => result.current.connectProfile(profile));

    expect(appMocks.connect).not.toHaveBeenCalled();
    expect(result.current.activeTab).toBe("session-existing");
    expect(notify).toHaveBeenCalledWith(`${profile.name}: connection already in progress`, "info");
  });

  it("drops the live transport before reconnecting a quick-connect tab", async () => {
    const calls: string[] = [];
    let sessions = 0;
    appMocks.disconnect.mockImplementation(async () => { calls.push("disconnect"); });
    appMocks.connectQuick.mockImplementation(async () => {
      sessions += 1;
      calls.push("connect");
      return {
        id: `session-${sessions}`,
        profileId: "quick-1",
        name: "quick",
        state: "connected",
        runtimeId: "profile:quick-1",
        generation: sessions,
      };
    });
    const profile = makeProfile("quick-1");
    const { result } = renderHook(() => useSessions({
      profiles: [],
      notify: vi.fn(),
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "en",
    }));

    await act(async () => { await result.current.connectQuick(profile); });
    await waitFor(() => expect(result.current.tabs).toHaveLength(1));

    await act(async () => { await result.current.reconnectTab(result.current.tabs[0]); });

    // The backend hands a caller the existing session while one is healthy, so
    // a reconnect that did not disconnect first would come back with the same
    // session and only replay its post-connect actions.
    expect(calls).toEqual(["connect", "disconnect", "connect"]);
    expect(result.current.tabs[0]?.id).toBe("session-2");
  });

  it("cleans up a reconnect session when its tab is closed while connecting", async () => {
    const calls: string[] = [];
    let resolveReconnect: ((info: types.SessionInfo) => void) | undefined;
    let sessions = 0;
    appMocks.disconnect.mockImplementation(async (id: string) => { calls.push(`disconnect:${id}`); });
    appMocks.connectQuick.mockImplementation(async () => {
      sessions += 1;
      calls.push(`connect:${sessions}`);
      if (sessions === 1) {
        return {
          id: "session-1",
          profileId: "quick-1",
          name: "quick",
          state: "connected",
          runtimeId: "profile:quick-1",
          generation: 1,
        };
      }
        return new Promise<types.SessionInfo>((resolve) => { resolveReconnect = resolve; });
    });
    const profile = makeProfile("quick-1");
    const { result } = renderHook(() => useSessions({
      profiles: [],
      notify: vi.fn(),
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "en",
    }));

    await act(async () => { await result.current.connectQuick(profile); });
    await waitFor(() => expect(result.current.tabs).toHaveLength(1));

    let reconnectPromise: Promise<void>;
    await act(async () => {
      reconnectPromise = result.current.reconnectTab(result.current.tabs[0]);
    });
    await waitFor(() => expect(calls).toEqual(["connect:1", "disconnect:session-1", "connect:2"]));

    await act(async () => { await result.current.closeTab("session-1"); });
    await act(async () => {
      resolveReconnect?.(new types.SessionInfo({
        id: "session-2",
        profileId: "quick-1",
        name: "quick",
        state: "connected",
        runtimeId: "profile:quick-1",
        generation: 2,
        cols: 120,
        rows: 36,
        startedAt: new Date().toISOString(),
      }));
      await reconnectPromise;
    });

    expect(result.current.tabs).toHaveLength(0);
    expect(calls).toEqual(["connect:1", "disconnect:session-1", "connect:2", "disconnect:session-1", "disconnect:session-2"]);
  });
});

describe("CLI session replacement", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => { values.clear(); },
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size; },
    });
    appMocks.connect.mockReset();
    appMocks.connectQuick.mockReset();
    appMocks.disconnect.mockReset();
    appMocks.disconnect.mockResolvedValue(undefined);
    appMocks.stopMonitor.mockReset();
    appMocks.stopMonitor.mockResolvedValue(undefined);
    appMocks.listSessions.mockReset();
    appMocks.listSessions.mockResolvedValue([]);
    appMocks.events.clear();
  });

  afterEach(() => vi.unstubAllGlobals());

  const renderSessions = (profileId: string) => {
    const notify = vi.fn();
    const profile = makeProfile(profileId);
    return {
      notify,
      profile,
      ...renderHook(() => useSessions({
        profiles: [profile],
        notify,
        reload: vi.fn(async () => undefined),
        disposeTerminal: vi.fn(),
        restoreWorkspace: false,
        language: "en",
      })),
    };
  };

  const replacement = (profileId: string) => new types.SessionInfo({
    id: "new-1",
    profileId,
    name: profileId,
    state: "connected",
  });

  // The backend owns a CLI reconnect; the user closes the tab while it is in
  // flight. The replacement must not resurrect the closed tab, and the new
  // session — which nothing claims — must be disconnected rather than leaked.
  it.each(["during", "after"])("honors a CLI replacement arriving %s backend close", async phase => {
    const { result } = renderSessions("one");
    await waitFor(() => expect(appMocks.events.has("terminal:cli-session-replaced")).toBe(true));

    act(() => {
      result.current.setTabs([{ id: "old-1", profileId: "one", title: "one", state: "connected" }]);
    });
    act(() => {
      appMocks.events.get("terminal:cli-session-recovering")?.({ sessionId: "old-1" });
    });
    await waitFor(() => expect(result.current.tabs[0]?.state).toBe("reconnecting"));

    let finishClose!: () => void;
    appMocks.stopMonitor.mockReturnValue(new Promise<void>(resolve => { finishClose = resolve; }));
    let closing!: Promise<boolean>;
    act(() => { closing = result.current.closeTab("old-1"); });
    if (phase === "after") await act(async () => { finishClose(); await closing; });

    act(() => {
      appMocks.events.get("terminal:cli-session-replaced")?.({ oldSessionId: "old-1", session: replacement("one") });
    });

    if (phase === "during") await act(async () => { finishClose(); await closing; });
    expect(result.current.tabs).toHaveLength(0);
    await waitFor(() => expect(appMocks.disconnect).toHaveBeenCalledWith("new-1"));
  });

  // A renderer reload never saw the recovering tab, so the same replacement
  // event is the only thing making the session visible. Killing it there would
  // disconnect live CLI work on a reload.
  it("keeps the replacement visible when this renderer never showed the old tab", async () => {
    const { result } = renderSessions("one");
    await waitFor(() => expect(appMocks.events.has("terminal:cli-session-replaced")).toBe(true));

    act(() => {
      appMocks.events.get("terminal:cli-session-replaced")?.({ oldSessionId: "old-1", session: replacement("one") });
    });

    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.tabs[0]?.id).toBe("new-1");
    expect(appMocks.disconnect).not.toHaveBeenCalledWith("new-1");
  });

  // The backend reuses a healthy session for the same profile, so a concurrent
  // CLI attach can already represent the replacement id on the strip. Renaming
  // the old tab onto it must not leave two tabs sharing one session id.
  it("collapses a duplicate when the replacement id is already on the strip", async () => {
    const { result } = renderSessions("one");
    await waitFor(() => expect(appMocks.events.has("terminal:cli-session-replaced")).toBe(true));

    act(() => {
      result.current.setTabs([
        { id: "old-1", profileId: "one", title: "one", state: "reconnecting" },
        { id: "new-1", profileId: "one", title: "one", state: "connected" },
      ]);
    });
    act(() => {
      appMocks.events.get("terminal:cli-session-replaced")?.({ oldSessionId: "old-1", session: replacement("one") });
    });

    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.tabs[0]?.id).toBe("new-1");
  });
});

describe("closeTab outcome", () => {
  it.each(["queued", "confirming"])("preserves a tab pinned while its batch close is %s", async (phase) => {
    const approvals: ((value: boolean) => void)[] = [];
    const beforeCloseTab = vi.fn(() => new Promise<boolean>((resolve) => approvals.push(resolve)));
    const { result } = renderHook(() => useSessions({ profiles: [], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), beforeCloseTab }));
    act(() => result.current.setTabs(["a", "b"].map((id) => ({ id, title: id, profileId: "", type: "markdown", state: "connected" }))));
    let first: Promise<boolean> | undefined, batch!: Promise<boolean>;
    act(() => {
      if (phase === "queued") first = result.current.closeTab("a");
      batch = result.current.closeTabs(["b"]);
    });
    expect(beforeCloseTab).toHaveBeenCalledTimes(1);
    act(() => result.current.setTabs((items) => items.map((tab) => tab.id === "b" ? { ...tab, pinned: true } : tab)));
    await act(async () => { approvals[0](true); await first; expect(await batch).toBe(true); });
    expect(result.current.tabs.find((tab) => tab.id === "b")?.pinned).toBe(true);
    expect(beforeCloseTab).toHaveBeenCalledTimes(1);
    expect(result.current.closingTabs).toBe(false);
    await act(async () => { await result.current.closeTab("b", true); });
    expect(result.current.tabs.some((tab) => tab.id === "b")).toBe(false);
  });

  it("stops a batch on cancellation, preserves pinned/new tabs and serializes confirmations", async () => {
    const approvals: { id: string; resolve: (value: boolean) => void }[] = [];
    const beforeCloseTab = vi.fn((tab) => new Promise<boolean>((resolve) => approvals.push({ id: tab.id, resolve })));
    const { result } = renderHook(() => useSessions({ profiles: [], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), beforeCloseTab }));
    act(() => result.current.setTabs(["a", "b", "c", "p"].map((id) => ({ id, title: id, profileId: "", type: "markdown", state: "connected", pinned: id === "p" }))));
    let batch!: Promise<boolean>;
    act(() => { batch = result.current.closeTabs(["a", "b", "c", "p"]); });
    expect(approvals.map((item) => item.id)).toEqual(["a"]);
    act(() => result.current.setTabs((items) => [...items, { id: "new", title: "new", profileId: "", type: "markdown", state: "connected" }]));
    await act(async () => { approvals[0].resolve(true); });
    await waitFor(() => expect(approvals.map((item) => item.id)).toEqual(["a", "b"]));
    await act(async () => { approvals[1].resolve(false); expect(await batch).toBe(false); });
    expect(result.current.tabs.map((tab) => tab.id)).toEqual(["b", "c", "p", "new"]);
    expect(result.current.closingTabs).toBe(false);
  });

  it("queues individual close requests instead of replacing the pending confirmation", async () => {
    const approvals: ((value: boolean) => void)[] = [];
    const beforeCloseTab = vi.fn(() => new Promise<boolean>((resolve) => approvals.push(resolve)));
    const { result } = renderHook(() => useSessions({ profiles: [], notify: vi.fn(), reload: vi.fn(async () => undefined), disposeTerminal: vi.fn(), beforeCloseTab }));
    act(() => result.current.setTabs(["a", "b"].map((id) => ({ id, title: id, profileId: "", type: "markdown", state: "connected" }))));
    let first!: Promise<boolean>, second!: Promise<boolean>;
    act(() => { first = result.current.closeTab("a"); second = result.current.closeTab("b"); });
    expect(beforeCloseTab).toHaveBeenCalledTimes(1);
    await act(async () => { approvals[0](false); expect(await first).toBe(false); });
    await waitFor(() => expect(approvals).toHaveLength(2));
    await act(async () => { approvals[1](true); expect(await second).toBe(true); });
    expect(result.current.tabs.map((tab) => tab.id)).toEqual(["a"]);
  });

  it("reports a cancelled close so the caller keeps a live tab in place", async () => {
    const profile = makeProfile("one");
    const beforeCloseTab = vi.fn(() => false);
    const { result } = renderHook(() => useSessions({
      profiles: [profile],
      notify: vi.fn(),
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "en",
      beforeCloseTab,
    }));
    act(() => {
      result.current.setTabs([{ id: "session-1", profileId: "one", title: "one", state: "connected" }]);
    });

    let closed: boolean | undefined;
    await act(async () => { closed = await result.current.closeTab("session-1"); });

    // The floating-window host undocks only on a real close; a cancelled
    // confirmation must not report success.
    expect(closed).toBe(false);
    expect(appMocks.disconnect).not.toHaveBeenCalled();
    expect(result.current.tabs.map((tab) => tab.id)).toEqual(["session-1"]);
  });

  it("reports a completed close", async () => {
    const profile = makeProfile("one");
    const { result } = renderHook(() => useSessions({
      profiles: [profile],
      notify: vi.fn(),
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "en",
    }));
    act(() => {
      result.current.setTabs([{ id: "session-1", profileId: "one", title: "one", state: "connected" }]);
    });

    let closed: boolean | undefined;
    await act(async () => { closed = await result.current.closeTab("session-1"); });

    expect(closed).toBe(true);
    expect(appMocks.disconnect).toHaveBeenCalledWith("session-1");
    expect(result.current.tabs).toHaveLength(0);
  });
});

describe("useSessions notifications", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => { values.clear(); },
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size; },
    });
    // Keep this describe self-contained: ListSessions() runs on mount and the
    // mock is shared across describes, so a filtered run (no sibling beforeEach)
    // would otherwise hand the hook `undefined`.
    appMocks.listSessions.mockReset();
    appMocks.listSessions.mockResolvedValue([]);
    appMocks.reconnect.mockReset();
    vi.mocked(ConnectLocal).mockReset();
  });

  // These notices used to be English string literals baked into the hook, so a
  // zh-CN session saw English. Asserting the localized text (and explicitly not
  // the English one) is what makes the wiring load-bearing: reverting the hook
  // to a literal fails here even though the English wording is unchanged.
  it("renders the already-connected notice in the requested locale", async () => {
    const notify = vi.fn();
    const profile = makeProfile("one");
    const { result } = renderHook(() => useSessions({
      profiles: [profile],
      notify,
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "zh-CN",
    }));

    act(() => {
      result.current.setTabs([{ id: "session-existing", profileId: profile.id, title: profile.name, state: "connected" }]);
    });
    await waitFor(() => expect(result.current.tabs[0]?.state).toBe("connected"));

    await act(async () => result.current.connectProfile(profile));

    expect(notify).toHaveBeenCalledWith(`${profile.name}：已连接`, "info");
    expect(notify).not.toHaveBeenCalledWith(`${profile.name}: already connected`, "info");
  });

  it("renders the local-terminal notice in the requested locale", async () => {
    const notify = vi.fn();
    vi.mocked(ConnectLocal).mockResolvedValue(new types.SessionInfo({ id: "local-1", profileId: "", name: "Local", state: "connected" }));
    const { result } = renderHook(() => useSessions({
      profiles: [],
      notify,
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "zh-CN",
    }));

    await act(async () => { await result.current.connectLocal(); });

    expect(notify).toHaveBeenCalledWith("正在打开本地终端…", "info");
  });

  it("renders the reconnect-failure notice in the requested locale", async () => {
    const notify = vi.fn();
    const profile = makeProfile("one");
    appMocks.reconnect.mockRejectedValue(new Error("kex failed"));
    const { result } = renderHook(() => useSessions({
      profiles: [profile],
      notify,
      reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(),
      restoreWorkspace: false,
      language: "zh-CN",
    }));

    act(() => {
      result.current.setTabs([{ id: "session-1", profileId: profile.id, title: profile.name, state: "disconnected" }]);
    });
    await waitFor(() => expect(result.current.tabs[0]?.state).toBe("disconnected"));

    await act(async () => { await result.current.reconnectTab(result.current.tabs[0]); });

    expect(notify).toHaveBeenCalledWith(`${profile.name}：重连失败：Error: kex failed`, "error");
  });
});
