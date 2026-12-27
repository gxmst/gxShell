import clsx from "clsx";
import { createPortal } from "react-dom";
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isImeComposing } from "../../utils/ime";
import { EXIT_MS, shouldAnimateExit } from "../../utils/motion";
import {
  getActiveOverlayId,
  getOverlayLayer,
  getOverlayRevision,
  hasActiveOverlay,
  registerOverlay,
  subscribeOverlays,
} from "../../utils/overlayManager";

import { RegisterConnectionWindow } from "../../../wailsjs/go/app/App";
import { EventsOn } from "../../../wailsjs/runtime/runtime";

let overlaySequence = 0;

const DismissContext = createContext<(() => void) | undefined>(undefined);

/** Route explicit cancellation through the same guard and exit as Escape. */
export function ModalDismissButton(props: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "type" | "onClick">) {
  const dismiss = useContext(DismissContext);
  return <button type="button" {...props} onClick={dismiss} />;
}

/**
 * Full-viewport modal shell. Portaled to the app shell so nested sidebar
 * ancestors never clip or re-frame the dialog while theme variables still apply.
 */
export function ModalShell({
  children,
  onClose,
  compact,
  palette,
  ariaLabel,
  priority = 0,
  dismissOnBackdrop = true,
  dismissOnEscape = true,
  animateClose = true,
  standalone = false,
  className,
}: {
  children: React.ReactNode;
  onClose: () => void;
  compact?: boolean;
  /** Command-palette layout: top-centered, no default modal padding. */
  palette?: boolean;
  ariaLabel?: string;
  /** Higher-priority dialogs own focus even if several workflows overlap. */
  priority?: number;
  dismissOnBackdrop?: boolean;
  dismissOnEscape?: boolean;
  /** Disable the pre-close fade when `onClose` may intercept dismissal (dirty/busy guard). */
  animateClose?: boolean;
  standalone?: boolean;
  className?: string;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Keep the focus origin for the lifetime of this shell. A nested overlay
  // temporarily revokes ownership; when ownership returns, capturing the
  // then-active element would overwrite the original terminal/button and make
  // closing the outer dialog restore focus to a detached inner dialog.
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const mountedRef = useRef(true);
  const closeTimerRef = useRef<number | null>(null);
  const recoveryFrameRef = useRef<number | null>(null);
  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    if (standalone || !animateClose || !shouldAnimateExit()) {
      onCloseRef.current();
      return;
    }
    closingRef.current = true;
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onCloseRef.current();
      // Safety net: if onClose intercepted dismissal (e.g. unsaved-changes or
      // busy guard) and kept this shell mounted, restore interactivity instead
      // of leaving it stuck hidden.
      recoveryFrameRef.current = window.requestAnimationFrame(() => {
        recoveryFrameRef.current = null;
        if (!mountedRef.current) return;
        closingRef.current = false;
        setClosing(false);
      });
    }, EXIT_MS);
  }, [animateClose, standalone]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      if (recoveryFrameRef.current !== null) window.cancelAnimationFrame(recoveryFrameRef.current);
    };
  }, []);
  const overlayIdRef = useRef("");
  if (!overlayIdRef.current) overlayIdRef.current = `gx-overlay-${++overlaySequence}`;
  const overlayId = overlayIdRef.current;
  useSyncExternalStore(subscribeOverlays, getOverlayRevision, getOverlayRevision);
  const activeOverlayId = getActiveOverlayId();
  const ownsFocus = !activeOverlayId || activeOverlayId === overlayId;

  useEffect(() => {
    if (!standalone) return;
    const off = EventsOn("connection:close-requested", () => {
      if (getActiveOverlayId() === overlayId) onCloseRef.current();
    });
    void RegisterConnectionWindow()?.catch?.(() => undefined);
    return off;
  }, [standalone, overlayId]);

  useEffect(() => registerOverlay(overlayId, priority), [overlayId, priority]);

  useEffect(() => {
    if (!ownsFocus) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    if (restoreFocusRef.current === null) restoreFocusRef.current = previouslyFocused;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.hidden && element.getAttribute("aria-hidden") !== "true");

    // `autoFocus` remains the explicit override. Otherwise fields are preferred
    // over footer buttons so every dialog opens ready for its primary task.
    const initial = dialog.querySelector<HTMLElement>("[autofocus]")
      || dialog.querySelector<HTMLElement>('input:not([disabled]), textarea:not([disabled]), select:not([disabled])')
      || focusable()[0]
      || dialog;
    const focusFrame = window.requestAnimationFrame(() => {
      if (!closingRef.current && !dialog.contains(document.activeElement)) initial.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      // Escape cancels an open input-method composition, and cancelling a
      // candidate is routine while typing Chinese. Treating that keystroke as
      // "close" dismissed the dialog and discarded what the user was still
      // typing. Only the Escape branch is gated: Tab still runs the focus trap,
      // because Tab during a composition commits it and should move on.
      if (event.key === "Escape" && dismissOnEscape && !isImeComposing(event)) {
        event.preventDefault();
        event.stopPropagation();
        requestClose();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      dialog.removeEventListener("keydown", onKeyDown);
      window.requestAnimationFrame(() => {
        const restoreTarget = restoreFocusRef.current;
        // A palette command may already have focused a different terminal.
        if (!hasActiveOverlay() && document.activeElement === document.body && restoreTarget?.isConnected) restoreTarget.focus();
      });
    };
  }, [dismissOnEscape, ownsFocus, requestClose]);

  useEffect(() => {
    if (dialogRef.current) dialogRef.current.inert = !ownsFocus;
  }, [ownsFocus]);

  if (typeof document === "undefined") return null;

  // Prefer .app-shell so --panel / --border / theme tokens resolve correctly.
  const host =
    document.querySelector(".app-shell") ||
    document.getElementById("root") ||
    document.body;

  return createPortal(
    <div
      className={clsx("modal-backdrop", palette && "modal-backdrop-palette")}
      data-overlay-owner={ownsFocus ? "true" : "false"}
      data-closing={closing ? "true" : undefined}
      aria-hidden={!ownsFocus || undefined}
      style={{ zIndex: getOverlayLayer(overlayId), pointerEvents: ownsFocus ? "auto" : "none" }}
      onKeyDownCapture={(event) => {
        if (!closingRef.current) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onMouseDown={(event) => {
        if (!ownsFocus || !dismissOnBackdrop || event.target !== event.currentTarget) return;
        requestClose();
      }}
      onWheel={(event) => event.stopPropagation()}
    >
      <div
        ref={dialogRef}
        className={clsx(
          "modal",
          standalone && "connection-form",
          compact && "modal-compact",
          palette && "modal-palette",
          palette && compact && "modal-palette-compact",
          className,
        )}
        data-closing={closing ? "true" : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DismissContext.Provider value={requestClose}>{children}</DismissContext.Provider>
      </div>
    </div>,
    host,
  );
}

export function Label({ text, children, className }: { text: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={clsx("field-label", className)}>
      <span className="field-label-text">{text}</span>
      {children}
    </label>
  );
}

export function DialogHeader({ icon, title, description }: { icon?: React.ReactNode; title: string; description?: string }) {
  return (
    <div className="dialog-header">
      {icon && <span className="dialog-header-icon">{icon}</span>}
      <span className="dialog-header-copy"><strong>{title}</strong>{description && <small>{description}</small>}</span>
    </div>
  );
}
