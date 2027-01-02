import clsx from "clsx";
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import type { Toast } from "../types";
import { t } from "../i18n";
import { exitAttributes } from "../utils/motion";
import { isImeComposing } from "../utils/ime";
import { getActiveOverlayId, registerOverlay } from "../utils/overlayManager";

type ToastStackProps = {
  toasts: Toast[];
  onDismiss?: (id: string) => void;
  onAction?: (toast: Toast, actionId: string) => void;
  onPauseChange?: (paused: boolean) => void;
  locale?: string;
};

const icons = { success: CheckCircle2, info: Info, warning: TriangleAlert, error: CircleAlert };

function isAlert(toast: Toast) {
  return toast.tone === "warning" || toast.tone === "error";
}

export const ToastStack = memo(function ToastStack(props: ToastStackProps) {
  return props.toasts.length ? <ToastList {...props} /> : null;
});

function ToastList({ toasts, onDismiss, onAction, onPauseChange, locale = "en" }: ToastStackProps) {
  const stack = useRef<HTMLDivElement>(null);
  const overlayId = useId();
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const newest = [...toasts].reverse();
  const active = newest.filter(toast => !toast.closing);
  // A burst of routine confirmations must not bury an error or an undo action.
  const primary = active.find(toast => isAlert(toast) || toast.actions?.length) || active[0] || newest[0];
  const leadContent = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState("");
  const expandable = active.length > 1 || clipped === primary.id;
  const expanded = open && expandable;
  useLayoutEffect(() => { if (!expandable) setOpen(false); }, [expandable]);
  useLayoutEffect(() => {
    const content = leadContent.current;
    if (expanded || !content) return;
    const measure = () => {
      const truncated = Array.from(content.querySelectorAll<HTMLElement>(".toast-text, .toast-title"))
        .some(element => element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1);
      setClipped(truncated ? primary.id : "");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [expanded, primary.id]);
  const paused = expanded || hover || focused;
  useEffect(() => {
    if (!paused) return;
    onPauseChange?.(true);
    return () => onPauseChange?.(false);
  }, [paused, onPauseChange]);
  useEffect(() => {
    // Replacing the lead toast can remove a focused button without a blur event.
    if (focused && !stack.current?.contains(document.activeElement)) setFocused(false);
  }, [focused, toasts]);
  useEffect(() => {
    if (!expanded) return;
    // Reading notification details owns Escape ahead of the editor's find bar.
    const unregister = registerOverlay(overlayId, -1);
    const closeOutside = (event: PointerEvent) => {
      if (stack.current?.contains(event.target as Node)) return;
      setOpen(false);
      setFocused(false);
      setHover(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeComposing(event) || getActiveOverlayId() !== overlayId) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      if (stack.current?.contains(document.activeElement)) {
        stack.current.querySelector<HTMLButtonElement>(".toast-more")?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      unregister();
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [expanded, overlayId]);

  const visible = expanded ? [primary, ...newest.filter(toast => toast !== primary)] : [primary];
  const moreLabel = expanded ? t(locale, "notificationLess") : active.length > 1
    ? t(locale, "notificationMore", { count: String(active.length - 1) }) : t(locale, "notificationDetails");
  return (
    <div ref={stack} className="toast-stack" data-expanded={expanded} aria-live="polite" aria-relevant="additions"
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onFocus={event => setFocused(event.target.matches(":focus-visible"))}
      onBlur={event => setFocused(event.currentTarget.contains(event.relatedTarget))}>
      {visible.map(toast => {
        const Icon = icons[toast.tone];
        return <div key={toast.id} className="toast-row" {...exitAttributes(!!toast.closing)}>
          <div className={clsx("toast", "toast-" + toast.tone)} role={isAlert(toast) ? "alert" : "status"} aria-atomic="true">
            <Icon className="toast-icon" size={16} aria-hidden="true" />
            <div className="toast-content" ref={toast === primary ? leadContent : undefined}>
              {toast.title && <div className="toast-title">{toast.title}</div>}
              <div className="toast-text">{toast.text}</div>
              {!!toast.actions?.length && (
                <div className="toast-actions">
                  {toast.actions.map(action => (
                    <button key={action.id} type="button" className={`toast-action toast-action-${action.variant || "secondary"}`}
                      disabled={action.disabled || (!onAction && !action.onClick)}
                      onClick={() => { if (onAction) onAction(toast, action.id); else action.onClick?.(); }}
                    >{action.label}</button>
                  ))}
                </div>
              )}
            </div>
            {toast === primary && expandable && <button type="button" className="toast-more" title={moreLabel}
              aria-label={moreLabel} aria-expanded={expanded} onMouseDown={event => event.preventDefault()}
              onClick={() => setOpen(!expanded)}>
              {expanded ? <ChevronUp size={14} /> : active.length > 1 ? "+" + (active.length - 1) : <ChevronDown size={14} />}
            </button>}
            {onDismiss && <button type="button" className="toast-dismiss" aria-label={t(locale, "notificationDismiss")}
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                setFocused(false);
                if (active.length <= 2) setOpen(false);
                onDismiss(toast.id);
              }}><X size={13} /></button>}
          </div>
        </div>;
      })}
    </div>
  );
}
