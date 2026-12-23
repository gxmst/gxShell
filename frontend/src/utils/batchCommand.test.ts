import { describe, expect, it, vi } from "vitest";
import { batchCommandMessages, sendBatchCommand, sendBatchCommandDetailed } from "./batchCommand";

describe("batch commands", () => {
  it("keeps whole commands intact and splits line mode conservatively", () => {
    expect(batchCommandMessages("echo one\necho two", "whole")).toEqual(["echo one\necho two"]);
    expect(batchCommandMessages("echo one\r\n\r\necho two\n", "lines")).toEqual(["echo one", "", "echo two"]);
  });

  it("sends synchronized steps to a fixed, de-duplicated target snapshot", async () => {
    const send = vi.fn(async () => undefined);
    const progress = vi.fn();
    const result = await sendBatchCommand({
      command: "one\ntwo",
      targetIds: ["a", "b", "a"],
      options: { mode: "lines", intervalMs: 0, repeat: 2 },
      send,
      onProgress: progress,
    });
    expect(send.mock.calls).toEqual([
      ["a", "one"], ["b", "one"], ["a", "two"], ["b", "two"],
      ["a", "one"], ["b", "one"], ["a", "two"], ["b", "two"],
    ]);
    expect(result).toEqual({ sent: 8, total: 8, cancelled: false });
    expect(progress).toHaveBeenLastCalledWith(8, 8);
  });

  it("stops before the next step after cancellation", async () => {
    const controller = new AbortController();
    const send = vi.fn(async () => undefined);
    const result = await sendBatchCommand({
      command: "one\ntwo",
      targetIds: ["a", "b"],
      options: { mode: "lines", intervalMs: 0, repeat: 1 },
      send,
      signal: controller.signal,
      onProgress: (sent) => { if (sent === 2) controller.abort(); },
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ sent: 2, total: 4, cancelled: true });
  });

  it("collects honest per-host outcomes in sendBatchCommandDetailed without hiding partial failures", async () => {
    const send = vi.fn(async (id: string) => {
      if (id === "b") throw new Error("connection lost");
    });
    const result = await sendBatchCommandDetailed({
      command: "uptime",
      targetIds: ["a", "b", "c"],
      options: { mode: "whole", intervalMs: 0, repeat: 1 },
      send,
    });
    expect(result.status).toBe("partial");
    expect(result.targets).toEqual([
      { sessionId: "a", status: "queued" },
      { sessionId: "b", status: "failed", error: "Error: connection lost" },
      { sessionId: "c", status: "queued" },
    ]);
  });

  it("reports accepted terminal input as queued while remote execution is unknown", async () => {
    const result = await sendBatchCommandDetailed({
      command: "uptime", targetIds: ["a", "b"],
      options: { mode: "whole", intervalMs: 0, repeat: 1 },
      send: vi.fn(async () => undefined),
    });
    expect(result.status).toBe("queued");
    expect(result.targets).toEqual([
      { sessionId: "a", status: "queued" },
      { sessionId: "b", status: "queued" },
    ]);
  });

  it("drops a failed host from all remaining lines and repeats", async () => {
    const send = vi.fn(async (id: string, command: string) => {
      if (id === "a" && command === "cd sample") throw new Error("queue full");
    });
    const result = await sendBatchCommandDetailed({
      command: "cd sample\npwd", targetIds: ["a", "b"],
      options: { mode: "lines", intervalMs: 0, repeat: 2 }, send,
    });
    expect(send.mock.calls).toEqual([
      ["a", "cd sample"], ["b", "cd sample"], ["b", "pwd"], ["b", "cd sample"], ["b", "pwd"],
    ]);
    expect(result).toMatchObject({ sent: 4, total: 8, failed: 1, skipped: 3, status: "partial" });
  });

  it("marks unfinished targets as cancelled when multi-step batch is aborted mid-run", async () => {
    const controller = new AbortController();
    const send = vi.fn(async (id: string) => {
      if (id === "b") throw new Error("timeout");
    });
    const result = await sendBatchCommandDetailed({
      command: "step1\nstep2",
      targetIds: ["a", "b"],
      options: { mode: "lines", intervalMs: 0, repeat: 1 },
      send,
      signal: controller.signal,
      onProgress: (sent) => { if (sent === 1) controller.abort(); },
    });
    expect(result.status).toBe("cancelled");
    expect(result.targets).toEqual([
      { sessionId: "a", status: "cancelled" },
      { sessionId: "b", status: "failed", error: "Error: timeout" },
    ]);
  });
});
