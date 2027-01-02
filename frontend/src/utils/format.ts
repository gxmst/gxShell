import { types } from "../../wailsjs/go/models";
import { appThemes, terminalThemes } from "../constants";

export const compareNames = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;

export function stateClass(state: string) {
  if (state === "connected") return "bg-ok";
  // Every in-flight state shares the pulsing amber dot. reconnecting and
  // restoring are still "working on it": showing them in the disconnected
  // grey would contradict the banner and the status bar.
  if (state === "connecting" || state === "reconnecting" || state === "restoring") return "bg-warn dot-pulse";
  if (state === "error") return "bg-bad";
  return "bg-muted";
}

export function normalizeAppTheme(theme?: string): string {
  return appThemes.includes(theme || "") ? theme || "Light" : "Light";
}

/**
 * Parse the channels out of a CSS colour ("#0d1117", "#fff", "rgb(14, 18, 23)"
 * or "rgb(14 18 23 / 100%)"). Used to hand the active theme's surface colour to
 * the native window, which cannot read CSS variables.
 */
export function parseRgbColor(value: string): { r: number; g: number; b: number } | null {
  const trimmed = value.trim();
  const hex = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const raw = hex[1];
    if (raw.length === 3) {
      return {
        r: parseInt(raw[0] + raw[0], 16),
        g: parseInt(raw[1] + raw[1], 16),
        b: parseInt(raw[2] + raw[2], 16),
      };
    }
    return {
      r: parseInt(raw.slice(0, 2), 16),
      g: parseInt(raw.slice(2, 4), 16),
      b: parseInt(raw.slice(4, 6), 16),
    };
  }
  const match = trimmed.match(/(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const channel = (raw: string) => Math.min(255, Math.max(0, Math.round(Number(raw))));
  return { r: channel(match[1]), g: channel(match[2]), b: channel(match[3]) };
}

export function getTerminalTheme(settings: Pick<types.AppSettings, "terminal" | "themeName">) {
  const requested = settings.terminal.themeName || settings.themeName || "Light";
  return terminalThemes[requested] || terminalThemes[normalizeAppTheme(settings.themeName)] || terminalThemes["Light"];
}

// ANSI truecolor output can bypass the palette. Let xterm improve unreadable
// text on light surfaces without changing the selected palette or dark themes.
export function getTerminalContrastRatio(settings: Pick<types.AppSettings, "terminal" | "themeName">) {
  const background = getTerminalTheme(settings).background || "";
  if (!/^#[\da-f]{6}$/i.test(background)) return 1;
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(background.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722 > 0.5 ? 4.5 : 1;
}

export function needsSecret(profile: types.Profile) {
  // Agent auth never prompts: the running SSH agent holds the keys. Password
  // and private-key auth need a secret unless it is already remembered.
  if (profile.authType === "agent") return false;
  return !profile.rememberPassword && (profile.authType === "password" || profile.authType === "privateKey");
}

export function tabTitle(profile?: types.Profile, fallback?: string) {
  if (!profile) return fallback || "Shell";
  const name = (profile.name || "").trim();
  if (name && name.length > 1) return name;
  const userHost = `${profile.username || "ssh"}@${shortHost(profile.host)}`;
  return userHost;
}

export function shortHost(host = "") {
  if (host.length <= 18) return host;
  return `${host.slice(0, 8)}...${host.slice(-5)}`;
}

export function formatBytes(value: number) {
  if (!value) return "-";
  if (value > 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB/s`;
  if (value > 1024) return `${(value / 1024).toFixed(1)} KB/s`;
  return `${value} B/s`;
}

export function formatFileSize(value: number) {
  if (!value) return "0 B";
  if (value > 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(1)}G`;
  if (value > 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)}M`;
  if (value > 1024) return `${(value / 1024).toFixed(1)}K`;
  return `${value}B`;
}

export function probeLatency(ms: number) {
  return ms < 1 ? "<1 ms" : Math.round(ms) + " ms";
}
