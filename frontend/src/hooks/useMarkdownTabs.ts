import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { types } from "../../wailsjs/go/models";
import {
  CreateMarkdownFile,
  ListRemoteTextFilesInDir,
  ListTextFilesInDir,
  OpenRecentTextFile,
  OpenRemoteDocumentWindow,
  RestoreTextFiles,
  SelectTextFile,
  SetOpenMarkdownFiles,
} from "../../wailsjs/go/app/App";
import type { Drawer, MarkdownOpenTarget, RecentMarkdownItem, Tab } from "../types";
import { isWindowsPlatform } from "../utils/clipboard";
import { usePersistedState } from "./usePersistedState";
import { t } from "../i18n";
import { isRemoteSession, sessionProfile } from "../utils/sessionIdentity";
import { documentDirectory, isMarkdownPath } from "../utils/textFiles";

const normalizeLocalPath = (filePath: string) => filePath.replace(/\\/g, "/");
const localPathKey = (filePath: string) => {
  const normalized = normalizeLocalPath(filePath);
  return isWindowsPlatform() ? normalized.toLowerCase() : normalized;
};

const newMarkdownTabId = () => `text-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const fileNameFromPath = (filePath: string) => filePath.split(/[\\/]/).pop() || "Text file";

const readWorkspaceFiles = (): { paths: string[]; activePath: string } => {
  try {
    const parsed = JSON.parse(localStorage.getItem("gx:workspaceLocalFiles") || "[]");
    const paths = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 30) : [];
    return { paths, activePath: localStorage.getItem("gx:workspaceActiveLocalFile") || "" };
  } catch {
    return { paths: [], activePath: "" };
  }
};

const recentMarkdownId = (item: Omit<RecentMarkdownItem, "id" | "openedAt">) => {
  if (item.source === "local") return `local:${localPathKey(item.path)}`;
  return `remote:${item.endpointId || item.sessionId || ""}:${item.runtimeId || item.profileId || ""}:${item.path}`;
};

interface UseMarkdownTabsParams {
  standalone?: boolean;
  listSiblings?: boolean;
  tabs: Tab[];
  activeTab: string;
  profiles: types.Profile[];
  language: string;
  setTabs: Dispatch<SetStateAction<Tab[]>>;
  setActiveTab: (id: string) => void;
  restoreActiveTab?: (id: string) => void;
  setDrawer: (drawer: Drawer) => void;
  notify: (text: string, tone?: "info" | "error" | "success") => void;
}

export interface MarkdownTabs {
  // Includes tabs opened by native events before the next React commit.
  tabsRef: { readonly current: readonly Tab[] };
  markdownSiblings: string[];
  markdownSiblingsBusy: boolean;
  markdownSiblingsError: string;
  refreshMarkdownSiblings: () => Promise<void>;
  recentMarkdown: RecentMarkdownItem[];
  rememberRemote: (sessionID: string, path: string) => void;
  openMarkdownFile: (filePath: string) => Promise<void>;
  openRemoteMarkdownFile: (sessionID: string, remotePath: string) => Promise<void>;
  openMarkdownTarget: (target: MarkdownOpenTarget) => void;
  handleOpenMarkdown: () => Promise<void>;
  createMarkdown: (content?: string, copyOf?: string, encoding?: string) => Promise<void>;
  handleOpenRecentMarkdown: (item: RecentMarkdownItem) => Promise<void>;
  handleRemoveRecentMarkdown: (id: string) => void;
  handleOpenMarkdownSibling: (path: string, match?: Tab["documentMatch"]) => void;
}

// useMarkdownTabs owns the markdown/text-file tab surface that used to live
// inline in App: opening local and remote files (with de-duplication against
// existing tabs), the recent-files list, and the sibling list shown in the
// Files drawer. It keeps its own ref mirror of the current tabs so its
// callbacks read the latest tabs without being re-created on every tab change.
export function useMarkdownTabs({
  standalone = false,
  listSiblings = true,
  tabs,
  activeTab,
  profiles,
  language,
  setTabs,
  setActiveTab,
  restoreActiveTab,
  setDrawer,
  notify,
}: UseMarkdownTabsParams): MarkdownTabs {
  const [siblingListing, setSiblingListing] = useState({ key: "", files: [] as string[], busy: false, error: "" });
  const [created, setCreated] = useState(0);
  const siblingRequest = useRef(0);
  const [recentMarkdown, setRecentMarkdown] = usePersistedState<RecentMarkdownItem[]>("gx:recentMarkdown", []);
  const [workspaceFiles] = useState(() => standalone ? { paths: [], activePath: "" } : readWorkspaceFiles());
  const workspaceRestoreStarted = useRef(false);
  const documentOpened = useRef(false);
  const [workspaceRestoreReady, setWorkspaceRestoreReady] = useState(workspaceFiles.paths.length === 0);

  // Mirror the live tabs/activeTab in refs so callbacks can read the current
  // value without listing tabs as a dependency (which would rebuild every
  // callback on each keystroke of terminal output that touches a tab).
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;

  // Serialize tab reports so a slow earlier call cannot resurrect a closed tab.
  const reported = useRef<string[]>([]);
  const reporting = useRef(Promise.resolve());
  useEffect(() => {
    const paths = tabs.flatMap(tab => tab.type === "markdown" && tab.markdownSource !== "remote" && tab.filePath && isMarkdownPath(tab.filePath) ? [tab.filePath] : []);
    if (paths.length === reported.current.length && paths.every((path, i) => reported.current[i] === path)) return;
    reported.current = paths;
    reporting.current = reporting.current.then(() => SetOpenMarkdownFiles(paths)).catch(() => { reported.current = []; });
  }, [tabs]);

  useEffect(() => {
    if (workspaceRestoreStarted.current || workspaceFiles.paths.length === 0) return;
    // Explorer should win the first paint even with a long saved workspace.
    const restore = () => RestoreTextFiles(workspaceFiles.paths).then((restored) => {
      if (!restored?.length) return;
      const candidates: Tab[] = restored.map((filePath) => ({
        id: newMarkdownTabId(),
        profileId: "",
        title: fileNameFromPath(filePath),
        state: "connected",
        type: "markdown",
        markdownSource: "local",
        filePath,
      }));
      const merge = (current: Tab[]) => {
        const next = [...current];
        for (const candidate of candidates) {
          const normalized = localPathKey(candidate.filePath || "");
          const existing = next.find((tab) => tab.type === "markdown" && tab.filePath && localPathKey(tab.filePath) === normalized);
          if (!existing) next.push(candidate);
        }
        return next;
      };
      // Restore and an Explorer launch can resolve in one React batch.
      // Share the chosen tab IDs before either state update commits.
      tabsRef.current = merge(tabsRef.current);
      setTabs(merge);
      const activePath = localPathKey(workspaceFiles.activePath);
      if (activePath && !documentOpened.current) {
        const restoredActive = tabsRef.current.find((tab) => tab.type === "markdown" && tab.filePath && localPathKey(tab.filePath) === activePath);
        if (restoredActive) (restoreActiveTab || setActiveTab)(restoredActive.id);
      }
    }).catch((err) => {
      notify(String(err), "error");
    }).finally(() => {
      setWorkspaceRestoreReady(true);
    });
    if (new URLSearchParams(window.location.search).has('openDocument')) {
      const cancel = () => {
        window.removeEventListener('document-first-layout', resume);
        window.clearTimeout(timeout);
      };
      const resume = () => {
        cancel();
        workspaceRestoreStarted.current = true;
        void restore();
      };
      const timeout = window.setTimeout(resume, 1200);
      window.addEventListener('document-first-layout', resume);
      return cancel;
    }
    workspaceRestoreStarted.current = true;
    void restore();
  }, [notify, setActiveTab, setTabs, restoreActiveTab, workspaceFiles]);

  useEffect(() => {
    if (standalone || !workspaceRestoreReady) return;
    const localTabs = tabs.filter((tab) => tab.type === "markdown" && tab.markdownSource !== "remote" && tab.filePath);
    const paths = localTabs.map((tab) => tab.filePath as string);
    const active = localTabs.find((tab) => tab.id === activeTab);
    try {
      localStorage.setItem("gx:workspaceLocalFiles", JSON.stringify(paths));
      localStorage.setItem("gx:workspaceActiveLocalFile", active?.filePath || "");
    } catch {}
  }, [activeTab, tabs, workspaceRestoreReady, standalone]);

  const rememberMarkdown = useCallback((item: Omit<RecentMarkdownItem, "id" | "openedAt">) => {
    const nextItem: RecentMarkdownItem = {
      ...item,
      id: recentMarkdownId(item),
      openedAt: Date.now(),
    };
    setRecentMarkdown((prev) => [nextItem, ...prev.filter((old) => old.id !== nextItem.id)].slice(0, 30));
  }, [setRecentMarkdown]);

  const openMarkdownFile = useCallback(async (filePath: string, editOnOpen = false, documentMatch?: Tab["documentMatch"]) => {
    documentOpened.current = true;
    const normalizedPath = localPathKey(filePath);
    const existing = tabsRef.current.find((tab) => tab.type === "markdown" && tab.filePath && localPathKey(tab.filePath) === normalizedPath);
    rememberMarkdown({ source: "local", path: filePath, title: fileNameFromPath(filePath) });
    if (existing) {
      if (documentMatch) setTabs(current => current.map(tab => tab.id === existing.id ? { ...tab, documentMatch } : tab));
      setActiveTab(existing.id);
      setDrawer("documents");
      return;
    }

    const fileName = fileNameFromPath(filePath);
    const newTab: Tab = {
      id: newMarkdownTabId(),
      profileId: "",
      title: fileName,
      state: "connected",
      type: "markdown",
      markdownSource: "local",
      editOnOpen,
      documentMatch,
      filePath
    };

    if (typeof performance.mark === 'function') performance.mark('open-' + newTab.id);
    tabsRef.current = [...tabsRef.current, newTab];
    setTabs(prev => [...prev, newTab]);
    setActiveTab(newTab.id);
    setDrawer("documents");
  }, [rememberMarkdown, setActiveTab, setTabs, setDrawer]);

  const createMarkdown = useCallback(async (content = "", copyOf = "", encoding = "") => {
    try {
      const path = await CreateMarkdownFile(content, copyOf, encoding);
      if (!path) return;
      await openMarkdownFile(path, !copyOf);
      setCreated(n => n + 1);
    } catch (err) {
      notify(String(err), "error");
    }
  }, [notify, openMarkdownFile]);

  const rememberRemote = useCallback((sessionID: string, remotePath: string) => {
    const sessionTab = tabsRef.current.find((tab) => tab.id === sessionID);
    const profile = sessionTab && sessionProfile(sessionTab, profilesRef.current.find((item) => item.id === sessionTab.profileId));
    rememberMarkdown({
      source: "remote",
      path: remotePath,
      title: fileNameFromPath(remotePath),
      sessionId: sessionID,
      profileId: sessionTab?.profileId,
      runtimeId: sessionTab?.runtimeId,
      endpointId: sessionTab?.endpointId,
      host: profile ? `${profile.username}@${profile.host}${profile.port && profile.port !== 22 ? `:${profile.port}` : ""}` : sessionTab?.title,
    });
  }, [rememberMarkdown]);

  const openRemoteMarkdownFile = useCallback(async (sessionID: string, remotePath: string, documentMatch?: Tab["documentMatch"]) => {
    documentOpened.current = true;
    const sessionTab = tabsRef.current.find((tab) => tab.id === sessionID);
    const existing = tabsRef.current.find((tab) => (
      tab.type === "markdown" &&
      tab.markdownSource === "remote" &&
      tab.remoteSessionId === sessionID &&
      tab.remotePath === remotePath
    ));
    rememberRemote(sessionID, remotePath);
    if (existing) {
      if (documentMatch) setTabs(current => current.map(tab => tab.id === existing.id ? { ...tab, documentMatch } : tab));
      setActiveTab(existing.id);
      setDrawer("documents");
      return;
    }

    const newTab: Tab = {
      id: newMarkdownTabId(),
      profileId: sessionTab?.profileId || "",
      endpointId: sessionTab?.endpointId,
      host: sessionTab?.host,
      username: sessionTab?.username,
      port: sessionTab?.port,
      title: fileNameFromPath(remotePath),
      state: "connected",
      type: "markdown",
      markdownSource: "remote",
      documentMatch,
      remotePath,
      remoteSessionId: sessionID,
    };

    tabsRef.current = [...tabsRef.current, newTab];
    setTabs(prev => [...prev, newTab]);
    setActiveTab(newTab.id);
    setDrawer("documents");
  }, [rememberRemote, setActiveTab, setTabs, setDrawer]);

  const openMarkdownTarget = useCallback((target: MarkdownOpenTarget) => {
    const match = target.heading ? { heading: target.heading } : undefined;
    if (target.source === "remote") {
      openRemoteMarkdownFile(target.sessionId, target.path, match);
    } else {
      openMarkdownFile(target.path, false, match);
    }
  }, [openMarkdownFile, openRemoteMarkdownFile]);

  const handleOpenMarkdown = useCallback(async () => {
    try {
      const filePath = await SelectTextFile();
      if (filePath) {
        openMarkdownFile(filePath);
      }
    } catch (err) {
      notify(String(err), "error");
    }
  }, [openMarkdownFile, notify]);

  const handleOpenRecentMarkdown = useCallback(async (item: RecentMarkdownItem) => {
    try {
      if (item.source === "local") {
        const allowed = await OpenRecentTextFile(item.path);
        if (allowed) openMarkdownFile(allowed);
        return;
      }

      const candidates = tabsRef.current.filter(tab => isRemoteSession(tab) && (!item.endpointId || item.endpointId === tab.endpointId));
      const liveSession = candidates.find(tab => tab.id === item.sessionId)
        || candidates.find(tab => item.endpointId && tab.profileId === item.profileId && (!item.runtimeId || tab.runtimeId === item.runtimeId));
      if (!liveSession) {
        notify(t(language, "connectServerFirstTextFile"), "info");
        return;
      }
      await OpenRemoteDocumentWindow(liveSession.id, item.path);
    } catch (err) {
      notify(String(err), "error");
    }
  }, [notify, openMarkdownFile, language]);

  const handleRemoveRecentMarkdown = useCallback((id: string) => {
    setRecentMarkdown((prev) => prev.filter((item) => item.id !== id));
  }, [setRecentMarkdown]);

  const handleOpenMarkdownSibling = useCallback((path: string, match?: Tab["documentMatch"]) => {
    const active = tabsRef.current.find((tab) => tab.id === activeTabRef.current);
    if (active?.type === "markdown" && active.markdownSource === "remote" && active.remoteSessionId) {
      openRemoteMarkdownFile(active.remoteSessionId, path);
      return;
    }
    openMarkdownFile(path, false, match);
  }, [openMarkdownFile, openRemoteMarkdownFile]);

  // Folder identity includes the remote session, so an old listing can never
  // appear under another server. Moving between siblings reuses the same list.
  const activeMarkdownKey = useMemo(() => {
    if (!listSiblings) return "";
    const active = tabs.find(t => t.id === activeTab);
    if (active?.type !== "markdown") return "";
    if (active.markdownSource === "remote" && active.remoteSessionId && active.remotePath) {
      return JSON.stringify(["remote", active.remoteSessionId, documentDirectory(active.remotePath)]);
    }
    if (active.filePath) return JSON.stringify(["local", localPathKey(documentDirectory(active.filePath))]);
    return "";
  }, [activeTab, tabs, listSiblings]);

  const activeFolderRef = useRef(activeMarkdownKey);
  activeFolderRef.current = activeMarkdownKey;
  const refreshMarkdownSiblings = useCallback(async () => {
    const key = activeFolderRef.current;
    if (!key) return;
    const request = ++siblingRequest.current;
    const active = tabsRef.current.find(t => t.id === activeTabRef.current);
    setSiblingListing((current) => ({ key, files: current.key === key ? current.files : [], busy: true, error: "" }));
    try {
      const files = active?.markdownSource === "remote"
        ? await ListRemoteTextFilesInDir(active.remoteSessionId!, active.remotePath!)
        : await ListTextFilesInDir(active!.filePath!);
      if (request === siblingRequest.current && key === activeFolderRef.current) {
        setSiblingListing({ key, files: files || [], busy: false, error: "" });
      }
    } catch (err) {
      if (request === siblingRequest.current && key === activeFolderRef.current) {
        setSiblingListing({ key, files: [], busy: false, error: String(err) });
      }
    }
  }, []);

  useEffect(() => {
    void refreshMarkdownSiblings();
    return () => { siblingRequest.current += 1; };
  }, [activeMarkdownKey, refreshMarkdownSiblings, created]);

  const currentListing = siblingListing.key === activeMarkdownKey ? siblingListing : null;

  return {
    tabsRef,
    markdownSiblings: activeMarkdownKey ? currentListing?.files || [] : [],
    markdownSiblingsBusy: !!activeMarkdownKey && (currentListing?.busy ?? true),
    markdownSiblingsError: activeMarkdownKey ? currentListing?.error || "" : "",
    refreshMarkdownSiblings,
    recentMarkdown,
    rememberRemote,
    openMarkdownFile,
    openRemoteMarkdownFile,
    openMarkdownTarget,
    createMarkdown,
    handleOpenMarkdown,
    handleOpenRecentMarkdown,
    handleRemoveRecentMarkdown,
    handleOpenMarkdownSibling,
  };
}
