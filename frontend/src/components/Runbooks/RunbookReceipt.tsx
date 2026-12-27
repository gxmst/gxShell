import { useRef, useState } from "react";
import { BookOpen, ExternalLink } from "lucide-react";
import { ReadRunbookDocument, ReviewRunbookStep, type RunbookResult } from "../../../wailsjs/go/app/App";
import type { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import type { Tab } from "../../types";
import { isRemoteSession } from "../../utils/sessionIdentity";
import { Label } from "../modals/ModalShell";

export function RunbookReceipt({ entry, receipt, locale, tabs, onJump, pending, onPending }: {
  entry: types.ChangeAuditEntry;
  receipt?: RunbookResult;
  locale: string;
  tabs: Tab[];
  onJump: (id: string) => void;
  pending: boolean;
  onPending: (pending: boolean) => void;
}) {
  const [record, setRecord] = useState(entry);
  const [review, setReview] = useState<types.RunbookAudit["review"]>();
  const [note, setNote] = useState("");
  const [original, setOriginal] = useState("");
  const [sourceError, setSourceError] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);
  const step = record.runbook!;
  const target = tabs.find(tab => tab.id === record.sessionId && isRemoteSession(tab));
  const showSource = async () => {
    const { rootId, relPath, revision } = step;
    setSourceError(false);
    try {
      const doc = await ReadRunbookDocument({ rootId, relPath, revision }, step.startLine);
      const exact = doc.steps.find(item => item.startLine === step.startLine && item.endLine === step.endLine);
      if (exact) setOriginal(exact.command);
      else setSourceError(true);
    } catch { setSourceError(true); }
  };
  const save = async () => {
    if (saving.current || !review || step.review) return;
    saving.current = true;
    onPending(true);
    setError("");
    try {
      setRecord(await ReviewRunbookStep(record.id, review, note.trim()));
    } catch (err) {
      setError(String(err).includes("GX_RUNBOOK_REVIEW_CHANGED") ? t(locale, "runbookReviewChanged") : String(err));
    } finally {
      saving.current = false;
      onPending(false);
    }
  };
  const status = record.outcome === "queued" ? "runbookQueued" : record.outcome === "unverified" ? "runbookUnknown" :
    record.outcome === "success" ? "auditOutcomeOk" : "auditOutcomeFailed";
  const tone = record.outcome === "success" ? "text-ok" : record.outcome === "failed" ? "text-bad" : "text-warn";
  return <>
    <div className="runbook-code">
      <strong>{record.target} · {step.rootId} {step.relPath}:{step.startLine}–{step.endLine}</strong>
      <div>{record.hostLabel} · {record.sessionId}</div>
      <div>{new Date(record.timestamp).toLocaleString(locale)} · {t(locale, step.mode === "exec" ? "runbookExec" : "runbookTerminal")} · {record.durationMs || 0} ms</div>
      {step.inspectionId && <div>{t(locale, "runbookLinked")} · {step.inspectionId}</div>}
      <strong role="status" className={tone}>{t(locale, status)}{step.exitCode != null && " · " + t(locale, "runbookExit", { code: String(step.exitCode) })}</strong>
      {receipt?.output && <pre tabIndex={0}>{receipt.output}</pre>}
      {receipt?.truncated && <span className="text-warn">{t(locale, "runbookTruncated")}</span>}
    </div>
    {receipt && (receipt.auditSaved ? <p>{t(locale, "runbookHistory")}</p> : <p className="text-bad" role="alert">{t(locale, "runbookNotSaved")}</p>)}
    <div className="runbook-row">
      {target && <button className="btn-secondary" disabled={pending} onClick={() => onJump(target.id)}><ExternalLink size={13} />{t(locale, "runbookJump")}</button>}
      {!original && <button className="btn-secondary" onClick={showSource}><BookOpen size={13} />{t(locale, "runbookInspectSource")}</button>}
    </div>
    {original && <pre tabIndex={0}>{original}</pre>}
    {sourceError && <p className="text-warn" role="alert">{t(locale, "runbookChanged")}</p>}
    {step.review ? <div className="runbook-code">
      <strong>{t(locale, "runbookSaved")} · {t(locale, step.review === "verified" ? "runbookVerified" : "runbookAttention")}</strong>
      {step.reviewedAt && <span>{new Date(step.reviewedAt).toLocaleString(locale)}</span>}
      {step.note && <div>{step.note}</div>}
    </div> : receipt?.auditSaved !== false && <>
      <strong>{t(locale, "runbookReview")}</strong>
      <p>{t(locale, "runbookReviewHint")}</p>
      <div className="runbook-row" role="group" aria-label={t(locale, "runbookReview")}>
        {(["verified", "needs_attention"] as const).map(value => <button className="btn-secondary" key={value} disabled={pending} aria-pressed={value === review}
          onClick={() => setReview(value)}>{t(locale, value === "verified" ? "runbookVerified" : "runbookAttention")}</button>)}
      </div>
      <Label text={t(locale, "runbookNote")}>
        <textarea className="input resize-y" rows={2} maxLength={500} value={note} disabled={pending} onChange={event => setNote(event.target.value)} />
      </Label>
      <button className="btn-primary" disabled={!review || pending} onClick={save}>{t(locale, "save")}</button>
      {error && <p role="alert" className="text-bad">{error}</p>}
    </>}
  </>;
}
