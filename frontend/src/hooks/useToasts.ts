import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityAction, ActivityCategory, ActivityRecord, NotifyInput, NotifyOptions, Toast, ToastTone } from "../types";
import { EXIT_MS, shouldAnimateExit } from "../utils/motion";

const DEFAULT_TOAST_DURATION_MS = 3600;
const DEFAULT_MAX_ACTIVITIES = 200;

export type LegacyNotifyOptions = Omit<NotifyOptions, "text" | "tone"> & {
  tone?: ToastTone;
};

export type UseToastsOptions = {
  /** Maximum number of activity records kept in memory. */
  maxActivities?: number;
  /** Optional localStorage key. Omit it when activity history should be session-only. */
  activityStorageKey?: string;
  /** Default duration for legacy and object notifications. */
  toastDurationMs?: number;
  /** Give failures and interactive messages enough time to read and act. */
  attentionDurationMs?: number;
};

export type UseToastsResult = {
  toasts: Toast[];
  activities: ActivityRecord[];
  unreadActivityCount: number;
  /** Existing `notify(text, tone)` calls remain valid. */
  notify: (input: NotifyInput, tone?: ToastTone, options?: LegacyNotifyOptions) => void;
  /** Supply a stable ID to replace a progress record as the operation evolves. */
  recordActivity: (input: NotifyOptions, stableId?: string) => string;
  /** Convenience API for a durable record and a toast. */
  notifyActivity: (input: NotifyOptions) => void;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
  setToastsPaused: (paused: boolean) => void;
  markActivityRead: (id: string) => void;
  markAllActivitiesRead: () => void;
  removeActivity: (id: string) => void;
  clearActivities: () => void;
};

function isTone(value: unknown): value is ToastTone {
  return value === "info" || value === "error" || value === "success" || value === "warning";
}

function isCategory(value: unknown): value is ActivityCategory {
  return value === "connection" || value === "transfer" || value === "automation" || value === "security" || value === "terminal" || value === "update" || value === "system" || value === "other";
}

function safeStoredActivities(value: string | null, maxActivities: number): ActivityRecord[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Partial<ActivityRecord> => !!item && typeof item === "object")
      .map((item) => {
        const tone = isTone(item.tone) ? item.tone : "info";
        const category = isCategory(item.category) ? item.category : "other";
        const actions = Array.isArray(item.actions)
          ? (item.actions as unknown[])
            .filter((action): action is Partial<ActivityAction> => !!action && typeof action === "object" && typeof (action as Partial<ActivityAction>).id === "string" && typeof (action as Partial<ActivityAction>).label === "string")
            .map((action) => ({ id: action.id!, label: action.label!, variant: action.variant, disabled: action.disabled }))
          : undefined;
        return {
          id: typeof item.id === "string" ? item.id : `a${Date.now()}-${Math.random().toString(36).slice(2)}`,
          timestamp: typeof item.timestamp === "number" ? item.timestamp : Date.now(),
          text: typeof item.text === "string" ? item.text : "",
          title: typeof item.title === "string" ? item.title : undefined,
          tone,
          severity: isTone(item.severity) ? item.severity : tone,
          category,
          scope: typeof item.scope === "string" ? item.scope : undefined,
          scopeLabel: typeof item.scopeLabel === "string" ? item.scopeLabel : undefined,
          dedupeKey: typeof item.dedupeKey === "string" ? item.dedupeKey : undefined,
          unread: item.unread !== false,
          occurrences: typeof item.occurrences === "number" && item.occurrences > 1 ? item.occurrences : undefined,
          detail: typeof item.detail === "string" ? item.detail : undefined,
          actions,
          source: typeof item.source === "string" ? item.source : undefined,
          metadata: item.metadata && typeof item.metadata === "object" ? item.metadata as ActivityRecord["metadata"] : undefined,
        } satisfies ActivityRecord;
      })
      .filter((item) => item.text.length > 0)
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, maxActivities);
  } catch {
    return [];
  }
}

function serializableActivities(activities: ActivityRecord[]): ActivityRecord[] {
  // Action callbacks are runtime-only. Keeping the labels and ids means a
  // restored record still explains what happened without serializing code.
  return activities.map((activity) => ({
    ...activity,
    actions: activity.actions?.map(({ onClick: _onClick, ...action }) => action),
  }));
}

function activityDedupeKey(options: NotifyOptions, tone: ToastTone): string | undefined {
  if (!options.dedupeKey) return undefined;
  return `${tone}\u0000${options.category || "other"}\u0000${options.scope || ""}\u0000${options.dedupeKey}`;
}

export function useToasts(options: UseToastsOptions = {}): UseToastsResult {
  const maxActivities = Math.max(1, options.maxActivities ?? DEFAULT_MAX_ACTIVITIES);
  const storageKey = options.activityStorageKey;
  const defaultDuration = options.toastDurationMs ?? DEFAULT_TOAST_DURATION_MS;
  const attentionDuration = options.attentionDurationMs ?? defaultDuration;
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [activities, setActivities] = useState<ActivityRecord[]>(() => {
    if (!storageKey) return [];
    try {
      return safeStoredActivities(localStorage.getItem(storageKey), maxActivities);
    } catch {
      return [];
    }
  });
  const counter = useRef(0);
  const timers = useRef<Map<string, number>>(new Map());
  const deadlines = useRef(new Map<string, number>());
  const pausedAt = useRef<number | null>(null);
  const activeKeys = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const pending = timers.current;
    const keys = activeKeys.current;
    const expiry = deadlines.current;
    return () => {
      pending.forEach((id) => clearTimeout(id));
      pending.clear();
      keys.clear();
      expiry.clear();
    };
  }, []);

  useEffect(() => {
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(serializableActivities(activities)));
    } catch {
      // Storage can be unavailable in private WebView profiles. Activity state
      // still works for the lifetime of the app in that case.
    }
  }, [activities, storageKey]);

  const dismissToast = useCallback((id: string) => {
    // Release the dedupe key immediately. A repeat during the exit gets its
    // own ID and its own timer, even when it carries the same message.
    const entry = Array.from(activeKeys.current).find(([, activeId]) => activeId === id);
    if (!entry) return;
    activeKeys.current.delete(entry[0]);
    deadlines.current.delete(id);
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    const remove = () => {
      timers.current.delete(id);
      setToasts((items) => items.filter((item) => item.id !== id));
    };
    if (!shouldAnimateExit()) return remove();
    setToasts((items) => items.map((item) => item.id === id ? { ...item, closing: true } : item));
    timers.current.set(id, window.setTimeout(remove, EXIT_MS));
  }, []);

  const setToastsPaused = useCallback((pause: boolean) => {
    if (pause === (pausedAt.current !== null)) return;
    // Only active, timed notifications have a deadline. Exit animations and
    // explicitly persistent messages continue to follow their own lifecycle.
    const now = Date.now();
    if (pause) {
      pausedAt.current = now;
      for (const id of deadlines.current.keys()) {
        clearTimeout(timers.current.get(id));
        timers.current.delete(id);
      }
    } else {
      const elapsed = now - (pausedAt.current ?? now);
      pausedAt.current = null;
      for (const [id, deadline] of deadlines.current) {
        const due = deadline + elapsed;
        deadlines.current.set(id, due);
        timers.current.set(id, window.setTimeout(() => dismissToast(id), Math.max(0, due - now)));
      }
    }
  }, [dismissToast]);

  const clearToasts = useCallback(() => {
    timers.current.forEach((timer) => clearTimeout(timer));
    timers.current.clear();
    activeKeys.current.clear();
    deadlines.current.clear();
    pausedAt.current = null;
    setToasts([]);
  }, []);

  const recordActivity = useCallback((input: NotifyOptions, stableId?: string): string => {
    const tone = input.severity ?? input.tone ?? "info";
    const category = input.category ?? "other";
    const now = Date.now();
    const generatedId = stableId || `a${++counter.current}`;
    const dedupeKey = activityDedupeKey(input, tone);
    let storedId = generatedId;
    // The badge counts what needs handling, not everything that happened. A
    // successful connection belongs in the history so it can be looked up, but
    // marking it unread trains the eye to dismiss a number that is usually
    // nothing — and then to miss the one time it is a failure. Callers can opt
    // an informational item back in with `attention`.
    const unread = input.attention ?? (tone === "error" || tone === "warning");
    const activity: ActivityRecord = {
      id: generatedId,
      timestamp: now,
      text: input.text,
      title: input.title,
      tone,
      severity: tone,
      category,
      scope: input.scope,
      scopeLabel: input.scopeLabel,
      dedupeKey: input.dedupeKey,
      unread,
      occurrences: 1,
      detail: input.detail,
      actions: input.actions,
      source: input.source,
      metadata: input.metadata,
    };

    setActivities((items) => {
      if (stableId) return [activity, ...items.filter(item => item.id !== stableId)].slice(0, maxActivities);
      if (dedupeKey) {
        const index = items.findIndex((item) => activityDedupeKey({ ...item, text: item.text }, item.tone) === dedupeKey);
        if (index >= 0) {
          const previous = items[index];
          storedId = previous.id;
          const merged: ActivityRecord = {
            ...previous,
            ...activity,
            id: previous.id,
            timestamp: now,
            // A repeat re-raises an already-read record only when the repeat
            // itself is worth attention.
            unread: unread || previous.unread,
            occurrences: (previous.occurrences || 1) + 1,
          };
          return [merged, ...items.filter((_, itemIndex) => itemIndex !== index)].slice(0, maxActivities);
        }
      }
      return [activity, ...items].slice(0, maxActivities);
    });
    return storedId;
  }, [maxActivities]);

  const showToast = useCallback((input: NotifyOptions) => {
    const tone = input.severity ?? input.tone ?? "info";
    const toastKey = input.dedupeKey
      ? `${tone}\u0000${input.scope || ""}\u0000${input.dedupeKey}`
      : `${tone}\u0000${input.text}`;
    if (activeKeys.current.has(toastKey)) return;

    const id = `t${++counter.current}`;
    activeKeys.current.set(toastKey, id);
    const toast: Toast = {
      id,
      text: input.text,
      tone,
      title: input.title,
      category: input.category,
      scope: input.scope,
      scopeLabel: input.scopeLabel,
      actions: input.actions,
    };
    setToasts((items) => [...items, toast]);

    const attention = tone === "error" || tone === "warning" || input.actions?.length;
    const durationMs = input.durationMs ?? (attention ? attentionDuration : defaultDuration);
    if (durationMs > 0 && Number.isFinite(durationMs)) {
      deadlines.current.set(id, (pausedAt.current ?? Date.now()) + durationMs);
      if (pausedAt.current === null) {
        timers.current.set(id, window.setTimeout(() => dismissToast(id), durationMs));
      }
    }
  }, [attentionDuration, defaultDuration, dismissToast]);

  const notify = useCallback((input: NotifyInput, legacyTone?: ToastTone, legacyOptions?: LegacyNotifyOptions) => {
    const isLegacyCall = typeof input === "string";
    const normalized: NotifyOptions = isLegacyCall
      ? { ...(legacyOptions || {}), text: input, tone: legacyTone ?? "info" }
      : input;
    // A toast the user missed has to stay recoverable, and legacy string calls
    // are where nearly every failure is reported from. So error/warning tones
    // are kept in the history while ordinary info chatter stays transient.
    // They also get a text-derived dedupe key, so a retry loop reporting the
    // same failure coalesces into one record with an occurrence count.
    const tone = normalized.severity ?? normalized.tone ?? "info";
    const persistLegacy = tone === "error" || tone === "warning";
    const shouldPersist = normalized.persist ?? (!isLegacyCall || persistLegacy);
    if (shouldPersist) {
      recordActivity(isLegacyCall && !normalized.dedupeKey
        ? { ...normalized, dedupeKey: `legacy:${normalized.text}` }
        : normalized);
    }
    if (normalized.toast !== false) showToast(normalized);
  }, [recordActivity, showToast]);

  const notifyActivity = useCallback((input: NotifyOptions) => {
    notify({ ...input, persist: input.persist ?? true, toast: input.toast ?? true });
  }, [notify]);

  const markActivityRead = useCallback((id: string) => {
    setActivities((items) => items.map((item) => item.id === id ? { ...item, unread: false } : item));
  }, []);

  const markAllActivitiesRead = useCallback(() => {
    setActivities((items) => items.some((item) => item.unread) ? items.map((item) => ({ ...item, unread: false })) : items);
  }, []);

  const removeActivity = useCallback((id: string) => {
    setActivities((items) => items.filter((item) => item.id !== id));
  }, []);

  const clearActivities = useCallback(() => setActivities([]), []);

  const unreadActivityCount = activities.reduce((count, item) => count + (item.unread ? 1 : 0), 0);

  return {
    toasts,
    activities,
    unreadActivityCount,
    notify,
    recordActivity,
    notifyActivity,
    dismissToast,
    clearToasts,
    setToastsPaused,
    markActivityRead,
    markAllActivitiesRead,
    removeActivity,
    clearActivities,
  };
}
