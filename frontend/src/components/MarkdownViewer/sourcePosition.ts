import type { DocumentScrollPosition } from '../../utils/documentReadingState';

// Marked preserves raw slice boundaries. Align only the clicked block's text
// nodes, skipping UI and syntax, so identical paragraphs never cross-match.
export function sourcePosition(block: HTMLElement, source: string, clientX: number, clientY: number) {
  const from = Number(block.dataset.mdFrom);
  const to = Number(block.dataset.mdTo ?? source.length);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from > source.length || to < from) return null;
  const caret = document.caretPositionFromPoint?.(clientX, clientY);
  const legacy = caret ? null : document.caretRangeFromPoint?.(clientX, clientY);
  const node = caret?.offsetNode ?? legacy?.startContainer;
  const offset = caret?.offset ?? legacy?.startOffset ?? 0;
  if (!node || !block.contains(node) || node.nodeType !== Node.TEXT_NODE) return from;
  const raw = source.slice(from, to);
  const code = block.querySelector('pre > code');
  if (code?.contains(node)) {
    const range = document.createRange();
    range.selectNodeContents(code);
    range.setEnd(node, offset);
    const start = raw.indexOf(code.textContent || '', /^[ \t]*(?:~{3,}|\x60{3,})/.test(raw) ? raw.indexOf('\n') + 1 : 0);
    if (start >= 0) return from + start + range.toString().length;
  }
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let index = 0;
  while (walker.nextNode()) {
    const current = walker.currentNode;
    if (current.parentElement?.closest('.md-heading-anchor,.md-code-header,button,.katex-mathml')) continue;
    const text = current.textContent || '';
    if (!text.trim() && current.parentElement?.matches('table,thead,tbody,tr,ul,ol,blockquote')) continue;
    const found = raw.indexOf(text, index);
    if (found >= 0) {
      if (current === node) return from + found + offset;
      index = found + text.length;
    } else {
      // A wrapped quote or HTML entity can split an otherwise literal run.
      const end = current === node ? offset : text.length;
      for (let i = 0; i < end; i++) {
        const next = raw.indexOf(text[i], index);
        if (next >= 0) index = next + 1;
      }
      if (current === node) return from + index;
    }
    if (current.parentElement?.closest('a') && raw.startsWith('](', index)) {
      const end = raw.indexOf(')', index + 2);
      if (end >= 0) index = end + 1;
    }
  }
  return from;
}

/** Find the closest block at or before a source position. A ratio alone
 * drifts by many lines across a tall diagram, image or wrapped paragraph. */
export function blockAtSource(blocks: HTMLElement[], position: number) {
  if (!blocks.length) return null;
  let low = 0;
  let high = blocks.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Number(blocks[mid].dataset.mdFrom) <= position) low = mid;
    else high = mid - 1;
  }
  return blocks[low];
}

export function previewPosition(scroller: HTMLElement, root: HTMLElement, source: string): DocumentScrollPosition {
  const max = scroller.scrollHeight - scroller.clientHeight;
  const ratio = max > 0 ? Math.max(0, Math.min(1, scroller.scrollTop / max)) : 0;
  const blocks = root.querySelectorAll<HTMLElement>('[data-md-from]');
  const top = scroller.getBoundingClientRect().top;
  let low = 0;
  let high = blocks.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (blocks[mid].getBoundingClientRect().top <= top + 1) low = mid;
    else high = mid - 1;
  }
  let block = blocks[low];
  if (block && blocks[low + 1] && block.getBoundingClientRect().bottom <= top + 1) {
    block = blocks[low + 1];
  }
  if (!block || !ratio || ratio === 1) return { kind: 'html', anchor: 0, offset: 0, left: 0, ratio };
  const bounds = block.getBoundingClientRect();
  const anchor = Number(block.dataset.mdFrom);
  if (!Number.isSafeInteger(anchor) || anchor < 0 || anchor > source.length) {
    return { kind: 'html', anchor: 0, offset: 0, left: 0, ratio };
  }
  if (bounds.top < top - 36 && bounds.bottom > top + 2) {
    const pos = sourcePosition(block, source, bounds.left + 24, top + 2);
    if (pos != null && pos > anchor && pos <= source.length) {
      return { kind: 'source', anchor: pos, offset: 0, left: 0, ratio };
    }
  }
  return { kind: 'source', anchor, offset: bounds.top - top, left: 0, ratio };
}

// Account for a source viewport that starts halfway through a long fence,
// table or wrapped paragraph instead of snapping the preview to its start.
export function scrollPreview(scroller: HTMLElement, blocks: HTMLElement[], position: DocumentScrollPosition, source: string) {
  const block = blockAtSource(blocks, position.anchor);
  if (!block || position.kind !== 'source' || position.ratio <= 0 || position.ratio >= 1) {
    scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight) * position.ratio;
    return;
  }
  const rect = block.getBoundingClientRect();
  let target = rect.top;
  const from = Number(block.dataset.mdFrom);
  const to = Number(block.dataset.mdTo);
  if (rect.height > 48 && position.anchor > from && position.anchor < to) {
    const code = block.querySelector('pre > code');
    if (code) {
      const newline = source.indexOf('\n', from);
      const first = newline >= from && newline < to && /^[ \t]*(?:~{3,}|\x60{3,})/.test(source.slice(from, newline)) ? newline + 1 : from;
      const line = source.slice(first, position.anchor).split('\n').length - 1;
      const style = getComputedStyle(code);
      const width = (code as HTMLElement).offsetWidth;
      const scale = width ? code.getBoundingClientRect().width / width : 1;
      const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 16) * 1.2;
      target = code.getBoundingClientRect().top + ((parseFloat(style.paddingTop) || 0) + line * lineHeight) * scale;
    } else {
      target += rect.height * (position.anchor - from) / (to - from);
    }
  }
  scroller.scrollTop += target - scroller.getBoundingClientRect().top - position.offset;
}
