import { useId, useLayoutEffect, useRef, useState } from "react";
import { PencilLine } from "lucide-react";
import { DialogHeader, ModalShell, Label, ModalDismissButton } from "./ModalShell";
import { t } from "../../i18n";
import { isImeComposing } from "../../utils/ime";

export function TextInputDialog({ title, label, initialValue = "", initialSelectionEnd, confirmText, locale = "en", busy = false, onSubmit, onClose }: {
  title: string;
  label: string;
  initialValue?: string;
  initialSelectionEnd?: number;
  confirmText?: string;
  locale?: string;
  busy?: boolean;
  onSubmit: (value: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  useLayoutEffect(() => {
    if (initialSelectionEnd !== undefined) input.current?.setSelectionRange(0, initialSelectionEnd);
  }, [initialSelectionEnd]);
  const blocked = busy || pending;
  const submit = async () => {
    const text = value.trim();
    if (blocked || submitting.current || !text) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      await onSubmit(text);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      input.current?.focus();
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };
  return (
    <ModalShell onClose={() => { if (!blocked && !submitting.current) onClose(); }} animateClose={!blocked} compact ariaLabel={title}>
      <DialogHeader icon={<PencilLine size={15} />} title={title} />
      <Label text={label}>
        <input
          autoFocus
          ref={input}
          readOnly={blocked}
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          className="input"
          value={value}
          onChange={e => { setValue(e.target.value); setError(""); }}
          onKeyDown={(e) => {
            // Enter picks the IME candidate while a composition is open, so
            // submitting here would send the half-typed pinyin.
            if (isImeComposing(e)) return;
            if (e.key === "Enter") void submit();
          }}
        />
      </Label>
      {error && <div className="profile-modal-error" id={errorId} role="alert">{error}</div>}
      <div className="dialog-footer">
        <ModalDismissButton className="btn-secondary" disabled={blocked}>{t(locale, "cancel")}</ModalDismissButton>
        <button className="btn-primary" disabled={blocked || !value.trim()} onClick={submit}>{blocked ? t(locale, "loading") : (confirmText || t(locale, "save"))}</button>
      </div>
    </ModalShell>
  );
}
