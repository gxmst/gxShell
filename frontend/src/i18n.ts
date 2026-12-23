import { en, type LangKey } from "./locales/en";
import { zhCN } from "./locales/zh-CN";

export type { LangKey };

const locales: Record<string, Record<LangKey, string>> = { en, "zh-CN": zhCN };

export function t(locale: string, key: LangKey, params?: Record<string, string>): string {
  const text = locales[locale]?.[key] || locales["en"]?.[key] || key;
  if (!params) return text;
  return Object.entries(params).reduce((acc, [k, v]) => acc.replace(`{${k}}`, v), text);
}

export function navLabel(key: string, locale: string): string {
  const map: Record<string, LangKey> = {
    monitor: "monitor",
    sftp: "files",
    documents: "documentsNav",
    commands: "cmd",
    tunnels: "sshTunnels",
    logs: "logs",
    containers: "containers",
    services: "services",
    firewall: "firewall",
    cron: "cronJobs",
    websites: "websites",
    recordings: "recordings",
    ai: "ai",
    settings: "settings",
  };
  return t(locale, map[key] || (key as LangKey));
}
