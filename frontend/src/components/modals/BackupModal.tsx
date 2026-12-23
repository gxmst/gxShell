import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FileArchive, KeyRound, RefreshCw, ShieldCheck } from "lucide-react";
import {
  DiscardBackupPreview,
  ExportBackup,
  ExportBackupTo1Password,
  GetOnePasswordStatus,
  ListOnePasswordBackups,
  PreviewBackup,
  PreviewBackupFrom1Password,
} from "../../../wailsjs/go/app/App";
import type { types } from "../../../wailsjs/go/models";
import { t, type LangKey } from "../../i18n";
import { WORKSPACES_KEY } from "../../utils/workspaces";
import { DialogHeader, Label, ModalShell, ModalDismissButton } from "./ModalShell";

const OP_VAULT_STORAGE_KEY = "gxshell:backup:opVault";
const OP_TITLE_STORAGE_KEY = "gxshell:backup:opTitle";
const OP_DEFAULT_TITLE = "gxShell Backup";

function readStorage(key: string): string {
  try {
    return localStorage?.getItem?.(key) || "";
  } catch {
    return "";
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage?.setItem?.(key, value);
  } catch {
    /* ignore unavailable storage */
  }
}

function formatBackupTime(raw: string | undefined, language: string): string {
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString(language);
}

type BackupPreview = {
  token: string;
  createdAt: string;
  profiles: number;
  commands: number;
  workspacesAdded: number;
  skipped: number;
  privateKeys: number;
  namedSecrets: number;
  knownHosts: number;
  settings: boolean;
  aiChanges?: { field: "provider" | "endpoint" | "model"; before: string; after: string }[];
  workspaces: string;
  warnings: string[];
  changes: { kind: string; name: string; action: string }[];
};

function warningText(value: string, language: string) {
  const messages: Record<string, LangKey> = {
    "Private key must be selected again:": "backupWarningPrivateKey",
    "External document is unavailable; copy it separately:": "backupWarningUnavailableFile",
    "External document needs authorization when opened:": "backupWarningFileAuthorization",
    "Existing named credential retained:": "backupWarningExistingCredential",
    "Existing host key retained:": "backupWarningExistingHostKey",
    "Special host-key entry requires review:": "backupWarningSpecialHostKey",
    "AI credentials are not included; enter an API key after restoring settings": "backupWarningAiCredentials",
    "Deleted workspace server skipped:": "backupSkippedWorkspaceServer",
    "Empty workspace skipped:": "backupSkippedEmptyWorkspace",
  };
  for (const [prefix, key] of Object.entries(messages)) {
    if (value.startsWith(prefix)) {
      const suffix = value.slice(prefix.length).trimStart();
      return t(language, key) + (suffix && language !== "zh-CN" ? " " : "") + suffix;
    }
  }
  return value;
}

export function BackupModal({ mode, language, onClose, onApply, onImported, onExported, onBusyChange }: {
  mode: "export" | "import";
  language: string;
  onClose: () => void;
  onApply: (token: string, previous: string | null, workspaces: string) => Promise<void>;
  onImported: () => void;
  onExported: (path: string) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const exporting = mode === "export";
  const [channel, setChannel] = useState<"file" | "1password">("file");
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [includePrivateKeys, setIncludePrivateKeys] = useState(false);
  const [policy, setPolicy] = useState("keep");
  const [restoreSettings, setRestoreSettings] = useState(true);
  const [preview, setPreview] = useState<{ value: BackupPreview; previous: string | null } | null>(null);
  const [exported, setExported] = useState<types.BackupExportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Optional 1Password CLI channel state (only loaded when the user picks that tab).
  const [opStatus, setOpStatus] = useState<types.OnePasswordStatus | null>(null);
  const [opLoading, setOpLoading] = useState(false);
  const [opVault, setOpVault] = useState(() => readStorage(OP_VAULT_STORAGE_KEY));
  const [opTitle, setOpTitle] = useState(() => readStorage(OP_TITLE_STORAGE_KEY) || OP_DEFAULT_TITLE);
  const [opItems, setOpItems] = useState<types.OnePasswordBackupItem[]>([]);
  const [opItemsLoading, setOpItemsLoading] = useState(false);
  const [opItemsError, setOpItemsError] = useState("");
  const [opItemId, setOpItemId] = useState("");

  const running = useRef(false);
  const token = useRef("");
  const mountedRef = useRef(true);
  const statusReqRef = useRef(0);
  const itemsReqRef = useRef(0);
  const busyCallback = useRef(onBusyChange);
  busyCallback.current = onBusyChange;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (token.current) void DiscardBackupPreview(token.current).catch(() => undefined);
      busyCallback.current?.(false);
    };
  }, []);

  const loadOpItems = useCallback(async (vault: string) => {
    const reqId = ++itemsReqRef.current;
    setOpItemsLoading(true);
    setOpItemsError("");
    try {
      const list = await ListOnePasswordBackups(vault);
      if (!mountedRef.current || reqId !== itemsReqRef.current) return;
      const items = list || [];
      setOpItems(items);
      setOpItemId((prev) => (items.some((it) => it.id === prev) ? prev : (items[0]?.id || "")));
    } catch (err) {
      if (!mountedRef.current || reqId !== itemsReqRef.current) return;
      setOpItems([]);
      setOpItemId("");
      setOpItemsError(String(err));
    } finally {
      if (mountedRef.current && reqId === itemsReqRef.current) {
        setOpItemsLoading(false);
      }
    }
  }, []);

  const loadOpStatus = useCallback(async () => {
    const reqId = ++statusReqRef.current;
    setOpLoading(true);
    setOpItemsError("");
    try {
      const status = await GetOnePasswordStatus();
      if (!mountedRef.current || reqId !== statusReqRef.current) return;
      setOpStatus(status);
      if (status?.signedIn) {
        const vaults = status.vaults || [];
        setOpVault((prev) => {
          if (prev && vaults.some((v) => v.name === prev || v.id === prev)) return prev;
          return vaults[0]?.name || "";
        });
      }
    } catch (err) {
      if (!mountedRef.current || reqId !== statusReqRef.current) return;
      setOpStatus({ available: false, signedIn: false, error: String(err) });
    } finally {
      if (mountedRef.current && reqId === statusReqRef.current) {
        setOpLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (channel !== "1password") return;
    if (opStatus === null && !opLoading) {
      void loadOpStatus();
    }
  }, [channel, loadOpStatus, opLoading, opStatus]);

  useEffect(() => {
    if (channel !== "1password" || exporting || !opStatus?.signedIn) return;
    void loadOpItems(opVault);
  }, [channel, exporting, loadOpItems, opStatus?.signedIn, opVault]);

  const close = () => { if (!running.current) onClose(); };
  const clearPreview = () => {
    if (token.current) void DiscardBackupPreview(token.current).catch(() => undefined);
    token.current = "";
    setPreview(null);
  };
  const run = async (action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    busyCallback.current?.(true);
    setBusy(true);
    setError("");
    try { await action(); } catch (err) { setError(String(err)); }
    finally { running.current = false; setBusy(false); busyCallback.current?.(false); }
  };
  const prepare = () => run(async () => {
    if ([...passphrase].length < 8) throw new Error(t(language, "backupPassphraseMinimum"));
    if (exporting && passphrase !== confirmation) throw new Error(t(language, "backupPassphraseMismatch"));
    const previous = localStorage.getItem(WORKSPACES_KEY);
    if (channel === "1password") {
      if (!opStatus?.signedIn) {
        throw new Error(t(language, opStatus?.available ? "backupOpNotSignedIn" : "backupOpNotInstalled"));
      }
      if (exporting) {
        if ((opStatus.vaults?.length || 0) > 0 && !opVault.trim()) {
          throw new Error(t(language, "backupOpVaultRequired"));
        }
        const titleToUse = opTitle.trim() || OP_DEFAULT_TITLE;
        const result = await ExportBackupTo1Password(
          passphrase,
          previous || "[]",
          includeSecrets,
          includePrivateKeys,
          opVault,
          titleToUse,
        );
        if (result.path) {
          writeStorage(OP_VAULT_STORAGE_KEY, opVault);
          writeStorage(OP_TITLE_STORAGE_KEY, titleToUse);
          setPassphrase("");
          setConfirmation("");
          onExported(result.path);
          if (result.warnings?.length) setExported(result);
          else onClose();
        }
        return;
      }
      if (!opItemId.trim()) throw new Error(t(language, "backupOpItemRequired"));
      const raw = await PreviewBackupFrom1Password(passphrase, previous || "[]", policy, restoreSettings, opVault, opItemId);
      if (!raw) return;
      const value = JSON.parse(raw) as BackupPreview;
      if (!value.token || typeof value.workspaces !== "string") throw new Error("Invalid backup preview");
      writeStorage(OP_VAULT_STORAGE_KEY, opVault);
      token.current = value.token;
      setPreview({ value, previous });
      setPassphrase("");
      return;
    }
    if (exporting) {
      const result = await ExportBackup(passphrase, previous || "[]", includeSecrets, includePrivateKeys);
      if (result.path) {
        setPassphrase("");
        setConfirmation("");
        onExported(result.path);
        if (result.warnings?.length) setExported(result);
        else onClose();
      }
      return;
    }
    const raw = await PreviewBackup(passphrase, previous || "[]", policy, restoreSettings);
    if (!raw) return;
    const value = JSON.parse(raw) as BackupPreview;
    if (!value.token || typeof value.workspaces !== "string") throw new Error("Invalid backup preview");
    token.current = value.token;
    setPreview({ value, previous });
    setPassphrase("");
  });
  const apply = () => run(async () => {
    if (!preview) return;
    try { await onApply(preview.value.token, preview.previous, preview.value.workspaces); }
    catch (err) { clearPreview(); throw err; }
    token.current = "";
    onImported();
    onClose();
  });
  const title = exporting ? (t(language, "backupExportTitle")) : (t(language, "backupImportTitle"));
  const kindNames: Record<string, string> = {
    profile: t(language, "backupKindServer"), command: t(language, "backupKindCommand"),
    workspace: t(language, "backupKindWorkspace"), credential: t(language, "backupKindCredential"),
  };
  const aiLabels = { provider: "aiProvider", endpoint: "aiEndpoint", model: "aiModel" } as const;
  const opReady = Boolean(opStatus?.signedIn) && !opLoading;
  const primaryDisabled = busy || (
    !preview && channel === "1password" && (!opReady || (!exporting && (opItemsLoading || !opItemId)))
  );
  const primaryLabel = busy
    ? t(language, "backupWorking")
    : preview
      ? t(language, "backupApply")
      : channel === "1password"
        ? t(language, exporting ? "backupOpExportButton" : "backupOpImportButton")
        : t(language, exporting ? "backupExport" : "backupChooseFile");

  return <ModalShell onClose={close} ariaLabel={title} dismissOnBackdrop={!busy} dismissOnEscape={!busy}>
    <DialogHeader icon={<ShieldCheck size={17} />} title={title} description={t(language, "backupDescription")} />
    <div className="dialog-form backup-form">
      {exported ? <>
        <p role="status">{t(language, "backupExportCompleted")}</p>
        <p className="backup-hint">{exported.path}</p>
        <div className="backup-details backup-warnings">
          <p className="backup-hint">{t(language, "backupExportSkippedHint")}</p>
          <ul>{exported.warnings.map((warning, index) => <li key={index}>{warningText(warning, language)}</li>)}</ul>
        </div>
      </> : !preview ? <>
        <div className="backup-channel-tabs" role="tablist" aria-label={title}>
          <button
            type="button"
            role="tab"
            aria-selected={channel === "file"}
            className={`backup-channel-tab${channel === "file" ? " active" : ""}`}
            disabled={busy}
            onClick={() => { setChannel("file"); setError(""); }}
          >
            <FileArchive size={13} />
            <span>{t(language, "backupChannelLocal")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={channel === "1password"}
            className={`backup-channel-tab${channel === "1password" ? " active" : ""}`}
            disabled={busy}
            onClick={() => { setChannel("1password"); setError(""); }}
          >
            <KeyRound size={13} />
            <span>{t(language, "backupChannel1Password")}</span>
          </button>
        </div>

        {channel === "1password" && (
          <div className="backup-op-box">
            <div className="backup-op-header">
              <div className="backup-op-status">
                <span className={`backup-op-dot${opStatus?.signedIn ? " ok" : opStatus ? " warn" : ""}`} aria-hidden="true" />
                <span>
                  {opLoading
                    ? t(language, "backupOpChecking")
                    : opStatus?.signedIn
                      ? `${t(language, "backupOpConnected")}${opStatus.account ? ` · ${opStatus.account}` : ""}${opStatus.version ? ` (v${opStatus.version})` : ""}`
                      : opStatus?.available
                        ? t(language, "backupOpNotSignedIn")
                        : t(language, "backupOpNotInstalled")}
                </span>
              </div>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy || opLoading || opItemsLoading}
                onClick={() => {
                  if (opStatus?.signedIn && !exporting) {
                    void loadOpStatus().then(() => loadOpItems(opVault));
                  } else {
                    void loadOpStatus();
                  }
                }}
              >
                <RefreshCw size={12} />
                {t(language, opStatus?.signedIn ? "backupOpRefresh" : "backupOpRetry")}
              </button>
            </div>

            {!opLoading && opStatus && !opStatus.available && (
              <>
                <p className="backup-hint">{t(language, "backupOpNotInstalledHint")}</p>
                <code className="backup-op-code">winget install AgileBits.1Password.CLI</code>
              </>
            )}

            {!opLoading && opStatus?.available && !opStatus.signedIn && (
              <>
                <p className="backup-hint">{t(language, "backupOpNotSignedInHint")}</p>
                {opStatus.error && <p className="backup-hint">{opStatus.error}</p>}
              </>
            )}

            {opStatus?.signedIn && (
              <>
                <Label text={t(language, "backupOpVault")}>
                  <select
                    className="input"
                    value={opVault}
                    disabled={busy || opLoading}
                    onChange={(event) => {
                      const next = event.target.value;
                      setOpVault(next);
                      writeStorage(OP_VAULT_STORAGE_KEY, next);
                    }}
                  >
                    {!(opStatus.vaults?.length) && <option value="">{t(language, "backupOpDefaultVault")}</option>}
                    {(opStatus.vaults || []).map((vault) => (
                      <option key={vault.id || vault.name} value={vault.name}>{vault.name}</option>
                    ))}
                  </select>
                </Label>
                {exporting ? (
                  <>
                    <Label text={t(language, "backupOpDocTitle")}>
                      <input
                        className="input"
                        value={opTitle}
                        disabled={busy}
                        onChange={(event) => setOpTitle(event.target.value)}
                      />
                    </Label>
                    <p className="backup-hint">{t(language, "backupOpDocTitleHint")}</p>
                  </>
                ) : (
                  <>
                    <Label text={t(language, "backupOpSelectItem")}>
                      <select
                        className="input"
                        value={opItemId}
                        disabled={busy || opItemsLoading || opItems.length === 0}
                        onChange={(event) => setOpItemId(event.target.value)}
                      >
                        {opItemsLoading && <option value="">{t(language, "backupOpLoadingItems")}</option>}
                        {!opItemsLoading && opItems.length === 0 && <option value="">{t(language, "backupOpEmptyVault")}</option>}
                        {!opItemsLoading && opItems.map((item) => {
                          const when = formatBackupTime(item.updatedAt, language);
                          return (
                            <option key={item.id} value={item.id}>
                              {item.title}{when ? ` · ${when}` : ""}
                            </option>
                          );
                        })}
                      </select>
                    </Label>
                    {opItemsError && <p className="backup-hint">{opItemsError}</p>}
                  </>
                )}
              </>
            )}
          </div>
        )}

        <Label text={t(language, "backupPassphrase")}><input type="password" autoComplete={exporting ? "new-password" : "current-password"} className="input" value={passphrase} disabled={busy} onChange={(event) => setPassphrase(event.target.value)} /></Label>
        {exporting ? <>
          <Label text={t(language, "backupConfirmPassphrase")}><input type="password" autoComplete="new-password" className="input" value={confirmation} disabled={busy} onChange={(event) => setConfirmation(event.target.value)} /></Label>
          <label className="backup-option"><input type="checkbox" checked={includeSecrets} disabled={busy} onChange={(event) => setIncludeSecrets(event.target.checked)} /><span>{t(language, "backupIncludeCredentials")}</span></label>
          <label className="backup-option"><input type="checkbox" checked={includePrivateKeys} disabled={busy} onChange={(event) => setIncludePrivateKeys(event.target.checked)} /><span>{t(language, "backupIncludePrivateKeys")}</span></label>
          <p className="backup-hint">{t(language, "backupPassphraseHint")}</p>
          <p className="backup-hint">{t(language, "backupExportWorkspaceHint")}</p>
        </> : <>
          <Label text={t(language, "backupConflictPolicy")}><select className="input" value={policy} disabled={busy} onChange={(event) => setPolicy(event.target.value)}><option value="keep">{t(language, "backupKeepExisting")}</option><option value="copy">{t(language, "backupImportCopies")}</option></select></Label>
          <label className="backup-option"><input type="checkbox" checked={restoreSettings} disabled={busy} onChange={(event) => setRestoreSettings(event.target.checked)} /><span>{t(language, "backupRestoreSettingsOption")}</span></label>
          <p className="backup-hint">{t(language, "backupImportHint")}</p>
        </>}
        <p className="backup-hint">{t(language, "backupExternalFilesHint")}</p>
      </> : <>
        <p className="backup-hint">{t(language, "backupCreatedAt")}{new Date(preview.value.createdAt).toLocaleString(language)}</p>
        <dl className="backup-summary">
          {[
            [t(language, "backupAddedServers"), preview.value.profiles],
            [t(language, "backupAddedCommands"), preview.value.commands],
            [t(language, "backupAddedWorkspaces"), preview.value.workspacesAdded],
            [t(language, "backupKeptItems"), preview.value.skipped],
            [t(language, "backupPrivateKeys"), preview.value.privateKeys],
            [t(language, "backupNamedCredentials"), preview.value.namedSecrets],
            [t(language, "backupAddedHostKeys"), preview.value.knownHosts],
            [t(language, "backupRestoreSettings"), preview.value.settings ? (t(language, "backupYes")) : (t(language, "backupNo"))],
          ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        {!!preview.value.aiChanges?.length && <section className="backup-ai-changes">
          <strong>{t(language, "backupAiChanges")}</strong>
          <p className="backup-hint">{t(language, "backupAiChangesHint")}</p>
          <table aria-label={t(language, "backupAiChanges")}>
            <thead><tr><th scope="col">{t(language, "backupSetting")}</th><th scope="col">{t(language, "backupBefore")}</th><th scope="col">{t(language, "backupAfter")}</th></tr></thead>
            <tbody>{preview.value.aiChanges.map((change) => <tr key={change.field}>
              <th scope="row">{t(language, aiLabels[change.field])}</th>
              <td>{change.before || t(language, change.field === "endpoint" ? "backupDefaultEndpoint" : "backupNotConfigured")}</td>
              <td>{change.after || t(language, change.field === "endpoint" ? "backupDefaultEndpoint" : "backupNotConfigured")}</td>
            </tr>)}</tbody>
          </table>
        </section>}
        {!!preview.value.changes?.length && <details open className="backup-details"><summary>{t(language, "backupContents")}</summary><ul>{preview.value.changes.map((change, index) => <li key={index}><span>{kindNames[change.kind] || change.kind} · {change.name}</span><strong>{change.action === "keep" ? (t(language, "backupKeep")) : (t(language, "backupAdd"))}</strong></li>)}</ul></details>}
        {!!preview.value.warnings?.length && <details open className="backup-details backup-warnings"><summary>{t(language, "backupWarnings")}</summary><ul>{preview.value.warnings.map((warning, index) => <li key={index}>{warningText(warning, language)}</li>)}</ul></details>}
      </>}
      {error && <div className="profile-modal-error" role="alert">{error}</div>}
      <div className="dialog-footer">
        {exported ? <ModalDismissButton className="btn-primary" disabled={busy}>{t(language, "close")}</ModalDismissButton> : <>
          <ModalDismissButton className="btn-secondary" disabled={busy}>{t(language, "backupCancel")}</ModalDismissButton>
          {preview && <button className="btn-secondary" disabled={busy} onClick={clearPreview}>{t(language, "backupChooseAgain")}</button>}
          <button className="btn-primary" disabled={primaryDisabled} onClick={preview ? apply : prepare}><Download size={14} />{primaryLabel}</button>
        </>}
      </div>
    </div>
  </ModalShell>;
}
