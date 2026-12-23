import { useMemo, useRef, useState } from "react";
import { ArrowDownToLine, ArrowUpFromLine, ChevronRight, RefreshCw, Search } from "lucide-react";
import { useTransfers, type TransferHistoryItem } from "../../hooks/useTransfers";
import { inTransferScope, retrySessionId, retryTargets } from "../../utils/transferScope";
import { t, type LangKey } from "../../i18n";
import { ResultPager } from "../ResultPager";

const pageSize = 8;
const statusLabels = {
  succeeded: "transferComplete",
  failed: "transferFailed",
  cancelled: "transferCancelled",
} as const;
type RetryState = "transferRetrying" | "transferRetryDone" | "transferRetryError";

function HistoryRow({ item, lang, origin, dateFormat, expanded, onToggle, retryState, onRetry }: {
  item: TransferHistoryItem;
  origin?: string;
  lang: string;
  dateFormat: Intl.DateTimeFormat;
  expanded: boolean;
  onToggle: () => void;
  retryState?: RetryState;
  onRetry: (choice?: string) => void;
}) {
  const { sessions } = useTransfers();
  const [choice, setChoice] = useState("");
  const Direction = item.direction === "upload" ? ArrowUpFromLine : ArrowDownToLine;
  const canRetry = !item.ok && item.retryable && item.sourcePath && item.targetPath;
  const needsChoice = canRetry && sessions && !retrySessionId(item, sessions);
  const candidates = needsChoice ? retryTargets(item, sessions) : [];
  const selected = candidates.find(session => session.id === choice);
  const pending = retryState === "transferRetrying";
  const paths: [LangKey, string | undefined][] = [
    ["transferSource", item.sourcePath], ["transferTarget", item.targetPath],
  ];
  if (origin) paths.unshift(["transferOrigin", origin]);
  if (!item.sourcePath && !item.targetPath) paths.push(["transferPath", item.path]);
  return (
    <div className="xfer-history-row" data-status={item.status}>
      <div className="xfer-history-line">
        <button type="button" className="xfer-history-summary" aria-expanded={expanded} onClick={onToggle}>
          <ChevronRight size={13} className="xfer-history-chevron" />
          <Direction size={15} className={item.direction === "upload" ? "text-warn" : "text-accent"} />
          <span className="xfer-history-file">
            <span className="xfer-center-item-name" title={item.path}>{item.name}</span>
            {origin && <span className="xfer-history-origin" title={origin}>{origin}</span>}
            <span className="xfer-history-time">
              {t(lang, item.direction)}{item.finishedAt > 0 && <> · <time>{dateFormat.format(item.finishedAt)}</time></>}
            </span>
          </span>
          <span className="xfer-history-status">{t(lang, statusLabels[item.status])}</span>
        </button>
        {canRetry && <button type="button" className="mini-btn" title={t(lang, "retry")}
          aria-label={`${t(lang, "retry")} ${item.name}`} disabled={pending || !!(needsChoice && expanded && !selected)}
          onClick={() => {
            if (needsChoice && !expanded) onToggle();
            else onRetry(selected?.id);
          }}>
          <RefreshCw size={13} />
        </button>}
      </div>
      {expanded && <div className="xfer-history-details">
        <dl>{paths.map(([label, path]) => path && (
          <div key={label}><dt>{t(lang, label)}</dt><dd>{path}</dd></div>
        ))}</dl>
        {item.error && <div className="xfer-history-error">{item.error}</div>}
        {needsChoice && (candidates.length ? (
          <label className="xfer-retry-target">
            {t(lang, "transferRetryTarget")}
            <select value={selected?.id || ""} onChange={event => setChoice(event.target.value)} disabled={pending}>
              <option value="" disabled>{t(lang, "transferChooseTerminal")}</option>
              {candidates.map(session => (
                <option key={session.id} value={session.id}>{session.title} · {session.id}</option>
              ))}
            </select>
          </label>
        ) : <div role="status" className="xfer-history-error">{t(lang, "transferReconnectFirst")}</div>)}
      </div>}
      {retryState && <div role="status" className="xfer-retry-state" data-failed={retryState === "transferRetryError"}>
        {t(lang, retryState)}
      </div>}
    </div>
  );
}

type HistoryProps = {
  lang: string;
  sessionId: string;
  runtimeId?: string;
  compact?: boolean;
  allowAll?: boolean;
};

export function TransferHistory({ lang, sessionId, runtimeId = "", compact, allowAll }: HistoryProps) {
  const [all, setAll] = useState(false);
  const scope = allowAll && all ? "" : sessionId;
  return <HistoryList key={JSON.stringify([scope, runtimeId])} lang={lang} sessionId={scope}
    runtimeId={scope ? runtimeId : ""} compact={compact}
    onScopeChange={allowAll && sessionId ? setAll : undefined} />;
}

function HistoryList({ lang, sessionId, runtimeId = "", compact, onScopeChange }: HistoryProps & {
  onScopeChange?: (all: boolean) => void;
}) {
  const { history, sessions, clearHistory, retryTransfer } = useTransfers();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<string>();
  const [retries, setRetries] = useState<Record<string, RetryState>>({});
  const [confirmation, setConfirmation] = useState<number[]>();
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(lang, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }), [lang]);
  const scoped = useMemo(() => history.filter(item => inTransferScope(item, sessionId, runtimeId)),
    [history, sessionId, runtimeId]);
  const origins = useMemo(() => {
    const byJob = new Map<string, string>();
    if (!sessionId) {
      for (const item of scoped) {
        const terminal = sessions?.find(session => inTransferScope(item, session.id, session.runtimeId));
        byJob.set(item.key, terminal?.title ? `${terminal.title} · ${item.sessionId}` : item.sessionId);
      }
    }
    return byJob;
  }, [scoped, sessionId, sessions]);
  const filtered = useMemo(() => {
    const text = query.trim().toLocaleLowerCase();
    return scoped.filter(item => {
      if (status && item.status !== status) return false;
      return !text || [item.name, item.path, item.sourcePath, item.targetPath, item.error, origins.get(item.key)]
        .some(value => value?.toLocaleLowerCase().includes(text));
    });
  }, [query, scoped, status, origins]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
  const first = currentPage * pageSize;
  const changePage = (next: number) => {
    setPage(next);
    if (list.current) list.current.scrollTop = 0;
  };
  const revisions = scoped.map(item => item.revision ?? 0);
  const changed = confirmation && (confirmation.length !== revisions.length ||
    confirmation.some((revision, index) => revision !== revisions[index]));

  const confirmClear = async () => {
    if (!confirmation || clearing || changed) return;
    setClearing(true);
    try {
      if (await clearHistory(sessionId, runtimeId, confirmation)) {
        setQuery("");
        setStatus("");
        setExpanded(undefined);
        setRetries({});
        changePage(0);
      } else setError(t(lang, "transferHistoryChanged"));
    } catch (err) {
      setError(String(err));
    } finally {
      setConfirmation(undefined);
      setClearing(false);
    }
  };

  const retry = async (item: TransferHistoryItem, choice?: string) => {
    if (retries[item.key] === "transferRetrying") return;
    const update = (state: RetryState) => setRetries(previous => ({ ...previous, [item.key]: state }));
    update("transferRetrying");
    try {
      update(await retryTransfer(item, choice) ? "transferRetryDone" : "transferRetryError");
    } catch {
      update("transferRetryError");
    }
  };

  if (compact && !scoped.length) return null;
  const content = (
    <section className="xfer-center-section xfer-history" aria-label={t(lang, "transferHistory")}>
      <div className="xfer-center-section-title">
        <span>{t(lang, "transferHistory")}</span>
        {onScopeChange && <select aria-label={t(lang, "transferHistoryScope")} value={sessionId ? "session" : "all"}
          disabled={clearing} onChange={event => onScopeChange(event.target.value === "all")}>
          <option value="session">{t(lang, "transferThisSession")}</option>
          <option value="all">{t(lang, "transferAllSessions")}</option>
        </select>}
        {scoped.length > 0 && !confirmation && (
          <button type="button" className="text-button" onClick={() => { setError(""); setConfirmation(revisions); }}>
            {t(lang, "clearHistory")}
          </button>
        )}
      </div>
      {confirmation && <div className="xfer-clear-confirm" role="alert">
        <span>{changed && !clearing ? t(lang, "transferHistoryChanged") :
          t(lang, sessionId ? "transferClearSession" : "transferClearAll", { count: String(confirmation.length) })}</span>
        <button type="button" className="text-button" disabled={clearing} onClick={() => setConfirmation(undefined)}>
          {t(lang, "cancel")}
        </button>
        {!changed && <button type="button" className="text-button" disabled={clearing} onClick={() => void confirmClear()}>
          {t(lang, "confirm")}
        </button>}
      </div>}
      {error && <div role="alert" className="xfer-history-error">{error}</div>}
      {scoped.length > 0 && <div className="xfer-history-tools">
        <label>
          <Search size={14} />
          <input type="search" value={query} placeholder={t(lang, "transferHistorySearch")}
            aria-label={t(lang, "transferHistorySearch")} onChange={event => { setQuery(event.target.value); changePage(0); }} />
        </label>
        <select value={status} aria-label={t(lang, "transferStatusFilter")}
          onChange={event => { setStatus(event.target.value); changePage(0); }}>
          <option value="">{t(lang, "all")}</option>
          {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{t(lang, label)}</option>)}
        </select>
      </div>}
      {filtered.length ? <>
        <div className="xfer-center-list" ref={list}>
          {filtered.slice(first, first + pageSize).map(item => (
            <HistoryRow key={item.key} item={item} origin={origins.get(item.key)} lang={lang} dateFormat={dateFormat} expanded={expanded === item.key}
              onToggle={() => setExpanded(expanded === item.key ? undefined : item.key)}
              retryState={retries[item.key]} onRetry={choice => void retry(item, choice)} />
          ))}
        </div>
        <ResultPager locale={lang} first={first} pageSize={pageSize} total={filtered.length}
          onPage={offset => changePage(currentPage + offset)} />
      </> : <div className="xfer-center-empty compact">
        <span>{t(lang, scoped.length ? "transferNoMatches" : "noTransferHistory")}</span>
        {scoped.length > 0 && <button type="button" className="text-button" onClick={() => {
          setQuery("");
          setStatus("");
          changePage(0);
        }}>{t(lang, "transferReset")}</button>}
      </div>}
    </section>
  );
  if (!compact) return content;
  return <details className="xfer-history-compact">
    <summary>{t(lang, "transferHistory")} · {scoped.length}</summary>
    {content}
  </details>;
}
