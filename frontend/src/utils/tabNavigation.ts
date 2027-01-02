import { useState, type FocusEvent, type KeyboardEvent } from "react";
import { isImeComposing } from "./ime";

// Automatic activation keeps focus and the visible panel together. Tab still
// leaves the tablist through its single selected-tab stop.
export function handleTabKeyDown(event: KeyboardEvent<HTMLElement>) {
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const index = tabs.findIndex((tab) => tab === event.target);
  if (index < 0) return;
  const vertical = event.currentTarget.getAttribute("aria-orientation") === "vertical";
  let next: number;
  switch (event.key) {
    case vertical ? "ArrowDown" : "ArrowRight": next = (index + 1) % tabs.length; break;
    case vertical ? "ArrowUp" : "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
    case "Home": next = 0; break;
    case "End": next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}

export function moveListCursor(key: string, cursor: number, count: number, pageSize: number) {
  if (!count) return;
  switch (key) {
    case "Home": return 0;
    case "End": return count - 1;
    case "ArrowUp": return Math.max(0, cursor - 1);
    case "ArrowDown": return Math.min(count - 1, cursor + 1);
    case "PageUp": return Math.max(0, cursor - pageSize);
    case "PageDown": return Math.min(count - 1, cursor + pageSize);
  }
}

// A long list takes one Tab stop. Native buttons and checkboxes keep their
// usual activation keys, while arrows move focus without changing selection.
export function useListNavigation<T>(rows: T[], current?: T) {
  const [focused, setFocused] = useState<T>();
  const tabStop = focused !== undefined && rows.includes(focused) ? focused : current ?? rows[0];
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || isImeComposing(event) || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (!target.hasAttribute("tabindex")) return;
    const list = event.currentTarget;
    const items = Array.from(list.querySelectorAll<HTMLElement>("[tabindex]"));
    const row = target.closest("label") || target;
    const size = Math.max(1, Math.floor(list.clientHeight / (row.offsetHeight || 27)));
    const next = moveListCursor(event.key, items.indexOf(target), items.length, size);
    if (next === undefined) return;
    event.preventDefault();
    items[next].focus();
  };
  return { tabStop, setFocused, listProps: { onBlur, onKeyDown } };
}
