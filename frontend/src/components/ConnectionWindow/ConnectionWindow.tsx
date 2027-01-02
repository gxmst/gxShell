import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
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
  const [notice, setNotice] = useState<{ message: string; role: "status" | "alert" }>();
  const showError = useCallback((error: unknown) => setNotice({ message: String(error), role: "alert" }), []);
  const [challenge, setChallenge] = useState<KiRequest>();
  const [deleting, setDeleting] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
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
      port: Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : undefined,
    };
  });
  const { settings, themeName, language: lang } = useSubWindowSettings(showError);
  const close = useCallback(() => { void CloseConnectionWindow().catch(showError); }, [showError]);
  useEffect(() => {
    if (notice?.role !== "status") return;
    const timer = window.setTimeout(() => setNotice(undefined), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const initialised = useRef(kind === "new" || kind === "quick");
  const langRef = useRef(lang);
  langRef.current = lang;

  useEffect(() => {
    if (kind !== "quick") return;
    try {
      return EventsOn("window:reopen", (payload?: QuickConnectPrefill) => {
        setNotice(undefined);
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
  }, [id, kind, reload]);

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
    catch (error) { showError(error); }
    finally { setChallenge(current => current?.requestId === requestId ? undefined : current); }
  };

  const save = async (profile: types.Profile) => {
    try { return await SaveConnectionProfile(profile); }
    catch (error) {
      if (String(error).includes("profile_changed")) throw new Error(t(lang, "profileChanged"), { cause: error });
      throw error;
    }
  };

  const feedback = (loadError || notice) && <div role={loadError ? "alert" : notice?.role} className="connection-notice">
    <span>{loadError || notice?.message}</span>
    {loadError && <button type="button" className="btn-secondary" onClick={() => setReload(n => n + 1)}>{t(lang, "retry")}</button>}
    <button type="button" className="icon-btn" aria-label={t(lang, "close")} onClick={() => {
      if (!initial) close();
      else if (loadError) setLoadError("");
      else setNotice(undefined);
    }}><X size={13} /></button>
  </div>;

  return <div className="app-shell connection-window" data-theme={themeName} data-window-entered={entered ? "true" : "false"}>
    {initial && <>
      {(kind === "new" || kind === "edit") && <ProfileModal standalone notice={feedback} profile={initial} profiles={profiles} language={lang}
        terminalDefaults={settings?.terminal} sessionLogDefaults={settings?.sessionLog} onClose={close}
        onTestConnection={kind === "new" ? (profile, signal) => TestProfileConnection(profile).cancelOn(signal) : undefined}
        onSave={async profile => { await save(profile); close(); }} onPickKey={SelectPrivateKey}
        onDelete={() => setDeleting(true)} onDuplicate={async profileID => { await DuplicateProfile(profileID); setNotice({ message: t(lang, "profileCopied"), role: "status" }); }}/>}
      {kind === "quick" && <QuickConnectModal key={reopenNonce} standalone notice={feedback} prefill={quickPrefill} language={lang} onClose={close} onPickKey={SelectPrivateKey}
        onSave={save} onConnect={SubmitQuickConnection}/>}
      {kind === "bulk" && <BulkProfilesModal standalone notice={feedback} profiles={profiles} language={lang} onClose={close}
        onSave={async (ids, patch) => { await UpdateProfilesBatch(ids, patch); }}/>}
      {challenge && <KeyboardInteractiveDialog key={challenge.requestId} request={challenge} language={lang}
        onSubmit={answers => void answer(challenge.requestId, answers, false)}
        onCancel={() => void answer(challenge.requestId, [], true)}/>}
      {deleting && <ConfirmDialog locale={lang} title={t(lang, "deleteProfileConfirm")}
        body={t(lang, "deleteProfileConfirmBody", { name: initial.name || initial.host })} confirmText={t(lang, "delete")}
        onClose={() => setDeleting(false)} onConfirm={async () => { await DeleteProfile(initial.id); close(); }}/>}
    </>}
    {!initial && feedback}
  </div>;
}
