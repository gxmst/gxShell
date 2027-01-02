import { AlertTriangle } from "lucide-react";
import { DialogHeader, ModalShell, ModalDismissButton } from "./ModalShell";
import { t } from "../../i18n";
import { DiffModal } from "../MarkdownViewer/DiffModal";

/**
 * Shown when a save finds the file on disk no longer matches what the editor
 * loaded.
 *
 * Three outcomes, because there are three things a user can reasonably want:
 * take the version on disk, keep their own version anyway, or leave the dialog
 * and reconcile by hand. A plain confirm/cancel would force the choice between
 * discarding their work and discarding the other change.
 */
export function DocumentConflictDialog({
  locale = "en",
  busy,
  missing = false,
  comparison,
  onReload,
  onOverwrite,
  onKeepEditing,
}: {
  locale?: string;
  busy: boolean;
  missing?: boolean;
  comparison?: { oldText: string; oldEol: string; newText: string; newEol: string };
  /** Discard the draft and take the version now on disk. */
  onReload: () => void;
  /** Write the draft over the version now on disk. */
  onOverwrite: () => void | Promise<void>;
  /** Close the dialog and leave the draft alone. */
  onKeepEditing: () => void;
}) {
  const title = t(locale, missing ? "mdFileMissing" : "documentConflictTitle");
  const close = () => { if (!busy) onKeepEditing(); };
  const actions = (
    <>
      <ModalDismissButton className="btn-secondary" disabled={busy}>
        {t(locale, "documentConflictKeepEditing")}
      </ModalDismissButton>
      {!missing && <button className="btn-secondary" disabled={busy} onClick={onReload}>
        {t(locale, "documentConflictReload")}
      </button>}
      <button className="btn-danger" disabled={busy} onClick={onOverwrite}>
        {busy ? t(locale, "loading") : t(locale, missing ? "mdRecreateFile" : "documentConflictOverwrite")}
      </button>
    </>
  );
  if (comparison) {
    return <DiffModal mode="compare" title={title} locale={locale}
      leftLabel={t(locale, "markdownDiskVersion")} rightLabel={t(locale, "diffDraft")}
      {...comparison} confirmBusy={busy} actions={actions} onClose={close} />;
  }
  return (
    <ModalShell onClose={close} animateClose={!busy} compact ariaLabel={title}>
      <DialogHeader icon={<AlertTriangle size={15} />} title={title} />
      <div className="dialog-body-copy">{t(locale, missing ? "mdFileMissingBody" : "documentConflictBody")}</div>
      <div className="dialog-footer">{actions}</div>
    </ModalShell>
  );
}
