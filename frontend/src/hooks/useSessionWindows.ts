import { useCallback, useRef } from "react";
import { ReopenSessionPanels } from "../../wailsjs/go/app/App";
import { usePersistedState } from "./usePersistedState";

export function useSessionWindows(notify: (message: string, tone: "error") => void) {
  const [floatingTabIds, setFloatingTabIds] = usePersistedState<string[]>("gx:floatingTabIds", []);
  const floatingTabIdsRef = useRef(floatingTabIds);
  floatingTabIdsRef.current = floatingTabIds;

  const detach = useCallback((id: string) => {
    setFloatingTabIds(ids => ids.includes(id) ? ids : [...ids, id]);
  }, [setFloatingTabIds]);

  const dock = useCallback((ids: string[]) => {
    setFloatingTabIds(current => {
      const next = current.filter(id => !ids.includes(id));
      return next.length === current.length ? current : next;
    });
  }, [setFloatingTabIds]);

  const prune = useCallback((live: Set<string>) => {
    setFloatingTabIds(current => current.every(id => live.has(id)) ? current : current.filter(id => live.has(id)));
  }, [setFloatingTabIds]);

  const onSessionReplaced = useCallback((oldID: string, newID: string) => {
    // Update in the same batch as the tab replacement. Even a single render
    // with a docked replacement would include it in the broadcast target set.
    setFloatingTabIds(current => {
      if (!current.includes(oldID)) return current;
      return [...new Set(current.map(id => id === oldID ? newID : id))];
    });
    void ReopenSessionPanels(oldID, newID).catch(error => notify(String(error), "error"));
  }, [notify, setFloatingTabIds]);

  return { floatingTabIds, floatingTabIdsRef, detach, dock, prune, onSessionReplaced };
}
