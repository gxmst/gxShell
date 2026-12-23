import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { types } from "../../../wailsjs/go/models";
import type { Toast } from "../../types";

export type Entry = types.LocalFile | types.RemoteFile;
export type Notify = (text: string, tone?: Toast["tone"]) => void;
type SortKey = "name" | "size";
type SortState = { key: SortKey; asc: boolean };

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function sortEntries<T extends Entry>(entries: T[], sort: SortState) {
  const factor = sort.asc ? 1 : -1;
  return entries.slice().sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    if (sort.key === "size" && !a.isDir && !b.isDir && a.size !== b.size) return (a.size - b.size) * factor;
    return byName.compare(a.name, b.name) * factor;
  });
}

type Listing<T> = { scope: string; path: string; files: T[] };

export function useDirectoryPane<T extends Entry>(
  scope: string, home: string | (() => Promise<string>), list: (path: string) => Promise<T[]>, notify: Notify,
) {
  const [listing, setListing] = useState<Listing<T>>();
  const [homePath, setHomePath] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilterText] = useState("");
  const [sort, setSort] = useState<SortState>({ key: "name", asc: true });
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string>();
  const request = useRef(0);
  const invalidateRequests = useCallback(() => {
    request.current++;
  }, []);
  const committed = useRef("");
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const path = listing?.scope === scope ? listing.path : "";
  const files = useMemo(() => listing?.scope === scope ? listing.files : [], [listing, scope]);
  const ready = !!path && path === draft && !busy;
  const sorted = useMemo(() => sortEntries(files, sort), [files, sort]);
  const visible = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    return q ? sorted.filter(item => item.name.toLocaleLowerCase().includes(q)) : sorted;
  }, [sorted, filter]);
  const selectedEntries = useMemo(() => selected.size
    ? visible.filter(entry => selected.has(entry.path)) : [], [visible, selected]);
  const setFilter = (value: string) => {
    setFilterText(value);
    anchor.current = undefined;
    // Clearing a filter must not restore a previously hidden selection.
    const q = value.trim().toLocaleLowerCase();
    if (q && selected.size) {
      setSelected(new Set(selectedEntries.filter(entry => entry.name.toLocaleLowerCase().includes(q)).map(entry => entry.path)));
    }
  };

  const load = useCallback(async (dir: string) => {
    if (!scope || !dir) return;
    const revision = ++request.current;
    setDraft(dir);
    setBusy(true);
    try {
      const entries = await list(dir);
      if (revision !== request.current) return;
      committed.current = dir;
      setListing({ scope, path: dir, files: entries || [] });
      setSelected(new Set());
      anchor.current = undefined;
    } catch (error) {
      if (revision !== request.current) return;
      setDraft(committed.current || dir);
      notifyRef.current(String(error), "error");
    } finally {
      if (revision === request.current) setBusy(false);
    }
  }, [list, scope]);

  useEffect(() => {
    const revision = ++request.current;
    committed.current = "";
    setListing(undefined);
    setHomePath("");
    setDraft("");
    setSelected(new Set());
    anchor.current = undefined;
    setBusy(!!scope);
    if (scope) {
      const initial = typeof home === "string" ? Promise.resolve(home) : home();
      void initial.then(dir => {
        if (revision !== request.current) return;
        setHomePath(dir);
        if (dir) void load(dir);
        else setBusy(false);
      }).catch(error => {
        if (revision !== request.current) return;
        setBusy(false);
        notifyRef.current(String(error), "error");
      });
    }
    return invalidateRequests;
  }, [home, invalidateRequests, load, scope]);

  // A completed operation must never navigate back over a newer user request.
  const revision = request.current;
  const isCurrent = () => revision === request.current;
  const refresh = () => {
    if (ready && isCurrent()) void load(path);
  };
  const edit = (text: string) => {
    invalidateRequests();
    setBusy(false);
    setDraft(text);
  };
  const toggleSort = (key: SortKey) => setSort(prev => ({ key, asc: prev.key !== key || !prev.asc }));
  const select = (entry: T, index: number, event: Pick<React.MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">) => {
    const additive = event.ctrlKey || event.metaKey;
    const from = event.shiftKey ? visible.findIndex(item => item.path === anchor.current) : -1;
    const next = additive ? new Set(selected) : new Set<string>();
    if (event.shiftKey && from >= 0) {
      const range = visible.slice(Math.min(from, index), Math.max(from, index) + 1);
      range.forEach(item => next.add(item.path));
    } else {
      anchor.current = entry.path;
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
    }
    setSelected(next);
  };
  const toggleSelectAll = () => {
    const paths = visible.filter(entry => !entry.isDir).map(entry => entry.path);
    setSelected(new Set(paths.every(key => selected.has(key)) ? [] : paths));
    anchor.current = undefined;
  };
  const selectPaths = (paths: string[]) => {
    const visibleSet = new Set(visible.map(entry => entry.path));
    setSelected(new Set(paths.filter(p => visibleSet.has(p))));
    anchor.current = undefined;
  };

  return {
    homePath, path, draft, files, visible, busy, ready, load, edit, refresh, isCurrent,
    filter, setFilter, sort, toggleSort, selected, selectedEntries, select, toggleSelectAll, selectPaths,
  };
}
