import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { types } from "../../wailsjs/go/models";
import { useTerminal } from "./useTerminal";

const mocks = vi.hoisted(() => ({
  write: vi.fn().mockResolvedValue(undefined),
  instances: [] as Array<{
    key: (event: KeyboardEvent) => boolean;
    input: (value: string, wasUserInput?: boolean) => void;
    write: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    displayWrites: ReturnType<typeof vi.fn>;
    options: Record<string, unknown>;
    buffer: { active: { type: string } };
  }>,
}));

vi.mock("../../wailsjs/go/app/App", () => ({
  WriteToTerminal: mocks.write,
  ResizeTerminal: vi.fn().mockResolvedValue(undefined),
  LogCommand: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@xterm/xterm", () => ({ Terminal: class {
  options: Record<string, unknown>;
  write = vi.fn();
  displayWrites = vi.fn();
  element = document.createElement("div");
  unicode = { activeVersion: "6" };
  parser = { registerOscHandler: vi.fn() };
  buffer = { active: { type: "normal", length: 0 } };
  key = (_event: KeyboardEvent) => true;
  data = (_value: string) => {};
  userInput = () => {};
  _core = { coreService: { onUserInput: (callback: () => void) => { this.userInput = callback; } } };
  constructor(options: Record<string, unknown>) {
    this.options = new Proxy({ ...options }, { set: (target, key, value) => {
      this.displayWrites(key, value);
      return Reflect.set(target, key, value);
    } });
    mocks.instances.push(this);
  }
  loadAddon() {}
  open(host: HTMLElement) { host.append(this.element); }
  onScroll() {}
  onData(callback: (data: string) => void) { this.data = callback; }
  attachCustomKeyEventHandler(callback: (event: KeyboardEvent) => boolean) { this.key = callback; }
  input(value: string, wasUserInput = true) {
    if (wasUserInput) this.userInput();
    this.data(value);
  }
  focus = vi.fn();
  dispose() {}
} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} dispose() {} } }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: class { onDidChangeResults() {} dispose() {} } }));
vi.mock("@xterm/addon-unicode11", () => ({ Unicode11Addon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));

afterEach(() => { vi.useRealTimers(); mocks.instances.length = 0; mocks.write.mockClear(); });

describe("terminal keyboard routing", () => {
  it("attaches only the current tab and preserves early output while loading xterm", async () => {
    const settings = new types.AppSettings({ themeName: "Light", highlightLevel: "off", terminal: { fontSize: 14 } });
    const { result, rerender } = renderHook((id: string) => useTerminal(id, !!id, settings, vi.fn()), { initialProps: "" });
    const first = document.createElement("div");
    const second = document.createElement("div");
    result.current.terminalHosts.current = { a: first, b: second };
    const { writeOutput, restoreScreen } = result.current;
    expect(result.current.runtimeReady).toBe(false);
    rerender("a");
    writeOutput("a", "first");
    rerender("b");
    writeOutput("b", "second", 1, 6);
    writeOutput("b", "second", 1, 6);
    expect(mocks.instances).toHaveLength(0);
    await act(async () => vi.dynamicImportSettled());
    expect(first).toBeEmptyDOMElement();
    expect(second).not.toBeEmptyDOMElement();
    expect(result.current.writeOutput).toBe(writeOutput);
    expect(result.current.runtimeReady).toBe(true);
    expect(result.current.restoreScreen).toBe(restoreScreen);
    expect(mocks.instances[0].focus).toHaveBeenCalledOnce();
    expect(mocks.instances[0].write).toHaveBeenCalledWith("second", expect.any(Function));
    rerender("a");
    expect(mocks.instances[1].write).toHaveBeenCalledWith("first", expect.any(Function));
    act(() => { result.current.disposeTerminal("a"); result.current.disposeTerminal("b"); });
  });

  it("keeps keyboard input in a filter focused while the first terminal loads", async () => {
    const settings = new types.AppSettings({ themeName: "Light", highlightLevel: "off", terminal: { fontSize: 14 } });
    const filter = render(<input />).getByRole("textbox");
    const { result, rerender } = renderHook((id: string) => useTerminal(id, !!id, settings, vi.fn()), { initialProps: "" });
    result.current.terminalHosts.current.a = document.createElement("div");
    rerender("a");
    filter.focus();
    await act(async () => vi.dynamicImportSettled());
    expect(mocks.instances[0].focus).not.toHaveBeenCalled();
    expect(filter).toHaveFocus();
    act(() => result.current.disposeTerminal("a"));
  });

  it("checks all broadcast destinations before treating a paste as editor input", async () => {
    vi.useFakeTimers();
    const settings = new types.AppSettings({ themeName: "Light", highlightLevel: "off", terminal: { fontSize: 14 } });
    const broadcastRef = { current: { enabled: true, targets: ["a", "b"] } };
    const onPasteRequest = vi.fn();
    const { result, rerender } = renderHook((id: string) => useTerminal(id, !!id, settings, vi.fn(), {
      broadcastRef, onPasteRequest, getSessionProdInfo: target => ({ isProd: target === "b" }),
    }), { initialProps: "" });
    const host = document.createElement("div");
    result.current.terminalHosts.current.a = host;
    result.current.terminalHosts.current.b = document.createElement("div");
    rerender("b");
    await act(async () => vi.dynamicImportSettled());
    rerender("a");
    const [other, source] = mocks.instances;
    source.buffer.active.type = "alternate";
    const paste = () => fireEvent.paste(host.firstElementChild!, { clipboardData: { getData: () => "uptime\n" } });
    expect(paste()).toBe(false);
    expect(onPasteRequest.mock.calls[0][0]).toMatchObject({ prodTargetIds: ["b"], risk: { reason: "prod-exec" } });
    other.buffer.active.type = "alternate";
    expect(paste()).toBe(true);
    expect(onPasteRequest).toHaveBeenCalledTimes(1);
    act(() => { result.current.disposeTerminal("b"); result.current.disposeTerminal("a"); });
  });

  it("intercepts the same newline after a broadcast target turns red and captures the exact red targets", async () => {
    vi.useFakeTimers();
    const settings = new types.AppSettings({ themeName: "Light", highlightLevel: "off", terminal: { fontSize: 14 } });
    const broadcastRef = { current: { enabled: true, targets: ["a", "b", "c"] } };
    const onPasteRequest = vi.fn();
    const { result, rerender } = renderHook(({ active, red }: { active: boolean; red: string[] }) =>
      useTerminal("a", active, settings, vi.fn(), {
        broadcastRef, onPasteRequest, getSessionProdInfo: id => ({ isProd: red.includes(id) }),
      }), { initialProps: { active: false, red: [] as string[] } });
    const host = document.createElement("div");
    result.current.terminalHosts.current.a = host;
    rerender({ active: true, red: [] });
    await act(async () => vi.dynamicImportSettled());
    const paste = () => fireEvent.paste(host.firstElementChild!, { clipboardData: { getData: () => "uptime\r\n" } });
    expect(paste()).toBe(true);
    expect(onPasteRequest).not.toHaveBeenCalled();
    rerender({ active: true, red: ["b"] });
    expect(paste()).toBe(false);
    expect(onPasteRequest.mock.calls[0][0]).toMatchObject({
      targetIds: ["a", "b", "c"], prodTargetIds: ["b"], risk: { reason: "prod-exec" },
    });
    rerender({ active: true, red: ["a", "b"] });
    expect(paste()).toBe(false);
    expect(onPasteRequest.mock.calls[1][0].prodTargetIds).toEqual(["a", "b"]);
    expect(mocks.write).not.toHaveBeenCalled();
    act(() => result.current.disposeTerminal("a"));
  });

  it("does not rebuild unchanged terminals when the tab preferences map is recreated", async () => {
    vi.useFakeTimers();
    const settings = new types.AppSettings({ themeName: "Light", highlightLevel: "off", terminal: { themeName: "Light", fontFamily: "monospace", fontSize: 14, lineHeight: 1.25, scrollbackLines: 5000 } });
    let overrides = { a: settings.terminal, b: new types.TerminalSettings({ ...settings.terminal, fontSize: 18 }) };
    const frames = vi.spyOn(window, "requestAnimationFrame");
    const { result, rerender, unmount } = renderHook(({ active, id }) => useTerminal(id, active, settings, vi.fn(), { terminalOverrides: overrides }), { initialProps: { active: false, id: "a" } });
    result.current.terminalHosts.current.a = document.createElement("div");
    result.current.terminalHosts.current.b = document.createElement("div");
    rerender({ active: true, id: "a" });
    await act(async () => vi.dynamicImportSettled());
    rerender({ active: true, id: "b" });
    overrides = { ...overrides };
    rerender({ active: true, id: "b" });
    act(() => vi.advanceTimersByTime(500));
    const [first, second] = mocks.instances;
    first.displayWrites.mockClear();
    second.displayWrites.mockClear();
    frames.mockClear();
    overrides = { a: new types.TerminalSettings(overrides.a), b: new types.TerminalSettings(overrides.b) };
    rerender({ active: true, id: "b" });
    expect(first.displayWrites).not.toHaveBeenCalled();
    expect(second.displayWrites).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
    overrides = { ...overrides, a: new types.TerminalSettings({ ...overrides.a, fontSize: 20 }) };
    rerender({ active: true, id: "b" });
    expect(first.options.fontSize).toBe(20);
    expect(first.displayWrites).toHaveBeenCalled();
    expect(second.displayWrites).not.toHaveBeenCalled();
    act(() => { result.current.disposeTerminal("a"); result.current.disposeTerminal("b"); });
    unmount();
  });

  it("maps each broadcast target, applies live settings and leaves pasted controls unchanged", async () => {
    vi.useFakeTimers();
    const settings = new types.AppSettings({ themeName: "Light", highlightLevel: "off", terminal: { themeName: "Light", fontSize: 14, lineHeight: 1.25, scrollbackLines: 5000 } });
    const broadcast = { current: { enabled: true, targets: ["a", "b"] } };
    let overrides = { b: new types.TerminalSettings({ backspaceKey: "ctrl-h", deleteKey: "del" }) };
    const { result, rerender, unmount } = renderHook(({ active }) => useTerminal("a", active, settings, vi.fn(), { broadcastRef: broadcast, terminalOverrides: overrides }), { initialProps: { active: false } });
    result.current.terminalHosts.current.a = document.createElement("div");
    rerender({ active: true });
    await act(async () => vi.dynamicImportSettled());
    const term = mocks.instances[0];
    const key = async (name: string) => {
      await act(async () => {
        expect(term.key(new KeyboardEvent("keydown", { key: name, cancelable: true }))).toBe(false);
        await vi.advanceTimersByTimeAsync(5);
      });
    };
    await key("Backspace");
    expect(mocks.write.mock.calls).toEqual([["a", "\x7f"], ["b", "\x08"]]);
    mocks.write.mockClear();
    await key("Delete");
    expect(mocks.write.mock.calls).toEqual([["a", "\x1b[3~"], ["b", "\x7f"]]);
    mocks.write.mockClear();
    await act(async () => {
      term.input("\x08\x7f\x1b[3~");
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(mocks.write.mock.calls).toEqual([["a", "\x08\x7f\x1b[3~"], ["b", "\x08\x7f\x1b[3~"]]);
    mocks.write.mockClear();
    await act(async () => {
      term.input("\x1b[1;1R", false);
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(mocks.write.mock.calls).toEqual([["a", "\x1b[1;1R"]]);
    mocks.write.mockClear();
    overrides = { b: new types.TerminalSettings({ backspaceKey: "del", deleteKey: "ctrl-h" }) };
    rerender({ active: true });
    await key("Delete");
    expect(mocks.write.mock.calls).toEqual([["a", "\x1b[3~"], ["b", "\x08"]]);
    act(() => result.current.disposeTerminal("a"));
    unmount();
  });

  it("submits a whole Unicode paste per session and drops queued Enter only for the rejected write", async () => {
    vi.useFakeTimers();
    const settings = new types.AppSettings({ themeName: "Light", highlightLevel: "off", terminal: { fontSize: 14 } });
    const broadcastRef = { current: { enabled: true, targets: ["a", "b"] } };
    const notify = vi.fn();
    const { result, rerender } = renderHook((active: boolean) => useTerminal("a", active, settings, notify, { broadcastRef }), { initialProps: false });
    result.current.terminalHosts.current.a = document.createElement("div");
    rerender(true);
    await act(async () => vi.dynamicImportSettled());
    const term = mocks.instances[0];
    const paste = "x".repeat(65535) + "😀" + "中".repeat(65533) + "𠀀";
    let rejectWrite!: (error: Error) => void;
    mocks.write.mockReturnValueOnce(new Promise((_, reject) => { rejectWrite = reject; }));
    await act(async () => {
      term.input(paste);
      term.input("\r");
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(mocks.write.mock.calls).toEqual([["a", paste], ["b", paste], ["b", "\r"]]);
    await act(async () => { rejectWrite(new Error("cannot be encoded as gbk")); });
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("gbk"), "error");
    broadcastRef.current.enabled = false;
    await act(async () => {
      term.input("next");
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(mocks.write.mock.calls.slice(3)).toEqual([["a", "next"]]);
    act(() => { result.current.disposeTerminal("a"); result.current.disposeTerminal("b"); });
  });
});
