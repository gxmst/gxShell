// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MobileWSClient, saveExportFile, type TerminalFrame } from "./api";

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 1;
  send = vi.fn();
  close = vi.fn();
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (data: { data: string }) => void;
  constructor() { FakeSocket.instances.push(this); }
  messages() { return this.send.mock.calls.map(([message]) => JSON.parse(message)); }
  emit(type: string, data: unknown) { this.onmessage?.({ data: JSON.stringify({ type, data }) }); }
}

afterEach(() => {
  delete window.AndroidBridge;
  delete window.onGxExportResult;
  FakeSocket.instances.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("mobile transport lifecycle", () => {
  it("checks the serialized UTF-8 frame size before sending a paste and keeps the socket usable", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const client = new MobileWSClient();
    client.connect();
    const socket = FakeSocket.instances[0];
    const capacity = 512 * 1024;
    const prefix = "界🙂\n";
    const overhead = new TextEncoder().encode(JSON.stringify({ type: "terminal:input", sessionId: "a", data: prefix })).length;
    const exact = prefix + "a".repeat(capacity - overhead);
    expect(client.sendInput("a", exact)).toBe(true);
    expect(new TextEncoder().encode(socket.send.mock.calls[0][0]).length).toBe(capacity);
    expect(client.sendInput("a", exact + "x")).toBe("tooLarge");
    expect(client.sendInput("a", "a".repeat(capacity))).toBe("tooLarge");
    expect(client.sendInput("a", "a".repeat(capacity + 1))).toBe("tooLarge");
    expect(client.sendInput("a", "\x00".repeat(90_000))).toBe("tooLarge");
    expect(client.sendInput("a", "界".repeat(175_000))).toBe("tooLarge");
    expect(client.sendInput("a", "next")).toBe(true);
    expect(socket.messages().map(message => message.data)).toEqual([exact, "next"]);
    expect(socket.close).not.toHaveBeenCalled();
    client.close();
  });

  it("restarts after StrictMode cleanup and ignores callbacks from the first socket", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.useFakeTimers();
    const client = new MobileWSClient();
    const handler = vi.fn();
    client.subscribe(handler);
    client.connect();
    client.close();
    client.connect();
    client.connect();
    expect(FakeSocket.instances).toHaveLength(2);
    const [old, current] = FakeSocket.instances;
    expect(old.close).toHaveBeenCalledOnce();
    current.onopen?.();
    old.onmessage?.({ data: JSON.stringify({ type: "terminal:disconnected", data: { id: "stale" } }) });
    old.onclose?.();
    expect(handler).toHaveBeenCalledExactlyOnceWith("mobile:online", undefined);
    client.subscribeSession("a");
    client.unsubscribeSession("a");
    client.subscribeSession("b");
    current.onclose?.();
    expect(client.sendInput("b", "text")).toBe(false);
    vi.advanceTimersByTime(1500);
    const latest = FakeSocket.instances[2];
    latest.onopen?.();
    expect(current.messages()).toEqual([
      { type: "terminal:subscribe", sessionId: "a", subscriptionId: 1, outputOffset: 0 },
      { type: "terminal:unsubscribe", sessionId: "a", subscriptionId: 1 },
      { type: "terminal:subscribe", sessionId: "b", subscriptionId: 2, outputOffset: 0 },
    ]);
    expect(latest.messages()).toEqual([{ type: "terminal:subscribe", sessionId: "b", subscriptionId: 3, outputOffset: 0 }]);
    latest.onclose?.();
    client.close();
    vi.advanceTimersByTime(3000);
    expect(FakeSocket.instances).toHaveLength(3);
  });

  it("fences late frames, parser callbacks and cleanup across A → B → A", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const client = new MobileWSClient();
    const handler = vi.fn();
    client.subscribe(handler);
    client.connect();
    const socket = FakeSocket.instances[0];
    socket.onopen?.();
    const stopA = client.subscribeSession("a", 2);
    const frame: TerminalFrame = { sessionId: "a", subscriptionId: 1, generation: 2, data: "中", startOffset: 0, outputOffset: 3, replay: true };
    socket.emit("terminal:data", frame);
    const stopB = client.subscribeSession("b", 1);
    const stopLatest = client.subscribeSession("a", 2, 3);
    stopA();
    stopB();
    handler.mockClear();
    socket.emit("terminal:data", frame);
    socket.emit("terminal:data", { ...frame, subscriptionId: 3, generation: 1 });
    socket.emit("terminal:unread", { sessionId: "a", generation: 2 });
    client.acknowledgeOutput(frame);
    expect(handler).not.toHaveBeenCalled();
    expect(socket.messages()).toHaveLength(3);
    socket.emit("terminal:unread", { sessionId: "b", generation: 1 });
    const next = { ...frame, subscriptionId: 3, startOffset: 3, outputOffset: 6, replay: false };
    socket.emit("terminal:data", next);
    expect(handler.mock.calls).toEqual([
      ["terminal:unread", { sessionId: "b", generation: 1 }],
      ["terminal:data", next],
    ]);
    expect(socket.messages()).toHaveLength(3);
    client.acknowledgeOutput(next);
    stopLatest();
    expect(socket.messages().slice(3)).toEqual([
      { type: "terminal:ack", sessionId: "a", subscriptionId: 3, outputOffset: 6 },
      { type: "terminal:unsubscribe", sessionId: "a", subscriptionId: 3 },
    ]);
    client.close();
  });

  it("recovers a gap from the contiguous byte offset and resumes after a truncated replay", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.useFakeTimers();
    const client = new MobileWSClient();
    const handler = vi.fn();
    client.subscribe(handler);
    client.connect();
    const first = FakeSocket.instances[0];
    first.onopen?.();
    client.subscribeSession("a", 2, 15);
    handler.mockClear();
    const gap = { sessionId: "a", subscriptionId: 1, generation: 2, data: "end", startOffset: 40, outputOffset: 43 };
    first.emit("terminal:data", gap);
    expect(handler).not.toHaveBeenCalled();
    expect(first.messages()[1]).toEqual({ type: "terminal:subscribe", sessionId: "a", subscriptionId: 2, generation: 2, outputOffset: 15 });
    const tail = { ...gap, subscriptionId: 2, replay: true, truncated: true };
    first.emit("terminal:data", tail);
    expect(handler).toHaveBeenCalledExactlyOnceWith("terminal:data", tail);
    first.onclose?.();
    vi.advanceTimersByTime(1500);
    const second = FakeSocket.instances[1];
    second.onopen?.();
    client.acknowledgeOutput(tail);
    expect(second.messages()).toEqual([{ type: "terminal:subscribe", sessionId: "a", subscriptionId: 3, generation: 2, outputOffset: 43 }]);
    second.emit("terminal:disconnected", { id: "a", generation: 1 });
    const final = { ...gap, subscriptionId: 3, startOffset: 43, outputOffset: 46 };
    second.emit("terminal:data", final);
    expect(handler).toHaveBeenLastCalledWith("terminal:data", final);
    const ended = { id: "a", generation: 2, error: "lost connection" };
    second.emit("terminal:disconnected", ended);
    client.acknowledgeOutput(final);
    second.emit("terminal:data", final);
    expect(handler).toHaveBeenLastCalledWith("terminal:disconnected", ended);
    expect(second.messages()).toHaveLength(1);
    client.close();
  });
});

describe("Android file export", () => {
  it.each(["saved", "failed", "cancelled"] as const)("waits for the matching native %s result", async status => {
    const request = vi.fn<(id: string, filename: string, content: string) => void>();
    window.AndroidBridge = { saveExportFile: request };
    const done = vi.fn();
    const pending = saveExportFile("test.gxbak", "sample").then(done);
    window.onGxExportResult?.("prior-request", "saved");
    expect(await saveExportFile("test.gxbak", "second")).toBe("busy");
    expect(request).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    window.onGxExportResult?.(request.mock.calls[0][0], status);
    await pending;
    expect(done).toHaveBeenCalledExactlyOnceWith(status);
    expect(window.onGxExportResult).toBeUndefined();
  });

  it("recovers when launching the provider throws", async () => {
    window.AndroidBridge = { saveExportFile: () => { throw new Error("unavailable"); } };
    await expect(saveExportFile("test.gxbak", "sample")).rejects.toThrow("unavailable");
    expect(window.onGxExportResult).toBeUndefined();
  });
});
