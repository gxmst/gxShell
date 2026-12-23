import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { AlertTriangle, Copy, MoreHorizontal, PlugZap, Plus, Save, Server, Trash2, X } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { ConfirmDialog } from "./ConfirmDialog";
import { ModalShell, Label, ModalDismissButton } from "./ModalShell";
import { TerminalPreferencesFields } from "../SettingsPanel/TerminalPreferencesFields";
import { SessionLogFields } from "../SettingsPanel/SessionLogFields";
import { defaultSessionLog } from "../../utils/terminalSettings";

// The post-connect textareas hold one entry per line, but the profile stores an
// array. Blank lines are dropped on the way into the array so a trailing newline
// never becomes an empty command; the backend trims and validates again.
function splitLines(value: string): string[] {
  return value.split("\n").filter((line) => line.trim() !== "");
}

const connectionFields: (keyof types.Profile)[] = [
  "host", "port", "username", "authType", "password", "privateKeyPath", "privateKeyPassphrase", "proxyJumpId", "forwardAgent",
];

function endpointError(profile: types.Profile, lang: string) {
  if (!profile.host.trim()) return t(lang, "hostRequired");
  if (!profile.username.trim()) return t(lang, "usernameRequired");
  if (!Number.isInteger(profile.port) || profile.port < 1 || profile.port > 65535) return t(lang, "portRange");
  return "";
}

function trustDuration(value: string): Partial<types.Profile> {
  if (value === "off") return { cliTrustUntil: undefined, cliTrustMode: undefined };
  const full = value === "full-1";
  const hours = full ? 1 : Number(value);
  if (!Number.isFinite(hours) || hours <= 0) return {};
  return { cliTrustUntil: new Date(Date.now() + hours * 60 * 60 * 1000).toISOString(), cliTrustMode: full ? "full" : undefined };
}

type ProfileModalProps = {
  standalone?: boolean;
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
  const [draft, setDraft] = useState(new types.Profile(props.profile));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const savingRef = useRef(false);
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
  const confirmDiscardRef = useRef(confirmDiscard);
  confirmDiscardRef.current = confirmDiscard;
  const update = (patch: Partial<types.Profile>) => {
    if (connectionFields.some(field => field in patch)) resetTest();
    setError("");
    setDraft(current => new types.Profile({ ...current, ...patch }));
  };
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
    if (savingRef.current) return;
    if (dirty) {
      confirmDiscardRef.current = true;
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [dirty, onClose]);
  const trustDeadline = Date.parse(String(draft.cliTrustUntil || ""));
  const trustActive = Boolean(draft.cliEnabled && Number.isFinite(trustDeadline) && trustDeadline > now);
  useEffect(() => {
    if (!trustActive) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [trustActive]);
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
    if (!props.onTestConnection || testController.current || savingRef.current) return;
    const invalid = endpointError(draft, lang) || (draft.authType === "privateKey" && !draft.privateKeyPath?.trim() ? t(lang, "privateKeyRequired") : "");
    if (invalid) {
      setTestState("failure");
      setTestError(invalid);
      return;
    }
    const controller = new AbortController();
    testController.current = controller;
    setTestState("testing");
    setTestError("");
    try {
      await props.onTestConnection(draft, controller.signal);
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

  const handleSave = async () => {
    if (savingRef.current || testController.current) return;
    const invalid = endpointError(draft, lang);
    if (invalid) { setError(invalid); return; }
    if (draft.cliEnabled && !(draft.cliAlias || "").trim()) { setError(t(lang, "cliAliasRequired")); return; }
    if (draft.cliEnabled) {
      const alias = (draft.cliAlias || "").trim().toLowerCase();
      const duplicate = (props.profiles || []).some((p) => p.id !== draft.id && p.cliEnabled && (p.cliAlias || "").trim().toLowerCase() === alias);
      if (duplicate) { setError(t(lang, "cliAliasDuplicate")); return; }
    }
    savingRef.current = true;
    setBusy(true);
    setError("");
    try {
      await props.onSave(new types.Profile({ ...draft, host: draft.host.trim(), username: draft.username.trim() }));
    } catch (err) {
      setError(String(err));
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };

  // Ctrl+S saves, matching the document editor and the preferences panel.
  // Capture phase so it wins over anything listening on the window. The handler
  // is read through a ref so the listener is bound once for the modal's life
  // rather than being torn down and re-added on every keystroke.
  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        // The nested discard dialog is the active modal. Do not let the
        // obscured profile form handle its shortcut underneath it.
        if (!confirmDiscardRef.current) saveRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <ModalShell standalone={props.standalone} onClose={requestClose} animateClose={!dirty && !busy} ariaLabel={draft.id ? t(lang, "editServer") : t(lang, "newServer")}>
      <div className="profile-modal-header">
        <div className="profile-modal-heading"><span className="dialog-header-icon"><Server size={16} /></span><span><h2 className="profile-modal-title">{draft.id ? t(lang, "editServer") : t(lang, "newServer")}</h2><small>{dirty ? t(lang, "unsavedChangesHint") : t(lang, "profileModalSubtitle")}</small></span></div>
        {!props.standalone && <ModalDismissButton className="icon-btn compact-icon" disabled={busy} aria-label={t(lang, "close")}><X size={14} /></ModalDismissButton>}
      </div>
      <div className="profile-modal-grid">
        <div className="profile-section-label">{t(lang, "profileSectionBasic")}</div>
        <Label text={t(lang, "name")}><input className="input compact-input" value={draft.name} onChange={(e) => update({ name: e.target.value })} /></Label>
        <Label text={t(lang, "group")}><input className="input compact-input" value={draft.group} onChange={(e) => update({ group: e.target.value })} /></Label>
        <Label text={t(lang, "host")}><input className="input compact-input" value={draft.host} onChange={(e) => update({ host: e.target.value })} placeholder="e.g. 192.168.1.1" /></Label>
        <Label text={t(lang, "port")}><input className="input compact-input" type="number" value={draft.port} onChange={(e) => { const v = Number(e.target.value); update({ port: Number.isNaN(v) ? 22 : v }); }} /></Label>
        <Label text={t(lang, "profileEnvColor")} className="col-span-2">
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
        </Label>
        <div className="profile-section-label">{t(lang, "profileSectionAuth")}</div>
        <Label text={t(lang, "username")}><input className="input compact-input" value={draft.username} onChange={(e) => update({ username: e.target.value })} /></Label>
        <Label text={t(lang, "auth")}><select className="input compact-input" value={draft.authType} onChange={(e) => update({ authType: e.target.value })}><option value="password">{t(lang, "password")}</option><option value="privateKey">{t(lang, "privateKey")}</option><option value="agent">{t(lang, "authAgent")}</option></select></Label>
        {draft.authType === "password" && <Label text={t(lang, "password")} className="col-span-2"><input className="input compact-input" type="password" value={draft.password || ""} onChange={(e) => update({ password: e.target.value })} /></Label>}
        {draft.authType === "privateKey" && <>
          <Label text={t(lang, "privateKey")}><div className="flex gap-1"><input className="input compact-input" value={draft.privateKeyPath || ""} onChange={(e) => update({ privateKeyPath: e.target.value })} /><button className="icon-btn compact-icon" onClick={async () => { const path = await props.onPickKey(); if (path) update({ privateKeyPath: path }); }}><MoreHorizontal size={13} /></button></div></Label>
          <Label text={t(lang, "passphrase")}><input className="input compact-input" type="password" value={draft.privateKeyPassphrase || ""} onChange={(e) => update({ privateKeyPassphrase: e.target.value })} /></Label>
        </>}
        {draft.authType === "agent" && <div className="col-span-2 text-[10.5px] text-muted leading-snug">{t(lang, "authAgentHint")}</div>}
        <label className="col-span-2 profile-checkbox-row">
          <input type="checkbox" checked={Boolean(draft.forwardAgent)} onChange={(e) => update({ forwardAgent: e.target.checked })} />
          <span>{t(lang, "profileForwardAgent")}</span>
          <small>{t(lang, "profileForwardAgentHint")}</small>
        </label>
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
        {props.onTestConnection && <div className="profile-connection-test col-span-2">
          <button type="button" className="btn-secondary" disabled={busy || testState === "testing"} onClick={testConnection}>
            <PlugZap size={14} /> {t(lang, "profileTestConnection")}
          </button>
          <span role="status" data-state={testState}>{testState === "testing" ? t(lang, "profileTestPending")
            : testState === "success" ? t(lang, "profileTestSuccess") : testState === "failure" ? testError : ""}</span>
          {testState === "testing" && <button type="button" className="btn-secondary" onClick={resetTest}>{t(lang, "cancel")}</button>}
        </div>}
        <div className="profile-section-label">{t(lang, "profileSectionOptions")}</div>
        <div className="profile-modal-checks col-span-2">
          <label className="check"><input type="checkbox" checked={draft.favorite} onChange={(e) => update({ favorite: e.target.checked })} /> {t(lang, "favorite")}</label>
          <label className="check"><input type="checkbox" checked={draft.cliEnabled || false} onChange={(e) => update({ cliEnabled: e.target.checked, ...(!e.target.checked ? { cliTrustUntil: undefined, cliTrustMode: undefined } : {}) })} /> {t(lang, "cliServerAccess")}</label>
          <label className="check"><input type="checkbox" checked={draft.rememberPassword || false} onChange={(e) => update({ rememberPassword: e.target.checked })} /> {t(lang, "savePassword")}</label>
          <label className="check"><input type="checkbox" checked={draft.autoReconnect || false} onChange={(e) => update({ autoReconnect: e.target.checked })} /> {t(lang, "autoReconnect")}</label>
        </div>
        {draft.cliEnabled && <Label text={t(lang, "cliServerAlias")} className="col-span-2"><input className="input compact-input" value={draft.cliAlias || ""} onChange={(e) => update({ cliAlias: e.target.value })} placeholder={draft.name || "prod-web"} /></Label>}
        {draft.cliEnabled && (
          <div className="profile-cli-trust col-span-2">
            <div className="profile-cli-trust-heading"><AlertTriangle size={13} /> {t(lang, "cliTrustTitle")}</div>
            <select className="input compact-input" aria-label={t(lang, "cliTrustTitle")} value={trustActive ? "active" : "off"} onChange={(event) => update(trustDuration(event.target.value))}>
              {trustActive && <option value="active" disabled>{t(lang, draft.cliTrustMode === "full" ? "cliFullTrustActiveUntil" : "cliTrustActiveUntil", { time: new Date(trustDeadline).toLocaleString() })}</option>}
              <option value="off">{t(lang, "cliTrustOff")}</option>
              <option value="1">{t(lang, "cliTrustOneHour")}</option>
              <option value="4">{t(lang, "cliTrustFourHours")}</option>
              <option value="8">{t(lang, "cliTrustEightHours")}</option>
              <option value="24">{t(lang, "cliTrustDay")}</option>
              <option value="full-1">{t(lang, "cliFullTrustOneHour")}</option>
            </select>
            <div className="profile-cli-trust-hint">{t(lang, draft.cliTrustMode === "full" ? "cliFullTrustHint" : "cliTrustHint")}</div>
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
        <Label text={t(lang, "description")} className="col-span-2"><textarea className="input compact-input min-h-[56px]" value={draft.description} onChange={(e) => update({ description: e.target.value })} placeholder={t(lang, "optionalNotes")} /></Label>
      </div>

      {props.terminalDefaults && <div className="workbench-fields">
        <label className="check"><input type="checkbox" checked={!!draft.terminal} onChange={(e) => update({ terminal: e.target.checked ? new types.TerminalSettings(props.terminalDefaults) : undefined })} />{t(lang, "useProfileTerminal")}</label>
        {draft.terminal && <TerminalPreferencesFields value={draft.terminal} onChange={(terminal) => update({ terminal })} language={lang} />}
      </div>}
      <div className="workbench-fields">
        <label className="check"><input type="checkbox" checked={!!draft.sessionLog} onChange={(e) => update({ sessionLog: e.target.checked ? { ...(props.sessionLogDefaults || defaultSessionLog) } : undefined })} />{t(lang, "useProfileLogging")}</label>
        {draft.sessionLog && <SessionLogFields value={draft.sessionLog} onChange={(sessionLog) => update({ sessionLog })} locale={lang} />}
      </div>
      <div className="profile-modal-tunnel-header">
        <span className="profile-modal-tunnel-title">{t(lang, "tunnelRules")}</span>
        <button className="icon-btn compact-icon" onClick={addTunnel} title={t(lang, "addTunnel")}><Plus size={12} /></button>
      </div>
      {(!draft.tunnels || draft.tunnels.length === 0) && (
        <div className="profile-modal-tunnel-empty">{t(lang, "noTunnels")}</div>
      )}
      {(draft.tunnels || []).map((rule, idx) => (
        <div key={rule.id || idx} className="profile-modal-tunnel-row">
          <select className="input compact-input col-span-3 text-[10px]" value={rule.type} onChange={(e) => updateTunnel(idx, { type: e.target.value })}>
            <option value="local">{t(lang, "tunnelLocal")}</option>
            <option value="remote">{t(lang, "tunnelRemote")}</option>
            <option value="dynamic">{t(lang, "tunnelDynamic")}</option>
          </select>
          <input className="input compact-input col-span-3 text-[10px] font-mono" value={rule.local} placeholder="127.0.0.1:8080" onChange={(e) => updateTunnel(idx, { local: e.target.value })} />
          <span className="text-[9px] text-center" style={{ color: "var(--muted)" }}>→</span>
          <input className="input compact-input col-span-3 text-[10px] font-mono" value={rule.remote} placeholder="127.0.0.1:80" onChange={(e) => updateTunnel(idx, { remote: e.target.value })} />
          <input className="input compact-input col-span-1 text-[10px] font-mono" value={rule.bindHost || ""} placeholder="0.0.0.0" onChange={(e) => updateTunnel(idx, { bindHost: e.target.value })} title={t(lang, "tunnelBindHost")} />
          <button className="icon-btn compact-icon col-span-1" onClick={() => removeTunnel(idx)} title={t(lang, "removeTunnel")}><Trash2 size={11} /></button>
        </div>
      ))}

      <div className="profile-modal-tunnel-header">
        <span className="profile-modal-tunnel-title">{t(lang, "postConnect")}</span>
      </div>
      <div className="profile-modal-grid">
        <Label text={t(lang, "startDirectory")} className="col-span-2">
          <input className="input compact-input font-mono" value={draft.startDirectory || ""} placeholder="/srv/app" onChange={(e) => update({ startDirectory: e.target.value })} />
        </Label>
        <div className="col-span-2 text-[10.5px] text-muted leading-snug">{t(lang, "postConnectHint")}</div>
        <Label text={t(lang, "envVars")} className="col-span-2">
          {/* One KEY=VALUE per line. A textarea rather than a row editor because
              these are usually pasted in from an existing shell profile. */}
          <textarea
            className="input compact-input min-h-[56px] font-mono text-[11px]"
            value={envText}
            placeholder="NODE_ENV=production"
            onChange={(e) => { setEnvText(e.target.value); update({ environment: splitLines(e.target.value) }); }}
          />
        </Label>
        <div className="col-span-2 text-[10.5px] text-muted leading-snug">{t(lang, "envVarsHint")}</div>
        <Label text={t(lang, "loginCommands")} className="col-span-2">
          <textarea
            className="input compact-input min-h-[56px] font-mono text-[11px]"
            value={loginText}
            placeholder="tmux attach || tmux new"
            onChange={(e) => { setLoginText(e.target.value); update({ loginCommands: splitLines(e.target.value) }); }}
          />
        </Label>
        <div className="col-span-2 text-[10.5px] text-muted leading-snug">{t(lang, "loginCommandsHint")}</div>
      </div>

      {error && <div className="profile-modal-error" role="alert">{error}</div>}
      <div className="profile-modal-footer">
        <div>{draft.id && <><button className="btn-danger" disabled={busy} onClick={() => props.onDelete(draft.id)}><Trash2 size={13} /> {t(lang, "delete")}</button><button className="btn-secondary ml-2" disabled={busy} onClick={async () => {
          try { await props.onDuplicate(draft.id); } catch (err) { setError(String(err)); }
        }}><Copy size={13} /> {t(lang, "duplicate")}</button></>}</div>
        <button className="btn-primary" disabled={busy || testState === "testing"} onClick={handleSave} title="Ctrl+S"><Save size={13} /> {busy ? t(lang, "loading") : (dirty ? t(lang, "saveChanges") : t(lang, "save"))}</button>
      </div>
      {confirmDiscard && (
        <ConfirmDialog
          locale={lang}
          title={t(lang, "discardEdits")}
          body={t(lang, "unsavedChangesHint")}
          confirmText={t(lang, "discardNoSave")}
          onClose={() => { confirmDiscardRef.current = false; setConfirmDiscard(false); }}
          onConfirm={() => { confirmDiscardRef.current = false; setConfirmDiscard(false); props.onClose(); }}
        />
      )}
    </ModalShell>
  );
}
