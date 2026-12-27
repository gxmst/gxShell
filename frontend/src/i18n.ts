import { en, type LangKey } from "./locales/en";
import { zhCN } from "./locales/zh-CN";

export type { LangKey };

const locales: Record<string, Record<LangKey, string>> = { en, "zh-CN": zhCN };

export function t(locale: string, key: LangKey, params?: Record<string, string>): string {
  const text = locales[locale]?.[key] || locales["en"]?.[key] || key;
  if (!params) return text;
  // Substitute once so values such as "$&" or "{name}" stay literal.
  return text.replace(/\{([A-Za-z0-9_]+)\}/g, (placeholder, name: string) => params[name] ?? placeholder);
}

const paletteGroups = new Map<string, LangKey>([
  ["Connections", "paletteConnections"], ["Sessions", "openTabs"], ["Tabs", "openTabs"],
  ["Commands", "paletteCommands"], ["Terminal", "settingsTerminal"], ["Layout", "paletteLayout"],
  ["Theme", "theme"], ["Workspace", "workspacesTitle"], ["area", "palettePanel"],
]);

export function paletteGroupLabel(locale: string, group: string) {
  const key = paletteGroups.get(group);
  return key ? t(locale, key) : group;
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
