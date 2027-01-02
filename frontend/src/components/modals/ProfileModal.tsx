import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { AlertTriangle, Copy, PlugZap, Plus, Save, Server, Trash2, X } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { handleTabKeyDown } from "../../utils/tabNavigation";
import { ConnectionFields, ConnectionInput } from "./ConnectionFields";
import { useConnectionDraft } from "./useConnectionDraft";
import { ConfirmDialog } from "./ConfirmDialog";
import { ModalShell, Label, ModalDismissButton } from "./ModalShell";
import { TerminalPreferencesFields } from "../SettingsPanel/TerminalPreferencesFields";
import { SessionLogFields } from "../SettingsPanel/SessionLogFields";
import { defaultSessionLog } from "../../utils/terminalSettings";
import { cliTrustDeadline, isCliTrustActive } from "../../utils/cliTrust";

// The post-connect textareas hold one entry per line, but the profile stores an
// array. Blank lines are dropped on the way into the array so a trailing newline
// never becomes an empty command; the backend trims and validates again.
function splitLines(value: string): string[] {
  return value.split("\n").filter((line) => line.trim() !== "");
}

const connectionFields: (keyof types.Profile)[] = [
  "host", "port", "username", "authType", "password", "privateKeyPath", "privateKeyPassphrase", "proxyJumpId", "forwardAgent",
];

const sections = ["profileSectionBasic", "profileSectionOptions", "profileSectionTerminal", "profileSectionTunnels", "profileSectionLogin"] as const;

function trustDuration(value: string, now: number): Partial<types.Profile> {
  if (value === "off") return { cliTrustUntil: undefined, cliTrustMode: undefined };
  if (value === "full-session") return { cliTrustUntil: undefined, cliTrustMode: value };
  const full = value === "full-1";
  const hours = full ? 1 : Number(value);
  if (!Number.isFinite(hours) || hours <= 0) return {};
  return { cliTrustUntil: new Date(now + hours * 60 * 60 * 1000).toISOString(), cliTrustMode: full ? "full" : undefined };
}

type ProfileModalProps = {
  standalone?: boolean;
  notice?: React.ReactNode;
  profile: types.Profile;
  profiles: types.Profile[];
  language: string;
  terminalDefaults?: types.TerminalSettings;
  sessionLogDefaults?: types.SessionLogSettings;
  onClose: () => void;
  onSave: (profile: types.Profile) => void | Promise<void>;
  onTestConnection?: (profile: types.Profile, signal: AbortSignal) => Promise<void>;
  onPickKey: () => Promise<string>;
  onDelete: (id: string) => void;
  onDuplicate: (id: string) => void | Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
};

export function ProfileModal(props: ProfileModalProps) {
  const lang = props.language;
  const [section, setSection] = useState<typeof sections[number]>("profileSectionBasic");
  const id = useId();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"save" | "duplicate" | null>(null);
  const busy = pending !== null;
  const mutatingRef = useRef(false);
  const testController = useRef<AbortController | null>(null);
  const [testState, setTestState] = useState<"idle" | "testing" | "success" | "failure">("idle");
  const [testError, setTestError] = useState("");
  useEffect(() => () => testController.current?.abort(), []);
  const resetTest = () => {
    testController.current?.abort();
    testController.current = null;
    setTestState("idle");
    setTestError("");
  };
  const [now, setNow] = useState(Date.now);
  // The two multi-line fields keep their raw text here. Deriving the textarea
  // value from the stored array instead would filter blank lines on every
  // keystroke, so pressing Enter would re-render the same string and the user
  // could never start a new line.
  const [envText, setEnvText] = useState((props.profile.environment || []).join("\n"));
  const [loginText, setLoginText] = useState((props.profile.loginCommands || []).join("\n"));
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const form = useConnectionDraft(props.profile, lang, patch => {
    if (connectionFields.some(field => field in patch)) resetTest();
    setError("");
  });
  const { draft, update } = form;
  const groups = useMemo(() => Array.from(new Set(props.profiles.map(p => p.group).filter(Boolean))), [props.profiles]);
  // The modal closes on Esc and on a backdrop click as well as the X, so the
  // guard lives in one handler that all three routes call.
  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(new types.Profile(props.profile)),
    [draft, props.profile],
  );
  const onDirtyChangeRef = useRef(props.onDirtyChange);
  onDirtyChangeRef.current = props.onDirtyChange;
  useEffect(() => {
    onDirtyChangeRef.current?.(dirty);
  }, [dirty]);
  useEffect(() => () => onDirtyChangeRef.current?.(false), []);
  const { onClose } = props;
  const requestClose = useCallback(() => {
    if (mutatingRef.current) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [dirty, onClose]);
  const sessionTrust = draft.cliTrustMode === "full-session";
  const timedTrust = !sessionTrust && isCliTrustActive(draft, now);
  useEffect(() => {
    if (!timedTrust) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [timedTrust]);
  const usedAsJumpHost = (props.profiles || []).some((profile) => profile.id !== draft.id && profile.proxyJumpId === draft.id);

  const addTunnel = () => {
    const rule = types.TunnelRule.createFrom({
      id: crypto.randomUUID(),
      type: "local",
      local: "127.0.0.1:0",
      remote: "127.0.0.1:0",
      bindHost: "",
    });
    update({ tunnels: [...(draft.tunnels || []), rule] });
  };

  const updateTunnel = (idx: number, patch: Partial<types.TunnelRule>) => {
    const list = [...(draft.tunnels || [])];
    list[idx] = types.TunnelRule.createFrom({ ...list[idx], ...patch });
    update({ tunnels: list });
  };

  const removeTunnel = (idx: number) => {
    const list = [...(draft.tunnels || [])];
    list.splice(idx, 1);
    update({ tunnels: list });
  };

  const testConnection = async () => {
    if (!props.onTestConnection || testController.current || mutatingRef.current) return;
    setError("");
    const { invalid, profile } = form.validate("test");
    if (invalid) {
      setSection("profileSectionBasic");
      resetTest();
      return;
    }
    const controller = new AbortController();
    testController.current = controller;
    setTestState("testing");
    setTestError("");
    try {
      await props.onTestConnection(profile, controller.signal);
      if (!controller.signal.aborted) setTestState("success");
    } catch (err) {
      if (!controller.signal.aborted) {
        setTestState("failure");
        setTestError(t(lang, "profileTestFailed", { error: err instanceof Error ? err.message : String(err) }));
      }
    } finally {
      if (testController.current === controller) testController.current = null;
    }
  };

  const runMutation = async (kind: "save" | "duplicate", run: () => void | Promise<void>) => {
    if (mutatingRef.current || testController.current) return;
    mutatingRef.current = true;
    setPending(kind);
    setError("");
    try {
      await run();
    } catch (err) {
      setError(String(err));
    } finally {
      mutatingRef.current = false;
      setPending(null);
    }
  };

  const handleSave = () => {
    if (mutatingRef.current || testController.current) return;
    setError("");
    if (testState === "failure") resetTest();
    const { invalid, profile } = form.validate("save", props.profiles);
    if (invalid) {
      setSection(invalid === "cliAlias" ? "profileSectionOptions" : "profileSectionBasic");
      return;
    }
    void runMutation("save", () => props.onSave(new types.Profile({
      ...profile,
      host: profile.host.trim(),
      username: profile.username.trim(),
      password: profile.authType === "password" ? profile.password : "",
      privateKeyPassphrase: profile.authType === "privateKey" ? profile.privateKeyPassphrase : "",
    })));
  };

  const { body } = form;
  const title = t(lang, draft.id ? "editServer" : "newServer");
  const keepSecret = Boolean(props.profile.rememberPassword && draft.rememberPassword && props.profile.authType === draft.authType);
  const connectionName = draft.host.trim() && draft.username.trim() ? draft.username.trim() + "@" + draft.host.trim() : "user@host";
  const testing = testState === "testing";
  return (
    <ModalShell className="server-form profile-form" standalone={props.standalone} onClose={requestClose} onSaveShortcut={handleSave} animateClose={!dirty && !busy} ariaLabel={title}>
      <div className="profile-modal-header">
        <div className="profile-modal-heading">
          <span className="dialog-header-icon"><Server size={16} /></span>
          <h2 className="profile-modal-title">{title}</h2>
          {dirty && <small>{t(lang, "unsavedChangesHint")}</small>}
        </div>
        <span className="connection-required">{t(lang, "profileRequired")}</span>
        {!props.standalone && <ModalDismissButton className="icon-btn compact-icon" disabled={busy} aria-label={t(lang, "close")}><X size={14} /></ModalDismissButton>}
      </div>
      <div className="connection-tabs" role="tablist" aria-label={title} onKeyDown={handleTabKeyDown}>
        {sections.map(key => <button type="button" key={key} role="tab" aria-selected={section === key}
          tabIndex={section === key ? 0 : -1} id={id + key} aria-controls={id + "panel"}
          onClick={() => setSection(key)}>{t(lang, key)}</button>)}
      </div>
      <div className="connection-scroll" ref={body} key={section} role="tabpanel" id={id + "panel"} aria-labelledby={id + section}>
        <fieldset className="connection-content" disabled={busy}>
          {section === "profileSectionBasic" && <>
            <ConnectionFields form={form} language={lang} keepSecret={keepSecret} onPickKey={props.onPickKey} onError={setError} />
            {draft.authType !== "agent" && <label className="check">
              <input type="checkbox" checked={!!draft.rememberPassword} onChange={e => update({ rememberPassword: e.target.checked })} />
              {t(lang, draft.authType === "password" ? "savePassword" : "profileSavePassphrase")}
            </label>}
            <div className="connection-pair connection-section">
              <Label text={t(lang, "name")}><input className="input compact-input" value={draft.name} onChange={e => update({ name: e.target.value })}
                placeholder={t(lang, "profileNameHint", { name: connectionName })} /></Label>
              <Label text={t(lang, "group")}><input className="input compact-input" value={draft.group} list={id + "groups"} onChange={e => update({ group: e.target.value })} /></Label>
              <datalist id={id + "groups"}>{groups.map(group => <option key={group} value={group} />)}</datalist>
              <Label text={t(lang, "proxyJump")}><select
                className="input compact-input"
                value={draft.proxyJumpId || ""}
                disabled={usedAsJumpHost && !draft.proxyJumpId}
                title={usedAsJumpHost ? t(lang, "proxyJumpOneHopHint") : undefined}
                onChange={(e) => update({ proxyJumpId: e.target.value })}
              ><option value="">— {t(lang, "none")} —</option>{(!usedAsJumpHost ? (props.profiles || []) : []).filter((p) => p.id !== draft.id && !p.proxyJumpId).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.host})</option>)}</select></Label>
              <Label text={t(lang, "serverOs")}>
                <select
                  className="input compact-input"
                  value={(draft.tags || []).find((t) => t.toLowerCase().startsWith("os:"))?.slice(3)?.toLowerCase() || ""}
                  onChange={(e) => {
                    const val = e.target.value;
                    const otherTags = (draft.tags || []).filter((t) => !t.toLowerCase().startsWith("os:"));
                    update({ tags: val ? [...otherTags, `os:${val}`] : otherTags });
                  }}
                >
                  <option value="">{t(lang, "osAuto")}</option>
                  <option value="ubuntu">Ubuntu</option>
                  <option value="debian">Debian</option>
                  <option value="centos">CentOS</option>
                  <option value="redhat">Red Hat / Fedora</option>
                  <option value="rocky">Rocky / AlmaLinux</option>
                  <option value="alpine">Alpine Linux</option>
                  <option value="arch">Arch Linux</option>
                  <option value="windows">Windows Server</option>
                  <option value="macos">macOS</option>
                  <option value="docker">Docker</option>
                  <option value="freebsd">FreeBSD</option>
                  <option value="linux">Generic Linux</option>
                </select>
              </Label>
            </div>
            <div className="connection-checks">
              <label className="check"><input type="checkbox" checked={!!draft.favorite} onChange={e => update({ favorite: e.target.checked })} />{t(lang, "favorite")}</label>
              <label className="check"><input type="checkbox" checked={!!draft.autoReconnect} onChange={e => update({ autoReconnect: e.target.checked })} />{t(lang, "autoReconnect")}</label>
            </div>
            <div className="connection-colors"><span>{t(lang, "profileEnvColor")}</span>
              <div className="env-color-picker" role="radiogroup" aria-label={t(lang, "profileEnvColor")}>
                {([
                  ["", "envColorNone"],
                  ["red", "envColorRed"],
                  ["amber", "envColorAmber"],
                  ["blue", "envColorBlue"],
                  ["green", "envColorGreen"],
                  ["purple", "envColorPurple"],
                ] as const).map(([value, labelKey]) => {
                  const selected = (draft.color || "") === value;
                  return (
                    <button
                      key={value || "none"}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={clsx("env-color-swatch", value ? `env-swatch-${value}` : "env-swatch-none", selected && "env-color-swatch-active")}
                      title={t(lang, labelKey)}
                      aria-label={t(lang, labelKey)}
                      onClick={() => update({ color: value })}
                    />
                  );
                })}
              </div>
            </div>
          </>}
          {section === "profileSectionOptions" && <>
            <Label text={t(lang, "description")}><textarea className="input compact-input min-h-[56px]" value={draft.description} onChange={(e) => update({ description: e.target.value })} placeholder={t(lang, "optionalNotes")} /></Label>
            <label className="profile-checkbox-row">
              <input type="checkbox" checked={Boolean(draft.forwardAgent)} onChange={(e) => update({ forwardAgent: e.target.checked })} />
              <span>{t(lang, "profileForwardAgent")}</span>
              <small>{t(lang, "profileForwardAgentHint")}</small>
            </label>
            <label className="check connection-section"><input type="checkbox" checked={!!draft.cliEnabled}
              onChange={e => update({ cliEnabled: e.target.checked, ...(!e.target.checked ? { cliTrustUntil: undefined, cliTrustMode: undefined } : {}) })} />
              {t(lang, "cliServerAccess")}
            </label>
            {draft.cliEnabled && <ConnectionInput label={t(lang, "cliServerAlias")} required value={draft.cliAlias || ""}
              onChange={e => update({ cliAlias: e.target.value })} placeholder={draft.name || "prod-web"} error={form.errors.cliAlias} />}
            {draft.cliEnabled && (
              <div className="profile-cli-trust">
                <div className="profile-cli-trust-heading"><AlertTriangle size={13} /> {t(lang, "cliTrustTitle")}</div>
                <select className="input compact-input" aria-label={t(lang, "cliTrustTitle")} value={sessionTrust ? "full-session" : timedTrust ? "active" : "off"}
                  onChange={(event) => {
                    const selectedAt = Date.now();
                    setNow(selectedAt);
                    update(trustDuration(event.target.value, selectedAt));
                  }}>
                  {timedTrust && <option value="active" hidden disabled>{t(lang, draft.cliTrustMode === "full" ? "cliFullTrustActiveUntil" : "cliTrustActiveUntil", { time: new Date(cliTrustDeadline(draft)).toLocaleString() })}</option>}
                  <option value="off">{t(lang, "cliTrustOff")}</option>
                  <option value="1">{t(lang, "cliTrustOneHour")}</option>
                  <option value="12">{t(lang, "cliTrustTwelveHours")}</option>
                  <option value="full-1">{t(lang, "cliFullTrustOneHour")}</option>
                  <option value="full-session">{t(lang, "cliFullTrustSession")}</option>
                </select>
                <div className="profile-cli-trust-hint">{t(lang, sessionTrust || draft.cliTrustMode === "full" ? "cliFullTrustHint" : "cliTrustHint")}</div>
              </div>
            )}
            <Label text={t(lang, "cliModeLabel")}>
              <select
                className="input compact-input"
                aria-label={t(lang, "cliModeLabel")}
                value={draft.cliMode || "posix"}
                onChange={(e) => update({ cliMode: e.target.value === "raw-cli" ? "raw-cli" : "" })}
              >
                <option value="posix">{t(lang, "cliModePosix")}</option>
                <option value="raw-cli">{t(lang, "cliModeRawCli")}</option>
              </select>
            </Label>
          </>}
          {section === "profileSectionTerminal" && <>
            {props.terminalDefaults && <div className="workbench-fields">
              <label className="check"><input type="checkbox" checked={!!draft.terminal} onChange={(e) => update({ terminal: e.target.checked ? new types.TerminalSettings(props.terminalDefaults) : undefined })} />{t(lang, "useProfileTerminal")}</label>
              {draft.terminal && <TerminalPreferencesFields value={draft.terminal} onChange={(terminal) => update({ terminal })} language={lang} />}
            </div>}
            <div className="workbench-fields">
              <label className="check"><input type="checkbox" checked={!!draft.sessionLog} onChange={(e) => update({ sessionLog: e.target.checked ? { ...(props.sessionLogDefaults || defaultSessionLog) } : undefined })} />{t(lang, "useProfileLogging")}</label>
              {draft.sessionLog && <SessionLogFields value={draft.sessionLog} onChange={(sessionLog) => update({ sessionLog })} locale={lang} />}
            </div>
          </>}
          {section === "profileSectionTunnels" && <>
            <div className="profile-modal-tunnel-header">
              <h3>{t(lang, "tunnelRules")}</h3>
              <button type="button" className="btn-secondary" onClick={addTunnel}><Plus size={14} />{t(lang, "addTunnel")}</button>
            </div>
            {!draft.tunnels?.length && <p className="connection-hint">{t(lang, "noTunnels")}</p>}
            {(draft.tunnels || []).map((rule, idx) => (
              <div key={rule.id || idx} className="profile-modal-tunnel-row">
                <Label text={t(lang, "tunnelType")}>
                  <select className="input compact-input" value={rule.type} onChange={e => updateTunnel(idx, { type: e.target.value })}>
                    <option value="local">{t(lang, "tunnelLocal")}</option>
                    <option value="remote">{t(lang, "tunnelRemote")}</option>
                    <option value="dynamic">{t(lang, "tunnelDynamic")}</option>
                  </select>
                </Label>
                <Label text={t(lang, "tunnelBindHost")}><input className="input compact-input font-mono" value={rule.bindHost || ""} placeholder="0.0.0.0" onChange={e => updateTunnel(idx, { bindHost: e.target.value })} /></Label>
                <button type="button" className="icon-btn" onClick={() => removeTunnel(idx)} title={t(lang, "removeTunnel")} aria-label={t(lang, "removeTunnel")}><Trash2 size={14} /></button>
                <Label text={t(lang, "profileLocalAddress")}><input className="input compact-input font-mono" value={rule.local} placeholder="127.0.0.1:8080" onChange={e => updateTunnel(idx, { local: e.target.value })} /></Label>
                <Label text={t(lang, "profileRemoteAddress")}><input className="input compact-input font-mono" value={rule.remote} placeholder="127.0.0.1:80" onChange={e => updateTunnel(idx, { remote: e.target.value })} /></Label>
              </div>
            ))}
          </>}
          {section === "profileSectionLogin" && <>
            <Label text={t(lang, "startDirectory")}>
              <input className="input compact-input font-mono" value={draft.startDirectory || ""} placeholder="/srv/app" onChange={(e) => update({ startDirectory: e.target.value })} />
            </Label>
            <div className="connection-hint">{t(lang, "postConnectHint")}</div>
            <Label text={t(lang, "envVars")}>
              {/* One KEY=VALUE per line. A textarea rather than a row editor because
                  these are usually pasted in from an existing shell profile. */}
              <textarea
                className="input compact-input min-h-[56px] font-mono"
                value={envText}
                placeholder="NODE_ENV=production"
                onChange={(e) => { setEnvText(e.target.value); update({ environment: splitLines(e.target.value) }); }}
              />
            </Label>
            <div className="connection-hint">{t(lang, "envVarsHint")}</div>
            <Label text={t(lang, "loginCommands")}>
              <textarea
                className="input compact-input min-h-[56px] font-mono"
                value={loginText}
                placeholder="tmux attach || tmux new"
                onChange={(e) => { setLoginText(e.target.value); update({ loginCommands: splitLines(e.target.value) }); }}
              />
            </Label>
            <div className="connection-hint">{t(lang, "loginCommandsHint")}</div>
          </>}
        </fieldset>
      </div>
      {props.notice}
      {error && <div className="profile-modal-error" role="alert">{error}</div>}
      {props.onTestConnection && <div className="profile-connection-test" role="status" data-state={testState}>
        {testing ? t(lang, "profileTestPending") : testState === "success" ? t(lang, "profileTestSuccess") : testState === "failure" ? testError : ""}
      </div>}
      <div className="profile-modal-footer">
        <div className="connection-actions">
          {props.onTestConnection && <>
            <button type="button" className="btn-secondary" disabled={busy || testing} onClick={testConnection}>
              <PlugZap size={14} /> {t(lang, "profileTestConnection")}
            </button>
            {testing && <button type="button" className="btn-secondary" onClick={resetTest}>{t(lang, "cancel")}</button>}
          </>}
          {draft.id && <>
            <button className="btn-danger" disabled={busy} onClick={() => props.onDelete(draft.id)}><Trash2 size={13} /> {t(lang, "delete")}</button>
            <button className="btn-secondary" disabled={busy} onClick={() => void runMutation("duplicate", () => props.onDuplicate(draft.id))}>
              <Copy size={13} /> {t(lang, pending === "duplicate" ? "loading" : "duplicate")}
            </button>
          </>}
        </div>
        <button className="btn-primary" disabled={busy || testing} onClick={handleSave} title="Ctrl+S">
          <Save size={13} /> {t(lang, pending === "save" ? "saving" : draft.id && dirty ? "saveChanges" : "save")}
        </button>
      </div>
      {confirmDiscard && (
        <ConfirmDialog
          locale={lang}
          title={t(lang, "discardEdits")}
          body={t(lang, "unsavedChangesHint")}
          confirmText={t(lang, "discardNoSave")}
          onClose={() => setConfirmDiscard(false)}
          onConfirm={() => { setConfirmDiscard(false); props.onClose(); }}
        />
      )}
    </ModalShell>
  );
}
