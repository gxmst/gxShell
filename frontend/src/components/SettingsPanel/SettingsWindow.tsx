import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApplyBackup,
  CloseConnectionWindow,
  GetAppInfo,
  OpenDataDir,
  RegisterConnectionWindow,
  UpdatePreferences,
} from "../../../wailsjs/go/app/App";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { useSubWindowSettings } from "../../hooks/useSubWindowSettings";
import { useWindowReveal } from "../../hooks/useWindowReveal";
import { useToasts } from "../../hooks/useToasts";
import { t } from "../../i18n";
import { SettingsPanel } from "./SettingsPanel";
import { BackupModal } from "../modals/BackupModal";
import { UnsavedChangesDialog } from "../modals/UnsavedChangesDialog";
import { ToastStack } from "../ToastStack";
import { isImeComposing } from "../../utils/ime";
import { hasActiveOverlay } from "../../utils/overlayManager";
import { applyBackupWorkspaces } from "../../utils/backupWorkspaces";
import "../../styles/settings.css";

export function SettingsWindow() {
  const { toasts, notify, dismissToast, setToastsPaused } = useToasts({ attentionDurationMs: 9000 });
  const [dataDir, setDataDir] = useState("");
  const [reopenNonce, setReopenNonce] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [backupMode, setBackupMode] = useState<"export" | "import" | null>(null);
  const [closePromptOpen, setClosePromptOpen] = useState(false);
  const backupBusyRef = useRef(false);
  const dirtyRef = useRef<{ dirty: boolean; save: () => Promise<boolean> }>({
    dirty: false,
    save: async () => true,
  });

  const { settings, themeName, language: lang, refreshSettings } = useSubWindowSettings((message) => {
    if (settings) notify(message, "error");
    else setLoadError(message);
  });
  const entered = useWindowReveal(Boolean(settings || loadError));

  const loadAppInfo = useCallback(() => {
    GetAppInfo()
      .then((info) => setDataDir(info?.dataDir || ""))
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadAppInfo();
  }, [loadAppInfo]);

  const closeWindow = useCallback(() => {
    setClosePromptOpen(false);
    void CloseConnectionWindow()?.catch?.(() => undefined);
  }, []);

  const requestClose = useCallback(() => {
    if (backupBusyRef.current) {
      notify(t(lang, "waitForBackupBeforeClose"), "info");
      return;
    }
    if (dirtyRef.current.dirty) {
      setClosePromptOpen(true);
      return;
    }
    closeWindow();
  }, [closeWindow, lang, notify]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    void RegisterConnectionWindow()?.catch?.(() => undefined);
    let offClose: (() => void) | undefined;
    let offReopen: (() => void) | undefined;
    try {
      offClose = EventsOn("connection:close-requested", () => requestCloseRef.current());
      offReopen = EventsOn("window:reopen", () => {
        setClosePromptOpen(false);
        setBackupMode(null);
        setLoadError("");
        setReopenNonce((n) => n + 1);
        loadAppInfo();
        void RegisterConnectionWindow()?.catch?.(() => undefined);
      });
    } catch {
      /* runtime absent in tests */
    }
    return () => {
      offClose?.();
      offReopen?.();
    };
  }, [loadAppInfo]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeComposing(event)) return;
      if (closePromptOpen || backupMode || hasActiveOverlay()) return;
      event.preventDefault();
      requestCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [backupMode, closePromptOpen]);

  const handleDirtyChange = useCallback((dirty: boolean, save: () => Promise<boolean>) => {
    dirtyRef.current = { dirty, save };
  }, []);

  return (
    <div className="app-shell settings-window" data-theme={themeName} data-window-entered={entered ? "true" : "false"}>
      <div className="window-stage">
        {!settings && loadError && (
          <div className="settings-load-error" role="alert">
            <strong>{t(lang, "settingsLoadFailed")}</strong>
            <span>{loadError}</span>
            <button className="btn-secondary" type="button" onClick={refreshSettings}>{t(lang, "retry")}</button>
          </div>
        )}
        {settings && (
          <SettingsPanel
            key={reopenNonce}
            standalone
            settings={settings}
            language={lang}
            onSave={UpdatePreferences}
            onOpenData={() => void OpenDataDir().catch((err) => notify(String(err), "error"))}
            dataDir={dataDir}
            onNotify={notify}
            onDirtyChange={handleDirtyChange}
            onExportBackup={() => setBackupMode("export")}
            onImportBackup={() => setBackupMode("import")}
          />
        )}
      </div>

      {backupMode && (
        <BackupModal
          mode={backupMode}
          language={lang}
          onClose={() => setBackupMode(null)}
          onBusyChange={(busy) => { backupBusyRef.current = busy; }}
          onApply={async (token, previous, workspaces) => {
            await applyBackupWorkspaces(previous, workspaces, () => ApplyBackup(token, previous || "[]"), lang);
          }}
          onImported={() => notify(t(lang, "backupRestored"), "success")}
          onExported={(path) => notify(t(lang, "backupExported", { path }), "success")}
        />
      )}

      {closePromptOpen && (
        <UnsavedChangesDialog
          title={t(lang, "unsavedSettingsTitle")}
          body={t(lang, "unsavedSettingsBody")}
          locale={lang}
          onCancel={() => setClosePromptOpen(false)}
          onDiscard={closeWindow}
          onSave={async () => {
            const ok = await dirtyRef.current.save();
            if (ok) closeWindow();
            else setClosePromptOpen(false);
            return ok;
          }}
        />
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} onPauseChange={setToastsPaused} locale={lang} />
    </div>
  );
}
