import type { types } from '../../wailsjs/go/models';
import { GetStartupFile, ReadLocalFile, ReadMarkdownDraft } from '../../wailsjs/go/app/App';
import { EventsOn } from '../../wailsjs/runtime/runtime';
import { isMarkdownPath } from './textFiles';

// Explorer can start another instance while the workbench is loading. The
// native queue hands off to live events on its first empty result, so install
// a listener even when the command line turns out to have no usable file.
let launch: { first: Promise<string | null>; buffer: string[]; unsubscribe: () => void } | null = null;
type InitialRead = [types.DocumentContent, types.DocumentContent | null];
let initial: { path: string; read: Promise<InitialRead | null>; timer: number } | null = null;

export function preloadLaunch(getFile = GetStartupFile) {
  if (launch) return;
  const buffer: string[] = [];
  const unsubscribe = EventsOn('file:open-external', (path: string) => buffer.push(path));
  const first = Promise.resolve().then(getFile).then(path => {
    if (path && isMarkdownPath(path)) {
      // Keep a failed bridge read separate from the already dequeued path.
      // The viewer can retry the normal load and report the specific error.
      const read = Promise.resolve().then(() => Promise.all([ReadLocalFile(path), ReadMarkdownDraft(path)])).catch(() => null);
      // Multiple files may have been launched together. Only the active one
      // mounts, so don't retain a hidden tab's unclaimed prefetch indefinitely.
      const timer = window.setTimeout(() => { if (initial?.read === read) initial = null; }, 3000);
      initial = { path, read, timer };
    }
    return path;
  }).catch(() => null);
  launch = { first, buffer, unsubscribe };
}

// A live event can arrive while the bridge is resolving its final empty
// response. Preserve the order even if React reattaches the listener.
let draining: string[] | null = null;
export function openLiveLaunch(path: string, open: (path: string) => void) {
  if (draining) draining.push(path);
  else open(path);
}

// The permanent listener is already attached when React claims the queue.
export async function drainLaunchFiles(open: (path: string) => void, getFile = GetStartupFile) {
  const pending = launch;
  launch = null;
  pending?.unsubscribe();
  const buffer = pending?.buffer ?? [];
  draining = buffer;
  try {
    let path = (await pending?.first) ?? await getFile();
    while (path) {
      open(path);
      path = await getFile();
    }
  } finally {
    draining = null;
    buffer.forEach(path => open(path));
  }
}

export function takeLaunchRead(path: string) {
  if (initial?.path !== path) return null;
  const { read, timer } = initial;
  window.clearTimeout(timer);
  initial = null;
  return read;
}
