const CLICK_SHEEN_SELECTOR = [
  ".mini-btn",
  ".icon-btn",
  ".tab-close",
  ".btn-primary",
  ".btn-secondary",
  ".btn-danger",
  ".panel-page-primary",
  ".rail-btn",
  ".server-row-main",
  ".segment-btn",
  ".subnav-chip",
  ".settings-nav-item",
  ".settings-toggle-row",
  ".theme-choice",
  ".tab",
  ".tab-action",
  ".command-row",
  ".cmd-category-chip",
  ".snippet-chip",
  ".fleet-mode-btn",
  ".srv-group-head",
  ".tab-action-item",
  ".tab-context-menu button",
  ".ctx-menu button",
  ".exec-target-pill",
  ".text-file-row",
  ".welcome-server-card",
  ".welcome-action-card",
  ".activity-center-trigger",
  ".activity-center-tab",
].join(",");

const PRIMARY_SHEEN_SELECTOR = ".btn-primary, .btn-danger, .panel-page-primary";

// Match --dur-exit. Retire transient UI only after its exit has played.
export const EXIT_MS = 115;

// React 18 passes inert through as an HTML attribute. Its presence alone
// enables it, so remove the attribute entirely when a surface reopens.
export function exitAttributes(closing: boolean) {
  return closing ? { "data-closing": "true", inert: "" as const } : {};
}

export function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement?.dataset?.reducedMotion === "true") {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  }
  return false;
}

export function supportsWebAnimations(): boolean {
  return (
    typeof Element !== "undefined"
    && typeof Element.prototype?.animate === "function"
    && typeof Element.prototype?.getAnimations === "function"
  );
}

/**
 * Returns true when short exit animations (menus, popovers, modals) should run.
 * Automatically degrades to synchronous unmount in jsdom and reduced-motion mode.
 */
export function shouldAnimateExit(): boolean {
  return !prefersReducedMotion() && supportsWebAnimations();
}

/**
 * Installs a single delegated pointerdown listener that renders a subtle,
 * GPU-composited radial sheen from the click origin clipped to the control's
 * bounds. Never mutates target component DOM and skips xterm surfaces.
 */
export function installClickSheen(doc: Document = document): () => void {
  if (typeof doc === "undefined" || typeof window === "undefined") return () => undefined;

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || prefersReducedMotion() || !supportsWebAnimations()) return;
    const rawTarget = event.target;
    if (!(rawTarget instanceof Element)) return;
    if (rawTarget.closest(".xterm")) return;

    const target = rawTarget.closest<HTMLElement>(CLICK_SHEEN_SELECTOR);
    if (!target) return;
    if (target.matches(":disabled") || target.getAttribute("aria-disabled") === "true") return;

    const rect = target.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return;

    const host = doc.querySelector<HTMLElement>(".app-shell") || doc.body;
    if (!host) return;

    const style = window.getComputedStyle(target);
    const clip = doc.createElement("div");
    clip.className = "gx-click-sheen-clip";
    clip.setAttribute("aria-hidden", "true");
    clip.style.left = `${rect.left}px`;
    clip.style.top = `${rect.top}px`;
    clip.style.width = `${rect.width}px`;
    clip.style.height = `${rect.height}px`;
    clip.style.borderRadius = style.borderRadius;

    const diameter = Math.min(260, Math.max(54, Math.max(rect.width, rect.height) * 1.15));
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;

    const dot = doc.createElement("span");
    dot.className = "gx-click-sheen-dot";
    dot.style.width = `${diameter}px`;
    dot.style.height = `${diameter}px`;
    dot.style.left = `${localX - diameter / 2}px`;
    dot.style.top = `${localY - diameter / 2}px`;
    const isPrimary = target.matches(PRIMARY_SHEEN_SELECTOR);
    dot.style.background = isPrimary
      ? "radial-gradient(circle, rgba(255, 255, 255, 0.36) 0%, rgba(255, 255, 255, 0) 72%)"
      : "radial-gradient(circle, var(--click-sheen-color) 0%, transparent 72%)";

    clip.appendChild(dot);
    host.appendChild(clip);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clip.remove();
    };

    try {
      const anim = dot.animate(
        [
          { transform: "scale(0.18)", opacity: 0.85 },
          { transform: "scale(1.08)", opacity: 0 },
        ],
        {
          duration: 240,
          easing: "cubic-bezier(0.16, 1, 0.3, 1)",
          fill: "forwards",
        },
      );
      anim.addEventListener("finish", cleanup, { once: true });
      anim.addEventListener("cancel", cleanup, { once: true });
    } catch {
      cleanup();
      return;
    }
    window.setTimeout(cleanup, 320);
  };

  doc.addEventListener("pointerdown", onPointerDown, { passive: true, capture: true });
  return () => doc.removeEventListener("pointerdown", onPointerDown, { capture: true });
}
