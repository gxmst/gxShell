import { useEffect, useRef, useState } from 'react';
import { Copy, History, Images, Upload } from 'lucide-react';
import type { ImageReferences } from './imageReferences.worker';
import {
  ListMarkdownHistory, ReadMarkdownHistory, ListMarkdownImages, ReadLocalMarkdownResourceDataURL,
  type MarkdownRevision, type MarkdownAsset,
} from '../../../wailsjs/go/app/App';
import { t } from '../../i18n';
import { isWindowsPlatform, writeClipboardText } from '../../utils/clipboard';
import { detectEol, eolLabel, toLf, type Eol } from '../../utils/eol';
import { DialogHeader, ModalShell } from '../modals/ModalShell';
import { DiffModal } from './DiffModal';
import { documentText, saveMarkdownImage } from './localMarkdown';
import type { SourceEditorHandle } from './SourceEditor';
import type { DocumentPanel } from './MarkdownActions';

interface PanelProps {
  path: string;
  draft: string;
  eol: Eol;
  locale: string;
  edit: (action: (editor: SourceEditorHandle) => void, manual?: boolean) => void;
  close: () => void;
}

function revisionTime(item: MarkdownRevision, locale: string) {
  return new Date(item.savedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'medium' });
}

function HistoryPanel({ path, draft, eol, locale, edit, close }: PanelProps) {
  const [items, setItems] = useState<MarkdownRevision[] | null>(null);
  const [selected, setSelected] = useState<MarkdownRevision>();
  const [preview, setPreview] = useState<{ text: string; ending: Eol }>();
  const [error, setError] = useState('');
  const title = t(locale, 'mdLocalHistory');
  useEffect(() => {
    let stopped = false;
    void ListMarkdownHistory(path).then(value => {
      if (!stopped) setItems(value || []);
    }).catch(reason => { if (!stopped) setError(String(reason)); });
    return () => { stopped = true; };
  }, [path]);
  useEffect(() => {
    if (!selected) return;
    let stopped = false;
    setError('');
    void ReadMarkdownHistory(path, selected.id).then(({ content }) => {
      if (!stopped) setPreview({ text: toLf(documentText(content)), ending: detectEol(content, eol) });
    }).catch(reason => {
      if (!stopped) { setError(String(reason)); setSelected(undefined); }
    });
    return () => { stopped = true; };
  }, [path, selected, eol]);
  if (preview && selected) return <DiffModal
    mode="restore" title={t(locale, 'mdHistoryTitle')} locale={locale}
    leftLabel={t(locale, 'diffDraft')} rightLabel={revisionTime(selected, locale)}
    oldText={draft} newText={preview.text} oldEol={eolLabel(eol)} newEol={eolLabel(preview.ending)}
    confirmText={t(locale, 'mdHistoryDraft')}
    onClose={() => { setPreview(undefined); setSelected(undefined); }}
    onConfirm={() => edit(editor => {
      const changes = draft === preview.text ? [] : [{ from: 0, to: draft.length, insert: preview.text }];
      editor.replaceRanges(changes, { before: eol, after: preview.ending });
    }, true)}
  />;
  return <ModalShell className="md-library" ariaLabel={title} onClose={close}>
    <DialogHeader icon={<History size={16} />} title={title} description={t(locale, 'mdHistoryHint')} />
    <div className="md-library-list">
      {error && <div role="alert">{error}</div>}
      {!error && !items?.length && <p>{t(locale, items ? 'mdHistoryEmpty' : 'loading')}</p>}
      {items?.map(item => <button type="button" key={item.id} disabled={!!selected} onClick={() => setSelected(item)}>
        <span>{revisionTime(item, locale)}</span>
        <small>{selected === item ? t(locale, 'loading') : Math.max(1, Math.round(item.size / 1024)) + ' KB'}</small>
      </button>)}
    </div>
    <div className="dialog-footer"><button type="button" className="btn-secondary" onClick={close}>{t(locale, 'close')}</button></div>
  </ModalShell>;
}

function assetHref(path: string) {
  return path.split('/').map(part => encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29')).join('/');
}

function assetKey(path: string) {
  return isWindowsPlatform() ? path.toLowerCase() : path;
}

function ImagesPanel({ path, draft, locale, edit, close }: PanelProps) {
  const title = t(locale, 'mdAssets');
  const [items, setItems] = useState<MarkdownAsset[] | null>(null);
  const [choice, setSelected] = useState('');
  const [src, setSrc] = useState<string | null>(null);
  const [replacing, setReplacing] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [references, setReferences] = useState<ImageReferences | null>();
  const selected = choice || (references && items?.find(item => references.has(assetKey(item.path)))?.path) || items?.[0]?.path || '';
  const matches = references?.get(assetKey(replacing || selected)) || [];
  useEffect(() => {
    let stopped = false;
    void ListMarkdownImages(path).then(value => {
      if (!stopped) setItems(value || []);
    }).catch(reason => { if (!stopped) setStatus(String(reason)); });
    return () => { stopped = true; };
  }, [path]);
  useEffect(() => {
    let stopped = false;
    let worker: Worker | undefined;
    setReferences(undefined);
    const scan = new Promise<ImageReferences>((resolve, reject) => {
      if (!draft.includes('![')) { resolve(new Map()); return; }
      worker = new Worker(new URL('./imageReferences.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = event => resolve(event.data);
      worker.onerror = worker.onmessageerror = reject;
      worker.postMessage({ text: draft, windows: isWindowsPlatform() });
    }).catch(() => null);
    void scan.then(refs => {
      worker?.terminate();
      if (!stopped) setReferences(refs);
    });
    return () => { stopped = true; worker?.terminate(); };
  }, [draft]);
  useEffect(() => {
    setSrc(null);
    if (!selected) return;
    let stopped = false;
    void ReadLocalMarkdownResourceDataURL(path, assetHref(selected)).then(value => {
      if (!stopped) setSrc(value);
    }).catch(() => { if (!stopped) setSrc(''); });
    return () => { stopped = true; };
  }, [path, selected]);
  const add = async (file: File) => {
    setBusy(true);
    setStatus('');
    try {
      const relative = await saveMarkdownImage(path, file, t(locale, 'markdownImageInvalid'));
      setItems(current => [{ path: relative, size: file.size }, ...current || []]);
      setSelected(relative);
    } catch (reason) { setStatus(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const insert = () => edit(editor => {
    const label = selected.slice(7).replace(/\.[^.]+$/, '').replace(/[\[\]\\|\r\n]/g, '');
    editor.insertText('![' + label + '](' + assetHref(selected) + ')');
  });
  const replace = () => edit(editor => {
    const insert = assetHref(selected);
    editor.replaceRanges(matches.map(range => ({ ...range, insert })));
  });
  const copy = () => {
    void writeClipboardText(selected).then(() => setStatus(t(locale, 'copyToClipboard')))
      .catch(() => setStatus(t(locale, 'copyFailed')));
  };
  return <ModalShell className="md-library md-images" ariaLabel={title} onClose={close}>
    <DialogHeader icon={<Images size={16} />} title={title}
      description={replacing ? t(locale, 'mdAssetChoose', { name: replacing }) : 'assets/'} />
    <div className="md-asset-grid">
      <div className="md-library-list">
        {!items?.length && !status && <p>{t(locale, items ? 'mdAssetEmpty' : 'loading')}</p>}
        {items?.map(item => <button type="button" key={item.path} title={item.path} aria-pressed={selected === item.path}
          onClick={() => { setSelected(item.path); setStatus(''); }}>
          <span>{item.path.slice(7)}</span><small>{Math.max(1, Math.round(item.size / 1024))} KB</small>
        </button>)}
      </div>
      {selected && <div className="md-asset-preview">
        {src ? <img src={src} alt={selected} onError={() => setSrc('')} /> : <p>{t(locale, src === null ? 'loading' : 'mdAssetBroken')}</p>}
        <div>
          <span>{references ? t(locale, 'mdAssetRefs', { count: String(references.get(assetKey(selected))?.length || 0) })
            : t(locale, references === null ? 'mdAssetScanError' : 'loading')}</span>
          <button type="button" className="icon-btn" aria-label={t(locale, 'mdCopyPath')} title={t(locale, 'mdCopyPath')} onClick={copy}><Copy size={14} /></button>
        </div>
      </div>}
    </div>
    {status && <span role="status">{status}</span>}
    <div className="dialog-footer">
      <input type="file" ref={input} hidden accept="image/png,image/jpeg,image/gif,image/webp" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void add(file);
      }} />
      <button type="button" className="btn-secondary" disabled={busy || !items} onClick={() => input.current?.click()}>
        <Upload size={14} />{t(locale, busy ? 'loading' : 'mdAssetImport')}
      </button>
      <button className="btn-secondary" type="button" onClick={() => replacing ? setReplacing('') : close()}>{t(locale, replacing ? 'cancel' : 'close')}</button>
      {replacing ? <button className="btn-primary" type="button" disabled={busy || !src || replacing === selected} onClick={replace}>
        {t(locale, 'mdAssetApply', { count: String(matches.length) })}
      </button> : <>
        {!!matches.length && <button className="btn-secondary" type="button" disabled={busy} onClick={() => setReplacing(selected)}>{t(locale, 'mdAssetReplace')}</button>}
        <button className="btn-primary" type="button" disabled={!src || busy} onClick={insert}>{t(locale, 'mdAssetInsert')}</button>
      </>}
    </div>
  </ModalShell>;
}

export default function MarkdownLibrary({ panel, ...props }: PanelProps & { panel: DocumentPanel }) {
  return panel === 'history' ? <HistoryPanel {...props} /> : <ImagesPanel {...props} />;
}
