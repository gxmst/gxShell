import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import type { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { findHighlightMatches, highlightRuleError } from "../../utils/highlight";

export function HighlightRulesEditor({ rules, onChange, locale }: { rules: types.HighlightRule[]; onChange: (rules: types.HighlightRule[]) => void; locale: string }) {
  const [sample, setSample] = useState("ERROR connection refused 192.168.1.10");
  const update = (index: number, patch: Partial<types.HighlightRule>) => onChange(rules.map((r, i) => i === index ? { ...r, ...patch } : r));
  const move = (index: number, delta: number) => {
    const next = [...rules];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    onChange(next);
  };
  const matches = findHighlightMatches(sample, "off", rules);
  const fragments = [];
  let offset = 0;
  for (const [index, match] of matches.entries()) {
    fragments.push(<span key={`p${index}`}>{sample.slice(offset, match.start)}</span>, <span key={`m${index}`} style={{ color: match.color }}>{sample.slice(match.start, match.end)}</span>);
    offset = match.end;
  }
  fragments.push(<span key="tail">{sample.slice(offset)}</span>);
  return <div className="workbench-fields">
    <div className="flex items-center justify-between gap-2"><strong>{t(locale, "highlightTitle")}</strong><button className="icon-btn compact-icon" title={t(locale, "highlightAddRule")} disabled={rules.length >= 20} onClick={() => onChange([...rules, { id: crypto.randomUUID(), pattern: "", mode: "literal", color: "#e85656", enabled: true, caseSensitive: false }])}><Plus size={14} /></button></div>
    {rules.map((rule, index) => {
      const error = highlightRuleError(rule, locale);
      return <div key={rule.id}>
        <div className="highlight-rule-row">
          <input type="checkbox" aria-label={t(locale, "highlightEnableRule")} checked={rule.enabled} onChange={(e) => update(index, { enabled: e.target.checked })} />
          <input className="input compact-input" aria-label={t(locale, "highlightPattern")} aria-invalid={!!error || undefined} aria-describedby={error ? "highlight-error-" + index : undefined} maxLength={256} value={rule.pattern} onChange={(e) => update(index, { pattern: e.target.value })} />
          <select className="input compact-input" aria-label={t(locale, "highlightMode")} value={rule.mode} onChange={(e) => update(index, { mode: e.target.value as "literal" | "regex" })}><option value="literal">{t(locale, "highlightModeText")}</option><option value="regex">RE2</option></select>
          <input type="color" aria-label={t(locale, "highlightColor")} value={rule.color} onChange={(e) => update(index, { color: e.target.value })} />
          <label className="check highlight-rule-case" title={t(locale, "highlightCaseSensitive")}><input type="checkbox" aria-label={t(locale, "highlightCaseSensitive")} checked={rule.caseSensitive} onChange={(e) => update(index, { caseSensitive: e.target.checked })} />Aa</label>
          <div className="highlight-rule-actions">
            <button className="icon-btn compact-icon" title={t(locale, "highlightMoveUp")} disabled={!index} onClick={() => move(index, -1)}><ArrowUp size={12} /></button>
            <button className="icon-btn compact-icon" title={t(locale, "highlightMoveDown")} disabled={index === rules.length - 1} onClick={() => move(index, 1)}><ArrowDown size={12} /></button>
            <button className="icon-btn compact-icon" title={t(locale, "highlightDeleteRule")} onClick={() => onChange(rules.filter((_, i) => i !== index))}><Trash2 size={12} /></button>
          </div>
        </div>
        {error && <div id={"highlight-error-" + index} className="text-bad text-xs" role="alert">{error}</div>}
      </div>;
    })}
    {!!rules.length && <><label className="settings-field"><span>{t(locale, "highlightPreviewText")}</span><input className="input compact-input" maxLength={512} value={sample} onChange={(e) => setSample(e.target.value)} /></label><pre className="highlight-preview">{fragments}</pre></>}
  </div>;
}
