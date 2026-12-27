import { useMemo, useRef, useState } from "react";
import {
  Activity, ArrowUpRight, ChevronDown, CirclePlus, FileKey2, KeyRound, LoaderCircle,
  Pencil, Plus, Server, Star, Terminal, Trash2, Upload, Zap,
} from "lucide-react";
import { matchesProfile, type Profile, type ProfilePayload, type QuickConnectPayload, type SessionInfo } from "../api";
import { t, type I18nKey, type Locale } from "../i18n";
import { ConfirmSheet, errorText, SearchField, Segments, Sheet, type Notify } from "./UI";

type Props = {
  profiles: Profile[];
  sessions: SessionInfo[];
  locale: Locale;
  onConnect: (profile: Profile, password?: string) => Promise<void>;
  onQuickConnect: (payload: QuickConnectPayload) => Promise<void>;
  onSaveProfile: (id: string | null, payload: ProfilePayload) => Promise<void>;
  onDeleteProfile: (id: string) => Promise<void>;
  onGoBackup: () => void;
  onOpenOps: (session: SessionInfo) => void;
  notify: Notify;
};

type Filter = "all" | "fav" | "active";
type Form = { kind: "new" | "quick" } | { kind: "edit" | "password"; profile: Profile };
const colors: [string, I18nKey][] = [
  ["", "envNone"], ["red", "envRed"], ["amber", "envAmber"], ["blue", "envBlue"], ["green", "envGreen"], ["purple", "envPurple"],
];

export function HostsTab(props: Props) {
  const { locale, profiles, sessions, onConnect, onOpenOps, onGoBackup, notify } = props;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [form, setForm] = useState<Form>();
  const [connecting, setConnecting] = useState("");
  const byProfile = useMemo(() => new Map(sessions.map(session => [session.profileId, session])), [sessions]);
  const live = useMemo(() => {
    const result = new Map<string, SessionInfo>();
    for (const profile of profiles) {
      const session = byProfile.get(profile.id);
      if (session && matchesProfile(session, profile)) result.set(profile.id, session);
    }
    return result;
  }, [profiles, byProfile]);
  const groups = useMemo(() => {
    const search = query.trim().toLowerCase();
    const result = new Map<string, Profile[]>();
    for (const profile of profiles) {
      if (filter === "fav" && !profile.favorite) continue;
      if (filter === "active" && !live.has(profile.id)) continue;
      const fields = [profile.host, profile.name, profile.username, profile.group, ...(profile.tags || [])];
      if (search && !fields.some(field => field?.toLowerCase().includes(search))) continue;
      const group = profile.group || t(locale, "defaultGroup");
      if (!result.has(group)) result.set(group, []);
      result.get(group)!.push(profile);
    }
    return Array.from(result);
  }, [query, filter, profiles, locale, live]);
  const toggle = (name: string) => {
    const next = new Set(collapsed);
    if (!next.delete(name)) next.add(name);
    setCollapsed(next);
  };
  const connect = async (p: Profile) => {
    if (connecting) return;
    if (!live.has(p.id)) {
      if (byProfile.has(p.id)) return notify(t(locale, "endpointChanged"), "error");
      if (p.authType === "password" && !p.hasPassword) return setForm({ kind: "password", profile: p });
      if (p.authType === "privateKey" && !p.hasPrivateKey) {
        notify(t(locale, "savedKeyMissing"));
        return setForm({ kind: "edit", profile: p });
      }
    }
    setConnecting(p.id);
    try { await onConnect(p); }
    catch (err) { notify(errorText(err), "error"); }
    finally { setConnecting(""); }
  };
  return <div className="main-scroll hosts">
    <div className="host-title row">
      <h1 className="grow">{t(locale, "tabHosts")}{profiles.length > 0 && <span>{profiles.length}</span>}</h1>
      <button className="quick" type="button" disabled={!!connecting} onClick={() => setForm({ kind: "quick" })}>
        <Zap size={16} />{t(locale, "quickConnect")}
      </button>
      <button className="add-host" type="button" aria-label={t(locale, "addHost")} onClick={() => setForm({ kind: "new" })}><Plus size={21}/></button>
    </div>
    {profiles.length === 0 ? <div className="empty-state first-run">
      <span className="empty-art"><Server size={35} /></span>
      <h2>{t(locale, "emptyHostsTitle")}</h2>
      <p>{t(locale, "emptyHostsDesc")}</p>
      <button type="button" className="btn btn-primary" onClick={() => setForm({ kind: "new" })}><CirclePlus size={18} />{t(locale, "addHost")}</button>
      <button type="button" className="btn ghost" onClick={onGoBackup}><Upload size={17}/>{t(locale, "importBackup")}</button>
    </div> : <>
      <div className="host-filters">
        <SearchField query={query} onChange={setQuery} locale={locale} placeholder={t(locale, "searchHosts")} />
        <Segments<Filter> value={filter} onChange={setFilter} label={t(locale, "tabHosts")} options={[
          ["all", t(locale, "filterAll")], ["fav", t(locale, "filterFav")], ["active", t(locale, "filterActive")],
        ]} />
      </div>
      {!groups.length && <div className="empty-state">{t(locale, "noMatch")}</div>}
      <div className="host-groups" key={filter}>
        {groups.map(([group, items]) => {
          const expanded = !collapsed.has(group) || !!query.trim();
          return <section key={group}>
            <button className="group-heading" aria-expanded={expanded} disabled={!!query.trim()} onClick={() => toggle(group)}>
              <span className="truncate">{group}</span><span>{items.length}</span><ChevronDown size={16} />
            </button>
            <div className="group-content" aria-hidden={!expanded}>
              <div><div className="list">
                {items.map(p => {
                  const active = live.get(p.id);
                  const Icon = active ? Terminal : p.authType === "privateKey" ? KeyRound : Server;
                  const label = t(locale, active ? "tabTerminal" : "connect") + " " + p.name;
                  return <div key={p.id} className="list-row host-row">
                    <button type="button" className="row grow" aria-label={label} disabled={!!connecting || !expanded} onClick={() => connect(p)}>
                      <span className={`host-icon env-${p.color || "default"}`}>
                        <Icon size={20} />{active && <span className="live-dot" aria-label={t(locale, "connected")} />}
                      </span>
                      <span className="two-lines grow">
                        <span className="row"><strong>{p.name}</strong>{p.favorite && <Star size={13} className="star" fill="currentColor" />}</span>
                        <small>{p.username}@{p.host}{p.port !== 22 && ":" + p.port}</small>
                      </span>
                    </button>
                    <button className="icon-btn muted" disabled={!expanded} aria-label={t(locale, "editHost") + " " + p.name}
                      onClick={() => setForm({ kind: "edit", profile: p })}><Pencil size={16}/></button>
                    {active ? <button className="icon-btn metric-link" aria-label={t(locale, "tabOps") + " " + p.name} disabled={!expanded}
                      onClick={() => onOpenOps(active)}><Activity size={19}/></button> :
                      <button className="icon-btn connect" aria-label={t(locale, "connect")} disabled={!!connecting || !expanded} onClick={() => connect(p)}>
                        {connecting === p.id ? <LoaderCircle className="spin" size={19}/> : <ArrowUpRight size={20}/>}</button>}
                  </div>;
                })}
              </div></div>
            </div>
          </section>;
        })}
      </div>
    </>}
    {form && <ConnectionForm {...props} form={form} close={() => setForm(undefined)} />}
  </div>;
}

function ConnectionForm({ form, close, profiles, locale, onConnect, onQuickConnect, onSaveProfile, onDeleteProfile }: Props & {
  form: Form;
  close: () => void;
}) {
  const profile = "profile" in form ? form.profile : undefined;
  const quick = form.kind === "quick";
  const saved = form.kind === "edit" || form.kind === "new";
  const [draft, setDraft] = useState<ProfilePayload>(() => profile ? { ...profile } : {
    name: "", host: "", username: "root", group: "", port: 22, authType: "password", favorite: false,
  });
  const usedAsJumpHost = profile && profiles.some(p => p.id !== profile.id && p.proxyJumpId === profile.id);
  const jumpHosts = usedAsJumpHost ? [] : profiles.filter(p => p.id !== profile?.id && !p.proxyJumpId);
  const invalidJump = draft.proxyJumpId && !jumpHosts.some(p => p.id === draft.proxyJumpId);
  const [port, setPort] = useState(String(draft.port || 22));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const patch = (changes: Partial<ProfilePayload>) => setDraft(prev => ({ ...prev, ...changes }));
  const loadKey = async (file?: File) => {
    if (!file) return;
    if (file.size > 128 * 1024) return setError(t(locale, "keyTooLarge"));
    setBusy(true);
    try {
      patch({ privateKeyContent: await file.text(), clearPrivateKey: false });
      setError("");
    } catch { setError(t(locale, "keyUnavailable")); }
    finally { setBusy(false); }
  };
  const submit = async () => {
    if (busy) return;
    const portNumber = Number(port);
    if (!draft.host.trim() || !draft.username.trim() || !Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      return setError(t(locale, "required"));
    }
    const payload = { ...draft, name: draft.name.trim() || draft.host.trim(), port: portNumber };
    if (payload.authType !== "privateKey") {
      delete payload.privateKeyContent;
      delete payload.privateKeyPassphrase;
    }
    if (payload.authType !== "password") delete payload.password;
    setError("");
    setBusy(true);
    try {
      if (form.kind === "password") await onConnect(form.profile, draft.password);
      else if (quick) {
        await onQuickConnect({
          host: payload.host, port: payload.port, username: payload.username, password: payload.password,
          authType: payload.authType === "privateKey" ? "privateKey" : "password",
          privateKeyContent: payload.privateKeyContent, passphrase: payload.privateKeyPassphrase,
        });
      } else await onSaveProfile(profile?.id || null, payload);
      close();
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  };
  const titleKey = { quick: "quickConnect", password: "enterPasswordFor", edit: "editHost", new: "addHost" } as const;
  return <Sheet locale={locale} title={t(locale, titleKey[form.kind])} onClose={close} busy={busy}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy}>
        {form.kind === "password" ? <div className="two-lines"><strong>{draft.name}</strong><small>{draft.username}@{draft.host}:{port}</small></div> : <>
          {saved && <label className="field">{t(locale, "hostName")}
            <input className="input" value={draft.name} placeholder={draft.host} onChange={e => patch({ name: e.target.value })}/>
          </label>}
          <div className="row">
            <label className="field grow">{t(locale, "hostAddress")}
              <input className="input" value={draft.host} autoCapitalize="none" autoCorrect="off" required onChange={e => patch({ host: e.target.value })}/>
            </label>
            <label className="field port">{t(locale, "port")}
              <input className="input" inputMode="numeric" required value={port} onChange={e => setPort(e.target.value)}/>
            </label>
          </div>
          <div className="row">
            <label className="field grow">{t(locale, "username")}
              <input className="input" value={draft.username} required autoCapitalize="off" autoCorrect="off" onChange={e => patch({ username: e.target.value })}/>
            </label>
            <label className="field grow">{t(locale, "authType")}
              <select className="input" value={draft.authType} onChange={e => patch({ authType: e.target.value as ProfilePayload["authType"] })}>
                <option value="password">{t(locale, "authPassword")}</option>
                <option value="privateKey">{t(locale, "authKey")}</option>
                {profile?.authType === "agent" && <option value="agent">{t(locale, "authAgent")}</option>}
              </select>
            </label>
          </div>
        </>}
        {draft.authType === "password" && <>
          <label className="field">{t(locale, "password")}
            <input className="input" type="password" value={draft.password || ""} autoComplete="off"
              placeholder={profile?.hasPassword && !draft.clearPassword ? t(locale, "passwordPlaceholderSaved") : ""}
              onChange={e => patch({ password: e.target.value, clearPassword: false })}/>
          </label>
          {saved && profile?.hasPassword && <label className="check-row">
            <input type="checkbox" checked={!!draft.clearPassword} onChange={e => patch({ clearPassword: e.target.checked, password: "" })}/>{t(locale, "clearSavedSecret")}
          </label>}
        </>}
        {draft.authType === "privateKey" && <>
          <label className="field">{t(locale, "privateKeyPem")}
            <textarea className="input mono" spellCheck={false} autoCapitalize="none" autoCorrect="off" value={draft.privateKeyContent || ""}
              placeholder={t(locale, profile?.hasPrivateKey && !draft.clearPrivateKey ? "privateKeySaved" : "privateKeyPlaceholder")}
              onChange={e => patch({ privateKeyContent: e.target.value, clearPrivateKey: false })}/>
          </label>
          <input type="file" hidden ref={fileInput} onChange={e => { void loadKey(e.target.files?.[0]); e.target.value = ""; }}/>
          <button type="button" className="btn" onClick={() => fileInput.current?.click()}><FileKey2 size={16} />{t(locale, "loadKeyFile")}</button>
          {profile?.hasPrivateKey && <label className="check-row"><input type="checkbox" checked={!!draft.clearPrivateKey}
            onChange={e => patch({ privateKeyContent: "", clearPrivateKey: e.target.checked })}/>{t(locale, "clearSavedKey")}</label>}
          <label className="field">{t(locale, "passphrase")}
            <input className="input" type="password" value={draft.privateKeyPassphrase || ""}
              placeholder={profile?.hasPassphrase && !draft.clearPassphrase ? t(locale, "passphrasePlaceholderSaved") : ""}
              onChange={e => patch({ privateKeyPassphrase: e.target.value, clearPassphrase: false })}/>
          </label>
          {profile?.hasPassphrase && <label className="check-row"><input type="checkbox" checked={!!draft.clearPassphrase}
            onChange={e => patch({ privateKeyPassphrase: "", clearPassphrase: e.target.checked })}/>{t(locale, "clearSavedPassphrase")}</label>}
        </>}
        {saved && <>
          <div className="row">
            <label className="field grow">{t(locale, "group")}<input className="input" value={draft.group || ""} onChange={e => patch({ group: e.target.value })}/></label>
            <label className="field grow">{t(locale, "proxyJump")}
              <select className="input" value={draft.proxyJumpId || ""} disabled={usedAsJumpHost && !draft.proxyJumpId}
                onChange={e => patch({ proxyJumpId: e.target.value })}>
                <option value="">{t(locale, "noJumpHost")}</option>
                {invalidJump && <option disabled value={draft.proxyJumpId}>{t(locale, "invalidJumpHost")}</option>}
                {jumpHosts.map(p => <option key={p.id} value={p.id}>{p.name} ({p.host})</option>)}
              </select>
            </label>
          </div>
          <div className="field">{t(locale, "envColor")}
            <div className="row-wrap">{colors.map(([color, label]) => <button key={color} type="button" className="pill" aria-pressed={(draft.color || "") === color}
              onClick={() => patch({ color })}><span className={`env-dot env-${color || "default"}`}/>{t(locale, label)}</button>)}</div>
          </div>
          <label className="check-row"><input type="checkbox" checked={draft.favorite} onChange={e => patch({ favorite: e.target.checked })}/>{t(locale, "favorite")}</label>
        </>}
      </fieldset>
      {error && <p role="alert" className="notice danger">{error}</p>}
      <footer className="sheet-actions">
        {saved && profile && <button type="button" className="icon-btn destructive" aria-label={t(locale, "delete")} disabled={busy} onClick={() => setDeleting(true)}><Trash2 size={19}/></button>}
        <button className="btn" type="button" disabled={busy} onClick={close}>{t(locale, "cancel")}</button>
        <button className="btn btn-primary" type="submit" disabled={busy}>{t(locale, saved ? "save" : busy ? "connecting" : "connectNow")}</button>
      </footer>
    </form>
    {deleting && profile && <ConfirmSheet title={t(locale, "confirmDeleteHost")} locale={locale} action={t(locale, "delete")}
      onClose={() => setDeleting(false)} onConfirm={async () => { await onDeleteProfile(profile.id); close(); }}>
      {profile.name} · {profile.username}@{profile.host}:{profile.port}
    </ConfirmSheet>}
  </Sheet>;
}
