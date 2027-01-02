import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { t } from '../../i18n';
import { displayMath, inlineMath } from './markdownMath';
import { tableNavigation } from './markdownTable';
import { FenceWidget, FormulaWidget, ImageWidget, TableWidget, TaskWidget, type WritingOptions } from './writingWidgets';

const hidden = Decoration.replace({});
const codeLine = Decoration.line({ class: 'md-live-code-line' });
const quoteLine = Decoration.line({ class: 'md-live-quote' });
const active = Decoration.line({ class: 'md-live-active' });
const headingLines = Array.from({ length: 6 }, (_, i) => Decoration.line({ class: 'md-live-heading md-live-h' + (i + 1) }));

class Marker extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: Marker) { return other.text === this.text; }
  ignoreEvent() { return false; }
  toDOM() {
    const span = document.createElement('span');
    span.className = this.text ? 'md-live-bullet' : 'md-live-rule';
    span.textContent = this.text;
    return span;
  }
}

function selected(state: EditorState, from: number, to: number) {
  return state.selection.ranges.some(range => range.from <= to && range.to >= from);
}

// Lezer reuses top-level subtrees across edits. Cache the decoration, never
// its document position. Editing a paragraph above many code blocks should
// only move the existing widgets, not re-extract and tokenize every fence.
const parsedBlocks = new WeakMap<object, Decoration | null>();

// Replacements that cross newlines must be provided directly by a StateField
// so CodeMirror can estimate their height before computing its viewport.
function blockWidgets(state: EditorState) {
  const ranges: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    const { name, from, to } = node;
    if (name !== 'FencedCode' && name !== 'Table' && name !== 'Paragraph') continue;
    if (to - from > 65536) continue;
    const subtree = node.tree;
    const cached = subtree && parsedBlocks.get(subtree);
    if (subtree && cached !== undefined) {
      if (cached) ranges.push(cached.range(from, to));
      continue;
    }
    if (name === 'Paragraph' && state.sliceDoc(from, from + 2) !== '$$') {
      if (subtree) parsedBlocks.set(subtree, null);
      continue;
    }
    const raw = state.sliceDoc(from, to);
    let widget: WidgetType;
    if (name === 'FencedCode') {
      const info = node.getChild('CodeInfo');
      const language = info ? state.sliceDoc(info.from, info.to).trim().split(/\s+/)[0] : '';
      const code = node.getChild('CodeText');
      if (!code || node.getChildren('CodeMark').length !== 2) continue;
      widget = new FenceWidget(raw, language, state.sliceDoc(code.from, code.to));
    } else if (name === 'Table') widget = new TableWidget(raw);
    else {
      const formula = displayMath.exec(raw);
      if (!formula || formula[0].length !== raw.length) continue;
      widget = new FormulaWidget(formula[1].trim(), true);
    }
    const decoration = Decoration.replace({ widget, block: true });
    if (subtree) parsedBlocks.set(subtree, decoration);
    ranges.push(decoration.range(from, to));
  }
  return Decoration.set(ranges);
}

// Selection changes only open or close blocks. Reuse the parsed widgets on
// arrow-key moves, clicks and drag selection, including multi-cursor ranges.
function revealSelection(all: DecorationSet, state: EditorState) {
  const ranges = state.selection.ranges;
  const visible = all.update({
    filterFrom: ranges[0].from, filterTo: ranges[ranges.length - 1].to,
    filter: (from, to) => !selected(state, from, to),
  });
  return { all, visible };
}

const blocks = StateField.define<ReturnType<typeof revealSelection>>({
  create: state => revealSelection(blockWidgets(state), state),
  update(value, transaction) {
    const { state, startState } = transaction;
    if (transaction.docChanged || syntaxTree(startState) !== syntaxTree(state)) {
      return revealSelection(blockWidgets(state), state);
    }
    return transaction.selection ? revealSelection(value.all, state) : value;
  },
  provide: field => EditorView.decorations.from(field, value => value.visible),
});

function inlineDecorations(view: EditorView, options: WritingOptions) {
  const state = view.state;
  const tree = syntaxTree(state);
  const ranges: Range<Decoration>[] = [];
  const processed = new Set<number>();
  const link = Decoration.mark({ class: 'md-live-link', attributes: { title: t(options.locale, 'mdFollowLink') } });
  for (const viewport of view.visibleRanges) {
    let pos = viewport.from;
    while (pos <= viewport.to) {
      const line = state.doc.lineAt(pos);
      if (line.length <= 16000 && !processed.has(line.from)) {
        processed.add(line.from);
        const current = selected(state, line.from, line.to);
        if (current) ranges.push(active.range(line.from));
        let literalBlock = false;
        const excluded: Array<[number, number]> = [];
        tree.iterate({ from: line.from, to: line.to, enter(ref) {
          const { name, from, to } = ref;
          if (to < line.from || from > line.to) return false;
          if (name === 'Table' || name === 'CodeBlock' || name === 'FencedCode') {
            literalBlock = true;
            ranges.push(codeLine.range(line.from));
            return false;
          }
          if (name === 'Blockquote') ranges.push(quoteLine.range(line.from));
          if (/^(ATX|Setext)Heading[1-6]$/.test(name) && from >= line.from) {
            ranges.push(headingLines[Number(name.at(-1)) - 1].range(line.from));
          }
          if (current || from < line.from || to > line.to || from === to) return;
          if (name === 'Link' || name === 'Image' || name === 'InlineCode') excluded.push([from, to]);
          if (name === 'HeaderMark' || name === 'QuoteMark') {
            const space = to < line.to && state.sliceDoc(to, to + 1) === ' ';
            ranges.push(hidden.range(from, to + Number(space)));
          } else if (name === 'EmphasisMark' || name === 'StrikethroughMark' || name === 'CodeMark') {
            ranges.push(hidden.range(from, to));
          } else if (name === 'InlineCode') {
            ranges.push(Decoration.mark({ class: 'md-live-inline-code' }).range(from, to));
          } else if (name === 'ListMark') {
            const marker = state.sliceDoc(from, to);
            if (/^[-*+]$/.test(marker)) {
              const task = /^\s+\[[ xX]\]/.test(state.sliceDoc(to, Math.min(to + 8, line.to)));
              ranges.push((task ? hidden : Decoration.replace({ widget: new Marker('•') })).range(from, to));
            }
          } else if (name === 'TaskMarker') {
            const checked = state.sliceDoc(from + 1, from + 2) !== ' ';
            ranges.push(Decoration.replace({ widget: new TaskWidget(checked, options.locale) }).range(from, to));
          } else if (name === 'HorizontalRule') {
            ranges.push(Decoration.replace({ widget: new Marker('') }).range(from, to));
          } else if (name === 'Link') {
            const marks = ref.node.getChildren('LinkMark');
            if (marks.length >= 2) {
              ranges.push(hidden.range(from, marks[0].to), hidden.range(marks[1].from, to));
              if (marks[0].to < marks[1].from) ranges.push(link.range(marks[0].to, marks[1].from));
            }
            return false;
          } else if (name === 'Image') {
            const url = ref.node.getChild('URL');
            const raw = state.sliceDoc(from, to);
            if (url && raw.includes('](')) {
              const widget = new ImageWidget(raw, state.sliceDoc(url.from, url.to), options);
              ranges.push(Decoration.replace({ widget }).range(from, to));
            }
            return false;
          }
        } });
        if (!current && !literalBlock && line.text.includes('$')) {
          for (const match of line.text.matchAll(inlineMath)) {
            const from = line.from + match.index!;
            const to = from + match[0].length;
            if (excluded.some(([left, right]) => from < right && to > left)) continue;
            ranges.push(Decoration.replace({ widget: new FormulaWidget(match[1]) }).range(from, to));
          }
        }
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(ranges, true);
}

export function writingMode(options: WritingOptions) {
  return [blocks, tableNavigation, ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = inlineDecorations(view, options); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = inlineDecorations(update.view, options);
      }
    }
  }, { decorations: plugin => plugin.decorations })];
}
