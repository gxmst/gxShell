import { useMemo, useRef, useState } from "react";
import { KeyRound, MoreHorizontal, PlugZap } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { ConfirmDialog } from "./ConfirmDialog";
import { DialogHeader, Label, ModalShell, ModalDismissButton } from "./ModalShell";
import { isImeComposing } from "../../utils/ime";

export type QuickConnectPrefill = {
  host?: string;
  port?: number;
  username?: string;
};

export function QuickConnectModal(props: {
  standalone?: boolean;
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
  const initialPort = props.prefill?.port && props.prefill.port >= 1 && props.prefill.port <= 65535 ? props.prefill.port : 22;
  const initialUser = props.prefill?.username || rememberedUser;
  const [host, setHost] = useState(initialHost);
  const [port, setPort] = useState(initialPort);
  const [username, setUsername] = useState(initialUser);
  const [authType, setAuthType] = useState("password");
  const [password, setPassword] = useState("");
  const [privateKeyPath, setPrivateKeyPath] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [saveProfile, setSaveProfile] = useState(false);
  const [rememberSecret, setRememberSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedProfile, setSavedProfile] = useState<types.Profile | null>(null);
  const submittingRef = useRef(false);
  const [discard, setDiscard] = useState(false);
  const close = () => {
    if (submittingRef.current) return;
    if (props.standalone && (host !== initialHost || port !== initialPort || username !== initialUser || authType !== "password" || password || privateKeyPath || passphrase || saveProfile)) {
      setDiscard(true);
    } else props.onClose();
  };

  const submit = async () => {
    if (submittingRef.current) return;
    const cleanHost = host.trim();
    const cleanUser = username.trim();
    if (!cleanHost) { setError(t(lang, "hostRequired")); return; }
    if (!cleanUser) { setError(t(lang, "usernameRequired")); return; }
    if (port < 1 || port > 65535) { setError(t(lang, "portRange")); return; }
    if (authType === "password" && !password) { setError(t(lang, "enterPassword")); return; }
    if (authType === "privateKey" && !privateKeyPath.trim()) { setError(t(lang, "privateKeyRequired")); return; }
    const profile = new types.Profile({
      id: saveProfile ? (savedProfile?.id || "") : `quick-${crypto.randomUUID()}`,
      updatedAt: saveProfile ? savedProfile?.updatedAt : undefined,
      name: `${cleanUser}@${cleanHost}`,
      group: saveProfile ? "Quick" : "",
      host: cleanHost,
      port,
      username: cleanUser,
      authType,
      password: authType === "password" ? password : "",
      privateKeyPath: authType === "privateKey" ? privateKeyPath.trim() : "",
      privateKeyPassphrase: authType === "privateKey" ? passphrase : "",
      rememberPassword: saveProfile && rememberSecret,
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
    setError("");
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
    <ModalShell standalone={props.standalone} onClose={close} compact ariaLabel={t(lang, "quickConnect")}>
      <DialogHeader
        icon={<PlugZap size={16} />}
        title={t(lang, "quickConnect")}
        description={t(lang, "quickConnectHint")}
      />
      <div className="profile-modal-grid quick-connect-grid">
        <Label text={t(lang, "host")}><input autoFocus className="input compact-input" value={host} onChange={(event) => setHost(event.target.value)} placeholder="192.168.1.10" onKeyDown={(event) => {
          // Enter commits an IME candidate while composing.
          if (isImeComposing(event)) return;
          if (event.key === "Enter") submit();
        }} /></Label>
        <Label text={t(lang, "port")}><input className="input compact-input" type="number" value={port} onChange={(event) => setPort(Number(event.target.value) || 22)} /></Label>
        <Label text={t(lang, "username")}><input className="input compact-input" value={username} onChange={(event) => setUsername(event.target.value)} /></Label>
        <Label text={t(lang, "auth")}><select className="input compact-input" value={authType} onChange={(event) => setAuthType(event.target.value)}><option value="password">{t(lang, "password")}</option><option value="privateKey">{t(lang, "privateKey")}</option><option value="agent">{t(lang, "authAgent")}</option></select></Label>
        {authType === "password" && <Label text={t(lang, "password")} className="col-span-2"><input className="input compact-input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === "Enter") submit();
        }} /></Label>}
        {authType === "privateKey" && <>
          <Label text={t(lang, "privateKey")}><div className="flex gap-1"><input className="input compact-input" value={privateKeyPath} onChange={(event) => setPrivateKeyPath(event.target.value)} /><button className="icon-btn compact-icon" onClick={async () => { const selected = await props.onPickKey(); if (selected) setPrivateKeyPath(selected); }} title={t(lang, "privateKey")}><MoreHorizontal size={13} /></button></div></Label>
          <Label text={t(lang, "passphrase")}><input className="input compact-input" type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} /></Label>
        </>}
        {authType === "agent" && <div className="col-span-2 text-[10px] text-muted leading-snug"><KeyRound size={11} className="inline mr-1" />{t(lang, "authAgentHint")}</div>}
        <div className="profile-modal-checks col-span-2">
          <label className="check"><input type="checkbox" disabled={!!savedProfile} checked={saveProfile} onChange={(event) => { setSaveProfile(event.target.checked); if (!event.target.checked) setRememberSecret(false); }} /> {t(lang, "saveConnection")}</label>
          {saveProfile && authType !== "agent" && <label className="check"><input type="checkbox" checked={rememberSecret} onChange={(event) => setRememberSecret(event.target.checked)} /> {t(lang, "savePassword")}</label>}
        </div>
      </div>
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
