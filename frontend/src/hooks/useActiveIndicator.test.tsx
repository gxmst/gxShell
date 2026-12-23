import { useRef } from "react";
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useActiveIndicator } from "./useActiveIndicator";

function IndicatorFixture({ active }: { active: "a" | "b" }) {
  const ref = useRef<HTMLDivElement>(null);
  const indicator = useActiveIndicator(ref, ".tab-item-active", active);
  return (
    <div ref={ref} data-testid="track" data-ready={String(indicator.ready)} data-animated={String(indicator.animated)}>
      <span data-testid="pill" style={indicator.style} />
      <button type="button" className={active === "a" ? "tab-item tab-item-active" : "tab-item"}>A</button>
      <button type="button" className={active === "b" ? "tab-item tab-item-active" : "tab-item"}>B</button>
    </div>
  );
}

describe("useActiveIndicator", () => {
  it("snaps on initial measurement and animates on subsequent selection changes", () => {
    const { rerender } = render(<IndicatorFixture active="a" />);
    const track = screen.getByTestId("track");
    const [btnA, btnB] = screen.getAllByRole("button");

    Object.defineProperty(track, "clientLeft", { configurable: true, value: 1 });
    Object.defineProperty(track, "clientTop", { configurable: true, value: 1 });
    track.getBoundingClientRect = () => ({ left: 10, top: 20, width: 200, height: 32, right: 210, bottom: 52, x: 10, y: 20, toJSON: () => ({}) });
    btnA.getBoundingClientRect = () => ({ left: 14, top: 24, width: 90, height: 24, right: 104, bottom: 48, x: 14, y: 24, toJSON: () => ({}) });
    btnB.getBoundingClientRect = () => ({ left: 108, top: 24, width: 92, height: 24, right: 200, bottom: 48, x: 108, y: 24, toJSON: () => ({}) });

    rerender(<IndicatorFixture active="b" />);
    expect(track).toHaveAttribute("data-ready", "true");
    expect(track).toHaveAttribute("data-animated", "false");
    expect(screen.getByTestId("pill")).toHaveStyle({
      width: "92px",
      height: "24px",
      transform: "translate3d(97px, 3px, 0)",
    });

    rerender(<IndicatorFixture active="a" />);
    expect(track).toHaveAttribute("data-animated", "true");
    expect(screen.getByTestId("pill")).toHaveStyle({
      width: "90px",
      height: "24px",
      transform: "translate3d(3px, 3px, 0)",
    });
  });

  it("prefers transform-immune offset geometry over scaled getBoundingClientRect", () => {
    const { rerender } = render(<IndicatorFixture active="a" />);
    const track = screen.getByTestId("track");
    const [btnA, btnB] = screen.getAllByRole("button");

    Object.defineProperty(btnB, "offsetParent", { configurable: true, value: track });
    Object.defineProperty(btnB, "offsetLeft", { configurable: true, value: 100 });
    Object.defineProperty(btnB, "offsetTop", { configurable: true, value: 4 });
    Object.defineProperty(btnB, "offsetWidth", { configurable: true, value: 88 });
    Object.defineProperty(btnB, "offsetHeight", { configurable: true, value: 26 });
    // Simulate mid-press :active scale(0.94) distorting getBoundingClientRect.
    btnB.getBoundingClientRect = () => ({ left: 103, top: 6, width: 82.7, height: 24.4, right: 185.7, bottom: 30.4, x: 103, y: 6, toJSON: () => ({}) });
    btnA.getBoundingClientRect = () => ({ left: 10, top: 4, width: 88, height: 26, right: 98, bottom: 30, x: 10, y: 4, toJSON: () => ({}) });

    rerender(<IndicatorFixture active="b" />);
    expect(screen.getByTestId("pill")).toHaveStyle({
      width: "88px",
      height: "26px",
      transform: "translate3d(100px, 4px, 0)",
    });
  });

  it("keeps animated=true when ResizeObserver fires its initial redundant callback", () => {
    const callbacks: Array<() => void> = [];
    const origRO = globalThis.ResizeObserver;
    class MockRO {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        callbacks.push(this.cb);
      }
      disconnect() {
        /* noop */
      }
    }
    vi.stubGlobal("ResizeObserver", MockRO);

    try {
      const { rerender } = render(<IndicatorFixture active="a" />);
      const track = screen.getByTestId("track");
      const [btnA, btnB] = screen.getAllByRole("button");

      Object.defineProperty(btnA, "offsetParent", { configurable: true, value: track });
      Object.defineProperty(btnA, "offsetLeft", { configurable: true, value: 4 });
      Object.defineProperty(btnA, "offsetTop", { configurable: true, value: 4 });
      Object.defineProperty(btnA, "offsetWidth", { configurable: true, value: 80 });
      Object.defineProperty(btnA, "offsetHeight", { configurable: true, value: 24 });

      Object.defineProperty(btnB, "offsetParent", { configurable: true, value: track });
      Object.defineProperty(btnB, "offsetLeft", { configurable: true, value: 90 });
      Object.defineProperty(btnB, "offsetTop", { configurable: true, value: 4 });
      Object.defineProperty(btnB, "offsetWidth", { configurable: true, value: 80 });
      Object.defineProperty(btnB, "offsetHeight", { configurable: true, value: 24 });

      // First valid measurement snaps without animation.
      rerender(<IndicatorFixture active="b" />);
      expect(track).toHaveAttribute("data-animated", "false");

      // Switching selection turns animation ON.
      callbacks.length = 0;
      rerender(<IndicatorFixture active="a" />);
      expect(track).toHaveAttribute("data-animated", "true");

      // Redundant ResizeObserver notification with identical box must NOT strip animation.
      act(() => {
        callbacks.forEach((fn) => fn());
      });
      expect(track).toHaveAttribute("data-animated", "true");
    } finally {
      vi.stubGlobal("ResizeObserver", origRO);
    }
  });
});
