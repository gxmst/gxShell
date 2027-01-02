import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { CloseConnectionWindow, GetWindowApproval, OpenRemoteDocumentWindow, RegisterConnectionWindow, ResolveCliApproval, ResolveRemoteDocumentSession } from "../../../wailsjs/go/app/App";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import type { CliApprovalPanelRequest, ToastTone } from "../../types";
import { t } from "../../i18n";
import { useRenderedLinkGuard } from "../../hooks/useRenderedLinkGuard";
import { useSubWindowSettings } from "../../hooks/useSubWindowSettings";
import { useWindowReveal } from "../../hooks/useWindowReveal";
import { CliApprovalPanel } from "../CliApprovalPanel/CliApprovalPanel";
import { UnsavedChangesDialog } from "../modals/UnsavedChangesDialog";
import { useToasts } from "../../hooks/useToasts";
import { ToastStack } from "../ToastStack";
import "./native-terminal.css";

const MarkdownViewer = lazy(() => import("../MarkdownViewer/MarkdownViewer"));

function ApprovalWindow({ lang, notify, onReady }: { lang: string; notify: (message: string, tone?: ToastTone) => void; onReady: () => void }) {
  const [request, setRequest] = useState<CliApprovalPanelRequest>();
  useEffect(() => {
    let live = true;
    void GetWindowApproval()
      .then(value => { if (live) setRequest(value); })
      .catch(error => { if (live) notify(String(error), "error"); })
      .finally(() => { if (live) onReady(); });
    return () => { live = false; };
  }, [notify, onReady]);
  if (!request) return <div className="empty compact">{t(lang, "loading")}</div>;
  return <CliApprovalPanel standalone request={request} locale={lang}
    onResolve={ids => ResolveCliApproval(request.id, ids)} />;
}

type RemoteDocument = { sessionId: string; path: string; profileId: string };

function DocumentWindow({ doc, lang, notify, onReady }: { doc: RemoteDocument; lang: string; notify: (message: string, tone?: ToastTone) => void; onReady: () => void }) {
  const draft = useRef<{ save: () => Promise<boolean>; discard?: () => Promise<void> } | null>(null);
  const [sessionId, setSessionId] = useState(doc.sessionId);
  const sessionRevision = useRef(0);
  const resolveSession = useCallback(async (publish = true) => {
    // A background refresh can supersede the displayed session, but every
    // caller still gets its own backend-verified result for this window.
    const revision = publish ? ++sessionRevision.current : 0;
    const id = await ResolveRemoteDocumentSession(doc.path);
    if (publish && id && revision === sessionRevision.current) setSessionId(id);
    return id;
  }, [doc.path]);

  useEffect(() => {
    let live = true;
    const refresh = () => {
      void resolveSession().catch(error => { if (live) notify(String(error), "error"); });
    };
    // The window may still be booting when the replacement connects. Check
    // once after subscribing, and again immediately before every save.
    const off = EventsOn("terminal:connected", (info: { profileId: string }) => {
      if (info.profileId === doc.profileId) refresh();
    });
    refresh();
    return () => { live = false; off(); };
  }, [doc.profileId, notify, resolveSession]);

  const [confirmClose, setConfirmClose] = useState(false);
  const close = useCallback(() => { void CloseConnectionWindow().catch(err => notify(String(err), "error")); }, [notify]);
  const requestClose = useCallback(() => {
    if (draft.current) setConfirmClose(true);
    else close();
  }, [close]);

  useEffect(() => {
    onReady();
  }, [onReady]);

  useEffect(() => {
    const off = EventsOn("connection:close-requested", requestClose);
    void RegisterConnectionWindow().catch(error => notify(String(error), "error"));
    return off;
  }, [notify, requestClose]);
  const blocked = useCallback(() => notify(t(lang, "linkBlocked"), "warning"), [lang, notify]);
  useRenderedLinkGuard(blocked);

  return <>
    <div className="native-document-content" ref={element => { if (element) element.inert = confirmClose; }}>
      <Suspense fallback={<div className="empty compact">{t(lang, "loading")}</div>}>
        <MarkdownViewer source="remote" sessionId={sessionId} remotePath={doc.path} active visible locale={lang}
          resolveRemoteSession={resolveSession}
          readingIdentity={JSON.stringify(["remote", doc.profileId || doc.sessionId, doc.path])}
          onDirtyChange={(dirty, save, discard) => { draft.current = dirty ? { save, discard } : null; }}
          onNotify={notify} onClose={requestClose} onOpenMarkdownFile={target => {
            if (target.source === "remote") void OpenRemoteDocumentWindow(target.sessionId, target.path).catch(err => notify(String(err), "error"));
          }} />
      </Suspense>
    </div>
    {confirmClose && <UnsavedChangesDialog title={doc.path} locale={lang} onCancel={() => setConfirmClose(false)} onDiscard={async () => { await draft.current?.discard?.(); close(); }}
      onSave={async () => {
        const saved = await draft.current?.save() ?? true;
        if (saved) close();
        else setConfirmClose(false);
        return saved;
      }} />}
  </>;
}

export function WorkspaceWindow({ document }: { document?: RemoteDocument }) {
  const { notify, toasts, dismissToast, setToastsPaused } = useToasts({ attentionDurationMs: 9000 });
  const [contentReady, setContentReady] = useState(false);
  const onError = useCallback((message: string) => notify(message, "error"), [notify]);
  const { themeName, language: lang } = useSubWindowSettings(onError);
  const markReady = useCallback(() => setContentReady(true), []);

  const entered = useWindowReveal(contentReady);

  return (
    <div className="app-shell native-workspace" data-theme={themeName} data-window-entered={entered ? "true" : "false"}>
      <div className="window-stage">
        {document
          ? <DocumentWindow doc={document} lang={lang} notify={notify} onReady={markReady} />
          : <ApprovalWindow lang={lang} notify={notify} onReady={markReady} />}
      </div>
      <ToastStack toasts={toasts} onDismiss={dismissToast} onPauseChange={setToastsPaused} locale={lang} />
    </div>
  );
}
