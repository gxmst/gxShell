import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SendCommandToTerminal } from "../../wailsjs/go/app/App";
import type { Tab } from "../types";
import type { LangKey } from "../i18n";
import type { ExecutionSummary } from "../utils/batchCommand";
import { isRemoteSession } from "../utils/sessionIdentity";

export function useTerminalBroadcast(
  tabs: Tab[],
  detached: string[],
  notify: (message: string, tone: "error" | "success") => void,
  tr: (key: LangKey, params?: Record<string, string>) => string,
  onSummary?: (summary: ExecutionSummary) => void,
  prodProfileIds?: Set<string>,
) {
  const [requested, setRequested] = useState(false);
  const [includeProd, setIncludeProd] = useState(false);
  const connectedSshTabs = useMemo(() => tabs.filter(isRemoteSession), [tabs]);
  const titleByIdRef = useRef<Map<string, string>>(new Map());
  titleByIdRef.current = new Map(connectedSshTabs.map(tab => [tab.id, tab.title]));
  const eligibleTabs = useMemo(() => {
    const floating = new Set(detached);
    return connectedSshTabs.filter(tab => !floating.has(tab.id));
  }, [connectedSshTabs, detached]);
  const prodTabs = useMemo(
    () => prodProfileIds ? eligibleTabs.filter(tab => prodProfileIds.has(tab.profileId)) : [],
    [eligibleTabs, prodProfileIds],
  );
  const excludedProdCount = includeProd ? 0 : prodTabs.length;
  const targets = useMemo(() => {
    if (includeProd || !prodProfileIds || prodProfileIds.size === 0) {
      return eligibleTabs.map(tab => tab.id);
    }
    return eligibleTabs.filter(tab => !prodProfileIds.has(tab.profileId)).map(tab => tab.id);
  }, [eligibleTabs, includeProd, prodProfileIds]);
  const available = eligibleTabs.length >= 2;
  const broadcastInput = requested && available;
  // Long-lived xterm handlers and the command bar must use the same snapshot.
  const broadcastRef = useRef({ enabled: broadcastInput, targets });
  broadcastRef.current = { enabled: broadcastInput, targets };
  const onSummaryRef = useRef(onSummary);
  onSummaryRef.current = onSummary;
  useEffect(() => {
    if (!available) {
      setRequested(false);
      setIncludeProd(false);
    }
  }, [available]);
  useEffect(() => {
    if (!requested) setIncludeProd(false);
  }, [requested]);

  const handleToggleBroadcast = useCallback(() => setRequested(value => available && !value), [available]);
  const toggleIncludeProd = useCallback(() => setIncludeProd(value => !value), []);
  const handleSendBroadcast = useCallback(async (command: string) => {
    const current = broadcastRef.current;
    if (!current.enabled || current.targets.length === 0) return;
    const snapshotTargets = [...current.targets];
    const results = await Promise.allSettled(snapshotTargets.map(id => SendCommandToTerminal(id, command)));
    const targetOutcomes = snapshotTargets.map((id, idx) => {
      const res = results[idx];
      const title = titleByIdRef.current.get(id) || id;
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
    connectedSshCount: targets.length,
    prodCount: prodTabs.length,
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
