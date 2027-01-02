import { WidgetType, type EditorView } from '@codemirror/view';
import { t } from '../../i18n';
import { sanitizeRenderedHtml } from '../../utils/sanitizeHtml';
import { observeMermaidTheme, renderMermaid } from './mermaidRenderer';
import { parseImageLabel } from './markdownImages';
import { typeset } from './markdownMath';
import { tableCells } from './markdownTable';

export interface WritingOptions {
  locale: string;
  readImage?: (href: string) => Promise<string>;
}

// Widgets exist only in CodeMirror's viewport. Resolve their current offset
// at interaction time, as edits above a reused widget can move it.
function reveal(view: EditorView, node: HTMLElement, offset: number, length = 0) {
  const anchor = view.posAtDOM(node) + offset;
  view.dispatch({ selection: { anchor, head: anchor + length }, scrollIntoView: true });
  view.focus();
}

export class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly locale: string) { super(); }
  eq(other: TaskWidget) { return this.checked === other.checked && this.locale === other.locale; }
  toDOM(view: EditorView) {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = this.checked;
    checkbox.className = 'md-task';
    checkbox.setAttribute('aria-label', t(this.locale, 'mdTask'));
    checkbox.addEventListener('change', () => {
      const start = view.posAtDOM(checkbox);
      if (view.state.readOnly || !/^\[[ xX]\]$/.test(view.state.sliceDoc(start, start + 3))) return;
      view.dispatch({ changes: { from: start + 1, to: start + 2, insert: checkbox.checked ? 'x' : ' ' }, userEvent: 'input.task' });
      view.focus();
    });
    return checkbox;
  }
}

export class FormulaWidget extends WidgetType {
  constructor(readonly tex: string, readonly display = false) { super(); }
  eq(other: FormulaWidget) { return this.tex === other.tex && this.display === other.display; }
  toDOM(view: EditorView) {
    const node = document.createElement(this.display ? 'div' : 'span');
    node.className = 'md-formula';
    node.textContent = this.tex;
    void typeset(node, this.tex, this.display).then(() => {
      if (node.isConnected) view.requestMeasure();
    }).catch(() => undefined);
    node.addEventListener('click', () => reveal(view, node, this.display ? 2 : 1));
    return node;
  }
}

export class ImageWidget extends WidgetType {
  constructor(readonly raw: string, readonly href: string, readonly options: WritingOptions) { super(); }
  eq(other: ImageWidget) { return this.raw === other.raw && this.options === other.options; }
  toDOM(view: EditorView) {
    const node = document.createElement('span');
    node.className = 'md-live-image';
    const end = this.raw.indexOf('](');
    const { label, width } = parseImageLabel(this.raw.slice(2, end));
    const img = document.createElement('img');
    img.alt = label || this.href;
    if (width) img.width = width;
    img.addEventListener('load', () => view.requestMeasure());
    img.addEventListener('click', () => reveal(view, node, 2));
    img.draggable = false;
    node.append(img);
    const url = this.href.replace(/^<|>$/g, '');
    if (/^https?:\/\//i.test(url) || /^data:image\/(png|gif|jpeg|webp);base64,/i.test(url)) img.src = url;
    else if (this.options.readImage) {
      void this.options.readImage(url).then(src => { if (node.isConnected) img.src = src; })
        .catch(() => { img.classList.add('md-image-error'); });
    }
    const resize = document.createElement('button');
    resize.type = 'button';
    resize.title = t(this.options.locale, 'mdResizeImage');
    resize.setAttribute('aria-label', resize.title);
    const commit = (size: number) => {
      if (!node.isConnected || !img.naturalWidth || view.state.readOnly) return;
      const from = view.posAtDOM(node);
      if (view.state.sliceDoc(from, from + this.raw.length) !== this.raw) return;
      const insert = label + '|' + Math.min(4096, Math.max(24, Math.round(size)));
      view.dispatch({ changes: { from: from + 2, to: from + end, insert }, userEvent: 'input.resize' });
      view.focus();
    };
    resize.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      commit(img.width + (event.key === 'ArrowRight' ? 16 : -16));
    });
    resize.addEventListener('pointerdown', event => {
      event.preventDefault();
      const x = event.clientX;
      const initial = img.width;
      if (!img.naturalWidth || !initial) return;
      resize.setPointerCapture(event.pointerId);
      resize.onpointermove = move => {
        img.width = Math.max(24, Math.min(view.scrollDOM.clientWidth, initial + move.clientX - x));
        view.requestMeasure();
      };
      resize.onlostpointercapture = () => {
        resize.onpointermove = null;
        if (img.width !== initial) commit(img.width);
      };
    });
    node.append(resize);
    return node;
  }
}

export class FenceWidget extends WidgetType {
  private static readonly cleanup = new WeakMap<HTMLElement, () => void>();
  constructor(readonly raw: string, readonly language: string, readonly code: string) { super(); }
  eq(other: FenceWidget) { return this.raw === other.raw; }
  toDOM(view: EditorView) {
    const node = document.createElement('div');
    node.className = 'md-live-fence';
    node.dataset.language = this.language || 'text';
    const pre = document.createElement('pre');
    pre.textContent = this.code;
    node.append(pre);
    if (this.language.toLowerCase() === 'mermaid') {
      let render: AbortController | undefined;
      const unwatch = observeMermaidTheme(view.dom, theme => {
        render?.abort();
        const controller = new AbortController();
        render = controller;
        void renderMermaid(this.code, theme, controller.signal).then(drawing => {
          if (!drawing || controller.signal.aborted) return;
          node.classList.remove('md-live-error');
          node.dataset.themeMode = theme;
          node.innerHTML = drawing.svg;
          view.requestMeasure();
        }).catch(() => {
          if (controller.signal.aborted) return;
          node.classList.add('md-live-error');
          node.replaceChildren(pre);
          view.requestMeasure();
        });
      });
      FenceWidget.cleanup.set(node, () => { unwatch(); render?.abort(); });
    } else if (this.code.length <= 32768) {
      let stopped = false;
      FenceWidget.cleanup.set(node, () => { stopped = true; });
      void import('./markdownHighlight').then(module => {
        if (stopped) return;
        const highlight = module.highlightCode(this.code, this.language);
        if (highlight) pre.innerHTML = sanitizeRenderedHtml(highlight.html);
      }).catch(() => undefined);
    }
    node.addEventListener('click', event => {
      const start = this.raw.indexOf('\n') + 1;
      const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
      if (!caret || !pre.contains(caret.offsetNode)) { reveal(view, node, start); return; }
      const range = document.createRange();
      range.selectNodeContents(pre);
      range.setEnd(caret.offsetNode, caret.offset);
      reveal(view, node, start + range.toString().length);
    });
    return node;
  }
  destroy(node: HTMLElement) {
    FenceWidget.cleanup.get(node)?.();
    FenceWidget.cleanup.delete(node);
  }
}

export class TableWidget extends WidgetType {
  constructor(readonly raw: string) { super(); }
  eq(other: TableWidget) { return this.raw === other.raw; }
  toDOM(view: EditorView) {
    const node = document.createElement('div');
    node.className = 'md-live-table';
    const table = document.createElement('table');
    node.append(table);
    const lines = this.raw.split('\n');
    const markers = lines[1] || '';
    const alignment = tableCells(markers).map(({ from, to }) => {
      const rule = markers.slice(from, to);
      if (!rule.endsWith(':')) return 'left';
      return rule.startsWith(':') ? 'center' : 'right';
    });
    let start = 0;
    lines.forEach((source, row) => {
      const offset = start;
      start += source.length + 1;
      if (row === 1) return;
      const tr = table.insertRow();
      tableCells(source).forEach(({ from, to }, column) => {
        const td = document.createElement(row ? 'td' : 'th');
        td.textContent = source.slice(from, to).replaceAll('\\|', '|');
        td.style.textAlign = alignment[column] || 'left';
        td.addEventListener('click', () => reveal(view, node, offset + from, to - from));
        tr.append(td);
      });
    });
    return node;
  }
}
