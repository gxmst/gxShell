// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MobileWSClient, saveExportFile } from "./api";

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
}

afterEach(() => {
  delete window.AndroidBridge;
  delete window.onGxExportResult;
  FakeSocket.instances.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("mobile transport lifecycle", () => {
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
    expect(latest.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "terminal:subscribe", sessionId: "b" }));
    latest.onclose?.();
    client.close();
    vi.advanceTimersByTime(3000);
    expect(FakeSocket.instances).toHaveLength(3);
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
