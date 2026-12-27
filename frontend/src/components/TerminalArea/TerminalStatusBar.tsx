import { memo, useEffect, useState } from "react";
import clsx from "clsx";
import { CheckCircle2, CircleHelp, CircleX, Folder, Radio, Timer, Zap } from "lucide-react";
import type { ShellCommand } from "../../utils/shellIntegration";
import type { Tab } from "../../types";
import type { types } from "../../../wailsjs/go/models";
import { useSessionMetrics } from "../../hooks/useSessionMetrics";
import { probeLatency } from "../../utils/format";
import { isRemoteSession, sessionProfile, sessionTargetLabel } from "../../utils/sessionIdentity";
import { t } from "../../i18n";
import { TerminalEncoding } from "./TerminalEncoding";

type Dims = { cols: number; rows: number };

// A slim status strip pinned to the bottom of the terminal pane, mirroring
// iTerm2 / Windows Terminal. It is a standalone memo component that subscribes
// to monitor:update itself, so the per-second latency tick re-renders only this
// bar and never punches through the memoized TerminalArea subtree above it.
export const TerminalStatusBar = memo(function TerminalStatusBar(props: {
  tabId: string;
  tab: Tab;
  command?: ShellCommand;
  onRevealCommand?: (id: string, markerId: number) => void;
  profile?: types.Profile;
  broadcastInput?: boolean;
  broadcastCount?: number;
  sessionCount: number;
  getDimensions?: (id: string) => Dims | null | undefined;
  getCurrentDirectory?: (id: string) => { path: string; host?: string } | null | undefined;
  onOpenCurrentDirectory?: (id: string, path: string) => void;
  onNotify?: (message: string, tone: "error") => void;
  snippetBarOpen?: boolean;
  onToggleSnippetBar?: () => void;
  language: string;
}) {
  const { language: propLanguage, tabId: propTabId, getDimensions: propGetDimensions, getCurrentDirectory: propGetCurrentDirectory, tab: propTab, profile: propProfile, onOpenCurrentDirectory: propOnOpenCurrentDirectory, broadcastInput: propBroadcastInput, broadcastCount: propBroadcastCount, sessionCount: propSessionCount, snippetBarOpen: propSnippetBarOpen, onToggleSnippetBar: propOnToggleSnippetBar } = props;
  const lang = propLanguage;
  const remoteHost = isRemoteSession(propTab);
  const probe = useSessionMetrics(remoteHost ? propTabId : undefined)?.probeHistory?.at(-1);
  const [dims, setDims] = useState<Dims | null>(null);
  const [currentDirectory, setCurrentDirectory] = useState("");

  // cols/rows live in a ref inside useTerminal; poll on a low-frequency tick
  // since dimensions only change on window resize or split drag.
  useEffect(() => {
    const read = () => {
      const d = propGetDimensions?.(propTabId);
      if (d && d.cols > 0) setDims((prev) => (prev && prev.cols === d.cols && prev.rows === d.rows ? prev : d));
      else setDims((prev) => (prev === null ? prev : null));
      const path = propGetCurrentDirectory?.(propTabId)?.path || "";
      setCurrentDirectory((prev) => prev === path ? prev : path);
    };
    read();
    const id = window.setInterval(read, 1500);
    return () => window.clearInterval(id);
  }, [propTabId, propGetCurrentDirectory, propGetDimensions]);

  const state = propTab.state;
  const local = !!propTab.local;
  const stateLabel =
    state === "connected" ? (local ? t(lang, "terminalStateReady") : t(lang, "serverStatusConnected"))
    : state === "connecting" ? t(lang, "terminalStateConnecting")
    : state === "reconnecting" ? t(lang, "terminalStateReconnecting")
    : state === "restoring" ? t(lang, "terminalStateRestoring")
    : state === "error" ? t(lang, "terminalStateError")
    : t(lang, "terminalStateDisconnected");

  const profile = sessionProfile(propTab, propProfile);
  const target = sessionTargetLabel(propTab, propProfile, lang);

  const latencyTone = probe?.state === "reply"
    ? (probe.rttMs < 80 ? "tsb-latency-ok" : probe.rttMs <= 200 ? "tsb-latency-warn" : "tsb-latency-bad")
    : "";
  const envColor = !local ? (profile?.color || "") : "";
  const command = state === "connected" ? props.command : undefined;
  const running = command?.finishedAt === undefined;
  const code = command?.exitCode;
  const markerId = command?.markerId;
  const outcome = running ? "running" : code === undefined ? "unknown" : code === 0 ? "success" : "failure";
  const StatusIcon = running ? Timer : code === undefined ? CircleHelp : code === 0 ? CheckCircle2 : CircleX;
  const statusLabel = running ? t(lang, "shellRunning")
    : code === undefined ? t(lang, "shellUnknown") : t(lang, "shellExit", { code: String(code) });
  const commandLabel = markerId === undefined ? statusLabel : statusLabel + " · " + t(lang, "shellShowOutput");

  return (
    <div className="terminal-statusbar" data-state={state}>
      <span className="tsb-seg tsb-state" title={stateLabel}>
        <span className="tsb-dot" />
        <span>{stateLabel}</span>
      </span>
      <span className="tsb-sep" />
      <span className="tsb-seg tsb-target" title={target}>
        {envColor && <span className={clsx("tsb-env-dot", `env-dot-${envColor}`)} aria-hidden="true" />}
        <span>{target}</span>
      </span>

      {currentDirectory && (
        <>
          <span className="tsb-sep" />
          <button
            type="button"
            className="tsb-seg tsb-cwd"
            title={currentDirectory}
            aria-label={currentDirectory}
            disabled={!remoteHost || !propOnOpenCurrentDirectory}
            onClick={() => propOnOpenCurrentDirectory?.(propTabId, currentDirectory)}
          >
            <Folder size={11} />
            <span>{currentDirectory}</span>
          </button>
        </>
      )}

      {remoteHost && probe?.state === "reply" && (
        <>
          <span className="tsb-sep" />
          <span className={clsx("tsb-seg tsb-latency", latencyTone)} title={probe.method.toUpperCase()}>
            {t(lang, "latency")} {probeLatency(probe.rttMs)}
          </span>
        </>
      )}

      <span className="tsb-spacer" />

      {command && (
        <button
          type="button"
          className="tsb-seg tsb-command"
          data-outcome={outcome}
          title={commandLabel}
          aria-label={commandLabel}
          disabled={markerId === undefined || !props.onRevealCommand}
          onClick={() => markerId !== undefined && props.onRevealCommand?.(propTabId, markerId)}
        >
          <StatusIcon size={12} aria-hidden="true" />
          <span>{statusLabel}</span>
        </button>
      )}

      {propOnToggleSnippetBar && (
        <>
          <button
            type="button"
            className={clsx("tsb-seg tsb-snippet-btn", propSnippetBarOpen && "tsb-snippet-btn-active")}
            onClick={propOnToggleSnippetBar}
            title={t(lang, "snippetsToggleHint")}
            aria-label={t(lang, "snippetsLabel")}
            aria-pressed={!!propSnippetBarOpen}
          >
            <Zap size={11} />
            <span>{t(lang, "snippetsLabel")}</span>
          </button>
          <span className="tsb-sep" />
        </>
      )}

      {propBroadcastInput && (propBroadcastCount || 0) > 1 && (
        <span className="tsb-seg tsb-broadcast" title={t(lang, "terminalInputBroadcastOn")}>
          <Radio size={11} />
          {propBroadcastCount}
        </span>
      )}
      {dims && (
        <span className="tsb-seg tsb-dims">{dims.cols}×{dims.rows}</span>
      )}
      <span className="tsb-sep" />
      <TerminalEncoding
        key={propTabId}
        sessionId={!local && state === "connected" ? propTabId : undefined}
        encoding={propTab.encoding}
        language={lang}
        onNotify={props.onNotify}
      />
      <span className="tsb-sep" />
      <span className="tsb-seg tsb-sessions" title={t(lang, "activeSessions")}>
        {t(lang, propSessionCount === 1 ? "sessionCountOne" : "sessionCountMany", { count: String(propSessionCount) })}
      </span>
    </div>
  );
});
