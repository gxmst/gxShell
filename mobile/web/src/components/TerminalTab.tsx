import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  Activity, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, ChevronUp, Clipboard,
  Eraser, Folder, Keyboard, Minus, MoreHorizontal, Plus, Unplug, Zap,
} from "lucide-react";
import type { CommandTemplate, MobileWSClient, Profile, SessionInfo } from "../api";
import { t, type Locale } from "../i18n";
import { Commands } from "./Commands";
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
  onOpenOps: () => void;
  onOpenFiles: () => void;
  wsClient: MobileWSClient;
  commands: CommandTemplate[];
  locale: Locale;
  notify: Notify;
};

type Panel = "options" | "commands" | "disconnect";

function savedFontSize() {
  try {
    const size = Number(localStorage.getItem("gxshell:mobile:fontSize"));
    if (size >= 10 && size <= 20) return size;
  } catch { /* Use the default when preferences are unavailable. */ }
  return 13;
}

export function TerminalTab({ session, profile, visible, online, onDisconnect, onOpenOps, onOpenFiles,
  wsClient, commands, locale, notify }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal>();
  const fitNow = useRef<() => void>();
  const ctrl = useRef(false);
  const [ctrlLatched, setCtrlLatched] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fontSize, setFontSize] = useState(savedFontSize);
  const [panel, setPanel] = useState<Panel>();
  const [paste, setPaste] = useState("");
  const sessionId = session.id;
  const setCtrl = (value: boolean) => {
    ctrl.current = value;
    setCtrlLatched(value);
  };
  const write = (data: string) => {
    if (!wsClient.sendInput(sessionId, data)) {
      notify(t(locale, "writeFailed"), "error");
      return false;
    }
    return true;
  };

  useLayoutEffect(() => {
    const host = container.current!;
    const term = new Terminal({
      cursorBlink: true, fontSize: savedFontSize(), lineHeight: 1.15,
      fontFamily: '"SFMono-Regular", Menlo, Consolas, monospace',
      theme: { background: "#0a0c10", foreground: "#e6edf7", cursor: "#83b5ff", selectionBackground: "#315080" },
      scrollback: 4000, allowTransparency: false,
    });
    const addon = new FitAddon();
    term.loadAddon(addon);
    term.open(host);
    terminal.current = term;
    const fit = () => {
      if (!host.clientWidth || !host.clientHeight) return;
      addon.fit();
      wsClient.sendResize(sessionId, term.cols, term.rows);
    };
    fitNow.current = fit;
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    const unsubscribe = wsClient.subscribe((type, payload) => {
      if (type !== "terminal:data" || payload?.sessionId !== sessionId || typeof payload.data !== "string") return;
      if (payload.generation != null && session.generation != null && payload.generation !== session.generation) return;
      if (payload.replay) term.reset();
      term.write(payload.data);
    });
    wsClient.subscribeSession(sessionId);
    return () => {
      observer.disconnect();
      unsubscribe();
      wsClient.unsubscribeSession(sessionId);
      term.dispose();
      terminal.current = undefined;
      fitNow.current = undefined;
    };
  }, [sessionId, session.generation, wsClient]);

  useLayoutEffect(() => {
    const term = terminal.current!;
    term.options.disableStdin = !online || !visible;
    term.options.fontSize = fontSize;
    try { localStorage.setItem("gxshell:mobile:fontSize", String(fontSize)); } catch { /* In-memory only. */ }
    if (!visible || !online) {
      term.blur();
      setCtrl(false);
      setPanel(undefined);
      setPaste("");
    }
    if (visible && online) fitNow.current?.();
  }, [visible, online, fontSize]);

  useEffect(() => {
    if (!visible || !online) return;
    const input = terminal.current!.onData(data => {
      if (ctrl.current) {
        setCtrl(false);
        if (/^[a-z]$/i.test(data)) data = String.fromCharCode(data.toUpperCase().charCodeAt(0) - 64);
      }
      write(data);
    });
    return () => input.dispose();
  }, [visible, online, sessionId, wsClient, locale, notify]);

  const sendKey = (value: string) => {
    setCtrl(false);
    if (write(value)) terminal.current?.focus();
  };
  const pasteClipboard = async () => {
    const term = terminal.current;
    if (!term) return;
    try {
      const text = await navigator.clipboard.readText();
      if (term !== terminal.current || term.options.disableStdin || !text) return;
      if (/[\r\n]/.test(text)) setPaste(text);
      else sendKey(text);
    } catch { notify(t(locale, "pasteFailed"), "error"); }
  };
  const close = () => setPanel(undefined);
  const focus = () => terminal.current?.focus();
  return <div className="main-terminal">
    <div className="terminal-bar row">
      <span className="mono truncate grow">{profile ? profile.username + "@" + profile.host + ":" + profile.port : session.name}</span>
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
        <button className="list-row" onClick={() => { close(); onOpenFiles(); }}><Folder size={18}/>{t(locale, "tabFiles")}</button>
        <button className="list-row" onClick={() => { close(); onOpenOps(); }}><Activity size={18}/>{t(locale, "tabOps")}</button>
        <button className="list-row" onClick={() => { terminal.current?.clear(); close(); }}><Eraser size={18}/>{t(locale, "clear")}</button>
        <button className="list-row destructive" onClick={() => setPanel("disconnect")}><Unplug size={18}/>{t(locale, "disconnect")}</button>
      </div>
    </Sheet>}
    {panel === "commands" && <Sheet locale={locale} title={t(locale, "quickCommands")} onClose={close}>
      <Commands session={session} profile={profile} commands={commands} locale={locale} notify={notify}
        onRun={async command => { if (write(command + "\r")) close(); }} />
    </Sheet>}
    {panel === "disconnect" && <ConfirmSheet title={t(locale, "disconnectConfirm")} locale={locale} action={t(locale, "disconnect")}
      onClose={close} onConfirm={() => onDisconnect(sessionId)}>{session.name}</ConfirmSheet>}
    {paste && <ConfirmSheet title={t(locale, "confirmPaste")} locale={locale} action={t(locale, "paste")} danger={false}
      onClose={() => setPaste("")} onConfirm={() => sendKey(paste)}>
      <p>{session.name}</p><pre className="code-preview">{paste}</pre>
    </ConfirmSheet>}
  </div>;
}
