export type BatchCommandMode = "whole" | "lines";

export type BatchCommandOptions = {
  mode: BatchCommandMode;
  intervalMs: number;
  repeat: number;
};

export type BatchCommandResult = {
  sent: number;
  total: number;
  cancelled: boolean;
};

export type ExecutionOutcomeStatus = "succeeded" | "queued" | "unverified" | "partial" | "failed" | "cancelled";

export type ExecutionTargetOutcome = {
  sessionId: string;
  title: string;
  status: "succeeded" | "queued" | "unverified" | "failed" | "cancelled";
  error?: string;
};

export type ExecutionSummary = {
  id: string;
  source: "batch" | "broadcast" | "ai" | "cli";
  label: string;
  command: string;
  status: ExecutionOutcomeStatus;
  targets: ExecutionTargetOutcome[];
  finishedAt: number;
};

export type BatchCommandDetailedResult = BatchCommandResult & {
  failed: number;
  skipped: number;
  status: ExecutionOutcomeStatus;
  targets: Array<{ sessionId: string; status: "queued" | "failed" | "cancelled"; error?: string }>;
};

export function batchCommandMessages(command: string, mode: BatchCommandMode): string[] {
  if (mode === "whole") return command ? [command] : [];
  const lines = command.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function waitForNextStep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(done, ms);
    function done() {
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

export async function sendBatchCommand(input: {
  command: string;
  targetIds: readonly string[];
  options: BatchCommandOptions;
  send: (sessionId: string, command: string) => Promise<unknown>;
  signal?: AbortSignal;
  onProgress?: (sent: number, total: number) => void;
}): Promise<BatchCommandResult> {
  const targets = Array.from(new Set(input.targetIds.filter(Boolean)));
  const messages = batchCommandMessages(input.command, input.options.mode);
  const repeat = Math.min(20, Math.max(1, Math.floor(input.options.repeat) || 1));
  const intervalMs = Math.min(10_000, Math.max(0, Math.floor(input.options.intervalMs) || 0));
  const total = targets.length * messages.length * repeat;
  let sent = 0;
  input.onProgress?.(sent, total);

  const steps = repeat * messages.length;
  for (let step = 0; step < steps; step += 1) {
    if (input.signal?.aborted) return { sent, total, cancelled: true };
    const command = messages[step % messages.length];
    const results = await Promise.allSettled(targets.map((sessionId) => input.send(sessionId, command)));
    sent += targets.length;
    input.onProgress?.(sent, total);
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    if (step < steps - 1) await waitForNextStep(intervalMs, input.signal);
  }
  return { sent, total, cancelled: input.signal?.aborted === true };
}

/**
 * Runs a batch command and always collects honest per-host outcomes without
 * collapsing partial failures into an all-or-nothing throw.
 */
export async function sendBatchCommandDetailed(input: {
  command: string;
  targetIds: readonly string[];
  options: BatchCommandOptions;
  send: (sessionId: string, command: string) => Promise<unknown>;
  signal?: AbortSignal;
  onProgress?: (sent: number, total: number) => void;
}): Promise<BatchCommandDetailedResult> {
  const targets = Array.from(new Set(input.targetIds.filter(Boolean)));
  const messages = batchCommandMessages(input.command, input.options.mode);
  const repeat = Math.min(20, Math.max(1, Math.floor(input.options.repeat) || 1));
  const intervalMs = Math.min(10_000, Math.max(0, Math.floor(input.options.intervalMs) || 0));
  const total = targets.length * messages.length * repeat;
  let sent = 0;
  input.onProgress?.(sent, total);

  const errorsByTarget = new Map<string, string>();
  const steps = repeat * messages.length;
  let active = targets;
  let completedSteps = 0;
  for (let step = 0; step < steps && active.length > 0; step += 1) {
    if (input.signal?.aborted) break;
    const command = messages[step % messages.length];
    // After a failed send the terminal may be in a different directory or
    // mode. Never resume that target, even on a later repetition.
    const results = await Promise.allSettled(active.map(async (id) => input.send(id, command)));
    active = active.filter((id, index) => {
      const result = results[index];
      if (result.status === "fulfilled") return true;
      errorsByTarget.set(id, String(result.reason));
      return false;
    });
    sent += active.length;
    completedSteps += 1;
    input.onProgress?.(sent, total);
    if (active.length && completedSteps < steps) await waitForNextStep(intervalMs, input.signal);
  }
  const cancelled = input.signal?.aborted === true && completedSteps < steps && active.length > 0;

  const targetOutcomes = targets.map((sessionId) => {
    const err = errorsByTarget.get(sessionId);
    if (err !== undefined) return { sessionId, status: "failed" as const, error: err };
    if (cancelled) return { sessionId, status: "cancelled" as const };
    // SendCommandToTerminal acknowledges the local write queue, not the
    // remote command's completion. Keep that distinction in the outcome.
    return { sessionId, status: "queued" as const };
  });
  const queuedCount = targetOutcomes.filter((item) => item.status === "queued").length;
  const status: ExecutionOutcomeStatus = cancelled
    ? "cancelled"
    : queuedCount === targetOutcomes.length && targetOutcomes.length > 0
      ? "queued"
      : queuedCount === 0
        ? "failed"
        : "partial";
  const failed = errorsByTarget.size;
  return { sent, total, failed, skipped: total - sent - failed, cancelled, status, targets: targetOutcomes };
}
