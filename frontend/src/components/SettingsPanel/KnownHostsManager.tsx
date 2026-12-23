import { useEffect, useMemo, useState } from "react";
import { RefreshCw, Search, ShieldCheck, Trash2, X } from "lucide-react";
import { ListKnownHosts, RemoveKnownHost } from "../../../wailsjs/go/app/App";
import { sshmanager } from "../../../wailsjs/go/models";
import { t } from "../../i18n";

// KnownHostsManager lists the trusted SSH host keys and lets the user forget
// one. Forgetting an entry means the next connection to that host goes through
// trust-on-first-use again. It reads live from the backend known_hosts file,
// not settings.json, so it refreshes on mount and after every removal.
export function KnownHostsManager({ language, onNotify }: { language: string; onNotify?: (text: string, tone?: "info" | "error" | "success") => void }) {
  const lang = language;
  const [entries, setEntries] = useState<sshmanager.KnownHostEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [filter, setFilter] = useState("");

  const load = () => {
    setLoading(true);
    ListKnownHosts()
      .then((list) => setEntries(list || []))
      .catch(() => setEntries([]))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  const filtered = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    if (!q) return entries;
    return entries.filter((entry) =>
      entry.hosts.toLocaleLowerCase().includes(q)
      || entry.fingerprint.toLocaleLowerCase().includes(q)
      || entry.keyType.toLocaleLowerCase().includes(q),
    );
  }, [entries, filter]);

  const remove = async (entry: sshmanager.KnownHostEntry) => {
    const key = `${entry.hosts}|${entry.fingerprint}`;
    setBusy(key);
    try {
      await RemoveKnownHost(entry.hosts, entry.fingerprint);
      setEntries((prev) => prev.filter((e) => !(e.hosts === entry.hosts && e.fingerprint === entry.fingerprint)));
      onNotify?.(t(lang, "knownHostRemoved"), "success");
    } catch (err) {
      onNotify?.(String(err), "error");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="panel dense space-y-1.5">
      <div className="known-hosts-toolbar">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold"><ShieldCheck size={13} /> {t(lang, "knownHosts")}</span>
        <div className="flex items-center gap-1.5">
          {!loading && entries.length > 0 && (
            <span className="known-hosts-count">
              {filter.trim() ? `${filtered.length}/${entries.length}` : String(entries.length)}
            </span>
          )}
          <button className="icon-btn compact-icon" onClick={load} title={t(lang, "refresh")}><RefreshCw size={12} /></button>
        </div>
      </div>
      <div className="text-[10px] text-muted leading-snug">{t(lang, "knownHostsHint")}</div>
      {entries.length > 0 && (
        <div className="settings-search known-hosts-search" role="search">
          <Search size={12} aria-hidden="true" />
          <input
            className="input settings-search-input"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            placeholder={t(lang, "knownHostsFilterPlaceholder")}
            aria-label={t(lang, "knownHostsFilterPlaceholder")}
            spellCheck={false}
          />
          {filter && (
            <button type="button" className="settings-search-clear" onClick={() => setFilter("")} aria-label={t(lang, "close")} title={t(lang, "close")}>
              <X size={11} />
            </button>
          )}
        </div>
      )}
      {loading && <div className="text-[10px] text-muted">{t(lang, "loading")}</div>}
      {!loading && entries.length === 0 && <div className="text-[10px] text-muted">{t(lang, "noKnownHosts")}</div>}
      {!loading && entries.length > 0 && filtered.length === 0 && <div className="text-[10px] text-muted">{t(lang, "knownHostsNoMatches")}</div>}
      {filtered.length > 0 && (
        <div className="known-hosts-list">
          {filtered.map((entry) => {
            const key = `${entry.hosts}|${entry.fingerprint}`;
            return (
              <div key={key} className="known-host-row">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11px] font-mono">{entry.hosts}</div>
                  <div className="truncate text-[9px] text-muted font-mono">{entry.keyType} · {entry.fingerprint}</div>
                </div>
                <button className="icon-btn compact-icon text-bad" disabled={busy === key} onClick={() => remove(entry)} title={t(lang, "forgetHost")}><Trash2 size={11} /></button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
