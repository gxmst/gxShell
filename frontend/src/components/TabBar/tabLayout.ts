import type { Tab } from "../../types";
import { isHostTerminal, workbenchTabKey } from "../../utils/sessionIdentity";

export function orderTabs(tabs: Tab[]): Tab[] {
  return [...tabs.filter((tab) => tab.pinned), ...tabs.filter((tab) => !tab.pinned)];
}

// An edited profile may still have terminals open on its previous endpoint.
// Include remote documents and child shells with their owning connection.
export function tabHostKey(tab: Tab): string {
  if (!tab.profileId || tab.local || tab.type === "local") return "";
  if (tab.type === "markdown" && tab.markdownSource !== "remote") return "";
  return tab.endpointId ? JSON.stringify([tab.profileId, tab.endpointId]) : tab.profileId;
}

export function filterTabsByHost(tabs: Tab[], hostScope: string): Tab[] {
  return hostScope ? tabs.filter((tab) => tabHostKey(tab) === hostScope) : tabs;
}

function tabsWithinCapacity(tabs: Tab[], activeId: string, capacity: number): Tab[] {
  if (capacity <= 0) return [];
  if (tabs.length <= capacity) return tabs;
  const visible = tabs.slice(0, capacity);
  const activeIndex = tabs.findIndex((tab) => tab.id === activeId);
  // Keep the first slots stable when an active tab comes out of the picker.
  if (activeIndex >= capacity) visible[capacity - 1] = tabs[activeIndex];
  return visible;
}

export function selectStripTabs(
  pinned: Tab[],
  regular: Tab[],
  activeId: string,
  capacity: number,
  compactPinned: boolean,
): { pinned: Tab[]; regular: Tab[] } {
  if (compactPinned) {
    const selectedPinned = pinned.filter((tab) => tab.id === activeId);
    return { pinned: selectedPinned, regular: tabsWithinCapacity(regular, activeId, capacity - selectedPinned.length) };
  }
  if (pinned.length + regular.length <= capacity) return { pinned, regular };

  // Reserve room for regular tabs when many tabs are pinned, and share any
  // unused regular slots with the pinned group. A lone slot goes to the active group.
  const minPinned = capacity > 1 || pinned.some((tab) => tab.id === activeId) ? 1 : 0;
  const maxPinned = regular.length ? Math.max(minPinned, capacity - 1) : capacity;
  const pinnedSlots = Math.min(pinned.length, maxPinned, Math.max(minPinned, capacity - regular.length, Math.floor(capacity * 0.4)));
  return {
    pinned: tabsWithinCapacity(pinned, activeId, pinnedSlots),
    regular: tabsWithinCapacity(regular, activeId, capacity - pinnedSlots),
  };
}

export function closeTabTargets(tabs: Tab[], anchorId: string, side: "others" | "right"): string[] {
  const index = tabs.findIndex((tab) => tab.id === anchorId);
  if (index < 0) return [];
  return tabs.filter((tab, position) => !tab.pinned && tab.id !== anchorId && (side === "others" || position > index)).map((tab) => tab.id);
}

// Keep a terminal's number across reorders and physical SSH replacements.
// Names are presentation only: saved names and custom titles remain intact.
export class TerminalLabels {
  private groups = new Map<string, { numbers: Map<string, number>; numbered: boolean; next: number }>();

  labels(tabs: Tab[]): Map<string, string> {
    const terminals = new Map<string, Tab[]>();
    for (const tab of tabs) {
      if (!isHostTerminal(tab) || !tab.profileId) continue;
      const group = terminals.get(tab.profileId) || [];
      group.push(tab);
      terminals.set(tab.profileId, group);
    }
    for (const id of this.groups.keys()) if (!terminals.has(id)) this.groups.delete(id);
    const labels = new Map(tabs.map((tab) => [tab.id, tab.title]));
    for (const [id, tabs] of terminals) {
      const group = this.groups.get(id) || { numbers: new Map<string, number>(), numbered: false, next: 1 };
      if (tabs.length > 1) group.numbered = true;
      const liveKeys = new Set<string>();
      for (const tab of tabs) {
        const key = workbenchTabKey(tab);
        liveKeys.add(key);
        if (!group.numbers.has(key)) group.numbers.set(key, group.next++);
        if (group.numbered && !tab.customTitle) labels.set(tab.id, `${tab.title} · ${group.numbers.get(key)}`);
      }
      for (const key of group.numbers.keys()) if (!liveKeys.has(key)) group.numbers.delete(key);
      this.groups.set(id, group);
    }
    return labels;
  }
}
