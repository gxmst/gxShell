import { useCallback, useEffect, useRef, useState } from "react";
import { types } from "../../../wailsjs/go/models";

export type SaveSettings = (settings: types.AppSettings) => void | Promise<void | types.AppSettings>;

type DraftState = {
  base: types.AppSettings;
  draft: types.AppSettings;
  conflicts: string[];
};

function equal(a: unknown, b: unknown) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function isGroup(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Merge individual fields inside groups like terminal. Ordered lists (e.g.
// highlight rules) are edited as a unit, so never merge arrays by index.
function rebase(state: DraftState, incoming: types.AppSettings, useIncoming = false): DraftState {
  const conflicts: string[] = [];
  function merge(base: unknown, local: unknown, remote: unknown, path: string): unknown {
    if (equal(base, local) || equal(local, remote)) return remote;
    if (isGroup(base) && isGroup(local) && isGroup(remote)) {
      const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
      const result: Record<string, unknown> = {};
      for (const key of keys) {
        result[key] = merge(base[key], local[key], remote[key], path ? `${path}.${key}` : key);
      }
      return result;
    }
    if (!equal(base, remote) || state.conflicts.includes(path)) {
      if (useIncoming) return remote;
      conflicts.push(path);
    }
    return local;
  }
  const draft = new types.AppSettings(merge(state.base, state.draft, incoming, ""));
  return { base: incoming, draft, conflicts };
}

export function useSettingsDraft(settings: types.AppSettings) {
  const [state, renderState] = useState<DraftState>(() => {
    const base = new types.AppSettings(settings);
    return { base, draft: base, conflicts: [] };
  });
  // The close guard needs the latest edit even when React batches it with
  // completion of the save. Keep the snapshot in sync at the point of editing.
  const latest = useRef(state);
  const setState = useCallback((update: (current: DraftState) => DraftState) => {
    latest.current = update(latest.current);
    renderState(latest.current);
    return latest.current;
  }, []);
  const [saving, setSaving] = useState(false);
  const pending = useRef<{ updates: types.AppSettings[]; result: Promise<boolean> } | null>(null);
  useEffect(() => {
    const incoming = new types.AppSettings(settings);
    // UpdatePreferences broadcasts before returning its normalized snapshot.
    // Wait for that receipt to distinguish our own event from other windows.
    if (pending.current) {
      pending.current.updates.push(incoming);
      return;
    }
    setState(current => equal(current.base, incoming) ? current : rebase(current, incoming));
  }, [settings, setState]);

  const submit = useCallback(async (normalized: types.AppSettings, persist: SaveSettings, updates: types.AppSettings[]) => {
    const submitted = latest.current;
    try {
      const result = await persist(normalized);
      const incoming = updates.at(-1);
      const saved = new types.AppSettings(result ?? incoming ?? normalized);
      // Reapply only edits made since submission. Differences introduced by
      // normalizing fields on the client or server are not external conflicts.
      const draft = rebase({ base: submitted.draft, draft: latest.current.draft, conflicts: [] }, saved).draft;
      const accepted = { base: saved, draft, conflicts: [] };
      const next = setState(() => {
        if (!incoming || equal(incoming, saved)) return accepted;
        // A newer push after our echo is authoritative. If React combined the
        // pushes, carry over just the fields changed since the original base.
        const external = updates.some(update => equal(update, saved)) ? incoming
          : rebase({ base: submitted.base, draft: incoming, conflicts: [] }, saved).draft;
        return rebase(accepted, external);
      });
      return equal(next.base, next.draft);
    } catch (err) {
      const incoming = updates.at(-1);
      if (incoming) setState(current => rebase(current, incoming));
      throw err;
    }
  }, [setState]);

  const save = useCallback((normalized: types.AppSettings, persist: SaveSettings) => {
    // A close prompt must wait for the same write and its post-save edits.
    if (pending.current) return pending.current.result;
    const updates: types.AppSettings[] = [];
    setSaving(true);
    const result = submit(normalized, persist, updates).finally(() => {
      pending.current = null;
      setSaving(false);
    });
    pending.current = { updates, result };
    return result;
  }, [submit]);

  const setDraft = useCallback((edit: (draft: types.AppSettings) => types.AppSettings) => {
    setState(current => {
      const next = { ...current, draft: edit(current.draft) };
      return current.conflicts.length ? rebase(next, current.base) : next;
    });
  }, [setState]);
  const discard = useCallback(() => {
    setState(({ base }) => ({ base, draft: base, conflicts: [] }));
  }, [setState]);
  const resolve = (useIncoming: boolean) => {
    setState(current => useIncoming ? rebase(current, current.base, true) : { ...current, conflicts: [] });
  };

  return { draft: state.draft, dirty: saving || !equal(state.base, state.draft), conflicts: state.conflicts, setDraft, discard, resolve, save, saving };
}
