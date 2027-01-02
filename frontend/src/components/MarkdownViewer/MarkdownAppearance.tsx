import { t } from '../../i18n';
import type { DocumentAppearance } from '../../utils/documentReadingState';

interface Props {
  locale: string;
  appearance: DocumentAppearance;
  change: (patch: Partial<DocumentAppearance>) => void;
}

export function MarkdownAppearance({ locale, appearance, change }: Props) {
  const { font = 'sans', bodySize = 17, paper = 'auto', wrapSource = true, wrapCode = false } = appearance;
  return <>
    <label className="markdown-appearance-label">
      <span>{t(locale, 'mdPaper')}</span>
      <select value={paper} onChange={event => change({ paper: event.target.value as DocumentAppearance['paper'] })}>
        <option value="auto">{t(locale, 'mdPaperAuto')}</option>
        <option value="Light">{t(locale, 'mdPaperLight')}</option>
        <option value="Dark">{t(locale, 'mdPaperDark')}</option>
        <option value="Yuzu Study">{t(locale, 'mdPaperWarm')}</option>
      </select>
    </label>
    <label className="markdown-appearance-label">
      <span>{t(locale, 'mdFont')}</span>
      <select value={font} onChange={event => change({ font: event.target.value as DocumentAppearance['font'] })}>
        <option value="sans">{t(locale, 'mdSans')}</option>
        <option value="serif">{t(locale, 'mdSerif')}</option>
        <option value="mono">{t(locale, 'mdMono')}</option>
      </select>
    </label>
    <label className="markdown-appearance-label">
      <span>{t(locale, 'mdBodySize')}</span>
      <select value={bodySize} onChange={event => change({ bodySize: Number(event.target.value) })}>
        {Array.from({ length: 14 }, (_, i) => <option key={i} value={13 + i}>{13 + i} px</option>)}
      </select>
    </label>
    <label className="markdown-appearance-label">
      <span>{t(locale, 'wrapCode')}</span>
      <input type="checkbox" checked={wrapCode} onChange={() => change({ wrapCode: !wrapCode })} />
    </label>
    <label className="markdown-appearance-label">
      <span>{t(locale, 'mdWrapSource')}</span>
      <input type="checkbox" checked={wrapSource} onChange={() => change({ wrapSource: !wrapSource })} />
    </label>
    <label className="markdown-appearance-label">
      <span>{t(locale, 'mdTypewriter')}</span>
      <input type="checkbox" checked={!!appearance.typewriter} onChange={() => change({ typewriter: !appearance.typewriter })} />
    </label>
    <label className="markdown-appearance-label">
      <span>{t(locale, 'mdFocus')}</span>
      <input type="checkbox" checked={!!appearance.focusParagraph} onChange={() => change({ focusParagraph: !appearance.focusParagraph })} />
    </label>
  </>;
}
