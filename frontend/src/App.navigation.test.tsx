import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { NativeTerminalHost } from "./components/NativeTerminal/NativeTerminalHost";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

type Handler = (payload: unknown) => void;
const events = vi.hoisted(() => new Map<string, Set<Handler>>());
const openWindow = vi.hoisted(() => vi.fn());
const disconnect = vi.hoisted(() => vi.fn());
const writeOutput = vi.hoisted(() => vi.fn());
const send = vi.hoisted(() => vi.fn());
const getCurrentDirectory = vi.hoisted(() => vi.fn());
const clearAudit = vi.hoisted(() => vi.fn());
const listAudit = vi.hoisted(() => vi.fn());
const listSessions = vi.hoisted(() => vi.fn());
const readLog = vi.hoisted(() => vi.fn());
const attachDetached = vi.hoisted(() => vi.fn());
const edit = vi.hoisted(() => ({ host: "A.test", color: "", endpointId: "A" }));
const audit = { id: "audit-b", sessionId: "B", operation: "check", source: "gui", outcome: "success" };

vi.mock("../wailsjs/runtime/runtime", () => ({
  EventsOn: (name: string, handler: Handler) => {
    const listeners = events.get(name) ?? new Set<Handler>();
    listeners.add(handler);
    events.set(name, listeners);
    return () => { listeners.delete(handler); };
  },
}));

vi.mock("@wailsio/runtime", () => {
  const ids = ["A", "B", "C"];
  const methods: Record<string, (...args: unknown[]) => unknown> = {
    ListSessions: listSessions.mockImplementation(() => ids.map(id => ({ id, name: id, profileId: id, state: "connected", endpointId: id, username: "user", host: id + ".test", port: 22, generation: 1 }))),
    ListProfiles: () => ids.map(id => ({ id, name: id, host: id + ".test", username: "user", port: 22, endpointId: id, ...(id === "A" ? edit : {}) })),
    ListCommands: () => [],
    ListChangeAudit: listAudit,
    ReadLogFile: readLog,
    ClearChangeAudit: clearAudit,
    SendCommandToTerminal: send,
    SendCommandToTerminalAt: send,
    GetSettings: () => ({ language: "en", terminal: { alertKeywords: "warning" }, confirmOnDisconnect: false, restoreWorkspace: false }),
    GetAppInfo: () => ({}),
    GetTransferSnapshot: () => ({}),
    OpenTerminalWindow: openWindow,
    Disconnect: disconnect,
  };
  return { Call: { ByName: async (name: string, ...args: unknown[]) => methods[name.split(".").pop()!]?.(...args) } };
});
type Run = (command: { command: string; name: string }, sessionId?: string) => void;
vi.mock("./components/Sidebar/Sidebar", () => ({
  Sidebar: (props: { onRunCommand: Run; onRunCommandInSession: Run; onRunCommandAll: Run; onOpenLog: (name: string) => void; onPlayRecording: (name: string) => void }) => <>
    <button onClick={() => props.onOpenLog("app.log")}>View log</button>
    <button onClick={() => props.onPlayRecording("session.cast")}>Play recording</button>
    <button onClick={() => props.onRunCommand({ name: "context", command: "echo {{user}}@{{host}}:{{port}}" })}>Context</button>
    <button onClick={() => props.onRunCommandInSession({ name: "variables", command: "echo {{host}} {{period:24h}}" }, "A")}>Variables</button>
    <button onClick={() => props.onRunCommandInSession({ name: "directory", command: "echo {{CWD:/tmp}} {{period:24h}}" }, "A")}>Directory</button>
    <button onClick={() => props.onRunCommandAll({ name: "directories", command: "echo {{cwd}}\necho done" })}>Batch directories</button>
    <button onClick={() => props.onRunCommandAll({ name: "batch", command: "echo first\necho second" })}>Batch</button>
  </>,
}));
vi.mock("./components/MarkdownViewer/DiffModal", () => ({ DiffModal: () => null }));
vi.mock("./components/CastPlayer/CastPlayer", () => ({ CastPlayer: () => <div>Playback</div> }));
vi.mock("./components/NativeTerminal/NativeTerminalHost", () => ({
  NativeTerminalHost: ({ target, isProd, tab, onDock }: ComponentProps<typeof NativeTerminalHost>) =>
    <button data-testid="detached" data-prod={isProd} onClick={() => onDock(tab.id)}>{target}</button>,
}));
vi.mock("./hooks/useTerminal", async () => {
  const { useEffect } = await import("react");
  const terminal = {
    terminalHosts: { current: {} as Record<string, HTMLElement> }, writeOutput, commandToken: () => "a".repeat(32), disposeTerminal: vi.fn(),
    focusTerminal: vi.fn(), refitTerminal: vi.fn(), getCurrentDirectory,
  };
  return { useTerminal: (_id: string, _active: boolean, settings: unknown, _notify: unknown, { detachedIds }: { detachedIds: string[] }) => {
    const ready = !!settings;
    useEffect(() => {
      if (!ready) return;
      for (const id of detachedIds) if (terminal.terminalHosts.current[id]) attachDetached(id);
    }, [detachedIds, ready]);
    return terminal;
  } };
});

function emit(name: string, payload: unknown) {
  act(() => {
    for (const handler of events.get(name) || []) handler(payload);
  });
}

function visibleTerminal() {
  return document.querySelector<HTMLElement>(".terminal-stage .terminal-host:not(.terminal-hidden)")?.dataset.tabId;
}

beforeEach(() => {
  getCurrentDirectory.mockReset();
  Object.assign(edit, { host: "A.test", color: "", endpointId: "A" });
  listAudit.mockResolvedValue([]);
  readLog.mockResolvedValue("Log text");
  const storage = new Map([["gx:floatingTabIds", '["B"]']]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  events.clear();
});

it("retains detached window ownership when CLI events precede the initial session list", async () => {
  let finish!: () => void;
  const detached = { id: "B", profileId: "B", name: "B", state: "connected", endpointId: "B" };
  listSessions.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([detached]); }));
  render(<App />);
  emit("terminal:cli-session", { id: "C", profileId: "C", name: "C", state: "connected", endpointId: "C" });
  await waitFor(() => expect(visibleTerminal()).toBe("C"));
  expect(attachDetached).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(attachDetached).toHaveBeenCalledWith("B");
  expect(localStorage.getItem("gx:floatingTabIds")).toBe('["B"]');
  expect(document.querySelector('.tab[data-tab-id="B"]')).toBeNull();
  fireEvent.keyDown(document.body, { key: "w", ctrlKey: true, shiftKey: true });
  await waitFor(() => expect(visibleTerminal()).toBeUndefined());
  fireEvent.keyDown(document.body, { key: "w", ctrlKey: true, shiftKey: true });
  expect(disconnect.mock.calls).toEqual([["C"]]);
});

it("shows the actual red host after a profile edit and docks it without disconnecting", async () => {
  localStorage.setItem("gx:floatingTabIds", '["A"]');
  render(<App />);
  const detached = await screen.findByTestId("detached");
  expect(visibleTerminal()).toBe("B");
  expect(detached).toHaveTextContent("user@A.test");
  expect(detached).toHaveAttribute("data-prod", "false");
  edit.color = "red";
  emit("profiles:changed", undefined);
  await waitFor(() => expect(detached).toHaveAttribute("data-prod", "true"));
  Object.assign(edit, { host: "other.test", color: "", endpointId: "other" });
  emit("profiles:changed", undefined);
  await waitFor(() => expect(detached).toHaveTextContent("Profile changed, connected to user@A.test"));
  expect(detached).toHaveAttribute("data-prod", "true");
  fireEvent.click(detached);
  expect(visibleTerminal()).toBe("A");
  expect(document.querySelector(".tsb-target")).toHaveTextContent("Profile changed, connected to user@A.test");
  expect(document.querySelector(".tsb-target .env-dot-red")).toBeInTheDocument();
  expect(disconnect).not.toHaveBeenCalled();
});

describe("workbench navigation", () => {
  let resolveAudit: (items: typeof audit[]) => void;
  beforeEach(async () => {
    listAudit.mockImplementation(() => new Promise<typeof audit[]>(resolve => { resolveAudit = resolve; }));
    render(<App />);
    await waitFor(() => expect(visibleTerminal()).toBe("A"));
    expect(document.querySelector('.tab[data-tab-id="B"]')).toBeNull();
  });

  it.each([["View log", "Log text"], ["Play recording", "Playback"]])("protects covered tabs from close actions during %s", async (button, content) => {
    fireEvent.click(screen.getByText(button));
    await screen.findByText(content);
    fireEvent.keyDown(document.body, { key: "w", ctrlKey: true, shiftKey: true });
    fireEvent.click(screen.getByText("Context"));
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    const search = screen.getByRole("combobox", { name: "Search" });
    fireEvent.change(search, { target: { value: "Close active tab" } });
    expect(screen.queryByRole("option", { name: /Close active tab/i })).toBeNull();
    fireEvent.change(search, { target: { value: "@C" } });
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(screen.queryByText(content)).toBeNull());
    expect(visibleTerminal()).toBe("C");
    expect(send).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "w", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(disconnect.mock.calls).toEqual([["C"]]));
  });

  it("ignores a log read that finishes after changing tabs", async () => {
    let finish!: (text: string) => void;
    readLog.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByText("View log"));
    fireEvent.keyDown(document.body, { key: "Tab", ctrlKey: true });
    await waitFor(() => expect(visibleTerminal()).toBe("C"));
    await act(async () => finish("Late log"));
    expect(screen.queryByText("Late log")).toBeNull();
    expect(visibleTerminal()).toBe("C");
  });

  it.each(["audit", "alert", "result", "search"])("focuses the detached session from %s while close still acts on the visible tab", async (source) => {
    if (source === "audit") {
      await act(async () => resolveAudit([audit]));
      fireEvent.click(document.querySelector(".activity-center-trigger")!);
      fireEvent.click(screen.getByRole("tab", { name: /Audit/ }));
      await waitFor(() => expect(document.querySelector(".audit-item")).toBeInTheDocument());
      fireEvent.click(document.querySelector(".audit-item")!);
    } else if (source === "alert") {
      emit("terminal:data", { sessionId: "B", data: "warning" });
      fireEvent.click(document.querySelector(".activity-center-trigger")!);
      fireEvent.click(screen.getByRole("button", { name: "Switch to tab" }));
    } else if (source === "result") {
      emit("terminal:automation", { sessionId: "B", source: "ai", activityId: "tool", phase: "failed", command: "uptime" });
      fireEvent.click(document.querySelector(".exec-target-fail")!);
    } else {
      fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
      fireEvent.click(screen.getByTitle("Focus detached terminal"));
    }
    expect(openWindow).toHaveBeenCalledWith("B", "B");
    expect(visibleTerminal()).toBe("A");
    fireEvent.keyDown(document.body, { key: "w", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(visibleTerminal()).toBe("C"));
    expect(disconnect.mock.calls).toEqual([["A"]]);
  });

  it("keeps directory text literal and rejects a changed directory during confirmation", async () => {
    getCurrentDirectory.mockReturnValue({ path: "/old/{{period}}/<name>" });
    fireEvent.click(screen.getByText("Directory"));
    expect(screen.getByText("echo /old/{{period}}/<name> 24h")).toBeInTheDocument();
    getCurrentDirectory.mockReturnValue({ path: "/next" });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByText(/working directory changed/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Directory"));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith("A", "echo /next 24h", expect.anything()));
  });

  it("skips subsequent batch lines only on the terminal whose directory changed", async () => {
    getCurrentDirectory.mockImplementation(id => ({ path: "/" + id }));
    fireEvent.click(screen.getByText("Batch directories"));
    fireEvent.click(screen.getByRole("button", { name: "Lines" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("A", "echo /A", expect.anything()));
    getCurrentDirectory.mockImplementation(id => ({ path: id === "A" ? "/new" : "/" + id }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("C", "echo done", expect.anything()));
    expect(send).not.toHaveBeenCalledWith("A", "echo done", expect.anything());
  });

  it("renders and sends the original host and rejects a pending template after a destination edit", async () => {
    fireEvent.click(screen.getByText("Variables"));
    Object.assign(edit, { host: "changed.test", endpointId: "next" });
    emit("profiles:changed", undefined);
    await waitFor(() => expect(document.querySelector(".tsb-target")).toHaveTextContent("Profile changed, connected to user@A.test"));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Context"));
    const target = { endpointId: "A", generation: 1, profileEndpointId: "next", production: false };
    await waitFor(() => expect(send.mock.calls).toEqual([["A", "echo user@A.test:22", target]]));
    fireEvent.click(screen.getByText("Variables"));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(send).toHaveBeenLastCalledWith("A", "echo A.test 24h", target));
  });

  it("revokes broadcast production consent on a route change and sends each selected snapshot for a final check", async () => {
    fireEvent.click(screen.getByTitle("Terminal tools"));
    fireEvent.click(screen.getByTitle("Broadcast input to all terminals"));
    edit.color = "red";
    emit("profiles:changed", undefined);
    const include = "Include red production hosts in broadcast";
    fireEvent.click(await screen.findByTitle(include));
    expect(screen.getByPlaceholderText(/Send command to 2 connected/)).toBeInTheDocument();
    Object.assign(edit, { host: "changed.test", color: "", endpointId: "next" });
    emit("profiles:changed", undefined);
    const input = await screen.findByPlaceholderText(/Send command to 1 connected/);
    fireEvent.change(input, { target: { value: "uptime" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const current = { endpointId: "C", generation: 1, profileEndpointId: "C", production: false };
    await waitFor(() => expect(send.mock.calls).toEqual([["C", "uptime", current]]));
    fireEvent.click(screen.getByTitle(include));
    send.mockRejectedValueOnce(new Error("GX_COMMAND_TARGET_CHANGED"));
    fireEvent.change(input, { target: { value: "pwd" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(document.querySelector(".exec-target-fail")).toHaveTextContent("A"));
    expect(send.mock.calls.slice(1)).toEqual([
      ["A", "pwd", { endpointId: "A", generation: 1, profileEndpointId: "next", production: true }],
      ["C", "pwd", current],
    ]);
  });

  it("stops sending later lines to a host reclassified as production during a batch", async () => {
    fireEvent.click(screen.getByText("Batch"));
    fireEvent.click(screen.getByRole("button", { name: "Lines" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("A", "echo first", expect.objectContaining({ production: false })));
    edit.color = "red";
    emit("profiles:changed", undefined);
    await waitFor(() => expect(send).toHaveBeenCalledWith("C", "echo second", expect.anything()));
    expect(send).not.toHaveBeenCalledWith("A", "echo second", expect.anything());
  });

  it("merges a late audit snapshot with live actions and preserves events received while clearing", async () => {
    const next = { ...audit, id: "new", operation: "next" };
    emit("audit:recorded", next);
    await act(async () => resolveAudit([next, audit]));
    fireEvent.click(document.querySelector(".activity-center-trigger")!);
    fireEvent.click(screen.getByRole("tab", { name: /Audit/ }));
    const operations = () => Array.from(document.querySelectorAll(".audit-item-op"), el => el.textContent);
    expect(operations()).toEqual(["next", "check"]);
    const clear = screen.getByRole("button", { name: "Clear audit log" });
    clearAudit.mockRejectedValueOnce(new Error("disk busy"));
    await act(async () => { fireEvent.click(clear); });
    expect(operations()).toEqual(["next", "check"]);
    let done!: () => void;
    clearAudit.mockImplementationOnce(() => new Promise<void>(resolve => { done = resolve; }));
    fireEvent.click(clear);
    emit("audit:recorded", { ...audit, id: "last", operation: "last" });
    await act(async () => done());
    expect(operations()).toEqual(["last"]);
  });

  it("keeps the current terminal and explains a stale notification", async () => {
    emit("terminal:data", { sessionId: "C", data: "warning" });
    fireEvent.click(document.querySelector('.tab[data-tab-id="C"] .tab-close')!);
    await waitFor(() => expect(document.querySelector('.tab[data-tab-id="C"]')).toBeNull());
    fireEvent.click(document.querySelector(".activity-center-trigger")!);
    fireEvent.click(screen.getByRole("button", { name: "Switch to tab" }));
    expect(visibleTerminal()).toBe("A");
    expect(screen.getAllByText("This tab has been closed.").length).toBeGreaterThan(0);
  });

  it.each(["execute_command", "host_inspection"])("counts a late %s result in the original batch without replaying it after reconnect", (tool) => {
    const session = { id: "prior", profileId: "db", state: "connected", runtimeId: "profile:db", generation: 1, name: "old-db" };
    emit("terminal:cli-session", session);
    const batch = { sessionId: session.id, runtimeId: session.runtimeId, generation: 1, source: "ai", tool,
      batchId: "run", batchSize: tool === "execute_command" ? 2 : undefined };
    emit("terminal:automation", { ...batch, activityId: "disk", phase: "started", command: "df -h" });
    emit("terminal:automation", { ...batch, activityId: "time", phase: "completed", command: "uptime" });
    emit("terminal:cli-session-replaced", { oldSessionId: session.id, session: { ...session, id: "next", generation: 2, name: "new-db" } });
    writeOutput.mockClear();
    emit("terminal:automation", { ...batch, batchId: "unrelated", activityId: "other", phase: "failed", command: "date" });
    expect(document.querySelector(".exec-result-cmd")).toHaveTextContent("uptime");
    emit("terminal:automation", { ...batch, activityId: "disk", phase: "failed", exitCode: 1, output: "late" });
    expect(document.querySelector(".exec-result-title")).toHaveTextContent("1 succeeded · 1 failed");
    expect(writeOutput).not.toHaveBeenCalled();
    expect(document.querySelector('.tab[data-tab-id="next"] .automation-badge')).toBeNull();
    fireEvent.click(screen.getByTitle("old-db · df -h · exit 1"));
    expect(visibleTerminal()).toBe("A");
    expect(screen.getByText("This tab has been closed.")).toBeInTheDocument();
  });

  it.each([true, false])("reopens a mixed batch at its failed command from the notification center, failure first = %s", (failureFirst) => {
    const batch = { source: "ai", sessionId: "C", tool: "execute_command", batchId: "tools", batchSize: 2 };
    const start = { ...batch, activityId: "check", phase: "started", command: "df -h" };
    emit("terminal:automation", start);
    emit("terminal:automation", { ...batch, activityId: "time", phase: "started", command: "uptime" });
    const failed = { ...batch, activityId: "check", phase: "failed", exitCode: 1 };
    const success = { ...batch, activityId: "time", phase: "completed" };
    emit("terminal:automation", failureFirst ? failed : success);
    const other = { source: "ai", sessionId: "B", batchId: "another", batchSize: 2 };
    emit("terminal:automation", { ...other, activityId: "declined", phase: "cancelled", command: "date" });
    emit("terminal:automation", failureFirst ? success : failed);
    emit("terminal:automation", start);
    expect(document.querySelector('.tab[data-tab-id="C"] .automation-failed')).toBeInTheDocument();
    fireEvent.click(document.querySelector(".exec-target-ok")!);
    expect(document.querySelector(".exec-result-cmd")).toHaveTextContent("uptime");
    fireEvent.click(document.querySelector('.tab[data-tab-id="A"] .tab-main')!);
    expect(visibleTerminal()).toBe("A");
    emit("terminal:automation", { ...other, activityId: "unknown", phase: "unverified", command: "uname" });
    emit("terminal:automation", success);
    expect(document.querySelector(".exec-result-title")).toHaveTextContent("1 unverified · 1 cancelled");
    fireEvent.click(document.querySelector(".activity-center-trigger")!);
    expect(document.querySelectorAll(".activity-item")).toHaveLength(2);
    expect(document.querySelector(".activity-item-warning")).toHaveTextContent("1 unverified · 1 cancelled");
    expect(document.querySelector(".activity-item-warning .activity-item-text")).toHaveTextContent("uname");
    const failure = document.querySelector(".activity-item-error")!;
    expect(failure).toHaveTextContent("2 commands · 1 succeeded · 1 failed");
    expect(failure).toHaveTextContent("df -h");
    expect(failure).toHaveTextContent("exit 1");
    fireEvent.click(failure.querySelector(".activity-action")!);
    expect(visibleTerminal()).toBe("C");
    expect(document.querySelector(".exec-result-cmd")).toHaveTextContent("df -h");
    expect(document.querySelectorAll(".exec-target-pill")).toHaveLength(2);
  });
});
