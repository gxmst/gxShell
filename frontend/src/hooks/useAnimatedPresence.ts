import { useEffect, useRef, useState } from "react";
import { EXIT_MS, exitAttributes, shouldAnimateExit } from "../utils/motion";

export type AnimatedPresenceState<T> = {
  /** Whether the element should remain mounted in the DOM. */
  present: boolean;
  /** True during the brief exit animation window after `value` turns falsy. */
  closing: boolean;
  /** Latest non-empty value, preserved while exiting so content does not blank out. */
  rendered: T | null;
  /** Keep the fading surface out of keyboard navigation and hit testing. */
  exitProps: ReturnType<typeof exitAttributes>;
};

/**
 * Keeps a transient overlay (dropdown, context menu, popover) mounted seamlessly
 * in place while its CSS exit animation plays — without an unmount/remount gap
 * on the transition frame. Immediately unmounts in reduced-motion mode or
 * environments without Web Animations (such as jsdom unit tests).
 */
export function useAnimatedPresence<T>(
  value: T | null | undefined | false,
  exitMs = EXIT_MS,
): AnimatedPresenceState<T> {
  const active = Boolean(value);
  const [exiting, setExiting] = useState(false);
  const lastValueRef = useRef<T | null>(active ? (value as T) : null);
  const prevActiveRef = useRef(active);

  if (active) {
    lastValueRef.current = value as T;
  }

  // Detect the active -> inactive transition synchronously during render so the
  // DOM node stays mounted continuously across the exit boundary instead of
  // unmounting for one frame and remounting inside useEffect.
  const startingExit = !active && prevActiveRef.current && shouldAnimateExit();

  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = active;

    if (active) {
      setExiting(false);
      return;
    }
    if (!wasActive || !shouldAnimateExit()) {
      lastValueRef.current = null;
      setExiting(false);
      return;
    }

    setExiting(true);
    const timer = window.setTimeout(() => {
      setExiting(false);
      lastValueRef.current = null;
    }, exitMs);
    return () => window.clearTimeout(timer);
  }, [active, exitMs]);

  const closing = !active && (exiting || startingExit);
  const present = active || closing;
  const rendered = active ? (value as T) : closing ? lastValueRef.current : null;
  return { present, closing, rendered, exitProps: exitAttributes(closing) };
}
