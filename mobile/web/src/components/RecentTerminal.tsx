import { useLayoutEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, sessionAddress, type EndedSession } from "../api";
import { t, type Locale } from "../i18n";
import { Sheet } from "./UI";

// Read-only review. Never subscribe to, resize or send input to a live session.
export function RecentTerminal({ session, locale, onClose }: {
  session: EndedSession;
  locale: Locale;
  onClose: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("loading" as "loading" | "expiredOutput" | "noLogs" | "outputTruncated" | "");
  useLayoutEffect(() => {
    let active = true;
    const terminal = new Terminal({
      disableStdin: true, cursorBlink: false, scrollback: 65536, fontSize: 12,
      theme: { background: "#0a0c10", foreground: "#e6edf7" },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host.current!);
    fit.fit();
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(host.current!);
    void api.lastOutput(session.id).then(output => {
      if (!active) return;
      if (output.generation != null && output.generation !== session.generation) {
        setStatus("expiredOutput");
        return;
      }
      setStatus(!output.data ? "noLogs" : output.startOffset > 0 ? "outputTruncated" : "");
      if (output.data) terminal.write(output.data, () => { if (active) terminal.scrollToBottom(); });
    }).catch(() => { if (active) setStatus("expiredOutput"); });
    return () => {
      active = false;
      observer.disconnect();
      terminal.dispose();
    };
  }, [session]);
  return <Sheet title={session.name} locale={locale} onClose={onClose} large>
    <div className="two-lines">
      <strong>{t(locale, "lastOutput")}</strong>
      <small>{sessionAddress(session)} · {new Date(session.endedAt).toLocaleString(locale)}</small>
    </div>
    {session.error && <p className="notice danger">{session.error}</p>}
    {status && <p role="status" className="notice">{t(locale, status)}</p>}
    <div ref={host} className="last-output" />
  </Sheet>;
}
