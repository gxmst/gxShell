import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAnimatedPresence } from "./useAnimatedPresence";

function PresenceFixture({ item }: { item: { label: string } | null }) {
  const { present, exitProps, rendered } = useAnimatedPresence(item, 120);
  if (!present || !rendered) return null;
  return <div data-testid="menu" {...exitProps}>{rendered.label}</div>;
}

describe("useAnimatedPresence", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete document.documentElement.dataset.reducedMotion;
  });

  it("unmounts synchronously when Web Animations are unavailable (jsdom)", () => {
    const { rerender } = render(<PresenceFixture item={{ label: "Open" }} />);
    expect(screen.getByTestId("menu")).toHaveTextContent("Open");

    rerender(<PresenceFixture item={null} />);
    expect(screen.queryByTestId("menu")).toBeNull();
  });

  it("keeps rendered content mounted briefly during exit animation when Web Animations are supported", () => {
    vi.useFakeTimers();
    const origAnimate = Element.prototype.animate;
    const origGetAnimations = Element.prototype.getAnimations;
    Element.prototype.animate = vi.fn() as unknown as typeof Element.prototype.animate;
    Element.prototype.getAnimations = () => [];

    try {
      const { rerender } = render(<PresenceFixture item={{ label: "Menu content" }} />);
      const initialNode = screen.getByTestId("menu");
      expect(initialNode).not.toHaveAttribute("inert");

      rerender(<PresenceFixture item={null} />);
      // Must keep the exact same DOM node mounted continuously without unmount/remount.
      expect(screen.getByTestId("menu")).toBe(initialNode);
      expect(initialNode).toHaveAttribute("data-closing", "true");
      expect(initialNode).toHaveAttribute("inert");
      expect(initialNode).toHaveTextContent("Menu content");

      rerender(<PresenceFixture item={{ label: "Reopened" }} />);
      act(() => { vi.advanceTimersByTime(140); });
      expect(screen.getByTestId("menu")).toBe(initialNode);
      expect(initialNode).not.toHaveAttribute("inert");
      expect(initialNode).toHaveTextContent("Reopened");

      rerender(<PresenceFixture item={null} />);
      act(() => {
        vi.advanceTimersByTime(120);
      });
      expect(screen.queryByTestId("menu")).toBeNull();
    } finally {
      Element.prototype.animate = origAnimate;
      Element.prototype.getAnimations = origGetAnimations;
    }
  });
});
