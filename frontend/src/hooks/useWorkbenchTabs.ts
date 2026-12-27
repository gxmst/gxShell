import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { filterTabsByHost, orderTabs, tabHostKey, TerminalLabels } from "../components/TabBar/tabLayout";
import type { Tab } from "../types";
import { workbenchTabKey } from "../utils/sessionIdentity";

export function useWorkbenchTabs(tabs: Tab[], activeId: string, floating: string[], requestedScope: string) {
  // Allocate numbers before applying window ownership, pinning or host filters.
  const [registry] = useState(() => new TerminalLabels());
  const sessionTabs = useMemo(() => {
    const labels = registry.labels(tabs);
    return tabs.map(tab => {
      const displayTitle = labels.get(tab.id);
      return displayTitle === tab.title ? tab : { ...tab, displayTitle };
    });
  }, [registry, tabs]);
  const sessionActive = sessionTabs.find(tab => tab.id === activeId);
  const mainTabs = useMemo(() => orderTabs(sessionTabs.filter(tab => !floating.includes(tab.id))), [floating, sessionTabs]);
  // Direct opens (including documents and restored tabs) can select a tab
  // outside the filter before the next effect. Always expose that selection.
  const hostScope = sessionActive && tabHostKey(sessionActive) === requestedScope ? requestedScope : "";
  const visibleTabs = useMemo(() => filterTabsByHost(mainTabs, hostScope), [mainTabs, hostScope]);

  const recent = useRef<string[]>([]);
  useLayoutEffect(() => {
    const live = new Set(mainTabs.map(workbenchTabKey));
    const current = sessionActive && workbenchTabKey(sessionActive);
    const history = recent.current.filter(key => live.has(key) && key !== current);
    if (current && live.has(current)) history.unshift(current);
    recent.current = history;
  }, [mainTabs, sessionActive]);

  const mostRecentTab = useCallback((candidates: Tab[], excludeId?: string) => {
    const byKey = new Map(candidates.map(tab => [workbenchTabKey(tab), tab]));
    for (const key of recent.current) {
      const tab = byKey.get(key);
      if (tab && tab.id !== excludeId) return tab;
    }
  }, []);
  return { sessionTabs, sessionActive, mainTabs, visibleTabs, hostScope, mostRecentTab };
}
