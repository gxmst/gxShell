import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { keymap, type EditorView } from '@codemirror/view';

// Lezer omits TableCell nodes for empty cells. Keep their insertion points,
// including the space after a pipe, for both mouse and keyboard editing.
export function tableCells(line: string) {
  const cells: { from: number; to: number; end: number }[] = [];
  let start = 0;
  for (let end = 0; end <= line.length; end++) {
    if (line[end] === '\\' && end + 1 < line.length) { end++; continue; }
    if (end < line.length && line[end] !== '|') continue;
    const raw = line.slice(start, end);
    const value = raw.trim();
    if (value || (start > 0 && end < line.length)) {
      const from = start + (value ? raw.indexOf(value) : Math.min(1, raw.length));
      cells.push({ from, to: from + value.length, end });
    }
    start = end + 1;
  }
  return cells;
}

function moveCell(view: EditorView, step: 1 | -1) {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length !== 1) return false;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  let current = syntaxTree(state).resolveInner(from, from === line.from ? 1 : -1);
  while (current.parent && current.name !== 'Table') current = current.parent;
  if (current.name !== 'Table' || current.parent?.name !== 'Document' || current.to - current.from > 65536) return false;
  if (to > line.to) return false;
  const header = state.doc.lineAt(current.from);
  const last = state.doc.lineAt(current.to).number;
  let row = line.number;
  let cells = tableCells(line.text);
  const at = cells.findIndex(cell => from <= line.from + cell.end);
  // End places the caret after the final pipe. It still belongs to the last
  // cell for Tab navigation. A selection spanning cells keeps normal indent.
  const index = at < 0 ? cells.length - 1 : at;
  if (from !== to && row !== header.number + 1 && to > line.from + (cells[index]?.end ?? 0)) return false;
  let target = row === header.number + 1 ? undefined : cells[index + step];
  if (!target) {
    row += step;
    if (row === header.number + 1) row += step;
    if (row < header.number) return true;
    if (row > last) {
      const columns = tableCells(header.text).length;
      if (!columns) return false;
      view.dispatch({
        changes: { from: current.to, insert: '\n|' + '  |'.repeat(columns) },
        selection: { anchor: current.to + 3 }, scrollIntoView: true,
        annotations: isolateHistory.of('full'), userEvent: 'input.table',
      });
      return true;
    }
    cells = tableCells(state.doc.line(row).text);
    target = cells.at(step > 0 ? 0 : -1);
  }
  if (!target) return false;
  const start = state.doc.line(row).from;
  view.dispatch({ selection: { anchor: start + target.from, head: start + target.to }, scrollIntoView: true });
  return true;
}

export const tableNavigation = keymap.of([
  { key: 'Tab', run: view => moveCell(view, 1), shift: view => moveCell(view, -1) },
]);
