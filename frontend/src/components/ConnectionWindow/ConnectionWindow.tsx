import { useCallback, useEffect, useRef, useState } from "react";
import {
  AnswerKeyboardInteractive, CloseConnectionWindow, DeleteProfile, DuplicateProfile, ListProfiles,
  SaveConnectionProfile, SelectPrivateKey, SubmitQuickConnection, TestProfileConnection, UpdateProfilesBatch,
} from "../../../wailsjs/go/app/App";
import { types } from "../../../wailsjs/go/models";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { emptyProfile } from "../../constants";
import { t } from "../../i18n";
import { useSubWindowSettings } from "../../hooks/useSubWindowSettings";
import { useWindowReveal } from "../../hooks/useWindowReveal";
import { ConfirmDialog } from "../modals/ConfirmDialog";
import { KeyboardInteractiveDialog, type KiRequest } from "../modals/KeyboardInteractiveDialog";
import { ProfileModal } from "../modals/ProfileModal";
import { QuickConnectModal, type QuickConnectPrefill } from "../modals/QuickConnectModal";
import { BulkProfilesModal } from "../modals/BulkProfilesModal";
import "./connection-window.css";

export type ConnectionForm = "new" | "edit" | "quick" | "bulk";

export function ConnectionWindow({ kind, id }: { kind: ConnectionForm; id: string }) {
  const [profiles, setProfiles] = useState<types.Profile[]>([]);
  // "new" and "quick" do not need to wait for ListProfiles() or GetSettings()
  // before rendering their first frame — theme and language are already synced
  // synchronously from the window URL / localStorage.
  const [initial, setInitial] = useState<types.Profile | undefined>(() =>
    kind === "new" || kind === "quick" ? emptyProfile() : undefined,
  );
  const [notice, setNotice] = useState("");
  const [challenge, setChallenge] = useState<KiRequest>();
  const [deleting, setDeleting] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [reopenNonce, setReopenNonce] = useState(0);
  const [quickPrefill, setQuickPrefill] = useState<QuickConnectPrefill | undefined>(() => {
    if (kind !== "quick") return undefined;
    const urlParams = new URLSearchParams(window.location.search);
    const host = urlParams.get("host") || "";
    const username = urlParams.get("username") || "";
    const portNum = Number(urlParams.get("port") || "");
    if (!host && !username && !portNum) return undefined;
    return {
      host: host || undefined,
      username: username || undefined,
      port: Number.isFinite(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : undefined,
    };
  });
  const onSettingsError = useCallback((message: string) => setLoadError(message), []);
  const { settings, themeName, language: lang } = useSubWindowSettings(onSettingsError);
  const close = useCallback(() => { void CloseConnectionWindow().catch(err => setNotice(String(err))); }, []);
  const initialised = useRef(kind === "new" || kind === "quick");
  const langRef = useRef(lang);
  langRef.current = lang;

  useEffect(() => {
    if (kind !== "quick") return;
    try {
      return EventsOn("window:reopen", (payload?: QuickConnectPrefill) => {
        setNotice("");
        setLoadError("");
        setQuickPrefill(payload && (payload.host || payload.username || payload.port) ? payload : undefined);
        setReopenNonce((n) => n + 1);
      });
    } catch {
      return undefined;
    }
  }, [kind]);

  useEffect(() => {
    if (kind === "quick") return;
    let live = true;
    let sequence = 0;
    const refresh = async () => {
      const revision = ++sequence;
      try {
        const list = await ListProfiles();
        if (!live || revision !== sequence) return;
        setProfiles(list || []);
        if (!initialised.current) {
          const profile = kind === "edit" ? list?.find(entry => entry.id === id) : emptyProfile();
          if (!profile) throw new Error(t(langRef.current, "closedProfileUnavailable"));
          setInitial(profile);
          initialised.current = true;
        }
        setLoadError("");
      } catch (error) {
        if (live && revision === sequence) setLoadError(String(error));
      }
    };
    const off = EventsOn("profiles:changed", refresh);
    window.addEventListener("focus", refresh);
    void refresh();
    return () => { live = false; off(); window.removeEventListener("focus", refresh); };
  }, [id, kind]);

  const entered = useWindowReveal(Boolean(initial || loadError));

  useEffect(() => {
    if (kind !== "new") return;
    const offPrompt = EventsOn("connection:keyboard-interactive", setChallenge);
    const offClosed = EventsOn("connection:keyboard-interactive:closed", ({ requestId }: KiRequest) => {
      setChallenge(current => current?.requestId === requestId ? undefined : current);
    });
    return () => { offPrompt(); offClosed(); };
  }, [kind]);

  const answer = async (requestId: string, answers: string[], cancelled: boolean) => {
    try { await AnswerKeyboardInteractive(requestId, answers, cancelled); }
    catch (error) { setNotice(String(error)); }
    finally { setChallenge(current => current?.requestId === requestId ? undefined : current); }
  };

  const save = async (profile: types.Profile) => {
    try { return await SaveConnectionProfile(profile); }
    catch (error) {
      if (String(error).includes("profile_changed")) throw new Error(t(lang, "profileChanged"), { cause: error });
      throw error;
    }
  };

  return <div className="app-shell connection-window" data-theme={themeName} data-window-entered={entered ? "true" : "false"}>
    {initial && <>
      {(kind === "new" || kind === "edit") && <ProfileModal standalone profile={initial} profiles={profiles} language={lang}
        terminalDefaults={settings?.terminal} sessionLogDefaults={settings?.sessionLog} onClose={close}
        onTestConnection={kind === "new" ? (profile, signal) => TestProfileConnection(profile).cancelOn(signal) : undefined}
        onSave={async profile => { await save(profile); close(); }} onPickKey={SelectPrivateKey}
        onDelete={() => setDeleting(true)} onDuplicate={async profileID => { await DuplicateProfile(profileID); setNotice(t(lang, "profileCopied")); }}/>}
      {kind === "quick" && <QuickConnectModal key={reopenNonce} standalone prefill={quickPrefill} language={lang} onClose={close} onPickKey={SelectPrivateKey}
        onSave={save} onConnect={SubmitQuickConnection}/>}
      {kind === "bulk" && <BulkProfilesModal standalone profiles={profiles} language={lang} onClose={close}
        onSave={async (ids, patch) => { await UpdateProfilesBatch(ids, patch); }}/>}
      {challenge && <KeyboardInteractiveDialog key={challenge.requestId} request={challenge} language={lang}
        onSubmit={answers => void answer(challenge.requestId, answers, false)}
        onCancel={() => void answer(challenge.requestId, [], true)}/>}
      {deleting && <ConfirmDialog locale={lang} title={t(lang, "deleteProfileConfirm")}
        body={t(lang, "deleteProfileConfirmBody", { name: initial.name || initial.host })} confirmText={t(lang, "delete")}
        onClose={() => setDeleting(false)} onConfirm={async () => { await DeleteProfile(initial.id); close(); }}/>}
    </>}
    {loadError && <p role="alert" className="connection-notice">{loadError}</p>}
    {notice && <button className="connection-notice" onClick={() => setNotice("")}>{notice}</button>}
  </div>;
}
