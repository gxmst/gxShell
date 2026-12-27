import { useEffect, useMemo, useRef } from "react";
import { OpenTerminalWindow, CloseTerminalWindow } from "../../../wailsjs/go/app/App";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import type { types } from "../../../wailsjs/go/models";
import type { useTerminal } from "../../hooks/useTerminal";
import { isHostTerminal, tabLabel } from "../../utils/sessionIdentity";
import type { Tab } from "../../types";
import { terminalChannel, type TerminalMessage } from "./channel";

export function NativeTerminalHost({ tab, settings, override, terminal, onDock, onReconnect, notify, isProd = false, target }: {
  tab: Tab; settings: types.AppSettings; override?: types.TerminalSettings; isProd?: boolean; target?: string;
  terminal: ReturnType<typeof useTerminal>; onDock: (id: string) => void;
  onReconnect: (tab: Tab) => Promise<void>;
  notify: (text: string, tone: "error") => void;
}) {
  const title = tabLabel(tab);
  const info = useMemo(() => ({
    title,
    encoding: tab.encoding,
    state: tab.state,
    isProd,
    target,
    settings: {
      terminal: override ?? settings.terminal,
      themeName: settings.themeName,
      language: settings.language,
      highlightLevel: settings.highlightLevel,
      highlightRules: settings.highlightRules,
      smartHighlight: settings.smartHighlight,
    },
  }), [title, tab.encoding, tab.state, settings, override, isProd, target]);
  const latest = useRef({ tab, info, terminal, onDock, onReconnect, notify });
  latest.current = { tab, info, terminal, onDock, onReconnect, notify };
  const channelRef = useRef<BroadcastChannel | null>(null);
  const id = tab.id;
  useEffect(() => {
    const channel = terminalChannel(id);
    channelRef.current = channel;
    let stopMirror: (() => void) | null = null;
    let client = "";
    let disposed = false;
    let opened = false;
    let nativeClosed = false;
    let reconnecting = false;
    const post = (message: TerminalMessage) => { if (!disposed) channel.postMessage(message); };
    const reconnect = async () => {
      if (disposed || nativeClosed || reconnecting) return;
      const { tab, onReconnect } = latest.current;
      if (!isHostTerminal(tab) || (tab.state !== "disconnected" && tab.state !== "error")) {
        post({ kind: "reconnect-finished" });
        return;
      }
      reconnecting = true;
      try {
        await onReconnect(tab);
        post({ kind: "reconnect-finished" });
      } catch (error) {
        post({ kind: "reconnect-finished", error: String(error) });
      } finally {
        reconnecting = false;
      }
    };
    const fail = (error: unknown) => {
      if (disposed) return;
      latest.current.notify(String(error), "error");
      latest.current.onDock(id);
    };
    const off = EventsOn("terminal:window-closed", (closed: string) => {
      if (closed === id) { nativeClosed = true; latest.current.onDock(id); }
    });
    // Schedule creation so a StrictMode probe can dispose without opening a window.
    const opening = window.setTimeout(() => {
      OpenTerminalWindow(id, latest.current.info.title).then(() => {
        opened = true;
        if (disposed && !nativeClosed) void CloseTerminalWindow(id).catch(() => {});
      }).catch(fail);
    }, 0);
    // Sending a snapshot does not mean the child has loaded xterm. Until it
    // confirms restoration, retain a way to dock and release its output credit.
    const waitForRestore = () => window.setTimeout(() => fail(new Error(latest.current.info.settings.language === "zh-CN"
      ? "独立窗口未能加载，终端已放回工作台" : "Terminal window did not load. Returning to the workbench.")), 20000);
    let timeout = waitForRestore();
    channel.onmessage = ({ data }: MessageEvent<TerminalMessage>) => {
      if (data.kind === "ready") {
        if (stopMirror && client === data.client) return;
        if (client && client !== data.client) {
          window.clearTimeout(timeout);
          timeout = waitForRestore();
        }
        client = data.client;
        stopMirror?.();
        stopMirror = latest.current.terminal.mirrorTerminal(id, snapshot => {
          post({ kind: "screen", client: data.client, snapshot, info: latest.current.info });
        }, (chunk, seq, outputOffset) => {
          // Live PTY bytes carry a backend seq and stream directly from Go to
          // the detached window; only synthetic workbench messages (no seq)
          // need BroadcastChannel forwarding.
          if (seq === undefined && outputOffset === undefined) post({ kind: "output", data: chunk });
        });
      } else if (data.kind === "restored" && stopMirror && data.client === client) {
        window.clearTimeout(timeout);
      } else if (data.kind === "reconnect") {
        void reconnect();
      } else if (data.kind === "grid" && Number.isInteger(data.cols) && Number.isInteger(data.rows) && data.cols > 0 && data.rows > 0) {
        latest.current.terminal.resizeMirror(id, data.cols, data.rows);
      }
    };
    return () => {
      disposed = true;
      window.clearTimeout(opening); window.clearTimeout(timeout);
      off(); stopMirror?.(); channel.close(); channelRef.current = null;
      if (opened && !nativeClosed) void CloseTerminalWindow(id).catch(() => {});
    };
  }, [id]);
  useEffect(() => { channelRef.current?.postMessage({ kind: "info", info }); }, [info]);
  return null;
}
