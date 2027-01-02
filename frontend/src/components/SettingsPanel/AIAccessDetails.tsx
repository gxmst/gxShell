import { useEffect, useState } from "react";
import { ChevronRight, Copy } from "lucide-react";
import { GetMCPConnectionInfo, type MCPConnectionInfo } from "../../../wailsjs/go/app/App";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { t } from "../../i18n";
import { writeClipboardText } from "../../utils/clipboard";

function connectionPrompt(lang: string, { cliPath, guidePath, url }: MCPConnectionInfo) {
  const guide = guidePath ? t(lang, "mcpPromptGuide", { guidePath }) : t(lang, "mcpPromptNoGuide");
  const cli = cliPath ? t(lang, "mcpPromptCLI", { cliPath, guide }) : t(lang, "mcpPromptNoCLI");
  return t(lang, "mcpPrompt", { cli, url });
}

export function AIAccessDetails({ lang, enabled, onNotify }: {
  lang: string;
  enabled: boolean;
  onNotify?: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const [info, setInfo] = useState<MCPConnectionInfo | null>();
  useEffect(() => {
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      try {
        const next = await GetMCPConnectionInfo();
        if (request === revision) setInfo(next ?? null);
      } catch {
        if (request === revision) setInfo(null);
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    const unsubscribe = ["profiles:changed", "cli:server-ready", "cli:server-error"].map(name => EventsOn(name, refresh));
    return () => {
      revision++;
      window.removeEventListener("focus", refresh);
      unsubscribe.forEach(off => off());
    };
  }, []);

  if (!enabled) {
    return info?.running ? <p className="settings-field-hint" role="status">{t(lang, "aiAccessStillRunning")}</p> : null;
  }
  if (!info) {
    return <p className="settings-field-hint" role="status">{t(lang, info === null ? "aiAccessUnavailable" : "loading")}</p>;
  }

  const copy = async (value: string, missingCLI = false) => {
    try {
      await writeClipboardText(value);
      if (missingCLI) onNotify?.(t(lang, "mcpPromptCopiedNoCLI"), "info");
      else onNotify?.(t(lang, "copiedToClipboard"), "success");
    } catch {
      onNotify?.(t(lang, "copyFailed"), "error");
    }
  };

  return (
    <div className="settings-ai-access">
      <div className="ai-access-status" role="status">
        <span data-running={info.running}>{t(lang, info.running ? "aiAccessRunning" : "aiAccessStopped")}</span>
        <span>{info.authorizedCount == null ? t(lang, "aiAccessCountUnavailable") : t(lang, "aiAccessCount", { count: String(info.authorizedCount) })}</span>
      </div>
      {info.authorizedCount === 0 && <p className="settings-field-hint">{t(lang, "aiAccessAuthorize")}</p>}
      <div className="ai-access-quick">
        <div>
          <strong>{t(lang, "aiAccessQuick")}</strong>
          <p>{t(lang, "mcpPromptHint")}</p>
        </div>
        <button type="button" className="btn-primary" onClick={() => copy(connectionPrompt(lang, info), !info.cliPath)}>
          <Copy size={13} />{t(lang, "copyMCPPrompt")}
        </button>
      </div>
      <details className="ai-access-advanced">
        <summary><ChevronRight size={14} />{t(lang, "aiAccessAdvanced")}</summary>
        <div className="ai-access-options">
          <strong>{t(lang, "aiAccessClients")}</strong>
          <p>{t(lang, info.cliPath ? "aiAccessStdio" : "aiAccessHttp")}</p>
          <div className="ai-access-buttons">
            <button className="btn-secondary" type="button" onClick={() => copy(info.codexConfig)}>
              <Copy size={12} />{t(lang, "aiAccessCopyConfig", { client: "Codex" })}
            </button>
            <button className="btn-secondary" type="button" onClick={() => copy(info.claudeConfig)}>
              <Copy size={12} />{t(lang, "aiAccessCopyConfig", { client: "Claude Code" })}
            </button>
          </div>
          <dl>
            <dt>{t(lang, "aiAccessUrl")}</dt>
            <dd>
              <code>{info.url}</code>
              <button type="button" className="mini-btn" aria-label={t(lang, "aiAccessCopyUrl")} title={t(lang, "aiAccessCopyUrl")} onClick={() => copy(info.url)}>
                <Copy size={13} />
              </button>
            </dd>
            <dt>{t(lang, "aiAccessCliPath")}</dt>
            <dd><code>{info.cliPath || t(lang, "aiAccessMissing")}</code></dd>
            {info.cliPath && <>
              <dt>{t(lang, "aiAccessGuide")}</dt>
              <dd><code>{info.guidePath || t(lang, "aiAccessMissing")}</code></dd>
            </>}
          </dl>
          <strong>{t(lang, "aiAccessSkill")}</strong>
          <p>{t(lang, "aiAccessSkillHint")}</p>
          {info.skillReadmePath && <code>{info.skillReadmePath}</code>}
        </div>
      </details>
    </div>
  );
}
