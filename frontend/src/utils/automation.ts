import { t } from "../i18n";
import { commandBoundary } from "./automationBands";
import type { AutomationActivityEvent } from "../types";
import type { ExecutionSummary, ExecutionTargetOutcome } from "./batchCommand";

type StartDetails = Pick<AutomationActivityEvent, "command" | "batchId" | "batchSize" | "tool" | "riskTier" | "riskLabel" | "approval"> & { title?: string };
export type AutomationSummary = ExecutionSummary & { highlighted: ExecutionTargetOutcome };

export function executionSummaryTitle(lang: string, summary: ExecutionSummary): string {
  const { targets, status, pending = 0 } = summary;
  const counts = { succeeded: 0, failed: 0, queued: 0, unverified: 0, cancelled: 0 };
  for (const item of targets) counts[item.status]++;
  const total = String(targets.length + pending);
  const failed = String(counts.failed);
  if (summary.source === "batch" || summary.source === "broadcast") {
    if (status === "cancelled") return t(lang, "execSummaryCancelled");
    if (status === "failed") return t(lang, "inputQueueFailed");
    return t(lang, status === "queued" ? "inputQueueQueued" : "inputQueuePartial", {
      ok: String(counts.queued), total, failed,
    });
  }
  const inspection = summary.label === "host_inspection";
  if (!inspection && targets.length === 1 && !pending) {
    if (status === "succeeded") return t(lang, "execSummaryItemOk");
    if (status === "unverified") return t(lang, "execSummaryUnverified");
    if (status === "cancelled") return t(lang, "execSummaryItemCancelled");
    return t(lang, "execSummaryFailed");
  }
  let title = t(lang, inspection ? "execSummaryChecks" : "execSummaryCounts", {
    total, ok: String(counts.succeeded), failed,
  });
  if (counts.unverified) title += t(lang, "execSummaryUnverifiedCount", { count: String(counts.unverified) });
  if (counts.cancelled) title += t(lang, "execSummaryCancelledCount", { count: String(counts.cancelled) });
  if (pending) title += t(lang, "execSummaryPending", { count: String(pending) });
  return title;
}

// Keep only command labels and outcomes. A tool batch has a known size, while
// inspections can request additional queries as earlier results arrive.
export class AutomationResults {
  private readonly starts = new Map<string, StartDetails>();
  private readonly finished = new Set<string>();
  private readonly batches = new Map<string, Map<string, ExecutionTargetOutcome>>();

  isKnownBatchResult(event: AutomationActivityEvent): boolean {
    if (event.phase === "started") return false;
    const startedBatch = this.starts.get(event.activityId)?.batchId;
    const batchId = event.batchId || startedBatch;
    return !!batchId && (startedBatch === batchId || this.batches.has(batchId));
  }

  accept(event: AutomationActivityEvent, title?: string): { payload: AutomationActivityEvent; summary?: AutomationSummary; duplicate?: boolean } {
    const { activityId, sessionId, source } = event;
    // Late starts must not put a finished command back into the running set.
    if (this.finished.has(activityId)) return { payload: event, duplicate: true };
    if (event.phase === "started") {
      if (this.starts.has(activityId)) return { payload: event, duplicate: true };
      const { batchId, batchSize, command, tool, riskTier, riskLabel, approval } = event;
      this.starts.set(activityId, { batchId, batchSize, command: command?.slice(0, 400), tool, title, riskTier, riskLabel, approval });
      if (this.starts.size > 512) this.starts.delete(this.starts.keys().next().value!);
      return { payload: event };
    }
    const start = this.starts.get(activityId);
    this.starts.delete(activityId);
    this.finished.add(activityId);
    if (this.finished.size > 512) this.finished.delete(this.finished.values().next().value!);
    const payload = {
      ...event,
      batchId: event.batchId || start?.batchId,
      batchSize: event.batchSize || start?.batchSize,
      tool: event.tool || start?.tool,
      riskTier: event.riskTier || start?.riskTier,
      riskLabel: event.riskLabel || start?.riskLabel,
      approval: event.approval || start?.approval,
      command: (event.command || start?.command)?.slice(0, 400),
      error: event.error || (event.phase === "failed" && event.exitCode ? `exit ${event.exitCode}` : undefined),
    };
    const { batchId, batchSize, command, tool } = payload;
    const id = batchId || activityId;
    const group = this.batches.get(id) ?? new Map<string, ExecutionTargetOutcome>();
    if (group.has(activityId)) return { payload, duplicate: true };
    const target: ExecutionTargetOutcome = {
      activityId, sessionId, title: start?.title || title || sessionId,
      command: command || tool || source.toUpperCase(),
      status: event.phase === "completed" ? "succeeded" : event.phase,
      error: payload.error?.slice(0, 800),
    };
    group.set(activityId, target);
    if (batchId && batchSize !== 1) {
      // Refresh the batch's place in the cache when interleaved work finishes.
      this.batches.delete(batchId);
      this.batches.set(batchId, group);
      if (this.batches.size > 32) this.batches.delete(this.batches.keys().next().value!);
    }
    const targets = Array.from(group.values());
    const pending = Math.max(0, (batchSize || 0) - targets.length);
    const mixed = targets.some(item => item.status !== target.status);
    const highlighted = targets.find(item => item.status === "failed")
      ?? targets.find(item => item.status === "unverified")
      ?? targets.find(item => item.status === "cancelled") ?? target;
    return {
      payload,
      summary: {
        id,
        source,
        label: tool || source,
        highlighted,
        command: highlighted.command || "",
        status: pending || mixed ? "partial" : target.status,
        targets,
        pending,
        finishedAt: Date.now(),
      },
    };
  }
}

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const SOURCE_COLORS = {
  ai: "\x1b[38;5;45m",
  cli: "\x1b[38;5;141m",
} as const;

function safeLabel(value: string) {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x1b]/g, "").trim();
}

function terminalNewlines(value: string) {
  return value.replace(/\r?\n/g, "\r\n");
}

function durationLabel(durationMs = 0) {
  if (durationMs <= 0) return "";
  if (durationMs < 1000) return `${durationMs}ms`;
  return `${(durationMs / 1000).toFixed(durationMs < 10000 ? 1 : 0)}s`;
}

export function formatAutomationTerminalEvent(event: AutomationActivityEvent, token = "") {
  const source = event.source === "cli" ? "CLI" : "AI";
  const color = SOURCE_COLORS[event.source] || SOURCE_COLORS.ai;
  const tool = safeLabel(event.tool || "operation").replace(/_/g, " ");

  if (event.phase === "started") {
    const command = terminalNewlines(safeLabel(event.command || ""));
    const tier = /^T[0-3]$/.test(event.riskTier || "") ? event.riskTier : "";
    return [
      "\r\n",
      command ? commandBoundary(token, event.activityId, tier === "T0" ? "observe" : "change") : "",
      `${color}\x1b[1m[${source}]${RESET} ${tier ? tier + " · " : ""}${tool}\r\n`,
      command ? `${color}❯${RESET} ${command}\r\n` : "",
      command ? commandBoundary(token, event.activityId, "end") : "",
    ].join("");
  }

  if (event.phase === "cancelled") {
    return `\r\n${color}[${source} –]${RESET} ${DIM}cancelled · ${terminalNewlines(safeLabel(event.command || tool))}${RESET}\r\n`;
  }
  const output = event.output ? terminalNewlines(event.output) : "";
  const needsBreak = output && !output.endsWith("\r\n") ? "\r\n" : "";
  const duration = durationLabel(event.durationMs);
  const suffix = duration ? ` · ${duration}` : "";
  if (event.phase === "unverified") {
    return `${output}${needsBreak}\x1b[38;5;221m[${source} ?]${RESET} ${DIM}exit status unverified${suffix}${RESET}\r\n`;
  }
  if (event.phase === "failed") {
    const error = safeLabel(event.error || (event.exitCode ? `exit ${event.exitCode}` : "failed"));
    return commandBoundary(token, event.activityId, "failed") + `${output}${needsBreak}\x1b[38;5;203m[${source} ×]${RESET} ${DIM}${error}${suffix}${RESET}\r\n`;
  }
  return `${output}${needsBreak}\x1b[38;5;84m[${source} ✓]${RESET}${DIM}${suffix}${RESET}\r\n`;
}
