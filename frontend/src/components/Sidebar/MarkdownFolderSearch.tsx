import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, FileText, Square } from 'lucide-react';
import { SearchMarkdownFolder, type MarkdownMatches } from '../../../wailsjs/go/app/App';
import type { Tab } from '../../types';
import { isImeComposing } from '../../utils/ime';
import { t } from '../../i18n';

export function MarkdownFolderSearch({ path, initial, language, onClose, onOpen }: {
  path: string;
  initial: string;
  language: string;
  onClose: () => void;
  onOpen?: (path: string, match?: Tab['documentMatch']) => void;
}) {
  const [query, setQuery] = useState(initial);
  const [result, setResult] = useState<MarkdownMatches>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<ReturnType<typeof SearchMarkdownFolder> | null>(null);
  const cancel = () => {
    const current = request.current;
    request.current = null;
    current?.cancel?.();
  };
  useEffect(() => cancel, []);
  const search = async () => {
    if (!query.trim() || busy) return;
    setBusy(true);
    setError('');
    setResult(undefined);
    const task = SearchMarkdownFolder(path, query);
    request.current = task;
    try {
      const response = await task;
      if (request.current === task) setResult(response);
    } catch (reason) {
      if (request.current === task) setError(String(reason));
    } finally {
      if (request.current === task) { request.current = null; setBusy(false); }
    }
  };
  const label = t(language, 'mdSearchFolder');
  return <>
    <form className="sidebar-filter document-filter" role="search" onSubmit={event => { event.preventDefault(); void search(); }}>
      <button type="button" aria-label={t(language, 'siblingDocuments')} title={t(language, 'siblingDocuments')} onClick={onClose}><ChevronLeft size={15} /></button>
      <input autoFocus value={query} maxLength={256} onKeyDown={event => {
        if (event.key === 'Escape' && !isImeComposing(event)) { event.stopPropagation(); onClose(); }
      }} onChange={event => {
        cancel();
        setBusy(false);
        setQuery(event.target.value);
        setResult(undefined);
        setError('');
      }} aria-label={label} placeholder={label} />
      {busy ? <button type="button" aria-label={t(language, 'cancel')} onClick={() => { cancel(); setBusy(false); }}><Square size={12} /></button>
        : <button type="submit" title={label} aria-label={label} disabled={!query.trim()}><ArrowRight size={15} /></button>}
    </form>
    <section className="document-files" aria-label={label} aria-busy={busy}>
      <div className="document-section-title" role="status">
        <span>{t(language, 'mdSavedMarkdown')}</span>
        {result && <span>{result.hits.length}{result.limited ? '+' : ''}</span>}
      </div>
      <div className="text-file-list text-file-list-scroll">
        {error && <div className="document-folder-error" role="alert">{error}</div>}
        {result?.hits.map(hit => <button className="md-folder-hit" type="button" key={hit.path + ':' + hit.line} title={hit.path}
          onClick={() => onOpen?.(hit.path, { line: hit.line, text: hit.match })}>
          <span><FileText size={12} />{hit.path.split(/[\\/]/).pop()} · {t(language, 'mdLineNumber', { line: String(hit.line) })}</span>
          <span>{hit.before}<mark>{hit.match}</mark>{hit.after}</span>
        </button>)}
        {!error && !result?.hits.length && <div className="document-empty" role="status">
          {t(language, busy ? 'loading' : result ? 'documentFilterEmpty' : 'mdSearchPrompt')}
        </div>}
        {result?.limited && <div className="document-empty" role="status">{t(language, 'mdSearchPartial')}</div>}
        {!!result?.skipped && <div className="document-empty" role="status">{t(language, 'mdSearchSkipped', { count: String(result.skipped) })}</div>}
      </div>
    </section>
  </>;
}
