import { useEffect, useState } from "react";
import {
  ArrowDown, ArrowUp, Box, ChevronRight, Copy, Cpu, FileText, HardDrive, LoaderCircle, MemoryStick,
  Play, RefreshCw, RotateCw, Server, Square, Terminal,
} from "lucide-react";
import { api, type CommandTarget, type CommandTemplate, type Metrics, type Profile, type SessionInfo } from "../api";
import { formatBytes, formatSpeed } from "../format";
import { t, type Locale } from "../i18n";
import { Commands } from "./Commands";
import { ConfirmSheet, copyText, errorText, SearchField, Segments, Sheet, type Notify } from "./UI";

const criticalUnits = new Set(["ssh", "sshd", "systemd-networkd", "NetworkManager", "networking"]);
type Section = "overview" | "commands" | "docker" | "services";
type Props = {
  session: SessionInfo;
  profile?: Profile;
  metricsHistory: Metrics[];
  commands: CommandTemplate[];
  onCommandsChanged: () => Promise<void>;
  locale: Locale;
  onRunInTerminal: (sessionId: string, command: string, target: CommandTarget) => Promise<void>;
  onOpenContainer: (id: string, name: string) => Promise<void>;
  notify: Notify;
};

export function OpsTab(props: Props) {
  const { locale, profile, session, metricsHistory, commands, onCommandsChanged, onRunInTerminal, notify } = props;
  const [section, setSection] = useState<Section>("overview");
  return <div className="ops">
    <Segments<Section> label={t(locale, "tabOps")} options={[
      ["overview", t(locale, "opsOverview")], ["commands", t(locale, "opsCommands")],
      ["docker", t(locale, "opsDocker")], ["services", t(locale, "opsServices")],
    ]} value={section} onChange={setSection} />
    <div key={section} className="main-scroll">
      {section === "overview" && <Overview history={metricsHistory} locale={locale} />}
      {section === "commands" && <Commands session={session} profile={profile} commands={commands}
        onCommandsChanged={onCommandsChanged} onRun={(command, target) => onRunInTerminal(session.id, command, target)} locale={locale} notify={notify} />}
      {(section === "docker" || section === "services") && <Resources {...props} docker={section === "docker"} />}
    </div>
  </div>;
}

function Sparkline({ data }: { data: number[] }) {
  const samples = data.length === 1 ? [data[0], data[0]] : data;
  const points = samples.map((value, i) => {
    const x = i * 180 / (samples.length - 1);
    const y = 42 - Math.min(100, Math.max(0, value)) * 0.4;
    return x.toFixed(1) + "," + y.toFixed(1);
  }).join(" ");
  return <svg viewBox="0 0 180 46" preserveAspectRatio="none" aria-hidden="true">
    <polygon points={"0,46 " + points + " 180,46"} fill="currentColor" opacity="0.12" />
    <polyline points={points} stroke="currentColor" fill="none" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
  </svg>;
}

function Overview({ history, locale }: { history: Metrics[]; locale: Locale }) {
  const metrics = history[history.length - 1];
  if (!metrics?.online) return <div className="empty-state"><Server size={30} />{metrics?.error || t(locale, "unavailable")}</div>;
  const series = history.filter(entry => entry.online);
  const disk = Math.min(100, Math.max(0, metrics.diskPercent));
  return <>
    <div className="row overview-heading">
      <div className="two-lines grow">
        <strong>{metrics.host || t(locale, "monitor")}</strong>
        <small>{[metrics.os, metrics.cpuCount && metrics.cpuCount + " " + t(locale, "cores")].filter(Boolean).join(" · ")}</small>
      </div>
      {metrics.latencyMs > 0 && <span className="row latency"><span className="live-dot" />{metrics.latencyMs} ms</span>}
    </div>
    <div className="metric-grid">
      {([["cpu", "cpuPercent", Cpu], ["memory", "memoryPercent", MemoryStick]] as const).map(([label, key, Icon]) =>
        <div key={key} className={"metric " + label}>
          <div className="row"><Icon size={17}/>{t(locale, label)}</div>
          <strong>{metrics[key].toFixed(1)}<small>%</small></strong>
          <Sparkline data={series.map(m => m[key])} />
        </div>)}
      <div className="metric disk">
        <div className="row"><HardDrive size={17} />{t(locale, "disk")}
          <span className="muted grow">{metrics.diskTotal && metrics.diskUsed + " / " + metrics.diskTotal}</span>
          <b>{disk.toFixed(1)}%</b>
        </div>
        <div className="bar-track"><div className={disk >= 85 ? "full" : ""} style={{ width: disk + "%" }} /></div>
      </div>
    </div>
    <div className="list readings">
      {metrics.memoryTotalMb > 0 && <div className="list-row"><span>{t(locale, "memory")}</span>
        {formatBytes(metrics.memoryUsedMb * 1048576)} / {formatBytes(metrics.memoryTotalMb * 1048576)}</div>}
      <div className="list-row"><span>{t(locale, "network")}</span><div className="row speeds">
        <ArrowDown className="accent" size={15}/>{formatSpeed(metrics.networkRxPerSec)}
        <ArrowUp size={15}/>{formatSpeed(metrics.networkTxPerSec)}
      </div></div>
      {metrics.loadAverage && <div className="list-row"><span>{t(locale, "load")}</span>{metrics.loadAverage}</div>}
      {metrics.uptime && <div className="list-row"><span>{t(locale, "uptime")}</span>{metrics.uptime}</div>}
    </div>
    {!!metrics.topProcesses?.length && <section>
      <h2 className="section-title">{t(locale, "topProcesses")}</h2>
      <div className="list">
        <div className="process muted"><span>PID</span><span /><span>CPU</span><span>{t(locale, "memory")}</span></div>
        {metrics.topProcesses.slice(0, 8).map(proc => <div key={proc.pid} className="process mono">
          <span className="muted">{proc.pid}</span><span className="truncate">{proc.command}</span>
          <span>{proc.cpu.toFixed(1)}%</span><span>{proc.memory.toFixed(1)}%</span>
        </div>)}
      </div>
    </section>}
  </>;
}

type Resource = { id: string; name: string; subtitle: string; detail: string; status: string; active: boolean };
type Action = "start" | "stop" | "restart" | "reload";

async function fetchResources(sessionId: string, docker: boolean, all: boolean): Promise<Resource[]> {
  if (docker) {
    const containers = await api.listDocker(sessionId, all);
    return containers.map(c => ({
      id: c.id, name: c.names?.[0] || c.id.slice(0, 12), subtitle: c.image,
      detail: [c.status, c.ports].filter(Boolean).join(" · "), status: c.state, active: c.state === "running",
    }));
  }
  const services = await api.listServices(sessionId);
  return services.map(s => ({
    id: s.name, name: s.name, subtitle: s.description, status: s.activeState, active: s.activeState === "active",
    detail: [s.enabled, s.subState, s.resourceStats && s.cpuPercent.toFixed(1) + "% CPU · " + formatBytes(s.memoryBytes)].filter(Boolean).join(" · "),
  }));
}

function Resources({ docker, session, locale, onOpenContainer, notify }: Props & { docker: boolean }) {
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(true);
  const [revision, setRevision] = useState(0);
  const [items, setItems] = useState<Resource[]>([]);
  const [limit, setLimit] = useState(40);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Resource>();
  const [action, setAction] = useState<Action>();
  const [logs, setLogs] = useState(false);
  const [opening, setOpening] = useState(false);
  const id = session.id;
  const reload = () => setRevision(n => n + 1);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    void fetchResources(id, docker, all).then(result => {
      if (current) setItems(result);
    }).catch(err => {
      if (current) setError(errorText(err));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [id, docker, all, revision]);
  const filter = query.trim().toLowerCase();
  const matching = items.filter(item => !filter || (item.name + " " + item.subtitle).toLowerCase().includes(filter));
  const Icon = docker ? Box : Server;
  const critical = !docker && action === "stop" && selected && criticalUnits.has(selected.name.replace(/\.service$/, ""));
  const change = async () => {
    if (!selected || !action) return;
    if (docker) {
      if (action === "reload") return;
      await api.dockerAction(id, selected.id, action);
    } else {
      const result = await api.serviceAction(id, selected.id, action, !!critical);
      if (!result.verified) {
        reload();
        notify([session.name, selected.name, t(locale, "unverified"), result.verification].filter(Boolean).join(" · "), "info");
        setSelected(undefined);
        return;
      }
    }
    notify([session.name, selected.name, t(locale, "actionDone")].join(" · "), "ok");
    setSelected(undefined);
    reload();
  };
  const attach = async () => {
    if (!selected || opening) return;
    setOpening(true);
    try { await onOpenContainer(selected.id, selected.name); }
    catch (err) { notify(errorText(err), "error"); }
    finally { setOpening(false); }
  };
  return <>
    <div className="row">
      <SearchField locale={locale} query={query} onChange={value => { setQuery(value); setLimit(40); }}
        placeholder={t(locale, docker ? "searchContainers" : "searchServices")} />
      <button className="icon-btn subtle" onClick={reload} disabled={loading} aria-label={t(locale, "refresh")}><RefreshCw size={18} className={loading ? "spin" : ""}/></button>
    </div>
    {docker && <label className="check-row"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} />{t(locale, "showAll")}</label>}
    {error ? <div className="notice danger" role="alert">{error}</div> :
      !matching.length ? <div className="empty-state">{loading ? <LoaderCircle className="spin"/> :
        t(locale, filter ? "noMatch" : docker ? "noContainers" : "noServices")}</div> :
        <div className="list" aria-busy={loading}>
          {matching.slice(0, limit).map(item => <button key={item.id} className="list-row resource" disabled={loading} onClick={() => setSelected(item)}>
            <Icon size={19} className="muted" />
            <span className="two-lines grow"><strong>{item.name}</strong><small>{item.subtitle}</small></span>
            <span className={"state " + (item.active ? "running" : "")}>{item.status}</span><ChevronRight size={15} className="muted" />
          </button>)}
          {matching.length > limit && <button className="list-row accent" onClick={() => setLimit(limit + 40)}>{t(locale, "loadMore")}</button>}
        </div>}
    {selected && <Sheet locale={locale} title={selected.name} busy={opening} onClose={() => setSelected(undefined)}>
      <strong className="path">{session.name} · {selected.status}</strong>
      <p className="path">{selected.subtitle}</p>
      {selected.detail && <p className="path muted">{selected.detail}</p>}
      <div className="list">
        <button className="list-row" disabled={opening} onClick={() => setLogs(true)}><FileText size={18}/>{t(locale, "logs")}</button>
        {selected.active && docker && <button className="list-row" disabled={opening} onClick={attach}><Terminal size={18}/>{t(locale, "execShell")}</button>}
        {selected.active && !docker && <button className="list-row" onClick={() => setAction("reload")}><RefreshCw size={18}/>{t(locale, "reload")}</button>}
        {selected.active ? <>
          <button className="list-row" disabled={opening} onClick={() => setAction("restart")}><RotateCw size={18}/>{t(locale, "restart")}</button>
          <button className="list-row destructive" disabled={opening} onClick={() => setAction("stop")}><Square size={18}/>{t(locale, "stop")}</button>
        </> : <button className="list-row" onClick={() => setAction("start")}><Play size={18}/>{t(locale, "start")}</button>}
      </div>
      {action && <ConfirmSheet title={t(locale, "confirmAction")} locale={locale} action={t(locale, action)}
        onClose={() => setAction(undefined)} onConfirm={change} danger={action === "stop" || action === "restart"}>
        <p>{session.name} · {selected.name}</p>
        {critical && <p className="notice warn">{t(locale, "criticalUnitWarn")}</p>}
      </ConfirmSheet>}
      {logs && <LogSheet item={selected} docker={docker} session={session} locale={locale} notify={notify} close={() => setLogs(false)} />}
    </Sheet>}
  </>;
}

function LogSheet({ item, docker, session, locale, notify, close }: {
  item: Resource; docker: boolean; session: SessionInfo; locale: Locale; notify: Notify; close: () => void;
}) {
  const [tail, setTail] = useState(100);
  const [refresh, setRefresh] = useState(0);
  const [content, setContent] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setError("");
    setContent(undefined);
    const fetchLogs = docker ? api.dockerLogs : api.serviceLogs;
    void fetchLogs(session.id, item.id, tail).then(result => {
      if (current) setContent(result.logs || "");
    }).catch(err => { if (current) setError(errorText(err)); });
    return () => { current = false; };
  }, [session.id, item.id, tail, docker, refresh]);
  return <Sheet locale={locale} title={item.name + " · " + t(locale, "logs")} onClose={close} large>
    <div className="row">
      <select className="input grow" value={tail} aria-label={t(locale, "lines")} onChange={e => setTail(Number(e.target.value))}>
        {[100, 300, 500].map(n => <option key={n} value={n}>{n} {t(locale, "lines")}</option>)}
      </select>
      <button className="icon-btn" aria-label={t(locale, "refresh")} onClick={() => setRefresh(n => n + 1)}><RefreshCw size={18}/></button>
      <button className="icon-btn" disabled={!content} aria-label={t(locale, "copy")} onClick={() => copyText(content!, locale, notify)}><Copy size={18}/></button>
    </div>
    {error ? <p className="notice danger" role="alert">{error}</p> : content === undefined ? <LoaderCircle className="spin center"/> :
      <pre className="code-preview logs">{content || t(locale, "noLogs")}</pre>}
  </Sheet>;
}
