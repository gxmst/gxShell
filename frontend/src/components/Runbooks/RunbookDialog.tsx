import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, Search, ShieldCheck, X } from "lucide-react";
import {
  ExecuteRunbookStep, ReadRunbookDocument, SearchRunbookReport,
  type RunbookDocument, type RunbookMatch, type RunbookReport, type RunbookResult,
} from "../../../wailsjs/go/app/App";
import type { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import type { RunbookLaunch, Tab } from "../../types";
import { sameBatchTarget, type BatchCommandTarget } from "../../utils/batchCommand";
import { commandSnapshot, commandTarget } from "../../utils/terminalCommand";
import { isProdProfile } from "../../utils/prodGuard";
import { isRemoteSession, sessionTargetLabel } from "../../utils/sessionIdentity";
import { DialogHeader, Label, ModalDismissButton, ModalShell } from "../modals/ModalShell";
import { RunbookReceipt } from "./RunbookReceipt";
import "./runbooks.css";

type Props = {
  launch: RunbookLaunch;
  tabs: Tab[];
  profiles: types.Profile[];
  locale: string;
  onClose: () => void;
  onJump: (sessionId: string) => void;
};

function sourceOf({ rootId, relPath, revision }: types.RunbookSource) {
  return { rootId, relPath, revision };
}

function describeError(locale: string, error: unknown) {
  const reasons = {
    GX_COMMAND_TARGET_CHANGED: "commandTargetChanged",
    GX_RUNBOOK_CHANGED: "runbookChanged",
    GX_RUNBOOK_DECLINED: "runbookDeclined",
    GX_RUNBOOK_BUSY: "runbookBusy",
    GX_RUNBOOK_RAW_CLI: "runbookRaw",
    GX_RUNBOOK_BLOCKED: "runbookBlocked",
  } as const;
  const reason = Object.entries(reasons).find(([code]) => String(error).includes(code));
  return reason ? t(locale, reason[1]) : String(error);
}

function StepFormat({ locale }: { locale: string }) {
  return <div className="runbook-format">
    <span>{t(locale, "runbookFormat")}</span>
    <pre>{'```sh name="Uptime"\nuptime\n```'}</pre>
  </div>;
}

// Keep the backend's numbered text intact, including empty lines and indent.
const NumberedSource = memo(function NumberedSource({ excerpt, query, hit, step }: {
  excerpt?: RunbookDocument["excerpt"]; query: string; hit: RunbookMatch; step?: RunbookDocument["steps"][number];
}) {
  const source = useRef<HTMLPreElement>(null);
  const content = excerpt?.content ?? hit.excerpt;
  // Match the separators used by tokenizeQuery in backend/runbook.
  const terms = query.toLowerCase().split(/[ \t\r\n,，;；]+/).filter(Boolean);
  const range = step || hit;
  useLayoutEffect(() => {
    const box = source.current;
    if (!box) return;
    // Paging temporarily removes the focused pagination button or step picker.
    if (excerpt && document.activeElement === document.body) box.focus();
    // Scroll only the excerpt. Moving the outer dialog would hide the controls.
    const first = box.querySelector("mark");
    box.scrollTop = first ? Math.max(0, first.offsetTop - 20) : 0;
  }, [excerpt, query, range]);
  return <pre ref={source} tabIndex={excerpt ? 0 : undefined}>{content.split("\n").map((line, index) => {
    const number = Number.parseInt(line, 10);
    const inRange = number >= range.startLine && number <= range.endLine;
    const text = line.slice(line.indexOf(":") + 1).toLowerCase();
    const highlight = inRange && (step !== undefined || terms.some(term => text.includes(term)));
    return <Fragment key={index}>{index > 0 && "\n"}{highlight ? <mark>{line}</mark> : line}</Fragment>;
  })}</pre>;
});

function SearchResults({ report, query, locale, previous, select }: {
  report: RunbookReport; query: string; locale: string; previous?: RunbookMatch; select: (hit: RunbookMatch) => void;
}) {
  return <>
    <div role="status" className="runbook-scope">
      <span>{t(locale, "runbookScope", { files: String(report.scannedFiles), roots: String(report.rootCount) })}</span>
      {report.truncated && <span className="text-warn">{t(locale, "runbookLimited")}</span>}
      {!!report.skippedRoots?.length && <span className="text-warn">{t(locale, "runbookSkipped")} · {report.skippedRoots.join(", ")}</span>}
      {!!report.readErrors && <span className="text-warn">{t(locale, "runbookErrors", { count: String(report.readErrors) })}</span>}
      {!!report.omittedHits && <span>{t(locale, "runbookOmitted", { count: String(report.omittedHits) })}</span>}
    </div>
    {!report.matches.length && <p>{t(locale, "runbookNoMatch")}</p>}
    {report.matches.map(hit => <button type="button" key={hit.rootId + "/" + hit.relPath} className="runbook-match"
      autoFocus={hit === previous} onClick={() => select(hit)}>
      <strong>{hit.rootId} {hit.relPath}:{hit.startLine}–{hit.endLine}</strong>
      <NumberedSource query={query} hit={hit} />
    </button>)}
  </>;
}

type RunbookTarget = BatchCommandTarget & { address: string };

function StepPreview({ launch, locale, hit, query, targets, selected, onSelect, back, pending, onPending, onResult }: {
  launch: RunbookLaunch; locale: string; hit: RunbookMatch; query: string;
  targets: RunbookTarget[]; selected?: RunbookTarget; onSelect: (target?: RunbookTarget) => void;
  back: () => void; pending: boolean; onPending: (active: boolean) => void; onResult: (result: RunbookResult) => void;
}) {
  const current = targets.find(item => item.id === selected?.id);
  const valid = selected && current && sameBatchTarget(selected, current);
  const [page, setPage] = useState(Math.max(1, hit.startLine - 8));
  const [doc, setDoc] = useState<RunbookDocument>();
  const [stepLine, setStepLine] = useState(0);
  const [mode, setMode] = useState<types.RunbookAudit["mode"]>("exec");
  const [prodChecked, setProdChecked] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const step = doc?.steps.find(item => item.startLine === stepLine);
  const prod = isProdProfile(selected);
  useEffect(() => {
    let active = true;
    setError("");
    setDoc(undefined);
    void ReadRunbookDocument(sourceOf(hit), page).then(data => {
      if (active) setDoc(data);
    }).catch(err => { if (active) setError(describeError(locale, err)); });
    return () => { active = false; };
  }, [hit, page, locale]);

  const execute = async () => {
    if (!valid || !step || (prod && !prodChecked) || running.current) return;
    running.current = true;
    onPending(true);
    setError("");
    try {
      const receipt = await ExecuteRunbookStep({
        source: sourceOf(hit), startLine: step.startLine, sessionId: selected.id,
        target: commandSnapshot(selected), mode, inspectionId: launch.inspectionId,
      });
      onResult(receipt);
    } catch (err) {
      setError(describeError(locale, err));
      setProdChecked(false);
    } finally {
      onPending(false);
      running.current = false;
    }
  };
  const excerpt = doc?.excerpt;
  const preview = <div className="runbook-body">
    {launch.inspectionId && <div className="runbook-address">{t(locale, "runbookLinked")} · {launch.inspectionId}</div>}
    <div className="runbook-row">
      <button type="button" className="btn-secondary" autoFocus disabled={pending} onClick={back}><ArrowLeft size={13} />{t(locale, "runbookResults")}</button>
      <strong title={hit.path}>{hit.rootId} {hit.relPath}</strong>
    </div>
    {!doc && !error && <p role="status">{t(locale, "loading")}</p>}
    {doc && excerpt && <>
      <div className="runbook-source">
        <div className="runbook-row">
          <span>{t(locale, "runbookSource")} · {excerpt.startLine}–{excerpt.endLine} / {excerpt.totalLines}</span>
          {(excerpt.startLine > 1 || excerpt.endLine < excerpt.totalLines) && <>
            <button className="mini-btn" aria-label={t(locale, "runbookEarlier")} disabled={pending || excerpt.startLine <= 1} onClick={() => setPage(Math.max(1, excerpt.startLine - 40))}><ChevronLeft size={13} /></button>
            <button className="mini-btn" aria-label={t(locale, "runbookLater")} disabled={pending || excerpt.endLine >= excerpt.totalLines} onClick={() => setPage(excerpt.endLine + 1)}><ChevronRight size={13} /></button>
          </>}
        </div>
        <NumberedSource excerpt={excerpt} query={query} hit={hit} step={step} />
      </div>
      {!doc.steps.length ? <><p>{t(locale, "runbookReadOnly")}</p><StepFormat locale={locale} /></> : <>
        <div className="runbook-fields">
          <Label text={t(locale, "runbookStep")}>
            <select className="input" disabled={pending} value={stepLine} onChange={event => {
              const line = Number(event.target.value);
              setStepLine(line);
              if (line && (line < excerpt.startLine || line > excerpt.endLine)) setPage(Math.max(1, line - 6));
              setProdChecked(false);
              setError("");
            }}>
              <option value={0}>{t(locale, "runbookChoose")}</option>
              {doc.steps.map(item => <option value={item.startLine} key={item.startLine}>{item.name} · {item.startLine}–{item.endLine}</option>)}
            </select>
          </Label>
          <Label text={t(locale, "runTarget")}>
            <select className="input" disabled={pending} value={valid ? selected.id : ""} onChange={event => {
              onSelect(targets.find(item => item.id === event.target.value)); setProdChecked(false); setError("");
            }}>
              <option value="">{t(locale, "runbookTarget")}</option>
              {targets.map(item => <option key={item.id} value={item.id}>{isProdProfile(item) && "PROD · "}{item.title} · {item.address}</option>)}
            </select>
          </Label>
        </div>
        {(selected && !valid || launch.inspectionId && !targets.length) && <p role="alert" className="text-warn">{t(locale, "commandTargetChanged")}</p>}
        {step && <>
          <div className="runbook-code">
            <strong>{step.name} · {hit.relPath}:{step.startLine}–{step.endLine}</strong>
            <pre tabIndex={0}>{step.command}</pre>
          </div>
          <div role="group" className="runbook-row runbook-mode" aria-label={t(locale, "runbookMode")}>
            {(["exec", "terminal"] as const).map(value => <button type="button" key={value} disabled={pending}
              className="btn-secondary" aria-pressed={mode === value} onClick={() => { setMode(value); setProdChecked(false); setError(""); }}>
              {t(locale, value === "exec" ? "runbookExec" : "runbookTerminal")}
            </button>)}
            <p>{t(locale, mode === "exec" ? "runbookExecHint" : "runbookTerminalHint")}</p>
          </div>
        </>}
      </>}
    </>}
    {!step && error && <p className="text-bad" role="alert">{error}</p>}
  </div>;
  return <>
    {preview}
    {step && <div className="runbook-actions runbook-row">
      {error && <p className="text-bad" role="alert">{error}</p>}
      <div className="runbook-destination">
        {valid ? <>
          <strong>{current.address}</strong> · {selected.title} · {selected.id}
          {prod && <label className="text-warn"><input type="checkbox" checked={prodChecked} disabled={pending}
            onChange={event => setProdChecked(event.target.checked)} /> PROD · {t(locale, "runbookProd")}</label>}
        </> : t(locale, "runbookTarget")}
      </div>
      <button type="button" className="btn-primary" onClick={execute} disabled={!valid || pending || prod && !prodChecked}>
        <ShieldCheck size={14} />{t(locale, pending ? "runbookPending" : "runbookApprove")}
      </button>
    </div>}
  </>;
}

export default function RunbookDialog(props: Props) {
  const { launch, tabs, profiles, locale, onClose } = props;
  const [query, setQuery] = useState(launch.query || "");
  const [search, setSearch] = useState({ query: launch.query?.trim() || "" });
  const [report, setReport] = useState<RunbookReport>();
  const [hit, setHit] = useState<RunbookMatch>();
  const [previous, setPrevious] = useState<RunbookMatch>();
  const targets = useMemo(() => {
    const byId = new Map(profiles.map(profile => [profile.id, profile]));
    return tabs.filter(tab => isRemoteSession(tab) && tab.endpointId && (!launch.inspectionId || tab.id === launch.sessionId))
      .map(tab => {
        const profile = byId.get(tab.profileId);
        return { ...commandTarget(tab, profile), address: sessionTargetLabel(tab, profile, locale) };
      });
  }, [launch, tabs, profiles, locale]);
  // Keep the exact choice across files and receipts. A reconnect must invalidate
  // it, even if the replacement session reuses the same ID.
  const [selected, setSelected] = useState(() => targets.find(item => item.id === launch.sessionId));
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<RunbookResult>();
  const [error, setError] = useState("");
  const entry = receipt?.entry || launch.entry;
  const title = t(locale, entry ? "runbookReceipt" : "runbookTitle");

  useEffect(() => {
    if (!search.query) return;
    let active = true;
    setError("");
    setReport(undefined);
    void SearchRunbookReport(search.query).then(data => {
      if (active) setReport(data);
    }).catch(err => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [search]);

  return <ModalShell className="runbook-dialog" ariaLabel={title} onClose={() => { if (!pending) onClose(); }}
    dismissOnBackdrop={!pending && !entry} dismissOnEscape={!pending} animateClose={!pending}>
    <div className="runbook-top">
      <DialogHeader icon={<BookOpen size={16} />} title={title} />
      <ModalDismissButton className="mini-btn" disabled={pending} aria-label={t(locale, "close")}><X size={15} /></ModalDismissButton>
    </div>
    {entry ? <div className="runbook-body" key={entry.id}>
      <RunbookReceipt {...props} entry={entry} receipt={receipt} pending={pending} onPending={setPending} />
      {receipt && <button type="button" className="btn-secondary" disabled={pending} onClick={() => setReceipt(undefined)}>{t(locale, "runbookAnother")}</button>}
    </div> : hit ? <StepPreview launch={launch} locale={locale} hit={hit} query={search.query}
      targets={targets} selected={selected} onSelect={setSelected} back={() => { setPrevious(hit); setHit(undefined); }}
      pending={pending} onPending={setPending} onResult={setReceipt} /> : <div className="runbook-body">
      {launch.inspectionId && <div className="runbook-address">{t(locale, "runbookLinked")} · {launch.inspectionId}</div>}
      <form className="runbook-row" onSubmit={event => { event.preventDefault(); if (query.trim()) setSearch({ query: query.trim() }); }}>
        <input type="search" className="input" aria-label={t(locale, "runbookSearch")} placeholder={t(locale, "runbookSearch")}
          value={query} maxLength={200} onChange={event => setQuery(event.target.value)} />
        <button type="submit" className="btn-primary" disabled={!query.trim()}><Search size={13} />{t(locale, "search")}</button>
      </form>
      {error && <p role="alert" className="text-bad">{error}</p>}
      {!search.query || report?.rootCount === 0 ? <>{report && <p>{t(locale, "runbooksEmpty")}</p>}<p>{t(locale, "runbookIntro")}</p><StepFormat locale={locale} /></> :
        report ? <SearchResults locale={locale} report={report} query={search.query} previous={previous} select={setHit} /> : !error && <p role="status">{t(locale, "loading")}</p>}
    </div>}
  </ModalShell>;
}
