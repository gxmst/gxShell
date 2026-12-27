import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { Tab } from "../types";
import type { LangKey } from "../i18n";
import { tabLabel } from "../utils/sessionIdentity";
import type { ShellCommand } from "../utils/shellIntegration";
import { compileAlertPatterns, LONG_COMMAND_MS, TerminalAlertTracker } from "../utils/terminalAlerts";
import { unseenTerminalOutput } from "../utils/terminalOutput";
import type { UseToastsResult } from "./useToasts";

function desktopAlert(title: string, body: string) {
  try {
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification(title, { body });
    }
  } catch { /* Native notifications are optional in embedded webviews. */ }
}

export function useTerminalAlerts({
  tabs, visible, keywords, automatic, tr, navigate, notify, recordActivity,
}: {
  tabs: Tab[];
  visible: MutableRefObject<Set<string>>;
  keywords?: string;
  automatic?: boolean;
  tr: (key: LangKey, params?: Record<string, string>) => string;
  navigate: (id: string, markerId?: number) => void;
} & Pick<UseToastsResult, "notify" | "recordActivity">) {
  const [tracker] = useState(() => new TerminalAlertTracker());
  const patterns = useMemo(() => compileAlertPatterns(keywords), [keywords]);
  const [commands, setCommands] = useState(() => new Map<string, ShellCommand>());
  const currentCommands = useRef(commands);
  currentCommands.current = commands;
  const [watchedTabIds, setWatchedTabIds] = useState<string[]>([]);
  const watched = useRef<string[]>([]);
  const offsets = useRef(new Map<string, number>());
  const currentTabs = useRef(tabs);
  currentTabs.current = tabs;
  const updateWatches = useCallback((ids: string[]) => {
    // Two commands can finish in one parser callback before React rerenders.
    watched.current = ids;
    setWatchedTabIds(ids);
  }, []);
  const toggleWatchTab = useCallback((id: string) => {
    if (watched.current.includes(id)) {
      updateWatches(watched.current.filter(item => item !== id));
      return;
    }
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "default") {
        void Notification.requestPermission().catch(() => {});
      }
    } catch { /* In-app alerts still work. */ }
    updateWatches([...watched.current, id]);
  }, [updateWatches]);

  useEffect(() => {
    const connected = new Set(tabs.filter(tab => tab.state === "connected").map(tab => tab.id));
    tracker.prune(connected);
    for (const id of offsets.current.keys()) if (!connected.has(id)) offsets.current.delete(id);
    const next = watched.current.filter(id => connected.has(id));
    if (next.length !== watched.current.length) updateWatches(next);
    setCommands(previous => {
      if ([...previous.keys()].every(id => connected.has(id))) return previous;
      return new Map([...previous].filter(([id]) => connected.has(id)));
    });
  }, [tabs, tracker, updateWatches]);

  const foreground = useCallback((id: string) =>
    document.visibilityState === "visible" && document.hasFocus() && visible.current.has(id), [visible]);

  const report = useCallback((tab: Tab, command?: ShellCommand) => {
    const id = tab.id;
    if (foreground(id)) return;
    const host = tabLabel(tab);
    const code = command?.exitCode;
    const text = !command ? tr("alertOutputQuiet", { host })
      : code === undefined ? tr("alertCommandUnknown", { host })
        : code === 0 ? tr("alertCommandSucceeded", { host })
          : tr("alertCommandFailed", { host, code: String(code) });
    const markerId = command?.markerId;
    notify({
      title: host, text, category: "terminal", scope: id, scopeLabel: host,
      tone: code === undefined ? "info" : code === 0 ? "success" : "error",
      dedupeKey: command ? undefined : "quiet",
      actions: [{
        id: "switch-tab", label: tr(markerId === undefined ? "switchToTab" : "shellShowOutput"),
        onClick: () => navigate(id, markerId),
      }],
    });
    desktopAlert(host, text);
  }, [foreground, navigate, notify, tr]);

  const onShellCommand = useCallback((id: string, command: ShellCommand | null) => {
    const tab = currentTabs.current.find(item => item.id === id);
    if (tab?.state !== "connected") return;
    setCommands(previous => {
      const next = new Map(previous);
      if (command) next.set(id, command);
      else next.delete(id);
      return next;
    });
    if (command?.finishedAt === undefined) return;
    const once = watched.current.includes(id);
    if (once) updateWatches(watched.current.filter(item => item !== id));
    if (once || (automatic && command.finishedAt - command.startedAt >= LONG_COMMAND_MS)) report(tab, command);
  }, [automatic, report, updateWatches]);

  const trackOutput = useCallback((id: string, data: string, offset?: number) => {
    if (!automatic && !watched.current.includes(id) && !patterns.length) return;
    if (offset !== undefined && Number.isSafeInteger(offset) && offset > 0) {
      const previous = offsets.current.get(id) || 0;
      if (offset <= previous) return;
      if (previous && patterns.length) data = unseenTerminalOutput(data, offset, previous);
      offsets.current.set(id, offset);
    }
    const match = tracker.recordOutput(id, data, Date.now(), patterns);
    if (!match || foreground(id)) return;
    const tab = currentTabs.current.find(item => item.id === id);
    const title = tab ? tabLabel(tab) : id;
    const msg = tr("alertKeywordMatched", { host: title, keyword: match.keyword });
    notify(msg, "info");
    recordActivity({
      title, text: match.excerpt || msg, tone: "warning", category: "terminal",
      scope: id, scopeLabel: title, dedupeKey: "alert-kw:" + match.keyword, toast: false,
      actions: [{ id: "switch-tab", label: tr("switchToTab"), onClick: () => navigate(id) }],
    });
    desktopAlert(title, msg);
  }, [automatic, foreground, navigate, notify, patterns, recordActivity, tr, tracker]);

  const watchQuiet = !!automatic || watchedTabIds.length > 0;
  useEffect(() => {
    if (!watchQuiet) return;
    // A busy shell can report several commands a second. Its updates must
    // not restart another terminal's quiet timer.
    const timer = window.setInterval(() => {
      for (const id of tracker.collectQuietSessions(Date.now(), watched.current)) {
        // An observed command has its own boundary. Silence never consumes
        // the watch, including on shells without integration.
        if (currentCommands.current.has(id) || (!automatic && !watched.current.includes(id))) continue;
        const tab = currentTabs.current.find(item => item.id === id);
        if (tab?.state === "connected") report(tab);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [automatic, watchQuiet, report, tracker]);

  return { commands, watchedTabIds, toggleWatchTab, onShellCommand, trackOutput };
}
