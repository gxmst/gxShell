export const terminalKey = (profileId: string, instanceId?: string) =>
  instanceId ? `${profileId}:terminal:${instanceId}` : profileId;

/** Whether a tab is an attached child command session (e.g. Docker exec). */
export const isAttachedExecSession = (tab?: { id?: string } | null): boolean =>
  Boolean(tab?.id?.startsWith("exec-"));

type TerminalIdentity = { id?: string; local?: boolean; type?: string };

/** Host-level actions and reconnects require an independent SSH terminal. */
export const isHostTerminal = (tab: TerminalIdentity): boolean =>
  !tab.local && tab.type !== "markdown" && !isAttachedExecSession(tab);

export const sameTerminal = (tab: TerminalIdentity & { profileId: string; instanceId?: string }, profileId: string, instanceId?: string) =>
  isHostTerminal(tab) && tab.profileId === profileId && (tab.instanceId || "") === (instanceId || "");

/**
 * Whether a tab is a live remote SSH session — the only kind the
 * server-inspecting panels can act on. A local terminal, a Markdown document,
 * and an attached container exec session must not receive host pollers.
 */
export const isRemoteSession = <T extends { id?: string; state?: string; local?: boolean; type?: string }>(
  tab?: T | null,
): tab is T & { state: "connected" } =>
  !!tab && tab.state === "connected" && isHostTerminal(tab);

