import clsx from 'clsx';
import { useState, useEffect, useRef, useCallback, useLayoutEffect, useMemo, lazy, Suspense, useSyncExternalStore } from 'react';
import { Braces, Maximize, Columns2, GitCompareArrows, History, ListTree, Pencil, RefreshCw, Save, SaveAll, Search, Type, X } from 'lucide-react';
import {
  ExportMarkdownHTML,
  ListRemoteBackups,
  ReadLocalFile,
  ReadLocalMarkdownResourceDataURL,
  ReadRemoteBackup,
  ReadRemoteTextFile,
  ReadRemoteMarkdownResourceDataURL,
  RecreateMarkdownFile,
  ResolveLocalMarkdownLink,
  ResolveRemoteMarkdownLink,
  RestoreRemoteBackup,
  WriteLocalFile,
  WriteRemoteTextFile,
  WriteRemoteTextFileWithBackup,
} from '../../../wailsjs/go/app/App';
import { types } from '../../../wailsjs/go/models';
import type { MarkdownOpenTarget, MarkdownSource, Tab } from '../../types';
import { isWindowsPlatform, writeClipboardText } from '../../utils/clipboard';
import { detectEol, eolLabel, toLf, type Eol } from '../../utils/eol';
import { documentEditorMode, extensionOf, isMarkdownHref, isMarkdownPath, isPdfPath } from '../../utils/textFiles';
import { documentPresentation, needsLightweightMarkdown, textDocumentHeadings, MAX_DOCUMENT_HEADINGS, type DocumentHeading, type DocumentOutline } from '../../utils/documentPresentation';
import { getDocumentAppearance, subscribeDocumentAppearance, updateDocumentAppearance, type DocumentAppearance, type DocumentScrollPosition } from '../../utils/documentReadingState';
import type { JsonValidationResult } from '../../utils/jsonDocuments';
import { MAX_SYNC_JSON_CHARS } from '../../utils/jsonDocumentLimits';
import type { EditorSession, EditorStats, SourceEditorHandle } from './SourceEditor';
import type { RenderedMarkdown } from './markdownRenderer';
import { t } from '../../i18n';
import { hasActiveOverlay } from '../../utils/overlayManager';
import { MermaidDiagrams } from './MermaidDiagrams';
import { findPreviewRanges } from './previewSearch';
import { DocumentSearch } from './DocumentSearch';
import { observeMarkdownImages } from './markdownImages';
import { observeFormulas } from './markdownMath';
import { observeMarkdownCode } from './markdownCode';
import { usePreviewSelection, useReadingPosition } from './useReadingPosition';
import { documentText, insertMarkdownImage, readRecovery, serializeText, useMarkdownAutoSave, useMarkdownDraft, useMarkdownFileWatch } from './localMarkdown';
import { ConfirmDialog } from '../modals/ConfirmDialog';
import { DocumentConflictDialog } from '../modals/DocumentConflictDialog';
import { DiffModal } from './DiffModal';
import { findHeadingElement, headingFragment, headingSlugOf } from '../../utils/markdownHeadings';
import { BrowserOpenURL } from '../../../wailsjs/runtime/runtime';
import { MarkdownAppearance } from './MarkdownAppearance';
import { MarkdownActions, type DocumentPanel } from './MarkdownActions';
import '../../styles/markdown-viewer.css';
import '../../styles/document-page.css';
import { blockAtSource, previewPosition, scrollPreview, sourcePosition } from './sourcePosition';
import { loadEditor, useDocumentStartup, useSuspendedDocument } from './useDocumentStartup';
import { isImeComposing } from '../../utils/ime';
import { takeLaunchRead } from '../../utils/documentLaunch';

// Text browsing and editing share a viewport renderer, loaded on demand.
const SourceEditor = lazy(loadEditor);
const MarkdownLibrary = lazy(() => import('./MarkdownLibrary'));

interface MarkdownViewerProps {
  source?: MarkdownSource;
  filePath?: string;
  remotePath?: string;
  sessionId?: string;
  resolveRemoteSession?: (publish?: boolean) => Promise<string>;
  active?: boolean;
  visible?: boolean;
  locale?: string;
  onClose: () => void;
  onNotify?: (text: string, tone?: 'info' | 'error' | 'success') => void;
  onOpenMarkdownFile?: (target: MarkdownOpenTarget) => void;
  onDirtyChange?: (dirty: boolean, save: () => Promise<boolean>, discard?: () => Promise<void>) => void;
  editOnOpen?: boolean;
  editOnClick?: boolean;
  documentMatch?: Tab['documentMatch'];
  onSaveCopy?: (content: string, copyOf: string, encoding: string) => Promise<void>;
  onDraftChange?: (text: string | null, eol: Eol) => void;
  documentId?: string;
  readingIdentity?: string;
  onToggleFocus?: () => void;
  onOutlineChange?: (documentId: string, outline: DocumentOutline | null) => void;
}

const EMPTY_RENDERED_MARKDOWN: RenderedMarkdown = { html: '', toc: [] };
function documentMarkup(doc: RenderedMarkdown) {
  if (!doc.sections) return { dangerouslySetInnerHTML: { __html: doc.html } };
  // Reuse the first DOM nodes when the rest arrives, including any selected
  // text, completed image reads and highlighter work above the fold.
  return { children: doc.sections.map((html, index) => (
    <div className="md-section" key={index} dangerouslySetInnerHTML={{ __html: html }} />
  )) };
}

const MIN_ZOOM = 0.7;
const MAX_ZOOM = 2.2;
const MIN_TOC_WIDTH = 150;
const MAX_TOC_WIDTH = 320;
const DEFAULT_TOC_WIDTH = 210;
const EMPTY_HEADINGS: DocumentHeading[] = [];
type DocumentConflict = { version: string; disk?: { text: string; eol: Eol; encoding: string } };

function fileEncoding({ content, encoding }: { content: string; encoding?: string }) {
  return encoding || (content.startsWith('\ufeff') ? 'UTF-8 BOM' : 'UTF-8');
}

function diskConflict(document: types.DocumentContent): DocumentConflict {
  const { content, version } = document;
  return { version, disk: { text: toLf(documentText(content)), eol: detectEol(content), encoding: fileEncoding(document) } };
}

let markdownRendererModulePromise: Promise<typeof import('./markdownRenderer')> | null = null;
let jsonDocumentsModulePromise: Promise<typeof import('../../utils/jsonDocumentTasks')> | null = null;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function localPDFURL(filePath: string) {
  return `/__gxshell/document/pdf?path=${encodeURIComponent(filePath)}&v=${Date.now()}`;
}

function remotePDFURL(sessionId: string, remotePath: string) {
  return `/__gxshell/document/remote-pdf?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(remotePath)}&v=${Date.now()}`;
}

function getMarkdownRenderer() {
  if (!markdownRendererModulePromise) markdownRendererModulePromise = import('./markdownRenderer');
  return markdownRendererModulePromise;
}

function getJsonDocuments() {
  if (!jsonDocumentsModulePromise) jsonDocumentsModulePromise = import('../../utils/jsonDocumentTasks');
  return jsonDocumentsModulePromise;
}

function documentErrorMessage(error: unknown, lang: string) {
  const message = String(error);
  if (message.includes('GX_DOCUMENT_NOT_TEXT')) return t(lang, 'documentNotText');
  if (message.includes('GX_DOCUMENT_TASK_FAILED')) return t(lang, 'documentProcessingFailed');
  return message;
}

function initialTocWidth() {
  try {
    const stored = Number(localStorage.getItem('gx:markdownTocWidth'));
    return stored ? clamp(stored, MIN_TOC_WIDTH, MAX_TOC_WIDTH) : DEFAULT_TOC_WIDTH;
  } catch {
    return DEFAULT_TOC_WIDTH;
  }
}

export default function MarkdownViewer({
  source = 'local',
  filePath,
  remotePath,
  sessionId,
  resolveRemoteSession,
  active,
  visible,
  locale = 'en',
  onClose,
  onNotify,
  onOpenMarkdownFile,
  onDirtyChange,
  editOnOpen = false,
  editOnClick,
  documentMatch,
  onSaveCopy,
  onDraftChange,
  documentId,
  readingIdentity,
  onOutlineChange,
  onToggleFocus,
}: MarkdownViewerProps) {
  const isVisible = visible ?? active;
  const [content, setContent] = useState('');
  const [pdfURL, setPdfURL] = useState('');
  const lang = locale || 'en';
  const [draft, setDraft] = useState('');
  const [previewDraft, setPreviewDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [writing, setWriting] = useState(true);
  // Reading an unsaved draft keeps the save/close guard and recovery active.
  const [draftPreview, setDraftPreview] = useState(false);
  const previewingDraft = useRef(false);
  previewingDraft.current = draftPreview;
  const [recovery, setRecovery] = useState<types.DocumentContent | null>(null);
  const [externalChange, setExternalChange] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const imageCount = useRef(0);
  const composing = useRef(false);
  const [imeActive, setImeActive] = useState(false);
  const [manualDraft, setManualDraft] = useState(false);
  const [encoding, setEncoding] = useState('UTF-8');
  const notifyRef = useRef(onNotify);
  notifyRef.current = onNotify;
  const langRef = useRef(lang);
  langRef.current = lang;
  const shownMatch = useRef<Tab['documentMatch']>();
  const pendingHeading = useRef('');
  const editOnOpenRef = useRef(editOnOpen);
  editOnOpenRef.current = editOnOpen;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [conflict, setConflict] = useState<DocumentConflict | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [savingSnapshot, setSavingSnapshot] = useState<{ draft: string; eol: Eol } | null>(null);
  const saving = savingSnapshot !== null;
  const [formatting, setFormatting] = useState(false);
  // One appearance for the whole app. Every viewer reads the same value and
  // patches only the field it changed, so two panes of a split view cannot
  // overwrite each other's settings with a stale copy.
  const appearance = useSyncExternalStore(subscribeDocumentAppearance, getDocumentAppearance);
  const { zoom, leading, width: column } = appearance;
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [library, setLibrary] = useState<DocumentPanel | null>(null);
  const [exporting, setExporting] = useState(false);
  const exportJob = useRef<AbortController | null>(null);
  const pendingEdit = useRef<((editor: SourceEditorHandle) => void) | null>(null);
  const [tocOpen, setTocOpen] = useState(true);
  const [compactReading, setCompactReading] = useState(false);
  const [compactTocOpen, setCompactTocOpen] = useState(false);
  const [tocWidth, setTocWidth] = useState(initialTocWidth);
  const [activeHeading, setActiveHeading] = useState('');
  const [wrapText, setWrapText] = useState(false);
  const { wrapCode = false, wrapSource = true, bodySize = 17 } = appearance;
  const [splitPreview, setSplitPreview] = useState(false);
  const saveRef = useRef<() => Promise<boolean>>(async () => false);
  const dirtyCallbackRef = useRef(onDirtyChange);
  dirtyCallbackRef.current = onDirtyChange;
  // The file's own line ending. `content`/`draft` are always LF because that is
  // the only form the editor works in; this is re-applied on save so editing a
  // CRLF file does not silently rewrite every line in it. `loadedEol` is what
  // was on disk, so switching the indicator counts as an unsaved change.
  const [eol, setEol] = useState<Eol>('lf');
  const [loadedEol, setLoadedEol] = useState<Eol>('lf');
  const draftRef = useRef(draft);
  const eolRef = useRef(eol);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  const saveControllerRef = useRef<AbortController | null>(null);
  const formatControllerRef = useRef<AbortController | null>(null);
  const loadGenerationRef = useRef(0);
  const loadedDocumentRef = useRef<string | null>(null);
  // Fingerprint of the bytes the editor is holding. A save sends it so the
  // backend can tell "the file is what I opened" from "someone rewrote it while
  // this tab sat open", which is how certbot and ansible changes used to be
  // silently overwritten.
  const loadedVersionRef = useRef('');
  const [draftOwner, setDraftOwner] = useState('');
  // A recovered draft can predate the text we loaded for reading. Keep the
  // two versions separate so discarding it also discards its conflict base.
  const recoveryBaseRef = useRef('');
  const currentVersion = () => recoveryBaseRef.current || loadedVersionRef.current;
  const lastSaveBackupRef = useRef(false);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  draftRef.current = draft;
  eolRef.current = eol;

  const [editorStats, setEditorStats] = useState<EditorStats>({ line: 1, column: 1, chars: 0, words: 0, selected: 0 });
  const [searchOpen, setSearchOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [jsonValidation, setJsonValidation] = useState<JsonValidationResult | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [backupsOpen, setBackupsOpen] = useState(false);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [backups, setBackups] = useState<types.RemoteFile[]>([]);
  const [restorePreview, setRestorePreview] = useState<{
    backup: types.RemoteFile;
    content: string;
    eol: Eol;
    backupVersion: string;
    targetVersion: string;
  } | null>(null);
  const restoringRef = useRef(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const backupsRef = useRef<HTMLDivElement>(null);
  const backupRequest = useRef(0);


  const editorRef = useRef<SourceEditorHandle | null>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const viewerMainRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const splitPreviewRef = useRef<HTMLDivElement>(null);
  const contentRootRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const zoomInputRef = useRef<HTMLInputElement>(null);
  const appearanceRef = useRef<HTMLDivElement>(null);
  const appearanceButtonRef = useRef<HTMLButtonElement>(null);
  const outlineCallbackRef = useRef(onOutlineChange);
  outlineCallbackRef.current = onOutlineChange;
  const pendingScroll = useRef<DocumentScrollPosition | null>(null);
  const editingPosition = useRef<DocumentScrollPosition | null>(null);
  const pendingEditorRevealRef = useRef<{ start: number; end: number } | null>(null);
  const committedZoomRef = useRef(zoom);
  const zoomGestureRef = useRef(false);
  const tocResizeRef = useRef<{ pointerId: number; startX: number; startWidth: number; width: number; frame: number } | null>(null);


  const displayPath = source === 'remote' ? remotePath : filePath;
  const documentKey = JSON.stringify([source, displayPath]);
  const editorSession = useMemo<EditorSession & { key: string }>(() => ({ key: documentKey }), [documentKey]);
  const documentTargetRef = useRef({ key: documentKey, source, path: displayPath || '', sessionId: sessionId || '' });
  const fileName = (displayPath || '').split(/[\\/]/).pop() || '';
  const editorMode = documentEditorMode(displayPath || '');
  const jsonMode = editorMode === 'json' || editorMode === 'jsonc' || editorMode === 'jsonl' ? editorMode : null;
  const deferJsonValidation = !!jsonMode && draft.length > MAX_SYNC_JSON_CHARS;
  const markdownMode = isMarkdownPath(displayPath || '');
  const localMarkdown = source === 'local' && markdownMode ? filePath || '' : '';
  const nativeRemoteMarkdown = source === 'remote' && markdownMode && !!resolveRemoteSession ? remotePath || '' : '';
  const recoveryTarget = useMemo(() => {
    if (localMarkdown) return { path: localMarkdown, remote: false };
    if (nativeRemoteMarkdown) return { path: nativeRemoteMarkdown, remote: true };
    return null;
  }, [localMarkdown, nativeRemoteMarkdown]);
  const pdfMode = isPdfPath(displayPath || '');
  const presentation = useMemo(() => documentPresentation(displayPath || '', content), [displayPath, content]);
  const lightweightMarkdown = useMemo(() => markdownMode && needsLightweightMarkdown(content), [markdownMode, content]);
  const lightweightDraft = useMemo(() => markdownMode && needsLightweightMarkdown(draft), [markdownMode, draft]);
  const lightweightRead = draftPreview ? lightweightDraft : lightweightMarkdown;
  const richMarkdown = markdownMode && !lightweightRead;
  // All text previews use the same virtualized renderer.
  const virtualTextPreview = !pdfMode && !richMarkdown;
  const inEditor = editing && !draftPreview;
  const sourceView = inEditor || virtualTextPreview;
  const showWriting = inEditor && writing && markdownMode && !splitPreview && !lightweightDraft;
  const readingText = draftPreview ? draft : content;
  const readImage = useCallback((href: string) => source === 'remote'
    ? ReadRemoteMarkdownResourceDataURL(sessionId || '', displayPath || '', href)
    : ReadLocalMarkdownResourceDataURL(displayPath || '', href), [displayPath, sessionId, source]);
  // Reading and split view share the last render. Saving while the source
  // editor is full width should not parse or highlight a hidden preview.
  const [preview, setPreview] = useState<{ content: string; lang: string; doc: RenderedMarkdown } | null>(null);
  const showSplit = inEditor && markdownMode && splitPreview && !lightweightDraft;
  const previewText = showSplit ? previewDraft : !sourceView && markdownMode ? readingText : null;
  const readingReady = !markdownMode || sourceView || preview?.content === readingText;
  useDocumentStartup(documentId, !!active && !!isVisible && !loading && !error && readingReady, richMarkdown && !editing, sourceView ? editorRef : undefined);
  const visibleDoc = preview && (showSplit || (!sourceView && readingReady)) ? preview.doc : EMPTY_RENDERED_MARKDOWN;
  const suspended = useSuspendedDocument(!isVisible && !loading && !error && !pdfMode && !imageBusy && !imeActive
    && (!editing || markdownMode) && !library && !confirmDiscard && !diffOpen && !conflict && !restorePreview);
  const [outlineDraft, setOutlineDraft] = useState<string | null>(null);
  useEffect(() => {
    if (!suspended) return;
    setPreview(null);
    setOutlineDraft(null);
  }, [suspended]);
  useEffect(() => {
    if (!editing || !markdownMode) { setOutlineDraft(null); return; }
    if (!isVisible) return;
    const timer = window.setTimeout(() => setOutlineDraft(draft), 180);
    return () => window.clearTimeout(timer);
  }, [draft, editing, markdownMode, isVisible]);
  const outlineText = editing && markdownMode ? outlineDraft ?? content : content;
  const textHeadings = useMemo(() => presentation === 'prose' || lightweightMarkdown || (editing && markdownMode)
    ? textDocumentHeadings(outlineText, markdownMode) : EMPTY_HEADINGS, [presentation, lightweightMarkdown, editing, markdownMode, outlineText]);
  const outlineItems = sourceView ? textHeadings : visibleDoc.toc;
  const canShowToc = !loading && !pdfMode && outlineItems.length > 0;
  const outlineInSidebar = !!onOutlineChange;
  const outlineOpen = compactReading ? compactTocOpen : tocOpen;
  const viewerMainStyle = canShowToc && outlineOpen && !outlineInSidebar
    ? ({ '--md-outline-width': `${tocWidth}px` } as React.CSSProperties)
    : undefined;
  const readingColumn = column === 'full' ? '100%' : column === 'wide' ? '64rem' : presentation === 'prose' ? '42em' : '47.5rem';
  const selectPreview = usePreviewSelection(contentRootRef, readingText, !!visibleDoc.partial, !!active && !sourceView);
  const { remember, restore, beforeLayoutChange } = useReadingPosition({
    identity: readingIdentity || JSON.stringify([source, source === 'remote' ? sessionId : '', displayPath]),
    ready: !suspended && !loading && !error && readingReady && !visibleDoc.partial,
    visible: !!isVisible, editing: inEditor, sourceView, revision: visibleDoc,
    layout: JSON.stringify([appearance, wrapText]),
    editor: editorRef, scroller: previewRef, root: contentRootRef, viewer: viewerRef,
  });
  const typeLabel = presentation === 'prose' ? t(lang, 'documentTypeText')
    : presentation === 'plain' ? t(lang, 'documentTypePlain')
      : presentation === 'log' ? t(lang, 'documentTypeLog')
        : markdownMode ? 'Markdown' : pdfMode ? 'PDF'
          : extensionOf(displayPath || '').slice(1).toUpperCase() || fileName;

  useEffect(() => {
    if (!appearanceOpen) return;
    if (!active) { setAppearanceOpen(false); return; }
    zoomInputRef.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !appearanceRef.current?.contains(event.target)) setAppearanceOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setAppearanceOpen(false);
      appearanceButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape, true);
    };
  }, [appearanceOpen, active]);

  useLayoutEffect(() => {
    documentTargetRef.current = { key: documentKey, source, path: displayPath || '', sessionId: sessionId || '' };
    backupRequest.current++;
    setBackups([]);
    setBackupsLoading(false);
    setBackupsOpen(false);
    setRestorePreview(null);
    setRestoreBusy(false);
    setReviewing(false);
    return () => { restoringRef.current = false; backupRequest.current = -1; };
  }, [documentKey, source, displayPath, sessionId]);

  useLayoutEffect(() => {
    setSavingSnapshot(null);
    setDraftPreview(false);
    setWriting(true);
    setReviewing(false);
    setManualDraft(false);
    setImeActive(false);
    setDiffOpen(false);
    setLibrary(null);
    setExporting(false);
    pendingEdit.current = null;
    pendingHeading.current = '';
    pendingScroll.current = null;
    editingPosition.current = null;
    setFormatting(false);
    setRecovery(null);
    setPreview(null);
    setExternalChange(false);
    imageCount.current = 0;
    setImageBusy(false);
    composing.current = false;
    pendingEditorRevealRef.current = null;
    return () => {
      saveControllerRef.current?.abort();
      formatControllerRef.current?.abort();
      exportJob.current?.abort();
      exportJob.current = null;
      saveControllerRef.current = null;
      formatControllerRef.current = null;
      saveInFlightRef.current = null;
    };
  }, [documentKey]);

  useLayoutEffect(() => {
    const viewer = viewerRef.current;
    if (isVisible || !viewer) return;
    // A native selection in a content-visibility:hidden editor makes Chromium
    // repeatedly lay out the hidden document as the next tab changes. Release
    // only this surface's DOM selection. CodeMirror keeps the logical ranges.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && viewer.contains(focused)) focused.blur();
    const selection = window.getSelection();
    if (selection?.anchorNode && viewer.contains(selection.anchorNode)) selection.removeAllRanges();
  }, [isVisible]);

  useLayoutEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const update = () => {
      const width = viewer.clientWidth;
      if (width > 0) setCompactReading(width < 640);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewer);
    return () => observer.disconnect();
  }, [loading, error, suspended]);

  const toggleOutline = () => compactReading ? setCompactTocOpen((open) => !open) : setTocOpen((open) => !open);
  const closeOutline = () => compactReading ? setCompactTocOpen(false) : setTocOpen(false);

  const previewComplete = preview?.content === previewText && preview?.lang === lang && !preview?.doc.partial;
  useEffect(() => {
    if (!isVisible || loading || previewText == null || previewComplete) return;
    const controller = new AbortController();
    const { signal } = controller;
    const show = (doc: RenderedMarkdown) => {
      if (!signal.aborted) setPreview({ content: previewText, lang, doc });
    };
    void getMarkdownRenderer().then(async renderer => {
      if (signal.aborted) return;
      // A few kilobytes can already contain hundreds of short code fences.
      // Let the renderer choose the boundary after it knows the block count.
      const doc = previewText.length > 8 * 1024
        ? await renderer.buildMarkdown(previewText, lang, { signal, first: doc => { if (!showSplit) show(doc); } })
        : await renderer.buildMarkdown(previewText, lang);
      show(doc);
    }).catch(err => { if (!signal.aborted) setError(String(err)); });
    return () => controller.abort();
  }, [previewText, previewComplete, showSplit, isVisible, loading, lang]);

  useEffect(() => {
    if (!editing || !jsonMode || deferJsonValidation) {
      setJsonValidation(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void getJsonDocuments().then(async ({ validateJsonDocument }) => {
        if (cancelled) return;
        const result = await validateJsonDocument(draft, jsonMode);
        if (!cancelled) setJsonValidation(result);
      }).catch(() => { if (!cancelled) setJsonValidation(null); });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [deferJsonValidation, draft, editing, jsonMode]);

  useEffect(() => {
    try {
      localStorage.setItem('gx:markdownTocWidth', String(Math.round(tocWidth)));
    } catch {}
  }, [tocWidth]);

  useLayoutEffect(() => {
    committedZoomRef.current = zoom;
    if (zoomInputRef.current) zoomInputRef.current.value = String(zoom);
    const viewer = viewerRef.current;
    if (!viewer) return;
    viewer.classList.remove('markdown-viewer-zooming');
    viewer.style.removeProperty('--md-live-scale');
  }, [zoom]);

  // Recheck the native window's original route for explicit reads and
  // restores. Publishing a replacement here would reset the active preview.
  const resolveForAction = async () => {
    const id = resolveRemoteSession ? await resolveRemoteSession(false) : sessionId;
    if (!id) throw new Error(t(lang, 'transferReconnectFirst'));
    return id;
  };

  const resetFromDisk = useCallback((loaded: { content: string; version: string; encoding?: string }) => {
    setDraftOwner(documentKey);
    setEncoding(fileEncoding(loaded));
    setManualDraft(false);
    setDraftPreview(false);
    recoveryBaseRef.current = '';
    loadedVersionRef.current = loaded.version;
    // A single-line file has no detectable ending. Use the local platform
    // default for local files; remote hosts are unknown, so keep LF there.
    const fallback: Eol = source === 'local' && isWindowsPlatform() ? 'crlf' : 'lf';
    const detected = detectEol(loaded.content, fallback);
    eolRef.current = detected;
    setEol(detected);
    setLoadedEol(detected);
    const normalized = toLf(documentText(loaded.content));
    setContent(normalized);
    draftRef.current = normalized;
    setDraft(normalized);
    setExternalChange(false);
    setError('');
  }, [source, documentKey]);

  const dirty = editing && (draft !== content || eol !== loadedEol);
  // Undo can return to the old content before a different snapshot finishes
  // writing. Preserve that undo in recovery and process a blur after the write.
  const pendingEdits = dirty || (savingSnapshot !== null && (draft !== savingSnapshot.draft || eol !== savingSnapshot.eol));
  useLayoutEffect(() => {
    if (!pendingEdits) setManualDraft(false);
    if (!pendingEdits && recoveryBaseRef.current) {
      recoveryBaseRef.current = '';
      setExternalChange(false);
    }
  }, [pendingEdits]);
  const clearDraft = useMarkdownDraft(
    // During a path change React still holds the previous editor's text
    // until the new read finishes. Never bind that text to the new path.
    recoveryTarget, pendingEdits, draft, eol, encoding, draftOwner === documentKey && !imeActive ? currentVersion() : '',
    () => onNotify?.(t(lang, 'markdownDraftError'), 'error'),
  );

  const loadFile = useCallback(async (lookup?: () => Promise<string>, initial = false) => {
    const generation = ++loadGenerationRef.current;
    try {
      setLoading(true);
      const readSession = lookup ? await lookup() : sessionId || '';
      if (generation !== loadGenerationRef.current) return;
      if (pdfMode) {
        setPdfURL(source === 'remote'
          ? remotePDFURL(readSession, remotePath || '')
          : localPDFURL(filePath || ''));
        setContent('');
        draftRef.current = '';
        setDraft('');
        loadedVersionRef.current = '';
        setError('');
        return;
      }
      const prefetched = initial && localMarkdown ? takeLaunchRead(localMarkdown) : null;
      const [loaded, recovered] = (prefetched && await prefetched) || await Promise.all([
        source === 'remote'
          ? ReadRemoteTextFile(readSession, remotePath || '')
          : ReadLocalFile(filePath || ''),
        recoveryTarget && initial ? readRecovery(recoveryTarget).catch(() => {
          if (generation === loadGenerationRef.current) notifyRef.current?.(t(langRef.current, 'markdownDraftError'), 'error');
          return null;
        }) : null,
      ]);
      if (generation !== loadGenerationRef.current) return;
      resetFromDisk(loaded);
      if (recoveryTarget && initial) {
        if (recovered?.version && recovered.content !== loaded.content) {
          setRecovery(recovered);
        } else {
          setRecovery(null);
          // A previous session may have finished writing the document just
          // before it exited, leaving an identical recovery record behind.
          if (recovered?.version) void clearDraft();
          if (editOnOpenRef.current && !loaded.content) setEditing(true);
        }
      }
    } catch (err) {
      if (generation !== loadGenerationRef.current) return;
      // A failed reload must leave the open draft available for retry.
      if (lookup) throw err;
      setError(String(err));
    } finally {
      if (generation === loadGenerationRef.current) setLoading(false);
    }
  }, [source, filePath, remotePath, sessionId, pdfMode, localMarkdown, recoveryTarget, resetFromDisk, clearDraft]);

  const reloadFile = () => loadFile(resolveRemoteSession ? resolveForAction : undefined)
    .catch(err => onNotify?.(documentErrorMessage(err, lang), 'error'));

  useEffect(() => {
    const sameDocument = loadedDocumentRef.current === documentKey;
    loadedDocumentRef.current = documentKey;
    // A transport replacement changes where the next save goes, not the draft.
    if (sameDocument && (editingRef.current || saveInFlightRef.current)) {
      setLoading(false);
    } else {
      setActiveHeading('');
      setEditing(false);
      // A discard prompt and a conflict question both belong to the document
      // they were opened for.
      setConfirmDiscard(false);
      setConflict(null);
      setSplitPreview(false);
      void loadFile(undefined, true);
    }
    return () => { loadGenerationRef.current += 1; };
  }, [documentKey, loadFile]);

  useMarkdownFileWatch(localMarkdown, !!isVisible && !loading && !error, {
    version: currentVersion,
    busy: () => !!saveInFlightRef.current || !!imageCount.current || composing.current || conflict !== null || !!library,
    dirty: () => editingRef.current && (draftRef.current !== content || eolRef.current !== loadedEol),
    changed: setExternalChange,
    refresh: (disk) => {
      if (!editingRef.current) beforeLayoutChange();
      resetFromDisk(disk);
      if (recovery?.content === disk.content) {
        setRecovery(null);
        void clearDraft();
      }
    },
    error: (reason) => onNotify?.(documentErrorMessage(reason, lang), 'error'),
  });
  useLayoutEffect(() => {
    if (!dirty || !onDraftChange) return;
    onDraftChange(encoding === 'UTF-8' ? draft : '\ufeff' + draft, eol);
    return () => onDraftChange(null, eol);
  }, [draft, dirty, encoding, eol, onDraftChange]);

  useEffect(() => {
    if (!showSplit || !isVisible) {
      setPreviewDraft(null);
      return;
    }
    if (previewDraft === draft) return;
    if (previewDraft == null) {
      setPreviewDraft(draft);
      return;
    }
    const timer = window.setTimeout(() => setPreviewDraft(draft), 220);
    return () => window.clearTimeout(timer);
  }, [draft, previewDraft, isVisible, showSplit]);

  const captureScroll = useCallback(() => {
    if (sourceView) {
      pendingScroll.current = editorRef.current?.scrollPosition() || null;
    } else if (previewRef.current && contentRootRef.current) {
      pendingScroll.current = previewPosition(previewRef.current, contentRootRef.current, readingText);
    }
  }, [sourceView, readingText]);

  useLayoutEffect(() => {
    const position = pendingScroll.current;
    if (!position || visibleDoc.partial) return;
    if (sourceView) {
      // A lazy editor may not have attached its handle yet.
      if (!editorRef.current) return;
      pendingScroll.current = null;
      editorRef.current.setScrollPosition(position);
      return;
    }
    const scroller = previewRef.current;
    const root = contentRootRef.current;
    if (!readingReady || !scroller || !root) return;
    pendingScroll.current = null;
    scrollPreview(scroller, Array.from(root.querySelectorAll<HTMLElement>('[data-md-from]')), position, readingText);
  }, [editing, sourceView, readingReady, visibleDoc.partial, readingText]);

  const attachEditor = useCallback((handle: SourceEditorHandle | null) => {
    editorRef.current = handle;
    if (!handle) return;
    const action = pendingEdit.current;
    if (action) {
      requestAnimationFrame(() => {
        if (editorRef.current !== handle || pendingEdit.current !== action) return;
        pendingEdit.current = null;
        action(handle);
      });
    }
    const position = pendingScroll.current ?? (editingRef.current ? editingPosition.current : null);
    pendingScroll.current = null;
    if (position) {
      if (editingRef.current) {
        if (!editingPosition.current && !pendingEditorRevealRef.current && position.ratio > 0) {
          const anchor = position.ratio === 1 ? draftRef.current.length : position.anchor;
          handle.revealRange(anchor, anchor);
        }
        editingPosition.current = position;
      }
      handle.setScrollPosition(position);
    } else restore(true);
    // Reveal after restoring the old scroll ratio so the current match wins
    // and ends up centered once the lazy editor has actually mounted.
    const reveal = pendingEditorRevealRef.current;
    if (reveal) {
      handle.revealRange(reveal.start, reveal.end);
      pendingEditorRevealRef.current = null;
    }
  }, [restore]);

  const startEdit = useCallback((live = true) => {
    if (recovery || composing.current || restoreBusy) return;
    if (!inEditor) {
      remember();
      captureScroll();
    }
    if (!editing) {
      draftRef.current = content;
      setDraft(content);
    }
    setWriting(live);
    setSplitPreview(false);
    setDraftPreview(false);
    setEditing(true);
    if (inEditor) requestAnimationFrame(() => editorRef.current?.focus());
  }, [recovery, restoreBusy, inEditor, editing, content, remember, captureScroll]);

  const editFromLibrary = (action: (editor: SourceEditorHandle) => void, manual = false) => {
    setLibrary(null);
    if (recovery || composing.current || saveInFlightRef.current || imageCount.current) return;
    const apply = (editor: SourceEditorHandle) => {
      if (draftRef.current !== draft || eolRef.current !== eol || documentTargetRef.current.key !== documentKey) return;
      if (manual) setManualDraft(true);
      action(editor);
      editor.focus();
    };
    if (inEditor && editorRef.current) apply(editorRef.current);
    else {
      pendingEdit.current = apply;
      startEdit(writing);
    }
  };

  const readDraft = () => {
    if (!inEditor || imageCount.current || composing.current) return;
    captureScroll();
    setSplitPreview(false);
    setDraftPreview(dirty);
    if (!dirty) setEditing(false);
  };

  const editBlock = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!markdownMode || !isVisible || inEditor || recovery || event.button !== 0 || !(event.target instanceof Element)
      || !readingReady) return;
    if (event.target.closest('a,button,input,select,textarea,img,.md-mermaid')) return;
    const block = event.target.closest<HTMLElement>('[data-md-from]');
    if (!block) return;
    const start = sourcePosition(block, readingText, event.clientX, event.clientY);
    if (start == null || start < 0 || start > readingText.length) return;
    event.preventDefault();
    closeSearch();
    pendingEditorRevealRef.current = { start, end: start };
    startEdit();
  };

  const recoverDraft = () => {
    if (!recovery?.version) return;
    const recovered = toLf(documentText(recovery.content));
    setManualDraft(true);
    const ending = detectEol(recovery.content, loadedEol);
    // An external change since the draft was written still needs a conflict
    // check. Never treat the newer version on disk as the draft's base.
    if (recovered !== content || ending !== loadedEol) {
      setExternalChange(loadedVersionRef.current !== recovery.version);
      recoveryBaseRef.current = recovery.version;
    }
    setRecovery(null);
    draftRef.current = recovered;
    eolRef.current = ending;
    setDraft(recovered);
    setEol(ending);
    setEditing(true);
  };

  const addImage = async (file: File) => {
    const target = documentTargetRef.current;
    if (!localMarkdown || !editing || target.key !== documentKey) return null;
    imageCount.current += 1;
    setImageBusy(true);
    try {
      const snippet = await insertMarkdownImage(localMarkdown, file, t(lang, 'markdownImageInvalid'));
      return target === documentTargetRef.current ? snippet : null;
    } catch (reason) {
      if (target === documentTargetRef.current) onNotify?.(reason instanceof Error ? reason.message : String(reason), 'error');
      return null;
    } finally {
      if (target === documentTargetRef.current && --imageCount.current === 0) setImageBusy(false);
    }
  };

  const discardEdit = () => {
    setConfirmDiscard(false);
    formatControllerRef.current?.abort();
    captureScroll();
    draftRef.current = content;
    setDraft(content);
    eolRef.current = loadedEol;
    setEol(loadedEol);
    setEditing(false);
    setDraftPreview(false);
    setSplitPreview(false);
    composing.current = false;
  };

  const cancelEdit = () => {
    if (saveInFlightRef.current || imageCount.current) return;
    // A native window.confirm would be the only one left in the application,
    // and it renders as a browser prompt ("wails.localhost says") rather than
    // as part of the app.
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    discardEdit();
  };
  const cancelEditRef = useRef(cancelEdit);
  cancelEditRef.current = cancelEdit;

  const jsonErrorMessage = (validation: JsonValidationResult) => {
    if (validation.valid) return '';
    return t(lang, 'jsonInvalid', {
      line: String(validation.error.line),
      column: String(validation.error.column),
    });
  };

  const formatJson = async () => {
    if (!jsonMode || formatControllerRef.current || saveInFlightRef.current) return;
    const controller = new AbortController();
    formatControllerRef.current = controller;
    const snapshot = draftRef.current;
    setFormatting(true);
    try {
      const { formatJsonDocument } = await getJsonDocuments();
      const result = await formatJsonDocument(snapshot, jsonMode, controller.signal);
      controller.signal.throwIfAborted();
      if (documentTargetRef.current.key !== documentKey) return;
      if (!editingRef.current || draftRef.current !== snapshot) {
        onNotify?.(t(lang, 'documentFormatChanged'), 'info');
        return;
      }
      if (!result.ok) {
        const validation: JsonValidationResult = { valid: false, error: result.error };
        setJsonValidation(validation);
        onNotify?.(jsonErrorMessage(validation), 'error');
        return;
      }
      draftRef.current = result.text;
      setDraft(result.text);
      setJsonValidation({ valid: true });
      requestAnimationFrame(() => editorRef.current?.focus());
    } catch (err) {
      if (!controller.signal.aborted) onNotify?.(documentErrorMessage(err, lang), 'error');
    } finally {
      if (formatControllerRef.current === controller) {
        formatControllerRef.current = null;
        setFormatting(false);
      }
    }
  };

  // Confirmation binds the write to the version and encoding in the
  // comparison. A missing local file can only be recreated exclusively.
  const save = (confirmed?: DocumentConflict, createBackup = false, automatic = false) => {
    // React state does not update synchronously, so `saving` alone cannot stop
    // two Ctrl+S/click events from starting writes in the same render frame.
    // Every caller joins the one in-flight operation instead.
    if (restoringRef.current || imageCount.current || composing.current) return Promise.resolve(false);
    if (saveInFlightRef.current) return saveInFlightRef.current;
    lastSaveBackupRef.current = createBackup;

    formatControllerRef.current?.abort();
    const controller = new AbortController();
    saveControllerRef.current = controller;

    const snapshot = { draft: draftRef.current, eol: eolRef.current };
    const expectedVersion = confirmed?.version ?? currentVersion();
    const saveEncoding = confirmed?.disk?.encoding ?? encoding;
    // Schedule the body after the ref assignment below. Besides making the
    // same-frame de-duplication explicit, this also guarantees a synchronous
    // backend throw cannot run `finally` before the operation is registered.
    const operation = Promise.resolve().then(async (): Promise<boolean> => {
      try {
        setSavingSnapshot(snapshot);
        if (jsonMode) {
          const { validateJsonDocument } = await getJsonDocuments();
          const validation = await validateJsonDocument(snapshot.draft, jsonMode, controller.signal);
          controller.signal.throwIfAborted();
          if (documentTargetRef.current.key !== documentKey) return false;
          if (draftRef.current === snapshot.draft) setJsonValidation(validation);
          if (!validation.valid) {
            onNotify?.(jsonErrorMessage(validation), 'error');
            return false;
          }
        }
        controller.signal.throwIfAborted();
        const target = documentTargetRef.current;
        if (target.key !== documentKey) return false;
        // Restore the selected line ending on the snapshot written to disk.
        // Resolve the transport after validation, as SSH may have reconnected
        // while a worker was parsing. Newer edits stay in draftRef/eolRef.
        const payload = serializeText(snapshot.draft, snapshot.eol, saveEncoding);
        let writeSession = target.sessionId;
        if (target.source === 'remote' && resolveRemoteSession) {
          writeSession = await resolveRemoteSession();
          if (controller.signal.aborted || documentTargetRef.current.key !== documentKey) return false;
          if (!writeSession || !expectedVersion) {
            onNotify?.(t(lang, !writeSession ? 'documentReconnectRequired' : 'documentVersionMissing'), 'error');
            return false;
          }
        }
        let result: types.DocumentSaveResult;
        if (target.source === 'remote') {
          result = createBackup
            ? await WriteRemoteTextFileWithBackup(writeSession, target.path, payload, expectedVersion, true)
            : await WriteRemoteTextFile(writeSession, target.path, payload, expectedVersion);
        } else if (localMarkdown && !expectedVersion) {
          if (!confirmed) throw new Error(t(lang, 'documentVersionMissing'));
          result = await RecreateMarkdownFile(target.path, payload, saveEncoding);
        } else {
          result = await WriteLocalFile(target.path, payload, expectedVersion);
        }

        if (controller.signal.aborted || documentTargetRef.current.key !== documentKey) return false;
        if (result.conflict) {
          // The file changed on disk while this tab was open. Nothing was
          // written, so the draft is intact; ask which version to keep instead
          // of overwriting the other change without a word.
          if (recoveryTarget) {
            setExternalChange(true);
            // Bind the overwrite decision to the exact bytes displayed, even
            // if another application wrote again after the failed save.
            const disk = await (localMarkdown ? ReadLocalFile(localMarkdown) : ReadRemoteTextFile(writeSession, target.path))
              .catch(() => null);
            if (controller.signal.aborted || documentTargetRef.current.key !== documentKey) return false;
            if (disk) {
              setConflict(diskConflict(disk));
              return false;
            }
          }
          setConflict({ version: result.version });
          return false;
        }
        if (result.saved === false || !result.version) throw new Error(t(lang, 'documentProcessingFailed'));
        setConflict(null);
        recoveryBaseRef.current = '';
        loadedVersionRef.current = result.version;
        setEncoding(saveEncoding);
        setExternalChange(false);

        const stillCurrent = () => draftRef.current === snapshot.draft && eolRef.current === snapshot.eol && !imageCount.current;
        if (recoveryTarget && stillCurrent()) {
          await clearDraft();
          if (controller.signal.aborted || documentTargetRef.current.key !== documentKey) return false;
        }
        const savedCurrentDraft = stillCurrent();
        setContent(snapshot.draft);
        setManualDraft(false);
        setLoadedEol(snapshot.eol);
        if (savedCurrentDraft && previewingDraft.current) {
          setDraftPreview(false);
          setEditing(false);
        } else if (savedCurrentDraft && !markdownMode) {
          captureScroll();
          setEditing(false);
          setSplitPreview(false);
        }
        if (result.historyFailed) onNotify?.(t(lang, 'mdHistoryFailed'), 'error');
        else if (!automatic) onNotify?.(
          result.backupPath
            ? t(lang, 'fileSavedWithBackup', { backup: result.backupPath.split('/').pop() || result.backupPath })
            : t(lang, 'fileSaved'),
          'success',
        );
        // The unsaved-changes dialog may close the tab only when the bytes just
        // written still represent the current draft and EOL selection.
        return savedCurrentDraft;
      } catch (err) {
        if (!controller.signal.aborted) onNotify?.(documentErrorMessage(err, lang), 'error');
        return false;
      } finally {
        if (saveControllerRef.current === controller) {
          saveControllerRef.current = null;
          saveInFlightRef.current = null;
          setSavingSnapshot(null);
        }
      }
    });

    saveInFlightRef.current = operation;
    return operation;
  };
  saveRef.current = save;
  useMarkdownAutoSave({
    path: localMarkdown, mode: appearance.autoSave, dirty: pendingEdits, draft, eol, active: !!active,
    blocked: saving || imageBusy || imeActive || externalChange || !!conflict || reviewing || manualDraft
      || confirmDiscard || diffOpen || !!library || exporting || restoreBusy || !!restorePreview || loading || draftOwner !== documentKey,
    save: () => save(undefined, false, true),
  });

  const reviewExternalChange = async (reload: boolean) => {
    const target = documentTargetRef.current;
    const version = currentVersion();
    const previous = draftRef.current;
    const ending = eolRef.current;
    if (!recoveryTarget || !version || reviewing || saveInFlightRef.current || imageCount.current) return;
    setReviewing(true);
    try {
      const disk = localMarkdown ? await ReadLocalFile(localMarkdown) : await ReadRemoteTextFile(await resolveForAction(), target.path);
      if (documentTargetRef.current !== target || currentVersion() !== version || saveInFlightRef.current || !editingRef.current) return;
      if (draftRef.current !== previous || eolRef.current !== ending || imageCount.current || composing.current) return;
      if (reload && disk.version === conflict?.version) {
        setConflict(null);
        resetFromDisk(disk);
      } else if (disk.version !== version) {
        setConflict(diskConflict(disk));
        lastSaveBackupRef.current = false;
      } else {
        setConflict(null);
        setExternalChange(false);
      }
    } catch (reason) {
      if (target === documentTargetRef.current) onNotify?.(documentErrorMessage(reason, lang), 'error');
    } finally {
      if (target === documentTargetRef.current) setReviewing(false);
    }
  };

  const reloadConflict = () => {
    // Deliberate: the user chose the version on disk over their draft.
    if (localMarkdown || (nativeRemoteMarkdown && conflict?.disk)) void reviewExternalChange(true);
    else {
      setConflict(null);
      void reloadFile();
    }
  };

  const overwriteConflict = async () => {
    if (conflict) await save(conflict, lastSaveBackupRef.current);
  };

  useEffect(() => {
    if (!backupsOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!backupsRef.current?.contains(event.target as Node)) setBackupsOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [backupsOpen]);

  const toggleBackups = async () => {
    if (backupsOpen) {
      setBackupsOpen(false);
      return;
    }
    const target = documentTargetRef.current;
    if (target.source !== 'remote' || !target.sessionId || !target.path) return;
    const request = ++backupRequest.current;
    setBackupsOpen(true);
    setBackupsLoading(true);
    try {
      const id = await resolveForAction();
      if (documentTargetRef.current !== target) return;
      const list = await ListRemoteBackups(id, target.path);
      if (documentTargetRef.current === target && request === backupRequest.current) setBackups(list || []);
    } catch (err) {
      if (documentTargetRef.current === target && request === backupRequest.current) {
        onNotify?.(documentErrorMessage(err, lang), 'error');
        setBackups([]);
      }
    } finally {
      if (documentTargetRef.current === target && request === backupRequest.current) setBackupsLoading(false);
    }
  };

  const previewBackup = async (backup: types.RemoteFile) => {
    const target = documentTargetRef.current;
    if (target.source !== 'remote' || !target.sessionId || !target.path) return;
    setBackupsOpen(false);
    const targetVersion = loadedVersionRef.current;
    const request = ++backupRequest.current;
    try {
      const id = await resolveForAction();
      if (documentTargetRef.current !== target) return;
      const loaded = await ReadRemoteBackup(id, target.path, backup.path);
      if (request !== backupRequest.current || documentTargetRef.current !== target || loadedVersionRef.current !== targetVersion) return;
      if (editingRef.current && (draftRef.current !== content || eolRef.current !== loadedEol)) return;
      setRestorePreview({
        backup, content: toLf(documentText(loaded.content)), eol: detectEol(loaded.content),
        targetVersion, backupVersion: loaded.version,
      });
    } catch (err) {
      onNotify?.(documentErrorMessage(err, lang), 'error');
    }
  };

  const confirmRestoreBackup = async () => {
    if (!restorePreview || restoringRef.current || saveInFlightRef.current || dirty || formatting) return;
    const target = documentTargetRef.current;
    if (target.source !== 'remote' || !target.sessionId || !target.path) return;
    restoringRef.current = true;
    setRestoreBusy(true);
    try {
      const id = await resolveForAction();
      if (!restoringRef.current || documentTargetRef.current !== target || loadedVersionRef.current !== restorePreview.targetVersion) return;
      const restored = await RestoreRemoteBackup(
        id, target.path, restorePreview.backup.path, restorePreview.targetVersion, restorePreview.backupVersion,
      );
      if (documentTargetRef.current !== target) return;
      if (restored.conflict) {
        setRestorePreview(null);
        onNotify?.(t(lang, 'diffRestoreConflict'), 'error');
        return;
      }
      resetFromDisk(restored);
      setEditing(false);
      setDraftPreview(false);
      setSplitPreview(false);
      setRestorePreview(null);
      onNotify?.(t(lang, 'diffBackupRestored', { backup: restorePreview.backup.name }), 'success');
    } catch (err) {
      onNotify?.(documentErrorMessage(err, lang), 'error');
    } finally {
      if (documentTargetRef.current === target) {
        restoringRef.current = false;
        setRestoreBusy(false);
      }
    }
  };

  const needsCloseGuard = dirty || saving || imageBusy;
  useLayoutEffect(() => {
    if (recoveryTarget && needsCloseGuard) dirtyCallbackRef.current?.(true, () => saveRef.current(), clearDraft);
    else dirtyCallbackRef.current?.(needsCloseGuard, () => saveRef.current());
  }, [needsCloseGuard, recoveryTarget, clearDraft]);

  useEffect(() => () => {
    dirtyCallbackRef.current?.(false, () => Promise.resolve(false));
  }, []);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setReplaceOpen(false);
    pendingEditorRevealRef.current = null;
  }, []);

  useEffect(() => {
    if (!active && searchOpen) closeSearch();
  }, [active, searchOpen, closeSearch]);

  // A search result or navigation request can arrive before the lazy editor
  // mounts. attachEditor consumes the pending range after restoring scroll.
  const revealSource = useCallback((target: { start: number; end: number } | null) => {
    const editor = editorRef.current;
    pendingEditorRevealRef.current = editor ? null : target;
    if (target) editor?.revealRange(target.start, target.end);
  }, []);

  const publish = async (print: boolean) => {
    if (exporting || !markdownMode || imageCount.current || composing.current || loading || error) return;
    const controller = new AbortController();
    exportJob.current?.abort();
    exportJob.current = controller;
    setExporting(true);
    try {
      const { buildExport, printDocument } = await import('./markdownExport');
      const { html, missing } = await buildExport({
        text: draft, title: fileName, locale: lang, appearance, readImage,
        signal: controller.signal, lightweight: lightweightDraft,
      });
      controller.signal.throwIfAborted();
      if (print) await printDocument(html, controller.signal);
      else {
        const path = await ExportMarkdownHTML(fileName, html);
        if (!path || controller.signal.aborted) return;
        onNotify?.(t(lang, 'mdExported', { path }), 'success');
      }
      if (missing) onNotify?.(t(lang, 'mdExportImages', { count: String(missing) }), 'info');
    } catch (reason) {
      if (!controller.signal.aborted) onNotify?.(reason instanceof Error ? reason.message : String(reason), 'error');
    } finally {
      if (exportJob.current === controller) setExporting(false);
    }
  };
  const publishRef = useRef(publish);
  publishRef.current = publish;

  const saveCopy = useCallback(() => {
    if (!localMarkdown || loading || error || imageCount.current || composing.current) return;
    void onSaveCopy?.(serializeText(draftRef.current, eolRef.current, encoding), localMarkdown, encoding);
  }, [localMarkdown, loading, error, onSaveCopy, encoding]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposing(e) || composing.current || hasActiveOverlay()) return;
      // The workbench also contains terminals, sidebar filters and forms.
      if (e.target instanceof Element && e.target !== document.body && !viewerRef.current?.contains(e.target)
        && e.target.closest('input,textarea,select,[contenteditable=true],.xterm')) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p' && markdownMode) {
        e.preventDefault();
        e.stopPropagation();
        void publishRef.current(true);
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === '/' && markdownMode && !recovery && !loading && !error) {
        e.preventDefault();
        e.stopPropagation();
        startEdit(inEditor && !showWriting);
      } else if (e.altKey && !e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'z' && sourceView) {
        e.preventDefault();
        e.stopPropagation();
        if (markdownMode) updateDocumentAppearance({ wrapSource: !wrapSource });
        else setWrapText(value => !value);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h' && !pdfMode && !recovery && !loading && !error) {
        e.preventDefault();
        e.stopPropagation();
        if (!inEditor) startEdit(false);
        setReplaceOpen(true);
        openSearch();
      } else if ((e.key === 'F3' && !searchOpen) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) {
        e.preventDefault();
        e.stopPropagation();
        openSearch();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !inEditor && !pdfMode) {
        const target = e.target;
        const nativeSelectionTarget = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
        if (!nativeSelectionTarget && virtualTextPreview && editorRef.current) {
          editorRef.current.selectAll();
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        const root = contentRootRef.current;
        if (!nativeSelectionTarget && root) {
          selectPreview();
          e.preventDefault();
          e.stopPropagation();
        }
      } else if (e.key === 'Escape' && backupsOpen) {
        e.preventDefault();
        e.stopPropagation();
        setBackupsOpen(false);
      } else if (e.key === 'Escape' && searchOpen) {
        closeSearch();
        if (markdownMode && editing) {
          e.preventDefault();
          e.stopPropagation();
          editorRef.current?.focus();
        }
      } else if (e.key === 'Escape' && compactReading && compactTocOpen) {
        e.preventDefault();
        setCompactTocOpen(false);
      } else if (e.key === 'Escape' && draftPreview) {
        e.preventDefault();
        e.stopPropagation();
        startEdit(writing);
      } else if (e.key === 'Escape' && markdownMode && editing && !appearanceOpen && !editorRef.current?.hasMultipleSelections()
        && !viewerRef.current?.querySelector('.cm-panel, .md-actions-popover, .md-writing-tools:not([hidden])')) {
        e.preventDefault();
        e.stopPropagation();
        cancelEditRef.current();
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's' && markdownMode && (e.shiftKey ? localMarkdown && onSaveCopy : editing)) {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) saveCopy();
        else void saveRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, backupsOpen, compactReading, compactTocOpen, editing, inEditor, writing, showWriting, draftPreview, pdfMode, virtualTextPreview, sourceView, markdownMode, wrapSource, recovery, loading, error, startEdit, searchOpen, openSearch, closeSearch, selectPreview, localMarkdown, appearanceOpen, onSaveCopy, saveCopy]);

  const followHeading = useCallback((id: string, inSource: boolean) => {
    if (!id) return;
    if (inSource) {
      // Use the current text even if the outline's debounce has not elapsed.
      const heading = textDocumentHeadings(draftRef.current, true).find(item => item.id === id);
      if (heading?.from == null) return;
      revealSource({ start: heading.from, end: heading.from });
    } else {
      const el = findHeadingElement(contentRootRef.current, id);
      if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      else if (visibleDoc.partial) pendingHeading.current = id;
    }
  }, [visibleDoc.partial, revealSource]);

  useEffect(() => {
    if (!pendingHeading.current || visibleDoc.partial || !readingReady || !isVisible) return;
    followHeading(pendingHeading.current, sourceView);
    pendingHeading.current = '';
  }, [followHeading, isVisible, readingReady, sourceView, visibleDoc.partial]);

  // Folder search targets saved line numbers. Do not change an existing
  // editor's text or mode when its draft has diverged since the scan.
  useEffect(() => {
    if (!documentMatch || shownMatch.current === documentMatch || !active || !readingReady || visibleDoc.partial
      || loading || error || draftOwner !== documentKey || composing.current) return;
    const text = editing ? draft : content;
    const frame = requestAnimationFrame(() => {
      shownMatch.current = documentMatch;
      if ('heading' in documentMatch) {
        followHeading(documentMatch.heading, sourceView);
        return;
      }
      const { line, text: needle } = documentMatch;
      let from = 0;
      for (let i = 1; i < line; i++) {
        const next = text.indexOf('\n', from);
        if (next < 0) { from = text.length; break; }
        from = next + 1;
      }
      const end = text.indexOf('\n', from);
      const column = text.slice(from, end < 0 ? text.length : end).indexOf(needle);
      if (column < 0) notifyRef.current?.(t(langRef.current, 'mdSearchMoved'), 'info');
      const start = from + Math.max(0, column);
      if (sourceView) {
        revealSource({ start, end: column < 0 ? start : start + needle.length });
        return;
      }
      const root = contentRootRef.current;
      if (!root) return;
      const block = blockAtSource(Array.from(root.querySelectorAll<HTMLElement>('[data-md-from]')), start);
      if (!block) return;
      const occurrence = text.slice(Number(block.dataset.mdFrom), start).split(needle).length - 1;
      const range = column < 0 ? null : findPreviewRanges(block, needle, occurrence + 1, { matchCase: true })[occurrence];
      if (range) {
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      const scroller = previewRef.current;
      if (scroller) {
        const top = (range || block).getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        scroller.scrollTop += top - scroller.clientHeight / 2;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [documentMatch, active, readingReady, visibleDoc.partial, loading, error, draftOwner, documentKey, editing, draft, content, sourceView, followHeading, revealSource]);

  const splitBlocks = useRef<HTMLElement[]>([]);
  const syncSplitPreviewScroll = useCallback(() => {
    if (!splitPreview) return;
    const targetEl = splitPreviewRef.current;
    const handle = editorRef.current;
    if (!targetEl || !handle) return;
    const position = handle.scrollPosition();
    if (position) scrollPreview(targetEl, splitBlocks.current, position, draftRef.current);
  }, [splitPreview]);

  useLayoutEffect(() => {
    if (!showSplit || !splitPreviewRef.current) return;
    splitBlocks.current = Array.from(splitPreviewRef.current.querySelectorAll<HTMLElement>('[data-md-from]'));
    const frame = requestAnimationFrame(syncSplitPreviewScroll);
    return () => { cancelAnimationFrame(frame); splitBlocks.current = []; };
  }, [showSplit, visibleDoc.html, syncSplitPreviewScroll]);

  const openLink = useCallback(async (href: string, inSource = true) => {
    if (!isVisible || !markdownMode) return;
    if (href.startsWith('#')) {
      followHeading(headingFragment(href), inSource);
      return;
    }
    if (/^(https?:|mailto:)/i.test(href)) {
      void BrowserOpenURL(href);
      return;
    }
    if (!isMarkdownHref(href)) {
      onNotify?.(t(lang, 'documentLinkUnsupported'), 'info');
      return;
    }
    const heading = headingFragment(href);
    const fragment = heading ? { heading } : {};
    try {
      if (source === 'remote') {
        const path = await ResolveRemoteMarkdownLink(remotePath || '', href);
        if (sessionId) onOpenMarkdownFile?.({ source, sessionId, path, ...fragment });
      } else {
        const path = await ResolveLocalMarkdownLink(filePath || '', href);
        onOpenMarkdownFile?.({ source, path, ...fragment });
      }
    } catch (err) {
      onNotify?.(String(err), 'error');
    }
  }, [filePath, followHeading, isVisible, lang, markdownMode, onNotify, onOpenMarkdownFile, remotePath, sessionId, source]);

  const onContentClick = useCallback(async (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isVisible || !markdownMode) return;
    if (!(e.target instanceof Element)) return;

    const copyBtn = e.target.closest('[data-code-copy]');
    if (copyBtn) {
      e.preventDefault();
      const code = copyBtn.closest('.md-code-block')?.querySelector('code')?.textContent || '';
      try {
        await writeClipboardText(code);
        onNotify?.(t(lang, 'copyToClipboard'), 'success');
      } catch {
        onNotify?.(t(lang, 'copyFailed'), 'error');
      }
      return;
    }

    const anchor = e.target.closest<HTMLAnchorElement>('a[href]');
    if (!anchor) return;
    // Even a bare relative href would navigate the entire WebView away.
    e.preventDefault();
    const href = anchor.getAttribute('href') || '';
    const local = anchor.dataset.mdLink;
    await openLink(href === '#' && local && isMarkdownHref(local) ? local : href, false);
  }, [isVisible, lang, markdownMode, onNotify, openLink]);

  const jumpToHeading = useCallback((id: string) => {
    const heading = textHeadings.find((item) => item.id === id);
    if (sourceView && heading?.from != null) {
      revealSource({ start: heading.from, end: heading.from });
      setActiveHeading(id);
    } else {
      const el = findHeadingElement(contentRootRef.current, id);
      el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    if (compactReading) setCompactTocOpen(false);
  }, [compactReading, sourceView, textHeadings, revealSource]);

  const onSourceScroll = useCallback(() => {
    remember();
    syncSplitPreviewScroll();
    if (!isVisible || (!inEditor && !textHeadings.length)) return;
    const position = editorRef.current?.scrollPosition();
    if (!position) return;
    if (inEditor) editingPosition.current = position;
    if (!textHeadings.length) return;
    let low = 0;
    let high = textHeadings.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (textHeadings[mid].from! <= position.anchor) low = mid;
      else high = mid - 1;
    }
    setActiveHeading(textHeadings[low].id);
  }, [remember, syncSplitPreviewScroll, textHeadings, isVisible, inEditor]);

  useEffect(() => {
    if (!active) return;
    outlineCallbackRef.current?.(documentId || documentKey, canShowToc ? {
      items: outlineItems,
      activeId: activeHeading || outlineItems[0]?.id || '',
      navigate: jumpToHeading,
      truncated: sourceView && textHeadings.length >= MAX_DOCUMENT_HEADINGS,
    } : null);
  }, [active, documentId, documentKey, canShowToc, outlineItems, activeHeading, jumpToHeading, textHeadings.length, sourceView]);

  useEffect(() => {
    if (!active) return;
    return () => outlineCallbackRef.current?.(documentId || documentKey, null);
  }, [active, documentId, documentKey]);

  const previewZoom = useCallback((next: number) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const ratio = next / committedZoomRef.current;
    viewer.style.setProperty('--md-live-scale', String(ratio));
    viewer.classList.add('markdown-viewer-zooming');
  }, []);

  const onZoomPointerDown = useCallback((e: React.PointerEvent<HTMLInputElement>) => {
    beforeLayoutChange();
    zoomGestureRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  }, [beforeLayoutChange]);

  const commitZoomGesture = useCallback((input: HTMLInputElement) => {
    zoomGestureRef.current = false;
    const next = clamp(Number(input.value), MIN_ZOOM, MAX_ZOOM);
    if (next === committedZoomRef.current) {
      const viewer = viewerRef.current;
      viewer?.classList.remove('markdown-viewer-zooming');
      viewer?.style.removeProperty('--md-live-scale');
      restore();
      return;
    }
    updateDocumentAppearance({ zoom: next });
  }, [restore]);

  const cancelZoomGesture = useCallback((input: HTMLInputElement) => {
    zoomGestureRef.current = false;
    input.value = String(committedZoomRef.current);
    const viewer = viewerRef.current;
    viewer?.classList.remove('markdown-viewer-zooming');
    viewer?.style.removeProperty('--md-live-scale');
    restore();
  }, [restore]);

  const onTocResizeStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    tocResizeRef.current = { pointerId: e.pointerId, startX: e.clientX, startWidth: tocWidth, width: tocWidth, frame: 0 };
  }, [tocWidth]);

  const onTocResizeMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = tocResizeRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    drag.width = clamp(drag.startWidth + e.clientX - drag.startX, MIN_TOC_WIDTH, MAX_TOC_WIDTH);
    if (drag.frame) return;
    drag.frame = requestAnimationFrame(() => {
      const current = tocResizeRef.current;
      if (!current) return;
      current.frame = 0;
      viewerMainRef.current?.style.setProperty('--md-outline-width', `${current.width}px`);
    });
  }, []);

  const finishTocResize = useCallback((e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const drag = tocResizeRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (drag.frame) cancelAnimationFrame(drag.frame);
    tocResizeRef.current = null;
    const width = cancelled ? tocWidth : drag.width;
    viewerMainRef.current?.style.setProperty('--md-outline-width', `${width}px`);
    if (!cancelled && width !== tocWidth) setTocWidth(width);
  }, [tocWidth]);

  useEffect(() => {
    const root = contentRootRef.current;
    const scroller = showSplit ? splitPreviewRef.current : previewRef.current;
    if (!isVisible || !markdownMode || !root || !displayPath || !scroller) return;
    const stopCode = observeMarkdownCode(root, scroller);
    const stopMath = observeFormulas(root, scroller);
    const stopImages = observeMarkdownImages(root, scroller, readImage);
    return () => { stopImages?.(); stopCode?.(); stopMath?.(); };
  }, [displayPath, isVisible, markdownMode, readImage, inEditor, loading, showSplit, visibleDoc.html]);

  useEffect(() => {
    const scroller = previewRef.current;
    const root = contentRootRef.current;
    if (!isVisible || !scroller || !root || !canShowToc || inEditor) {
      if ((inEditor || virtualTextPreview) && textHeadings.length) return;
      setActiveHeading('');
      return;
    }
    let frame = 0;
    let headings: Array<{ id: string; top: number }> = [];
    const measureHeadings = () => {
      headings = Array.from(root.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]'))
        // The slug, not the prefixed DOM id: `activeHeading` is compared
        // against the outline entries, which are keyed by slug.
        .map((heading) => ({ id: headingSlugOf(heading), top: heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop }));
    };
    const updateActiveHeading = () => {
      frame = 0;
      if (!headings.length) {
        setActiveHeading('');
        return;
      }
      const target = scroller.scrollTop + 96;
      let low = 0;
      let high = headings.length - 1;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (headings[mid].top <= target) low = mid;
        else high = mid - 1;
      }
      setActiveHeading(headings[low].id);
    };
    const scheduleUpdate = () => {
      if (!frame) frame = requestAnimationFrame(updateActiveHeading);
    };
    const resizeObserver = new ResizeObserver(() => {
      measureHeadings();
      scheduleUpdate();
    });
    measureHeadings();
    updateActiveHeading();
    resizeObserver.observe(root);
    scroller.addEventListener('scroll', scheduleUpdate, { passive: true });
    return () => {
      resizeObserver.disconnect();
      scroller.removeEventListener('scroll', scheduleUpdate);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [canShowToc, inEditor, isVisible, visibleDoc.html, zoom, virtualTextPreview, textHeadings.length]);

  if (suspended) return null;
  if (loading) return <div className="markdown-viewer-loading">{t(lang, "loading")}</div>;
  if (error) return <div className="markdown-viewer-error">{documentErrorMessage(error, lang)}</div>;

  return (
    <div
      className={clsx('markdown-viewer', compactReading && 'markdown-viewer-compact')}
      ref={viewerRef}
      data-active={active ? 'true' : 'false'}
      data-visible={isVisible ? 'true' : 'false'}
      data-document-path={displayPath}
      data-presentation={presentation}
      data-md-font={markdownMode ? appearance.font : undefined}
      data-wrap-code={markdownMode && wrapCode || undefined}
      data-theme={markdownMode && appearance.paper !== 'auto' ? appearance.paper : undefined}
      style={markdownMode ? { '--md-size': bodySize + 'px', '--md-leading': leading } as React.CSSProperties : undefined}
    >
      {/* Keep file type and reading actions in their own row. */}
      <div className="markdown-viewer-toolbar">
        {markdownMode && !lightweightDraft ? <div role="group" className="md-modes" aria-label={t(lang, 'mdView')}>
          <button type="button" aria-pressed={!inEditor} disabled={imageBusy || saving || restoreBusy}
            onClick={readDraft}>{t(lang, 'mdRead')}</button>
          <button type="button" aria-pressed={showWriting} disabled={!!recovery || restoreBusy}
            title={t(lang, 'documentEdit')} onClick={() => startEdit(true)}>{t(lang, 'mdWrite')}</button>
          <button type="button" aria-pressed={inEditor && !showWriting} disabled={!!recovery || restoreBusy}
            title={t(lang, 'mdSwitchSource')} onClick={() => startEdit(false)}>{t(lang, 'mdSource')}</button>
        </div> : <span className="markdown-viewer-toolbar-name" title={displayPath || ''}>{typeLabel}</span>}
        <span className="markdown-viewer-toolbar-spacer" />
        {!pdfMode && <div className="markdown-viewer-appearance" ref={appearanceRef}>
          <button
            ref={appearanceButtonRef}
            type="button"
            className={clsx('markdown-viewer-appearance-button', appearanceOpen && 'active')}
            onClick={() => setAppearanceOpen((open) => !open)}
            aria-label={t(lang, 'documentAppearance')}
            title={t(lang, 'documentAppearance')}
            aria-expanded={appearanceOpen}
            aria-haspopup="dialog"
          ><Type size={15} /><span>{Math.round(zoom * 100)}%</span></button>
          {appearanceOpen && <div className="markdown-appearance-popover" role="dialog" aria-label={t(lang, 'documentAppearance')}>
            <div className="markdown-appearance-label">
              <span>{t(lang, 'documentZoom')}</span>
              <button
                type="button"
                className="markdown-viewer-zoom-reset"
                onClick={() => { beforeLayoutChange(); updateDocumentAppearance({ zoom: 1 }); }}
                title={t(lang, 'documentZoomResetTitle')}
                aria-label={t(lang, 'documentZoomReset')}
              >{Math.round(zoom * 100)}%</button>
            </div>
            <input
              ref={zoomInputRef}
              type="range"
              className="markdown-viewer-zoom"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={0.05}
              defaultValue={zoom}
              aria-label={t(lang, 'documentZoom')}
              title={t(lang, 'documentZoomPercent', { percent: String(Math.round(zoom * 100)) })}
              onPointerDown={onZoomPointerDown}
              onInput={(e) => {
                const next = Number(e.currentTarget.value);
                e.currentTarget.title = t(lang, 'documentZoomPercent', { percent: String(Math.round(next * 100)) });
                if (zoomGestureRef.current) previewZoom(next);
              }}
              onChange={(e) => {
                if (!zoomGestureRef.current) {
                  beforeLayoutChange();
                  updateDocumentAppearance({ zoom: Number(e.currentTarget.value) });
                }
              }}
              onPointerUp={(e) => commitZoomGesture(e.currentTarget)}
              onPointerCancel={(e) => cancelZoomGesture(e.currentTarget)}
            />
            {((!editing && presentation === 'prose') || richMarkdown) && <>
              <label className="markdown-appearance-label">
                <span>{t(lang, 'documentLineHeight')}</span>
                <select aria-label={t(lang, 'documentLineHeight')} value={leading} onChange={(event) => { beforeLayoutChange(); updateDocumentAppearance({ leading: Number(event.target.value) }); }}>
                  <option value={1.5}>{t(lang, 'documentLeadingCompact')}</option>
                  <option value={1.85}>{t(lang, 'documentLeadingNormal')}</option>
                  <option value={2.1}>{t(lang, 'documentLeadingRelaxed')}</option>
                </select>
              </label>
              <label className="markdown-appearance-label">
                <span>{t(lang, 'documentLineWidth')}</span>
                <select aria-label={t(lang, 'documentLineWidth')} value={column} onChange={(event) => { beforeLayoutChange(); updateDocumentAppearance({ width: event.target.value as DocumentAppearance['width'] }); }}>
                  <option value="comfortable">{t(lang, 'documentWidthComfortable')}</option>
                  <option value="wide">{t(lang, 'documentWidthWide')}</option>
                  <option value="full">{t(lang, 'documentWidthFull')}</option>
                </select>
              </label>
            </>}
            {markdownMode && <MarkdownAppearance locale={lang} appearance={appearance}
              change={patch => { beforeLayoutChange(); updateDocumentAppearance(patch); }} />}
            {!markdownMode && (editing || presentation !== 'prose') && <label className="markdown-appearance-label">
              <span>{t(lang, 'wrapText')}</span>
              <input type="checkbox" checked={wrapText} onChange={() => { beforeLayoutChange(); setWrapText(value => !value); }} />
            </label>}
          </div>}
        </div>}
        {!pdfMode && <button
          type="button"
          onClick={openSearch}
          className={clsx('markdown-viewer-tbtn', searchOpen && 'active')}
          title={`${t(lang, 'find')} (Ctrl+F)`}
          aria-label={t(lang, 'find')}
        ><Search size={15} /></button>}
        {!pdfMode && !outlineInSidebar && canShowToc && <button
          onClick={toggleOutline}
          className={clsx('markdown-viewer-tbtn', outlineOpen && canShowToc && 'active')}
          disabled={!canShowToc}
          aria-expanded={outlineOpen && canShowToc}
          title={t(lang, "outline")}
        >
          <ListTree size={15} />
        </button>}
        {markdownMode && onToggleFocus && <button type="button" className="markdown-viewer-tbtn" onClick={onToggleFocus}
          title={t(lang, 'mdZen')} aria-label={t(lang, 'mdZen')}><Maximize size={14} /></button>}
        {localMarkdown && onSaveCopy && (
          <button type="button" className="markdown-viewer-tbtn" disabled={imageBusy}
            onClick={saveCopy} title={`${t(lang, 'markdownSaveCopy')} (Ctrl+Shift+S)`} aria-label={t(lang, 'markdownSaveCopy')}>
            <SaveAll size={15} />
          </button>
        )}
        {markdownMode && !lightweightDraft && inEditor && (
          <button
            onClick={() => { setWriting(false); setSplitPreview(v => !v); }}
            className={clsx('markdown-viewer-tbtn', splitPreview && 'active')}
            title={t(lang, 'documentSplitPreview')}
          >
            <Columns2 size={15} />
          </button>
        )}
        {jsonMode && editing && (
          <button onClick={formatJson} className="markdown-viewer-tbtn" disabled={formatting || saving} title={t(lang, 'formatJson')}>
            <Braces size={15} />
          </button>
        )}
        {!pdfMode && source === 'remote' && (
          <div className="markdown-viewer-backups" ref={backupsRef}>
            <button
              type="button"
              onClick={() => { void toggleBackups(); }}
              className={clsx('markdown-viewer-tbtn', backupsOpen && 'active')}
              disabled={dirty || formatting || saving || restoreBusy || loading || !!error || !!recovery}
              title={t(lang, dirty ? 'diffSaveDraftFirst' : 'diffBackups')}
              aria-label={t(lang, 'diffBackups')}
              aria-expanded={backupsOpen}
            >
              <History size={15} />
            </button>
            {backupsOpen && (
              <div className="markdown-backups-popover" role="menu" aria-label={t(lang, 'diffBackups')}>
                <div className="markdown-backups-title">{t(lang, 'diffBackups')}</div>
                {backupsLoading ? (
                  <div className="markdown-backups-empty">{t(lang, 'loading')}</div>
                ) : backups.length === 0 ? (
                  <div className="markdown-backups-empty">{t(lang, 'diffNoBackups')}</div>
                ) : (
                  <div className="markdown-backups-list">
                    {backups.map((item) => (
                      <button
                        key={item.path}
                        type="button"
                        role="menuitem"
                        className="markdown-backup-row"
                        onClick={() => { void previewBackup(item); }}
                      >
                        <span className="truncate">{item.name.split('.bak.').pop() || item.name}</span>
                        <small>{Math.max(1, Math.round(item.size / 1024))} KB</small>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {markdownMode && <MarkdownActions locale={lang} active={!!active} local={!!localMarkdown} autoSave={appearance.autoSave}
          busy={saving || imageBusy || restoreBusy || imeActive || !!recovery} exporting={exporting}
          show={setLibrary} publish={publish} />}
        {pdfMode ? (
          <>
            <button onClick={() => { beforeLayoutChange(); void reloadFile(); }} className="markdown-viewer-tbtn" title={t(lang, 'refresh')}>
              <RefreshCw size={15} />
            </button>
            <button onClick={onClose} className="markdown-viewer-tbtn" title={t(lang, 'close')}>
              <X size={15} />
            </button>
          </>
        ) : editing ? (
          <>
            <button
              type="button"
              onClick={() => setDiffOpen(true)}
              className="markdown-viewer-tbtn"
              disabled={!dirty || saving || formatting || imageBusy}
              title={t(lang, 'diffPreviewSave')}
              aria-label={t(lang, 'diffPreviewSave')}
            >
              <GitCompareArrows size={15} />
            </button>
            <button onClick={() => { void save(); }} className="markdown-viewer-tbtn" disabled={saving || formatting || imageBusy || jsonValidation?.valid === false} title={`${t(lang, 'save')} (Ctrl+S)`}>
              <Save size={15} />
            </button>
            <button onClick={cancelEdit} className="markdown-viewer-tbtn" disabled={saving || imageBusy} title={t(lang, localMarkdown ? 'markdownReadingMode' : 'cancel')}>
              <X size={15} />
            </button>
          </>
        ) : (
          <>
            {(!markdownMode || lightweightDraft) && <button onClick={() => startEdit(false)} disabled={!!recovery} className="markdown-viewer-tbtn" title={t(lang, 'documentEdit')}>
              <Pencil size={15} />
            </button>}
            <button onClick={() => { beforeLayoutChange(); void reloadFile(); }} className="markdown-viewer-tbtn" title={t(lang, 'refresh')}>
              <RefreshCw size={15} />
            </button>
            <button onClick={onClose} className="markdown-viewer-tbtn" title={t(lang, 'close')}>
              <X size={15} />
            </button>
          </>
        )}
      </div>

      {library && localMarkdown && <Suspense fallback={<div role="status" className="markdown-file-notice">{t(lang, 'loading')}</div>}>
        <MarkdownLibrary key={documentKey} panel={library} path={localMarkdown} draft={draft} eol={eol} locale={lang}
          edit={editFromLibrary} close={() => setLibrary(null)} />
      </Suspense>}
      {recovery && (
        <div className="markdown-file-notice" role="status">
          <span>{t(lang, 'markdownDraftAvailable')}</span>
          <button type="button" onClick={recoverDraft}>{t(lang, 'markdownDraftRecover')}</button>
          <button type="button" onClick={() => { void clearDraft(); setRecovery(null); }}>{t(lang, 'markdownDraftDelete')}</button>
        </div>
      )}
      {externalChange && dirty && (
        <div className="markdown-file-notice" role="status">
          <span>{t(lang, 'markdownExternalChange')}</span>
          <button type="button" disabled={saving || reviewing || imageBusy} onClick={() => { void reviewExternalChange(false); }}>{t(lang, 'markdownReviewChange')}</button>
        </div>
      )}
      {!pdfMode && <DocumentSearch
        lang={lang} open={!!active && searchOpen} inEditor={inEditor} replaceOpen={replaceOpen}
        searchInputRef={searchInputRef} toggleReplace={() => setReplaceOpen(value => !value)} closeSearch={closeSearch}
        previewRoot={contentRootRef} partial={!!visibleDoc.partial} source={searchOpen && sourceView ? (editing ? draft : content) : null}
        reveal={revealSource}
        replace={changes => {
          if (composing.current || restoreBusy || draft !== draftRef.current) return;
          editorRef.current?.replaceRanges(changes);
        }}
      />}

      <div ref={viewerMainRef} className={clsx('markdown-viewer-main', canShowToc && outlineOpen && !outlineInSidebar && 'with-toc')} style={viewerMainStyle}>
        {canShowToc && outlineOpen && !outlineInSidebar && (
          <aside className="markdown-viewer-outline">
            <div className="markdown-outline-header">
              <span>{t(lang, "outline")}</span>
              <button className="markdown-outline-close" onClick={closeOutline} title={t(lang, "hideOutline")}>
                <X size={13} />
              </button>
            </div>
            <div className="markdown-outline-list">
              {outlineItems.map((item) => (
                <button
                  key={item.id}
                  className={clsx('markdown-outline-item', activeHeading === item.id && 'active')}
                  style={{ paddingLeft: 8 + (item.depth - 1) * 10 }}
                  title={item.text}
                  onClick={() => jumpToHeading(item.id)}
                >
                  {item.text}
                </button>
              ))}
            </div>
            <div
              className="markdown-outline-resizer"
              onPointerDown={onTocResizeStart}
              onPointerMove={onTocResizeMove}
              onPointerUp={(e) => finishTocResize(e)}
              onPointerCancel={(e) => finishTocResize(e, true)}
            />
          </aside>
        )}

        {pdfMode ? (
          <div className="pdf-viewer-content">
            {pdfURL && <iframe className="pdf-viewer-frame" src={pdfURL} title={displayPath || 'PDF document'} />}
          </div>
        ) : sourceView ? (
          <div
            className={clsx('markdown-viewer-edit-shell', !editing && 'text-document-virtual', editing && splitPreview && !lightweightDraft && 'markdown-viewer-edit-split')}
            onCompositionStart={() => { composing.current = true; setImeActive(true); }}
            onCompositionEnd={() => { composing.current = false; setImeActive(false); }}
          >
            <Suspense fallback={<div className="markdown-viewer-loading">{t(lang, 'loading')}</div>}>
              <SourceEditor
                key={editing ? 'edit' : 'preview'}
                handleRef={attachEditor}
                locale={lang}
                session={editing && markdownMode ? editorSession : undefined}
                writing={showWriting}
                readImage={readImage}
                onOpenLink={markdownMode ? openLink : undefined}
                focusParagraph={appearance.focusParagraph}
                typewriter={editing && markdownMode && appearance.typewriter}
                value={editing ? draft : content}
                readOnly={!editing || restoreBusy}
                autoFocus={!!active && !searchOpen && !library && !conflict && !confirmDiscard && !diffOpen && !restorePreview}
                ariaLabel={!editing ? t(lang, 'documentReadOnlyPreview') : undefined}
                onChange={(next) => {
                  if (!editing) return;
                  draftRef.current = next;
                  setDraft(next);
                }}
                onEnding={next => { eolRef.current = next; setEol(next); }}
                onSave={save}
                onImage={localMarkdown && editing ? addImage : undefined}
                onStats={editing ? setEditorStats : undefined}
                onScroll={onSourceScroll}
                // The base font size is scaled by the same zoom slider the
                // preview uses, so both modes track one control.
                fontSize={Math.round((showWriting ? bodySize : !editing && presentation === 'prose' ? 17 : 14) * zoom)}
                wrap={markdownMode ? showWriting || wrapSource : (!editing && presentation === 'prose') || wrapText}
                mode={editorMode}
                sourcePath={displayPath}
                presentation={presentation}
                headings={editing ? EMPTY_HEADINGS : textHeadings}
                lineHeight={showWriting || (!editing && presentation === 'prose') ? leading : 1.65}
                columnWidth={readingColumn}
              />
            </Suspense>
            {showSplit && (
              <div className="markdown-viewer-content markdown-viewer-split-content" ref={splitPreviewRef}>
                <div
                  ref={contentRootRef as React.RefObject<HTMLDivElement>}
                  className={clsx('md-document', wrapCode && 'md-wrap-code')}
                  style={{ zoom: zoom }}
                  onClick={onContentClick}
                  {...documentMarkup(visibleDoc)}
                />
              </div>
            )}
          </div>
        ) : (
          <div className="markdown-viewer-content" ref={previewRef} onScroll={remember}>
              <div
                ref={contentRootRef as React.RefObject<HTMLDivElement>}
                tabIndex={0}
                className={clsx('md-document', wrapCode && 'md-wrap-code')}
                style={{ zoom, lineHeight: leading, maxWidth: readingColumn }}
                onClick={event => {
                  void onContentClick(event);
                  if (editOnClick && event.detail === 1 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && window.getSelection()?.isCollapsed) editBlock(event);
                }}
                onDoubleClick={editBlock}
                {...documentMarkup(visibleDoc)}
              />
          </div>
        )}
      </div>

      {(showSplit || (!sourceView && markdownMode)) && <MermaidDiagrams
        rootRef={contentRootRef}
        html={visibleDoc.html}
        visible={!!isVisible && (!inEditor || splitPreview)}
        previewKey={`${documentKey}:${editing}:${splitPreview}`}
        locale={lang}
        onNotify={onNotify}
      />}

      {!inEditor && !pdfMode && <div className="document-reading-status">
        {draftPreview && <span>{t(lang, 'mdPreviewUnsaved')}</span>}
        <span className="document-reading-path" title={displayPath}>{displayPath}</span>
        {lightweightRead && <span role="status">{t(lang, 'documentLightweightPreview')}</span>}
        <span>{t(lang, 'documentCharacterCount', { count: readingText.length.toLocaleString(lang) })}</span>
        <span>{encoding}</span>
      </div>}

      {inEditor && (
        <div className="source-editor-status">
          <span className="source-editor-status-item">
            {t(lang, 'statusLineCol', { line: String(editorStats.line), col: String(editorStats.column) })}
          </span>
          <span className="source-editor-status-item">
            {t(lang, 'statusWords', { words: String(editorStats.words), chars: String(editorStats.chars) })}
          </span>
          {editorStats.selected > 0 && (
            <span className="source-editor-status-item">
              {t(lang, 'statusSelected', { count: String(editorStats.selected) })}
            </span>
          )}
          {(formatting || saving || imageBusy) && <span className="source-editor-status-item" role="status">{t(lang, 'documentProcessing')}</span>}
          {jsonMode && deferJsonValidation && !formatting && !saving && (
            <span className="source-editor-status-item">{t(lang, 'jsonValidateOnSave')}</span>
          )}
          {jsonMode && !deferJsonValidation && jsonValidation && (
            <span className={clsx(
              'source-editor-status-item',
              jsonValidation.valid ? 'source-editor-status-valid' : 'source-editor-status-invalid',
            )}>
              {jsonValidation.valid ? t(lang, 'jsonValid') : jsonErrorMessage(jsonValidation)}
            </span>
          )}
          <span className="source-editor-status-spacer" />
          {dirty && <span className="source-editor-status-item source-editor-status-dirty">
            {t(lang, manualDraft && localMarkdown && appearance.autoSave && appearance.autoSave !== 'manual' ? 'mdHold' : 'statusUnsaved')}
          </span>}
          <span className="source-editor-status-item">{encoding}</span>
          {/* Clicking the indicator converts the file's line endings. It is the
              only place the choice is visible, and converting is a real edit,
              so it marks the document dirty rather than writing immediately. */}
          <button
            type="button"
            className="source-editor-status-btn"
            title={t(lang, 'statusEolHint')}
            onClick={() => {
              const next = eol === 'crlf' ? 'lf' : 'crlf';
              if (editorRef.current?.replaceRanges) editorRef.current.replaceRanges([], { before: eol, after: next });
              else { eolRef.current = next; setEol(next); }
            }}
          >
            {eolLabel(eol)}
          </button>
        </div>
      )}

      {confirmDiscard && (
        <ConfirmDialog
          locale={lang}
          title={t(lang, 'discardChangesTitle')}
          body={t(lang, 'discardChanges')}
          confirmText={t(lang, 'confirm')}
          onConfirm={discardEdit}
          onClose={() => setConfirmDiscard(false)}
        />
      )}

      {conflict && (
        <DocumentConflictDialog
          locale={lang}
          busy={saving || reviewing}
          missing={!!localMarkdown && !conflict.version}
          comparison={conflict.disk && {
            oldText: conflict.disk.text, oldEol: eolLabel(conflict.disk.eol),
            newText: draft, newEol: eolLabel(eol),
          }}
          onReload={reloadConflict}
          onOverwrite={overwriteConflict}
          onKeepEditing={() => setConflict(null)}
        />
      )}

      {diffOpen && (
        <DiffModal
          mode="save"
          title={t(lang, 'diffPreviewSave')}
          leftLabel={t(lang, 'diffOriginal')}
          rightLabel={t(lang, 'diffDraft')}
          oldText={content}
          newText={draft}
          oldEol={loadedEol}
          newEol={eol}
          locale={lang}
          allowBackupOption={source === 'remote'}
          defaultCreateBackup={source === 'remote'}
          confirmBusy={saving}
          onClose={() => setDiffOpen(false)}
          onConfirm={(createBackup) => {
            setDiffOpen(false);
            void save(undefined, createBackup);
          }}
        />
      )}

      {restorePreview && (
        <DiffModal
          mode="restore"
          title={t(lang, 'diffRestoreTitle')}
          leftLabel={displayPath || ''}
          rightLabel={restorePreview.backup.name}
          oldText={content}
          newText={restorePreview.content}
          oldEol={loadedEol}
          newEol={restorePreview.eol}
          locale={lang}
          confirmBusy={restoreBusy || dirty || saving}
          onClose={() => { if (!restoringRef.current) setRestorePreview(null); }}
          onConfirm={() => { void confirmRestoreBackup(); }}
        />
      )}
    </div>
  );
}
