import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ListLocalDir, LocalHomeDir } from "../../../wailsjs/go/app/App";
import type { types } from "../../../wailsjs/go/models";
import { useRemoteListingCache } from "../../hooks/useSftp";
import { sortEntries } from "../../utils/sftpEntries";
import type { Toast } from "../../types";

export type Entry = types.LocalFile | types.RemoteFile;
export type Notify = (text: string, tone?: Toast["tone"]) => void;
type SortKey = "name" | "size";
type SortState = { key: SortKey; asc: boolean };

type Listing<T> = { scope: string; path: string; files: T[] };

const listLocal = (path: string) => ListLocalDir(path);

export function useLocalDirectory(notify: Notify) {
  return useDirectoryPane("local", LocalHomeDir, listLocal, notify);
}

// A file window owns one remote directory. The two layouts can keep their
// own sorting and selections without ever targeting different folders.
export function useRemoteDirectory(sessionId: string, notify: Notify, initialPath = "/") {
  const { read } = useRemoteListingCache();
  const list = useCallback(async (path: string, refresh: boolean) => {
    const { files, request } = read(sessionId, path, !refresh);
    return request ?? files ?? [];
  }, [read, sessionId]);
  return useDirectoryPane(sessionId, "/", list, notify, initialPath);
}

export function useDirectoryPane<T extends Entry>(
  scope: string, home: string | (() => Promise<string>), list: (path: string, refresh: boolean) => Promise<T[]>, notify: Notify,
  initialPath?: string,
) {
  const [listing, setListing] = useState<Listing<T>>();
  const [homePath, setHomePath] = useState("");
  const [draft, setDraft] = useState(initialPath || "");
  const [busy, setBusy] = useState(!!scope);
  const [error, setError] = useState("");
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
    setError("");
    setBusy(true);
    try {
      const sameDirectory = dir === committed.current;
      // A reconnected session may reuse its ID. Its first read, like F5,
      // must bypass entries from a previous connection.
      const entries = await list(dir, sameDirectory || !committed.current);
      if (revision !== request.current) return;
      const files = entries || [];
      if (!sameDirectory) setFilterText("");
      committed.current = dir;
      // Keep the first rendered result and its location together even when
      // the list resolves in the same tick as the opening click.
      setDraft(dir);
      setListing({ scope, path: dir, files });
      setSelected(previous => {
        if (!sameDirectory || !previous.size) return new Set();
        return new Set(files.filter(file => previous.has(file.path)).map(file => file.path));
      });
      if (!sameDirectory) anchor.current = undefined;
    } catch (error) {
      if (revision !== request.current) return;
      setDraft(committed.current || dir);
      if (committed.current && dir !== committed.current) notifyRef.current(String(error), "error");
      else setError(String(error));
    } finally {
      if (revision === request.current) setBusy(false);
    }
  }, [list, scope]);

  const loadHome = useCallback(async () => {
    const revision = ++request.current;
    setError("");
    setBusy(true);
    try {
      const dir = typeof home === "string" ? home : await home();
      if (revision !== request.current) return;
      setHomePath(dir);
      if (dir) await load(initialPath || dir);
      else setBusy(false);
    } catch (error) {
      if (revision !== request.current) return;
      setBusy(false);
      setError(String(error));
    }
  }, [home, initialPath, load]);

  useEffect(() => {
    committed.current = "";
    setListing(undefined);
    setHomePath("");
    setFilterText("");
    setDraft(initialPath || "");
    setError("");
    setSelected(new Set());
    anchor.current = undefined;
    if (scope) void loadHome();
    else setBusy(false);
    return invalidateRequests;
  }, [initialPath, invalidateRequests, loadHome, scope]);

  const retry = () => {
    const target = draft || path;
    if (target) void load(target);
    else void loadHome();
  };

  // A completed operation must never navigate back over a newer user request.
  const revision = request.current;
  const isCurrent = () => revision === request.current;
  const refresh = () => {
    if (ready && isCurrent()) void load(path);
  };
  const edit = (text: string) => {
    invalidateRequests();
    setBusy(false);
    setError("");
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
    homePath, path, draft, files, sorted, visible, busy, ready, load, edit, refresh, isCurrent, error, retry, notify,
    filter, setFilter, sort, toggleSort, selected, selectedEntries, select, toggleSelectAll, selectPaths,
  };
}
