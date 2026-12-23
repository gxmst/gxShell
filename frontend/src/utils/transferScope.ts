import type { TransferHistoryItem } from "../hooks/useTransfers";
import type { Tab } from "../types";

export type TransferSession = Pick<Tab, "id" | "runtimeId" | "profileId" | "title">;
type Origin = Pick<TransferHistoryItem, "sessionId" | "runtimeId" | "profileId">;

// Keep this predicate in sync with transferJournal's scoped clear. A profile
// may be open in multiple terminals, each with its own reconnect history.
export function inTransferScope(item: Origin, sessionId: string, runtimeId?: string) {
  return !sessionId || item.sessionId === sessionId || (!!runtimeId && item.runtimeId === runtimeId);
}

export function retryTargets(item: Origin, sessions: readonly TransferSession[]) {
  const exact = sessions.find(session => session.id === item.sessionId);
  if (exact) return [exact];
  if (item.runtimeId) return sessions.filter(session => session.runtimeId === item.runtimeId);
  if (item.profileId) return sessions.filter(session => session.profileId === item.profileId);
  return [];
}

export function retrySessionId(item: Origin, sessions: readonly TransferSession[], choice?: string) {
  const candidates = retryTargets(item, sessions);
  if (choice) return candidates.find(session => session.id === choice)?.id;
  if (candidates.length !== 1) return undefined;
  const [target] = candidates;
  // Legacy profile-only records need an explicit choice even if another
  // candidate disconnected while the picker was open.
  return inTransferScope(item, target.id, target.runtimeId) ? target.id : undefined;
}
