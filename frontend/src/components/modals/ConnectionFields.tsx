import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Eye, EyeOff, FolderOpen, KeyRound } from "lucide-react";
import { t } from "../../i18n";
import { isImeComposing } from "../../utils/ime";
import type { useConnectionDraft } from "./useConnectionDraft";
import { Label } from "./ModalShell";

export function ConnectionInput({ label, error, action, ...input }: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  action?: ReactNode;
}) {
  const id = useId();
  return <div className="field-label">
    <label className="field-label-text" htmlFor={id}>{label}</label>
    <div className="connection-input">
      <input {...input} id={id} className="input compact-input" aria-invalid={error ? true : undefined}
        aria-describedby={error ? id + "-error" : undefined} />
      {action}
    </div>
    {error && <span className="connection-field-error" id={id + "-error"}>{error}</span>}
  </div>;
}

function SecretInput({ language, ...props }: React.ComponentProps<typeof ConnectionInput> & { language: string }) {
  const [visible, setVisible] = useState(false);
  const label = t(language, visible ? "concealPassword" : "revealPassword");
  return <ConnectionInput {...props} type={visible ? "text" : "password"} autoComplete="off" spellCheck={false}
    action={<button type="button" className="icon-btn connection-eye" title={label} aria-label={label}
      onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={15} /> : <Eye size={15} />}</button>} />;
}

export function ConnectionFields({ form, language, keepSecret, onPickKey, onError, onEnter }: {
  form: ReturnType<typeof useConnectionDraft>;
  language: string;
  keepSecret?: boolean;
  onPickKey: () => Promise<string>;
  onError: (message: string) => void;
  onEnter?: () => void;
}) {
  const { draft, update, errors } = form;
  const quick = !!onEnter;
  const [picking, setPicking] = useState(false);
  const pickKey = async () => {
    setPicking(true);
    try {
      const path = await onPickKey();
      if (path) update({ privateKeyPath: path });
    } catch (error) {
      onError(String(error));
    } finally {
      setPicking(false);
    }
  };

  return <div className="connection-fields" onKeyDown={event => {
    if (!onEnter || event.key !== "Enter" || isImeComposing(event) || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    onEnter();
  }}>
    <div className="connection-endpoint">
      <ConnectionInput label={t(language, "host")} autoFocus={quick} required autoComplete="off" spellCheck={false}
        value={draft.host} onChange={e => update({ host: e.target.value })} placeholder={t(language, "profileHostHint")} error={errors.host}
        onBlur={event => form.applyAddress(event.currentTarget.value)}
        onPaste={event => {
          const { selectionStart, selectionEnd, value } = event.currentTarget;
          if (selectionStart !== 0 || selectionEnd !== value.length) return;
          if (form.applyAddress(event.clipboardData.getData("text/plain"))) event.preventDefault();
        }} />
      <ConnectionInput label={t(language, "port")} required inputMode="numeric" autoComplete="off"
        value={form.portText} onChange={e => form.changePort(e.target.value)} error={errors.port} />
    </div>
    <div className="connection-pair">
      <ConnectionInput label={t(language, "username")} required autoComplete="off" spellCheck={false}
        value={draft.username} onChange={e => update({ username: e.target.value })} error={errors.username} />
      <Label text={t(language, "auth")}>
        <select className="input compact-input" value={draft.authType} onChange={e => update({ authType: e.target.value })}>
          <option value="password">{t(language, "password")}</option>
          <option value="privateKey">{t(language, "privateKey")}</option>
          <option value="agent">{t(language, "authAgent")}</option>
        </select>
      </Label>
    </div>
    {draft.authType === "password" && <SecretInput language={language} label={t(language, "password")} required={quick}
      value={draft.password || ""} onChange={e => update({ password: e.target.value })} error={errors.password}
      placeholder={quick ? t(language, "enterPassword") : t(language, keepSecret ? "profileSecretSaved" : "profilePasswordHint")} />}
    {draft.authType === "privateKey" && <div className="connection-key">
      <ConnectionInput label={t(language, "privateKey")} required={quick} spellCheck={false}
        value={draft.privateKeyPath || ""} onChange={e => update({ privateKeyPath: e.target.value })}
        error={errors.privateKeyPath} placeholder={t(language, "profileKeyHint")}
        action={<button type="button" className="btn-secondary connection-browse" disabled={picking} onClick={pickKey}>
          <FolderOpen size={14} /> {t(language, "browse")}
        </button>} />
      <SecretInput language={language} label={t(language, "passphrase")} value={draft.privateKeyPassphrase || ""}
        onChange={e => update({ privateKeyPassphrase: e.target.value })}
        placeholder={t(language, keepSecret ? "profileSecretSaved" : "profilePassphraseHint")} />
    </div>}
    {draft.authType === "agent" && <div className="connection-agent"><KeyRound size={15} />{t(language, "authAgentHint")}</div>}
  </div>;
}
