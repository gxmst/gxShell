import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUp, ChevronLeft, ChevronRight, Copy, FileCode2, FileText, Folder, FolderOpen,
  FolderPlus, Home, LoaderCircle, MoreHorizontal, RefreshCw, Save, Terminal, Trash2,
} from "lucide-react";
import { api, MobileApiError, sessionKey, type RemoteFile, type SessionInfo } from "../api";
import { formatBytes, formatRelativeTime, joinRemotePath, parentRemotePath, shellQuotePosix } from "../format";
import { t, type Locale } from "../i18n";
import { ConfirmSheet, copyText, errorText, NoSession, SearchField, Sheet, type Notify } from "./UI";

type Draft = {
  owner: SessionInfo;
  path: string;
  version: string;
  content: string;
};

type Props = {
  activeSession?: SessionInfo;
  container?: boolean;
  visible: boolean;
  onRunInTerminal: (sessionId: string, command: string) => Promise<void>;
  onGoHosts: () => void;
  onChoose?: () => void;
  locale: Locale;
  notify: Notify;
};

export function FilesTab(props: Props) {
  const { activeSession, visible, locale, onGoHosts } = props;
  const [draft, setDraft] = useState<Draft>();
  const key = activeSession && sessionKey(activeSession);
  return <>
    {activeSession && <div hidden={!!draft} className="files-browser">
      <Directory key={key} {...props} session={activeSession} visible={visible && !draft} onOpen={setDraft} />
    </div>}
    {draft && <Editor draft={draft} connected={key === sessionKey(draft.owner)} visible={visible}
      onClose={() => setDraft(undefined)} locale={locale} notify={props.notify} />}
    {!draft && !activeSession && <NoSession locale={locale} onGoHosts={onGoHosts} onChoose={props.onChoose} container={props.container} />}
  </>;
}

type FileDialog = { type: "mkdir" } | { type: "menu" | "delete" | "binary"; file: RemoteFile };

function Directory({ session, visible, locale, notify, onOpen, onRunInTerminal }: Props & {
  session: SessionInfo;
  onOpen: (draft: Draft) => void;
}) {
  const [listing, setListing] = useState<{ path: string; files: RemoteFile[] }>();
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState("");
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<FileDialog>();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const request = useRef(0);
  const currentDir = useRef(".");
  const crumbs = useRef<HTMLDivElement>(null);
  const cwd = listing?.path || ".";
  const load = useCallback(async (dir: string) => {
    const id = ++request.current;
    setError("");
    setLoading("list");
    try {
      const result = await api.sftpList(session.id, dir);
      if (id !== request.current) return;
      if (currentDir.current !== dir) setFilter("");
      currentDir.current = result.path || dir;
      setListing({ path: currentDir.current, files: result.files || [] });
    } catch (err) {
      if (id === request.current) setError(errorText(err));
    } finally {
      if (id === request.current) setLoading("");
    }
  }, [session.id]);

  useLayoutEffect(() => {
    if (visible) void load(currentDir.current);
    else setDialog(undefined);
    return () => { request.current++; };
  }, [visible, load]);

  useEffect(() => {
    if (crumbs.current) crumbs.current.scrollLeft = crumbs.current.scrollWidth;
  }, [cwd, visible]);

  const open = async (file: RemoteFile) => {
    if (file.isDir) return load(file.path);
    const id = ++request.current;
    setLoading(file.path);
    try {
      const data = await api.sftpRead(session.id, file.path);
      if (id !== request.current) return;
      if (data.binary || !data.version) setDialog({ type: "binary", file });
      else onOpen({ owner: session, path: file.path, content: data.content, version: data.version });
    } catch (err) {
      if (id === request.current) notify(errorText(err), "error");
    } finally {
      if (id === request.current) setLoading("");
    }
  };
  const refreshAfter = async (operation: Promise<unknown>, message: string) => {
    const id = request.current;
    await operation;
    if (request.current !== id) return;
    notify(message, "ok");
    setDialog(undefined);
    await load(cwd);
  };
  const createFolder = async () => {
    const folder = name.trim();
    if (!folder || folder === "." || folder === ".." || /[\/\0]/.test(folder)) {
      notify(t(locale, "invalidFolder"), "error");
      return;
    }
    setCreating(true);
    try {
      await refreshAfter(api.sftpMkdir(session.id, joinRemotePath(cwd, folder)), t(locale, "saved"));
    } catch (err) {
      notify(errorText(err), "error");
    } finally { setCreating(false); }
  };
  const openTerminal = () => {
    // Relative paths in SFTP start at the login directory, not the shell's current directory.
    let command = "cd";
    if (cwd !== ".") command += (cwd.startsWith("/") ? " " : ' "$HOME"/') + shellQuotePosix(cwd);
    void onRunInTerminal(session.id, command).catch(err => notify(errorText(err), "error"));
  };
  const absolute = cwd.startsWith("/");
  const rootPath = absolute ? "/" : ".";
  const parts = cwd.split("/").filter(part => part && part !== ".");
  const query = filter.trim().toLowerCase();
  const files = listing?.files.filter(item => item.name.toLowerCase().includes(query)) || [];
  const close = () => setDialog(undefined);
  return <div className="main-scroll">
    <div className="file-toolbar">
      <div className="row">
        <button className="icon-btn" aria-label={t(locale, "parentFolder")} disabled={cwd === "/"} onClick={() => load(parentRemotePath(cwd))}><ArrowUp size={19}/></button>
        <div ref={crumbs} className="breadcrumbs grow">
          <button onClick={() => load(rootPath)} aria-label={absolute ? "/" : t(locale, "homeFolder")}>{absolute ? "/" : <Home size={18}/>}</button>
          {parts.map((part, index) => <span key={index}>
            <ChevronRight size={14} /><button onClick={() => load((absolute ? "/" : "") + parts.slice(0, index + 1).join("/"))}>{part}</button>
          </span>)}
        </div>
        <button className="icon-btn" aria-label={t(locale, "newFolder")} disabled={!listing || !!loading}
          onClick={() => { setName(""); setDialog({ type: "mkdir" }); }}><FolderPlus size={19} /></button>
        <button className="icon-btn" aria-label={t(locale, "refresh")} onClick={() => load(cwd)}>
          <RefreshCw size={18} className={loading === "list" ? "spin" : ""} />
        </button>
      </div>
      <SearchField query={filter} onChange={setFilter} locale={locale} placeholder={t(locale, "filesSearch")} />
      <div className="pill-bar">
        {[".", "/", "/etc", "/var/log"].map(dir => <button key={dir} type="button" className="pill mono" aria-pressed={cwd === dir}
          onClick={() => load(dir)}>{dir === "." ? "~" : dir}</button>)}
        <button className="pill folder-terminal" aria-label={t(locale, "openInTerminal")} disabled={!listing || !!loading} onClick={openTerminal}>
          <Terminal size={16} /><span>{t(locale, "openInTerminal")}</span>
        </button>
      </div>
    </div>
    {error && <div className="notice danger row" role="alert"><span className="grow">{error}</span><button className="btn" onClick={() => load(cwd)}>{t(locale, "retry")}</button></div>}
    {files.length > 0 ? <div key={cwd} className="list file-list" aria-busy={!!loading}>
      {files.map(entry => {
        const file = entry.path ? entry : { ...entry, path: joinRemotePath(cwd, entry.name) };
        const Icon = file.isDir ? Folder : /\.(json|ini|conf|yaml|toml|sh|py|js|yml)$/i.test(file.name) ? FileCode2 : FileText;
        return <div key={file.path} className="list-row file-row">
          <button className="row grow" type="button" disabled={loading === "list"} onClick={() => open(file)}>
            <span className={file.isDir ? "file-icon folder" : "file-icon"}><Icon size={24} /></span>
            <span className="two-lines grow"><strong>{file.name}</strong>
              <small>{[file.isDir ? t(locale, "folder") : formatBytes(file.size), file.permissions, formatRelativeTime(file.modTime, locale)].filter(Boolean).join(" · ")}</small>
            </span>
            {loading === file.path && <LoaderCircle size={17} className="spin" />}
          </button>
          <button className="icon-btn" aria-label={t(locale, "moreFiles") + " " + file.name} disabled={!!loading}
            onClick={() => setDialog({ type: "menu", file })}><MoreHorizontal size={20}/></button>
        </div>;
      })}
    </div> : !error && <div className="empty-state">{loading ? <LoaderCircle className="spin" aria-label={t(locale, "loading")} /> :
      <><FolderOpen size={30} />{t(locale, query ? "noMatch" : "emptyDir")}</>}</div>}
    {visible && dialog?.type === "mkdir" && <Sheet locale={locale} title={t(locale, "newFolder")} busy={creating} onClose={close}>
      <form onSubmit={e => { e.preventDefault(); void createFolder(); }}>
        <p className="path">{session.name} · {cwd}</p>
        <input className="input" placeholder={t(locale, "folderName")} aria-label={t(locale, "folderName")} value={name}
          onChange={e => setName(e.target.value)} autoCapitalize="off" disabled={creating} />
        <button className="btn btn-primary" type="submit" disabled={creating || !name.trim()}>{t(locale, "createFolder")}</button>
      </form>
    </Sheet>}
    {visible && dialog?.type === "binary" && <Sheet locale={locale} title={dialog.file.name} onClose={close}>
      <p>{t(locale, "binaryFileNotice")}</p>
    </Sheet>}
    {visible && dialog?.type === "menu" && <Sheet locale={locale} title={dialog.file.name} onClose={close}>
      <p className="path">{session.name} · {dialog.file.path}</p>
      <div className="list">
        <button className="list-row" onClick={() => copyText(dialog.file.path, locale, notify)}><Copy size={18}/>{t(locale, "copyPath")}</button>
        <button className="list-row destructive" onClick={() => setDialog({ type: "delete", file: dialog.file })}><Trash2 size={18}/>{t(locale, "delete")}</button>
      </div>
    </Sheet>}
    {visible && dialog?.type === "delete" && <ConfirmSheet title={t(locale, "deleteFileConfirm")} locale={locale} action={t(locale, "delete")} onClose={close}
      onConfirm={() => refreshAfter(api.sftpDelete(session.id, dialog.file.path), t(locale, "deleted"))}>
      {session.name} · {dialog.file.path}
    </ConfirmSheet>}
  </div>;
}

function Editor({ draft, visible, onClose, locale, connected, notify }: {
  draft: Draft;
  visible: boolean;
  connected: boolean;
  onClose: () => void;
  locale: Locale;
  notify: Notify;
}) {
  // HTML textareas expose LF regardless of the source format. Keep the
  // original line endings (including mixed endings) for the round trip.
  const [initial] = useState(() => draft.content.replace(/\r\n?/g, "\n"));
  const [content, setContent] = useState(initial);
  const [backup, setBackup] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const dirty = content !== initial;
  const back = () => {
    if (saving) return;
    if (dirty) setConfirm(true);
    else onClose();
  };
  useEffect(() => {
    if (!visible) return;
    const onBack = (event: Event) => { event.preventDefault(); back(); };
    window.addEventListener("gx-back", onBack);
    return () => window.removeEventListener("gx-back", onBack);
  });
  const serialize = () => {
    const endings = draft.content.match(/\r\n|\n|\r/g) || [];
    let line = 0;
    return content.replace(/\n/g, () => endings[line++] || endings[0] || "\n");
  };
  const canSave = connected && dirty && !saving && !conflict;
  const save = async () => {
    if (!canSave) return;
    const bytes = serialize();
    if (new TextEncoder().encode(bytes).length > 512 * 1024) {
      setError(t(locale, "fileTooLarge"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const result = await api.sftpWrite(draft.owner.id, draft.path, bytes, backup, draft.version);
      if (!result.ok) throw new Error(t(locale, "unverified"));
      notify(result.backupPath ? t(locale, "savedWithBackup") + " · " + result.backupPath.split("/").pop() : t(locale, "saved"), "ok");
      onClose();
    } catch (err) {
      if (err instanceof MobileApiError && err.status === 409) setConflict(true);
      else setError(errorText(err));
    } finally { setSaving(false); }
  };
  return <section className="editor">
    <div className="row editor-header">
      <button className="icon-btn" aria-label={t(locale, "close")} onClick={back} disabled={saving}><ChevronLeft size={22}/></button>
      <div className="two-lines grow"><strong>{draft.path.split("/").pop()}{dirty && <span className="dirty" aria-label={t(locale, "modified")} />}</strong>
        <small>{draft.owner.name} · {draft.path}</small></div>
      <button className="icon-btn" aria-label={t(locale, "copy")} onClick={() => copyText(serialize(), locale, notify)}><Copy size={18}/></button>
      <button className="btn btn-primary" disabled={!canSave} onClick={save}>
        {saving ? <LoaderCircle size={15} className="spin"/> : <Save size={15}/>}{t(locale, "save")}
      </button>
    </div>
    {!connected && <p className="notice warn" role="status">{t(locale, "offlineDraft")}</p>}
    {conflict && <p className="notice warn" role="alert">{t(locale, "fileConflict")}</p>}
    {error && <p className="notice danger" role="alert">{error}</p>}
    <textarea className="code-editor" aria-label={t(locale, "editFile")} spellCheck={false} autoCorrect="off" autoCapitalize="none"
      value={content} readOnly={saving} onChange={event => setContent(event.target.value)} />
    <label className="check-row"><input type="checkbox" checked={backup} disabled={saving} onChange={e => setBackup(e.target.checked)} />{t(locale, "saveWithBackup")}</label>
    {visible && confirm && <ConfirmSheet locale={locale} title={t(locale, "discardChanges")} action={t(locale, "discard")}
      onConfirm={onClose} onClose={() => setConfirm(false)}>{draft.owner.name} · {draft.path}</ConfirmSheet>}
  </section>;
}
