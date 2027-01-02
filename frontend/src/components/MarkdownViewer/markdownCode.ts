import { sanitizeRenderedHtml } from '../../utils/sanitizeHtml';

// The preview already contains the entire escaped source. Coloring can wait
// until the block is near the reader. Very large single fences stay plain
// so Highlight.js cannot monopolize the UI thread or create huge DOM trees.
const MAX_HIGHLIGHT_CHARS = 32 * 1024;

export function observeMarkdownCode(root: HTMLElement, scroller: HTMLElement) {
  const nodes = root.querySelectorAll<HTMLElement>('code[data-md-lang]:not([data-highlighted])');
  if (!nodes.length) return;
  const queue = new Set<HTMLElement>();
  let renderer: typeof import('./markdownHighlight') | undefined;
  let stopped = false;
  let loading = false;
  let frame = 0;

  function paint() {
    frame = 0;
    if (stopped || !renderer) return;
    const start = performance.now();
    for (const node of queue) {
      queue.delete(node);
      observer?.unobserve(node);
      if (!root.contains(node)) continue;
      const text = node.textContent || '';
      const lang = node.dataset.mdLang || '';
      const highlighted = text.length <= MAX_HIGHLIGHT_CHARS && renderer.highlightCode(text, lang);
      if (highlighted && !node.contains(window.getSelection()?.anchorNode ?? null)) {
        node.innerHTML = sanitizeRenderedHtml(highlighted.html);
        const label = node.closest('.md-code-block')?.querySelector('.md-code-header > span');
        if (label && highlighted.label) label.textContent = highlighted.label;
      }
      node.dataset.highlighted = 'true';
      if (performance.now() - start >= 5) break;
    }
    schedule();
  }

  function schedule() {
    if (stopped || frame || loading || !queue.size) return;
    if (renderer) {
      frame = requestAnimationFrame(paint);
      return;
    }
    loading = true;
    void import('./markdownHighlight').then(module => {
      renderer = module;
      loading = false;
      schedule();
    }).catch(() => { observer?.disconnect(); queue.clear(); });
  }

  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    for (const entry of entries) {
      const node = entry.target as HTMLElement;
      if (entry.isIntersecting) queue.add(node);
      else queue.delete(node);
    }
    schedule();
  }, { root: scroller, rootMargin: '400px 0px' });
  for (const node of nodes) {
    if (observer) observer.observe(node);
    else queue.add(node);
  }
  schedule();
  return () => {
    stopped = true;
    observer?.disconnect();
    queue.clear();
    cancelAnimationFrame(frame);
  };
}
