import { SendCommandToTerminal, SendCommandToTerminalAt } from "../../wailsjs/go/app/App";
import type { sshmanager, types } from "../../wailsjs/go/models";
import type { LangKey } from "../i18n";
import type { Tab } from "../types";
import type { BatchCommandTarget } from "./batchCommand";
import { isProdProfile } from "./prodGuard";
import { matchesEndpoint, sessionProfile, tabLabel } from "./sessionIdentity";

export function commandTarget(tab: Tab, saved?: types.Profile): BatchCommandTarget {
  const redirected = saved && !matchesEndpoint(tab, saved);
  const title = tabLabel(tab);
  const profile = sessionProfile(tab, saved);
  return {
    id: tab.id,
    title: redirected && tab.host ? `${title} (${tab.username}@${tab.host}:${tab.port || 22})` : title,
    profileId: tab.profileId,
    context: {
      host: tab.host || profile?.host,
      user: tab.username || profile?.username,
      port: String(tab.port || profile?.port || "") || undefined,
      name: profile?.name || tab.title,
    },
    color: profile?.color,
    endpointId: tab.endpointId,
    generation: tab.connectionGeneration,
    profileEndpointId: saved?.endpointId,
  };
}

export function commandSnapshot(target: BatchCommandTarget): sshmanager.CommandTarget {
  return {
    endpointId: target.endpointId || "",
    generation: target.generation || 0,
    profileEndpointId: target.profileEndpointId || "",
    production: isProdProfile(target),
  };
}

export async function sendCheckedCommand(target: BatchCommandTarget, command: string, tr: (key: LangKey) => string) {
  if (!target.endpointId) return SendCommandToTerminal(target.id, command);
  try {
    await SendCommandToTerminalAt(target.id, command, commandSnapshot(target));
  } catch (err) {
    if (String(err).includes("GX_COMMAND_TARGET_CHANGED")) throw new Error(tr("commandTargetChanged"), { cause: err });
    throw err;
  }
}
