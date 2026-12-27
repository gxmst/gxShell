import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeTerminal } from "./NativeTerminal";
import { NativeTerminalHost } from "./NativeTerminalHost";
import { types } from "../../../wailsjs/go/models";
import type { useTerminal } from "../../hooks/useTerminal";
import { analyzeTerminalPaste } from "../../utils/terminalPaste";

type EventCb = (payload?: unknown) => void;

const terminalMocks = vi.hoisted(() => ({
  options: vi.fn<(options: Parameters<typeof useTerminal>[4]) => void>(),
  restoreScreen: vi.fn((_id: string, _snapshot: unknown, onDone?: () => void) => onDone?.()),
  writeOutput: vi.fn(),
  disposeTerminal: vi.fn(),
  getDimensions: vi.fn(() => ({ cols: 100, rows: 30 })),
  adjustFontSize: vi.fn(),
  resetFontSize: vi.fn(),
  findNext: vi.fn(),
  findPrev: vi.fn(),
  focusTerminal: vi.fn(),
  revealWindow: vi.fn(() => Promise.resolve()),
  hosts: { current: {} },
  openWindow: vi.fn(() => Promise.resolve()),
  closeWindow: vi.fn(() => Promise.resolve()),
  openSessionPanel: vi.fn(() => Promise.resolve()),
  setEncoding: vi.fn(() => Promise.resolve()),
  events: new Map<string, Set<EventCb>>(),
}));

vi.mock("../../../wailsjs/go/app/App", () => ({
  DockTerminalWindow: vi.fn(() => Promise.resolve()),
  RevealWindow: terminalMocks.revealWindow,
  OpenTerminalWindow: terminalMocks.openWindow,
  CloseTerminalWindow: terminalMocks.closeWindow,
  OpenSessionPanel: terminalMocks.openSessionPanel,
  SetTerminalEncoding: terminalMocks.setEncoding,
  AcknowledgeTerminalOutput: vi.fn(() => Promise.resolve()),
  ReplayTerminalOutput: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn((event: string, cb: EventCb) => {
    const list = terminalMocks.events.get(event) || new Set<EventCb>();
    list.add(cb);
    terminalMocks.events.set(event, list);
    return () => { list.delete(cb); };
  }),
}));

vi.mock("../../hooks/useTerminal", () => ({
  useTerminal: (...args: Parameters<typeof useTerminal>) => ({
    options: terminalMocks.options(args[4]),
    runtimeReady: true,
    terminalHosts: terminalMocks.hosts,
    restoreScreen: terminalMocks.restoreScreen,
    writeOutput: terminalMocks.writeOutput,
    disposeTerminal: terminalMocks.disposeTerminal,
    getDimensions: terminalMocks.getDimensions,
    adjustFontSize: terminalMocks.adjustFontSize,
    resetFontSize: terminalMocks.resetFontSize,
    findNext: terminalMocks.findNext,
    findPrev: terminalMocks.findPrev,
    focusTerminal: terminalMocks.focusTerminal,
  }),
}));

class FakeBroadcastChannel {
  static last: FakeBroadcastChannel | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn();
  close = vi.fn();
  get client(): string {
    return this.postMessage.mock.calls.find(([data]) => data.kind === "ready")![0].client;
  }
  constructor() {
    FakeBroadcastChannel.last = this;
  }
}

describe("NativeTerminal handshake and toolbar controls", () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    terminalMocks.events.clear();
    FakeBroadcastChannel.last = null;
    (globalThis as unknown as { BroadcastChannel: typeof FakeBroadcastChannel }).BroadcastChannel = FakeBroadcastChannel;
  });

  afterEach(() => {
    vi.useRealTimers();
    (globalThis as unknown as { BroadcastChannel: typeof originalBroadcastChannel }).BroadcastChannel = originalBroadcastChannel;
  });

  it.each([false, true])("keeps the dock fallback until the current client restores the screen (restored = %s)", async (restored) => {
    const tab = { id: "session", title: "web", state: "connected", profileId: "server" };
    const settings = new types.AppSettings({ language: "en", terminal: {} });
    const onDock = vi.fn();
    const notify = vi.fn();
    const terminal = {
      mirrorTerminal: (_id, ready) => {
        ready({ cols: 100, rows: 30, screen: "prompt" });
        return vi.fn();
      },
    } as Pick<ReturnType<typeof useTerminal>, "mirrorTerminal">;
    render(<NativeTerminalHost tab={tab} terminal={terminal as ReturnType<typeof useTerminal>} settings={settings}
      onDock={onDock} onReconnect={vi.fn()} notify={notify} />);
    const port = FakeBroadcastChannel.last!;
    const send = (kind: string, client: string) => port.onmessage?.({ data: { kind, client } } as MessageEvent);
    await act(async () => {
      vi.advanceTimersByTime(1);
      send("ready", "previous");
      send("restored", "previous");
      send("ready", "current");
      send("restored", restored ? "current" : "previous");
      vi.advanceTimersByTime(20000);
    });
    expect(port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "screen", client: "current" }));
    expect(onDock).toHaveBeenCalledTimes(restored ? 0 : 1);
    expect(notify).toHaveBeenCalledTimes(restored ? 0 : 1);
    if (!restored) expect(onDock).toHaveBeenCalledWith(tab.id);
  });

  it.each([false, true])("invalidates a pending paste after a red tag change (originally red = %s)", (originallyRed) => {
    const tab = { id: "session", title: "web", state: "connected", profileId: "server" };
    const settings = new types.AppSettings({ language: "en", terminal: {} });
    const terminal = {
      mirrorTerminal: (_id, ready) => {
        ready({ cols: 100, rows: 30, screen: "" });
        return vi.fn();
      },
    } as Pick<ReturnType<typeof useTerminal>, "mirrorTerminal">;
    const host = (isProd: boolean) => (
      <NativeTerminalHost tab={tab} terminal={terminal as ReturnType<typeof useTerminal>} settings={settings}
        isProd={isProd} target="ops@web.test:2222" onDock={vi.fn()} onReconnect={vi.fn()} notify={vi.fn()} />
    );
    const { rerender } = render(host(true));
    const channel = FakeBroadcastChannel.last!;
    render(<NativeTerminal id={tab.id} />);
    channel.postMessage.mockImplementation(data => FakeBroadcastChannel.last?.onmessage?.({ data } as MessageEvent));
    act(() => channel.onmessage?.({ data: { kind: "ready", client: FakeBroadcastChannel.last!.client } } as MessageEvent));
    const options = () => terminalMocks.options.mock.lastCall![0]!;
    const newlineRisk = () => analyzeTerminalPaste("uptime\n", false, options().getSessionProdInfo?.(tab.id).isProd);
    expect(newlineRisk()?.reason).toBe("prod-exec");
    expect(screen.getByTitle("ops@web.test:2222").querySelector(".env-dot-red")).toBeInTheDocument();
    expect(options().getSessionProdInfo?.(tab.id).name).toBe("ops@web.test:2222");
    rerender(host(originallyRed));
    expect(Boolean(newlineRisk())).toBe(originallyRed);
    const text = "uptime\nuname";
    const commit = vi.fn();
    act(() => options().onPasteRequest?.({
      sessionId: tab.id, text, commit, risk: analyzeTerminalPaste(text, false, originallyRed)!,
      targetIds: [tab.id], prodTargetIds: originallyRed ? [tab.id] : [], broadcast: false, broadcastTargets: 1,
      isProdTarget: originallyRed,
    }));
    rerender(host(!originallyRed));
    expect(Boolean(newlineRisk())).toBe(!originallyRed);
    expect(!!document.querySelector(".tsb-target .env-dot-red")).toBe(!originallyRed);
    fireEvent.click(screen.getByRole("button", { name: /Paste anyway/i }));
    expect(commit).not.toHaveBeenCalled();
  });

  it("mirrors the numbered title and switches the detached session's encoding only after acknowledgement", async () => {
    const tab = { id: "session-2", title: "web", displayTitle: "web · 2", state: "connected", profileId: "server" };
    const settings = new types.AppSettings({ language: "en", terminal: { encoding: "auto" } });
    const terminal = {
      mirrorTerminal: (_id, ready) => {
        ready({ cols: 100, rows: 30, screen: "" });
        return vi.fn();
      },
    } as Pick<ReturnType<typeof useTerminal>, "mirrorTerminal">;
    const host = (encoding: string) => (
      <NativeTerminalHost tab={{ ...tab, encoding }} terminal={terminal as ReturnType<typeof useTerminal>} settings={settings}
        onDock={vi.fn()} onReconnect={vi.fn()} notify={vi.fn()} />
    );
    const { rerender } = render(host("gbk"));
    const channel = FakeBroadcastChannel.last!;
    render(<NativeTerminal id={tab.id} />);
    channel.postMessage.mockImplementation(data => FakeBroadcastChannel.last?.onmessage?.({ data } as MessageEvent));
    act(() => channel.onmessage?.({ data: { kind: "ready", client: FakeBroadcastChannel.last!.client } } as MessageEvent));
    expect(document.querySelector(".native-terminal-title")).toHaveTextContent("web · 2");
    const select = screen.getByRole("combobox", { name: "Character encoding (SSH)" });
    expect(select).toHaveValue("gbk");
    await act(async () => { fireEvent.change(select, { target: { value: "utf-8" } }); });
    expect(terminalMocks.setEncoding).toHaveBeenCalledWith("session-2", "utf-8");
    rerender(host("utf-8"));
    expect(select).toHaveValue("utf-8");
    terminalMocks.setEncoding.mockRejectedValueOnce(new Error("Closed terminal"));
    await act(async () => { fireEvent.change(select, { target: { value: "big5" } }); });
    expect(select).toHaveValue("utf-8");
    expect(screen.getByText(/Closed terminal/)).toBeInTheDocument();
  });

  it("shows restoring before handshake, then exposes zoom, SFTP/Monitor shortcuts, and reconnect on disconnect", async () => {
    const { container } = render(<NativeTerminal id="sess-1" />);

    // Advance past the 180 ms reveal fallback while no handshake payload arrives.
    act(() => {
      vi.advanceTimersByTime(250);
    });

    const footer = container.querySelector(".terminal-statusbar");
    expect(footer).toHaveAttribute("data-state", "restoring");
    expect(screen.getByText("Restoring")).toBeInTheDocument();
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();

    // Workbench delivers the screen snapshot.
    act(() => {
      FakeBroadcastChannel.last?.onmessage?.({
        data: {
          kind: "screen", client: FakeBroadcastChannel.last!.client,
          info: {
            title: "prod-api",
            state: "connected",
            settings: { themeName: "Dark", language: "en", terminal: {} },
          },
          snapshot: { cols: 100, rows: 30, screen: "" },
        },
      } as MessageEvent);
    });

    expect(footer).toHaveAttribute("data-state", "connected");
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("100×30")).toBeInTheDocument();
    expect(FakeBroadcastChannel.last?.postMessage).toHaveBeenCalledWith({ kind: "restored", client: FakeBroadcastChannel.last!.client });

    // Font zoom buttons and keyboard shortcuts work.
    fireEvent.click(screen.getByRole("button", { name: "Increase font size" }));
    fireEvent.click(screen.getByRole("button", { name: "Decrease font size" }));
    fireEvent.keyDown(container.firstElementChild!, { key: "0", ctrlKey: true });
    expect(terminalMocks.adjustFontSize).toHaveBeenNthCalledWith(1, 1);
    expect(terminalMocks.adjustFontSize).toHaveBeenNthCalledWith(2, -1);
    expect(terminalMocks.resetFontSize).toHaveBeenCalledTimes(1);

    // Quick SFTP and Monitor launchers forward to OpenSessionPanel.
    fireEvent.click(screen.getByRole("button", { name: "SFTP" }));
    fireEvent.click(screen.getByRole("button", { name: "Monitor" }));
    expect(terminalMocks.openSessionPanel).toHaveBeenCalledWith("sftp", "sess-1", "prod-api · SFTP");
    expect(terminalMocks.openSessionPanel).toHaveBeenCalledWith("monitor", "sess-1", "prod-api · Monitor");

    // Live disconnect event reveals the Reconnect button.
    act(() => {
      for (const cb of terminalMocks.events.get("terminal:disconnected") || []) {
        cb({ id: "sess-1", state: "disconnected" });
      }
    });
    const reconnectBtn = screen.getByRole("button", { name: "Reconnect" });
    await act(async () => {
      fireEvent.click(reconnectBtn);
    });
    expect(FakeBroadcastChannel.last?.postMessage).toHaveBeenCalledWith({ kind: "reconnect" });
    expect(reconnectBtn).toBeDisabled();
    expect(screen.getByRole("button", { name: "SFTP" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Monitor" })).toBeDisabled();
    act(() => {
      FakeBroadcastChannel.last?.onmessage?.({ data: { kind: "reconnect-finished" } } as MessageEvent);
    });
    expect(reconnectBtn).toBeEnabled();
  });

  it("delegates one reconnect to the workbench, then replaces the window and binds shortcuts to the new ID", async () => {
    const oldTab = { id: "sess-1", title: "db", profileId: "profile", state: "disconnected" };
    const settings = new types.AppSettings({ language: "en", themeName: "Light", terminal: {} });
    const onReconnect = vi.fn(async () => undefined);
    const onDock = vi.fn();
    const terminal = { mirrorTerminal: vi.fn() } as unknown as ReturnType<typeof useTerminal>;
    const host = (tab: typeof oldTab) => (
      <NativeTerminalHost key={tab.id} tab={tab} terminal={terminal} settings={settings}
        onDock={onDock} onReconnect={onReconnect} notify={vi.fn()} />
    );
    const { rerender } = render(host(oldTab));
    await act(async () => { vi.advanceTimersByTime(1); });
    const oldChannel = FakeBroadcastChannel.last!;
    await act(async () => {
      oldChannel.onmessage?.({ data: { kind: "reconnect" } } as MessageEvent);
      oldChannel.onmessage?.({ data: { kind: "reconnect" } } as MessageEvent);
    });
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onReconnect).toHaveBeenCalledWith(oldTab);
    const nextTab = { ...oldTab, id: "sess-2", state: "connected" };
    rerender(host(nextTab));
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(oldChannel.close).toHaveBeenCalled();
    expect(terminalMocks.closeWindow).toHaveBeenCalledWith("sess-1");
    expect(terminalMocks.openWindow).toHaveBeenLastCalledWith("sess-2", "db");
    act(() => {
      for (const cb of terminalMocks.events.get("terminal:window-closed") || []) cb(oldTab.id);
    });
    expect(onDock).not.toHaveBeenCalled();

    render(<NativeTerminal id={nextTab.id} />);
    act(() => {
      FakeBroadcastChannel.last?.onmessage?.({ data: {
        kind: "screen", client: FakeBroadcastChannel.last!.client, info: { ...nextTab, settings }, snapshot: { cols: 100, rows: 30, screen: "" },
      } } as MessageEvent);
      for (const cb of terminalMocks.events.get("terminal:disconnected") || []) {
        cb({ id: oldTab.id, state: "disconnected" });
      }
    });
    fireEvent.click(screen.getByRole("button", { name: "SFTP" }));
    fireEvent.click(screen.getByRole("button", { name: "Monitor" }));
    expect(terminalMocks.openSessionPanel.mock.calls).toEqual([
      ["sftp", "sess-2", "db · SFTP"], ["monitor", "sess-2", "db · Monitor"],
    ]);
  });

  it("streams direct terminal:data events while deduplicating chunks already inside snapshot.seq", () => {
    render(<NativeTerminal id="sess-1" />);

    // Direct backend data arrives before the snapshot completes: seq 4 and 5
    // will already be baked into snapshot (seq=5), while seq 6 must replay.
    act(() => {
      for (const cb of terminalMocks.events.get("terminal:data") || []) {
        cb({ sessionId: "sess-1", data: "old-4", seq: 4 });
        cb({ sessionId: "sess-1", data: "old-5", seq: 5 });
        cb({ sessionId: "sess-1", data: "fresh-6", seq: 6 });
        cb({ sessionId: "other-sess", data: "ignored", seq: 7 });
      }
    });
    expect(terminalMocks.writeOutput).not.toHaveBeenCalled();

    act(() => {
      FakeBroadcastChannel.last?.onmessage?.({
        data: {
          kind: "screen", client: FakeBroadcastChannel.last!.client,
          info: {
            title: "prod-api",
            state: "connected",
            settings: { themeName: "Dark", language: "en", terminal: {} },
          },
          snapshot: { cols: 100, rows: 30, screen: "snapshot-body", seq: 5 },
        },
      } as MessageEvent);
    });

    expect(terminalMocks.writeOutput).toHaveBeenCalledTimes(1);
    expect(terminalMocks.writeOutput).toHaveBeenCalledWith("sess-1", "fresh-6", 6, undefined);

    // Subsequent live direct chunks write immediately without BroadcastChannel.
    act(() => {
      for (const cb of terminalMocks.events.get("terminal:data") || []) {
        cb({ sessionId: "sess-1", data: "stale-5", seq: 5 });
        cb({ sessionId: "sess-1", data: "live-7", seq: 7 });
      }
    });

    expect(terminalMocks.writeOutput).toHaveBeenCalledTimes(2);
    expect(terminalMocks.writeOutput).toHaveBeenLastCalledWith("sess-1", "live-7", 7, undefined);
  });
});
