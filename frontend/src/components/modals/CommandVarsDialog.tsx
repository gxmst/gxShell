import { useState } from "react";
import { Braces, Terminal } from "lucide-react";
import { DialogHeader, ModalShell, Label, ModalDismissButton } from "./ModalShell";
import {
  fillPlaceholders,
  loadRememberedVars,
  saveRememberedVars,
  type CommandPlaceholder,
} from "../../utils/commandVars";
import { t } from "../../i18n";
import { isImeComposing } from "../../utils/ime";

// Prompts the user to fill each <name> or {{name:default}} placeholder in a
// command template before it runs. Remembers the last value entered per
// variable name and shows a live preview of the resolved command.
export function CommandVarsDialog({
  commandName,
  template,
  placeholders,
  placeholderSpecs,
  locale,
  onSubmit,
  onClose,
}: {
  commandName: string;
  template: string;
  placeholders: string[];
  placeholderSpecs?: CommandPlaceholder[];
  locale: string;
  onSubmit: (resolved: string) => void;
  onClose: () => void;
}) {
  const specs: CommandPlaceholder[] = placeholderSpecs ?? placeholders.map((name) => ({ name }));
  const [values, setValues] = useState<Record<string, string>>(() => {
    const saved = loadRememberedVars();
    const initial: Record<string, string> = {};
    for (const spec of specs) {
      if (saved[spec.name]) initial[spec.name] = saved[spec.name];
      else if (spec.defaultValue !== undefined) initial[spec.name] = spec.defaultValue;
      else initial[spec.name] = "";
    }
    return initial;
  });
  const allFilled = specs.every((spec) => (values[spec.name] || "").trim() !== "");
  const preview = fillPlaceholders(template, values);

  const submit = () => {
    if (!allFilled) return;
    saveRememberedVars(values);
    onSubmit(fillPlaceholders(template, values));
  };

  return (
    <ModalShell onClose={onClose} compact ariaLabel={commandName || t(locale, "cmd")}>
      <DialogHeader icon={<Braces size={15} />} title={commandName || t(locale, "cmd")} description={t(locale, "commandVarsHint")} />
      <div className="dialog-form compact">
        {specs.map((spec, i) => (
          <Label key={spec.name} text={spec.defaultValue !== undefined ? `${spec.name} (${t(locale, "commandVarDefault", { value: spec.defaultValue })})` : spec.name}>
            <input
              autoFocus={i === 0}
              className="input"
              value={values[spec.name] || ""}
              placeholder={spec.defaultValue ?? spec.name}
              onChange={(e) => setValues((prev) => ({ ...prev, [spec.name]: e.target.value }))}
              onKeyDown={(e) => {
                // Enter commits an IME candidate while composing, so it must not
                // submit the dialog with the half-typed text.
                if (isImeComposing(e)) return;
                if (e.key === "Enter" && allFilled) submit();
              }}
            />
          </Label>
        ))}
      </div>
      <div className="dialog-code-preview">
        <div className="mb-1 flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-muted"><Terminal size={11} /> {t(locale, "commandPreview")}</div>
        <code className="block break-all font-mono text-[11.5px] text-text">{preview}</code>
      </div>
      <div className="dialog-footer">
        <ModalDismissButton className="btn-secondary">{t(locale, "cancel")}</ModalDismissButton>
        <button className="btn-primary" disabled={!allFilled} onClick={submit}>{t(locale, "run")}</button>
      </div>
    </ModalShell>
  );
}
