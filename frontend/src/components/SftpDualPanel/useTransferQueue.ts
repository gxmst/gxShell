import { useEffect, useRef, useState } from "react";
import { DownloadFileWithPolicy, UploadFileWithPolicy } from "../../../wailsjs/go/app/App";
import { t } from "../../i18n";
import type { Entry, Notify, useDirectoryPane } from "./useDirectoryPane";

type Direction = "upload" | "download";
type Destination = Pick<ReturnType<typeof useDirectoryPane>, "ready" | "path" | "files" | "refresh" | "isCurrent">;
type Conflict = { direction: Direction; file: Entry; destination: Entry };
type Failure = { file: Entry; error: string };
export type TransferBatch = {
  direction: Direction; source: string; destination: string; total: number;
  completed: number; succeeded: number; skipped: number; failures: Failure[];
  currentName: string; paused: boolean; running: boolean; stopped: boolean;
};
type Owner = {
  stopped: boolean; paused: boolean; wake?: () => void;
  decide?: (choice: "overwrite" | "skip" | "stop") => void;
};

function joinLocalPath(dir: string, name: string) {
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.replace(/[\\/]+$/, "") + sep + name;
}

export function joinRemotePath(dir: string, name: string) {
  return dir.replace(/\/+$/, "") + "/" + name.replace(/^\/+/, "");
}

export function useTransferQueue(sessionId: string, local: Destination, remote: Destination, lang: string, notify: Notify) {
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

  const run = async (direction: Direction, files: Entry[]) => {
    if (!ready || running.current || !files.length) return;
    const owner: Owner = { stopped: false, paused: false };
    running.current = owner;
    const upload = direction === "upload";
    const source = upload ? local : remote;
    const destination = upload ? remote : local;
    const join = upload ? joinRemotePath : joinLocalPath;
    const transfer = upload ? UploadFileWithPolicy : DownloadFileWithPolicy;
    const existing = new Map(destination.files.map(file => [file.name, file]));
    const result: TransferBatch = { direction, source: source.path, destination: destination.path,
      total: files.length, completed: 0, succeeded: 0, skipped: 0, failures: [], currentName: "",
      paused: false, running: true, stopped: false };
    const publish = () => {
      if (running.current === owner) setBatch({ ...result, paused: owner.paused, failures: [...result.failures] });
    };
    publish();
    try {
      for (const file of files) {
        if (owner.paused && !owner.stopped) await new Promise<void>(resolve => { owner.wake = resolve; });
        owner.wake = undefined;
        if (owner.stopped || running.current !== owner) break;
        let overwrite = false;
        const match = existing.get(file.name);
        if (match?.isDir) {
          result.failures.push({ file, error: t(lang, "overwriteDirectoryBody", { names: file.name }) });
          result.completed++; publish(); continue;
        }
        if (match) {
          setConflict({ direction, file, destination: match });
          const choice = await new Promise<"overwrite" | "skip" | "stop">(resolve => { owner.decide = resolve; });
          owner.decide = undefined;
          if (running.current !== owner) break;
          setConflict(null);
          if (choice === "stop" || owner.stopped) break;
          if (choice === "skip") { result.skipped++; result.completed++; publish(); continue; }
          overwrite = true;
        }
        result.currentName = file.name; publish();
        try {
          await transfer(sessionId, file.path, join(destination.path, file.name), overwrite);
          result.succeeded++;
        } catch (error) {
          result.failures.push({ file, error: String(error) });
        }
        result.currentName = "";
        result.completed++; publish();
      }
    } finally {
      if (running.current === owner) {
        result.running = false; result.stopped = owner.stopped; owner.paused = false;
        publish(); running.current = null; setConflict(null);
        if (result.succeeded > 0 && destination.isCurrent()) destination.refresh();
        if (result.failures.length) notify(t(lang, "sftpBatchResult", {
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
    setBatch(previous => previous && { ...previous, paused: owner.paused });
  };
  const stopPending = () => {
    const owner = running.current;
    if (!owner) return;
    owner.stopped = true; owner.paused = false; owner.wake?.(); owner.decide?.("stop");
    setConflict(null);
    setBatch(previous => previous && { ...previous, paused: false, stopped: true });
  };
  const retryFailures = () => {
    if (canRetryFailures && batch?.failures.length) void run(batch.direction, batch.failures.map(failure => failure.file));
  };
  const canRetryFailures = !!batch && !batch.running && ready &&
    batch.source === (batch.direction === "upload" ? local.path : remote.path) &&
    batch.destination === (batch.direction === "upload" ? remote.path : local.path);

  return { run, conflict, resolveConflict, batch, togglePause, stopPending, retryFailures,
    canRetryFailures,
    dismissBatch: () => { if (!running.current) setBatch(null); },
    canTransfer: ready && !batch?.running && !conflict };
}
