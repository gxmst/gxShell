import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTerminalOutputFlow, useTerminalOutputReplay } from "./useTerminalOutputFlow";

const acknowledge = vi.hoisted(() => vi.fn());
const replay = vi.hoisted(() => vi.fn());
vi.mock("../../wailsjs/go/app/App", () => ({ AcknowledgeTerminalOutput: acknowledge, ReplayTerminalOutput: replay }));
beforeEach(() => { vi.useFakeTimers(); acknowledge.mockReset().mockResolvedValue(undefined); replay.mockReset().mockResolvedValue(undefined); });
afterEach(() => vi.useRealTimers());

it("coalesces parsed positions per session and serializes slow bridge replies", async () => {
  let finish!: () => void;
  acknowledge.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const { result } = renderHook(useTerminalOutputFlow);
  act(() => { result.current("a", 100); result.current("a", 200); result.current("a", 10); });
  await act(() => vi.advanceTimersByTimeAsync(16));
  expect(acknowledge).toHaveBeenCalledExactlyOnceWith("a", 200);
  act(() => { result.current("a", 300); result.current("b", 500); });
  await act(() => vi.advanceTimersByTimeAsync(16));
  expect(acknowledge.mock.calls).toEqual([["a", 200], ["b", 500]]);
  await act(async () => finish());
  await act(() => vi.advanceTimersByTimeAsync(16));
  expect(acknowledge).toHaveBeenLastCalledWith("a", 300);
});

it("recovers a transient bridge failure and cancels all retries on unmount", async () => {
  acknowledge.mockRejectedValue(new Error("bridge unavailable"));
  const { result, unmount } = renderHook(useTerminalOutputFlow);
  act(() => result.current("a", 100));
  await act(() => vi.advanceTimersByTimeAsync(16));
  acknowledge.mockResolvedValue(undefined);
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(acknowledge).toHaveBeenCalledTimes(2);
  act(() => result.current("a", 200));
  unmount();
  await vi.advanceTimersByTimeAsync(1000);
  expect(acknowledge).toHaveBeenCalledTimes(2);
});

it("replays once per session, retries a failed request and cancels removed sessions", async () => {
  replay.mockRejectedValueOnce(new Error("bridge unavailable"));
  const { rerender, unmount } = renderHook(({ ids }) => useTerminalOutputReplay(ids), { initialProps: { ids: ["a"] } });
  await act(() => vi.advanceTimersByTimeAsync(1));
  rerender({ ids: ["a"] });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(replay.mock.calls).toEqual([["a"], ["a"]]);
  rerender({ ids: ["a", "b"] });
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(replay).toHaveBeenCalledTimes(3);
  replay.mockRejectedValue(new Error("offline"));
  rerender({ ids: ["c"] });
  await act(() => vi.advanceTimersByTimeAsync(1));
  rerender({ ids: [] });
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(replay).toHaveBeenCalledTimes(4);
  unmount();
});

it("restores the missed prefix before live output received during renderer startup", async () => {
  let complete!: (chunks: Array<{ data: string; outputOffset: number }>) => void;
  replay.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const output = vi.fn();
  const { result, unmount } = renderHook(() => useTerminalOutputReplay(["a"], output));
  act(() => result.current("a", "second", 2, 11));
  expect(output).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  await act(async () => complete([{ data: "first", outputOffset: 5 }, { data: "second", outputOffset: 11 }]));
  expect(output.mock.calls).toEqual([
    ["a", "first", undefined, 5], ["a", "second", undefined, 11], ["a", "second", 2, 11],
  ]);
  act(() => result.current("a", "third", 3, 16));
  expect(output).toHaveBeenLastCalledWith("a", "third", 3, 16);
  unmount();
});
