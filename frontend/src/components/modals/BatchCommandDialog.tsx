import clsx from "clsx";
import { AlignLeft, Check, List, Radio, Repeat2, Send, ShieldAlert, Square, Timer } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { commandHostKey, commandTargetCount, sameBatchTarget, type BatchCommandOptions, type BatchCommandTarget } from "../../utils/batchCommand";
import { contextValue, extractPlaceholderSpecs, fillPlaceholders, initialCommandValues, saveRememberedVars } from "../../utils/commandVars";
import { isProdProfile } from "../../utils/prodGuard";
import { t } from "../../i18n";
import { DialogHeader, Label, ModalShell } from "./ModalShell";

export type BatchCommandRequest = {
  commandName: string;
  command: string;
  targets: BatchCommandTarget[];
};

export function BatchCommandDialog(props: {
  request: BatchCommandRequest;
  language: string;
  running: boolean;
  sent: number;
  total: number;
  onClose: () => void;
  onStart: (options: BatchCommandOptions, commands: ReadonlyMap<string, string>) => void;
  onStop: () => void;
}) {
  const lang = props.language;
  const [mode, setMode] = useState<BatchCommandOptions["mode"]>("whole");
  const [intervalMs, setIntervalMs] = useState(300);
  const [repeat, setRepeat] = useState(1);
  const { command, targets } = props.request;
  const shared = useMemo(() => extractPlaceholderSpecs(command, "shared"), [command]);
  const contextual = useMemo(() => extractPlaceholderSpecs(command, "context"), [command]);
  const [values, setValues] = useState(() => initialCommandValues(shared));
  const [overrides, setOverrides] = useState<Record<string, Record<string, string>>>({});
  // Production (red-tagged) hosts are excluded by default so batch commands
  // never hit production silently.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(
    props.request.targets.filter((target) => !isProdProfile(target)).map((target) => target.id),
  ));
  const previousTargets = useRef(props.request.targets);
  useLayoutEffect(() => {
    if (previousTargets.current === props.request.targets) return;
    const previous = new Map(previousTargets.current.map(target => [target.id, target]));
    previousTargets.current = props.request.targets;
    // Keep only choices for unchanged targets. New or reclassified sessions
    // need a fresh selection before they can receive the command.
    const retained = props.request.targets.filter(target => {
      const prior = previous.get(target.id);
      return prior && sameBatchTarget(prior, target) && prior.context?.cwd === target.context?.cwd;
    });
    setSelectedIds(selected => new Set(retained.filter(target => selected.has(target.id)).map(target => target.id)));
    setOverrides(current => Object.fromEntries(retained.map(target => [target.id, current[target.id] || {}])));
  }, [props.request.targets]);
  const selected = targets.filter(target => selectedIds.has(target.id));
  const selectedProdCount = selected.filter(isProdProfile).length;
  const excludedProdCount = targets.filter(isProdProfile).length - selectedProdCount;
  const toggleTarget = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const groups = new Map<string, BatchCommandTarget[]>();
  const previews = new Map<string, string>();
  const missing = new Map<string, string[]>();
  for (const target of targets) {
    const key = commandHostKey(target);
    const group = groups.get(key) || [];
    group.push(target);
    groups.set(key, group);
    const fields = contextual.filter(spec => !contextValue(target.context, spec.name) && !spec.defaultValue);
    missing.set(target.id, fields.map(spec => spec.name));
    previews.set(target.id, fillPlaceholders(command, values, { ...target.context, ...overrides[target.id] }, "batch"));
  }
  const ready = !!command.trim() && selected.length > 0 && shared.every(spec => values[spec.name]?.trim())
    && selected.every(target => missing.get(target.id)?.every(name => overrides[target.id]?.[name]?.trim()));
  const start = () => {
    if (!ready || props.running) return;
    if (shared.length) saveRememberedVars(values);
    const commands = new Map(selected.map(target => [target.id, previews.get(target.id)!]));
    props.onStart({ mode, intervalMs, repeat }, commands);
  };
  const progress = props.total > 0 ? Math.min(100, (props.sent / props.total) * 100) : 0;

  return (
    <ModalShell onClose={() => props.running ? props.onStop() : props.onClose()} animateClose={!props.running} ariaLabel={t(lang, "batchCommandTitle")}>
      <div className="batch-command-dialog">
        <DialogHeader
          icon={<Radio size={15} />}
          title={t(lang, "batchCommandTitle")}
          description={props.request.commandName + " · " + commandTargetCount(lang, selected)}
        />
        {shared.length > 0 && (
          <div className="batch-command-fields">
            {shared.map(spec => (
              <Label key={spec.name} text={spec.name}>
                <input className="input" disabled={props.running} value={values[spec.name]} placeholder={spec.defaultValue}
                  onChange={event => setValues({ ...values, [spec.name]: event.target.value })} />
              </Label>
            ))}
          </div>
        )}
        {!contextual.length && <pre className="batch-command-preview">{fillPlaceholders(command, values)}</pre>}

        <div className="batch-command-targets" aria-label={t(lang, "batchCommandTargets")}>
          {Array.from(groups, ([key, members]) => {
            const { user, host, port, name } = members[0].context || {};
            const address = host ? (user ? user + "@" : "") + host + (port && port !== "22" ? ":" + port : "") : name;
            const sends = members.filter(target => selectedIds.has(target.id)).length * Math.max(1, Math.min(20, Math.floor(repeat)));
            return (
              <section className="batch-host" key={key} aria-label={address}>
                {(address || sends > 1) && (
                  <div className="batch-host-heading">
                    <strong>{address}</strong>
                    {sends > 1 && <small>{t(lang, "batchHostSends", { count: String(sends) })}</small>}
                  </div>
                )}
                {members.map(target => {
                  const isProd = isProdProfile(target);
                  const checked = selectedIds.has(target.id);
                  return (
                    <div key={target.id} className={clsx("batch-target", contextual.length > 0 && "batch-target-preview")}>
                      <button
                        type="button"
                        aria-pressed={checked}
                        disabled={props.running}
                        title={target.title}
                        onClick={() => toggleTarget(target.id)}
                        className={clsx("batch-target-toggle", checked && "batch-target-selected", isProd && "batch-target-prod")}
                      >
                        {checked && <Check size={11} aria-hidden="true" />}
                        <span>{target.title}</span>
                        {isProd && <em className="batch-target-prod-tag">PROD</em>}
                      </button>
                      {contextual.length > 0 && <code>{previews.get(target.id)}</code>}
                      {checked && missing.get(target.id)?.map(field => (
                        <Label key={field} text={target.title + " · " + field}>
                          <input className="input" value={overrides[target.id]?.[field] || ""} disabled={props.running}
                            onChange={event => setOverrides({ ...overrides, [target.id]: { ...overrides[target.id], [field]: event.target.value } })} />
                        </Label>
                      ))}
                    </div>
                  );
                })}
              </section>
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
          <button className={selectedProdCount > 0 ? "btn-danger" : "btn-primary"} disabled={props.running || !ready} onClick={start}><Send size={13} /> {t(lang, "batchCommandConfirm")}</button>
        </div>
      </div>
    </ModalShell>
  );
}
