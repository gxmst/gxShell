import { afterEach, describe, expect, it, vi } from "vitest";
import { installClickSheen, prefersReducedMotion } from "./motion";

describe("motion utilities", () => {
  afterEach(() => {
    delete document.documentElement.dataset.reducedMotion;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("detects reduced motion from document dataset", () => {
    expect(prefersReducedMotion()).toBe(false);
    document.documentElement.dataset.reducedMotion = "true";
    expect(prefersReducedMotion()).toBe(true);
  });

  it("renders a clipped click sheen for interactive buttons and skips xterm and disabled controls", () => {
    const listeners = new Map<string, () => void>();
    const animateSpy = vi.fn(() => ({
      addEventListener: (event: string, cb: () => void) => { listeners.set(event, cb); },
    })) as unknown as typeof Element.prototype.animate;
    const origAnimate = Element.prototype.animate;
    const origGetAnimations = Element.prototype.getAnimations;
    Element.prototype.animate = animateSpy;
    Element.prototype.getAnimations = () => [];

    const dispose = installClickSheen(document);
    try {
      const shell = document.createElement("div");
      shell.className = "app-shell";
      const btn = document.createElement("button");
      btn.className = "btn-primary";
      btn.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 32, right: 110, bottom: 52, x: 10, y: 20, toJSON: () => ({}) });

      const disabledBtn = document.createElement("button");
      disabledBtn.className = "btn-secondary";
      disabledBtn.disabled = true;
      disabledBtn.getBoundingClientRect = () => ({ left: 10, top: 60, width: 100, height: 32, right: 110, bottom: 92, x: 10, y: 60, toJSON: () => ({}) });

      const xterm = document.createElement("div");
      xterm.className = "xterm";
      const xtermInner = document.createElement("button");
      xtermInner.className = "btn-primary";
      xterm.appendChild(xtermInner);

      shell.append(btn, disabledBtn, xterm);
      document.body.appendChild(shell);

      // Disabled button and xterm descendants never trigger click sheen.
      disabledBtn.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 30, clientY: 70 }));
      xtermInner.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 30, clientY: 70 }));
      expect(shell.querySelectorAll(".gx-click-sheen-clip")).toHaveLength(0);

      // Active button triggers sheen and cleans up when animation finishes.
      btn.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 40, clientY: 36 }));
      expect(shell.querySelectorAll(".gx-click-sheen-clip")).toHaveLength(1);
      expect(animateSpy).toHaveBeenCalledTimes(1);

      listeners.get("finish")?.();
      expect(shell.querySelectorAll(".gx-click-sheen-clip")).toHaveLength(0);

      // Reduced motion suppresses sheen completely.
      document.documentElement.dataset.reducedMotion = "true";
      btn.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 40, clientY: 36 }));
      expect(shell.querySelectorAll(".gx-click-sheen-clip")).toHaveLength(0);
    } finally {
      dispose();
      Element.prototype.animate = origAnimate;
      Element.prototype.getAnimations = origGetAnimations;
    }
  });
});
