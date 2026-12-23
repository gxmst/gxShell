import { useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import type { PendingPrompt } from "../api";
import { Sheet } from "./UI";
import { t, type Locale } from "../i18n";

export function PromptModal({
  prompt,
  locale,
  onResolve,
}: {
  prompt: PendingPrompt;
  locale: Locale;
  onResolve: (id: string, approved: boolean, answers?: string[]) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<string[]>(() =>
    (prompt.questions || []).map(() => ""),
  );
  const [busy, setBusy] = useState(false);

  const submit = async (approved: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await onResolve(prompt.id, approved, prompt.kind === "keyboard_interactive" ? answers : undefined);
    } finally {
      setBusy(false);
    }
  };

  const isChanged = prompt.kind === "hostkey_changed";
  const isKI = prompt.kind === "keyboard_interactive";

  return (
    <Sheet locale={locale} busy={busy} title={t(locale, isChanged ? "promptHostKeyChanged" : isKI ? "promptKI" : "promptHostKey")}>
      <div className="row">
        {isChanged ? <ShieldAlert size={20} className="destructive" /> : <ShieldCheck size={20} className="accent" />}
        <strong className="path">{prompt.host || prompt.name || prompt.sessionId}</strong>
      </div>

        {isChanged && (
          <div className="notice danger">
            <div>{t(locale, "promptHostKeyChangedDesc")}</div>
            {prompt.oldFingerprint && (
              <div className="mono" style={{ marginTop: 6 }}>
                {t(locale, "oldFingerprint")}: {prompt.oldFingerprint}
              </div>
            )}
            {prompt.fingerprint && (
              <div className="mono" style={{ marginTop: 4 }}>
                {t(locale, "newFingerprint")}: {prompt.fingerprint}
              </div>
            )}
          </div>
        )}

        {prompt.kind === "hostkey" && prompt.fingerprint && (
          <div className="card">
            <div className="muted">{t(locale, "fingerprint")}</div>
            <div className="mono">{prompt.fingerprint}</div>
          </div>
        )}

        {isKI && (
          <>
            {prompt.instruction && <div className="muted">{prompt.instruction}</div>}
            {(prompt.questions || []).map((q, idx) => (
              <label key={idx} className="field">
                <span>{q}</span>
                <input
                  className="input"
                  type={prompt.echos?.[idx] ? "text" : "password"}
                  value={answers[idx] || ""}
                  onChange={(e) => {
                    const next = [...answers];
                    next[idx] = e.target.value;
                    setAnswers(next);
                  }}
                />
              </label>
            ))}
          </>
        )}

        <div className="row" style={{ marginTop: 4 }}>
          <button type="button" className="btn grow" disabled={busy} onClick={() => submit(false)}>
            {t(locale, "deny")}
          </button>
          <button
            type="button"
            className={`btn grow ${isChanged ? "btn-danger" : "btn-primary"}`}
            disabled={busy}
            onClick={() => submit(true)}
          >
            {t(locale, isKI ? "submit" : "approve")}
          </button>
        </div>
    </Sheet>
  );
}
