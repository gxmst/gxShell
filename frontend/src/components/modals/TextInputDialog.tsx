import { useState } from "react";
import { PencilLine } from "lucide-react";
import { DialogHeader, ModalShell, Label, ModalDismissButton } from "./ModalShell";
import { t } from "../../i18n";
import { isImeComposing } from "../../utils/ime";

export function TextInputDialog({ title, label, initialValue = "", confirmText, locale = "en", busy = false, onSubmit, onClose }: { title: string; label: string; initialValue?: string; confirmText?: string; locale?: string; busy?: boolean; onSubmit: (value: string) => void; onClose: () => void }) {
  const [value, setValue] = useState(initialValue);
  return (
    <ModalShell onClose={() => { if (!busy) onClose(); }} animateClose={!busy} compact ariaLabel={title}>
      <DialogHeader icon={<PencilLine size={15} />} title={title} />
      <Label text={label}>
        <input
          autoFocus
          disabled={busy}
          className="input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            // Enter picks the IME candidate while a composition is open, so
            // submitting here would send the half-typed pinyin.
            if (isImeComposing(e)) return;
            if (e.key === "Enter" && value.trim()) onSubmit(value.trim());
          }}
        />
      </Label>
      <div className="dialog-footer">
        <ModalDismissButton className="btn-secondary" disabled={busy}>{t(locale, "cancel")}</ModalDismissButton>
        <button className="btn-primary" disabled={busy || !value.trim()} onClick={() => onSubmit(value.trim())}>{busy ? t(locale, "loading") : (confirmText || t(locale, "save"))}</button>
      </div>
    </ModalShell>
  );
}
