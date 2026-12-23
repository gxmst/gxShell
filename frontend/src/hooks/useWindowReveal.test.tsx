import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWindowReveal } from "./useWindowReveal";

const mocks = vi.hoisted(() => ({
  revealWindow: vi.fn(),
  listeners: new Set<() => void>(),
}));

vi.mock("../../wailsjs/go/app/App", () => ({
  RevealWindow: mocks.revealWindow,
}));

vi.mock("../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn((event: string, cb: () => void) => {
    if (event === "window:revealed") mocks.listeners.add(cb);
    return () => { mocks.listeners.delete(cb); };
  }),
}));

function Harness({ ready }: { ready: boolean }) {
  const entered = useWindowReveal(ready);
  return <div data-testid="entered">{entered ? "yes" : "no"}</div>;
}

describe("useWindowReveal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.listeners.clear();
    mocks.revealWindow.mockReset();
    mocks.revealWindow.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls RevealWindow once on the immediate next task and transitions entered on reveal", () => {
    const { rerender } = render(<Harness ready={false} />);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(mocks.revealWindow).not.toHaveBeenCalled();
    expect(screen.getByTestId("entered")).toHaveTextContent("no");

    rerender(<Harness ready />);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(mocks.revealWindow).toHaveBeenCalledTimes(1);

    // Host dispatches window:revealed once the OS shows the HWND.
    act(() => {
      for (const listener of mocks.listeners) listener();
      vi.advanceTimersByTime(20);
    });
    expect(screen.getByTestId("entered")).toHaveTextContent("yes");

    // Re-toggling ready never calls RevealWindow a second time.
    rerender(<Harness ready={false} />);
    rerender(<Harness ready />);
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(mocks.revealWindow).toHaveBeenCalledTimes(1);
  });
});
