import { useEffect, useRef, useState } from 'react';
import { FileCode2, History, Images, LoaderCircle, MoreHorizontal, Printer } from 'lucide-react';
import { t } from '../../i18n';
import { updateDocumentAppearance, type DocumentAppearance } from '../../utils/documentReadingState';
import { isImeComposing } from '../../utils/ime';

export type DocumentPanel = 'history' | 'images';

export function MarkdownActions({ locale, local, active, busy, exporting, autoSave, show, publish }: {
  locale: string;
  local: boolean;
  active: boolean;
  busy: boolean;
  exporting: boolean;
  autoSave: DocumentAppearance['autoSave'];
  show: (panel: DocumentPanel) => void;
  publish: (print: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    if (!active) { setOpen(false); return; }
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (isImeComposing(event) || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      toggle.current?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      window.removeEventListener('keydown', escape, true);
    };
  }, [open, active]);
  const title = t(locale, exporting ? 'mdExportBusy' : 'mdMore');
  return <div className="md-actions" ref={root}>
    <button ref={toggle} type="button" className="markdown-viewer-tbtn" aria-label={title} title={title}
      disabled={exporting} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {exporting ? <LoaderCircle size={15} className="animate-spin" /> : <MoreHorizontal size={16} />}
    </button>
    {open && <div role="dialog" className="markdown-appearance-popover md-actions-popover" aria-label={title}>
      {local && <>
        <button type="button" disabled={busy} onClick={() => { setOpen(false); show('history'); }}>
          <History size={15} />{t(locale, 'mdLocalHistory')}
        </button>
        <button type="button" disabled={busy} onClick={() => { setOpen(false); show('images'); }}>
          <Images size={15} />{t(locale, 'mdAssets')}
        </button>
        <hr />
      </>}
      <button type="button" disabled={busy} onClick={() => { setOpen(false); publish(false); }}>
        <FileCode2 size={15} />{t(locale, 'mdExportHTML')}
      </button>
      <button type="button" disabled={busy} onClick={() => { setOpen(false); publish(true); }}>
        <Printer size={15} />{t(locale, 'mdPrint')}<kbd>Ctrl+P</kbd>
      </button>
      {local && <>
        <hr />
        <label className="markdown-appearance-label">
          <span>{t(locale, 'mdAutoSave')}</span>
          <select value={autoSave || 'manual'} aria-label={t(locale, 'mdAutoSave')}
            onChange={event => updateDocumentAppearance({ autoSave: event.target.value as DocumentAppearance['autoSave'] })}>
            <option value="manual">{t(locale, 'mdManual')}</option>
            <option value="idle">{t(locale, 'mdIdle')}</option>
            <option value="blur">{t(locale, 'mdBlur')}</option>
          </select>
        </label>
      </>}
    </div>}
  </div>;
}
