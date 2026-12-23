import clsx from "clsx";
import { AlignLeft, List, Radio, Repeat2, Send, ShieldAlert, Square, Timer } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BatchCommandOptions } from "../../utils/batchCommand";
import { t } from "../../i18n";
import { DialogHeader, ModalShell } from "./ModalShell";

export type BatchCommandRequest = {
  commandName: string;
  command: string;
  targets: Array<{ id: string; title: string; color?: string }>;
};

export function BatchCommandDialog(props: {
  request: BatchCommandRequest;
  language: string;
  running: boolean;
  sent: number;
  total: number;
  onClose: () => void;
  onStart: (options: BatchCommandOptions, selectedTargetIds: string[]) => void;
  onStop: () => void;
}) {
  const lang = props.language;
  const [mode, setMode] = useState<BatchCommandOptions["mode"]>("whole");
  const [intervalMs, setIntervalMs] = useState(300);
  const [repeat, setRepeat] = useState(1);
  // Production (red-tagged) hosts are excluded by default so batch commands
  // never hit production silently.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(
    props.request.targets.filter((target) => target.color !== "red").map((target) => target.id),
  ));
  const seenTargetIdsRef = useRef<Set<string>>(new Set(props.request.targets.map((target) => target.id)));
  useEffect(() => {
    const alive = new Set(props.request.targets.map((target) => target.id));
    setSelectedIds((prev) => {
      const next = new Set<string>();
      let changed = false;
      for (const id of prev) {
        if (alive.has(id)) next.add(id);
        else changed = true;
      }
      for (const target of props.request.targets) {
        if (!seenTargetIdsRef.current.has(target.id) && target.color !== "red") {
          next.add(target.id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    seenTargetIdsRef.current = alive;
  }, [props.request.targets]);
  const targetKeySet = useMemo(() => new Set(props.request.targets.map((target) => target.id)), [props.request.targets]);
  const activeSelectedIds = useMemo(
    () => props.request.targets.filter((target) => selectedIds.has(target.id)).map((target) => target.id),
    [props.request.targets, selectedIds],
  );
  const selectedProdCount = useMemo(
    () => props.request.targets.filter((target) => target.color === "red" && selectedIds.has(target.id)).length,
    [props.request.targets, selectedIds],
  );
  const excludedProdCount = useMemo(
    () => props.request.targets.filter((target) => target.color === "red" && !selectedIds.has(target.id)).length,
    [props.request.targets, selectedIds],
  );
  const toggleTarget = (id: string) => {
    if (props.running || !targetKeySet.has(id)) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const progress = props.total > 0 ? Math.min(100, (props.sent / props.total) * 100) : 0;

  return (
    <ModalShell onClose={() => props.running ? props.onStop() : props.onClose()} animateClose={!props.running} ariaLabel={t(lang, "batchCommandTitle")}>
      <div className="batch-command-dialog">
        <DialogHeader
          icon={<Radio size={15} />}
          title={t(lang, "batchCommandTitle")}
          description={`${props.request.commandName} · ${t(lang, activeSelectedIds.length === 1 ? "sessionCountOne" : "sessionCountMany", { count: String(activeSelectedIds.length) })}`}
        />

        <pre className="batch-command-preview">{props.request.command}</pre>

        <div className="batch-command-targets" aria-label={t(lang, "batchCommandTargets")}>
          {props.request.targets.map((target) => {
            const isProd = target.color === "red";
            const checked = selectedIds.has(target.id);
            return (
              <button
                key={target.id}
                type="button"
                aria-pressed={checked}
                disabled={props.running}
                title={target.id}
                onClick={() => toggleTarget(target.id)}
                className={clsx(
                  "batch-target-toggle",
                  checked && "batch-target-selected",
                  isProd && "batch-target-prod",
                )}
              >
                {isProd && <span className="batch-target-prod-dot" aria-hidden="true" />}
                <span>{target.title}</span>
                {isProd && <em className="batch-target-prod-tag">PROD</em>}
              </button>
            );
          })}
        </div>

        {(selectedProdCount > 0 || excludedProdCount > 0) && (
          <div className={clsx("batch-prod-note", selectedProdCount > 0 && "batch-prod-warning")} role="status">
            <ShieldAlert size={13} />
            <span>
              {selectedProdCount > 0
                ? t(lang, "batchProdSelectedWarning", { count: String(selectedProdCount) })
                : t(lang, "batchProdExcludedHint", { count: String(excludedProdCount) })}
            </span>
          </div>
        )}

        <div className="batch-command-options">
          <div className="batch-command-segmented" role="group" aria-label={t(lang, "batchCommandSendMode")}>
            <button type="button" className={mode === "whole" ? "active" : ""} disabled={props.running} onClick={() => setMode("whole")}><AlignLeft size={12} /> {t(lang, "batchCommandWhole")}</button>
            <button type="button" className={mode === "lines" ? "active" : ""} disabled={props.running} onClick={() => setMode("lines")}><List size={12} /> {t(lang, "batchCommandLines")}</button>
          </div>
          <label><Timer size={12} /><span>{t(lang, "batchCommandInterval")}</span><input type="number" min={0} max={10000} step={100} disabled={props.running} value={intervalMs} onChange={(event) => setIntervalMs(Number(event.target.value))} /><small>ms</small></label>
          <label><Repeat2 size={12} /><span>{t(lang, "batchCommandRepeat")}</span><input type="number" min={1} max={20} disabled={props.running} value={repeat} onChange={(event) => setRepeat(Number(event.target.value))} /></label>
        </div>

        {props.running && (
          <div className="batch-command-progress" role="status">
            <div><span>{t(lang, "batchCommandSent")}</span><strong>{props.sent}/{props.total}</strong></div>
            <div className="batch-command-progress-track"><span style={{ width: `${progress}%` }} /></div>
          </div>
        )}

        <div className="dialog-footer">
          <button className="btn-secondary" onClick={props.running ? props.onStop : props.onClose}>{props.running ? <Square size={12} /> : null}{props.running ? t(lang, "stop") : t(lang, "cancel")}</button>
          <button className={selectedProdCount > 0 ? "btn-danger" : "btn-primary"} disabled={props.running || activeSelectedIds.length === 0 || !props.request.command} onClick={() => props.onStart({ mode, intervalMs, repeat }, activeSelectedIds)}><Send size={13} /> {t(lang, "batchCommandConfirm")}</button>
        </div>
      </div>
    </ModalShell>
  );
}
