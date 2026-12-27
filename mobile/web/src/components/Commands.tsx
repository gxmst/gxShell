import { useState } from "react";
import { Pencil, Play, Plus, Trash2, Zap } from "lucide-react";
import { api, matchesProfile, sessionAddress, sessionKey, type CommandTarget, type CommandTemplate, type Profile, type SessionInfo } from "../api";
import { extractCommandVars, isDestructiveCommand, substituteCommandVars } from "../commandVars";
import { t, type Locale } from "../i18n";
import { ConfirmSheet, errorText, Sheet, type Notify } from "./UI";

type Props = {
  session: SessionInfo;
  profile?: Profile;
  commands: CommandTemplate[];
  locale: Locale;
  notify: Notify;
  onRun: (command: string, target: CommandTarget) => Promise<void>;
  onCommandsChanged?: () => Promise<void>;
};

export function Commands(props: Props) {
  const { commands, onCommandsChanged, locale, notify } = props;
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<CommandTemplate>();
  const [edit, setEdit] = useState<Partial<CommandTemplate>>();
  const categories = Array.from(new Set(commands.map(c => c.category).filter(Boolean)));
  const category = categories.includes(filter) ? filter : "";
  const items = category ? commands.filter(c => c.category === category) : commands;

  return <>
    {onCommandsChanged && <div className="row">
      <h2 className="grow">{t(locale, "quickCommands")}</h2>
      <button className="btn compact" onClick={() => setEdit({ category })}><Plus size={16} />{t(locale, "addCommand")}</button>
    </div>}
    {!!categories.length && <div className="pill-bar">
      {["", ...categories].map(name => <button className="pill" key={name} aria-pressed={category === name}
        onClick={() => setFilter(name)}>{name || t(locale, "allCategories")}</button>)}
    </div>}
    {!items.length ? <div className="empty-state"><Zap size={26} />{t(locale, "noCommands")}</div> :
      <div className="list" key={category}>
        {items.map(item => <div className="list-row" key={item.id}>
          <button className="row grow" onClick={() => setSelected(item)}>
            <Play size={16} className="accent" />
            <span className="two-lines grow"><strong>{item.name}</strong><small className="mono">{item.command}</small></span>
          </button>
          {onCommandsChanged && <button className="icon-btn muted" aria-label={t(locale, "editCommand") + " " + item.name}
            onClick={() => setEdit(item)}><Pencil size={17} /></button>}
        </div>)}
      </div>}
    {selected && <RunSheet {...props} item={selected} close={() => setSelected(undefined)} />}
    {edit && onCommandsChanged && <EditSheet initial={edit} locale={locale} close={() => setEdit(undefined)}
      onDone={async deleted => {
        await onCommandsChanged();
        setEdit(undefined);
        notify(t(locale, deleted ? "deleted" : "saved"), "ok");
      }} />}
  </>;
}

function RunSheet({ item, session, profile, locale, onRun, close }: Props & { item: CommandTemplate; close: () => void }) {
  const current = profile && matchesProfile(session, profile) ? profile : undefined;
  const production = (current ? current.color : session.color)?.toLowerCase() === "red";
  const [preview] = useState(() => ({
    session,
    context: {
      name: session.name, host: session.host || current?.host, user: session.username || current?.username,
      port: session.port || current?.port || (session.host ? 22 : undefined),
    },
    target: { endpointId: session.endpointId, generation: session.generation, profileEndpointId: profile?.endpointId || "", production },
  }));
  const stale = session.state !== "connected" || sessionKey(session) !== sessionKey(preview.session)
    || (profile?.endpointId || "") !== preview.target.profileEndpointId || production !== preview.target.production;
  const address = sessionAddress(preview.session);
  const context = preview.context;
  const fields = extractCommandVars(item.command, context);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map(v => [v.name, v.defaultValue])));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const command = substituteCommandVars(item.command, values, context);
  const risky = preview.target.production && isDestructiveCommand(command);
  const run = async () => {
    if (busy || stale) return;
    setBusy(true);
    try {
      await onRun(command, preview.target);
      close();
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  };
  return <Sheet title={risky ? t(locale, "prodWarnTitle") : item.name} locale={locale} onClose={close} busy={busy}>
    <p className="path">{[t(locale, "target"), preview.session.name, address].filter(Boolean).join(" · ")}</p>
    {!!fields.length && <fieldset disabled={busy}>
      {fields.map(field => <label key={field.name} className="field">{field.name}
        <input className="input" autoCorrect="off" autoCapitalize="none" value={values[field.name] ?? ""}
          onChange={e => setValues({ ...values, [field.name]: e.target.value })} />
      </label>)}
    </fieldset>}
    {risky && <p className="notice danger">{t(locale, "prodWarnDesc")}</p>}
    <pre className="code-preview">{command}</pre>
    {(stale || error) && <p className="notice danger" role="alert">{stale ? t(locale, "commandTargetChanged") : error}</p>}
    <footer className="sheet-actions">
      <button className="btn" disabled={busy} onClick={close}>{t(locale, "cancel")}</button>
      <button className={risky ? "btn btn-danger" : "btn btn-primary"} onClick={run}
        disabled={busy || stale || fields.some(f => !values[f.name]?.trim() && !f.defaultValue)}>
        <Play size={15} />{t(locale, "runCommand")}
      </button>
    </footer>
  </Sheet>;
}

function EditSheet({ initial, locale, close, onDone }: {
  initial: Partial<CommandTemplate>;
  locale: Locale;
  close: () => void;
  onDone: (deleted: boolean) => Promise<void>;
}) {
  const [draft, setDraft] = useState(initial);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.saveCommand(draft);
      await onDone(false);
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  };
  return <Sheet title={t(locale, initial.id ? "editCommand" : "addCommand")} locale={locale} onClose={close} busy={busy}>
    <fieldset disabled={busy}>
      <label className="field">{t(locale, "commandName")}
        <input className="input" value={draft.name || ""} onChange={e => setDraft({ ...draft, name: e.target.value })} />
      </label>
      <label className="field">{t(locale, "commandCategory")}
        <input className="input" value={draft.category || ""} onChange={e => setDraft({ ...draft, category: e.target.value })} />
      </label>
      <label className="field">{t(locale, "commandBody")}
        <textarea className="input mono" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={draft.command || ""}
          onChange={e => setDraft({ ...draft, command: e.target.value })} />
      </label>
    </fieldset>
    {error && <p role="alert" className="notice danger">{error}</p>}
    <footer className="sheet-actions">
      {initial.id && <button className="icon-btn destructive" aria-label={t(locale, "delete")} disabled={busy} onClick={() => setDeleting(true)}><Trash2 size={18} /></button>}
      <button className="btn" disabled={busy} onClick={close}>{t(locale, "cancel")}</button>
      <button className="btn btn-primary" disabled={busy || !draft.name?.trim() || !draft.command?.trim()} onClick={save}>{t(locale, "save")}</button>
    </footer>
    {deleting && <ConfirmSheet title={t(locale, "deleteCommand")} locale={locale} action={t(locale, "delete")}
      onClose={() => setDeleting(false)} onConfirm={async () => { await api.deleteCommand(initial.id!); await onDone(true); }}>
      {initial.name}
    </ConfirmSheet>}
  </Sheet>;
}
