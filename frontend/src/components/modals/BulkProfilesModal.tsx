import { memo, useCallback, useId, useMemo, useRef, useState } from "react";
import { ListChecks, Save, X } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { ModalShell, ModalDismissButton } from "./ModalShell";
import { ConfirmDialog } from "./ConfirmDialog";
import { isImeComposing } from "../../utils/ime";
import { useListNavigation } from "../../utils/tabNavigation";
import { filterProfiles, parsePort } from "../../utils/connectionAddress";

const changes = { group: "bulkChangeGroup", username: "bulkChangeUsername", port: "bulkChangePort" } as const;
type Field = keyof typeof changes;

const BulkProfileRow = memo(function BulkProfileRow({ profile, busy, checked, tabbable, onFocus, onSelect }: {
  profile: types.Profile;
  busy: boolean;
  checked: boolean;
  tabbable: boolean;
  onFocus: (profile: types.Profile) => void;
  onSelect: (rows: types.Profile[], checked: boolean) => void;
}) {
  const name = profile.name || profile.host;
  const address = (profile.group ? profile.group + " / " : "") + profile.username + "@" + profile.host + ":" + profile.port;
  return <label className="bulk-profile-row">
    <input type="checkbox" checked={checked} disabled={busy} tabIndex={tabbable ? 0 : -1}
      onFocus={() => onFocus(profile)} onChange={event => onSelect([profile], event.target.checked)} />
    <span><strong title={name}>{name}</strong><small title={address}>{address}</small></span>
  </label>;
});

export function BulkProfilesModal({ profiles, language, onClose, onSave, standalone, notice }: {
  standalone?: boolean;
  notice?: React.ReactNode;
  profiles: types.Profile[];
  language: string;
  onClose: () => void;
  onSave: (ids: string[], patch: types.ProfileBatchPatch) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [patch, setPatch] = useState<types.ProfileBatchPatch>({ inheritTerminal: false });
  const [portText, setPortText] = useState("22");
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const filter = useRef<HTMLInputElement>(null);
  const invalidId = useId();
  const fields = useRef<HTMLFieldSetElement>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [discard, setDiscard] = useState(false);
  const filtered = useMemo(() => filterProfiles(profiles, query), [profiles, query]);
  const navigation = useListNavigation(filtered);
  const targets = useMemo(() => profiles.filter(p => selected.has(p.id)).map(p => p.id), [profiles, selected]);
  const count = targets.length;
  const visibleSelected = useMemo(() => filtered.filter(p => selected.has(p.id)).length, [filtered, selected]);
  const hiddenSelected = count - visibleSelected;
  const allSelected = filtered.length > 0 && visibleSelected === filtered.length;
  const errors: Partial<Record<Field, string>> = {};
  if (patch.username !== undefined && !patch.username.trim()) errors.username = t(language, "usernameRequired");
  if (patch.port === 0) errors.port = t(language, "portRange");
  const changed = Object.keys(patch).some(key => key !== "inheritTerminal" || patch.inheritTerminal);
  const select = useCallback((rows: types.Profile[], checked: boolean) => {
    setSelected(previous => {
      const next = new Set(previous);
      for (const row of rows) {
        if (checked) next.add(row.id);
        else next.delete(row.id);
      }
      return next;
    });
    setError("");
  }, []);
  const toggle = (key: Field, checked: boolean) => {
    const next = { ...patch };
    if (!checked) delete next[key];
    else if (key === "port") { setPortText("22"); next.port = 22; }
    else next[key] = "";
    setPatch(next);
    setSubmitted(false);
  };
  const close = () => {
    if (saving.current) return;
    if (changed) setDiscard(true);
    else onClose();
  };
  const save = async () => {
    if (saving.current || !count || count > 500 || !changed) return;
    setError("");
    setSubmitted(true);
    const invalid = Object.keys(errors)[0];
    if (invalid) {
      fields.current?.querySelector<HTMLInputElement>('input[name="' + invalid + '"]')?.focus();
      return;
    }
    saving.current = true;
    setBusy(true);
    try {
      await onSave(targets, patch);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const clearFilter = () => {
    setQuery("");
    filter.current?.focus();
  };
  const hint = !count ? t(language, "bulkSelectHint") : !changed ? t(language, "bulkChooseFields") : t(language, "bulkApplyTo", { count: String(count) });
  return <ModalShell className="server-form bulk-profile-form" standalone={standalone} animateClose={!changed && !busy} onClose={close} onSaveShortcut={save} ariaLabel={t(language, "bulkEditServers")}>
    <div className="profile-modal-header">
      <div className="profile-modal-heading">
        <span className="dialog-header-icon"><ListChecks size={16} /></span>
        <h2 className="profile-modal-title">{t(language, "bulkEditServers")}</h2>
      </div>
      <span className="connection-required">{t(language, "profileRequired")}</span>
      {!standalone && <ModalDismissButton className="icon-btn compact-icon" disabled={busy} title={t(language, "close")}><X size={14} /></ModalDismissButton>}
    </div>
    <div className="connection-scroll">
      <div className="connection-input">
        <input ref={filter} className="input compact-input" aria-label={t(language, "bulkFilterServers")} placeholder={t(language, "bulkFilterServers")}
          value={query} onChange={event => setQuery(event.target.value)} onKeyDownCapture={event => {
            if (event.key !== "Escape" || isImeComposing(event) || !query) return;
            event.preventDefault();
            event.stopPropagation();
            clearFilter();
          }} />
        {query && <button className="icon-btn connection-eye" type="button" onClick={clearFilter} aria-label={t(language, "clearFilter")}><X size={14} /></button>}
      </div>
      <div className="bulk-selection">
        <label className="check"><input type="checkbox" checked={allSelected} disabled={busy || !filtered.length}
          ref={el => { if (el) el.indeterminate = !allSelected && visibleSelected > 0; }}
          onChange={e => select(filtered, e.target.checked)} />{t(language, "bulkSelectFiltered")}</label>
        <span className="bulk-count" role="status">{t(language, "bulkSelectedCount", { count: String(count) })}</span>
        {hiddenSelected > 0 && <button type="button" className="bulk-hidden" title={t(language, "clearFilter")} onClick={clearFilter}>
          {t(language, "bulkHiddenSelected", { count: String(hiddenSelected) })}
        </button>}
        {count > 0 && <button type="button" disabled={busy} onClick={() => select(profiles, false)}>{t(language, "bulkClearSelection")}</button>}
      </div>
      <div className="bulk-profile-list" {...navigation.listProps}>
        {filtered.map(profile => <BulkProfileRow key={profile.id} profile={profile} checked={selected.has(profile.id)} busy={busy}
          tabbable={profile === navigation.tabStop} onFocus={navigation.setFocused} onSelect={select} />)}
        {!filtered.length && <div className="panel-empty">{t(language, "bulkNoMatchingServers")}</div>}
      </div>
      <fieldset ref={fields} className="workbench-fields" disabled={busy} onChange={() => setError("")}>
        {(Object.keys(changes) as Field[]).map(key => {
          const enabled = patch[key] !== undefined;
          const message = submitted && errors[key];
          return <div key={key} className="bulk-field">
            <label className="check"><input type="checkbox" checked={enabled} onChange={e => toggle(key, e.target.checked)} />{t(language, changes[key])}</label>
            <input className="input compact-input" disabled={!enabled} aria-label={t(language, key)} required={enabled && key !== "group"}
              inputMode={key === "port" ? "numeric" : "text"} maxLength={256} aria-invalid={message ? true : undefined}
              aria-describedby={message ? invalidId + key : undefined}
              placeholder={enabled && key === "group" ? t(language, "bulkClearGroup") : undefined}
              value={enabled && key === "port" ? portText : patch[key] ?? ""}
              name={key}
              onChange={e => {
                const value = e.target.value;
                if (key === "port") setPortText(value);
                setPatch({ ...patch, [key]: key === "port" ? parsePort(value) : value });
              }} />
            {message && <span className="connection-field-error" id={invalidId + key} role="alert">{message}</span>}
          </div>;
        })}
        {(["autoReconnect", "favorite"] as const).map(key => <label key={key} className="bulk-field">
          <span>{t(language, key)}</span>
          <select className="input compact-input" value={patch[key] === undefined ? "unchanged" : String(patch[key])} onChange={e => {
            const next = { ...patch };
            if (e.target.value === "unchanged") delete next[key];
            else next[key] = e.target.value === "true";
            setPatch(next);
          }}>
            <option value="unchanged">{t(language, "bulkUnchanged")}</option>
            <option value="true">{t(language, "bulkOn")}</option>
            <option value="false">{t(language, "bulkOff")}</option>
          </select>
        </label>)}
        <label className="check"><input type="checkbox" checked={patch.inheritTerminal} onChange={e => setPatch({ ...patch, inheritTerminal: e.target.checked })} />{t(language, "bulkRestoreGlobalTerminal")}</label>
      </fieldset>
    </div>
    {notice}
    {error && <div className="profile-modal-error" role="alert">{error}</div>}
    <div className="profile-modal-footer">
      {count > 500 ? <span className="connection-field-error" role="alert">{t(language, "bulkLimit")}</span> : <span className="text-xs text-muted">{hint}</span>}
      <button className="btn-primary" title="Ctrl+S" disabled={busy || !count || !changed || count > 500} onClick={save}><Save size={14} />{busy ? t(language, "saving") : t(language, "saveChanges")}</button>
    </div>
    {discard && <ConfirmDialog locale={language} title={t(language, "bulkDiscardTitle")} body={t(language, "bulkDiscardBody")} confirmText={t(language, "discardNoSave")} onClose={() => setDiscard(false)} onConfirm={onClose} />}
  </ModalShell>;
}
