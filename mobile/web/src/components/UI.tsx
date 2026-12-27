import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle, Search, Server, X } from "lucide-react";
import { t, type Locale } from "../i18n";

export type Notify = (msg: string, kind?: "ok" | "error" | "info") => void;

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function Sheet({ title, locale, children, onClose, busy = false, large = false }: {
  title: string;
  locale: Locale;
  children: ReactNode;
  onClose?: () => void;
  busy?: boolean;
  large?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const onClosed = useRef(onClose);
  useLayoutEffect(() => { onClosed.current = onClose; }, [onClose]);
  const dismiss = () => {
    if (busy || !onClose || closing) return;
    if (!window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches) onClose();
    else setClosing(true);
  };
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => onClosed.current?.(), 155);
    return () => window.clearTimeout(timer);
  }, [closing]);

  return createPortal(
    <dialog ref={ref} aria-labelledby={id} aria-modal="true" aria-busy={busy}
      className={`sheet${closing ? " leaving" : ""}${large ? " large" : ""}`}
      onCancel={event => {
        // React propagates cancel through portals. Android Back and Escape
        // must only dismiss the top dialog, including when it is busy.
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }}
      onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <div className="sheet-content">
        <header className="sheet-title">
          <h2 id={id}>{title}</h2>
          {busy && <LoaderCircle className="spin" size={19} aria-label={t(locale, "loading")} />}
          {onClose && !busy && <button className="icon-btn subtle" type="button" onClick={dismiss} aria-label={t(locale, "close")}><X size={19} /></button>}
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </dialog>, document.body,
  );
}

export function ConfirmSheet({ title, locale, children, onClose, onConfirm, action, danger = true }: {
  title: string;
  locale: Locale;
  children: ReactNode;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  action: string;
  danger?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return <Sheet title={title} locale={locale} onClose={onClose} busy={busy}>
    <div className="confirm-content">{children}</div>
    {error && <p className="notice danger" role="alert">{error}</p>}
    <footer className="sheet-actions">
      <button type="button" className="btn" disabled={busy} onClick={onClose}>{t(locale, "cancel")}</button>
      <button type="button" className={danger ? "btn btn-danger" : "btn btn-primary"} disabled={busy} onClick={submit}>{action}</button>
    </footer>
  </Sheet>;
}

export function Segments<T extends string>({ options, value, onChange, label }: {
  options: readonly (readonly [T, ReactNode])[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const index = options.findIndex(([key]) => key === value);
  return <div className="segments" role="group" aria-label={label}>
    <span className="segment-track" aria-hidden="true">
      <span style={{ width: 100 / options.length + "%", transform: `translateX(${index * 100}%)` }} />
    </span>
    {options.map(([key, text]) => <button key={key} type="button" aria-pressed={value === key}
      onClick={() => onChange(key)}>{text}</button>)}
  </div>;
}

export function SearchField({ query, onChange, placeholder, locale }: {
  query: string;
  onChange: (query: string) => void;
  placeholder: string;
  locale: Locale;
}) {
  return <div className="search-field">
    <Search size={18} aria-hidden="true" />
    <input value={query} onChange={e => onChange(e.target.value)} inputMode="search" aria-label={placeholder}
      placeholder={placeholder} autoCorrect="off" autoCapitalize="none" spellCheck={false} />
    {query && <button className="icon-btn" type="button" aria-label={t(locale, "clearSearch")} onClick={() => onChange("")}><X size={17} /></button>}
  </div>;
}

export function NoSession({ locale, onGoHosts, attached, onChoose }: {
  locale: Locale;
  onGoHosts: () => void;
  attached?: boolean;
  onChoose?: () => void;
}) {
  return <div className="main-scroll">
    <div className="empty-state">
      <span className="empty-art"><Server size={32} /></span>
      <h2>{t(locale, onChoose ? "selectSession" : "noActiveSession")}</h2>
      <p>{t(locale, attached ? "hostOnly" : onChoose ? "sessionEnded" : "noActiveSessionDesc")}</p>
      <button type="button" className="btn btn-primary" onClick={onChoose || onGoHosts}>{t(locale, onChoose ? "switchSession" : "goToHosts")}</button>
    </div>
  </div>;
}

export async function copyText(text: string, locale: Locale, notify: Notify) {
  try {
    await navigator.clipboard.writeText(text);
    notify(t(locale, "copied"), "ok");
  } catch {
    notify(t(locale, "copyFailed"), "error");
  }
}
