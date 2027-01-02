import clsx from "clsx";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bell, BellRing, CheckCircle2, Columns2, FileText, Folder, FolderInput, Maximize2, Minimize2, Plus, Radio, Search, SendHorizontal, ShieldAlert, Star, Terminal, TerminalSquare, X, XCircle, Zap } from "lucide-react";
import type { MarkdownOpenTarget, SplitPane, Tab } from "../../types";
import { commandTargetCount, type BatchCommandTarget, type ExecutionSummary } from "../../utils/batchCommand";
import { executionSummaryTitle } from "../../utils/automation";
import { TerminalStatusBar } from "./TerminalStatusBar";
import type { ShellCommand } from "../../utils/shellIntegration";
import { ServerOsIcon } from "../common/ServerOsIcon";
import { detectServerOs, type ServerOsType } from "../../utils/serverOs";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { clampSplitRatio, splitPaneIds } from "../../utils/splitPane";
import type { DocumentOutline } from "../../utils/documentPresentation";
import { isImeComposing } from "../../utils/ime";
import { compareNames } from "../../utils/format";
import { isAttachedExecSession, isHostTerminal, tabLabel } from "../../utils/sessionIdentity";

// Lazy-loaded: MarkdownViewer pulls in marked, DOMPurify, highlight.js and
// mermaid, which together dominate the bundle. Splitting them out keeps them
// off the startup path so the app only fetches them when a text file is opened.
const MarkdownViewer = lazy(() => import("../MarkdownViewer/MarkdownViewer"));

// Workspace restore can bring back dozens of local documents. Mount only
// when first shown, then retain the editor, undo stack and scroll position.
function DocumentTab(props: React.ComponentProps<typeof MarkdownViewer>) {
  const [opened, setOpened] = useState(!!props.visible);
  useEffect(() => { if (props.visible) setOpened(true); }, [props.visible]);
  if (!opened && !props.visible && props.source === "local") return null;
  return <MarkdownViewer {...props} />;
}

const CastPlayer = lazy(() => import("../CastPlayer/CastPlayer").then(module => ({ default: module.CastPlayer })));

function TerminalHost({ tabId, terminalHosts, ...props }: React.HTMLAttributes<HTMLDivElement> & {
  tabId: string;
  terminalHosts: React.MutableRefObject<Record<string, HTMLDivElement | null>>;
}) {
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const registerHost = useCallback((node: HTMLDivElement | null) => {
    // Keep the workbench xterm mounted while its independent view is open.
    if (node) {
      terminalHosts.current[tabId] = node;
    } else if (terminalHosts.current[tabId] === nodeRef.current) {
      delete terminalHosts.current[tabId];
    }
    nodeRef.current = node;
  }, [tabId, terminalHosts]);
  return <div {...props} data-tab-id={tabId} ref={registerHost} />;
}

// The terminal surface only. The tab strip this component used to render moved
// to the app-level top bar (AppTopBar), so what remains is: state banners, the
// terminal stage with its split panes, the log-viewer overlay, the empty-state
// card, and the status bar.
export const TerminalArea = memo(function TerminalArea(props: {
  tabs: Tab[];
  activeTab: string;
  profiles: types.Profile[];
  detectedOsMap?: Record<string, ServerOsType>;
  terminalHosts: React.MutableRefObject<Record<string, HTMLDivElement | null>>;
  onActive: (id: string) => void;
  onClose: (id: string) => void;
  onReconnect: (tab: Tab) => void;
  onNewConnection: () => void;
  onQuickConnect?: () => void;
  onNewLocal?: () => void;
  onOpenDocument?: () => void;
  onConnectProfile?: (profile: types.Profile) => void;
  onOpenSearch?: () => void;
  onImportOpenSSH?: () => void;
  onOpenMarkdownFile?: (target: MarkdownOpenTarget) => void;
  language: string;
  replay?: string | null;
  settings?: types.AppSettings | null;
  onCloseReplay?: () => void;
  logViewer?: { name: string; content: string } | null;
  onCloseLogViewer?: () => void;
  floatingTabIds?: string[];
  splitPane?: SplitPane | null;
  paneZoomed?: boolean;
  onTogglePaneZoom?: () => void;
  onSplitChange?: (split: SplitPane | null) => void;
  refitTerminal?: (id: string) => void;
  onNotify?: (text: string, tone?: "info" | "error" | "success") => void;
  broadcastInput?: boolean;
  broadcastCount?: number;
  broadcastTargets?: BatchCommandTarget[];
  broadcastOutsideScope?: number;
  broadcastExcludedProd?: number;
  broadcastIncludeProd?: boolean;
  onToggleBroadcastIncludeProd?: () => void;
  onToggleBroadcast?: () => void;
  onSendBroadcast?: (command: string) => void;
  watchedTabIds?: string[];
  shellCommand?: ShellCommand;
  onRevealCommand?: (id: string, markerId: number) => void;
  onToggleWatchTab?: (tabId: string) => void;
  commands?: types.CommandTemplate[];
  onRunCommand?: (cmd: types.CommandTemplate) => void;
  snippetBarOpen?: boolean;
  onToggleSnippetBar?: () => void;
  executionSummary?: ExecutionSummary | null;
  onDismissExecutionSummary?: () => void;
  onMarkdownDirtyChange?: (id: string, dirty: boolean, save: () => Promise<boolean>, discard?: () => Promise<void>) => void;
  onToggleDocumentFocus?: () => void;
  onSaveMarkdownCopy?: (content: string, copyOf: string, encoding: string) => Promise<void>;
  onMarkdownDraftChange?: (id: string, text: string | null, eol: string) => void;
  onDocumentOutlineChange?: (id: string, outline: DocumentOutline | null) => void;
  getDimensions?: (id: string) => { cols: number; rows: number } | null;
  getCurrentDirectory?: (id: string) => { path: string; host?: string } | null;
  onOpenCurrentDirectory?: (id: string, path: string) => void;
  onQuickOpenSftp?: (tab: Tab) => void;
  onQuickSplit?: (tabId: string) => void;
}) {
  const lang = props.language;
  const { executionSummary } = props;
  const [selection, setSelection] = useState<{ summary: ExecutionSummary; command: string }>();
  const displayedCommand = selection && selection.summary === executionSummary
    ? selection.command : executionSummary?.command;
  const { onSplitChange, refitTerminal } = props;
  const floatingSet = useMemo(() => new Set(props.floatingTabIds || []), [props.floatingTabIds]);
  const visibleTabs = useMemo(() => props.tabs.filter((tab) => !floatingSet.has(tab.id)), [props.tabs, floatingSet]);
  const showWelcome = !visibleTabs.length && !props.logViewer && !props.replay;
  const welcomeServers = useMemo(() => {
    if (!showWelcome) return [];
    const parseTime = (value?: unknown) => {
      const ts = Date.parse(String(value || ""));
      return Number.isFinite(ts) && ts > Date.UTC(1970, 0, 1) ? ts : 0;
    };
    return props.profiles
      .slice()
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || parseTime(b.lastConnectedAt) - parseTime(a.lastConnectedAt) || compareNames(a.name || a.host, b.name || b.host))
      .slice(0, 6);
  }, [props.profiles, showWelcome]);
  const active = props.tabs.find((tab) => tab.id === props.activeTab);
  const watching = !!active && !!props.watchedTabIds?.includes(active.id);
  const watchLabel = props.shellCommand
    ? t(lang, watching ? "watchTabDisable" : "watchTabEnable")
    : t(lang, watching ? "watchQuietDisable" : "watchQuietEnable");
  const [snippetCategory, setSnippetCategory] = useState("");
  const snippetCatsRef = useRef<HTMLDivElement | null>(null);
  const snippetItemsRef = useRef<HTMLDivElement | null>(null);
  const [broadcastDraft, setBroadcastDraft] = useState("");
  const [showBroadcastTargets, setShowBroadcastTargets] = useState(false);
  const [broadcastHistory, setBroadcastHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState(-1);
  const snippetCategories = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const cmd of props.commands || []) {
      const cat = String(cmd.category || "").trim();
      if (cat && !seen.has(cat)) {
        seen.add(cat);
        list.push(cat);
      }
    }
    return list;
  }, [props.commands]);
  const activeSnippetCat = snippetCategory && snippetCategories.includes(snippetCategory) ? snippetCategory : "";
  const visibleSnippets = useMemo(() => {
    const all = props.commands || [];
    if (!activeSnippetCat) return all;
    return all.filter((cmd) => String(cmd.category || "").trim() === activeSnippetCat);
  }, [props.commands, activeSnippetCat]);
  const showSnippetBar = !!(props.snippetBarOpen && active && active.type !== "markdown" && props.commands && props.commands.length > 0);
  const showBroadcastBar = !!(props.broadcastInput && ((props.broadcastCount || 0) > 0 || (props.broadcastExcludedProd || 0) > 0) && props.onSendBroadcast && active && active.type !== "markdown");
  const hasExecutionSummary = !!executionSummary;
  const hasSnippetCategories = snippetCategories.length > 0;
  useEffect(() => {
    if (!showSnippetBar) return;
    const targets = [snippetCatsRef.current, snippetItemsRef.current].filter(Boolean) as HTMLDivElement[];
    if (targets.length === 0) return;
    const onWheel = (event: WheelEvent) => {
      const el = event.currentTarget as HTMLDivElement | null;
      if (!el) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && el.scrollWidth > el.clientWidth) {
        event.preventDefault();
        el.scrollLeft += event.deltaY;
      }
    };
    targets.forEach((el) => el.addEventListener("wheel", onWheel, { passive: false }));
    return () => {
      targets.forEach((el) => el.removeEventListener("wheel", onWheel));
    };
  }, [showSnippetBar, hasSnippetCategories]);
  useEffect(() => {
    if (!active || active.type === "markdown") return;
    const raf = requestAnimationFrame(() => refitTerminal?.(active.id));
    return () => cancelAnimationFrame(raf);
  }, [showSnippetBar, hasSnippetCategories, showBroadcastBar, hasExecutionSummary, active, refitTerminal]);

  const submitBroadcast = () => {
    const command = broadcastDraft.trim();
    if (!command || !props.onSendBroadcast) return;
    props.onSendBroadcast(command);
    setBroadcastHistory((prev) => (prev[0] === command ? prev : [command, ...prev].slice(0, 30)));
    setHistoryCursor(-1);
    setBroadcastDraft("");
  };

  const split = props.splitPane;
  const splitRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (stageRef.current) stageRef.current.inert = !!props.replay;
  }, [props.replay]);
  const splitDragRef = useRef<{ pointerId: number; split: SplitPane; bounds: DOMRect; ratio: number; frame: number; row: boolean; horizontal: boolean } | null>(null);
  useEffect(() => () => { if (splitDragRef.current?.frame) cancelAnimationFrame(splitDragRef.current.frame); splitDragRef.current = null; }, [split]);

  const applyLiveSplit = useCallback((splitValue: SplitPane, ratio: number, row = false) => {
    const stage = stageRef.current;
    if (!stage) return;
    if (splitValue.direction !== "vertical" && !row) {
      stage.style.gridTemplateColumns = `minmax(0, ${ratio}fr) 4px minmax(0, ${1 - ratio}fr)`;
    } else {
      stage.style.gridTemplateRows = `minmax(0, ${ratio}fr) 4px minmax(0, ${1 - ratio}fr)`;
    }
  }, []);

  const onDragSplit = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!split || !splitRef.current?.parentElement) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const row = e.currentTarget.dataset.axis === "row";
    splitDragRef.current = {
      pointerId: e.pointerId,
      split,
      bounds: splitRef.current.parentElement.getBoundingClientRect(),
      ratio: row ? split.rowRatio ?? 0.5 : split.ratio,
      frame: 0,
      row,
      horizontal: split.direction !== "vertical" && !row,
    };
  }, [split]);

  const onDragSplitMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = splitDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const pos = drag.horizontal ? e.clientX - drag.bounds.left : e.clientY - drag.bounds.top;
    const total = drag.horizontal ? drag.bounds.width : drag.bounds.height;
    drag.ratio = clampSplitRatio(pos / total);
    if (drag.frame) return;
    drag.frame = requestAnimationFrame(() => {
      const current = splitDragRef.current;
      if (!current) return;
      current.frame = 0;
      applyLiveSplit(current.split, current.ratio, current.row);
    });
  }, [applyLiveSplit]);

  const finishSplitDrag = useCallback((e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const drag = splitDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (drag.frame) cancelAnimationFrame(drag.frame);
    splitDragRef.current = null;
    const oldRatio = drag.row ? drag.split.rowRatio ?? 0.5 : drag.split.ratio;
    const ratio = cancelled ? oldRatio : drag.ratio;
    applyLiveSplit(drag.split, ratio, drag.row);
    if (!cancelled && ratio !== oldRatio) onSplitChange?.({ ...drag.split, [drag.row ? "rowRatio" : "ratio"]: ratio });
    requestAnimationFrame(() => {
      splitPaneIds(drag.split).forEach((id) => refitTerminal?.(id));
    });
  }, [applyLiveSplit, onSplitChange, refitTerminal]);

  const paneIds = splitPaneIds(split);
  const isSplitVisible = !props.logViewer && split && paneIds.includes(props.activeTab) && paneIds.every((id) => visibleTabs.some((t) => t.id === id));
  const tracks = (ratio: number) => `minmax(0, ${clampSplitRatio(ratio)}fr) 4px minmax(0, ${1-clampSplitRatio(ratio)}fr)`;

  const stageStyle: React.CSSProperties = isSplitVisible
    ? split.bottom
      ? { display: "grid", gridTemplateColumns: tracks(split.ratio), gridTemplateRows: tracks(split.rowRatio ?? 0.5) }
      : split.direction === "horizontal"
        ? { display: "grid", gridTemplateColumns: tracks(split.ratio), gridTemplateRows: "minmax(0, 1fr)" }
        : { display: "grid", gridTemplateRows: tracks(split.ratio), gridTemplateColumns: "minmax(0, 1fr)" }
    : {};

  const dividerKeyboard = (e: React.KeyboardEvent, row = false) => {
    if (!split) return;
    const horizontal = split.direction !== "vertical" && !row;
    const minus = horizontal ? "ArrowLeft" : "ArrowUp";
    const plus = horizontal ? "ArrowRight" : "ArrowDown";
    if (![minus, plus, "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const current = row ? split.rowRatio ?? 0.5 : split.ratio;
    const ratio = e.key === "Home" ? 0.2 : e.key === "End" ? 0.8 : clampSplitRatio(current + (e.key === minus ? -0.05 : 0.05));
    props.onSplitChange?.({ ...split, [row ? "rowRatio" : "ratio"]: ratio });
  };

  return (
    <section className="terminal-pane">
      {active && active.type !== "markdown" && (active.state === "connecting" || active.state === "reconnecting" || active.state === "restoring") && (
        <div className="terminal-state-banner terminal-state-connecting">
          <span>{active.state === "reconnecting"
            ? t(lang, "reconnectingTo", { name: tabLabel(active) })
            : active.state === "restoring"
              ? t(lang, "restoringTo", { name: tabLabel(active) })
              : t(lang, "connectingTo", { name: tabLabel(active) })}</span>
          <button onClick={() => props.onClose(active.id)}>{t(lang, "cancel")}</button>
        </div>
      )}
      {active && active.type !== "markdown" && (active.state === "error" || active.state === "disconnected") && (
        <div className={clsx("terminal-state-banner", active.state === "error" && "terminal-state-error")}>
          <span title={active.error}>{active.error || t(lang, "connectionClosed")}</span>
          {isHostTerminal(active) && <button onClick={() => props.onReconnect(active)}>{t(lang, "reconnect")}</button>}
        </div>
      )}
      {executionSummary && (
        <div
          key={executionSummary.id}
          className={clsx("exec-result-banner", `exec-result-${executionSummary.status}`)}
          role="status"
          aria-live="polite"
        >
          <span className="exec-result-icon" aria-hidden="true">
            {executionSummary.status === "succeeded" ? (
              <CheckCircle2 size={15} />
            ) : executionSummary.status === "queued" ? (
              <SendHorizontal size={15} />
            ) : executionSummary.status === "partial" || executionSummary.status === "cancelled" || executionSummary.status === "unverified" ? (
              <AlertTriangle size={15} />
            ) : (
              <XCircle size={15} />
            )}
          </span>
          <div className="exec-result-body">
            <div className="exec-result-head">
              <strong className="exec-result-title">
                {executionSummaryTitle(lang, executionSummary)}
              </strong>
              <code className="exec-result-cmd" title={displayedCommand}>{displayedCommand}</code>
            </div>
            {executionSummary.targets.length > 0 && (
              <div className="exec-result-targets">
                {executionSummary.targets.map((target) => (
                  <button
                    key={target.activityId || target.sessionId}
                    type="button"
                    className={clsx(
                      "exec-target-pill",
                      target.status === "succeeded"
                        ? "exec-target-ok"
                        : target.status === "queued"
                          ? "exec-target-queued"
                        : target.status === "cancelled" || target.status === "unverified"
                          ? "exec-target-cancelled"
                          : "exec-target-fail",
                    )}
                    title={[target.title, target.command, target.error].filter(Boolean).join(" · ")}
                    onClick={() => {
                      if (target.command) setSelection({ summary: executionSummary, command: target.command });
                      props.onActive(target.sessionId);
                    }}
                  >
                    <span className="exec-target-mark">
                      {target.status === "succeeded" ? "✓" : target.status === "queued" ? "↑" : target.status === "cancelled" ? "–" : target.status === "unverified" ? "?" : "✕"}
                    </span>
                    <span>{target.title}{target.command && executionSummary.targets.length > 1 && ` · ${target.command}`}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {props.onDismissExecutionSummary && (
            <button
              type="button"
              className="exec-result-close"
              onClick={props.onDismissExecutionSummary}
              title={t(lang, "close")}
              aria-label={t(lang, "close")}
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}
      {props.broadcastInput && (props.broadcastCount || 0) > 1 && !showBroadcastBar && (
        <div className="broadcast-banner">
          <Radio size={13} className="shrink-0" />
          <span>{t(lang, "broadcastActive").replace("{n}", String(props.broadcastCount || 0))}</span>
          <button className="broadcast-banner-off" onClick={() => props.onToggleBroadcast?.()}>{t(lang, "broadcastStop")}</button>
        </div>
      )}
      <div className="terminal-stage" style={stageStyle} ref={stageRef}>
        {props.tabs.map((tab) => {
          const isFloating = floatingSet.has(tab.id);
          const paneIndex = paneIds.indexOf(tab.id);
          const isSplitTab = !!isSplitVisible && paneIndex >= 0;
          const isActive = !props.logViewer && props.activeTab === tab.id;

          let hostStyle: React.CSSProperties | undefined;
          let hostClass: string;

          if (isSplitVisible && isSplitTab) {
            hostClass = clsx("terminal-host", "terminal-split-pane", isActive && "terminal-split-active");
            if (split.bottom) {
              hostStyle = { gridColumn: paneIndex % 2 ? "3" : "1", gridRow: paneIndex >= 2 ? "3" : "1" };
            } else if (paneIndex === 0) {
              hostStyle = { gridColumn: "1", gridRow: "1" };
            } else {
              hostStyle = split.direction === "horizontal"
                ? { gridColumn: "3", gridRow: "1" }
                : { gridColumn: "1", gridRow: "3" };
            }
          } else if (isSplitVisible) {
            hostClass = clsx("terminal-host", "terminal-hidden");
          } else if (isActive && !isFloating) {
            hostClass = clsx("terminal-host");
          } else {
            hostClass = clsx("terminal-host", "terminal-hidden");
          }

          return (
            <TerminalHost
              key={tab.id}
              tabId={tab.id}
              terminalHosts={props.terminalHosts}
              className={hostClass}
              style={hostStyle}
              onFocusCapture={isSplitTab && !isActive ? () => props.onActive(tab.id) : undefined}
              onClick={isSplitTab ? () => props.onActive(tab.id) : undefined}
            >
              {tab.type === 'markdown' && (tab.filePath || tab.remotePath) && (
                <Suspense fallback={<div className="empty compact">{t(lang, "loading")}</div>}>
                  <DocumentTab
                    documentId={tab.id}
                    editOnOpen={tab.editOnOpen}
                    documentMatch={tab.documentMatch}
                    onSaveCopy={props.onSaveMarkdownCopy}
                    onToggleFocus={props.onToggleDocumentFocus}
                    readingIdentity={JSON.stringify([tab.remotePath ? 'remote' : 'local', tab.remotePath ? tab.profileId || tab.remoteSessionId : '', tab.remotePath || tab.filePath])}
                    onOutlineChange={props.onDocumentOutlineChange}
                    source={tab.markdownSource || (tab.remotePath ? 'remote' : 'local')}
                    filePath={tab.filePath}
                    remotePath={tab.remotePath}
                    sessionId={tab.remoteSessionId}
                    active={!props.replay && isActive && !isFloating}
                    visible={!!isSplitVisible && isSplitTab ? !isFloating : isActive && !isFloating}
                    locale={lang}
                    onClose={() => props.onClose(tab.id)}
                    onNotify={props.onNotify}
                    onOpenMarkdownFile={props.onOpenMarkdownFile}
                    onDirtyChange={(dirty, save, discard) => props.onMarkdownDirtyChange?.(tab.id, dirty, save, discard)}
                    onDraftChange={(text, eol) => props.onMarkdownDraftChange?.(tab.id, text, eol)}
                  />
                </Suspense>
              )}
            </TerminalHost>
          );
        })}
        <div
          ref={splitRef}
          className={clsx("split-divider", !isSplitVisible && "split-divider-hidden", split?.direction === "vertical" && "split-divider-vertical")}
          role="separator" tabIndex={isSplitVisible ? 0 : -1} aria-label={t(lang, "resizePanes")} aria-orientation={split?.direction === "vertical" ? "horizontal" : "vertical"} aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round((split?.ratio ?? 0.5)*100)}
          style={isSplitVisible ? { gridColumn: split!.direction !== "vertical" ? "2" : "1", gridRow: split!.bottom ? "1 / 4" : split!.direction !== "vertical" ? "1" : "2" } : undefined}
          onKeyDown={dividerKeyboard}
          onPointerDown={onDragSplit}
          onPointerMove={onDragSplitMove}
          onPointerUp={(e) => finishSplitDrag(e)}
          onPointerCancel={(e) => finishSplitDrag(e, true)}
          onDoubleClick={() => {
            if (!split) return;
            props.onSplitChange?.({ ...split, ratio: 0.5 });
            requestAnimationFrame(() => {
              paneIds.forEach((id) => props.refitTerminal?.(id));
            });
          }}
        />
        {isSplitVisible && split.bottom && <div className="split-divider split-divider-vertical" data-axis="row" role="separator" tabIndex={0} aria-label={t(lang, "resizePaneRows")} aria-orientation="horizontal" aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round((split.rowRatio ?? 0.5)*100)} style={{ gridColumn: "1 / 4", gridRow: "2" }} onKeyDown={(e) => dividerKeyboard(e, true)} onPointerDown={onDragSplit} onPointerMove={onDragSplitMove} onPointerUp={(e) => finishSplitDrag(e)} onPointerCancel={(e) => finishSplitDrag(e, true)} onDoubleClick={() => props.onSplitChange?.({ ...split, rowRatio: 0.5 })} />}
        {props.logViewer && (
          <div className="log-viewer-overlay">
            <div className="log-viewer-header">
              <span className="log-viewer-title">{props.logViewer.name}</span>
              <button className="mini-btn" onClick={props.onCloseLogViewer}><X size={12} /></button>
            </div>
            <pre className="log-viewer-content">{props.logViewer.content}</pre>
          </div>
        )}
        {active && active.type !== "markdown" && !floatingSet.has(active.id) && !props.logViewer && !props.replay && (
          (props.onQuickOpenSftp && !active.local && !isAttachedExecSession(active) && active.state === "connected")
          || (props.onQuickSplit && visibleTabs.filter((tab) => tab.type !== "markdown").length >= 2)
          || props.onTogglePaneZoom
          || Boolean(props.onToggleWatchTab)
          || (props.onToggleSnippetBar && (props.commands?.length || 0) > 0)
        ) && (
          <div className="terminal-quick-hud" role="toolbar" aria-label={t(lang, "terminalTools")}>
            {props.onQuickOpenSftp && !active.local && !isAttachedExecSession(active) && active.state === "connected" && (
              <button
                type="button"
                className="terminal-quick-hud-btn"
                title={t(lang, "quickHudSftp")}
                aria-label={t(lang, "quickHudSftp")}
                onClick={() => props.onQuickOpenSftp?.(active)}
              >
                <Folder size={12} />
              </button>
            )}
            {props.onQuickSplit && visibleTabs.filter((tab) => tab.type !== "markdown").length >= 2 && (
              <button
                type="button"
                className={clsx("terminal-quick-hud-btn", (isSplitVisible || props.paneZoomed) && "terminal-quick-hud-btn-active")}
                title={t(lang, "quickHudSplit")}
                aria-label={t(lang, "quickHudSplit")}
                onClick={() => props.onQuickSplit?.(active.id)}
              >
                <Columns2 size={12} />
              </button>
            )}
            {props.onTogglePaneZoom && (
              <button
                type="button"
                className={clsx("terminal-quick-hud-btn", props.paneZoomed && "terminal-quick-hud-btn-active")}
                title={t(lang, props.paneZoomed ? "actionRestorePanes" : "actionZoomPane") + " (Ctrl+Shift+Enter)"}
                aria-label={t(lang, props.paneZoomed ? "actionRestorePanes" : "actionZoomPane")}
                onClick={props.onTogglePaneZoom}
              >
                {props.paneZoomed ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
              </button>
            )}
            {props.onToggleWatchTab && active.state === "connected" && (
              <button
                type="button"
                className={clsx("terminal-quick-hud-btn", watching && "terminal-quick-hud-btn-active")}
                title={watchLabel}
                aria-label={watchLabel}
                aria-pressed={watching}
                onClick={() => props.onToggleWatchTab?.(active.id)}
              >
                {watching ? <BellRing size={12} /> : <Bell size={12} />}
              </button>
            )}
            {props.onToggleSnippetBar && (props.commands?.length || 0) > 0 && (
              <button
                type="button"
                className={clsx("terminal-quick-hud-btn", props.snippetBarOpen && "terminal-quick-hud-btn-active")}
                title={t(lang, "snippetsToggleHint")}
                aria-label={t(lang, "snippetsLabel")}
                onClick={props.onToggleSnippetBar}
              >
                <Zap size={12} />
              </button>
            )}
          </div>
        )}
        {showWelcome && (
          <div className="terminal-empty">
            <div className="workbench-welcome">
              <div className="welcome-hero">
                <TerminalSquare className="welcome-hero-icon" size={22} />
                <h2>{t(lang, welcomeServers.length ? "welcomeQuickActions" : "welcomeTitle")}</h2>
                {props.onOpenSearch && (
                  <button type="button" className="welcome-palette-btn" onClick={props.onOpenSearch}>
                    <Search size={13} />
                    <span>{t(lang, "welcomeShortcutPalette")}</span>
                    <kbd className="kbd">Ctrl+K</kbd>
                  </button>
                )}
              </div>

              <div className="welcome-actions">
                <button type="button" className="welcome-action-card welcome-action-primary" onClick={props.onNewConnection}>
                  <span className="welcome-action-icon"><Plus size={16} /></span>
                  <span className="welcome-action-copy">
                    <strong>{t(lang, "newConnection")}</strong>
                    <small>{t(lang, "paletteNewConnection")}</small>
                  </span>
                </button>
                {props.onQuickConnect && (
                  <button type="button" className="welcome-action-card" onClick={props.onQuickConnect}>
                    <span className="welcome-action-icon"><Zap size={15} /></span>
                    <span className="welcome-action-copy">
                      <strong>{t(lang, "quickConnect")}</strong>
                      <small>{t(lang, "quickConnectHint")}</small>
                    </span>
                  </button>
                )}
                {props.onNewLocal && (
                  <button type="button" className="welcome-action-card" onClick={props.onNewLocal}>
                    <span className="welcome-action-icon"><Terminal size={15} /></span>
                    <span className="welcome-action-copy">
                      <strong>{t(lang, "localTerminal")}</strong>
                      <small>{t(lang, "paletteLocalTerminal")}</small>
                    </span>
                  </button>
                )}
                {props.onOpenDocument && (
                  <button type="button" className="welcome-action-card" onClick={props.onOpenDocument}>
                    <span className="welcome-action-icon"><FileText size={15} /></span>
                    <span className="welcome-action-copy">
                      <strong>{t(lang, "openDocument")}</strong>
                      <small>{t(lang, "paletteOpenDocument")}</small>
                    </span>
                  </button>
                )}
              </div>

              {welcomeServers.length > 0 && props.onConnectProfile ? (
                <section>
                  <div className="welcome-section-title">{t(lang, "welcomeServersTitle")}</div>
                  <div className="welcome-servers">
                    {welcomeServers.map((profile) => (
                      <button
                        key={profile.id}
                        type="button"
                        className="welcome-server-card"
                        title={[profile.name, `${profile.username}@${profile.host}:${profile.port}`, profile.group].filter(Boolean).join("\n")}
                        onClick={() => props.onConnectProfile?.(profile)}
                      >
                        <span className="welcome-server-icon">
                          <ServerOsIcon os={detectServerOs(profile, props.detectedOsMap?.[profile.id])} size={18} />
                        </span>
                        <span className="welcome-server-copy">
                          <span className="welcome-server-name">
                            <strong>{profile.name || profile.host}</strong>
                            {profile.favorite && <Star size={11} className="server-favorite-indicator" />}
                          </span>
                          <small>{profile.username}@{profile.host}{profile.port !== 22 ? `:${profile.port}` : ""}</small>
                        </span>
                        {profile.group && <span className="welcome-server-group">{profile.group}</span>}
                      </button>
                    ))}
                  </div>
                </section>
              ) : !welcomeServers.length && props.onImportOpenSSH && (
                <div className="welcome-onboarding">
                  <span>{t(lang, "welcomeNoServersHint")}</span>
                  <button type="button" className="btn-secondary" onClick={props.onImportOpenSSH}>
                    <FolderInput size={13} /> {t(lang, "importOpenSSH")}
                  </button>
                </div>
              )}

              <div className="welcome-shortcuts">
                <span className="welcome-shortcuts-label">{t(lang, "welcomeShortcutsTitle")}</span>
                <span className="welcome-shortcut-item"><kbd className="kbd">Ctrl+Shift+T</kbd> {t(lang, "welcomeShortcutReopen")}</span>
                <span className="welcome-shortcut-item"><kbd className="kbd">Ctrl+Shift+F11</kbd> {t(lang, "welcomeShortcutZen")}</span>
              </div>
            </div>
          </div>
        )}
      </div>
      {showBroadcastBar && showBroadcastTargets && !!props.broadcastTargets?.length && (
        <div className="broadcast-target-list">
          <strong>{commandTargetCount(lang, props.broadcastTargets)}</strong>
          {props.broadcastTargets.map(target => (
            <button key={target.id} type="button" className="mini-btn" onClick={() => props.onActive(target.id)}>
              {target.title}
            </button>
          ))}
        </div>
      )}
      {showBroadcastBar && (
        <div className="broadcast-input-bar" role="region" aria-label={t(lang, "broadcastSend")}>
          <button type="button" className="broadcast-input-badge" disabled={!props.broadcastTargets?.length}
            aria-expanded={showBroadcastTargets} title={t(lang, "broadcastTargetList")}
            onClick={() => setShowBroadcastTargets(shown => !shown)}>
            <Radio size={12} className="shrink-0" />
            <span>{props.broadcastCount} SSH</span>
            {!!props.broadcastOutsideScope && <span>{t(lang, "broadcastOutsideScope", { count: String(props.broadcastOutsideScope) })}</span>}
          </button>
          <input
            className="broadcast-input-field"
            value={broadcastDraft}
            onChange={(event) => {
              setBroadcastDraft(event.currentTarget.value);
              setHistoryCursor(-1);
            }}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                submitBroadcast();
              } else if (event.key === "ArrowUp" && broadcastHistory.length > 0) {
                event.preventDefault();
                const next = Math.min(broadcastHistory.length - 1, historyCursor + 1);
                setHistoryCursor(next);
                setBroadcastDraft(broadcastHistory[next]);
              } else if (event.key === "ArrowDown" && historyCursor >= 0) {
                event.preventDefault();
                const next = historyCursor - 1;
                setHistoryCursor(next);
                setBroadcastDraft(next >= 0 ? broadcastHistory[next] : "");
              }
            }}
            placeholder={t(lang, "broadcastInputPlaceholder", { n: String(props.broadcastCount || 0) })}
            spellCheck={false}
          />
          <button
            type="button"
            className="broadcast-input-send"
            disabled={!broadcastDraft.trim() || (props.broadcastCount || 0) === 0}
            onClick={submitBroadcast}
            title={t(lang, "broadcastSend")}
          >
            <SendHorizontal size={12} />
            <span>{t(lang, "broadcastSend")}</span>
          </button>
          {props.onToggleBroadcastIncludeProd && ((props.broadcastExcludedProd || 0) > 0 || props.broadcastIncludeProd) && (
            <button
              type="button"
              className={clsx("broadcast-prod-pill", props.broadcastIncludeProd && "broadcast-prod-pill-active")}
              onClick={props.onToggleBroadcastIncludeProd}
              title={t(lang, props.broadcastIncludeProd ? "broadcastExcludeProd" : "broadcastIncludeProd")}
            >
              <ShieldAlert size={11} />
              <span>
                {props.broadcastIncludeProd
                  ? t(lang, "broadcastProdIncluded")
                  : t(lang, "broadcastProdProtected", { count: String(props.broadcastExcludedProd || 0) })}
              </span>
            </button>
          )}
          <button
            type="button"
            className="broadcast-banner-off"
            onClick={() => props.onToggleBroadcast?.()}
          >
            {t(lang, "broadcastStop")}
          </button>
        </div>
      )}
      {showSnippetBar && (
        <div className={clsx("snippet-bar", !hasSnippetCategories && "snippet-bar-single")} role="toolbar" aria-label={t(lang, "snippetsLabel")}>
          {hasSnippetCategories && (
            <div className="snippet-bar-top">
              <div className="snippet-bar-cats" ref={snippetCatsRef}>
                <button
                  type="button"
                  className={clsx("snippet-cat-pill", !activeSnippetCat && "snippet-cat-pill-active")}
                  onClick={() => setSnippetCategory("")}
                >
                  {t(lang, "allGroups")}
                </button>
                {snippetCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={clsx("snippet-cat-pill", activeSnippetCat === cat && "snippet-cat-pill-active")}
                    onClick={() => setSnippetCategory(activeSnippetCat === cat ? "" : cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              {props.onToggleSnippetBar && (
                <button
                  type="button"
                  className="snippet-bar-close"
                  onClick={props.onToggleSnippetBar}
                  title={t(lang, "close")}
                  aria-label={t(lang, "close")}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          )}
          <div className="snippet-bar-items" ref={snippetItemsRef}>
            {visibleSnippets.map((cmd) => (
              <button
                key={cmd.id}
                type="button"
                className="snippet-chip"
                disabled={active.state !== "connected"}
                title={cmd.command}
                onClick={() => props.onRunCommand?.(cmd)}
              >
                <Zap size={10} className="shrink-0" />
                <span>{cmd.name}</span>
              </button>
            ))}
          </div>
          {!hasSnippetCategories && props.onToggleSnippetBar && (
            <button
              type="button"
              className="snippet-bar-close"
              onClick={props.onToggleSnippetBar}
              title={t(lang, "close")}
              aria-label={t(lang, "close")}
            >
              <X size={12} />
            </button>
          )}
        </div>
      )}
      {active && active.type !== "markdown" && (
        <TerminalStatusBar
          tabId={active.id}
          tab={active}
          command={props.shellCommand}
          onRevealCommand={props.onRevealCommand}
          onNotify={props.onNotify}
          profile={props.profiles.find((p) => p.id === active.profileId)}
          broadcastInput={props.broadcastInput}
          broadcastCount={props.broadcastCount}
          sessionCount={visibleTabs.filter((tab) => tab.type !== "markdown" && (tab.state === "connected" || tab.state === "connecting")).length}
          getDimensions={props.getDimensions}
          getCurrentDirectory={props.getCurrentDirectory}
          onOpenCurrentDirectory={props.onOpenCurrentDirectory}
          snippetBarOpen={props.snippetBarOpen}
          onToggleSnippetBar={props.commands && props.commands.length > 0 ? props.onToggleSnippetBar : undefined}
          language={lang}
        />
      )}
      {props.replay && props.onCloseReplay && (
        <div className="cast-workspace">
          <Suspense fallback={<div className="empty compact">{t(lang, "loading")}</div>}>
            <CastPlayer key={props.replay} name={props.replay} settings={props.settings ?? null} locale={lang} onClose={props.onCloseReplay} />
          </Suspense>
        </div>
      )}
    </section>
  );
});
