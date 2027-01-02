import clsx from 'clsx';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '../../i18n';
import { isImeComposing } from '../../utils/ime';
import { findPreviewRanges, MAX_SEARCH_MATCHES, type SearchOptions, type SearchResult } from './previewSearch';
import { scanSource } from './sourceSearch';

const HL_ALL = 'md-search';
const HL_ACTIVE = 'md-search-active';

type Results = SearchResult | { ranges: Range[]; limited: boolean };
type Cursor = { results: Results | null; index: number; reveal: boolean };
const empty: Cursor = { results: null, index: 0, reveal: false };

interface Props {
  lang: string;
  open: boolean;
  inEditor: boolean;
  replaceOpen: boolean;
  toggleReplace: () => void;
  closeSearch: () => void;
  searchInputRef: RefObject<HTMLInputElement>;
  previewRoot: RefObject<HTMLElement>;
  partial: boolean;
  source: string | null;
  reveal: (range: { start: number; end: number } | null) => void;
  replace: (changes: { from: number; to: number; insert: string }[]) => void;
}

function count(results: Results | null) {
  if (!results) return 0;
  return 'ranges' in results ? results.ranges.length : results.offsets.length / 2;
}

function matchAfter(offsets: Uint32Array, position: number) {
  for (let i = 0; i < offsets.length; i += 2) {
    if (offsets[i] >= position) return i / 2;
  }
  return 0;
}

// Leave CodeMirror in charge of selection and scrolling. Preview results are
// native ranges and have to be rebuilt whenever a formula or diagram mounts.
export function DocumentSearch({ lang, open, inEditor, replaceOpen, toggleReplace, closeSearch, searchInputRef,
  previewRoot, partial, source, reveal, replace }: Props) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [searchOptions, setSearchOptions] = useState<SearchOptions>({});
  const [searchError, setSearchError] = useState('');
  const [cursor, setCursor] = useState<Cursor>(empty);
  const { results, index: current } = cursor;
  const matchCount = count(results);
  const matchesLimited = !!results?.limited;
  const sourceView = source !== null;
  const template = replaceOpen && searchOptions.regex ? replacement : undefined;
  const lastQuery = useRef('');
  const afterReplace = useRef<number | null>(null);
  const queuedReplace = useRef<{ all: boolean; field: HTMLInputElement } | null>(null);

  useEffect(() => {
    queuedReplace.current = null;
    setSearchError('');
    if (!open || !query) {
      lastQuery.current = '';
      afterReplace.current = null;
      setCursor(empty);
      if (!open) setQuery('');
      else reveal(null);
      return;
    }
    const signature = JSON.stringify([query, searchOptions, source !== null]);
    const changed = signature !== lastQuery.current;
    lastQuery.current = signature;
    if (changed) afterReplace.current = null;
    // Discard stale offsets while waiting for the worker. Keep the pending
    // reveal if a second edit supersedes the query's first delayed scan.
    setCursor(previous => ({ results: null, index: changed ? 0 : previous.index,
      reveal: changed || (!previous.results && previous.reveal) }));
    const accept = (found: Results) => {
      const total = count(found);
      const from = afterReplace.current;
      afterReplace.current = null;
      const next = from !== null && 'offsets' in found ? matchAfter(found.offsets, from) : null;
      setCursor(previous => ({
        results: found,
        index: next ?? Math.max(0, Math.min(previous.index, total - 1)),
        reveal: next !== null || (!count(previous.results) && previous.reveal),
      }));
      if (!total) reveal(null);
    };
    if (source !== null) {
      return scanSource({ text: source, query, options: searchOptions, replacement: template }, accept,
        key => setSearchError(t(lang, key)));
    }

    const root = previewRoot.current;
    const reg = window.CSS?.highlights;
    if (!root) return;
    let frame = 0;
    const rebuild = () => {
      frame = 0;
      const found = findPreviewRanges(root, query, MAX_SEARCH_MATCHES + 1, searchOptions);
      const ranges = found.slice(0, MAX_SEARCH_MATCHES);
      if (reg) {
        const all = new Highlight();
        for (const range of ranges) all.add(range);
        reg.set(HL_ALL, all);
        reg.delete(HL_ACTIVE);
      }
      accept({ ranges, limited: found.length > MAX_SEARCH_MATCHES });
    };
    rebuild();
    const observer = new MutationObserver(mutations => {
      if (mutations.every(({ target }) => (target instanceof Element ? target : target.parentElement)?.closest('[data-md-search-ignore]'))) return;
      if (!frame) frame = requestAnimationFrame(rebuild);
    });
    observer.observe(root, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      reg?.delete(HL_ALL);
      reg?.delete(HL_ACTIVE);
    };
  }, [open, query, searchOptions, template, lang, source, previewRoot, reveal]);

  useEffect(() => {
    const { results, index, reveal: move } = cursor;
    if (!open || !results || !count(results)) return;
    if ('ranges' in results) {
      const range = results.ranges[index];
      if (window.CSS?.highlights) CSS.highlights.set(HL_ACTIVE, new Highlight(range));
      else if (move) {
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      if (move) range.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } else if (move) {
      // Updating match counts while typing must not move the caret.
      reveal({ start: results.offsets[index * 2], end: results.offsets[index * 2 + 1] });
    }
  }, [open, cursor, reveal]);

  const navigate = (step: number) => {
    if (!matchCount) return;
    setCursor({ results, index: (current + step + matchCount) % matchCount, reveal: true });
  };
  useEffect(() => {
    if (!open) return;
    const onF3 = (event: KeyboardEvent) => {
      if (event.key !== 'F3' || event.defaultPrevented || isImeComposing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      navigate(event.shiftKey ? -1 : 1);
    };
    window.addEventListener('keydown', onF3, true);
    return () => window.removeEventListener('keydown', onF3, true);
  });
  const goNext = () => navigate(1);
  const goPrev = () => navigate(-1);
  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      navigate(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeSearch();
    }
  };
  const replaceMatches = (all: boolean) => {
    if (!inEditor || source === null || !matchCount || !results || !('offsets' in results)) return;
    if (all && matchesLimited) { setSearchError(t(lang, 'mdReplaceLimit')); return; }
    const changes = [];
    let length = source.length;
    for (let index = all ? 0 : current; index < (all ? matchCount : current + 1); index++) {
      const from = results.offsets[index * 2];
      const to = results.offsets[index * 2 + 1];
      const insert = results.replacements?.[index] ?? replacement;
      length += insert.length - (to - from);
      if (length > 20 * 1024 * 1024) { setSearchError(t(lang, 'mdLargeReplacement')); return; }
      changes.push({ from, to, insert });
    }
    if (!all) {
      // Skip newly inserted matches, including a zero-width expression at
      // the end of the replacement. Wrap around after the last original hit.
      const { from, to, insert } = changes[0];
      if (source.slice(from, to) === insert) { goNext(); return; }
      afterReplace.current = from + insert.length + Number(from === to);
    }
    replace(changes);
  };

  // Enter can arrive during the worker debounce, especially when editing a
  // replacement template. Only honor it for this scan and the focused input.
  useEffect(() => {
    const request = queuedReplace.current;
    if (!request || !results) return;
    queuedReplace.current = null;
    if (open && replaceOpen && request.field === document.activeElement) replaceMatches(request.all);
  });

  if (!open) return null;
  return (
    <div className="markdown-search-bar" role="search" aria-label={t(lang, 'find')}>
      <input
        ref={searchInputRef}
        className="markdown-search-input"
        value={query}
        aria-label={t(lang, 'find')}
        placeholder={t(lang, 'find')}
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onSearchKeyDown}
      />
      {(['matchCase', 'wholeWord', 'regex'] as const).map(option => {
        if (option === 'regex' && !sourceView) return null;
        const label = t(lang, option === 'matchCase' ? 'mdCase' : option === 'wholeWord' ? 'mdWord' : 'mdRegex');
        return <button key={option} type="button" aria-pressed={!!searchOptions[option]} title={label} aria-label={label}
          className={clsx('markdown-viewer-tbtn', searchOptions[option] && 'active')}
          onClick={() => setSearchOptions(value => ({ ...value, [option]: !value[option] }))}>
          {option === 'matchCase' ? 'Aa' : option === 'wholeWord' ? 'ab' : '.*'}
        </button>;
      })}
      {inEditor && <button type="button" className="markdown-viewer-tbtn" aria-expanded={replaceOpen}
        title={t(lang, 'mdToggleReplace')} aria-label={t(lang, 'mdToggleReplace')} onClick={toggleReplace}>
        {replaceOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>}
      <span className="markdown-search-count" aria-live="polite">
        {matchCount ? (current + 1) + '/' + matchCount + (matchesLimited || partial ? '+' : '') : query && (partial || (!results && !searchError) ? '…' : '0/0')}
      </span>
      <button className="markdown-viewer-tbtn" onClick={goPrev} disabled={!matchCount} title={t(lang, 'documentPreviousMatch')}>
        <ChevronUp size={15} />
      </button>
      <button className="markdown-viewer-tbtn" onClick={goNext} disabled={!matchCount} title={t(lang, 'documentNextMatch')}>
        <ChevronDown size={15} />
      </button>
      <button className="markdown-viewer-tbtn" onClick={closeSearch} title={t(lang, "closeEsc")}>
        <X size={15} />
      </button>
      {inEditor && replaceOpen && <div className="md-replace-row">
        <input className="markdown-search-input" aria-label={t(lang, 'mdReplace')} placeholder={t(lang, 'mdReplace')}
          value={replacement} onChange={event => { queuedReplace.current = null; setReplacement(event.target.value); }}
          onBlur={() => { queuedReplace.current = null; }} spellCheck={false}
          onKeyDown={event => {
            if (isImeComposing(event) || event.key !== 'Enter') return;
            event.preventDefault();
            const all = event.ctrlKey || event.metaKey;
            if (query && !results && !searchError) queuedReplace.current = { all, field: event.currentTarget };
            else replaceMatches(all);
          }} />
        <button type="button" className="btn-secondary" disabled={!matchCount} onClick={() => replaceMatches(false)}>{t(lang, 'mdReplace')}</button>
        <button type="button" className="btn-secondary" disabled={!matchCount} onClick={() => replaceMatches(true)}>{t(lang, 'mdReplaceAll')}</button>
      </div>}
      {searchError && <div role="status" className="md-search-error">{searchError}</div>}
    </div>
  );
}
