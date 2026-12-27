import { types } from "../../wailsjs/go/models";
import { t } from "../i18n";
import type { Tab } from "../types";

export const terminalKey = (profileId: string, instanceId?: string) =>
  instanceId ? `${profileId}:terminal:${instanceId}` : profileId;

/** Whether a tab is an attached child command session (e.g. Docker exec). */
export const isAttachedExecSession = (tab?: { id?: string } | null): boolean =>
  Boolean(tab?.id?.startsWith("exec-"));

type TerminalIdentity = { id?: string; local?: boolean; type?: string };

/** Host-level actions and reconnects require an independent SSH terminal. */
export const isHostTerminal = (tab: TerminalIdentity): boolean =>
  !tab.local && tab.type !== "markdown" && !isAttachedExecSession(tab);

export const tabLabel = (tab: Tab) => tab.displayTitle || tab.title;

export const workbenchTabKey = (tab: Tab) => tab.workbenchId || tab.id;

export const sameTerminal = (tab: TerminalIdentity & { profileId: string; instanceId?: string }, profileId: string, instanceId?: string) =>
  isHostTerminal(tab) && tab.profileId === profileId && (tab.instanceId || "") === (instanceId || "");

// The profile ID identifies a saved entry. A live connection can outlast edits
// to that entry (including a jump host edit that leaves the final host intact).
export function matchesEndpoint(tab: Pick<Tab, "endpointId" | "host" | "username" | "port">, profile: types.Profile): boolean {
  if (tab.endpointId || profile.endpointId) return tab.endpointId === profile.endpointId;
  if (!tab.host) return true;
  return tab.host.toLowerCase() === profile.host.toLowerCase() && tab.username === profile.username && (tab.port || 22) === (profile.port || 22);
}

export function sessionProfile(tab: Tab, saved?: types.Profile): types.Profile | undefined {
  if (saved && matchesEndpoint(tab, saved)) return saved;
  if (!tab.host) return undefined;
  return new types.Profile({ id: tab.profileId, name: tab.connectedName || tab.title, endpointId: tab.endpointId,
    host: tab.host, username: tab.username, port: tab.port, color: tab.connectedColor });
}

export function sessionTargetLabel(tab: Tab, saved: types.Profile | undefined, language: string): string {
  if (tab.local) return saved?.name || t(language, "terminalLocal");
  const target = tab.host ? tab : sessionProfile(tab, saved);
  if (!target?.host) return tab.title;
  const port = target.port && target.port !== 22 ? ":" + target.port : "";
  const address = (target.username ? target.username + "@" : "") + target.host + port;
  return tab.state === "connected" && saved && !matchesEndpoint(tab, saved)
    ? t(language, "sessionOriginalTarget", { target: address }) : address;
}

export function sameLiveSession(tab: Tab, current?: Tab): current is Tab {
  return !!current && current.state === "connected" && current.type !== "markdown" && tab.id === current.id
    && tab.connectionGeneration === current.connectionGeneration && tab.endpointId === current.endpointId;
}

/**
 * Whether a tab is a live remote SSH session — the only kind the
 * server-inspecting panels can act on. A local terminal, a Markdown document,
 * and an attached container exec session must not receive host pollers.
 */
export const isRemoteSession = <T extends { id?: string; state?: string; local?: boolean; type?: string }>(
  tab?: T | null,
): tab is T & { state: "connected" } =>
  !!tab && tab.state === "connected" && isHostTerminal(tab);

