import { syntaxTree } from '@codemirror/language';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { t } from '../../i18n';
import { isImeComposing } from '../../utils/ime';

interface Action {
  title: string;
  text: string;
  apply: (view: EditorView) => boolean;
}

function insertions(locale: string, filter: string, from: number, to: number): Action[] {
  const commands = [
    ['H1', t(locale, 'mdHeadingOne'), '# |', 'heading 1'],
    ['H2', t(locale, 'mdHeadingTwo'), '## |', 'heading 2'],
    ['H3', t(locale, 'mdHeadingThree'), '### |', 'heading 3'],
    ['❝', t(locale, 'mdQuote'), '> |', 'quote'],
    ['☐', t(locale, 'mdChecklist'), '- [ ] |', 'task'],
    ['•', t(locale, 'mdList'), '- |', 'list'],
    ['1.', t(locale, 'mdOrdered'), '1. |', 'number'],
    ['<>', t(locale, 'mdFence'), '~~~|\n\n~~~', 'code'],
    ['▦', t(locale, 'mdTable'), '¦ A ¦ B ¦\n¦ --- ¦ --- ¦\n¦ | ¦   ¦', 'table'],
    ['↗', t(locale, 'mdLink'), '[|]()', 'link'],
    ['▧', t(locale, 'mdPicture'), '![|]()', 'image'],
    ['∑', t(locale, 'mdFormula'), '$$\n|\n$$', 'math'],
    ['◇', 'Mermaid', '~~~mermaid\nflowchart LR\n    A --> |B\n~~~', 'mermaid'],
    ['―', t(locale, 'mdDivider'), '---\n\n|', 'divider'],
  ];
  return commands.filter(parts => [parts[0], parts[1], parts[3]].some(part => part.toLowerCase().includes(filter)))
    .map(([text, title, snippet]) => ({
      text, title,
      apply(view) {
        const insert = snippet.replace('|', '').replaceAll('¦', '|');
        view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + snippet.indexOf('|') },
          userEvent: 'input.complete', scrollIntoView: true });
        return true;
      },
    }));
}

// Keep the menu outside contentDOM. Pointer interaction must preserve the
// CodeMirror selection and the native IME candidate window owns Enter/Escape.
export function writingTools(locale: string, formatting: Action[]) {
  return ViewPlugin.fromClass(class {
    menu = document.createElement('div');
    actions: Action[] = [];
    selected = 0;
    frame = 0;
    view: EditorView;
    constructor(view: EditorView) {
      this.view = view;
      this.menu.hidden = true;
      this.menu.className = 'md-writing-tools';
      view.dom.append(this.menu);
      view.contentDOM.addEventListener('keydown', this.onKey, true);
      view.contentDOM.addEventListener('compositionstart', this.hide);
      view.contentDOM.addEventListener('compositionend', this.refresh);
      view.scrollDOM.addEventListener('scroll', this.refresh, { passive: true });
      this.refresh();
    }
    hide = () => {
      cancelAnimationFrame(this.frame);
      this.menu.hidden = true;
      this.actions = [];
    };
    onKey = (event: KeyboardEvent) => {
      if (isImeComposing(event) || this.menu.hidden) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.hide();
        return;
      }
      if (this.menu.dataset.kind !== 'commands' || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        this.selected = (this.selected + (event.key === 'ArrowDown' ? 1 : -1) + this.actions.length) % this.actions.length;
        this.highlight();
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        this.apply(this.selected);
      }
    };
    highlight() {
      Array.from(this.menu.children).forEach((button, index) => {
        button.classList.toggle('active', index === this.selected);
        if (index === this.selected) button.scrollIntoView?.({ block: 'nearest' });
      });
    }
    apply(index: number) {
      const action = this.actions[index];
      if (!action || this.view.state.readOnly) return;
      this.hide();
      action.apply(this.view);
      this.view.focus();
    }
    refresh = () => {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => this.show());
    };
    show() {
      const view = this.view;
      const { state } = view;
      const range = state.selection.main;
      if (!view.hasFocus || view.composing || state.readOnly || state.selection.ranges.length !== 1) return this.hide();
      const line = state.doc.lineAt(range.head);
      const slash = range.empty && line.length < 40 && range.head === line.to && /^\s*\/([\p{L}\d]*)$/u.exec(line.text);
      if (!slash && range.empty) return this.hide();
      if (slash && syntaxTree(state).resolveInner(range.head, -1).name === 'CodeText') return this.hide();
      const caret = view.coordsAtPos(range.head);
      const outer = view.dom.getBoundingClientRect();
      if (!caret || caret.bottom < outer.top || caret.top > outer.bottom) return this.hide();
      const items = slash ? insertions(locale, slash[1].toLowerCase(), line.from + line.text.indexOf('/'), line.to) : formatting;
      if (!items.length) return this.hide();
      this.actions = items;
      this.selected = 0;
      this.menu.dataset.kind = slash ? 'commands' : 'format';
      this.menu.setAttribute('role', slash ? 'menu' : 'toolbar');
      this.menu.setAttribute('aria-label', t(locale, slash ? 'mdInsert' : 'mdFormatting'));
      this.menu.replaceChildren(...items.map(({ title, text }, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.title = title;
        button.tabIndex = -1;
        button.setAttribute('aria-label', title);
        button.textContent = text;
        if (slash) {
          button.setAttribute('role', 'menuitem');
          const label = document.createElement('span');
          label.textContent = title;
          button.append(label);
        }
        button.onmousedown = event => event.preventDefault();
        button.onclick = () => this.apply(index);
        return button;
      }));
      this.menu.hidden = false;
      const width = this.menu.offsetWidth;
      const height = this.menu.offsetHeight;
      const left = Math.min(outer.width - width - 6, caret.left - outer.left - (slash ? 0 : width / 2));
      const above = caret.top - outer.top - height - 7;
      const below = caret.bottom - outer.top + 7;
      const top = above >= 0 && (!slash || below + height > outer.height) ? above : below;
      this.menu.style.left = Math.max(4, left) + 'px';
      this.menu.style.top = Math.max(4, Math.min(outer.height - height - 6, top)) + 'px';
      if (slash) this.highlight();
    }
    update(update: ViewUpdate) {
      if (update.selectionSet || update.docChanged || update.focusChanged || update.geometryChanged) {
        this.hide();
        this.refresh();
      }
    }
    destroy() {
      this.hide();
      this.menu.remove();
      this.view.contentDOM.removeEventListener('keydown', this.onKey, true);
      this.view.contentDOM.removeEventListener('compositionstart', this.hide);
      this.view.contentDOM.removeEventListener('compositionend', this.refresh);
      this.view.scrollDOM.removeEventListener('scroll', this.refresh);
    }
  });
}
