import { useLayoutEffect, useRef } from "react";
import type { AppContextMenu } from "../hooks/useTerminal";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";

export function ContextMenu({ menu, setMenu }: { menu: AppContextMenu | null; setMenu: (menu: AppContextMenu | null) => void }) {
  const { rendered, exitProps } = useAnimatedPresence(menu);
  const ref = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!menu || !element) return;
    if (document.activeElement instanceof HTMLElement && !element.contains(document.activeElement)) {
      origin.current = document.activeElement;
    }
    const position = () => {
      const left = Math.max(6, Math.min(menu.x, window.innerWidth - element.offsetWidth - 6));
      const top = Math.max(6, Math.min(menu.y, window.innerHeight - element.offsetHeight - 6));
      element.style.left = left + "px";
      element.style.top = top + "px";
    };
    const outside = (event: Event) => {
      if (!element.contains(event.target as Node)) setMenu(null);
    };
    const close = () => setMenu(null);
    position();
    element.querySelector("button")?.focus({ preventScroll: true });
    window.addEventListener("resize", position);
    window.addEventListener("blur", close);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("blur", close);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [menu, setMenu]);

  const dismiss = () => {
    setMenu(null);
    origin.current?.focus({ preventScroll: true });
  };
  if (!rendered) return null;
  return <div ref={ref} className="ctx-menu" {...exitProps} role="menu"
    onClick={event => event.stopPropagation()} onContextMenu={event => { event.stopPropagation(); event.preventDefault(); }}
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
        return;
      }
      const items = Array.from(event.currentTarget.querySelectorAll("button"));
      const index = items.indexOf(event.target as HTMLButtonElement);
      const moves: Record<string, number> = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1 };
      if (!Object.hasOwn(moves, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      items[(moves[event.key] + items.length) % items.length]?.focus();
    }}>
    {rendered.items.map((item, index) => <button key={index} type="button" role="menuitem" tabIndex={-1}
      className={item.danger ? "danger" : undefined} onClick={() => { dismiss(); item.action(); }}>{item.label}</button>)}
  </div>;
}
