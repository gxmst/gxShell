import { useLayoutEffect, useRef, useState } from "react";
import { PackageOpen } from "lucide-react";
import {
  ApplyRemoteArchiveMerge, ExtractRemoteArchive, PreviewRemoteArchiveMerge,
  type ArchiveMergeChoice, type ArchiveMergePreview, type ArchiveMergeResult,
} from "../../../wailsjs/go/app/App";
import type { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import type { ToastTone } from "../../types";
import { isImeComposing } from "../../utils/ime";
import { joinRemotePath, parentRemotePath } from "../../utils/shellQuote";
import { DialogHeader, Label, ModalDismissButton, ModalShell } from "../modals/ModalShell";
import "../../styles/sftp.css";

type Operation = "preview" | "extract" | "merge";

function validName(name: string) {
  return !!name && name !== "." && name !== ".." && !/[\/\\\r\n]/.test(name) && !name.includes("\0");
}

function invalidRename(choice: ArchiveMergeChoice) {
  if (choice.action !== "rename") return false;
  const name = choice.name?.trim() || "";
  return !validName(name) || name === choice.path.split("/").pop();
}

function mergeSummary(locale: string, result: ArchiveMergeResult) {
  return t(locale, "sftpMergeResult", {
    written: String(result.written), skipped: String(result.skipped), failed: String(result.failed),
  });
}

function mergeError(locale: string, message: string) {
  const changed = message.indexOf("GX_EXTRACT_CHANGED");
  if (changed >= 0) return message.slice(0, changed) + t(locale, "sftpMergeChanged");
  const existing = message.match(/GX_EXTRACT_EXISTS: ([\s\S]+)$/);
  return existing ? t(locale, "sftpMergeNameExists", { path: existing[1] }) : message;
}

export function ExtractRemoteDialog({ sessionId, archive, locale, onClose, onNotify, onRefresh }: {
  sessionId: string;
  archive: types.RemoteFile;
  locale: string;
  onClose: () => void;
  onNotify: (message: string, tone?: ToastTone) => void;
  onRefresh: () => void;
}) {
  const [name, setName] = useState(() => archive.name.replace(/\.(?:tar(?:\.gz|\.xz|\.bz2)?|tgz|tbz2|txz|zip)$/i, "") || "archive");
  const [preview, setPreview] = useState<ArchiveMergePreview>();
  const [choices, setChoices] = useState<ArchiveMergeChoice[]>([]);
  const [failure, setFailure] = useState<ArchiveMergeResult>();
  const [working, setWorking] = useState<Operation>();
  const [error, setError] = useState("");
  const pending = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const directory = parentRemotePath(archive.path);
  const folder = name.trim();
  const title = t(locale, preview ? "sftpMergeTitle" : "sftpExtractAction");
  const busy = !!working;
  const writing = working === "extract" || working === "merge";
  const replacements = choices.filter(choice => choice.action === "replace").length;
  const changeChoice = (index: number, choice: ArchiveMergeChoice) => {
    setChoices(current => current.map((item, i) => i === index ? choice : item));
    setError("");
  };
  const newFolder = () => {
    setPreview(undefined);
    setChoices([]);
    setError("");
  };
  const submit = async (operation: Operation) => {
    if (pending.current || !mounted.current) return;
    if (operation === "extract" && !validName(folder)) {
      setError(t(locale, "sftpExtractInvalidName"));
      return;
    }
    const target = joinRemotePath(directory, folder);
    pending.current = true;
    setWorking(operation);
    setError("");
    try {
      if (operation === "preview") {
        const next = await PreviewRemoteArchiveMerge(sessionId, archive.path);
        if (!mounted.current) return;
        setPreview(next);
        setChoices(next.conflicts.map(({ path }) => ({ path, action: "skip" })));
        return;
      }
      if (operation === "merge") {
        if (!preview || choices.some(invalidRename)) return;
        const decisions = choices.map(choice => choice.action === "rename" ? { ...choice, name: choice.name?.trim() } : choice);
        const result = await ApplyRemoteArchiveMerge(sessionId, archive.path, preview.version, decisions);
        if (!mounted.current) return;
        const summary = mergeSummary(locale, result);
        if (result.failed > 0 || result.errors.length > 0) {
          setFailure(result);
          onNotify(summary, "error");
          onRefresh();
          return;
        }
        onNotify(summary, result.skipped ? "info" : "success");
      } else {
        await ExtractRemoteArchive(sessionId, archive.path, target);
        if (!mounted.current) return;
        onNotify(t(locale, "sftpExtracted", { name: archive.name, dir: target }), "success");
      }
      onClose();
      onRefresh();
    } catch (err) {
      if (!mounted.current) return;
      const message = err instanceof Error ? err.message : String(err);
      if (operation === "extract") {
        setError(message.includes("GX_EXTRACT_EXISTS:") ? t(locale, "sftpExtractExists", { dir: target }) : message);
      } else {
        if (message.includes("GX_EXTRACT_CHANGED")) newFolder();
        setError(mergeError(locale, message));
      }
    } finally {
      pending.current = false;
      if (mounted.current) setWorking(undefined);
    }
  };

  const mergeLabel = replacements
    ? t(locale, "sftpMergeConfirmReplace", { count: String(replacements) })
    : t(locale, "sftpMergeApply");
  return (
    <ModalShell compact={!preview} className="sftp-extract-dialog" ariaLabel={title}
      onClose={() => { if (!writing) onClose(); }} animateClose={!busy}>
      <DialogHeader icon={<PackageOpen size={15} />} title={title}
        description={t(locale, preview ? "sftpMergeDestination" : "sftpExtractConfirm", { name: archive.name, dir: directory })} />
      {failure ? (
        <div role="alert">
          <strong>{mergeSummary(locale, failure)}</strong>
          <div className="profile-modal-error">{failure.errors.map(message => mergeError(locale, message)).join("\n")}</div>
        </div>
      ) : preview ? (
        <>
          <div className="dialog-body-copy" role="status">
            {t(locale, "sftpMergeSummary", { total: String(preview.total), count: String(choices.length) })}
          </div>
          {choices.length > 0 && <ul className="sftp-merge-conflicts">
            {choices.map((choice, index) => (
              <li key={choice.path}>
                <bdi>{choice.path}</bdi>
                <select className="input compact-input" disabled={busy} aria-label={choice.path} value={choice.action}
                  onChange={event => changeChoice(index, { path: choice.path, action: event.target.value as ArchiveMergeChoice["action"] })}>
                  <option value="skip">{t(locale, "sftpMergeSkip")}</option>
                  <option value="rename">{t(locale, "sftpMergeRename")}</option>
                  {preview.conflicts[index].canReplace && <option value="replace">{t(locale, "sftpMergeReplace")}</option>}
                </select>
                {choice.action === "rename" && <>
                  <input className="input compact-input" disabled={busy} placeholder={t(locale, "newName")}
                    aria-label={t(locale, "sftpMergeRenameLabel", { path: choice.path })}
                    aria-invalid={invalidRename(choice)} value={choice.name || ""}
                    onChange={event => changeChoice(index, { ...choice, name: event.target.value })} />
                  {choice.name && invalidRename(choice) && <span className="profile-modal-error">{t(locale, "sftpMergeInvalidName")}</span>}
                </>}
              </li>
            ))}
          </ul>}
        </>
      ) : (
        <Label text={t(locale, "folderName")}>
          <input autoFocus disabled={busy} className="input" value={name}
            onChange={event => { setName(event.target.value); setError(""); }}
            onKeyDown={event => { if (event.key === "Enter" && !isImeComposing(event)) void submit("extract"); }} />
        </Label>
      )}
      {error && <div className="profile-modal-error" role="alert">{error}</div>}
      <div className="dialog-footer">
        {!failure && <button className="btn-secondary sftp-extract-switch" disabled={busy}
          onClick={() => preview ? newFolder() : void submit("preview")}>
          {t(locale, working === "preview" ? "loading" : preview ? "sftpExtractAction" : "sftpMergePreview")}
        </button>}
        <ModalDismissButton className="btn-secondary" disabled={writing}>{t(locale, failure ? "close" : "cancel")}</ModalDismissButton>
        {!failure && <button className={replacements ? "btn-danger" : "btn-primary"}
          disabled={busy || (preview ? choices.some(invalidRename) : !folder)}
          onClick={() => void submit(preview ? "merge" : "extract")}>
          {writing ? t(locale, "loading") : preview ? mergeLabel : t(locale, "sftpExtractStart")}
        </button>}
      </div>
    </ModalShell>
  );
}
