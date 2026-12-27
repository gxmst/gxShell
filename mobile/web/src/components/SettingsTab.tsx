import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronRight, CircleCheck, Download, FileLock2, Fingerprint, Languages, Moon, ShieldCheck, Sun, Trash2, Unplug, Upload,
} from "lucide-react";
import { api, saveExportFile, sessionAddress, type BackupPreview, type KnownHostEntry, type SessionInfo } from "../api";
import { formatRelativeTime } from "../format";
import { t, type Locale } from "../i18n";
import { ConfirmSheet, errorText, Segments, Sheet, type Notify } from "./UI";

type Theme = "dark" | "light";
type Props = {
  sessions: SessionInfo[];
  initialImport?: boolean;
  theme: Theme;
  onThemeChange: (next: Theme) => void;
  locale: Locale;
  onLocaleChange: (next: Locale) => void;
  onBackupApplied: () => Promise<void>;
  onDisconnect: (id: string) => Promise<void>;
  onDisconnectAll: () => Promise<void>;
  notify: Notify;
};

type BackupMode = "import" | "export";

export function SettingsTab({ sessions, initialImport, theme, onThemeChange, locale, onLocaleChange, onBackupApplied,
  onDisconnect, onDisconnectAll, notify }: Props) {
  const [backup, setBackup] = useState<BackupMode | undefined>(initialImport ? "import" : undefined);
  const [disconnect, setDisconnect] = useState<SessionInfo | "all">();
  const [trusted, setTrusted] = useState(false);
  const [keys, setKeys] = useState<KnownHostEntry[]>([]);
  const [remove, setRemove] = useState<KnownHostEntry>();
  const request = useRef(0);
  const loadKeys = useCallback(async () => {
    const id = ++request.current;
    try {
      const list = await api.listKnownHosts();
      if (request.current === id) setKeys(list || []);
    } catch (err) { if (request.current === id) notify(errorText(err), "error"); }
  }, [notify]);
  useEffect(() => {
    void loadKeys();
    return () => { request.current++; };
  }, [loadKeys]);

  return <div className="main-scroll settings">
    <section>
      <h2 className="section-title">{t(locale, "appearance")}</h2>
      <div className="list">
        <div className="list-row preference">
          {theme === "dark" ? <Moon size={18} /> : <Sun size={18} />}<span>{t(locale, "theme")}</span>
          <Segments label={t(locale, "theme")} options={[["light", t(locale, "themeLight")], ["dark", t(locale, "themeDark")]]}
            value={theme} onChange={onThemeChange}/>
        </div>
        <div className="list-row preference">
          <Languages size={18} /><span>{t(locale, "lang")}</span>
          <Segments label={t(locale, "lang")} options={[["zh-CN", "中文"], ["en", "English"]]}
            value={locale} onChange={onLocaleChange}/>
        </div>
      </div>
    </section>
    <section>
      <h2 className="section-title">{t(locale, "backupTitle")}</h2>
      <div className="list">
        <button className="list-row" onClick={() => setBackup("import")}><Upload size={18} />{t(locale, "importBackup")}<ChevronRight size={16}/></button>
        <button className="list-row" onClick={() => setBackup("export")}><Download size={18} />{t(locale, "exportBackup")}<ChevronRight size={16}/></button>
      </div>
    </section>
    <section>
      <h2 className="section-title">SSH</h2>
      <div className="list">
        <button className="list-row" onClick={() => { setTrusted(true); void loadKeys(); }}>
          <Fingerprint size={18} /><span className="grow">{t(locale, "knownHosts")}</span><span className="muted">{keys.length}</span><ChevronRight size={16}/>
        </button>
      </div>
    </section>
    {!!sessions.length && <section>
      <div className="row"><h2 className="section-title grow">{t(locale, "activeSessions")}</h2>
        {sessions.length > 1 && <button className="text-btn destructive" onClick={() => setDisconnect("all")}>{t(locale, "disconnectAll")}</button>}
      </div>
      <div className="list">{sessions.map(session => <div key={session.id} className="list-row">
        <span className="live-dot" /><span className="grow two-lines"><strong>{session.name}</strong>
          <small>{[sessionAddress(session), formatRelativeTime(session.startedAt, locale)].filter(Boolean).join(" · ")}</small></span>
        <button type="button" className="icon-btn destructive" onClick={() => setDisconnect(session)} aria-label={t(locale, session.attachedKind === "tmux" ? "tmuxDetach" : "disconnect") + " " + session.name}>
          <Unplug size={18} /></button>
      </div>)}</div>
    </section>}
    <aside className="local-note"><ShieldCheck size={17} /><p>{t(locale, "localArchDesc")}</p></aside>
    {disconnect && <ConfirmSheet title={t(locale, disconnect === "all" ? "disconnectAllConfirm" : disconnect.attachedKind === "tmux" ? "tmuxDetachConfirm" : "disconnectConfirm")} locale={locale}
      action={t(locale, disconnect !== "all" && disconnect.attachedKind === "tmux" ? "tmuxDetach" : "disconnect")} onClose={() => setDisconnect(undefined)} onConfirm={() => disconnect === "all" ? onDisconnectAll() : onDisconnect(disconnect.id)}>
      {disconnect === "all" ? sessions.map(s => s.name).join(", ") : [disconnect.name, sessionAddress(disconnect)].filter(Boolean).join(" · ")}
      {disconnect !== "all" && disconnect.attachedKind === "tmux" && <p>{t(locale, "tmuxDetachHint")}</p>}
    </ConfirmSheet>}
    {trusted && <Sheet title={t(locale, "knownHosts")} locale={locale} onClose={() => setTrusted(false)}>
      {!keys.length && <p>{t(locale, "noKnownHosts")}</p>}
      <div className="list">{keys.map(key => <div key={key.hosts + key.fingerprint} className="list-row">
        <div className="grow"><strong>{key.hosts}</strong><p className="path">{key.keyType} · {key.fingerprint}</p></div>
        <button className="icon-btn destructive" onClick={() => setRemove(key)} aria-label={t(locale, "delete")}><Trash2 size={17} /></button>
      </div>)}</div>
    </Sheet>}
    {remove && <ConfirmSheet title={t(locale, "removeHostKeyConfirm")} locale={locale} action={t(locale, "delete")}
      onClose={() => setRemove(undefined)} onConfirm={async () => {
        await api.removeKnownHost(remove.hosts, remove.fingerprint);
        await loadKeys();
        notify(t(locale, "deleted"), "ok");
      }}>{remove.hosts} · {remove.fingerprint}</ConfirmSheet>}
    {backup && <BackupSheet mode={backup} locale={locale} onClose={() => setBackup(undefined)}
      onApplied={async () => { await Promise.all([onBackupApplied(), loadKeys()]); }} />}
  </div>;
}

function BackupSheet({ mode, locale, onClose, onApplied }: {
  mode: BackupMode;
  locale: Locale;
  onClose: () => void;
  onApplied: () => Promise<void>;
}) {
  const importing = mode === "import";
  const [file, setFile] = useState<File>();
  const [password, setPassword] = useState("");
  const [policy, setPolicy] = useState<"copy" | "keep">("keep");
  const [secrets, setSecrets] = useState(false);
  const [keys, setKeys] = useState(false);
  const [preview, setPreview] = useState<BackupPreview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [completed, setCompleted] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setWarnings([]);
    try {
      if (preview) {
        const result = await api.applyBackup(preview.token);
        setCompleted(t(locale, "backupSuccess"));
        setWarnings(result.warnings || []);
        await onApplied();
      } else if (importing && file) {
        const result = await api.previewBackup(file, password, policy);
        setPreview(result);
        setWarnings(result.warnings || []);
        setPassword("");
      } else if (!importing) {
        const result = await api.exportBackup(password, secrets, keys);
        const status = await saveExportFile(result.filename, result.data);
        if (status === "saved" || status === "requested") {
          setPassword("");
          setCompleted(t(locale, status === "saved" ? "exportSuccess" : "exportRequested"));
          setWarnings(result.warnings || []);
        } else {
          const messages = { busy: "exportBusy", failed: "exportFailed", cancelled: "exportCancelled" } as const;
          setMessage(t(locale, messages[status]));
        }
      }
    } catch (err) {
      if (preview) setPreview(undefined);
      setMessage((preview ? t(locale, "backupRecheck") + " · " : "") + errorText(err));
    } finally { setBusy(false); }
  };
  return <Sheet locale={locale} title={t(locale, importing ? "importBackup" : "exportBackup")} onClose={onClose} busy={busy}>
    {completed && <div className="row result" role="status"><CircleCheck size={21} />{completed}</div>}
    {preview && <>
      <div className="summary-grid">
        {([ ["backupAddedProfiles", preview.profiles], ["backupAddedCommands", preview.commands], ["backupSkipped", preview.skipped],
          ["backupKeys", preview.privateKeys], ["backupKnownHosts", preview.knownHosts] ] as const).map(([key, value]) =>
          <div key={key}><small>{t(locale, key)}</small><strong>{value}</strong></div>)}
      </div>
      {!!preview.changes?.length && <details><summary>{t(locale, "backupChangesTitle")}</summary>
        <div className="list">{preview.changes.map((item, index) => <div key={index} className="list-row">
          <span className="grow">{item.name}</span><small>{t(locale, item.action === "keep" ? "backupKeep" : "importAction")}</small>
        </div>)}</div>
      </details>}
    </>}
    {!preview && !completed && <fieldset disabled={busy}>
      {importing && <label className="file-picker">
        <FileLock2 size={22} /><span>{file?.name || t(locale, "backupFile")}</span>
        <input type="file" aria-label={t(locale, "backupFile")} accept=".gxbak,application/json,application/octet-stream" onChange={e => setFile(e.target.files?.[0])} />
      </label>}
      <label className="field">{t(locale, "backupPassphrase")}
        <input type="password" className="input" value={password} autoComplete="off" onChange={e => setPassword(e.target.value)} />
      </label>
      {importing ? <label className="field">{t(locale, "backupPolicy")}
        <select className="input" value={policy} onChange={e => setPolicy(e.target.value === "copy" ? "copy" : "keep")}>
          <option value="keep">{t(locale, "backupKeep")}</option><option value="copy">{t(locale, "backupCopy")}</option>
        </select>
      </label> : <>
        <label className="check-row"><input type="checkbox" checked={secrets} onChange={e => setSecrets(e.target.checked)}/>{t(locale, "exportIncludeSecrets")}</label>
        <label className="check-row"><input type="checkbox" checked={keys} onChange={e => setKeys(e.target.checked)}/>{t(locale, "exportIncludeKeys")}</label>
      </>}
    </fieldset>}
    {!!warnings.length && <div role="status" className="notice warn"><strong>{t(locale, "backupWarnings")}</strong>
      {warnings.map((w, i) => <p key={i}>{w.replace(/^Private key unavailable for /, t(locale, "keyUnavailable") + " · ")}</p>)}
    </div>}
    {message && <p role="alert" className="notice warn">{message}</p>}
    {completed ? <button className="btn" onClick={onClose}>{t(locale, "close")}</button> :
      <button className="btn btn-primary" disabled={busy || (!preview && (Array.from(password).length < 8 || (importing && !file)))} onClick={submit}>
        {t(locale, preview ? "backupApply" : importing ? "backupPreview" : "exportNow")}
      </button>}
  </Sheet>;
}
