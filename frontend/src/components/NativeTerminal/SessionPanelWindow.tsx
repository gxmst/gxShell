import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { ArrowDownUp, Columns2, FolderOpen } from "lucide-react";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { ListSessions, OpenPanelDocument, OpenSessionPanel, StartMonitor } from "../../../wailsjs/go/app/App";
import type { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { useRemoteDirectory } from "../SftpDualPanel/useDirectoryPane";
import { useActiveIndicator } from "../../hooks/useActiveIndicator";
import { useTransfers } from "../../hooks/useTransfers";
import { inTransferScope } from "../../utils/transferScope";
import { TransfersProvider } from "../../hooks/TransfersProvider";
import type { AppContextMenu } from "../../hooks/useTerminal";
import { useSubWindowSettings } from "../../hooks/useSubWindowSettings";
import { useWindowReveal } from "../../hooks/useWindowReveal";
import { handleTabKeyDown } from "../../utils/tabNavigation";
import { stateClass } from "../../utils/format";
import { t } from "../../i18n";
import { MonitorPanel } from "../MonitorPanel/MonitorPanel";
import { SftpPanel } from "../SftpPanel/SftpPanel";
import { TransferCenter } from "../SftpPanel/TransferCenter";
import { useToasts } from "../../hooks/useToasts";
import { ContextMenu } from "../ContextMenu";
import { ToastStack } from "../ToastStack";
import "./native-terminal.css";

const SftpDualPanel = lazy(() => import("../SftpDualPanel/SftpDualPanel").then((m) => ({ default: m.SftpDualPanel })));
const SFTP_WINDOW_MODE_KEY = "gx:sftpWindowMode";

function readInitialSftpMode(): "single" | "dual" {
  try {
    return localStorage.getItem(SFTP_WINDOW_MODE_KEY) === "dual" ? "dual" : "single";
  } catch {
    return "single";
  }
}

function FileViewTabs({ mode, language, onChange }: {
  mode: "single" | "dual";
  language: string;
  onChange: (mode: "single" | "dual") => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const indicator = useActiveIndicator(strip, ".is-active", mode);
  return <div className="sftp-mode-switch" ref={strip} data-indicator-ready={indicator.ready}
    role="tablist" aria-label="SFTP" onKeyDown={handleTabKeyDown}>
    <span aria-hidden="true" className={clsx("sftp-mode-indicator", indicator.animated && "sliding-indicator-animated")} style={indicator.style} />
    {(["single", "dual"] as const).map(value => {
      const active = value === mode;
      const Icon = value === "single" ? FolderOpen : Columns2;
      const label = t(language, value === "single" ? "sftpModeRemote" : "sftpModeDual");
      return <button key={value} type="button" role="tab" className={clsx("sftp-mode-btn", active && "is-active")}
        aria-selected={active} aria-label={label} title={label} tabIndex={active ? 0 : -1} onClick={() => onChange(value)}>
        <Icon size={12} /><span>{label}</span>
      </button>;
    })}
  </div>;
}

function SessionTransferCount({ sessionId, runtimeId }: { sessionId: string; runtimeId?: string }) {
  const { transfers } = useTransfers();
  const count = Object.values(transfers).filter(item => inTransferScope(item, sessionId, runtimeId)).length;
  return count ? <small className="sftp-window-count">{count}</small> : null;
}

export function SessionPanelWindow({ id, kind }: { id: string; kind: "sftp" | "monitor" | "transfers" }) {
  // The session may have closed between creating the window and subscribing to events.
  const [initialTitle] = useState(() => new URLSearchParams(window.location.search).get("title"));
  const [active, setActive] = useState<Tab>();
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const [sftpMode, setSftpMode] = useState<"single" | "dual">(readInitialSftpMode);
  // Opening a remote-only window should not list the local home and a second
  // remote directory. Once visited, keep the dual-pane transfer queue alive.
  const [dualMounted, setDualMounted] = useState(sftpMode === "dual");
  const { notify, toasts, dismissToast, setToastsPaused } = useToasts({ attentionDurationMs: 9000 });
  const [menu, setMenu] = useState<AppContextMenu | null>(null);
  const onError = useCallback((message: string) => notify(message, "error"), [notify]);
  const { themeName, language } = useSubWindowSettings(onError);
  const connected = active?.id === id && active.state === "connected" ? active : undefined;
  const [startDirectory] = useState(sftpMode === "dual" ? "/" : ".");
  const remote = useRemoteDirectory(kind === "sftp" && connected ? id : "", notify, startDirectory);
  const remotePath = (remote.busy ? remote.draft : remote.path) || startDirectory;
  const loadDirectory = remote.load;
  const refreshFiles = useCallback((path = remotePath) => void loadDirectory(path), [loadDirectory, remotePath]);
  const openDocument = (path: string) => void OpenPanelDocument(path).catch(err => notify(String(err), "error"));

  const switchSftpMode = (mode: "single" | "dual") => {
    if (mode === sftpMode) return;
    setMenu(null);
    if (mode === "dual") setDualMounted(true);
    if (!remote.busy && remote.path && remote.path !== remote.draft) remote.edit(remote.path);
    setSftpMode(mode);
    try {
      localStorage.setItem(SFTP_WINDOW_MODE_KEY, mode);
    } catch {
      /* ignore storage errors */
    }
  };

  useEffect(() => {
    let live = true;
    let revision = 0;
    const update = (session: types.SessionInfo) => {
      if (!live || session.id !== id) return;
      revision++;
      setActive({
        id, type: "ssh", title: session.name, profileId: session.profileId, state: session.state, runtimeId: session.runtimeId,
        endpointId: session.endpointId, host: session.host, port: session.port, username: session.username,
      });
    };
    const off = ["terminal:connected", "terminal:disconnected", "terminal:connecting"].map(event => EventsOn(event, update));
    void ListSessions()
      .then(list => { if (!revision) list.forEach(update); })
      .catch(error => { if (live) notify(String(error), "error"); })
      .finally(() => { if (live) setSessionLoaded(true); });
    return () => { live = false; off.forEach(remove => remove()); };
  }, [id, notify]);

  const entered = useWindowReveal(Boolean(initialTitle || active || sessionLoaded));
  const transferSessions = connected ? [connected] : [];

  return (
    <div
      className="app-shell native-session-panel"
      data-panel-kind={kind}
      data-theme={themeName}
      data-window-entered={entered ? "true" : "false"}
    >
      <div className="window-stage">
        {active || sessionLoaded ? (
          kind === "monitor"
            ? <MonitorPanel standalone active={active} locale={language} onStart={() => void StartMonitor(id).catch(error => notify(String(error), "error"))} />
            : kind === "transfers"
              ? <TransfersProvider sessions={transferSessions}>
                  <TransferCenter standalone sessionId={id} runtimeId={active?.runtimeId} locale={language} onError={onError}
                    onOpenFiles={() => void OpenSessionPanel("sftp", id, (active?.title || "") + " · SFTP").catch(err => notify(String(err), "error"))} />
                </TransfersProvider>
              : <TransfersProvider sessions={transferSessions}>
                  <header className="sftp-window-bar">
                    <div className="sftp-window-identity">
                      <span className={clsx("status-dot", stateClass(active?.state || "disconnected"))} />
                      <span className="sftp-window-title">{active?.title || initialTitle || id}</span>
                    </div>
                    <div className="sftp-window-controls">
                      <FileViewTabs language={language} mode={sftpMode} onChange={switchSftpMode} />
                      <button
                        type="button"
                        className="native-terminal-btn"
                        aria-label={t(language, "transfer")} title={t(language, "transferManager")}
                        disabled={!connected}
                        onClick={() => void OpenSessionPanel("transfers", id, (active?.title || "") + " · " + t(language, "transferManager")).catch(err => notify(String(err), "error"))}
                      >
                        <ArrowDownUp size={12} />
                        <span>{t(language, "transfer")}</span>
                        <SessionTransferCount sessionId={id} runtimeId={active?.runtimeId} />
                      </button>
                    </div>
                  </header>
                  <div style={{ display: sftpMode === "dual" ? "none" : "contents" }} aria-hidden={sftpMode === "dual"}>
                    <SftpPanel standalone active={connected} path={remotePath} error={remote.error} busy={remote.busy} locale={language}
                      files={remote.path === remotePath ? remote.sorted : []} fileOrder={remote.sort}
                      onRefresh={refreshFiles} onNotify={notify} setCtxMenu={setMenu}
                      onOpenMarkdownFile={(_, path) => openDocument(path)} />
                  </div>
                  {dualMounted && <Suspense fallback={sftpMode === "dual" ? <div className="empty compact">{t(language, "loading")}</div> : null}>
                    <div style={{ display: sftpMode === "dual" ? "contents" : "none" }} aria-hidden={sftpMode !== "dual"}>
                      <SftpDualPanel standalone active={connected} remote={remote} locale={language} onNotify={notify}
                        setMenu={setMenu} onOpenDocument={openDocument} />
                    </div>
                  </Suspense>}
                </TransfersProvider>
        ) : <div className="empty compact">{t(language, "loading")}</div>}
      </div>
      <ContextMenu menu={menu} setMenu={setMenu} />
      <ToastStack toasts={toasts} onDismiss={dismissToast} onPauseChange={setToastsPaused} locale={language} />
    </div>
  );
}
