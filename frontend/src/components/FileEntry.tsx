import { ArrowRight, File, FileArchive, FileCode2, FileCog, FileImage, FileJson, FileSpreadsheet, FileTerminal, FileText, FileVideo, Folder, RefreshCw } from "lucide-react";
import { t } from "../i18n";
import { baseNameLength, extensionOf, isSupportedDocumentPath } from "../utils/textFiles";
import "../styles/file-entry.css";

const icons = {
  folder: Folder, archive: FileArchive, image: FileImage, video: FileVideo, sheet: FileSpreadsheet,
  json: FileJson, terminal: FileTerminal, config: FileCog, code: FileCode2, text: FileText, pdf: FileText, file: File,
};

function fileKind(name: string) {
  const extension = extensionOf(name);
  if (/^\.(zip|gz|tar|tgz|bz2|tbz2|xz|txz|rar|7z|zst|jar)$/.test(extension)) return "archive";
  if (/^\.(png|jpg|jpeg|ico|gif|svg|webp|bmp|avif|heic|tiff?)$/.test(extension)) return "image";
  if (/^\.(csv|tsv|xlsx?|ods)$/.test(extension)) return "sheet";
  if (/^\.(jsonc?|jsonl|ndjson)$/.test(extension)) return "json";
  if (/^\.(sh|bash|fish|zsh|ps1|bat|cmd)$/.test(extension)) return "terminal";
  if (/^\.(conf|cfg|ini|toml|ya?ml|service)$/.test(extension) || /^(\.env|\.gitignore|\.editorconfig|\.dockerignore|dockerfile|containerfile)(\.|$)/i.test(name)) return "config";
  if (/^\.(py|[cm]?js|jsx|ts|tsx|go|rs|java|c|h|cpp|cs|php|rb|lua|sql|xml|html?|css|vue)$/.test(extension)) return "code";
  if (/^\.(mp4|mov|webm|mkv|avi)$/.test(extension)) return "video";
  if (extension === ".pdf") return "pdf";
  return isSupportedDocumentPath(name) ? "text" : "file";
}

export function FileIcon({ name, directory = false }: { name: string; directory?: boolean }) {
  const kind = directory ? "folder" : fileKind(name);
  const Icon = icons[kind];
  return <Icon size={16} className="file-entry-icon" data-kind={kind} aria-hidden="true" />;
}

// Keep the extension visible even when a long basename runs out of space.
export function FileName({ name, title, directory, className = "" }: {
  name: string;
  title?: string;
  directory?: boolean;
  className?: string;
}) {
  const dot = baseNameLength(name, directory);
  const split = name.length > 18 && dot < name.length && name.length - dot <= 9;
  return <span className={"file-entry-name " + className} title={title}>
    {split ? <><span>{name.slice(0, dot)}</span><span>{name.slice(dot)}</span></> : name}
  </span>;
}

export function DirectoryAction({ className, locale, prefix = "", changed, busy, onClick }: {
  className: string;
  locale: string;
  prefix?: string;
  changed: boolean;
  busy: boolean;
  onClick: () => void;
}) {
  const navigate = changed && !busy;
  const label = t(locale, navigate ? "sftpGoToFolder" : "refresh");
  return <button type="button" className={className} disabled={busy} onClick={onClick} data-file-refresh=""
    aria-label={prefix + label} aria-keyshortcuts="F5" title={label + (navigate ? " (Enter)" : " (F5)")}>
    {navigate ? <ArrowRight size={14} className="text-accent" /> : <RefreshCw size={13} className={busy ? "animate-spin" : undefined} />}
  </button>;
}

export function DirectoryError({ error, cached, locale, retry }: {
  error: string;
  cached: boolean;
  locale: string;
  retry: () => void;
}) {
  return (
    <div className="directory-error" role="alert">
      <div>
        <strong>{t(locale, cached ? "sftpDirectoryStale" : "documentFolderError")}</strong>
        <div>{error}</div>
      </div>
      <button type="button" className="btn-secondary" onClick={retry}>{t(locale, "retry")}</button>
    </div>
  );
}
