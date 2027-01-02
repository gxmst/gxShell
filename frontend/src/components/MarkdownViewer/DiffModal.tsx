import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import clsx from "clsx";
import { GitCompareArrows, History, Save } from "lucide-react";
import { computeLineDiff, type DiffRows } from "../../utils/lineDiff";
import { t } from "../../i18n";
import { DialogHeader, ModalShell } from "./../modals/ModalShell";

export type DiffModalMode = "save" | "restore" | "compare";

const rowHeight = 20;
const overscan = 8;
// Keep the spacer below browser layout limits even for newline-heavy files.
const maxRows = 500_000;

function DiffViewport({ rows, locale, title }: { rows: DiffRows; locale: string; title: string }) {
  const body = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(360);
  useLayoutEffect(() => {
    const element = body.current!;
    const measure = () => setHeight(element.clientHeight || 360);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = body.current!;
    element.scrollTop = 0;
    element.scrollLeft = 0;
    setTop(0);
  }, [rows]);

  const count = Math.min(rows.length, maxRows);
  const first = Math.max(0, Math.floor(top / rowHeight) - overscan);
  const end = Math.min(count, Math.ceil((top + height) / rowHeight) + overscan);
  const middle = maxRows / 2;
  const skipped = rows.length - maxRows;
  const items = rows.length <= maxRows ? rows.slice(first, end) : [
    ...rows.slice(first, Math.min(end, middle)),
    ...(first <= middle && end > middle ? [{ type: "truncated" as const }] : []),
    ...rows.slice(Math.max(first, middle + 1) + skipped, end + skipped),
  ];
  return (
    <div ref={body} className="diff-modal-body" role="region" aria-label={title} tabIndex={0}
      onScroll={event => setTop(event.currentTarget.scrollTop)}>
      <div className="diff-lines" style={{
        height: count * rowHeight,
        paddingTop: first * rowHeight,
        "--diff-row-height": `${rowHeight}px`,
      } as CSSProperties}>
        {items.map((item, index) => {
          const key = first + index;
          if (item.type !== "line") {
            return (
              <div key={key} className="diff-gap">
                ⋯ {item.type === "gap" ? t(locale, "diffHiddenLines", { count: String(item.count) }) : t(locale, "diffTruncated")} ⋯
              </div>
            );
          }
          const { line } = item;
          return (
            <div key={key} className={clsx("diff-line", `diff-line-${line.kind}`)}>
              <span className="diff-ln">{line.oldLine ?? ""}</span>
              <span className="diff-ln">{line.newLine ?? ""}</span>
              <span className="diff-sign">{line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "}</span>
              <span className="diff-text">{line.text || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function DiffModal({
  mode,
  title,
  leftLabel,
  rightLabel,
  oldText,
  newText,
  oldEol,
  newEol,
  locale,
  allowBackupOption = false,
  defaultCreateBackup = true,
  confirmBusy = false,
  confirmText,
  actions,
  onConfirm,
  onClose,
}: {
  mode: DiffModalMode;
  title: string;
  leftLabel: string;
  rightLabel: string;
  oldText: string;
  newText: string;
  oldEol?: string;
  newEol?: string;
  locale: string;
  allowBackupOption?: boolean;
  defaultCreateBackup?: boolean;
  confirmBusy?: boolean;
  confirmText?: string;
  actions?: ReactNode;
  onConfirm?: (createBackup: boolean) => void;
  onClose: () => void;
}) {
  const [changesOnly, setChangesOnly] = useState(true);
  const [createBackup, setCreateBackup] = useState(defaultCreateBackup);
  const diff = useMemo(() => computeLineDiff(oldText, newText), [oldText, newText]);
  const rows = useMemo(() => diff.rows(changesOnly ? 3 : undefined), [diff, changesOnly]);
  // Single-line drafts carry the editor's default for future line breaks.
  const eolChanged = !!oldEol && !!newEol && oldEol !== newEol
    && (mode !== "compare" || (oldText.includes("\n") && newText.includes("\n")));
  const identical = diff.added === 0 && diff.removed === 0 && !eolChanged;

  return (
    <ModalShell className="diff-modal-shell" onClose={onClose} animateClose={!confirmBusy} ariaLabel={title}>
      <div className="diff-modal">
        <DialogHeader
          icon={mode === "restore" ? <History size={15} /> : <GitCompareArrows size={15} />}
          title={title}
          description={`${leftLabel} → ${rightLabel}`}
        />
        <div className="diff-modal-bar">
          <div className="diff-modal-stats">
            <span className="diff-stat-add">+{diff.added}</span>
            <span className="diff-stat-del">−{diff.removed}</span>
            {diff.simplified && <span className="diff-stat-trunc">{t(locale, "diffSimplified")}</span>}
            {rows.length > maxRows && <span className="diff-stat-trunc">{t(locale, "diffTruncated")}</span>}
            {eolChanged && <span className="diff-stat-trunc">{oldEol} → {newEol}</span>}
          </div>
          <label className="diff-context-toggle">
            <input type="checkbox" checked={changesOnly} onChange={(e) => setChangesOnly(e.target.checked)} />
            <span>{t(locale, "diffChangesOnly")}</span>
          </label>
        </div>
        {identical ? (
          <div className="diff-modal-body" role="region" aria-label={title}>
            <div className="diff-empty">{t(locale, "diffNoChanges")}</div>
          </div>
        ) : <DiffViewport rows={rows} locale={locale} title={title} />}
        <div className="dialog-footer diff-modal-footer">
          {mode === "save" && allowBackupOption && (
            <label className="diff-backup-toggle">
              <input type="checkbox" checked={createBackup} onChange={(e) => setCreateBackup(e.target.checked)} />
              <span>{t(locale, "diffCreateBackup")}</span>
            </label>
          )}
          <div className="diff-footer-actions">
            {actions ?? <button type="button" className="btn-secondary" disabled={confirmBusy} onClick={onClose}>
              {mode === "compare" ? t(locale, "close") : t(locale, "cancel")}
            </button>}
            {mode !== "compare" && onConfirm && (
              <button
                type="button"
                className="btn-primary"
                disabled={confirmBusy || (mode === "restore" && identical)}
                onClick={() => onConfirm(createBackup)}
              >
                {mode === "restore" ? <History size={13} /> : <Save size={13} />}
                <span>{confirmText || t(locale, mode === "restore" ? "diffRestoreBackup" : "diffConfirmSave")}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
