import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  CheckLocalFileVersion, DeleteMarkdownDraft, ReadMarkdownDraft, ReadLocalFile,
  SaveMarkdownDraft, SaveMarkdownImage,
  DeleteRemoteMarkdownDraft, ReadRemoteMarkdownDraft, SaveRemoteMarkdownDraft,
} from '../../../wailsjs/go/app/App';
import { isWindowsPlatform } from '../../utils/clipboard';
import { applyEol, type Eol } from '../../utils/eol';

import type { DocumentAppearance } from '../../utils/documentReadingState';

export interface DraftTarget {
  path: string;
  remote: boolean;
}

export function documentText(content: string) {
  return content.startsWith('\ufeff') ? content.slice(1) : content;
}

export function serializeText(text: string, eol: Eol, encoding: string) {
  return (encoding === 'UTF-8' ? '' : '\ufeff') + applyEol(text, eol);
}

// A late write must not resurrect a deleted draft or race a tab reopened
// before its predecessor has finished saving. Different files stay independent.
const draftQueue = new Map<string, Promise<void>>();

function enqueue<T>({ path, remote }: DraftTarget, operation: () => Promise<T>): Promise<T> {
  const key = remote ? 'remote:' + path : isWindowsPlatform() ? path.replace(/\\/g, '/').toLowerCase() : path;
  const result = (draftQueue.get(key) ?? Promise.resolve()).then(operation);
  const tail = result.then(() => undefined, () => undefined);
  draftQueue.set(key, tail);
  void tail.then(() => {
    if (draftQueue.get(key) === tail) draftQueue.delete(key);
  });
  return result;
}

export function readRecovery(target: DraftTarget) {
  return enqueue(target, () => target.remote ? ReadRemoteMarkdownDraft() : ReadMarkdownDraft(target.path));
}

export function useMarkdownDraft(
  target: DraftTarget | null, dirty: boolean, draft: string, eol: Eol, encoding: string, version: string, onError: () => void,
) {
  const error = useRef(onError);
  error.current = onError;
  const timer = useRef(0);
  const dirtyTarget = useRef<DraftTarget | null>(null);
  const pendingFlush = useRef<(() => void) | null>(null);
  const clearDraft = useCallback(() => {
    if (!target) return Promise.resolve();
    if (dirtyTarget.current === target) {
      window.clearTimeout(timer.current);
      dirtyTarget.current = null;
    }
    return enqueue(target, () => target.remote ? DeleteRemoteMarkdownDraft() : DeleteMarkdownDraft(target.path)).catch(() => error.current());
  }, [target]);

  // A viewer may be reused before its debounce has elapsed. Finish the old
  // path before its editor is detached, unless save/discard cleared it.
  useLayoutEffect(() => () => {
    pendingFlush.current?.();
    dirtyTarget.current = null;
  }, [target]);

  useLayoutEffect(() => {
    if (!target || !version) return;
    if (!dirty) {
      // Only clean up after a real edit. A newly opened tab can still be
      // showing the choice to recover its previous draft.
      if (dirtyTarget.current === target) void clearDraft();
      return;
    }
    dirtyTarget.current = target;
    let written = false;
    const flush = () => {
      if (written || dirtyTarget.current !== target) return;
      written = true;
      void enqueue(target, () => {
        const text = serializeText(draft, eol, encoding);
        return target.remote ? SaveRemoteMarkdownDraft(text, version) : SaveMarkdownDraft(target.path, text, version);
      }).catch(() => error.current());
    };
    pendingFlush.current = flush;
    timer.current = window.setTimeout(flush, 650);
    window.addEventListener('blur', flush);
    return () => {
      pendingFlush.current = null;
      window.clearTimeout(timer.current);
      window.removeEventListener('blur', flush);
    };
  }, [target, dirty, draft, eol, encoding, version, clearDraft]);

  return clearDraft;
}

// An automatic write uses the exact same snapshot and version checks as
// Ctrl+S. Retry a failed snapshot only after another change or explicit save.
export function useMarkdownAutoSave({ path, mode, dirty, draft, eol, active, blocked, save }: {
  path: string; mode: DocumentAppearance['autoSave']; dirty: boolean; draft: string; eol: Eol;
  active: boolean; blocked: boolean; save: () => Promise<boolean>;
}) {
  const saveRef = useRef(save);
  saveRef.current = save;
  const previous = useRef({ path, mode, active });
  const pendingBlur = useRef(false);
  const held = useRef<{ draft: string; eol: Eol } | null>(null);
  useEffect(() => {
    const lastView = previous.current;
    previous.current = { path, mode, active };
    if (lastView.path !== path || lastView.mode !== mode) {
      // The setting is shared. Enabling it in a new tab must leave a prior
      // tab's manual draft on hold until its next edit or explicit save.
      held.current = dirty && !active ? { draft, eol } : null;
      pendingBlur.current = false;
    } else if (lastView.active && !active && mode === 'blur') {
      pendingBlur.current = true;
    }
    if (!path || !dirty || !mode || mode === 'manual') {
      held.current = null;
      pendingBlur.current = false;
      return;
    }
    const last = held.current;
    if (last && (last.draft !== draft || last.eol !== eol)) held.current = null;
    const write = () => {
      if (blocked) {
        if (mode === 'blur') pendingBlur.current = true;
        return;
      }
      pendingBlur.current = false;
      if (held.current) return;
      held.current = { draft, eol };
      void saveRef.current();
    };
    if (mode === 'idle') {
      if (blocked || held.current) return;
      const timer = window.setTimeout(write, 1500);
      return () => window.clearTimeout(timer);
    }
    if (pendingBlur.current) write();
    window.addEventListener('blur', write);
    return () => window.removeEventListener('blur', write);
  }, [path, mode, dirty, draft, eol, active, blocked]);
}

type DiskDocument = { content: string; version: string; encoding?: string };

export function useMarkdownFileWatch(
  path: string, visible: boolean,
  handlers: {
    version: () => string;
    busy: () => boolean;
    dirty: () => boolean;
    changed: (value: boolean) => void;
    refresh: (document: DiskDocument) => void;
    error: (reason: unknown) => void;
  },
) {
  const current = useRef(handlers);
  current.current = handlers;
  const previous = useRef('');
  useEffect(() => {
    if (!path || !visible) return;
    let stopped = false;
    let checking = false;
    let failed = false;
    const check = async () => {
      if (checking || document.visibilityState === 'hidden' || current.current.busy()) return;
      const base = current.current.version();
      if (!base) return;
      const stale = () => stopped || base !== current.current.version() || current.current.busy();
      checking = true;
      try {
        const changed = await CheckLocalFileVersion(path, base);
        if (stale()) return;
        if (!changed || current.current.dirty()) {
          current.current.changed(changed);
        } else {
          const disk = await ReadLocalFile(path);
          // Focus, typing, composition and saves can all race a disk read.
          if (stale()) return;
          if (current.current.dirty()) current.current.changed(true);
          else current.current.refresh(disk);
        }
        failed = false;
      } catch (reason) {
        if (!stale() && !failed) current.current.error(reason);
        failed = true;
      } finally {
        checking = false;
      }
    };
    if (previous.current === path) void check();
    previous.current = path;
    const timer = window.setInterval(check, 2000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [path, visible]);
}

export async function saveMarkdownImage(path: string, file: File, invalid: string) {
  if (file.size === 0 || file.size > 8 * 1024 * 1024 || !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
    throw new Error(invalid);
  }
  const encoded = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error ?? new Error(invalid));
    reader.readAsDataURL(file);
  });
  return SaveMarkdownImage(path, file.type, encoded);
}

export async function insertMarkdownImage(path: string, file: File, invalid: string) {
  const relative = await saveMarkdownImage(path, file, invalid);
  const alt = file.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} .-]/gu, '').trim();
  return `![${alt}](${relative})`;
}
