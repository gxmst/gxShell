import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RevealWindow } from "../../wailsjs/go/app/App";
import { EventsOn } from "../../wailsjs/runtime/runtime";

/**
 * Reveals a hidden Wails 3 child window immediately after its first themed DOM
 * frame commits, and returns `entered` so the window plays a smooth entrance
 * transition right as the OS presents it.
 *
 * Unlike waiting on requestAnimationFrame (which WebView2 throttles on hidden
 * HWNDs), flushing layout and firing RevealWindow on the immediate next task
 * avoids an artificial ~32 ms stall on every window open.
 */
export function useWindowReveal(ready: boolean): boolean {
  const revealedRef = useRef(false);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    let live = true;
    let rafId = 0;
    let rafId2 = 0;
    let reopening = false;
    const clearRafs = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (rafId2) window.cancelAnimationFrame(rafId2);
      rafId = 0;
      rafId2 = 0;
    };
    const markEntered = () => {
      if (!live || reopening) return;
      clearRafs();
      rafId = window.requestAnimationFrame(() => {
        if (live) setEntered(true);
      });
    };
    const replayEntrance = () => {
      if (!live) return;
      reopening = true;
      clearRafs();
      setEntered(false);
      rafId = window.requestAnimationFrame(() => {
        if (!live) return;
        rafId2 = window.requestAnimationFrame(() => {
          reopening = false;
          if (live) setEntered(true);
        });
      });
    };
    let offRevealed: (() => void) | undefined;
    let offReopen: (() => void) | undefined;
    try {
      offRevealed = EventsOn("window:revealed", markEntered);
      offReopen = EventsOn("window:reopen", replayEntrance);
    } catch {
      /* runtime absent in tests */
    }
    return () => {
      live = false;
      clearRafs();
      offRevealed?.();
      offReopen?.();
    };
  }, []);

  useLayoutEffect(() => {
    if (!ready || revealedRef.current) return;
    let live = true;
    let revealTimer = 0;
    let enterFallback = 0;

    const trigger = () => {
      if (!live || revealedRef.current) return;
      revealedRef.current = true;
      const scheduleEnterFallback = (delayMs: number) => {
        window.clearTimeout(enterFallback);
        enterFallback = window.setTimeout(() => {
          if (live) setEntered(true);
        }, delayMs);
      };
      try {
        const pending = RevealWindow();
        if (pending && typeof pending.then === "function") {
          void pending.then(
            () => scheduleEnterFallback(24),
            () => scheduleEnterFallback(0),
          );
        } else {
          scheduleEnterFallback(0);
        }
      } catch {
        scheduleEnterFallback(0);
      }
      // Guarantee content never stays hidden even if the host event is delayed.
      scheduleEnterFallback(120);
    };

    // Commit style and layout before signalling the native host to show.
    void document.body?.offsetHeight;
    revealTimer = window.setTimeout(trigger, 0);

    return () => {
      live = false;
      window.clearTimeout(revealTimer);
      window.clearTimeout(enterFallback);
    };
  }, [ready]);

  return entered;
}
