import { useEffect, useState, type RefObject } from 'react';

// Keep a few recently used surfaces warm. Older hidden views release their
// DOM, observers and image data, while React retains the document and draft.
const inactiveViews = new Set<() => void>();

export function useSuspendedDocument(inactive: boolean) {
  const [suspended, setSuspended] = useState(false);
  useEffect(() => {
    if (!inactive) { setSuspended(false); return; }
    const release = () => {
      inactiveViews.delete(release);
      window.clearTimeout(timer);
      setSuspended(true);
    };
    const timer = window.setTimeout(release, 90_000);
    inactiveViews.add(release);
    if (inactiveViews.size > 3) inactiveViews.values().next().value?.();
    return () => {
      window.clearTimeout(timer);
      inactiveViews.delete(release);
    };
  }, [inactive]);
  return inactive && suspended;
}

const loadEditor = () => import('./SourceEditor');
export { loadEditor };

export function useDocumentStartup(id: string | undefined, ready: boolean, warmEditor: boolean, editor?: RefObject<unknown>) {
  useEffect(() => {
    if (!id || !ready || typeof performance.getEntriesByName !== 'function') return;
    const start = 'open-' + id;
    if (!performance.getEntriesByName(start).length) return;
    let frame = 0;
    const report = () => {
      // A virtual preview may still be showing its Suspense fallback.
      if (editor && !editor.current) { frame = requestAnimationFrame(report); return; }
      performance.clearMeasures('document-first-layout');
      performance.measure('document-first-layout', start);
      performance.clearMarks(start);
      if (performance.getEntriesByName('document-launch').length) {
        performance.measure('document-launch-layout', 'document-launch');
        performance.clearMarks('document-launch');
      }
      window.dispatchEvent(new Event('document-first-layout'));
    };
    frame = requestAnimationFrame(report);
    return () => cancelAnimationFrame(frame);
  }, [id, ready, editor]);

  useEffect(() => {
    if (!ready || !warmEditor || !window.requestIdleCallback) return;
    let idle = 0;
    const timer = window.setTimeout(() => {
      idle = window.requestIdleCallback(() => { void loadEditor().catch(() => undefined); });
    }, 1600);
    return () => {
      clearTimeout(timer);
      if (idle) window.cancelIdleCallback(idle);
    };
  }, [ready, warmEditor]);
}
