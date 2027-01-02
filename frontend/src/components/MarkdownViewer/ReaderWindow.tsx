import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { FileText, FolderOpen, PanelLeft, Plus, SquareTerminal, X } from "lucide-react";
import { CloseConnectionWindow, GetReaderFile, RegisterConnectionWindow, ShowWorkbench } from "../../../wailsjs/go/app/App";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { useMarkdownTabs } from "../../hooks/useMarkdownTabs";
import { useRenderedLinkGuard } from "../../hooks/useRenderedLinkGuard";
import { useSubWindowSettings } from "../../hooks/useSubWindowSettings";
import { useToasts } from "../../hooks/useToasts";
import { useWindowReveal } from "../../hooks/useWindowReveal";
import { t } from "../../i18n";
import type { Tab } from "../../types";
import { drainLaunchFiles, openLiveLaunch } from "../../utils/documentLaunch";
import type { DocumentOutline } from "../../utils/documentPresentation";
import { isImeComposing } from "../../utils/ime";
import { hasActiveOverlay } from "../../utils/overlayManager";
import { handleTabKeyDown } from "../../utils/tabNavigation";
import { isSupportedDocumentPath } from "../../utils/textFiles";
import { UnsavedChangesDialog } from "../modals/UnsavedChangesDialog";
import { ToastStack } from "../ToastStack";
import MarkdownViewer from "./MarkdownViewer";
import "./reader-window.css";

const DocumentPanel = lazy(() => import("../Sidebar/DocumentPanel").then(module => ({ default: module.DocumentPanel })));
const noDrawer = () => {};
type Draft = { save: () => Promise<boolean>; discard?: () => Promise<void> };
type CloseRequest = { tab: Tab; closing?: Set<string> };

export default function ReaderWindow() {
  const { notify, toasts, dismissToast, setToastsPaused } = useToasts();
  const report = useCallback((error: unknown) => notify(String(error), "error"), [notify]);
  const { language: lang, themeName } = useSubWindowSettings(report);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTab, setActiveTab] = useState("");
  const active = tabs.find(tab => tab.id === activeTab);
  const [sidebar, setSidebar] = useState(false);
  const [focus, setFocus] = useState(false);
  const [outline, setOutline] = useState<DocumentOutline | null>(null);
  const [pending, setPending] = useState<CloseRequest>();
  const drafts = useRef(new Map<string, Draft>());
  const [dirty, setDirty] = useState(new Set<string>());
  const selected = useRef<HTMLButtonElement>(null);
  const started = useRef(false);
  const [ready, setReady] = useState(false);
  const files = useMarkdownTabs({ tabs, activeTab, setTabs, setActiveTab, profiles: [], standalone: true,
    listSiblings: sidebar && !focus, setDrawer: noDrawer, language: lang, notify });
  const { openMarkdownFile, handleOpenMarkdown, createMarkdown, tabsRef } = files;
  useRenderedLinkGuard(useCallback(() => notify(t(lang, "linkBlocked"), "warning"), [lang, notify]));
  useWindowReveal(!!active || ready);

  useEffect(() => {
    const open = (path: string) => {
      if (isSupportedDocumentPath(path)) void openMarkdownFile(path);
    };
    const offExternal = EventsOn("file:open-external", (path: string) => openLiveLaunch(path, open));
    const offDrop = EventsOn("file:open", open);
    if (!started.current) {
      started.current = true;
      void drainLaunchFiles(open, GetReaderFile).catch(report).finally(() => setReady(true));
    }
    return () => { offExternal(); offDrop(); };
  }, [openMarkdownFile, report]);

  useEffect(() => {
    selected.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
    document.title = active ? active.title + " · gxShell" : "gxShell · Markdown";
  }, [active, focus]);

  const updateDraft = (id: string, draft?: Draft) => {
    const changed = drafts.current.has(id) !== !!draft;
    if (draft) drafts.current.set(id, draft);
    else drafts.current.delete(id);
    if (changed) setDirty(new Set(drafts.current.keys()));
  };

  const removeTab = useCallback((id: string) => {
    const current = tabsRef.current;
    const index = current.findIndex(tab => tab.id === id);
    const neighbor = current[index + 1]?.id || current[index - 1]?.id || "";
    setActiveTab(selected => selected === id ? neighbor : selected);
    setTabs(current => current.filter(tab => tab.id !== id));
  }, [tabsRef]);

  // The native close guard stays armed throughout a sequence of dirty tabs.
  // A failed save returns to that editor, including its conflict dialog.
  const requestClose = useCallback((target?: Tab) => {
    if (pending) return;
    const current = tabsRef.current;
    const tab = target || current.find(item => drafts.current.has(item.id));
    if (tab && drafts.current.has(tab.id)) {
      setActiveTab(tab.id);
      setPending({ tab, closing: target ? undefined : new Set(current.map(item => item.id)) });
    } else if (!target || current.length === 1) {
      void CloseConnectionWindow().catch(report);
    } else {
      removeTab(target.id);
    }
  }, [pending, removeTab, report, tabsRef]);

  const finishClose = async (choice: "save" | "discard") => {
    if (!pending) return false;
    const { tab, closing } = pending;
    const draft = drafts.current.get(tab.id);
    try {
      if (draft && choice === "save" && !await draft.save()) {
        setPending(undefined);
        return false;
      }
      if (choice === "discard") await draft?.discard?.();
      const current = tabsRef.current;
      const next = closing && current.find(item => item.id !== tab.id && closing.has(item.id) && drafts.current.has(item.id));
      // External opens can arrive while a save dialog is in progress.
      if (!next && current.every(item => item.id === tab.id || closing?.has(item.id))) {
        await CloseConnectionWindow();
        return true;
      }
      updateDraft(tab.id);
      removeTab(tab.id);
      if (next) setActiveTab(next.id);
      setPending(next ? { tab: next, closing } : undefined);
      return true;
    } catch (error) {
      setPending(undefined);
      report(error);
      return false;
    }
  };

  useEffect(() => {
    const off = EventsOn("connection:close-requested", () => requestClose());
    return off;
  }, [requestClose]);

  useEffect(() => { void RegisterConnectionWindow().catch(report); }, [report]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event) || hasActiveOverlay() || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "escape" && sidebar && window.innerWidth < 760) { setSidebar(false); return; }
      if (!event.ctrlKey && !event.metaKey) return;
      if (key === "o") void handleOpenMarkdown();
      else if (key === "n") void createMarkdown();
      else if (key === "w") requestClose(active);
      else if (key === "f11" && event.shiftKey) setFocus(value => !value);
      else if (key === "tab" && active) {
        const offset = event.shiftKey ? -1 : 1;
        setActiveTab(tabs[(tabs.indexOf(active) + offset + tabs.length) % tabs.length].id);
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [active, createMarkdown, handleOpenMarkdown, requestClose, sidebar, tabs]);

  const dismissDrawer = () => { if (window.innerWidth < 760) setSidebar(false); };
  const sidebarTitle = t(lang, sidebar ? "collapse" : "showSidebar");
  return <div className="app-shell reader-window" data-theme={themeName}>
    <div className="reader-stage" ref={node => { if (node) node.inert = !!pending; }}>
      {(!focus || !active) && <header className="reader-bar">
        <button className="icon-btn" title={sidebarTitle} aria-label={sidebarTitle} aria-expanded={sidebar}
          onClick={() => setSidebar(value => !value)}><PanelLeft size={16} /></button>
        <button className="icon-btn" title={t(lang, "openDocument") + " (Ctrl+O)"} aria-label={t(lang, "openDocument")}
          onClick={handleOpenMarkdown}><FolderOpen size={16} /></button>
        <div className="reader-tabs" role="tablist" aria-label={t(lang, "openTabs")} onKeyDown={handleTabKeyDown}>
          {tabs.map(tab => <div className="reader-tab" key={tab.id} data-active={tab === active}>
            <button role="tab" title={tab.filePath} aria-selected={tab === active} tabIndex={tab === active ? 0 : -1}
              ref={tab === active ? selected : undefined} onClick={() => setActiveTab(tab.id)}>
              <FileText size={14} /><span>{tab.title}</span>
              {dirty.has(tab.id) && <i aria-label={t(lang, "unsavedChangesHint")} />}
            </button>
            <button title={t(lang, "close") + " (Ctrl+W)"} aria-label={t(lang, "close") + " " + tab.title}
              onClick={() => requestClose(tab)}><X size={13} /></button>
          </div>)}
        </div>
        <button className="icon-btn" title={t(lang, "markdownCreate") + " (Ctrl+N)"} aria-label={t(lang, "markdownCreate")}
          onClick={() => void createMarkdown()}><Plus size={16} /></button>
        <button className="reader-workbench" title={t(lang, "showWorkbench")} aria-label={t(lang, "showWorkbench")}
          onClick={() => void ShowWorkbench().catch(report)}><SquareTerminal size={16} /><span>{t(lang, "showWorkbench")}</span></button>
      </header>}
      <div className="reader-body">
        {((sidebar && !focus) || (ready && !active)) && <>
          {active && <button className="reader-backdrop" aria-label={t(lang, "collapse")} onClick={() => setSidebar(false)} />}
          <aside>
            <Suspense fallback={null}>
              <DocumentPanel active={active} collapsed={false} language={lang} outline={outline ? { ...outline,
                navigate: id => { outline.navigate(id); dismissDrawer(); } } : undefined}
                siblings={files.markdownSiblings} busy={files.markdownSiblingsBusy} error={files.markdownSiblingsError}
                onOpen={(path, match) => { files.handleOpenMarkdownSibling(path, match); dismissDrawer(); }}
                onNew={() => { void createMarkdown(); dismissDrawer(); }} onPick={() => { void handleOpenMarkdown(); dismissDrawer(); }}
                onRefresh={files.refreshMarkdownSiblings} recent={files.recentMarkdown.filter(item => item.source === "local")}
                onOpenRecent={item => { void files.handleOpenRecentMarkdown(item); dismissDrawer(); }} onRemoveRecent={files.handleRemoveRecentMarkdown} />
            </Suspense>
          </aside>
        </>}
        {tabs.map(tab => <main key={tab.id} hidden={tab !== active}>
          <MarkdownViewer documentId={tab.id} filePath={tab.filePath} active={tab === active} visible={tab === active}
            locale={lang} editOnClick editOnOpen={tab.editOnOpen} documentMatch={tab.documentMatch}
            readingIdentity={JSON.stringify(["local", "", tab.filePath])} onSaveCopy={createMarkdown}
            onOpenMarkdownFile={files.openMarkdownTarget} onNotify={notify} onClose={() => requestClose(tab)}
            onToggleFocus={() => setFocus(value => !value)} onOutlineChange={(_, value) => setOutline(value)}
            onDirtyChange={(changed, save, discard) => updateDraft(tab.id, changed ? { save, discard } : undefined)} />
        </main>)}
      </div>
    </div>
    {pending && <UnsavedChangesDialog key={pending.tab.id} title={pending.tab.filePath || pending.tab.title} locale={lang}
      onCancel={() => setPending(undefined)} onSave={() => finishClose("save")} onDiscard={async () => { await finishClose("discard"); }} />}
    <ToastStack toasts={toasts} onDismiss={dismissToast} onPauseChange={setToastsPaused} locale={lang} />
  </div>;
}
