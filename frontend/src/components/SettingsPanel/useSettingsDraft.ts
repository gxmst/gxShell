import { useCallback, useEffect, useState } from "react";
import { types } from "../../../wailsjs/go/models";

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
  const [state, setState] = useState<DraftState>(() => {
    const base = new types.AppSettings(settings);
    return { base, draft: base, conflicts: [] };
  });
  useEffect(() => {
    const incoming = new types.AppSettings(settings);
    setState(current => equal(current.base, incoming) ? current : rebase(current, incoming));
  }, [settings]);

  const setDraft = useCallback((edit: (draft: types.AppSettings) => types.AppSettings) => {
    setState(current => {
      const next = { ...current, draft: edit(current.draft) };
      return current.conflicts.length ? rebase(next, current.base) : next;
    });
  }, []);
  const discard = useCallback(() => {
    setState(({ base }) => ({ base, draft: base, conflicts: [] }));
  }, []);
  const resolve = (useIncoming: boolean) => {
    setState(current => useIncoming ? rebase(current, current.base, true) : { ...current, conflicts: [] });
  };

  return { draft: state.draft, dirty: !equal(state.base, state.draft), conflicts: state.conflicts, setDraft, discard, resolve };
}
