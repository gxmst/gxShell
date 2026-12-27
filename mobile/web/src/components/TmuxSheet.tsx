import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, LoaderCircle, RefreshCw } from "lucide-react";
import { api, MobileApiError, sessionAddress, SessionEndedError, sessionKey, type SessionInfo, type TmuxPreview, type TmuxSession } from "../api";
import { t, type Locale } from "../i18n";
import { ConfirmSheet, Sheet } from "./UI";

type Props = {
  host: SessionInfo;
  locale: Locale;
  onClose: () => void;
  onAttach: (target: TmuxSession) => Promise<void>;
};

function failure(err: unknown, locale: Locale) {
  if (err instanceof SessionEndedError) return t(locale, "sessionEnded");
  if (err instanceof MobileApiError) {
    switch (err.message) {
      case "tmuxMissing":
      case "tmuxTargetChanged":
      case "tmuxTooLarge":
        return t(locale, err.message);
    }
  }
  return t(locale, "tmuxFailed");
}

function describe(item: TmuxSession, locale: Locale) {
  const clients = item.clients ? t(locale, "tmuxClients") + " " + item.clients : t(locale, "tmuxDetached");
  return [item.key.split(":").pop(), t(locale, "tmuxWindows") + " " + item.windows, clients].join(" · ");
}

function Refresh({ loading, reload, locale }: { loading: boolean; reload: () => void; locale: Locale }) {
  return <button type="button" className="icon-btn subtle" aria-label={t(locale, "refresh")} disabled={loading} onClick={reload}>
    {loading ? <LoaderCircle className="spin" size={18} aria-label={t(locale, "loading")} /> : <RefreshCw size={18} />}
  </button>;
}

function useSnapshot<T>(read: (signal: AbortSignal) => Promise<T>, locale: Locale) {
  const [revision, setRevision] = useState(0);
  const [value, setValue] = useState<T>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    setValue(undefined);
    void read(signal).then(result => {
      if (!signal.aborted) setValue(result);
    }).catch(err => { if (!signal.aborted) setError(failure(err, locale)); });
    return () => controller.abort();
  }, [read, revision, locale]);
  return { value, error, reload: () => setRevision(n => n + 1) };
}

export function TmuxSheet(props: Props) {
  // Remount even when the same profile is reconnected on another transport.
  return <SessionList key={sessionKey(props.host)} {...props} />;
}

function SessionList(props: Props) {
  const { locale, onClose } = props;
  const [host] = useState(props.host);
  const [selected, setSelected] = useState<TmuxSession>();
  const read = useCallback((signal: AbortSignal) => api.listTmux(host, signal), [host]);
  const { value: items, error, reload } = useSnapshot(read, locale);

  return <Sheet title={t(locale, "tmuxSessions")} locale={locale} onClose={onClose}>
    <div className="row">
      <strong className="mono grow">{sessionAddress(host) || host.name}</strong>
      <Refresh loading={!items && !error} reload={reload} locale={locale} />
    </div>
    {error && <p role="alert" className="notice danger">{error}</p>}
    {items && (items.length ? <>
      <small>{t(locale, "tmuxHint")}</small>
      <div className="list">{items.map(item => <button className="list-row" type="button" key={item.key} onClick={() => setSelected(item)}>
        <span className="two-lines grow"><strong>{item.name}</strong><small>{describe(item, locale)}</small></span>
        <ChevronRight size={17} />
      </button>)}</div>
    </> : <p role="status">{t(locale, "tmuxEmpty")}</p>)}
    {selected && <PanePreview {...props} host={host} item={selected} onClose={() => setSelected(undefined)} />}
  </Sheet>;
}

function PanePreview({ host, item, locale, onClose, onAttach }: Props & { item: TmuxSession }) {
  const read = useCallback((signal: AbortSignal) => api.previewTmux(host, item.key, signal), [host, item.key]);
  const { value: preview, error, reload } = useSnapshot<TmuxPreview>(read, locale);
  const [confirm, setConfirm] = useState(false);
  const output = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [preview]);

  const target = preview?.session ?? item;
  const address = sessionAddress(host) || host.name;
  return <Sheet title={target.name} locale={locale} onClose={onClose}>
    <div className="row">
      <div className="grow"><p className="mono">{address}</p><small>{describe(target, locale)}</small></div>
      <Refresh loading={!preview && !error} reload={reload} locale={locale} />
    </div>
    {error && <p role="alert" className="notice danger">{error}</p>}
    {preview && <>
      <small>{t(locale, "tmuxSnapshot")} · {target.pane}</small>
      <pre ref={output} className="code-preview tmux-output" dir="ltr">{preview.output || t(locale, "tmuxBlank")}</pre>
      <button type="button" className="btn btn-primary" onClick={() => setConfirm(true)}>{t(locale, "tmuxAttach")}</button>
      {confirm && <ConfirmSheet locale={locale} title={t(locale, "tmuxConfirm")} action={t(locale, "tmuxAttach")} danger={false}
        onClose={() => setConfirm(false)} onConfirm={async () => {
          try { await onAttach(target); }
          catch (err) { throw new Error(failure(err, locale)); }
        }}>
        <strong>{address} · {target.name} · {target.pane}</strong>
        <p>{t(locale, "tmuxShared")}</p>
      </ConfirmSheet>}
    </>}
  </Sheet>;
}
