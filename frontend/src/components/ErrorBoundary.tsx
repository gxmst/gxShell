import { Component, type ReactNode } from "react";

type Props = { children: ReactNode; fallback?: ReactNode };
type State = { error: Error | null };

// Keep ErrorBoundary independent of the full i18n dictionary so the root entry
// chunk stays minimal and resilient even if a locale chunk fails to load.
const ERROR_COPY = {
  en: {
    title: "Something went wrong",
    copy: "Copy error",
    reload: "Reload",
  },
  zh: {
    title: "界面出现异常",
    copy: "复制错误信息",
    reload: "重新加载",
  },
} as const;

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (this.state.error) {
      // The app may have crashed before the language setting was read, so
      // fall back to the browser's own language for this last-resort screen.
      const copy = typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh")
        ? ERROR_COPY.zh
        : ERROR_COPY.en;
      return this.props.fallback || (
        <div role="alert" style={{ display: "flex", height: "100vh", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 12, padding: 24, color: "var(--text)", background: "var(--bg)" }}>
          <div style={{ fontSize: 16, fontWeight: 600 }}>{copy.title}</div>
          <div style={{ fontSize: 12, color: "var(--muted)", maxWidth: 520, textAlign: "center", fontFamily: "monospace", overflowWrap: "anywhere" }}>{this.state.error.message}</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn-secondary" onClick={() => navigator.clipboard?.writeText(this.state.error?.stack || this.state.error?.message || "")}>{copy.copy}</button>
            <button className="btn-primary" onClick={() => window.location.reload()}>{copy.reload}</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
