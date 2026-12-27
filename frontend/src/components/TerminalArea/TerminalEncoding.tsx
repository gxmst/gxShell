import { useState } from "react";
import { SetTerminalEncoding } from "../../../wailsjs/go/app/App";
import { terminalEncodings } from "../../constants";
import { t } from "../../i18n";

export function TerminalEncoding({ sessionId, encoding, language, onNotify }: {
  sessionId?: string;
  encoding?: string;
  language: string;
  onNotify?: (message: string, tone: "error") => void;
}) {
  const [pending, setPending] = useState(false);
  const value = encoding || "utf-8";
  if (!sessionId) return <span className="tsb-seg tsb-enc">{terminalEncodings[value]}</span>;

  // The workbench receives the effective encoding from the session event and
  // mirrors it into detached windows. Failed changes leave the display intact.
  const change = async (name: string) => {
    setPending(true);
    try {
      await SetTerminalEncoding(sessionId, name);
    } catch (error) {
      onNotify?.(String(error), "error");
    } finally {
      setPending(false);
    }
  };
  return (
    <select
      className="tsb-seg tsb-enc"
      value={value}
      disabled={pending}
      aria-label={t(language, "terminalEncoding")}
      title={t(language, "terminalSessionEncoding")}
      onChange={(event) => void change(event.currentTarget.value)}
    >
      {Object.entries(terminalEncodings).map(([name, label]) => <option key={name} value={name}>{label}</option>)}
    </select>
  );
}
