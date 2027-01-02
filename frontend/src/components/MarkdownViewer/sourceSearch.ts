import { findTextMatches, type SearchRequest, type SearchResult } from './previewSearch';
import { MAX_SYNC_JSON_CHARS } from '../../utils/jsonDocumentLimits';

type SearchError = 'mdBadPattern' | 'mdLargeReplacement' | 'mdSearchStopped';

// A user regex can take an unbounded time even on a short line. Never run
// it on the renderer thread. A new query or edit cancels the old worker.
export function scanSource(request: SearchRequest, accept: (result: SearchResult) => void, fail: (key: SearchError) => void) {
  const { text, query, options } = request;
  if (!options.regex && text.length <= MAX_SYNC_JSON_CHARS) {
    accept(findTextMatches(text, query, options));
    return;
  }
  let worker: Worker | undefined;
  let timeout = 0;
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    window.clearTimeout(timer);
    window.clearTimeout(timeout);
    worker?.terminate();
  };
  const timer = window.setTimeout(() => {
    if (cancelled) return;
    if (typeof Worker === 'undefined' && !options.regex) {
      accept(findTextMatches(text, query, options));
      return;
    }
    const failed = () => {
      if (cancelled) return;
      cancel();
      fail('mdSearchStopped');
    };
    try {
      worker = new Worker(new URL('./documentSearch.worker.ts', import.meta.url), { type: 'module' });
      timeout = window.setTimeout(failed, 3000);
      worker.onmessage = ({ data }: MessageEvent<{ result: SearchResult } | { error: SearchError }>) => {
        if (cancelled) return;
        cancel();
        if ('result' in data) accept(data.result);
        else fail(data.error);
      };
      worker.onerror = failed;
      worker.onmessageerror = failed;
      worker.postMessage(request);
    } catch { failed(); }
  }, 120);
  return cancel;
}
