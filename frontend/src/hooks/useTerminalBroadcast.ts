import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { types } from "../../wailsjs/go/models";
import type { Tab } from "../types";
import type { LangKey } from "../i18n";
import { sameBatchTargets, type BatchCommandTarget, type ExecutionSummary } from "../utils/batchCommand";
import { isProdProfile } from "../utils/prodGuard";
import { isRemoteSession } from "../utils/sessionIdentity";
import { commandTarget, sendCheckedCommand } from "../utils/terminalCommand";

export function useTerminalBroadcast(
  tabs: Tab[],
  detached: string[],
  notify: (message: string, tone: "error" | "success") => void,
  tr: (key: LangKey, params?: Record<string, string>) => string,
  onSummary?: (summary: ExecutionSummary) => void,
  profiles?: ReadonlyMap<string, types.Profile>,
) {
  const [requested, setRequested] = useState(false);
  const [approvedProd, setApprovedProd] = useState<BatchCommandTarget[]>([]);
  const connectedSshTabs = useMemo(() => tabs.filter(isRemoteSession), [tabs]);
  const batchTargets = useMemo(() => connectedSshTabs.map(tab => commandTarget(tab, profiles?.get(tab.profileId))), [connectedSshTabs, profiles]);
  const eligible = useMemo(() => {
    const floating = new Set(detached);
    return batchTargets.filter(target => !floating.has(target.id));
  }, [batchTargets, detached]);
  const production = useMemo(() => eligible.filter(isProdProfile), [eligible]);
  // A prior opt-in cannot cover a new or reclassified production session.
  const includeProd = approvedProd.length > 0 && sameBatchTargets(approvedProd, production);
  const excludedProdCount = includeProd ? 0 : production.length;
  const selected = useMemo(() => includeProd ? eligible : eligible.filter(target => !isProdProfile(target)), [eligible, includeProd]);
  const targets = useMemo(() => selected.map(target => target.id), [selected]);
  const available = eligible.length >= 2;
  const broadcastInput = requested && available;
  // Long-lived xterm handlers and the command bar must use the same snapshot.
  const broadcastRef = useRef({ enabled: broadcastInput, targets, selected });
  broadcastRef.current = { enabled: broadcastInput, targets, selected };
  const onSummaryRef = useRef(onSummary);
  onSummaryRef.current = onSummary;
  useEffect(() => {
    if (!available) setRequested(false);
    if (approvedProd.length && (!broadcastInput || !includeProd)) setApprovedProd([]);
  }, [available, approvedProd, broadcastInput, includeProd]);

  const handleToggleBroadcast = useCallback(() => setRequested(value => available && !value), [available]);
  const toggleIncludeProd = useCallback(() => setApprovedProd(includeProd ? [] : production), [includeProd, production]);
  const handleSendBroadcast = useCallback(async (command: string) => {
    const current = broadcastRef.current;
    if (!current.enabled || current.targets.length === 0) return;
    const results = await Promise.allSettled(current.selected.map(target => sendCheckedCommand(target, command, tr)));
    const targetOutcomes = current.selected.map(({ id, title }, idx) => {
      const res = results[idx];
      return res.status === "fulfilled"
        ? { sessionId: id, title, status: "queued" as const }
        : { sessionId: id, title, status: "failed" as const, error: String(res.reason) };
    });
    const queued = targetOutcomes.filter(item => item.status === "queued").length;
    const failed = targetOutcomes.length - queued;
    if (queued > 0 && failed === 0) {
      notify(tr("broadcastSentCount", { count: String(queued) }), "success");
    } else if (queued > 0 && failed > 0) {
      notify(tr("inputQueuePartial", { ok: String(queued), total: String(targetOutcomes.length), failed: String(failed) }), "error");
    } else if (failed > 0) {
      notify(targetOutcomes[0]?.error || tr("inputQueueFailed"), "error");
    }
    onSummaryRef.current?.({
      id: `bc-${Date.now()}`,
      source: "broadcast",
      label: tr("broadcastSend"),
      command,
      status: queued === targetOutcomes.length ? "queued" : queued === 0 ? "failed" : "partial",
      targets: targetOutcomes,
      finishedAt: Date.now(),
    });
  }, [notify, tr]);

  return {
    connectedSshTabs,
    batchTargets,
    broadcastTargets: selected,
    connectedSshCount: targets.length,
    prodCount: production.length,
    excludedProdCount,
    includeProd,
    toggleIncludeProd,
    broadcastAvailable: available,
    broadcastRef,
    broadcastInput,
    handleToggleBroadcast,
    handleSendBroadcast,
  };
}
