import { useCallback, useEffect, useRef, useState } from "react";
import { ListRemoteDir } from "../../wailsjs/go/app/App";
import { types } from "../../wailsjs/go/models";
import type { Tab } from "../types";
import { isRemoteSession } from "../utils/sessionIdentity";

type SftpView = {
  sessionId: string;
  path: string;
  files: types.RemoteFile[];
  busy: boolean;
  error?: string;
};

const MAX_CACHE_ENTRIES = 30;
const CACHE_TTL_MS = 15_000;

// Both file windows and the workbench reuse fresh directory reads. A forced
// refresh supersedes any read started before a file operation.
export function useRemoteListingCache() {
  const fileCache = useRef(new Map<string, { files: types.RemoteFile[]; savedAt: number }>());
  const pending = useRef(new Map<string, Promise<types.RemoteFile[]>>());

  const remember = useCallback((key: string, files: types.RemoteFile[]) => {
    const cache = fileCache.current;
    cache.delete(key);
    cache.set(key, { files, savedAt: Date.now() });
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value as string | undefined;
      if (oldest == null) break;
      cache.delete(oldest);
    }
  }, []);

  const read = useCallback((sessionId: string, path: string, useCache: boolean) => {
    const cacheKey = `${sessionId}:${path}`;
    const cached = fileCache.current.get(cacheKey);
    if (useCache && cached && Date.now() - cached.savedAt < CACHE_TTL_MS) {
      return { files: cached.files, request: undefined };
    }
    if (!useCache) {
      // Explicit refreshes also follow mutations: invalidate sibling listings
      // so returning to a parent cannot resurrect a renamed/deleted entry.
      for (const key of fileCache.current.keys()) {
        if (key.startsWith(`${sessionId}:`)) fileCache.current.delete(key);
      }
      for (const key of pending.current.keys()) {
        if (key.startsWith(`${sessionId}:`)) pending.current.delete(key);
      }
    }
    let request = pending.current.get(cacheKey);
    if (!request) {
      request = ListRemoteDir(sessionId, path).then(entries => {
        const files = entries || [];
        if (pending.current.get(cacheKey) === request) remember(cacheKey, files);
        return files;
      }).finally(() => {
        if (pending.current.get(cacheKey) === request) pending.current.delete(cacheKey);
      });
      pending.current.set(cacheKey, request);
    }
    return { files: cached?.files, request };
  }, [remember]);

  return { read, fileCache };
}

export function useSftp(active?: Tab, drawer?: string, notify?: (text: string, tone?: "info" | "error" | "success") => void) {
  const activeSessionId = isRemoteSession(active) ? active.id : "";
  const [view, setView] = useState<SftpView>({ sessionId: "", path: ".", files: [], busy: false });
  const { read, fileCache } = useRemoteListingCache();
  const sessionPaths = useRef(new Map<string, string>());
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const activeSessionRef = useRef(activeSessionId);
  const fetchSeq = useRef(0);
  const pendingPath = useRef<{ sessionId: string; path: string } | null>(null);
  const viewPathRef = useRef(".");

  // Update the identity ref during render so an old promise can never publish
  // another session's listing in the render before the reset effect runs.
  if (activeSessionRef.current !== activeSessionId) {
    activeSessionRef.current = activeSessionId;
    fetchSeq.current += 1;
  }

  const refreshSftp = useCallback(async (requestedPath?: string, requestedSessionId?: string, preferCache = false) => {
    const sessionId = requestedSessionId || activeSessionRef.current;
    if (!sessionId) return;
    const path = requestedPath ?? viewPathRef.current;

    // A terminal link may select a different tab and request its folder in the
    // same tick. Preserve that target until the active-session reset consumes
    // it; the request below is still guarded from publishing too early.
    if (requestedSessionId && requestedSessionId !== activeSessionRef.current) {
      pendingPath.current = { sessionId, path };
    }

    const useCache = preferCache || (requestedPath !== undefined && path !== viewPathRef.current);
    const seq = ++fetchSeq.current;
    const { files: cached, request } = read(sessionId, path, useCache);
    sessionPaths.current.delete(sessionId);
    sessionPaths.current.set(sessionId, path);
    if (sessionPaths.current.size > MAX_CACHE_ENTRIES) sessionPaths.current.delete(sessionPaths.current.keys().next().value!);
    if (sessionId === activeSessionRef.current) {
      viewPathRef.current = path;
      setView(current => ({
        sessionId, path, busy: !!request,
        files: cached ?? (current.sessionId === sessionId && current.path === path ? current.files : []),
      }));
    }

    if (!request) return;
    try {
      const files = await request;
      if (seq !== fetchSeq.current || sessionId !== activeSessionRef.current) return;
      viewPathRef.current = path;
      setView({ sessionId, path, files, busy: false });
    } catch (err) {
      if (seq !== fetchSeq.current || sessionId !== activeSessionRef.current) return;
      const error = String(err);
      setView(current => current.sessionId === sessionId && current.path === path ? { ...current, error, busy: false } : current);
      notifyRef.current?.(error, "error");
    }
  }, [read]);

  useEffect(() => {
    fetchSeq.current += 1;
    if (!activeSessionId) {
      pendingPath.current = null;
      viewPathRef.current = ".";
      setView({ sessionId: "", path: ".", files: [], busy: false });
      return;
    }

    // Restore each server's last directory before the drawer effect runs.
    {
      const pending = pendingPath.current?.sessionId === activeSessionId ? pendingPath.current : null;
      pendingPath.current = null;
      // If an explicit terminal-link request already published its target in
      // this commit, preserve it instead of resetting that just-requested path.
      const path = pending?.path || sessionPaths.current.get(activeSessionId) || ".";
      viewPathRef.current = path;
      setView({ sessionId: activeSessionId, path, files: fileCache.current.get(`${activeSessionId}:${path}`)?.files || [], busy: false });
    }
  }, [activeSessionId, fileCache]);

  useEffect(() => {
    if (drawer === "sftp" && activeSessionId) {
      void refreshSftp(viewPathRef.current, activeSessionId, true);
    }
  }, [drawer, activeSessionId, refreshSftp]);

  // Derive a blank view immediately on identity changes. This prevents even a
  // single render of server A's files under server B's title.
  const isolated: SftpView = view.sessionId === activeSessionId
    ? view
    : { sessionId: activeSessionId, path: ".", files: [], busy: false };

  return {
    remotePath: isolated.path,
    remoteFiles: isolated.files,
    remoteError: isolated.error,
    sftpBusy: isolated.busy,
    refreshSftp,
  };
}
