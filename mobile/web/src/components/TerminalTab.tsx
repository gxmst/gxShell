import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  Activity, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, ChevronUp, Clipboard,
  Eraser, Folder, Keyboard, Minus, MoreHorizontal, PanelsTopLeft, Plus, Unplug, Zap,
} from "lucide-react";
import { isAttachedSession, sessionAddress, sessionKey, type CommandTarget, type CommandTemplate, type MobileWSClient, type Profile, type SessionInfo, type TerminalFrame, type TmuxSession } from "../api";
import { t, type Locale } from "../i18n";
import { savedFontSize, saveDisplayPreference } from "../displayPreferences";
import { Commands } from "./Commands";
import { TmuxSheet } from "./TmuxSheet";
import { ConfirmSheet, Sheet, type Notify } from "./UI";

const terminalKeys = [
  ["Esc", "\x1b"], ["Tab", "\t"], ["^C", "\x03"], [ArrowLeft, "\x1b[D"],
  [ArrowUp, "\x1b[A"], [ArrowDown, "\x1b[B"], [ArrowRight, "\x1b[C"],
] as const;
const moreKeys = [
  ["^D", "\x04"], ["^L", "\x0c"], ["Home", "\x1b[H"], ["End", "\x1b[F"], ["PgUp", "\x1b[5~"], ["PgDn", "\x1b[6~"],
  ...["|", "/", "~", "-", "_", ">", "&", '"', "'"].map(ch => [ch, ch]),
];

type Props = {
  session: SessionInfo;
  profile?: Profile;
  visible: boolean;
  online: boolean;
  onDisconnect: (id: string) => Promise<void>;
  onAttachTmux: (target: TmuxSession) => Promise<void>;
  onOpenOps: () => void;
  onOpenFiles: () => void;
  onRunInTerminal: (sessionId: string, command: string, target: CommandTarget) => Promise<void>;
  wsClient: MobileWSClient;
  commands: CommandTemplate[];
  locale: Locale;
  notify: Notify;
};

type Panel = "options" | "commands" | "disconnect" | "tmux";

export function TerminalTab({ session, profile, visible, online, onDisconnect, onOpenOps, onOpenFiles,
  wsClient, commands, locale, notify, onRunInTerminal, onAttachTmux }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal>();
  const outputOffset = useRef(0);
  const parsingHistory = useRef(false);
  const fitNow = useRef<() => void>();
  const ctrl = useRef(false);
  const [ctrlLatched, setCtrlLatched] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fontSize, setFontSize] = useState(savedFontSize);
  const [panel, setPanel] = useState<Panel>();
  const [paste, setPaste] = useState<{ manual: boolean; text: string }>();
  const clipboardRequest = useRef(0);
  const sessionId = session.id;
  const target = sessionKey(session);
  const tmux = session.attachedKind === "tmux";
  const setCtrl = (value: boolean) => {
    ctrl.current = value;
    setCtrlLatched(value);
  };
  const write = (data: string) => {
    const result = wsClient.sendInput(sessionId, data, session);
    if (result !== true) {
      notify(t(locale, result === "tooLarge" ? "inputTooLarge" : "writeFailed"), "error");
      return false;
    }
    return true;
  };

  useLayoutEffect(() => {
    const host = container.current!;
    const term = new Terminal({
      cursorBlink: true, lineHeight: 1.15,
      fontFamily: '"SFMono-Regular", Menlo, Consolas, monospace',
      theme: { background: "#0a0c10", foreground: "#e6edf7", cursor: "#83b5ff", selectionBackground: "#315080" },
      scrollback: 4000, allowTransparency: false,
    });
    const addon = new FitAddon();
    term.loadAddon(addon);
    term.open(host);
    terminal.current = term;
    outputOffset.current = 0;
    parsingHistory.current = false;
    const fit = () => {
      if (!host.clientWidth || !host.clientHeight) return;
      addon.fit();
      wsClient.sendResize(sessionId, term.cols, term.rows);
    };
    fitNow.current = fit;
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    return () => {
      observer.disconnect();
      term.dispose();
      terminal.current = undefined;
      fitNow.current = undefined;
    };
  }, [sessionId, session.generation, wsClient]);

  useLayoutEffect(() => {
    if (!visible) return;
    const term = terminal.current!;
    const unsubscribe = wsClient.subscribe((type, frame: TerminalFrame) => {
      if (type !== "terminal:data" || frame.sessionId !== sessionId) return;
      // Keep reset, truncation notice and suffix in order with writes queued
      // just before the WebView was hidden. Only release credit after parsing.
      const reset = frame.replay ? "\x1bc" : "";
      const notice = frame.truncated ? t(locale, "outputTruncated") + "\r\n" : "";
      const acknowledge = () => wsClient.acknowledgeOutput(frame);
      if (frame.history) {
        // Put both boundaries on xterm's parser queue. A replay can also
        // contain the first output of a new session, which needs live replies.
        term.write(reset + notice, () => {
          if (terminal.current === term) parsingHistory.current = true;
        });
        term.write(frame.data, () => {
          if (terminal.current === term) parsingHistory.current = false;
          acknowledge();
        });
      } else {
        term.write(reset + notice + frame.data, acknowledge);
      }
      outputOffset.current = frame.outputOffset;
    });
    let stop: (() => void) | undefined;
    const sync = () => {
      if (document.visibilityState === "hidden") {
        stop?.();
        stop = undefined;
      } else {
        stop ??= wsClient.subscribeSession(sessionId, session.generation, outputOffset.current);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stop?.();
      unsubscribe();
    };
  }, [sessionId, session.generation, wsClient, visible, locale]);

  useLayoutEffect(() => {
    const term = terminal.current!;
    term.options.disableStdin = !online || !visible;
    term.options.fontSize = fontSize;
    if (!visible || !online) {
      term.blur();
      setCtrl(false);
      setPanel(undefined);
    }
    if (visible && online) fitNow.current?.();
  }, [visible, online, fontSize, sessionId, session.generation, wsClient]);

  useEffect(() => { saveDisplayPreference("fontSize", String(fontSize)); }, [fontSize]);

  useLayoutEffect(() => {
    setPaste(undefined);
    // A clipboard permission prompt can outlive the original terminal.
    return () => { clipboardRequest.current++; };
  }, [target, visible, online, wsClient]);

  useLayoutEffect(() => {
    if (!visible || !online) return;
    const input = terminal.current!.onData(data => {
      if (parsingHistory.current) return;
      if (ctrl.current) {
        setCtrl(false);
        if (/^[a-z]$/i.test(data)) data = String.fromCharCode(data.toUpperCase().charCodeAt(0) - 64);
      }
      write(data);
    });
    return () => input.dispose();
  }, [visible, online, sessionId, session.generation, session.endpointId, wsClient, locale, notify]);

  const sendKey = (value: string) => {
    setCtrl(false);
    if (!write(value)) return false;
    terminal.current?.focus();
    return true;
  };
  const pasteClipboard = async () => {
    if (!visible || !online) return;
    const request = ++clipboardRequest.current;
    let text: string | undefined;
    try {
      text = await navigator.clipboard?.readText?.();
    } catch { /* Use the system paste menu when the WebView denies reads. */ }
    if (request !== clipboardRequest.current) return;
    if (text === undefined) setPaste({ manual: true, text: "" });
    else if (/[\r\n]/.test(text)) setPaste({ manual: false, text });
    else if (text) sendKey(text);
  };
  const close = () => setPanel(undefined);
  const focus = () => terminal.current?.focus();
  return <div className="main-terminal">
    <div className="terminal-bar row">
      <span className="mono truncate grow">{sessionAddress(session) || session.name}</span>
      <button className="icon-btn" disabled={!online} aria-label={t(locale, "keyboard")} onClick={focus}><Keyboard size={19} /></button>
      <button className="icon-btn" disabled={!online} aria-label={t(locale, "paste")} onClick={pasteClipboard}><Clipboard size={17} /></button>
      <button className="icon-btn" disabled={!online} aria-label={t(locale, "quickCommands")} onClick={() => setPanel("commands")}><Zap size={18} /></button>
      <button className="icon-btn" aria-label={t(locale, "more")} onClick={() => setPanel("options")}><MoreHorizontal size={19} /></button>
    </div>
    <div className="term-host" ref={container} />
    <fieldset className="key-deck" disabled={!online} onMouseDown={e => e.preventDefault()}>
      {expanded && <div className="term-keys extra">
        {moreKeys.map(([label, value]) => <button key={label} onClick={() => sendKey(value)}>{label}</button>)}
      </div>}
      <div className="term-keys">
        <button aria-pressed={ctrlLatched} onClick={() => { setCtrl(!ctrl.current); focus(); }}>Ctrl</button>
        {terminalKeys.map(([Key, value]) => <button key={value} onClick={() => sendKey(value)}>
          {typeof Key === "string" ? Key : <Key size={18} aria-label={Key.displayName} />}
        </button>)}
        <button aria-expanded={expanded} aria-label={t(locale, "moreKeys")} onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronDown size={17} /> : <ChevronUp size={17} />}
        </button>
      </div>
    </fieldset>
    {panel === "options" && <Sheet locale={locale} title={session.name} onClose={close}>
      <div className="list">
        <div className="list-row">
          <span className="grow">{t(locale, "fontSize")}</span>
          <button className="icon-btn subtle" aria-label={t(locale, "smaller")} disabled={fontSize <= 10} onClick={() => setFontSize(fontSize - 1)}><Minus size={16}/></button>
          <strong>{fontSize}</strong>
          <button className="icon-btn subtle" aria-label={t(locale, "larger")} disabled={fontSize >= 20} onClick={() => setFontSize(fontSize + 1)}><Plus size={16}/></button>
        </div>
        {!isAttachedSession(session) && <>
          <button className="list-row" disabled={!online} onClick={() => setPanel("tmux")}><PanelsTopLeft size={18}/>{t(locale, "tmuxSessions")}</button>
          <button className="list-row" onClick={() => { close(); onOpenFiles(); }}><Folder size={18}/>{t(locale, "tabFiles")}</button>
          <button className="list-row" onClick={() => { close(); onOpenOps(); }}><Activity size={18}/>{t(locale, "tabOps")}</button>
        </>}
        <button className="list-row" onClick={() => { terminal.current?.clear(); close(); }}><Eraser size={18}/>{t(locale, "clear")}</button>
        <button className="list-row destructive" onClick={() => setPanel("disconnect")}><Unplug size={18}/>{t(locale, tmux ? "tmuxDetach" : "disconnect")}</button>
      </div>
    </Sheet>}
    {panel === "commands" && <Sheet locale={locale} title={t(locale, "quickCommands")} onClose={close}>
      <Commands session={session} profile={profile} commands={commands} locale={locale} notify={notify}
        onRun={async (command, target) => { await onRunInTerminal(sessionId, command, target); close(); }} />
    </Sheet>}
    {panel === "tmux" && <TmuxSheet host={session} locale={locale} onClose={close} onAttach={onAttachTmux} />}
    {panel === "disconnect" && <ConfirmSheet title={t(locale, tmux ? "tmuxDetachConfirm" : "disconnectConfirm")} locale={locale} action={t(locale, tmux ? "tmuxDetach" : "disconnect")}
      onClose={close} onConfirm={() => onDisconnect(sessionId)}>{session.name}{tmux && <p>{t(locale, "tmuxDetachHint")}</p>}</ConfirmSheet>}
    {paste && <Sheet title={t(locale, paste.manual ? "manualPaste" : "confirmPaste")} locale={locale} onClose={() => setPaste(undefined)}>
      <p className="path">{[session.name, sessionAddress(session)].filter(Boolean).join(" · ")}</p>
      {paste.manual ? <label className="field">{t(locale, "manualPasteHint")}
        <textarea className="input mono" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={paste.text}
          onChange={event => setPaste({ manual: true, text: event.target.value })} />
      </label> : <pre className="code-preview">{paste.text}</pre>}
      <footer className="sheet-actions">
        <button className="btn" onClick={() => setPaste(undefined)}>{t(locale, "cancel")}</button>
        <button className="btn btn-primary" disabled={!paste.text} onClick={() => {
          if (paste.text && sendKey(paste.text)) setPaste(undefined);
        }}>{t(locale, paste.manual ? "sendToTerminal" : "paste")}</button>
      </footer>
    </Sheet>}
  </div>;
}
