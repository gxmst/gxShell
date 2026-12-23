import { useMemo, useState } from "react";
import clsx from "clsx";
import { GitCompareArrows, History, Save } from "lucide-react";
import { collapseDiffContext, computeLineDiff } from "../../utils/lineDiff";
import { t } from "../../i18n";
import { DialogHeader, ModalShell } from "./../modals/ModalShell";

export type DiffModalMode = "save" | "restore" | "compare";

export function DiffModal({
  mode,
  title,
  leftLabel,
  rightLabel,
  oldText,
  newText,
  locale,
  allowBackupOption = false,
  defaultCreateBackup = true,
  confirmBusy = false,
  onConfirm,
  onClose,
}: {
  mode: DiffModalMode;
  title: string;
  leftLabel: string;
  rightLabel: string;
  oldText: string;
  newText: string;
  locale: string;
  allowBackupOption?: boolean;
  defaultCreateBackup?: boolean;
  confirmBusy?: boolean;
  onConfirm?: (createBackup: boolean) => void;
  onClose: () => void;
}) {
  const [changesOnly, setChangesOnly] = useState(true);
  const [createBackup, setCreateBackup] = useState(defaultCreateBackup);
  const diff = useMemo(() => computeLineDiff(oldText, newText), [oldText, newText]);
  const items = useMemo(
    () => (changesOnly ? collapseDiffContext(diff.lines, 3) : diff.lines.map((line) => ({ type: "line" as const, line }))),
    [changesOnly, diff.lines],
  );
  const identical = diff.added === 0 && diff.removed === 0;

  return (
    <ModalShell className="diff-modal-shell" onClose={onClose} ariaLabel={title}>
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
            {diff.truncated && <span className="diff-stat-trunc">{t(locale, "diffTruncated")}</span>}
          </div>
          <label className="diff-context-toggle">
            <input type="checkbox" checked={changesOnly} onChange={(e) => setChangesOnly(e.target.checked)} />
            <span>{t(locale, "diffChangesOnly")}</span>
          </label>
        </div>
        <div className="diff-modal-body" role="region" aria-label={title}>
          {identical ? (
            <div className="diff-empty">{t(locale, "diffNoChanges")}</div>
          ) : (
            <div className="diff-lines">
              {items.map((item, idx) => {
                if (item.type === "gap") {
                  return (
                    <div key={`gap-${idx}`} className="diff-gap">
                      ⋯ {t(locale, "diffHiddenLines", { count: String(item.count) })} ⋯
                    </div>
                  );
                }
                const { line } = item;
                return (
                  <div key={`line-${idx}`} className={clsx("diff-line", `diff-line-${line.kind}`)}>
                    <span className="diff-ln">{line.oldLine ?? ""}</span>
                    <span className="diff-ln">{line.newLine ?? ""}</span>
                    <span className="diff-sign">{line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "}</span>
                    <span className="diff-text">{line.text || " "}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="dialog-footer diff-modal-footer">
          {mode === "save" && allowBackupOption && (
            <label className="diff-backup-toggle">
              <input type="checkbox" checked={createBackup} onChange={(e) => setCreateBackup(e.target.checked)} />
              <span>{t(locale, "diffCreateBackup")}</span>
            </label>
          )}
          <div className="diff-footer-actions">
            <button type="button" className="btn-secondary" disabled={confirmBusy} onClick={onClose}>
              {mode === "compare" ? t(locale, "close") : t(locale, "cancel")}
            </button>
            {mode !== "compare" && onConfirm && (
              <button
                type="button"
                className="btn-primary"
                disabled={confirmBusy || (mode === "restore" && identical)}
                onClick={() => onConfirm(createBackup)}
              >
                {mode === "restore" ? <History size={13} /> : <Save size={13} />}
                <span>{mode === "restore" ? t(locale, "diffRestoreBackup") : t(locale, "diffConfirmSave")}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
