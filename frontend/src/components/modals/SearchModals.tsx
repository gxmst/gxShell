import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import {
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
  LayoutPanelLeft,
  Search,
  Server,
  TerminalSquare,
  X,
  Zap,
} from "lucide-react";
import type { GlobalSearchResult } from "../../types";
import { t, type LangKey } from "../../i18n";
import {
  createPaletteIndex,
  parsePaletteQuery,
  parseQuickConnectTarget,
  rememberPaletteResult,
  type PaletteMode,
  type PaletteResultLike,
} from "../../utils/paletteSearch";
import { ResultPager } from "../ResultPager";
import { ModalShell, ModalDismissButton } from "./ModalShell";
import { isImeComposing } from "../../utils/ime";

export type CommandPaletteResult = GlobalSearchResult & Partial<Omit<PaletteResultLike, "type" | "title" | "action">>;

function resultIcon(type: string) {
  const key = (type || "").toLowerCase();
  if (key === "server" || key === "profile") return <Server size={14} />;
  if (key === "command" || key === "cmd") return <Zap size={14} />;
  if (key === "area" || key === "panel") return <LayoutPanelLeft size={14} />;
  if (key === "terminal" || key === "session") return <TerminalSquare size={14} />;
  return <Search size={14} />;
}

function resultTone(type: string): string {
  const key = (type || "").toLowerCase();
  if (key === "server" || key === "profile") return "server";
  if (key === "command" || key === "cmd") return "command";
  if (key === "area" || key === "panel") return "area";
  return "default";
}

function HighlightedText({ text, indices }: { text: string; indices: readonly number[] }) {
  if (!indices.length) return <>{text}</>;
  const highlighted = new Set(indices);
  return <>{Array.from(text).map((char, index) => highlighted.has(index)
    ? <mark key={index} className="cmdk-match">{char}</mark>
    : char)}</>;
}

const pageSize = 12;
const scopes: { mode: PaletteMode; prefix: string; label: LangKey }[] = [
  { mode: "all", prefix: "", label: "all" },
  { mode: "connections", prefix: "#", label: "paletteConnections" },
  { mode: "sessions", prefix: "@", label: "openTabs" },
  { mode: "commands", prefix: ">", label: "paletteCommands" },
];

const groupLabels = new Map<string, LangKey>([
  ["Connections", "paletteConnections"], ["Sessions", "openTabs"], ["Tabs", "openTabs"],
  ["Commands", "paletteCommands"], ["Terminal", "settingsTerminal"], ["Layout", "paletteLayout"],
  ["Theme", "theme"], ["Workspace", "workspacesTitle"], ["area", "palettePanel"],
]);

function resultKey(item: PaletteResultLike) {
  return item.mruKey || `${item.type}:${item.title}:${item.subtitle || ""}`;
}

export function GlobalSearchModal({
  onQuickConnect,
  results,
  onClose,
  locale = "en",
}: {
  onQuickConnect?: (target: string) => void;
  results: CommandPaletteResult[];
  onClose: () => void;
  locale?: string;
}) {
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string>();
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const parsedQuery = parsePaletteQuery(query);
  const search = useMemo(() => createPaletteIndex(results), [results]);
  const matches = useMemo(() => {
    const ranked = search(query);
    const { mode, query: text } = parsePaletteQuery(query);
    const target = text.trim();
    if (onQuickConnect && (mode === "all" || mode === "connections") && parseQuickConnectTarget(target)) {
      ranked.unshift({
        result: {
          type: "server", title: t(locale, "paletteQuickConnectTarget", { target }),
          subtitle: t(locale, "quickConnectHint"), mruKey: "quick-target",
          action: () => onQuickConnect(target),
        },
        group: t(locale, "quickConnect"), mruRank: -1, score: 0, highlights: [],
      });
    }
    return ranked;
  }, [locale, onQuickConnect, query, search]);
  const indices = useMemo(() => new Map(matches.map(({ result }, index) => [resultKey(result), index])), [matches]);
  // Pin the first result too. A refreshed list must not redirect Enter to a different target.
  const active = selection === undefined ? (matches.length ? 0 : -1) : indices.get(selection) ?? -1;
  const first = Math.floor(Math.max(0, active) / pageSize) * pageSize;
  useLayoutEffect(() => {
    if (selection === undefined && matches.length) setSelection(resultKey(matches[0].result));
  }, [selection, matches]);

  useLayoutEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [active, query]);

  const onQuery = (value: string) => {
    setQuery(value);
    setSelection(undefined);
  };
  const select = (index: number) => {
    const match = matches[index];
    if (match) setSelection(resultKey(match.result));
  };
  const changePage = (direction: -1 | 1) => {
    select(Math.max(0, Math.min(matches.length - 1, Math.max(0, active) + direction * pageSize)));
    inputRef.current?.focus();
  };

  const run = (index: number) => {
    const item = matches[index]?.result;
    if (!item) return;
    if (item.mruKey !== "quick-target") rememberPaletteResult(item);
    item.action();
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Enter runs the highlighted command and Escape closes the palette; while a
    // composition is open both belong to the IME (Enter picks the candidate,
    // Escape cancels it). Without this, typing a Chinese query and pressing
    // Enter to commit the word would execute whatever was highlighted.
    if (isImeComposing(e)) return;
    if (!matches.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      select((active + 1) % matches.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      select(active <= 0 ? matches.length - 1 : active - 1);
    } else if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      changePage(e.key === "PageDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(active);
    }
  };

  return (
    <ModalShell onClose={onClose} palette ariaLabel={t(locale, "search")}>
      <div className="cmdk cmdk-global">
        <div className="cmdk-search">
          <Search size={18} className="cmdk-search-icon" />
          <input
            ref={inputRef}
            autoFocus
            role="combobox"
            aria-label={t(locale, "search")}
            aria-expanded={true}
            aria-autocomplete="list"
            aria-controls={listId}
            aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
            onKeyDown={onKeyDown}
            className="cmdk-input"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={t(locale, "searchPlaceholder")}
            spellCheck={false}
            autoComplete="off"
          />
          <div className="cmdk-search-meta">
            {query && (
              <button
                type="button"
                className="cmdk-clear"
                onClick={() => {
                  onQuery("");
                  inputRef.current?.focus();
                }}
                title={t(locale, "paletteClear")}
              >
                <X size={13} />
              </button>
            )}
            <kbd className="kbd">esc</kbd>
          </div>
        </div>

        <div className="cmdk-modes" role="group" aria-label={t(locale, "paletteScope")}>
          {scopes.map(({ mode, prefix, label }) => (
            <button key={mode} type="button" aria-pressed={mode === parsedQuery.mode} onClick={() => {
              onQuery([prefix, parsedQuery.query].filter(Boolean).join(" "));
              inputRef.current?.focus();
            }}>
              {prefix && <kbd aria-hidden>{prefix}</kbd>}{t(locale, label)}
            </button>
          ))}
        </div>
        <div className="cmdk-body" ref={listRef}>
          <div className="cmdk-list" role="listbox" id={listId} aria-label={t(locale, "search")}>
            {matches.slice(first, first + pageSize).map(({ result: item, highlights, group }, offset) => {
              const index = first + offset;
              const label = groupLabels.get(group);
              return (
                <button
                  key={resultKey(item)}
                  id={`${listId}-${index}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-posinset={index + 1}
                  aria-setsize={matches.length}
                  data-idx={index}
                  aria-selected={active === index}
                  className={clsx("cmdk-item", active === index && "cmdk-item-active")}
                  onMouseMove={() => select(index)}
                  onClick={() => run(index)}
                >
                  <span className={clsx("cmdk-item-icon", `cmdk-tone-${resultTone(item.type)}`)}>
                    {resultIcon(item.type)}
                  </span>
                  <span className="cmdk-item-text">
                    <span className="cmdk-item-title"><HighlightedText text={item.title} indices={highlights} /></span>
                    {item.subtitle && <span className="cmdk-item-sub" title={item.subtitle}>{item.subtitle}</span>}
                  </span>
                  <span className="cmdk-item-meta">
                    <span className="cmdk-item-kind">{label ? t(locale, label) : group}</span>
                    {item.defaultShortcuts?.[0] && (
                      <kbd className="cmdk-item-shortcut">{item.defaultShortcuts[0]}</kbd>
                    )}
                  </span>
                  {active === index && (
                    <span className="cmdk-item-enter" aria-hidden>
                      <CornerDownLeft size={12} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {matches.length === 0 && (
            <div className="cmdk-empty">
              <div className="cmdk-empty-icon">
                <Search size={22} />
              </div>
              <div className="cmdk-empty-title">{t(locale, "paletteEmpty")}</div>
              <button type="button" className="text-button" onClick={() => { onQuery(""); inputRef.current?.focus(); }}>
                {t(locale, "paletteReset")}
              </button>
            </div>
          )}
        </div>
        <div className="cmdk-footer">
          <span aria-live="polite" data-stale={active < 0 && matches.length > 0}>
            {t(locale, active < 0 && matches.length ? "paletteReselect" : "paletteKeys")}
          </span>
          <ResultPager first={first} pageSize={pageSize} total={matches.length} locale={locale} onPage={changePage} />
        </div>
      </div>
    </ModalShell>
  );
}

export function TerminalSearchModal({
  query,
  onQuery,
  onNext,
  onPrev,
  onClose,
  matchIndex,
  matchCount,
  locale = "en",
}: {
  query: string;
  onQuery: (value: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
  matchIndex?: number;
  matchCount?: number;
  locale?: string;
}) {
  const hasCount = typeof matchCount === "number" && query.length > 0;
  const countLabel = hasCount
    ? matchCount === 0
      ? "0/0"
      : `${(matchIndex ?? -1) >= 0 ? (matchIndex as number) + 1 : "-"}/${matchCount}`
    : "";

  return (
    <ModalShell onClose={onClose} palette compact ariaLabel={t(locale, "findInCurrentTerminal")}>
      <div className="cmdk cmdk-find">
        <div className="cmdk-search">
          <Search size={16} className="cmdk-search-icon" />
          <input
            autoFocus
            className="cmdk-input"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              // Enter steps to the next match and Escape closes the find bar;
              // both belong to the IME while a composition is open.
              if (isImeComposing(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                if (e.shiftKey) onPrev();
                else onNext();
              }
              if (e.key === "Escape") onClose();
            }}
            placeholder={t(locale, "findInCurrentTerminal")}
            spellCheck={false}
          />
          {hasCount && <span className="cmdk-find-count">{countLabel}</span>}
          <button className="cmdk-icon-btn" title={t(locale, "findPrev")} onClick={onPrev} disabled={!query}>
            <ChevronUp size={14} />
          </button>
          <button className="cmdk-icon-btn" title={t(locale, "findNext")} onClick={onNext} disabled={!query}>
            <ChevronDown size={14} />
          </button>
          <ModalDismissButton className="cmdk-icon-btn" title={t(locale, "close")}>
            <X size={14} />
          </ModalDismissButton>
        </div>
      </div>
    </ModalShell>
  );
}
