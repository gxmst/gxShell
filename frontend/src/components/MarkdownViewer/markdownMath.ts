// Single dollars are inline delimiters only when their inner edges touch
// the expression. Leave currency, escaped dollars and code alone.
export const inlineMath = /(?<![\\$])\$(?![\s$]|\d[\d,.]*[ \t]+\p{L}{2})((?:\\.|[^$\n\\])+?)(?<!\s)\$(?![\d$])/gu;
export const displayMath = /^\$\$[ \t]*\n?([\s\S]+?)\$\$[ \t]*(?:\n|$)/;

export async function typeset(node: HTMLElement, tex: string, display: boolean) {
  if (tex.length > 8192) return;
  const { render } = await import('./typeset');
  if (node.isConnected) render(node, tex, display);
}

export function observeFormulas(root: HTMLElement, scroller: HTMLElement) {
  const formulas = root.querySelectorAll<HTMLElement>('.md-formula:not([data-typeset])');
  if (!formulas.length) return;
  let stopped = false;
  const render = (node: HTMLElement) => {
    const tex = node.textContent || '';
    const block = node.tagName === 'DIV';
    void import('./typeset').then(module => {
      if (!stopped && root.contains(node) && tex.length <= 8192) module.render(node, tex, block);
    }).catch(() => { /* The original expression remains readable. */ });
  };
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer?.unobserve(entry.target);
      render(entry.target as HTMLElement);
    }
  }, { root: scroller, rootMargin: '500px 0px' });
  formulas.forEach(node => observer ? observer.observe(node) : render(node));
  return () => { stopped = true; observer?.disconnect(); };
}
