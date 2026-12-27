import { useEffect, useRef, useState } from "react";
import { ListLocalDir, TransferPlannedFile, type PlannedFileVersion, type SftpTextDigests } from "../../../wailsjs/go/app/App";
import { t } from "../../i18n";
import { isWindowsPlatform } from "../../utils/clipboard";
import type { Entry, Notify, useDirectoryPane } from "./useDirectoryPane";

type Direction = "upload" | "download";
type Destination = Pick<ReturnType<typeof useDirectoryPane>, "ready" | "path" | "files" | "refresh" | "isCurrent">;
type Conflict = { direction: Direction; file: Entry; destination: Entry };
type QueuedFile = { file: Entry; digests?: SftpTextDigests };
type Failure = QueuedFile & { error: string; requiresReview?: boolean };
export type TransferBatch = {
  direction: Direction; source: string; destination: string; total: number;
  completed: number; succeeded: number; skipped: number; failures: Failure[];
  currentName: string; paused: boolean; running: boolean; stopped: boolean;
  pendingFiles: string[];
};
type Owner = {
  stopped: boolean; paused: boolean; wake?: () => void;
  publish: () => void;
  decide?: (choice: "overwrite" | "skip" | "stop") => void;
};

function fileVersion(file: Entry, sha256?: string): PlannedFileVersion {
  // Go sends RFC3339Nano. Passing through Date would discard sub-millisecond edits.
  return { size: file.size, modTime: file.modTime, ...(sha256 && { sha256 }) };
}

export function joinRemotePath(dir: string, name: string) {
  return dir.replace(/\/+$/, "") + "/" + name.replace(/^\/+/, "");
}

export function useTransferQueue(
  sessionId: string, local: Destination, remote: Destination, lang: string, notify: Notify,
  contentChecks?: ReadonlyMap<string, SftpTextDigests>,
) {
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [batch, setBatch] = useState<TransferBatch | null>(null);
  const running = useRef<Owner | null>(null);
  const ready = !!sessionId && local.ready && remote.ready;
  useEffect(() => {
    setConflict(null);
    setBatch(null);
    return () => {
      const owner = running.current;
      running.current = null;
      if (owner) { owner.stopped = true; owner.wake?.(); owner.decide?.("stop"); }
    };
  }, [sessionId]);

  const run = (direction: Direction, files: Entry[]) =>
    runBatch(direction, files.map(file => ({ file, digests: contentChecks?.get(file.name) })));

  const runBatch = async (direction: Direction, files: QueuedFile[]) => {
    if (!ready || running.current || !files.length) return;
    const owner: Owner = { stopped: false, paused: false, publish };
    running.current = owner;
    const upload = direction === "upload";
    const source = upload ? local : remote;
    const destination = upload ? remote : local;
    const caseInsensitive = !upload && isWindowsPlatform();
    const nameKey = (name: string) => caseInsensitive ? name.toLowerCase() : name;
    const existing = new Map<string, Entry>();
    const downloaded = new Set<string>();
    for (const file of destination.files) existing.set(nameKey(file.name), file);
    const result: TransferBatch = { direction, source: source.path, destination: destination.path,
      total: files.length, completed: 0, succeeded: 0, skipped: 0, failures: [], currentName: "",
      paused: false, running: true, stopped: false, pendingFiles: [] };
    function publish() {
      if (running.current !== owner) return;
      // Only a stopped batch displays the unstarted files. A transfer in
      // progress will finish, but a file waiting for confirmation won't start.
      if (owner.stopped && !result.stopped) {
        result.stopped = true;
        const firstPending = result.completed + (result.currentName ? 1 : 0);
        result.pendingFiles = files.slice(firstPending).map(item => item.file.name);
      }
      setBatch({ ...result, paused: owner.paused, failures: [...result.failures] });
    }
    publish();
    try {
      for (const { file, digests } of files) {
        if (owner.paused && !owner.stopped) await new Promise<void>(resolve => { owner.wake = resolve; });
        owner.wake = undefined;
        if (owner.stopped || running.current !== owner) break;
        const key = nameKey(file.name);
        try {
          let match = existing.get(key);
          // A previous download may have created a Windows case alias with
          // a new local mtime. Show its actual version in the next prompt.
          if (downloaded.has(key)) {
            const latest = await ListLocalDir(local.path);
            if (owner.stopped || running.current !== owner) break;
            match = latest.find(entry => nameKey(entry.name) === key);
          }
          if (match?.isDir) {
            result.failures.push({ file, digests, error: t(lang, "overwriteDirectoryBody", { names: file.name }) });
            result.completed++;
            publish();
            continue;
          }
          if (match) {
            setConflict({ direction, file, destination: match });
            const choice = await new Promise<"overwrite" | "skip" | "stop">(resolve => { owner.decide = resolve; });
            owner.decide = undefined;
            if (running.current !== owner) break;
            setConflict(null);
            if (choice === "stop" || owner.stopped) break;
            if (choice === "skip") {
              result.skipped++;
              result.completed++;
              publish();
              continue;
            }
          }
          result.currentName = file.name;
          publish();
          const destinationDigest = downloaded.has(key) ? undefined : (upload ? digests?.remote : digests?.local);
          await TransferPlannedFile(sessionId, {
            direction, localDir: local.path, remoteDir: remote.path, name: file.name,
            source: fileVersion(file, upload ? digests?.local : digests?.remote),
            ...(match && { destination: fileVersion(match, destinationDigest) }),
          });
          if (caseInsensitive) downloaded.add(key);
          result.succeeded++;
        } catch (error) {
          const detail = String(error);
          const requiresReview = detail.includes("GX_PLAN_CHANGED");
          result.failures.push({ file, digests, requiresReview, error: requiresReview ? t(lang, "sftpPlanChanged") : detail });
        }
        result.currentName = "";
        result.completed++;
        publish();
      }
    } finally {
      if (running.current === owner) {
        result.running = false; owner.paused = false;
        publish(); running.current = null; setConflict(null);
        if (result.succeeded > 0 && destination.isCurrent()) destination.refresh();
        if (result.failures.some(failure => failure.requiresReview)) notify(t(lang, "sftpPlanChanged"), "error");
        else if (result.failures.length) notify(t(lang, "sftpBatchResult", {
          succeeded: String(result.succeeded), failed: String(result.failures.length), skipped: String(result.skipped),
        }), "error");
        else if (result.succeeded > 0) notify(t(lang, upload ? "sftpBatchUploaded" : "sftpBatchDownloaded", { count: String(result.succeeded) }), "success");
      }
    }
  };

  const resolveConflict = (overwrite: boolean) => running.current?.decide?.(overwrite ? "overwrite" : "skip");
  const togglePause = () => {
    const owner = running.current;
    if (!owner || owner.stopped) return;
    owner.paused = !owner.paused;
    if (!owner.paused) owner.wake?.();
    owner.publish();
  };
  const stopPending = () => {
    const owner = running.current;
    if (!owner) return;
    owner.stopped = true; owner.paused = false; owner.wake?.(); owner.decide?.("stop");
    setConflict(null);
    owner.publish();
  };
  const retryable = batch?.failures.filter(failure => !failure.requiresReview) ?? [];
  const canRetryFailures = !!batch && retryable.length > 0 && !batch.running && ready &&
    batch.source === (batch.direction === "upload" ? local.path : remote.path) &&
    batch.destination === (batch.direction === "upload" ? remote.path : local.path);
  const retryFailures = () => {
    if (canRetryFailures) void runBatch(batch.direction, retryable);
  };

  return { run, conflict, resolveConflict, batch, togglePause, stopPending, retryFailures,
    canRetryFailures,
    dismissBatch: () => { if (!running.current) setBatch(null); },
    canTransfer: ready && !batch?.running && !conflict };
}
