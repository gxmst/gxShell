import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

export type ActiveIndicatorState = {
  ready: boolean;
  animated: boolean;
  style: CSSProperties;
};

type RelativeBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * Computes the active element's geometry relative to `container`'s padding box.
 * Prefers pure layout metrics (`offsetLeft`/`offsetTop`/`offsetWidth`/`offsetHeight`)
 * because they are completely immune to CSS `transform: scale(...)` press
 * transitions that may still be rebounding when `click` fires. Falls back to
 * `getBoundingClientRect` only if `container` is not in the `offsetParent` chain.
 */
function measureRelativeBox(container: HTMLElement, target: HTMLElement): RelativeBox | null {
  if (target.offsetWidth > 0 && target.offsetHeight > 0) {
    let x = 0;
    let y = 0;
    let node: HTMLElement | null = target;
    let reachedContainer = false;
    while (node) {
      if (node === container) {
        reachedContainer = true;
        break;
      }
      x += node.offsetLeft;
      y += node.offsetTop;
      const parent = node.offsetParent as HTMLElement | null;
      if (parent && parent !== container) {
        x += parent.clientLeft;
        y += parent.clientTop;
      }
      node = parent;
    }
    if (reachedContainer) {
      return { x, y, width: target.offsetWidth, height: target.offsetHeight };
    }
  }

  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  if (targetRect.width <= 0 || targetRect.height <= 0 || containerRect.width <= 0) {
    return null;
  }
  return {
    x: targetRect.left - containerRect.left - container.clientLeft + container.scrollLeft,
    y: targetRect.top - containerRect.top - container.clientTop + container.scrollTop,
    width: targetRect.width,
    height: targetRect.height,
  };
}

function sameBox(a: RelativeBox | null, b: RelativeBox): boolean {
  return !!a
    && Math.abs(a.x - b.x) < 0.25
    && Math.abs(a.y - b.y) < 0.25
    && Math.abs(a.width - b.width) < 0.25
    && Math.abs(a.height - b.height) < 0.25;
}

/**
 * Tracks the active item inside a navigation/segmented container and computes
 * GPU-composited `translate3d` + dimensions for a sliding pill indicator.
 *
 * First measurement snaps into place without sliding from (0, 0); subsequent
 * selection changes transition smoothly. Safely stays inactive in jsdom when
 * layout dimensions are zero.
 */
export function useActiveIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeSelector: string,
  activeKey: string | number | boolean | null | undefined,
): ActiveIndicatorState {
  const [state, setState] = useState<ActiveIndicatorState>({
    ready: false,
    animated: false,
    style: { opacity: 0 },
  });
  const lastBoxRef = useRef<RelativeBox | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) {
      lastBoxRef.current = null;
      setState((prev) => (prev.ready ? { ready: false, animated: false, style: { opacity: 0 } } : prev));
      return;
    }

    const measure = (allowAnimate: boolean) => {
      const target = container.querySelector<HTMLElement>(activeSelector);
      if (!target) {
        lastBoxRef.current = null;
        setState((prev) => (prev.ready ? { ready: false, animated: false, style: { opacity: 0 } } : prev));
        return;
      }
      const box = measureRelativeBox(container, target);
      if (!box) return;

      // Ignore redundant ResizeObserver initial notifications with identical
      // geometry so they never strip `.sliding-indicator-animated` mid-flight.
      if (sameBox(lastBoxRef.current, box)) return;

      const animate = allowAnimate && lastBoxRef.current !== null;
      lastBoxRef.current = box;
      setState({
        ready: true,
        animated: animate,
        style: {
          opacity: 1,
          width: `${box.width}px`,
          height: `${box.height}px`,
          transform: `translate3d(${box.x}px, ${box.y}px, 0)`,
        },
      });
    };

    measure(true);

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(container);
    const activeEl = container.querySelector<HTMLElement>(activeSelector);
    if (activeEl) observer.observe(activeEl);
    return () => observer.disconnect();
  }, [containerRef, activeSelector, activeKey]);

  return state;
}
