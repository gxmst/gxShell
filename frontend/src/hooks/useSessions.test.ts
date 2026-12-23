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

  it("reconnects an expired detached session and retains its instance, window and workbench focus", async () => {
    const profile = makeProfile("one");
    const notify = vi.fn();
    const disposeTerminal = vi.fn();
    const { result } = renderHook(() => {
      const windows = useSessionWindows(notify);
      const sessions = useSessions({
        profiles: [profile], notify, reload: async () => undefined, disposeTerminal,
        restoreWorkspace: false, onSessionReplaced: windows.onSessionReplaced,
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

  it("keeps an attached command out of host restore, reconnect and closed history", async () => {
    vi.useFakeTimers();
    const profile = makeProfile("one");
    profile.autoReconnect = true;
    appMocks.disconnect.mockResolvedValue(undefined);
    const { result } = renderHook(() => useSessions({
      profiles: [profile], notify: vi.fn(), reload: vi.fn(async () => undefined),
      disposeTerminal: vi.fn(), restoreWorkspace: true,
    }));
    const child = new types.SessionInfo({ id: "exec-123", profileId: "one", name: "container", state: "connected" });
    await act(async () => result.current.attachExternalSession(child));
    expect(localStorage.getItem("gx:workspaceProfiles")).toBe("[]");
    act(() => appMocks.events.get("terminal:disconnected")?.({ ...child, state: "disconnected" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(result.current.tabs[0].state).toBe("disconnected");
    await act(async () => result.current.reconnectTab(result.current.tabs[0]));
    await act(async () => { await result.current.closeTab(child.id); });
    expect(result.current.closedTabCount).toBe(0);
    expect(appMocks.connect).not.toHaveBeenCalled();
    expect(appMocks.reconnect).not.toHaveBeenCalled();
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
  it("honors a close issued while the backend owned the reconnect", async () => {
    const { result } = renderSessions("one");
    await waitFor(() => expect(appMocks.events.has("terminal:cli-session-replaced")).toBe(true));

    act(() => {
      result.current.setTabs([{ id: "old-1", profileId: "one", title: "one", state: "connected" }]);
    });
    act(() => {
      appMocks.events.get("terminal:cli-session-recovering")?.({ sessionId: "old-1" });
    });
    await waitFor(() => expect(result.current.tabs[0]?.state).toBe("reconnecting"));

    await act(async () => { await result.current.closeTab("old-1"); });
    expect(result.current.tabs).toHaveLength(0);

    act(() => {
      appMocks.events.get("terminal:cli-session-replaced")?.({ oldSessionId: "old-1", session: replacement("one") });
    });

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
