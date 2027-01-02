import { useMemo, useRef, useState } from "react";
import { PlugZap } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { ConfirmDialog } from "./ConfirmDialog";
import { DialogHeader, ModalShell, ModalDismissButton } from "./ModalShell";
import { emptyProfile } from "../../constants";
import { ConnectionFields } from "./ConnectionFields";
import { useConnectionDraft } from "./useConnectionDraft";

export type QuickConnectPrefill = {
  host?: string;
  port?: number;
  username?: string;
};

export function QuickConnectModal(props: {
  standalone?: boolean;
  notice?: React.ReactNode;
  language: string;
  prefill?: QuickConnectPrefill;
  onClose: () => void;
  onPickKey: () => Promise<string>;
  onSave: (profile: types.Profile) => Promise<types.Profile>;
  onConnect: (profile: types.Profile) => Promise<void>;
}) {
  const lang = props.language;
  const rememberedUser = useMemo(() => {
    try { return localStorage.getItem("gx:quickConnectUser") || "root"; } catch { return "root"; }
  }, []);
  const initialHost = props.prefill?.host || "";
  const initialPort = props.prefill?.port && Number.isInteger(props.prefill.port) && props.prefill.port >= 1 && props.prefill.port <= 65535 ? props.prefill.port : 22;
  const initialUser = props.prefill?.username || rememberedUser;
  const initial = useMemo(() => new types.Profile({ ...emptyProfile(), host: initialHost, port: initialPort, username: initialUser }),
    [initialHost, initialPort, initialUser]);
  const [saveProfile, setSaveProfile] = useState(false);
  const [rememberSecret, setRememberSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const form = useConnectionDraft(initial, lang, () => setError(""));
  const { host, port, username, authType, password, privateKeyPath, privateKeyPassphrase } = form.draft;
  const [savedProfile, setSavedProfile] = useState<types.Profile | null>(null);
  const submittingRef = useRef(false);
  const [discard, setDiscard] = useState(false);
  const close = () => {
    if (submittingRef.current) return;
    if (props.standalone && (host !== initialHost || port !== initialPort || username !== initialUser || authType !== "password" || password || privateKeyPath || privateKeyPassphrase || saveProfile)) {
      setDiscard(true);
    } else props.onClose();
  };

  const submit = async () => {
    if (submittingRef.current) return;
    setError("");
    const { invalid, profile: targetAddress } = form.validate("quick");
    if (invalid) return;
    const cleanHost = targetAddress.host.trim();
    const cleanUser = targetAddress.username.trim();
    const profile = new types.Profile({
      id: saveProfile ? (savedProfile?.id || "") : `quick-${crypto.randomUUID()}`,
      updatedAt: saveProfile ? savedProfile?.updatedAt : undefined,
      name: `${cleanUser}@${cleanHost}`,
      group: saveProfile ? "Quick" : "",
      host: cleanHost,
      port: targetAddress.port,
      username: cleanUser,
      authType,
      password: authType === "password" ? password : "",
      privateKeyPath: authType === "privateKey" ? privateKeyPath?.trim() : "",
      privateKeyPassphrase: authType === "privateKey" ? privateKeyPassphrase : "",
      rememberPassword: saveProfile && rememberSecret && authType !== "agent",
      proxyJumpId: "",
      description: "",
      tags: [],
      favorite: false,
      cliEnabled: false,
      cliAlias: "",
      tunnels: [],
      autoReconnect: false,
    });
    submittingRef.current = true;
    setBusy(true);
    let persisted = false;
    try {
      try { localStorage.setItem("gx:quickConnectUser", cleanUser); } catch {}
      let target = profile;
      if (saveProfile) {
        const saved = await props.onSave(profile);
        setSavedProfile(saved);
        persisted = true;
        target = new types.Profile({
          ...saved,
          password: profile.password,
          privateKeyPassphrase: profile.privateKeyPassphrase,
          rememberPassword: profile.rememberPassword,
        });
      }
      await props.onConnect(target);
      props.onClose();
    } catch (err) {
      setError(persisted
        ? t(lang, "connectionSavedButFailed", { error: String(err) })
        : String(err));
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <ModalShell className="server-form quick-connect-form" standalone={props.standalone} onClose={close} compact ariaLabel={t(lang, "quickConnect")}>
      <div className="profile-modal-header">
        <DialogHeader icon={<PlugZap size={16} />} title={t(lang, "quickConnect")} />
        <span className="connection-required">{t(lang, "profileRequired")}</span>
      </div>
      <div className="connection-scroll" ref={form.body}>
        <fieldset className="connection-content" disabled={busy}>
          <ConnectionFields form={form} language={lang} onPickKey={props.onPickKey} onError={setError} onEnter={submit} />
          <div className="connection-checks">
            <label className="check"><input type="checkbox" disabled={!!savedProfile} checked={saveProfile} onChange={event => {
              setSaveProfile(event.target.checked);
              if (!event.target.checked) setRememberSecret(false);
            }} />{t(lang, "saveConnection")}</label>
            {saveProfile && authType !== "agent" && <label className="check">
              <input type="checkbox" checked={rememberSecret} onChange={event => setRememberSecret(event.target.checked)} />
              {t(lang, authType === "password" ? "savePassword" : "profileSavePassphrase")}
            </label>}
          </div>
        </fieldset>
      </div>
      {props.notice}
      {error && <div className="profile-modal-error" role="alert">{error}</div>}
      <div className="profile-modal-footer">
        <ModalDismissButton className="btn-secondary" disabled={busy}>{t(lang, "cancel")}</ModalDismissButton>
        <button className="btn-primary" disabled={busy} onClick={submit}><PlugZap size={13} /> {busy ? t(lang, "connecting") : (saveProfile ? t(lang, "saveAndConnect") : t(lang, "connectOnce"))}</button>
      </div>
      {discard && <ConfirmDialog locale={lang} title={t(lang, "discardEdits")} body={t(lang, "unsavedChangesHint")}
        confirmText={t(lang, "discardNoSave")} onClose={() => setDiscard(false)} onConfirm={props.onClose}/>}
    </ModalShell>
  );
}
