import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CancelTransfer, ClearTransferHistoryIfCurrent, GetTransferSnapshot, PauseTransfer, ResumeTransfer, RetryTransfer, SetTransferSpeedLimit } from "../../wailsjs/go/app/App";
import { EventsOn } from "../../wailsjs/runtime/runtime";
import { TransfersContext, transferName, normalizeEvent, type RetryConflict, type Transfer, type TransferHistoryItem } from "./useTransfers";
import { inTransferScope, retrySessionId, type TransferSession } from "../utils/transferScope";

type TransfersProviderProps = {
  children: ReactNode;
  sessions?: readonly TransferSession[];
};

export function TransfersProvider({ children, sessions }: TransfersProviderProps) {
  const [transfers, setTransfers] = useState<Record<string, Transfer>>({});
  const [history, setHistory] = useState<TransferHistoryItem[]>([]);
  const [speedLimit, setSpeedLimitState] = useState(0);
  const lastSequences = useRef(new Map<string, number>());
  const terminalJobs = useRef(new Set<string>());

  useEffect(() => {
    let live = true;
    let snapshotRevision = 0;
    let speedRevision = -1;
    const applySpeed = (limit: number, revision: number) => {
      if (!live || revision < speedRevision) return;
      speedRevision = revision;
      setSpeedLimitState(Math.max(0, limit || 0));
    };
    const offSpeed = EventsOn("sftp:speed-limit", (event: { bytesPerSecond: number; revision: number }) => applySpeed(event.bytesPerSecond, event.revision));
    const cleared = new Map<string, number>();
    const clearedRuntimes = new Map<string, number>();
    const apply = (raw: Partial<Transfer>) => {
      const data = normalizeEvent(raw);
      if (!data) return;
      if (terminalJobs.current.has(data.jobId)) return;
      if (data.sequence && data.sequence > 0) {
        const previousSequence = lastSequences.current.get(data.jobId) || 0;
        if (data.sequence <= previousSequence) return;
        lastSequences.current.set(data.jobId, data.sequence);
      }
      const terminal = data.status === "succeeded" || data.status === "failed" || data.status === "cancelled";
      if (!terminal) {
        setTransfers((prev) => {
          // resumedAt arrives once, on the single "resumed" event, while progress
          // ticks keep coming. Carrying it forward keeps the badge visible for the
          // whole transfer instead of for one frame.
          const previous = prev[data.jobId];
          const resumedAt = data.resumedAt ?? previous?.resumedAt;
          return {
            ...prev,
            [data.jobId]: {
              ...previous,
              ...data,
              resumedAt,
              sourcePath: data.sourcePath || previous?.sourcePath,
              targetPath: data.targetPath || previous?.targetPath,
              overwrite: data.overwrite ?? previous?.overwrite,
              retryable: data.retryable ?? previous?.retryable,
            },
          };
        });
        return;
      }

      terminalJobs.current.add(data.jobId);
      // Transfer ids are unique, but this provider can live for days. Keep the
      // stale-event fence bounded while retaining plenty of recent history.
      if (terminalJobs.current.size > 512) {
        const oldest = terminalJobs.current.values().next().value;
        if (oldest) {
          terminalJobs.current.delete(oldest);
          lastSequences.current.delete(oldest);
        }
      }

      setTransfers((prev) => {
        if (!(data.jobId in prev)) return prev;
        const next = { ...prev };
        delete next[data.jobId];
        return next;
      });
      const clearedThrough = Math.max(cleared.get("") || 0, cleared.get(data.sessionId) || 0,
        clearedRuntimes.get(data.runtimeId || "") || 0);
      if (data.revision && data.revision <= clearedThrough) return;
      setHistory((prev) => {
        // Terminal delivery is idempotent. This also protects React dev-mode
        // listener remounts from creating duplicate history rows.
        if (prev.some((item) => item.jobId === data.jobId)) return prev;
        const item: TransferHistoryItem = {
          key: data.jobId,
          jobId: data.jobId,
          sessionId: data.sessionId,
          runtimeId: data.runtimeId,
          profileId: data.profileId,
          endpointId: data.endpointId,
          host: data.host,
          username: data.username,
          port: data.port,
          generation: data.generation,
          path: data.path,
          name: transferName(data.path),
          direction: data.direction,
          status: data.status as TransferHistoryItem["status"],
          error: data.error,
          finishedAt: data.finishedAt ?? Date.now(),
          revision: data.revision,
          ok: data.status === "succeeded",
          sourcePath: data.sourcePath,
          targetPath: data.targetPath,
          overwrite: data.overwrite,
          retryable: data.retryable !== false && data.status !== "succeeded",
        };
        return [item, ...prev].sort((a, b) => (b.revision || 0) - (a.revision || 0)).slice(0, 50);
      });
    };
    const clear = (sessionId: string, revision: number, runtimeId?: string) => {
      cleared.set(sessionId, Math.max(revision, cleared.get(sessionId) || 0));
      if (runtimeId) clearedRuntimes.set(runtimeId, Math.max(revision, clearedRuntimes.get(runtimeId) || 0));
      setHistory(prev => prev.filter(item => !inTransferScope(item, sessionId, runtimeId) || (item.revision || 0) > revision));
    };
    // Subscribe before fetching. Replay only events newer than the snapshot,
    // including history clears that raced a window opening.
    let queued: Array<{revision: number; apply: () => void}> | null = [];
    const receive = (revision: number, action: () => void) => {
      if (revision && revision <= snapshotRevision) return;
      if (queued && revision) queued.push({revision, apply: action});
      else action();
    };
    const offClear = EventsOn("sftp:history-cleared", ({ sessionId, runtimeId, revision }: { sessionId: string; runtimeId?: string; revision: number }) =>
      receive(revision, () => clear(sessionId, revision, runtimeId)));
    const off = EventsOn("sftp:progress", (raw: Partial<Transfer>) => receive(raw.revision || 0, () => apply(raw)));
    void Promise.resolve().then(GetTransferSnapshot).then(snapshot => {
      if (!live) return;
      snapshotRevision = snapshot.revision;
      applySpeed(snapshot.speedLimit, snapshot.speedLimitRevision || 0);
      snapshot.events.forEach(apply);
    }).catch(() => { /* Live events can still populate the view. */ }).finally(() => {
      if (!live) return;
      queued?.sort((a, b) => a.revision - b.revision).forEach(event => {
        if (event.revision > snapshotRevision) event.apply();
      });
      queued = null;
    });
    return () => { live = false; off(); offClear(); offSpeed(); };

  }, []);

  const activeCount = useMemo(() => Object.keys(transfers).length, [transfers]);
  const setSpeedLimit = useCallback(async (bytesPerSecond: number) => {
    try {
      await SetTransferSpeedLimit(bytesPerSecond);
      return true;
    } catch { return false; }
  }, []);

  const cancelTransfer = useCallback(async (jobId: string) => {
    try {
      return await CancelTransfer(jobId);
    } catch {
      return false;
    }
  }, []);

  const pauseTransfer = useCallback(async (jobId: string) => {
    try {
      return await PauseTransfer(jobId);
    } catch {
      return false;
    }
  }, []);

  const resumeTransfer = useCallback(async (jobId: string) => {
    try {
      return await ResumeTransfer(jobId);
    } catch {
      return false;
    }
  }, []);

  const retryTransfer = useCallback(async (item: TransferHistoryItem, choice?: string, confirmed?: RetryConflict) => {
    if (!item.retryable || !item.sourcePath || !item.targetPath) return false;
    const sessionId = retrySessionId(item, sessions || [], choice);
    if (!sessionId || (confirmed && confirmed.sessionId !== sessionId)) return false;
    const result = await RetryTransfer(item.jobId, sessionId, !!choice, confirmed?.overwriteVersion || "");
    if (result.overwriteVersion) {
      return { sessionId, overwriteVersion: result.overwriteVersion, size: result.size ?? 0, modTime: result.modTime };
    }
    return true;
  }, [sessions]);

  const clearHistory = ClearTransferHistoryIfCurrent;

  return (
    <TransfersContext.Provider value={{ sessions, transfers, history, activeCount, speedLimit, setSpeedLimit, cancelTransfer, pauseTransfer, resumeTransfer, retryTransfer, clearHistory }}>
      {children}
    </TransfersContext.Provider>
  );
}
