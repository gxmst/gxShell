import { useState } from "react";
import { FileWarning, Save } from "lucide-react";
import { DialogHeader, ModalShell, ModalDismissButton } from "./ModalShell";
import { t } from "../../i18n";

export function UnsavedChangesDialog({
  title,
  locale,
  body,
  onSave,
  onDiscard,
  onCancel,
}: {
  title: string;
  locale: string;
  /** Overrides the default document-oriented wording. */
  body?: string;
  onSave: () => Promise<boolean>;
  onDiscard: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const [pending, setPending] = useState<"save" | "discard" | null>(null);
  const [error, setError] = useState("");

  const finish = async (action: "save" | "discard") => {
    if (pending) return;
    setPending(action);
    setError("");
    try {
      if (action === "discard") {
        await onDiscard();
      } else if (!await onSave()) {
        setError(t(locale, "unsavedSaveFailed"));
        setPending(null);
      }
    } catch (err) {
      setError(String(err));
      setPending(null);
    }
  };

  return (
    <ModalShell onClose={() => { if (!pending) onCancel(); }} animateClose={!pending} compact ariaLabel={t(locale, "unsavedSaveTitle")}>
      <DialogHeader
        icon={<FileWarning size={15} />}
        title={t(locale, "unsavedSaveTitle")}
        description={title}
      />
      <div className="dialog-body-copy">
        {body || t(locale, "unsavedBody")}
      </div>
      {error && <div className="profile-modal-error" role="alert">{error}</div>}
      <div className="dialog-footer">
        <ModalDismissButton className="btn-secondary" disabled={!!pending}>{t(locale, "cancel")}</ModalDismissButton>
        <button className="btn-danger" disabled={!!pending} onClick={() => finish("discard")}>{t(locale, "discardNoSave")}</button>
        <button className="btn-primary" disabled={!!pending} onClick={() => finish("save")}><Save size={13} /> {pending === "save" ? t(locale, "savingEllipsis") : t(locale, "save")}</button>
      </div>
    </ModalShell>
  );
}
