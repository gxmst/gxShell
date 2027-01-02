import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Activity, ArrowLeftToLine, FolderOpen, Minus, Plus, RefreshCw, Search } from "lucide-react";
import { DockTerminalWindow, OpenSessionPanel } from "../../../wailsjs/go/app/App";
import type { types } from "../../../wailsjs/go/models";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { useTerminal, type TerminalPasteRequest, type TerminalSnapshot, type AppContextMenu } from "../../hooks/useTerminal";
import { readInitialWindowLang, readInitialWindowTheme, syncDocumentTheme } from "../../hooks/useSubWindowSettings";
import { useWindowReveal } from "../../hooks/useWindowReveal";
import { useTerminalOutputFlow, useTerminalOutputReplay } from "../../hooks/useTerminalOutputFlow";
import { TerminalSearchModal } from "../modals/SearchModals";
import { TerminalEncoding } from "../TerminalArea/TerminalEncoding";
import { PasteConfirmDialog } from "../modals/PasteConfirmDialog";
import { isHostTerminal } from "../../utils/sessionIdentity";
import { normalizeAppTheme, stateClass } from "../../utils/format";
import { t } from "../../i18n";
import { terminalChannel, type TerminalMessage, type ViewInfo } from "./channel";
import "../../styles/terminal-core.css";
import { useToasts } from "../../hooks/useToasts";
import { ContextMenu } from "../ContextMenu";
import { ToastStack } from "../ToastStack";
import "./native-terminal.css";

function readInitialTerminalHints(): { title: string; isLocal: boolean } {
  try {
    const qs = new URLSearchParams(window.location.search);
    return {
      title: qs.get("title") || "",
      isLocal: qs.get("local") === "1",
    };
  } catch {
    return { title: "", isLocal: false };
  }
}

export function NativeTerminal({ id }: { id: string }) {
  const [fallbackTheme] = useState<string>(readInitialWindowTheme);
  const [fallbackLang] = useState<string>(readInitialWindowLang);
  const [hints] = useState(readInitialTerminalHints);
  const [info, setInfo] = useState<ViewInfo | null>(null);
  const [liveState, setLiveState] = useState<string>("");
  const [reconnecting, setReconnecting] = useState(false);
  const [snapshot, setSnapshot] = useState<TerminalSnapshot | null>(null);
  const [screenReady, setScreenReady] = useState(false);
  const [revealFallback, setRevealFallback] = useState(false);
  const [dims, setDims] = useState<{ cols: number; rows: number } | null>(null);
  const [paste, setPaste] = useState<TerminalPasteRequest | null>(null);
  const [menu, setMenu] = useState<AppContextMenu | null>(null);
  const { notify, toasts, dismissToast, setToastsPaused } = useToasts({ attentionDurationMs: 9000 });
  const [client] = useState(() => crypto.randomUUID());
  const channel = useRef<BroadcastChannel | null>(null);
  const queue = useRef<string[]>([]);
  const directQueue = useRef<Array<{ data: string; seq?: number; outputOffset?: number }>>([]);
  const snapshotSeq = useRef<number | null>(null);
  const hydrated = useRef(false);
  const grid = useCallback((cols: number, rows: number) => {
    setDims(prev => (prev && prev.cols === cols && prev.rows === rows ? prev : { cols, rows }));
    channel.current?.postMessage({ kind: "grid", cols, rows });
  }, []);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<{ index: number; count: number }>();
  const acknowledgeOutput = useTerminalOutputFlow();
  const terminal = useTerminal(id, true, info?.settings ?? null, notify, {
    setContextMenu: setMenu, onPasteRequest: setPaste, onGridChange: grid,
    getSessionProdInfo: () => ({ isProd: !!info?.isProd, name: info?.target || info?.title }),
    onSearchResults: (_, index, count) => setMatches({ index, count }),
    onOutputConsumed: acknowledgeOutput,
  });
  const { terminalHosts, runtimeReady, restoreScreen, writeOutput, disposeTerminal, getDimensions, adjustFontSize, resetFontSize, focusTerminal } = terminal;
  const wasSearching = useRef(false);
  useEffect(() => {
    // Wait for the modal to unregister before returning keyboard input to xterm.
    if (wasSearching.current && !searchOpen) focusTerminal(id);
    wasSearching.current = searchOpen;
  }, [searchOpen, id, focusTerminal]);
  const hostElement = useRef<HTMLDivElement | null>(null);
  const register = useCallback((element: HTMLDivElement | null) => {
    hostElement.current = element;
    terminalHosts.current[id] = element;
  }, [terminalHosts, id]);

  const themeName = normalizeAppTheme(info?.settings.themeName || fallbackTheme);
  const lang = info?.settings.language || fallbackLang;

  useEffect(() => {
    syncDocumentTheme(themeName);
  }, [themeName]);

  useEffect(() => {
    const timer = window.setTimeout(() => setRevealFallback(true), 180);
    return () => window.clearTimeout(timer);
  }, []);

  const entered = useWindowReveal(screenReady || revealFallback);

  useEffect(() => {
    let live = true;
    const onSessionEvent = (session?: types.SessionInfo) => {
      if (!live || !session || session.id !== id) return;
      setLiveState(session.state);
      if (session.state === "connected") setReconnecting(false);
    };
    const offs = ["terminal:connected", "terminal:disconnected", "terminal:connecting"].map((event) => {
      try {
        return EventsOn(event, onSessionEvent);
      } catch {
        return () => undefined;
      }
    });
    return () => {
      live = false;
      offs.forEach((off) => off());
    };
  }, [id]);

  const receiveTerminalOutput = useTerminalOutputReplay([id], (_, data, seq, outputOffset) => {
    const boundary = snapshotSeq.current;
    if (hydrated.current) {
      if (boundary !== null && typeof seq === "number" && seq <= boundary) return;
      writeOutput(id, data, seq, outputOffset);
    } else {
      directQueue.current.push({ data, seq, outputOffset });
    }
  });

  useEffect(() => {
    let live = true;
    const onDirectData = (payload?: { sessionId?: string; data?: string; seq?: number; outputOffset?: number }) => {
      if (!live || !payload || payload.sessionId !== id || typeof payload.data !== "string") return;
      receiveTerminalOutput(id, payload.data, payload.seq, payload.outputOffset);
    };
    let offData: (() => void) | undefined;
    try {
      offData = EventsOn("terminal:data", onDirectData);
    } catch {
      /* runtime absent in tests */
    }
    return () => {
      live = false;
      offData?.();
    };
  }, [id, receiveTerminalOutput]);

  useEffect(() => {
    terminalHosts.current[id] = hostElement.current;
    const port = terminalChannel(id);
    channel.current = port;
    const ready = () => port.postMessage({ kind: "ready", client });
    const timer = window.setInterval(ready, 160);
    port.onmessage = ({ data }: MessageEvent<TerminalMessage>) => {
      if (data.kind === "screen" && data.client === client) {
        clearInterval(timer);
        hydrated.current = false;
        queue.current = [];
        const boundary = typeof data.snapshot.seq === "number" ? data.snapshot.seq : null;
        snapshotSeq.current = boundary;
        if (boundary !== null) {
          directQueue.current = directQueue.current.filter((item) => item.seq === undefined || item.seq > boundary);
        }
        setInfo(data.info);
        setLiveState(data.info.state || "");
        setSnapshot(data.snapshot);
      } else if (data.kind === "output") {
        if (hydrated.current) writeOutput(id, data.data);
        else queue.current.push(data.data);
      } else if (data.kind === "info") {
        setInfo(old => old ? data.info : old);
        if (data.info.state) setLiveState(data.info.state);
      } else if (data.kind === "reconnect-finished") {
        setReconnecting(false);
        if (data.error) notify(data.error, "error");
      }
    };
    ready();
    return () => { clearInterval(timer); channel.current = null; port.close(); disposeTerminal(id); };
  }, [id, client, terminalHosts, writeOutput, disposeTerminal, notify]);

  useEffect(() => {
    if (!snapshot || !runtimeReady) return;
    let live = true;
    restoreScreen(id, snapshot, () => {
      if (!live) return;
      hydrated.current = true;
      const boundary = snapshotSeq.current;
      for (const item of directQueue.current) {
        if (boundary !== null && typeof item.seq === "number" && item.seq <= boundary) continue;
        writeOutput(id, item.data, item.seq, item.outputOffset);
      }
      directQueue.current = [];
      for (const chunk of queue.current) writeOutput(id, chunk);
      queue.current = [];
      const currentDims = getDimensions(id);
      if (currentDims && currentDims.cols > 0) setDims(currentDims);
      setScreenReady(true);
      channel.current?.postMessage({ kind: "restored", client } satisfies TerminalMessage);
    });
    return () => { live = false; };
  }, [id, client, snapshot, runtimeReady, restoreScreen, writeOutput, getDimensions]);

  const state = info ? (liveState || info.state || "disconnected") : "restoring";
  const displayTitle = info?.title || hints.title || "gxShell";
  const target = info?.target || displayTitle;
  const hostTerminal = isHostTerminal({ id, local: hints.isLocal });
  const canReconnect = hostTerminal && (state === "disconnected" || state === "error");
  const stateLabel =
    state === "connected" ? t(lang, "serverStatusConnected")
    : state === "connecting" ? t(lang, "terminalStateConnecting")
    : state === "reconnecting" ? t(lang, "terminalStateReconnecting")
    : state === "restoring" ? t(lang, "terminalStateRestoring")
    : state === "error" ? t(lang, "terminalStateError")
    : t(lang, "terminalStateDisconnected");

  const handleReconnect = () => {
    if (reconnecting || !channel.current) return;
    setReconnecting(true);
    // Only the workbench owns the tab and can replace its native window ID.
    channel.current.postMessage({ kind: "reconnect" } satisfies TerminalMessage);
  };

  return (
    <div
      className="app-shell native-terminal"
      data-theme={themeName}
      data-window-entered={entered ? "true" : "false"}
      onKeyDownCapture={event => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey) {
          const lower = event.key.toLowerCase();
          if (lower === "f" && !paste) {
            event.preventDefault();
            event.stopPropagation();
            setSearchOpen(true);
          } else if (event.key === "=" || event.key === "+") {
            event.preventDefault();
            adjustFontSize?.(1);
          } else if (event.key === "-") {
            event.preventDefault();
            adjustFontSize?.(-1);
          } else if (event.key === "0") {
            event.preventDefault();
            resetFontSize?.();
          }
        }
      }}
    >
      <div className="window-stage">
        <header className="native-terminal-bar">
          <div className="native-terminal-identity">
            <span className={clsx("status-dot", stateClass(state))} />
            <span className="native-terminal-title">{displayTitle}</span>
          </div>
          <div className="native-terminal-actions">
            {canReconnect && (
              <button
                type="button"
                className="native-terminal-btn native-terminal-btn-warn"
                aria-label={t(lang, "reconnect")} title={t(lang, "reconnect")}
                disabled={reconnecting}
                onClick={handleReconnect}
              >
                <RefreshCw size={12} />
                <span>{t(lang, "reconnect")}</span>
              </button>
            )}
            {hostTerminal && (
              <>
                <button
                  type="button"
                  className="native-terminal-btn"
                  title={t(lang, "files")} aria-label="SFTP"
                  disabled={state !== "connected" || reconnecting}
                  onClick={() => void OpenSessionPanel("sftp", id, `${displayTitle} · SFTP`).catch(error => notify(String(error), "error"))}
                >
                  <FolderOpen size={12} />
                  <span>SFTP</span>
                </button>
                <button
                  type="button"
                  className="native-terminal-btn"
                  title={t(lang, "monitor")} aria-label={t(lang, "monitor")}
                  disabled={state !== "connected" || reconnecting}
                  onClick={() => void OpenSessionPanel("monitor", id, `${displayTitle} · ${t(lang, "monitor")}`).catch(error => notify(String(error), "error"))}
                >
                  <Activity size={12} />
                  <span>{t(lang, "monitor")}</span>
                </button>
              </>
            )}
            <div className="native-terminal-zoom-group" role="group" aria-label={t(lang, "terminalZoomReset")}>
              <button
                type="button"
                className="native-terminal-icon-btn"
                aria-label={t(lang, "terminalZoomOut")}
                title={`${t(lang, "terminalZoomOut")} (Ctrl+-)`}
                onClick={() => adjustFontSize?.(-1)}
              >
                <Minus size={12} />
              </button>
              <button
                type="button"
                className="native-terminal-icon-btn"
                aria-label={t(lang, "terminalZoomIn")}
                title={`${t(lang, "terminalZoomIn")} (Ctrl+=)`}
                onClick={() => adjustFontSize?.(1)}
              >
                <Plus size={12} />
              </button>
            </div>
            <button type="button" className="native-terminal-btn" aria-label={t(lang, "search")} title={`${t(lang, "search")} (Ctrl+F)`} onClick={() => setSearchOpen(true)}>
              <Search size={13} />
              <span>{t(lang, "search")}</span>
            </button>
            <button type="button" className="native-terminal-btn native-terminal-btn-accent" title={t(lang, "dockTerminal")} aria-label={t(lang, "dockTerminal")} onClick={() => void DockTerminalWindow().catch(error => notify(String(error), "error"))}>
              <ArrowLeftToLine size={13} />
              <span>{t(lang, "dockTerminal")}</span>
            </button>
          </div>
        </header>
        <div className="native-terminal-host terminal-host" ref={register} />
        <footer className="terminal-statusbar" data-state={state}>
          <span className="tsb-seg tsb-state" title={stateLabel}>
            <span className="tsb-dot" />
            <span>{stateLabel}</span>
          </span>
          {target && <>
            <span className="tsb-sep" />
            <span className="tsb-seg tsb-target" title={target}>
              {info?.isProd && <span className="tsb-env-dot env-dot-red" aria-hidden="true" />}
              <span>{target}</span>
            </span>
          </>}
          <span className="tsb-spacer" />
          {dims && <span className="tsb-seg tsb-dims">{dims.cols}×{dims.rows}</span>}
          <span className="tsb-sep" />
          <TerminalEncoding
            key={id}
            sessionId={!hints.isLocal && state === "connected" ? id : undefined}
            encoding={info?.encoding}
            language={lang}
            onNotify={notify}
          />
        </footer>
      </div>
      <ToastStack toasts={toasts} onDismiss={dismissToast} onPauseChange={setToastsPaused} locale={lang} />
      <ContextMenu menu={menu} setMenu={setMenu} />
      {searchOpen && <TerminalSearchModal query={query} locale={lang}
        onQuery={value => { setQuery(value); if (value) terminal.findNext(id, value); else setMatches(undefined); }}
        onNext={() => terminal.findNext(id, query)} onPrev={() => terminal.findPrev(id, query)}
        onClose={() => setSearchOpen(false)}
        matchIndex={matches?.index} matchCount={matches?.count} />}
      {paste && <PasteConfirmDialog request={paste} language={lang} onCancel={() => setPaste(null)} onConfirm={() => {
        setPaste(null);
        if (state !== "connected" || Boolean(paste.isProdTarget) !== Boolean(info?.isProd)) {
          notify(t(lang, "pasteTargetsChanged"), "warning");
          return;
        }
        paste.commit();
      }} />}
    </div>
  );
}
