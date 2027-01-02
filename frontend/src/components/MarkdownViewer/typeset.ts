import katex from 'katex';
import 'katex/dist/katex.min.css';

export function render(node: HTMLElement, tex: string, displayMode: boolean) {
  try {
    katex.render(tex, node, { trust: false, displayMode, maxSize: 16, maxExpand: 500, throwOnError: true });
    node.dataset.typeset = 'true';
  } catch {
    node.textContent = tex;
    node.dataset.typeset = 'error';
  }
}
