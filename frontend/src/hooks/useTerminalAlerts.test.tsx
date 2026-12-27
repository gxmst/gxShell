import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t, type LangKey } from "../i18n";
import type { Tab } from "../types";
import { useTerminalAlerts } from "./useTerminalAlerts";

function setup(automatic = false) {
  const notify = vi.fn();
  const recordActivity = vi.fn();
  const navigate = vi.fn();
  const visible = { current: new Set<string>() };
  const tr = (key: LangKey, params?: Record<string, string>) => t("en", key, params);
  const tabs: Tab[] = ["a", "b"].map(id => ({ id, title: id, profileId: id, displayTitle: "db · " + id, state: "connected" }));
  const hook = renderHook((tabs: Tab[]) => useTerminalAlerts({
    tabs, automatic, keywords: "ERROR", notify, recordActivity, navigate, visible, tr,
  }), { initialProps: tabs });
  return { ...hook, notify, recordActivity, navigate, visible, tabs };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("background terminal alerts", () => {
  it("keeps a watch through output pauses and consumes it exactly once on a shell finish", () => {
    const { result, notify, navigate } = setup();
    act(() => result.current.toggleWatchTab("a"));
    act(() => result.current.trackOutput("a", "building"));
    act(() => vi.advanceTimersByTime(3000));
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tone: "info", text: expect.stringContaining("may still be running") }));
    expect(result.current.watchedTabIds).toEqual(["a"]);
    act(() => result.current.trackOutput("a", "still working"));
    act(() => result.current.onShellCommand("a", { startedAt: 100, markerId: 0 }));
    act(() => vi.advanceTimersByTime(10000));
    expect(notify).toHaveBeenCalledTimes(1);
    act(() => {
      result.current.onShellCommand("a", { startedAt: 100, finishedAt: 10100, exitCode: 2, markerId: 0 });
      result.current.onShellCommand("a", { startedAt: 10101, finishedAt: 10102, exitCode: 0, markerId: 1 });
    });
    expect(result.current.watchedTabIds).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[1][0]).toMatchObject({ tone: "error", text: "Command failed on db · a (exit 2)" });
    notify.mock.calls[1][0].actions[0].onClick();
    expect(navigate).toHaveBeenCalledWith("a", 0);
  });

  it("reports silent long commands only with the status provided by the shell", () => {
    const { result, notify, visible } = setup(true);
    act(() => result.current.onShellCommand("a", { startedAt: 0, finishedAt: 7999, exitCode: 0 }));
    expect(notify).not.toHaveBeenCalled();
    act(() => result.current.onShellCommand("a", { startedAt: 0, finishedAt: 8000 }));
    expect(notify.mock.calls[0][0]).toMatchObject({ tone: "info", text: expect.stringContaining("without an exit code") });
    act(() => result.current.onShellCommand("a", { startedAt: 0, finishedAt: 60000, exitCode: 0 }));
    expect(notify.mock.calls[1][0]).toMatchObject({ tone: "success" });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    visible.current.add("a");
    act(() => result.current.onShellCommand("a", { startedAt: 0, finishedAt: 60000, exitCode: 1 }));
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("keeps the quiet clock running while other shells constantly report commands", () => {
    const { result, notify } = setup(true);
    for (let i = 0; i < 23; i++) {
      if ([0, 8, 16].includes(i)) act(() => result.current.trackOutput("a", "progress"));
      act(() => result.current.onShellCommand("b", { startedAt: i }));
      act(() => vi.advanceTimersByTime(500));
    }
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scope: "a", tone: "info" }));
  });

  it("deduplicates overlapping UTF-8 data and forgets offsets, status and watches on disconnect", () => {
    const { result, recordActivity, rerender, tabs } = setup();
    act(() => result.current.toggleWatchTab("a"));
    act(() => {
      result.current.trackOutput("a", "中ERR", 6);
      result.current.trackOutput("a", "中ERROR", 8);
      result.current.onShellCommand("a", { startedAt: 0 });
    });
    expect(recordActivity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: "中ERROR" }));
    act(() => vi.advanceTimersByTime(16000));
    act(() => result.current.trackOutput("a", "中ERROR", 8));
    expect(recordActivity).toHaveBeenCalledTimes(1);
    rerender([{ ...tabs[0], state: "disconnected" }]);
    expect(result.current.watchedTabIds).toEqual([]);
    expect(result.current.commands.size).toBe(0);
    rerender(tabs);
    act(() => result.current.trackOutput("a", "ERROR", 5));
    expect(recordActivity).toHaveBeenCalledTimes(2);
  });
});
