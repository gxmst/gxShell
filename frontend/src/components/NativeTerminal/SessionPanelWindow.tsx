import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import clsx from "clsx";
import { ArrowDownUp, Columns2, FolderOpen } from "lucide-react";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { ListSessions, OpenPanelDocument, OpenSessionPanel, StartMonitor } from "../../../wailsjs/go/app/App";
import type { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { useSftp } from "../../hooks/useSftp";
import { TransfersProvider } from "../../hooks/TransfersProvider";
import type { AppContextMenu } from "../../hooks/useTerminal";
import { useSubWindowSettings } from "../../hooks/useSubWindowSettings";
import { useWindowReveal } from "../../hooks/useWindowReveal";
import { stateClass } from "../../utils/format";
import { t } from "../../i18n";
import { MonitorPanel } from "../MonitorPanel/MonitorPanel";
import { SftpPanel } from "../SftpPanel/SftpPanel";
import { TransferCenter } from "../SftpPanel/TransferCenter";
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

export function SessionPanelWindow({ id, kind }: { id: string; kind: "sftp" | "monitor" | "transfers" }) {
  // The session may have closed between creating the window and subscribing to events.
  const [initialTitle] = useState(() => new URLSearchParams(window.location.search).get("title"));
  const [active, setActive] = useState<Tab>();
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const [sftpMode, setSftpMode] = useState<"single" | "dual">(readInitialSftpMode);
  // Opening a remote-only window should not list the local home and a second
  // remote directory. Once visited, keep the dual-pane transfer queue alive.
  const [dualMounted, setDualMounted] = useState(sftpMode === "dual");
  const [notice, setNotice] = useState("");
  const [menu, setMenu] = useState<AppContextMenu | null>(null);
  const onError = useCallback((message: string) => setNotice(message), []);
  const { themeName, language } = useSubWindowSettings(onError);
  const files = useSftp(active, kind === "sftp" && sftpMode === "single" ? "sftp" : "monitor", setNotice);

  const switchSftpMode = (mode: "single" | "dual") => {
    if (mode === "dual") setDualMounted(true);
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
      .catch(error => { if (live) setNotice(String(error)); })
      .finally(() => { if (live) setSessionLoaded(true); });
    return () => { live = false; off.forEach(remove => remove()); };
  }, [id]);

  const entered = useWindowReveal(Boolean(initialTitle || active || sessionLoaded));
  const connected = active?.id === id && active.state === "connected" ? active : undefined;
  const transferSessions = connected ? [connected] : [];

  return (
    <div
      className="app-shell native-session-panel"
      data-panel-kind={kind}
      data-theme={themeName}
      data-window-entered={entered ? "true" : "false"}
      onClick={() => setMenu(null)}
    >
      <div className="window-stage">
        {active || sessionLoaded ? (
          kind === "monitor"
            ? <MonitorPanel standalone active={active} locale={language} onStart={() => void StartMonitor(id).catch(error => setNotice(String(error)))} />
            : kind === "transfers"
              ? <TransfersProvider sessions={transferSessions}>
                  <TransferCenter standalone sessionId={id} runtimeId={active?.runtimeId} locale={language} onError={setNotice}
                    onOpenFiles={() => void OpenSessionPanel("sftp", id, (active?.title || "") + " · SFTP").catch(err => setNotice(String(err)))} />
                </TransfersProvider>
              : <>
                  <header className="sftp-window-bar">
                    <div className="sftp-window-identity">
                      <span className={clsx("status-dot", stateClass(active?.state || "disconnected"))} />
                      <span className="sftp-window-title">{active?.title || initialTitle || id}</span>
                    </div>
                    <div className="sftp-window-controls">
                      <div className="sftp-mode-switch" role="tablist" aria-label="SFTP view mode">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={sftpMode === "single"}
                          className={clsx("sftp-mode-btn", sftpMode === "single" && "is-active")}
                          onClick={() => switchSftpMode("single")}
                        >
                          <FolderOpen size={12} />
                          <span>{t(language, "sftpModeRemote")}</span>
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={sftpMode === "dual"}
                          className={clsx("sftp-mode-btn", sftpMode === "dual" && "is-active")}
                          onClick={() => switchSftpMode("dual")}
                        >
                          <Columns2 size={12} />
                          <span>{t(language, "sftpModeDual")}</span>
                        </button>
                      </div>
                      <button
                        type="button"
                        className="native-terminal-btn"
                        disabled={!connected}
                        onClick={() => void OpenSessionPanel("transfers", id, (active?.title || "") + " · " + t(language, "transferManager")).catch(err => setNotice(String(err)))}
                      >
                        <ArrowDownUp size={12} />
                        <span>{t(language, "transfer")}</span>
                      </button>
                    </div>
                  </header>
                  <TransfersProvider sessions={transferSessions}>
                    <div style={{ display: sftpMode === "dual" ? "none" : "contents" }} aria-hidden={sftpMode === "dual"}>
                      <SftpPanel standalone active={connected} path={files.remotePath} files={files.remoteFiles} busy={files.sftpBusy} locale={language}
                        onRefresh={files.refreshSftp} onNotify={setNotice} setCtxMenu={setMenu}
                        onOpenMarkdownFile={(_, path) => void OpenPanelDocument(path).catch(error => setNotice(String(error)))} />
                    </div>
                    {dualMounted && <Suspense fallback={sftpMode === "dual" ? <div className="empty compact">{t(language, "loading")}</div> : null}>
                      <div style={{ display: sftpMode === "dual" ? "contents" : "none" }} aria-hidden={sftpMode !== "dual"}>
                        <SftpDualPanel standalone active={connected} locale={language} onNotify={setNotice} />
                      </div>
                    </Suspense>}
                  </TransfersProvider>
                </>
        ) : <div className="empty compact">{t(language, "loading")}</div>}
      </div>
      {menu && <div className="tab-context-menu" role="menu" style={{ left: menu.x, top: menu.y }}>{menu.items.map(item => <button key={item.label} onClick={item.action}>{item.label}</button>)}</div>}
      {notice && <button className="native-terminal-notice" onClick={() => setNotice("")}>{notice}</button>}
    </div>
  );
}
