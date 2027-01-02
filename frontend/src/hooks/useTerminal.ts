import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type MutableRefObject } from "react";
import type { Terminal, IDecoration } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { SearchAddon } from "@xterm/addon-search";
import type { WebglAddon } from "@xterm/addon-webgl";
import { types } from "../../wailsjs/go/models";
import { ResizeTerminal, WriteToTerminal, LogCommand } from "../../wailsjs/go/app/App";
import { writeClipboardText } from "../utils/clipboard";
import { getTerminalContrastRatio, getTerminalTheme } from "../utils/format";
import { MAX_FONT_SIZE, MIN_FONT_SIZE, normalizeFontSize, normalizeLineHeight, normalizeScrollbackLines } from "../utils/terminalSettings";
import type { HighlightLevel } from "../utils/highlight";
import { createLinkProvider, type TerminalLinkAppHandlers } from "../utils/terminalLinks";
import type { SplitPane } from "../types";
import { splitPaneIds } from "../utils/splitPane";
import { t } from "../i18n";
import { analyzeTerminalPaste, terminalPasteTargets, type TerminalPasteRisk } from "../utils/terminalPaste";
import { hasActiveOverlay } from "../utils/overlayManager";
import { parseOsc7Directory, type TerminalDirectory } from "../utils/terminalCwd";
import { isNonTerminalEditor, onTerminalInput, terminalCompatibilityKey, terminalKeyData, type TerminalCompatibilityKey } from "../utils/terminalInput";
import { createWebglBudget, notifyWebglOnce } from "../utils/terminalWebgl";
import { isImeComposing } from "../utils/ime";
import { createTerminalResizeScheduler } from "../utils/terminalResize";
import { TerminalOutputBuffer } from "../utils/terminalOutputBuffer";
import { AutomationBands, newCommandToken, type CommandBand } from "../utils/automationBands";
import { unseenTerminalOutput } from "../utils/terminalOutput";
import { observeShellCommands, revealShellOutput, type ShellCommand } from "../utils/shellIntegration";

// Flush bursts before the next frame. Renderer acknowledgements release the
// backend credit window only after xterm parses this output.
const MAX_PENDING_OUTPUT_BYTES = 256 * 1024;
// The PTY accepts up to 1 MiB of encoded data. Bound the renderer backlog
// while an earlier write is in flight; the PTY checks the actual byte count.
const MAX_PENDING_INPUT_CHARS = 1024 * 1024;
type PendingInput = { data: string; timer?: number; writing: boolean };
const MAX_COMMAND_BUFFER_CHARS = 8192;
const MAX_HIGHLIGHT_DECORATIONS = 800;

export type AppContextMenu = {
  x: number;
  y: number;
  items: Array<{ label: string; action: () => void; danger?: boolean }>;
};

export type TerminalPasteRequest = {
  sessionId: string;
  text: string;
  risk: TerminalPasteRisk;
  broadcastTargets: number;
  targetIds: string[];
  prodTargetIds: string[];
  broadcast: boolean;
  isProdTarget?: boolean;
  targetName?: string;
  commit: () => void;
};

type BufferCellSpan = { start: number; end: number; x: number; width: number };

function disposeHighlight(decoration: IDecoration) {
  decoration.dispose();
  // xterm decorations listen to their marker, but do not own its lifetime.
  // Leaving markers behind leaks buffer listeners on every highlight refresh.
  decoration.marker.dispose();
}

function readBufferCells(term: Terminal, row: number): { text: string; spans: BufferCellSpan[] } | null {
  const line = term.buffer.active.getLine(row);
  if (!line) return null;
  let text = "";
  const spans: BufferCellSpan[] = [];
  for (let x = 0; x < term.cols; x += 1) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue;
    const value = cell.getChars() || " ";
    const start = text.length;
    text += value;
    spans.push({ start, end: text.length, x, width: Math.max(1, cell.getWidth()) });
  }
  return { text: text.trimEnd(), spans };
}

// Passed to every find call. onDidChangeResults only fires for a search made
// with decorations, so without this the search bar's "3 / 12" counter — and the
// "0/0" that tells the user nothing matched — never appears. The colours are the
// ones xterm's own search UI uses; decoration backgrounds are drawn behind the
// text layer, so the characters stay readable.
const SEARCH_DECORATIONS = {
  matchBackground: "#ffff00",
  matchOverviewRuler: "#ffff00",
  activeMatchBackground: "#ff9632",
  activeMatchColorOverviewRuler: "#ff9632",
};

export type TerminalViewSettings = Pick<types.AppSettings,
  "themeName" | "terminal" | "language" | "highlightLevel" | "highlightRules" | "smartHighlight">;

export interface TerminalSnapshot { cols: number; rows: number; screen: string; seq?: number; outputOffset?: number; commandToken?: string; commands?: CommandBand[] }
const noDetachedTerminals: string[] = [];

interface TerminalViewOptions {
  splitPane?: SplitPane | null;
  broadcastRef?: MutableRefObject<{ enabled: boolean; targets: string[] }>;
  linkHandlersRef?: MutableRefObject<TerminalLinkAppHandlers>;
  setContextMenu?: (menu: AppContextMenu | null) => void;
  onSearchResults?: (id: string, index: number, count: number) => void;
  onPasteRequest?: (request: TerminalPasteRequest) => void;
  terminalOverrides?: Record<string, types.TerminalSettings>;
  detachedIds?: string[];
  onGridChange?: (cols: number, rows: number) => void;
  onOutputConsumed?: (sessionId: string, offset: number) => void;
  onShellCommand?: (sessionId: string, command: ShellCommand | null) => void;
  getSessionProdInfo?: (sessionId: string) => { isProd: boolean; name?: string };
}

export function useTerminal(
  activeTab: string, activeIsTerminal: boolean, settings: TerminalViewSettings | null,
  notify: (text: string, tone?: "info" | "error" | "success") => void,
  { splitPane, broadcastRef, linkHandlersRef, setContextMenu, onSearchResults, onPasteRequest,
    terminalOverrides, detachedIds = noDetachedTerminals, onGridChange, onOutputConsumed, onShellCommand, getSessionProdInfo }: TerminalViewOptions = {},
) {
  const mirrors = useRef(new Map<string, (data: string, seq?: number, outputOffset?: number) => void>());
  const lastWrittenSeq = useRef<Record<string, number>>({});
  const receivedOutputOffsets = useRef<Record<string, number>>({});
  const parsedOutputOffsets = useRef<Record<string, number>>({});
  const detached = useRef(detachedIds);
  detached.current = detachedIds;
  const gridChanged = useRef(onGridChange);
  gridChanged.current = onGridChange;
  const terminals = useRef<Record<string, Terminal>>({});
  const fits = useRef<Record<string, FitAddon>>({});
  const searches = useRef<Record<string, SearchAddon>>({});
  const webgl = useRef<Record<string, WebglAddon>>({});
  // Browsers cap concurrent WebGL contexts, so the hook decides which terminal
  // gives one up rather than letting the browser pick a victim at random.
  const webglBudget = useRef(createWebglBudget());
  const terminalHosts = useRef<Record<string, HTMLDivElement | null>>({});
  const bufferedOutput = useRef(new TerminalOutputBuffer());
  const observers = useRef<Record<string, ResizeObserver>>({});
  const cleanupFns = useRef<Record<string, () => void>>({});
  const cmdBuffer = useRef<Record<string, string>>({});
  const lastDimensions = useRef<Record<string, { cols: number; rows: number }>>({});
  const [, renderDimensions] = useReducer((revision: number) => revision + 1, 0);
  const currentDirectories = useRef<Record<string, TerminalDirectory>>({});
  const pendingOutput = useRef<Record<string, string[]>>({});
  const pendingOutputSizes = useRef<Record<string, number>>({});
  const pendingWriteFrames = useRef<Record<string, number>>({});
  const pendingWriteTimers = useRef<Record<string, number>>({});
  const pendingOutputOffsets = useRef<Record<string, number>>({});
  const outputConsumed = useRef(onOutputConsumed);
  outputConsumed.current = onOutputConsumed;
  const shellCommand = useRef(onShellCommand);
  shellCommand.current = onShellCommand;
  const pendingInput = useRef<Record<string, PendingInput>>({});
  const pasteTargetOverrides = useRef<Record<string, string[]>>({});
  const lastInputErrorAt = useRef<Record<string, number>>({});
  const lastHostSize = useRef<Record<string, string>>({});
  const throughputRef = useRef<Record<string, number>>({});
  const linkProviders = useRef<Record<string, { dispose: () => void }>>({});
  const highlightDecorations = useRef<Record<string, IDecoration[]>>({});
  // Only locally formatted automation output and the detached terminal's
  // snapshot share this token. It never travels to the PTY.
  const commandTokens = useRef(new Map<string, string>());
  const commandToken = useCallback((id: string) => {
    let token = commandTokens.current.get(id);
    if (!token) {
      token = newCommandToken();
      commandTokens.current.set(id, token);
    }
    return token;
  }, []);
  const automationBands = useRef<Record<string, AutomationBands>>({});
  const pendingHighlightFrames = useRef<Record<string, number>>({});
  const searchResultsRef = useRef(onSearchResults);
  searchResultsRef.current = onSearchResults;
  const pasteRequestRef = useRef(onPasteRequest);
  pasteRequestRef.current = onPasteRequest;
  const prodInfoRef = useRef(getSessionProdInfo);
  prodInfoRef.current = getSessionProdInfo;
  const runtimeFontSize = useRef<Record<string, number>>({});
  const settingsFontSize = useRef<Record<string, number>>({});
  const appliedDisplaySettings = useRef<Record<string, { appearance: string; metrics: string; highlights: string }>>({});
  const overridesRef = useRef(terminalOverrides);
  overridesRef.current = terminalOverrides;

  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  // Keep the output and mirror callbacks stable across the first load. A new
  // writeOutput identity would restart the detached window's channel handshake.
  const runtime = useRef<typeof import("../utils/terminalRuntime")>();
  const [runtimeReady, setRuntimeReady] = useState(false);
  // A new terminal activation can retry a failed first load.
  const runtimeTarget = (activeIsTerminal && activeTab) || detachedIds[0];
  useEffect(() => {
    if (!runtimeTarget || runtime.current) return;
    let live = true;
    void import("../utils/terminalRuntime").then(module => {
      if (!live) return;
      runtime.current = module;
      setRuntimeReady(true);
    }).catch(error => {
      if (live) notifyRef.current(String(error), "error");
    });
    return () => { live = false; };
  }, [runtimeTarget]);

  const reportInputError = useCallback((id: string, err: unknown) => {
    const now = Date.now();
    if (now - (lastInputErrorAt.current[id] || 0) > 2000) {
      lastInputErrorAt.current[id] = now;
      notifyRef.current(String(err), "error");
    }
  }, []);

  const flushTerminalInput = useCallback(async (id: string, queue: PendingInput) => {
    window.clearTimeout(queue.timer);
    queue.writing = true;
    try {
      while (pendingInput.current[id] === queue && queue.data) {
        const data = queue.data;
        queue.data = "";
        // Wails handles transport chunking. Keep a paste in one call so the
        // backend validates its entire encoding before enqueueing any bytes.
        await WriteToTerminal(id, data);
      }
    } catch (err) {
      // Discard input queued behind a rejected paste, including a trailing Enter.
      if (pendingInput.current[id] === queue) reportInputError(id, err);
    } finally {
      if (pendingInput.current[id] === queue) delete pendingInput.current[id];
    }
  }, [reportInputError]);

  const enqueueTerminalInput = useCallback((id: string, data: string) => {
    if (!id || !data) return;
    const queue = pendingInput.current[id] ??= { data: "", writing: false };
    if (queue.data.length + data.length > MAX_PENDING_INPUT_CHARS) {
      queue.data = "";
      reportInputError(id, "terminal input queue is full (the session may be unresponsive)");
      return;
    }
    queue.data += data;
    if (queue.writing) return;
    if (queue.data.length >= 8 * 1024) {
      void flushTerminalInput(id, queue);
    } else if (!queue.timer) {
      queue.timer = window.setTimeout(() => void flushTerminalInput(id, queue), 4);
    }
  }, [flushTerminalInput, reportInputError]);

  const highlightLevelRef = useRef<HighlightLevel>("off");
  {
    const raw = settings?.highlightLevel;
    highlightLevelRef.current = (raw === "basic" || raw === "full") ? raw : "off";
  }

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const settingsReady = !!settings;

  const clearHighlightDecorations = useCallback((sessionId: string) => {
    highlightDecorations.current[sessionId]?.forEach(disposeHighlight);
    delete highlightDecorations.current[sessionId];
  }, []);

  const refreshDisplayHighlights = useCallback((sessionId: string, term: Terminal) => {
    if (!runtime.current) return;
    automationBands.current[sessionId]?.paint();
    const level = highlightLevelRef.current;
    const buffer = term.buffer.active;
    if (level === "off" && !settingsRef.current?.highlightRules?.some((r) => r.enabled)) {
      clearHighlightDecorations(sessionId);
      return;
    }
    // Decorations are unsupported in the alternate buffer. Skipping it also
    // keeps full-screen programs such as vim, top and tmux completely untouched.
    if (buffer.type !== "normal") return;

    const firstRow = buffer.viewportY;
    const lastRow = Math.min(buffer.length - 1, firstRow + term.rows - 1);
    const retained = (highlightDecorations.current[sessionId] || []).filter((item) => {
      const line = item.marker.line;
      if (line >= firstRow && line <= lastRow) {
        disposeHighlight(item);
        return false;
      }
      if (line >= 0) return true;
      disposeHighlight(item);
      return false;
    });

    const cursorRow = buffer.baseY + buffer.cursorY;
    for (let row = firstRow; row <= lastRow; row += 1) {
      const content = readBufferCells(term, row);
      if (!content?.text) continue;
      const matches = runtime.current.findHighlightMatches(content.text, level, settingsRef.current?.highlightRules);
      for (const match of matches) {
        const covered = content.spans.filter((span) => match.start < span.end && match.end > span.start);
        if (!covered.length) continue;
        const first = covered[0];
        const last = covered[covered.length - 1];
        const marker = term.registerMarker(row - cursorRow);
        const decoration = term.registerDecoration({
          marker,
          x: first.x,
          width: Math.max(1, last.x + last.width - first.x),
          foregroundColor: match.color,
          layer: "top",
        });
        if (decoration) retained.push(decoration);
        else marker.dispose();
      }
    }

    while (retained.length > MAX_HIGHLIGHT_DECORATIONS) disposeHighlight(retained.shift()!);
    highlightDecorations.current[sessionId] = retained;
  }, [clearHighlightDecorations]);

  const scheduleDisplayHighlights = useCallback((sessionId: string, term: Terminal) => {
    if (pendingHighlightFrames.current[sessionId]) return;
    pendingHighlightFrames.current[sessionId] = window.requestAnimationFrame(() => {
      delete pendingHighlightFrames.current[sessionId];
      if (terminals.current[sessionId] === term) refreshDisplayHighlights(sessionId, term);
    });
  }, [refreshDisplayHighlights]);

  // Reset throughput counters every second; auto-disable highlight under sustained load
  useEffect(() => {
    if (!runtimeReady) return;
    const id = window.setInterval(() => {
      for (const key of Object.keys(throughputRef.current)) {
        throughputRef.current[key] = 0;
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [runtimeReady]);

  const notifyWebglProblem = useCallback((key: "webglContextLost" | "webglUnavailable") => {
    notifyWebglOnce(key, () => {
      notifyRef.current(t(settingsRef.current?.language || "en", key), "info");
    });
  }, []);

  const detachWebgl = useCallback((id: string) => {
    const gl = webgl.current[id];
    if (!gl) return;
    delete webgl.current[id];
    webglBudget.current.release(id);
    gl.dispose();
  }, []);

  const attachWebgl = useCallback((id: string, term: Terminal) => {
    if (!runtime.current) return;
    const existing = webgl.current[id];
    if (existing) {
      webglBudget.current.touch(id);
      return;
    }
    let gl: WebglAddon;
    try {
      gl = new runtime.current.WebglAddon();
    } catch {
      webglBudget.current.forget(id);
      notifyWebglProblem("webglUnavailable");
      return;
    }
    gl.onContextLoss(() => {
      // The browser took this one away. Drop it and ask for another, so the next
      // time the terminal is shown it is not stuck on the slow renderer for the
      // rest of the session.
      detachWebgl(id);
      webglBudget.current.want(id);
      notifyWebglProblem("webglContextLost");
    });
    try {
      term.loadAddon(gl);
    } catch {
      gl.dispose();
      webglBudget.current.forget(id);
      notifyWebglProblem("webglUnavailable");
      return;
    }
    webgl.current[id] = gl;
    for (const evicted of webglBudget.current.acquire(id)) {
      const addon = webgl.current[evicted];
      delete webgl.current[evicted];
      addon?.dispose();
    }
  }, [detachWebgl, notifyWebglProblem]);

  // Keep explicit refits stable while allowing them to recover the current renderer.
  const attachWebglRef = useRef(attachWebgl);
  attachWebglRef.current = attachWebgl;

  const resizeScheduler = useRef<ReturnType<typeof createTerminalResizeScheduler> | null>(null);
  const resizeLive = useRef(true);
  if (!resizeScheduler.current) {
    resizeScheduler.current = createTerminalResizeScheduler({
      fit: (id) => {
        const fit = fits.current[id];
        const term = terminals.current[id];
        const host = terminalHosts.current[id];
        if (detached.current.includes(id) || !fit || !term || !host || host.clientWidth <= 0 || host.clientHeight <= 0 || host.classList.contains("terminal-hidden")) return null;
        fit.fit();
        const dimensions = { cols: term.cols, rows: term.rows };
        if (!Number.isInteger(dimensions.cols) || !Number.isInteger(dimensions.rows) || dimensions.cols <= 0 || dimensions.rows <= 0) return null;
        const previous = lastDimensions.current[id];
        if (previous?.cols !== dimensions.cols || previous?.rows !== dimensions.rows) {
          lastDimensions.current[id] = dimensions;
          gridChanged.current?.(dimensions.cols, dimensions.rows);
          // Fits settle after the last window resize render. Refresh the grid
          // readout now instead of leaving the status bar at the old dimensions.
          renderDimensions();
        }
        return dimensions;
      },
      resize: (id, { cols, rows }) => ResizeTerminal(id, cols, rows),
    });
  }

  const refitTerminal = useCallback((id: string) => {
    if (!resizeLive.current) return;
    const term = terminals.current[id];
    const host = terminalHosts.current[id];
    if (!term || !host) return;
    if (host.clientWidth > 0 && host.clientHeight > 0 && !host.classList.contains("terminal-hidden") && webglBudget.current.wantsWebgl(id)) {
      attachWebglRef.current(id, term);
    }
    resizeScheduler.current?.request(id, true);
  }, []);

  const observeTerminalHost = useCallback((id: string, host: HTMLDivElement) => {
    cleanupFns.current[id]?.();
    const resize = () => {
      if (observers.current[id] !== observer || terminalHosts.current[id] !== host || host.clientWidth <= 0 || host.clientHeight <= 0) return;
      const key = `${host.clientWidth}x${host.clientHeight}`;
      if (lastHostSize.current[id] === key) return;
      lastHostSize.current[id] = key;
      resizeScheduler.current?.request(id);
    };
    lastHostSize.current[id] = `${host.clientWidth}x${host.clientHeight}`;
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    observers.current[id] = observer;
    const cleanup = () => {
      observer.disconnect();
      if (observers.current[id] === observer) {
        resizeScheduler.current?.cancel(id);
        delete observers.current[id];
        delete cleanupFns.current[id];
        delete lastHostSize.current[id];
      }
    };
    cleanupFns.current[id] = cleanup;
    return cleanup;
  }, []);

  useEffect(() => {
    resizeLive.current = true;
    const scheduler = resizeScheduler.current;
    const cleanupMap = cleanupFns.current;
    return () => {
      resizeLive.current = false;
      Object.values(cleanupMap).forEach((cleanup) => cleanup());
      scheduler?.disposeAll();
    };
  }, []);

  useLayoutEffect(() => {
    if (!settingsRef.current || !runtimeReady || !runtime.current) return;
    const { Terminal, FitAddon, SearchAddon, Unicode11Addon } = runtime.current;
    const focusedId = activeTab;
    const attach = (activeTab: string) => {
      if (!settingsRef.current) return;
      const host = terminalHosts.current[activeTab];
      if (!host) return;

      if (terminals.current[activeTab]) {
        // Coming back to a live terminal is the moment it becomes the one on
        // screen, and the only moment the budget can hear about it: a context is
        // attached once, when the terminal is created, so without this the
        // eviction order stays frozen at creation time - the context the limit
        // drops can be the one being looked at, which is the exact failure this
        // budget exists to prevent. A terminal that lost its context, to the
        // budget or to the browser, takes one back here as well.
        webglBudget.current.touch(activeTab);
        if (webglBudget.current.wantsWebgl(activeTab)) {
          attachWebgl(activeTab, terminals.current[activeTab]);
        }
      } else {
        const s = { ...settingsRef.current, terminal: overridesRef.current?.[activeTab] || settingsRef.current.terminal };
        host.style.setProperty("--terminal", getTerminalTheme(s).background);
        host.style.backgroundColor = "var(--terminal)";
        const term = new Terminal({
          allowProposedApi: true,
          convertEol: true,
          cursorBlink: s.terminal.cursorBlink,
          cursorStyle: (s.terminal.cursorStyle || "block") as "block" | "underline" | "bar",
          fontFamily: s.terminal.fontFamily || "JetBrains Mono, Cascadia Code, Fira Code, Maple Mono, Consolas, monospace",
          fontSize: runtimeFontSize.current[activeTab] ?? normalizeFontSize(s.terminal.fontSize),
          fontWeight: 400,
          lineHeight: normalizeLineHeight(s.terminal.lineHeight),
          minimumContrastRatio: getTerminalContrastRatio(s),
          drawBoldTextInBrightColors: false,
          scrollback: normalizeScrollbackLines(s.terminal.scrollbackLines),
          smoothScrollDuration: 0,
          theme: getTerminalTheme(s)
        });
        const fit = new FitAddon();
        const searchAddon = new SearchAddon();
        term.loadAddon(fit);
        term.loadAddon(searchAddon);
        // Unicode 11 width tables so newer emoji and wide characters advance the
        // cursor correctly (xterm defaults to Unicode 6 measurements). Like the
        // fit/search addons, it is disposed by term.dispose() in disposeTerminal.
        term.loadAddon(new Unicode11Addon());
        term.unicode.activeVersion = "11";
        term.parser.registerOscHandler(7, (payload) => {
          const directory = parseOsc7Directory(payload);
          if (!directory) return false;
          currentDirectories.current[activeTab] = directory;
          return true;
        });
        if (shellCommand.current) {
          observeShellCommands(term, command => {
            if (terminals.current[activeTab] === term) shellCommand.current?.(activeTab, command);
          });
        }
        // Report match count/position to the search bar. Fires after every
        // findNext/findPrevious, so the bar can show "3 / 12" live. resultIndex is
        // -1 when there is no match; the addon uses 0-based indices.
        try {
          searchAddon.onDidChangeResults((res) => {
            if (searchResultsRef.current) {
              searchResultsRef.current(activeTab, res.resultIndex, res.resultCount);
            }
          });
        } catch { }
        term.open(host);
        automationBands.current[activeTab] = new AutomationBands(term, () => scheduleDisplayHighlights(activeTab, term), commandToken(activeTab));
        term.onResize?.(() => scheduleDisplayHighlights(activeTab, term));
        term.onScroll(() => scheduleDisplayHighlights(activeTab, term));

        const pasteIntoTerminal = (text: string, clipboardEvent?: ClipboardEvent) => {
          if (!text) return;
          const broadcast = broadcastRef?.current;
          const targetIds = terminalPasteTargets(activeTab, broadcast);
          const prodTargetIds = targetIds.filter(id => prodInfoRef.current?.(id).isProd);
          const anyProd = prodTargetIds.length > 0;
          // A full-screen editor at the source says nothing about the shell
          // receiving the same input in another broadcast pane.
          const allAlternate = targetIds.every(id => terminals.current[id]?.buffer.active.type === "alternate");
          const risk = analyzeTerminalPaste(text, allAlternate, anyProd);
          const requestPaste = pasteRequestRef.current;
          if (risk && requestPaste) {
            clipboardEvent?.preventDefault();
            clipboardEvent?.stopPropagation();
            requestPaste({
              sessionId: activeTab,
              text,
              risk,
              broadcastTargets: targetIds.length,
              targetIds,
              prodTargetIds,
              broadcast: broadcast?.enabled === true && broadcast.targets.includes(activeTab),
              isProdTarget: anyProd,
              targetName: prodInfoRef.current?.(activeTab).name,
              commit: () => {
                pasteTargetOverrides.current[activeTab] = targetIds;
                try {
                  term.paste(text);
                } finally {
                  // xterm emits onData synchronously today. The microtask keeps
                  // the override valid for an implementation that defers the
                  // callback while ensuring later typing never inherits it.
                  queueMicrotask(() => {
                    if (pasteTargetOverrides.current[activeTab] === targetIds) {
                      delete pasteTargetOverrides.current[activeTab];
                    }
                  });
                }
              },
            });
            return;
          }
          // The browser event continues to xterm for ordinary pastes. Only a
          // context-menu paste needs us to insert the text here.
          if (!clipboardEvent) term.paste(text);
        };

        // The physical key context exists only during xterm's synchronous onData
        // emission, so pasted bytes and terminal replies are never remapped.
        let physicalKey: TerminalCompatibilityKey | null = null;
        // Keep Ctrl+C ergonomic without stealing SIGINT: copy only when xterm has
        // an actual selection; otherwise let the terminal receive the key.
        term.attachCustomKeyEventHandler((event) => {
          if (isImeComposing(event)) return true;
          const key = terminalCompatibilityKey(event);
          if (key) {
            event.preventDefault();
            physicalKey = key;
            try {
              term.input(terminalKeyData(key, overridesRef.current?.[activeTab] || settingsRef.current?.terminal), true);
            } finally {
              physicalKey = null;
            }
            return false;
          }
          if (event.type !== "keydown" || event.altKey) return true;
          if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "c" || !term.hasSelection()) return true;
          writeClipboardText(term.getSelection()).catch(() => notifyRef.current(t(settingsRef.current?.language || "en", "copyFailed"), "error"));
          return false;
        });

        // xterm normally handles browser paste itself. Capture only risky shell
        // pastes so safe single-line and full-screen editor workflows stay fast.
        term.element?.addEventListener("paste", (event) => {
          const clipboardEvent = event as ClipboardEvent;
          const text = clipboardEvent.clipboardData?.getData("text/plain") || "";
          pasteIntoTerminal(text, clipboardEvent);
        }, true);

        // Clickable URLs and remote file paths, detected in the xterm display
        // layer so the SSH output stream is never rewritten. The provider reads
        // linkHandlersRef lazily on each click, so it stays valid across renders.
        if (linkHandlersRef?.current) {
          const provider = createLinkProvider(
            term,
            {
              openUrl: (url) => linkHandlersRef.current?.openUrl(url),
              openPath: (path) => linkHandlersRef.current?.openPath(activeTab, path),
            },
            // smartHighlight gates the clickable-link feature; read live so the
            // settings toggle applies without reopening the terminal.
            () => settingsRef.current?.smartHighlight !== false,
          );
          linkProviders.current[activeTab] = term.registerLinkProvider(provider);
        }

        attachWebgl(activeTab, term);

        // Copy on select: fires once on left mouse-up when text is selected,
        // avoiding per-character clipboard writes during drag selection.
        term.element?.addEventListener("mouseup", (e) => {
          if (e.button !== 0) return;
          if (!settingsRef.current?.terminal?.copyOnSelect) return;
          const selection = term.getSelection();
          if (!selection) return;
          const lang = settingsRef.current?.language || "en";
          writeClipboardText(selection)
            .then(() => notifyRef.current(t(lang, "copyToClipboard"), "success"))
            .catch(() => undefined);
        });

        // The listener lives on xterm's root element, which moves with the
        // terminal when it is torn off/docked. Shift+right-click deliberately
        // keeps the platform menu available for troubleshooting.
        term.element?.addEventListener("contextmenu", (e) => {
          if (e.shiftKey) return;
          e.preventDefault();
          e.stopPropagation();
          const lang = settingsRef.current?.language || "en";
          const selection = term.getSelection();
          const rightClickAction = settingsRef.current?.terminal?.rightClickAction || "menu";
          const pasteFromClipboard = () => {
            navigator.clipboard.readText().then((text) => {
              if (!text) return;
              // xterm.paste honours bracketed-paste mode and routes through the
              // same onData path, preserving broadcast and command history.
              pasteIntoTerminal(text);
            }).catch(() => notifyRef.current(t(lang, "pasteFailed"), "error"));
          };
          if (rightClickAction === "smart") {
            if (selection) {
              writeClipboardText(selection)
                .then(() => {
                  term.clearSelection();
                  notifyRef.current(t(lang, "copyToClipboard"), "success");
                })
                .catch(() => notifyRef.current(t(lang, "copyFailed"), "error"));
            } else {
              pasteFromClipboard();
            }
            return;
          }
          if (rightClickAction === "paste") {
            pasteFromClipboard();
            return;
          }
          const items: AppContextMenu["items"] = [];
          if (selection) {
            items.push({
              label: t(lang, "copy"),
              action: () => {
                // writeClipboardText, not navigator.clipboard directly: xterm
                // hands back rows joined with LF and Win32 paste targets need
                // CRLF (see utils/clipboard.ts).
                writeClipboardText(selection)
                  .then(() => notifyRef.current(t(lang, "copyToClipboard"), "success"))
                  .catch(() => notifyRef.current(t(lang, "copyFailed"), "error"));
              },
            });
          }
          items.push({
            label: t(lang, "paste"),
            action: pasteFromClipboard,
          });
          items.push({ label: t(lang, "selectAll"), action: () => term.selectAll() });
          items.push({ label: t(lang, "clearTerminal"), action: () => { term.clear(); term.focus(); } });

          if (setContextMenu) {
            setContextMenu({ x: e.clientX, y: e.clientY, items });
          } else if (selection) {
            // Backward-compatible fallback while the host app is still wiring the
            // visual menu: retain the former one-click copy behavior.
            writeClipboardText(selection).catch(() => undefined);
          }
        });

        // While xterm loaded the user might have started typing in the sidebar.
        const focused = document.activeElement;
        if (activeTab === focusedId && !focused?.closest(".tabs-regions") && !isNonTerminalEditor(focused) && !hasActiveOverlay()) term.focus();
        terminals.current[activeTab] = term;
        fits.current[activeTab] = fit;
        searches.current[activeTab] = searchAddon;

        onTerminalInput(term, (data, userInput) => {
          if (detached.current.includes(activeTab)) return;
          if (!userInput) {
            enqueueTerminalInput(activeTab, data);
            return;
          }
          const send = (id: string) => enqueueTerminalInput(id, physicalKey
            ? terminalKeyData(physicalKey, overridesRef.current?.[id] || settingsRef.current?.terminal)
            : data);
          const pasteTargets = pasteTargetOverrides.current[activeTab];
          if (pasteTargets) {
            for (const id of pasteTargets) send(id);
          } else {
            send(activeTab);
          }
          // Broadcast (synchronized input): when enabled, mirror the same keystrokes
          // to every other connected SSH terminal. Only the active terminal drives
          // the command buffer / history below.
          const bc = broadcastRef?.current;
          if (!pasteTargets && bc?.enabled && bc.targets.includes(activeTab)) {
            for (const id of bc.targets) {
              if (id !== activeTab) send(id);
            }
          }
          const buf = cmdBuffer.current[activeTab] || "";
          if (data === "\r") {
            if (buf.trim()) {
              LogCommand(activeTab, buf.trim()).catch(() => { });
            }
            cmdBuffer.current[activeTab] = "";
          } else if (data === "\x7f" || data === "\b") {
            cmdBuffer.current[activeTab] = buf.slice(0, -1);
          } else if (data.length === 1 && data.charCodeAt(0) >= 32 && buf.length < MAX_COMMAND_BUFFER_CHARS) {
            cmdBuffer.current[activeTab] = buf + data;
          }
        });

        const buffered = bufferedOutput.current.take(activeTab);
        const truncationNotice = buffered.dropped
          ? "\r\n\x1b[33m[gxShell: earlier buffered output was truncated]\x1b[39m\r\n"
          : "";
        const initialOutput = truncationNotice + buffered.text;
        if (initialOutput) {
          term.write(initialOutput, () => scheduleDisplayHighlights(activeTab, term));
        }

      }
      const cleanup = observeTerminalHost(activeTab, host);
      refitTerminal(activeTab);
      return cleanup;
    };
    const panes = splitPaneIds(splitPane);
    const ids = panes.includes(activeTab) ? panes : [activeTab];
    const visible = activeTab && activeIsTerminal ? ids : [];
    const cleanups = [...new Set([...visible, ...detachedIds])].map(attach);
    return () => cleanups.forEach((cleanup) => cleanup?.());
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, activeIsTerminal, detachedIds, enqueueTerminalInput, settingsReady, runtimeReady, commandToken, scheduleDisplayHighlights, splitPane, attachWebgl, observeTerminalHost, refitTerminal]);

  const flushPendingOutput = useCallback((sessionId: string) => {
    window.cancelAnimationFrame(pendingWriteFrames.current[sessionId]);
    window.clearTimeout(pendingWriteTimers.current[sessionId]);
    delete pendingWriteFrames.current[sessionId];
    delete pendingWriteTimers.current[sessionId];
    const chunks = pendingOutput.current[sessionId];
    const offset = pendingOutputOffsets.current[sessionId];
    delete pendingOutputOffsets.current[sessionId];
    delete pendingOutput.current[sessionId];
    delete pendingOutputSizes.current[sessionId];
    if (!chunks?.length) return;
    // Skip highlight under high throughput (>32 KB/s) to keep rendering smooth
    const rate = throughputRef.current[sessionId] || 0;
    const shouldHighlight = rate < 32768;
    const combined = chunks.join("");
    const term = terminals.current[sessionId];
    if (!term) return;
    // The SSH byte stream is always written verbatim. Optional highlighting is
    // applied afterwards to rendered cells, never by injecting ANSI sequences.
    term.write(combined, () => {
      if (terminals.current[sessionId] !== term) return;
      if (offset !== undefined) {
        parsedOutputOffsets.current[sessionId] = offset;
        outputConsumed.current?.(sessionId, offset);
      }
      if (shouldHighlight) scheduleDisplayHighlights(sessionId, term);
    });
  }, [scheduleDisplayHighlights]);

  const writeOutput = useCallback((sessionId: string, data: string, seq?: number, outputOffset?: number) => {
    if (outputOffset !== undefined && Number.isSafeInteger(outputOffset) && outputOffset > 0) {
      const received = receivedOutputOffsets.current[sessionId] || 0;
      if (outputOffset <= received) {
        const parsed = parsedOutputOffsets.current[sessionId];
        if (parsed) outputConsumed.current?.(sessionId, parsed);
        return;
      }
      if (received > 0) data = unseenTerminalOutput(data, outputOffset, received);
      receivedOutputOffsets.current[sessionId] = outputOffset;
    } else outputOffset = undefined;
    if (typeof seq === "number" && seq > (lastWrittenSeq.current[sessionId] || 0)) {
      lastWrittenSeq.current[sessionId] = seq;
    }
    const mirror = mirrors.current.get(sessionId);
    mirror?.(data, seq, outputOffset);
    const term = terminals.current[sessionId];
    if (term) {
      if (outputOffset !== undefined) pendingOutputOffsets.current[sessionId] = outputOffset;
      // Track bytes/sec per session for adaptive highlight
      throughputRef.current[sessionId] = (throughputRef.current[sessionId] || 0) + data.length;
      const queue = pendingOutput.current[sessionId] || [];
      queue.push(data);
      pendingOutput.current[sessionId] = queue;
      const size = (pendingOutputSizes.current[sessionId] || 0) + data.length;
      pendingOutputSizes.current[sessionId] = size;
      // Parsing continues while hidden via a timer fallback. Acknowledging
      // receipt here would leave xterm's internal parser queue unbounded.
      if (mirror || size >= MAX_PENDING_OUTPUT_BYTES) {
        const frame = pendingWriteFrames.current[sessionId];
        if (frame) {
          window.cancelAnimationFrame(frame);
          delete pendingWriteFrames.current[sessionId];
        }
        flushPendingOutput(sessionId);
        return;
      }
      if (pendingWriteFrames.current[sessionId]) return;
      pendingWriteFrames.current[sessionId] = window.requestAnimationFrame(() => {
        flushPendingOutput(sessionId);
      });
      pendingWriteTimers.current[sessionId] = window.setTimeout(() => flushPendingOutput(sessionId), 100);
    } else {
      bufferedOutput.current.append(sessionId, data);
      // An unopened tab keeps a bounded recent tail. It has no xterm parser
      // yet, so retaining the tail is its consumption boundary.
      if (outputOffset !== undefined) {
        parsedOutputOffsets.current[sessionId] = outputOffset;
        outputConsumed.current?.(sessionId, outputOffset);
      }
    }
  }, [flushPendingOutput]);

  // xterm writes are asynchronous. The empty write establishes a parser
  // boundary. Output arriving after the boundary is sent behind the snapshot.
  const mirrorTerminal = useCallback((id: string, start: (state: TerminalSnapshot) => void, append: (data: string, seq?: number, outputOffset?: number) => void) => {
    const term = terminals.current[id];
    if (!term || !runtime.current) return null;
    const { SerializeAddon } = runtime.current;
    flushPendingOutput(id);
    const boundarySeq = lastWrittenSeq.current[id] || 0;
    const boundaryOffset = receivedOutputOffsets.current[id];
    const pending: Array<{ data: string; seq?: number; outputOffset?: number }> = [];
    let ready = false;
    const receive = (data: string, seq?: number, outputOffset?: number) => { if (ready) append(data, seq, outputOffset); else pending.push({ data, seq, outputOffset }); };
    mirrors.current.set(id, receive);
    term.write("", () => {
      if (mirrors.current.get(id) !== receive) return;
      const serializer = new SerializeAddon();
      term.loadAddon(serializer);
      try {
        const commands = automationBands.current[id]?.snapshot();
        start({ cols: term.cols, rows: term.rows, screen: serializer.serialize(), commandToken: commandToken(id), seq: boundarySeq, outputOffset: boundaryOffset,
          ...(commands?.length ? { commands } : {}) });
      }
      finally { serializer.dispose(); }
      ready = true;
      for (const chunk of pending) append(chunk.data, chunk.seq, chunk.outputOffset);
      pending.length = 0;
    });
    return () => { if (mirrors.current.get(id) === receive) mirrors.current.delete(id); };
  }, [commandToken, flushPendingOutput]);

  const resizeMirror = useCallback((id: string, cols: number, rows: number) => {
    // The next dock must send a PTY resize even when its grid matches the
    // last size sent by this renderer before the window was detached.
    resizeScheduler.current?.dispose(id);
    terminals.current[id]?.resize(cols, rows);
  }, []);

  const restoreScreen = useCallback((id: string, state: TerminalSnapshot, done: () => void) => {
    const term = terminals.current[id];
    if (!term) return;
    term.resize(state.cols, state.rows);
    term.reset();
    if (state.commandToken) {
      commandTokens.current.set(id, state.commandToken);
      const bands = automationBands.current[id];
      if (bands) bands.token = state.commandToken;
    }
    if (state.outputOffset !== undefined) receivedOutputOffsets.current[id] = state.outputOffset;
    term.write(state.screen, () => {
      if (terminals.current[id] !== term) return;
      if (state.commands) automationBands.current[id]?.restore(state.commands);
      if (state.outputOffset !== undefined) {
        parsedOutputOffsets.current[id] = state.outputOffset;
        outputConsumed.current?.(id, state.outputOffset);
      }
      refitTerminal(id); done();
    });
  }, [refitTerminal]);

  const disposeTerminal = useCallback((id: string) => {
    cleanupFns.current[id]?.();
    delete cleanupFns.current[id];
    observers.current[id]?.disconnect();
    delete observers.current[id];
    linkProviders.current[id]?.dispose();
    delete linkProviders.current[id];
    clearHighlightDecorations(id);
    if (pendingHighlightFrames.current[id]) window.cancelAnimationFrame(pendingHighlightFrames.current[id]);
    detachWebgl(id);
    webglBudget.current.forget(id);
    terminals.current[id]?.dispose();
    resizeScheduler.current?.dispose(id);
    if (pendingWriteFrames.current[id]) window.cancelAnimationFrame(pendingWriteFrames.current[id]);
    window.clearTimeout(pendingWriteTimers.current[id]);
    window.clearTimeout(pendingInput.current[id]?.timer);
    delete terminals.current[id];
    delete automationBands.current[id];
    commandTokens.current.delete(id);
    delete fits.current[id];
    delete lastWrittenSeq.current[id];
    delete receivedOutputOffsets.current[id];
    delete parsedOutputOffsets.current[id];
    delete searches.current[id];
    bufferedOutput.current.clear(id);
    delete pendingOutput.current[id];
    delete pendingOutputSizes.current[id];
    delete pendingWriteFrames.current[id];
    delete pendingWriteTimers.current[id];
    delete pendingOutputOffsets.current[id];
    delete pendingHighlightFrames.current[id];
    delete pendingInput.current[id];
    delete lastInputErrorAt.current[id];
    delete cmdBuffer.current[id];
    delete lastDimensions.current[id];
    delete currentDirectories.current[id];
    delete lastHostSize.current[id];
    delete terminalHosts.current[id];
    delete throughputRef.current[id];
    delete runtimeFontSize.current[id];
    delete settingsFontSize.current[id];
    delete appliedDisplaySettings.current[id];
  }, [clearHighlightDecorations, detachWebgl]);

  const findNext = useCallback((id: string, query: string) => {
    if (!id || !query) return;
    searches.current[id]?.findNext(query, { decorations: SEARCH_DECORATIONS });
  }, []);

  const findPrev = useCallback((id: string, query: string) => {
    if (!id || !query) return;
    searches.current[id]?.findPrevious(query, { decorations: SEARCH_DECORATIONS });
  }, []);

  const applyRuntimeFontSize = useCallback((value: number) => {
    const normalized = normalizeFontSize(value);
    runtimeFontSize.current[activeTab] = normalized;
    if (terminals.current[activeTab]) terminals.current[activeTab].options.fontSize = normalized;
    refitTerminal(activeTab);
    return normalized;
  }, [refitTerminal, activeTab]);

  const adjustFontSize = useCallback((delta: number) => {
    const base = runtimeFontSize.current[activeTab]
      ?? normalizeFontSize(overridesRef.current?.[activeTab]?.fontSize ?? settingsRef.current?.terminal.fontSize ?? 14);
    return applyRuntimeFontSize(Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, base + delta)));
  }, [applyRuntimeFontSize, activeTab]);

  const resetFontSize = useCallback(() => applyRuntimeFontSize(
    normalizeFontSize(overridesRef.current?.[activeTab]?.fontSize ?? settingsRef.current?.terminal.fontSize ?? 14),
  ), [applyRuntimeFontSize, activeTab]);

  // Apply live settings changes to every open terminal. Font metrics changes
  // (size/family/line height) invalidate the current cols/rows, so each
  // terminal is refit and the new grid pushed to the remote PTY — otherwise
  // vim/htop layouts stay stale until the next window resize.
  useEffect(() => {
    if (!settings) return;
    const highlights = JSON.stringify([settings.highlightLevel, settings.highlightRules]);
    Object.keys(terminals.current).forEach((id) => {
      const terminal = terminalOverrides?.[id] || settings.terminal;
      const configuredFontSize = normalizeFontSize(terminal.fontSize);
      const theme = getTerminalTheme({ ...settings, terminal });
      const lineHeight = normalizeLineHeight(terminal.lineHeight);
      const cursorStyle = (terminal.cursorStyle || "block") as "block" | "underline" | "bar";
      const metrics = JSON.stringify([terminal.fontFamily, configuredFontSize, lineHeight]);
      const appearance = JSON.stringify([metrics, theme, cursorStyle, terminal.cursorBlink]);
      const previous = appliedDisplaySettings.current[id];
      const term = terminals.current[id];
      // Tab titles, connection states and document edits rebuild the overrides
      // map without changing display settings. Leave unaffected terminals alone.
      if (previous?.appearance !== appearance) {
        if (settingsFontSize.current[id] !== configuredFontSize) {
          settingsFontSize.current[id] = configuredFontSize;
          delete runtimeFontSize.current[id];
        }
        term.options.theme = theme;
        term.options.minimumContrastRatio = getTerminalContrastRatio({ ...settings, terminal });
        const host = terminalHosts.current[id];
        if (host) {
          host.style.setProperty("--terminal", theme?.background || "");
          host.style.backgroundColor = "var(--terminal)";
        }
        term.options.fontFamily = terminal.fontFamily;
        term.options.fontSize = runtimeFontSize.current[id] ?? configuredFontSize;
        term.options.lineHeight = lineHeight;
        term.options.cursorStyle = cursorStyle;
        term.options.cursorBlink = terminal.cursorBlink;
      }
      if (previous?.metrics !== metrics) refitTerminal(id);
      if (previous?.highlights !== highlights || previous?.appearance !== appearance) {
        clearHighlightDecorations(id);
        scheduleDisplayHighlights(id, term);
      }
      // Scrollback remains a new-terminal setting to preserve existing history.
      appliedDisplaySettings.current[id] = { appearance, metrics, highlights };
    });
  }, [settings, terminalOverrides, runtimeReady, refitTerminal, clearHighlightDecorations, scheduleDisplayHighlights]);

  const focusTerminal = useCallback((id: string) => {
    if (!hasActiveOverlay()) terminals.current[id]?.focus();
  }, []);

  useEffect(() => {
    return () => {
      Object.values(pendingInput.current).forEach(queue => window.clearTimeout(queue.timer));
      pendingInput.current = {};
    };
  }, []);

  const getTerminalLines = useCallback((id: string, lineCount: number): string => {
    const term = terminals.current[id];
    if (!term) return "";
    try {
      const buffer = term.buffer.active;
      const lines: string[] = [];
      const totalLines = buffer.length;
      const start = Math.max(0, totalLines - lineCount * 3);
      for (let i = start; i < totalLines; i++) {
        const line = buffer.getLine(i);
        if (line) {
          const text = line.translateToString(true);
          if (text.trim()) lines.push(text);
        }
      }
      return lines.slice(-lineCount).join("\n");
    } catch {
      return "";
    }
  }, []);

  // Current grid size for a terminal, read from the cached dimensions the
  // resize logic already tracks. Feeds the status bar's cols×rows readout.
  const getDimensions = useCallback((id: string): { cols: number; rows: number } | null => {
    return lastDimensions.current[id] || null;
  }, []);

  const getCurrentDirectory = useCallback((id: string): TerminalDirectory | null => {
    return currentDirectories.current[id] || null;
  }, []);

  const stable = useMemo(() => ({
    terminalHosts, runtimeReady, mirrorTerminal, resizeMirror, restoreScreen,
    revealOutput: (id: string, markerId: number) => revealShellOutput(terminals.current[id], markerId),
    writeOutput, commandToken,
    disposeTerminal,
    findNext,
    findPrev,
    focusTerminal,
    refitTerminal,
    getTerminalLines,
    getDimensions,
    getCurrentDirectory,
    adjustFontSize,
    resetFontSize,
  }), [runtimeReady, mirrorTerminal, resizeMirror, restoreScreen, writeOutput, commandToken, disposeTerminal, findNext, findPrev, focusTerminal, refitTerminal, getTerminalLines, getDimensions, getCurrentDirectory, adjustFontSize, resetFontSize]);

  return stable;
}
