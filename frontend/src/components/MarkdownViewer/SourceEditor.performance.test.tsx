import { act, fireEvent, render } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SourceEditor, type SourceEditorHandle } from './SourceEditor';

const wordCountMock = vi.hoisted(() => vi.fn((text: string) => text.trim().split(/\s+/).filter(Boolean).length));

vi.mock('../../utils/wordCount', () => ({ countWords: wordCountMock }));

describe('SourceEditor statistics', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    wordCountMock.mockClear();
    Range.prototype.getClientRects = vi.fn(() => []) as unknown as typeof Range.prototype.getClientRects;
    Range.prototype.getBoundingClientRect = vi.fn(() => new DOMRect()) as unknown as typeof Range.prototype.getBoundingClientRect;
  });

  afterEach(() => vi.useRealTimers());

  it('tracks an asynchronous image paste across edits without replacing a later selection', async () => {
    let finish!: (snippet: string) => void;
    const onImage = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    const { container } = render(<SourceEditor value="abc def" mode="markdown" onChange={vi.fn()}
      onSave={vi.fn()} onImage={onImage} fontSize={14} wrap />);
    const content = container.querySelector<HTMLElement>('.cm-content')!;
    const view = EditorView.findFromDOM(content)!;
    act(() => view.dispatch({ selection: { anchor: 4 } }));
    const image = new File(['png'], 'image.png', { type: 'image/png' });
    fireEvent.paste(content, { clipboardData: { files: [image] } });
    expect(onImage).toHaveBeenCalledWith(image);
    act(() => view.dispatch({ changes: { from: 0, insert: 'X' }, selection: { anchor: 1, head: 4 } }));
    await act(async () => finish('![image](assets/image.png)'));
    expect(view.state.doc.toString()).toBe('Xabc ![image](assets/image.png)def');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('abc');
  });

  it('keeps multi-range edits, EOL-only undo and detached editor history consistent', () => {
    const handle = createRef<SourceEditorHandle>();
    const value = '前言\nalpha 😄 beta\n末尾';
    const next = '说明\nA\nB 😄 替换\n末尾';
    const onChange = vi.fn();
    const onEnding = vi.fn();
    const props = {
      handleRef: handle, session: {}, onChange, onEnding, onSave: vi.fn(),
      mode: 'markdown' as const, wrap: true, fontSize: 17,
    };
    const { unmount } = render(<SourceEditor {...props} value={value} />);
    act(() => handle.current?.replaceRanges([
      { from: 0, to: 2, insert: '说明' },
      { from: value.indexOf('alpha'), to: value.indexOf('alpha') + 5, insert: 'A\nB' },
      { from: value.indexOf('beta'), to: value.indexOf('beta') + 4, insert: '替换' },
    ], { before: 'lf', after: 'crlf' }));
    expect(onChange).toHaveBeenLastCalledWith(next);
    expect(onEnding).toHaveBeenLastCalledWith('crlf');
    act(() => handle.current?.replaceRanges([], { before: 'crlf', after: 'lf' }));
    expect(onChange).toHaveBeenCalledOnce();
    expect(onEnding).toHaveBeenLastCalledWith('lf');
    unmount();
    render(<SourceEditor {...props} value={next} />);
    act(() => handle.current?.undo());
    expect(onEnding).toHaveBeenLastCalledWith('crlf');
    expect(onChange).toHaveBeenCalledOnce();
    act(() => handle.current?.undo());
    expect(onEnding).toHaveBeenLastCalledWith('lf');
    expect(onChange).toHaveBeenLastCalledWith(value);
    act(() => handle.current?.redo());
    expect(onEnding).toHaveBeenLastCalledWith('crlf');
    expect(onChange).toHaveBeenLastCalledWith(next);
  });

  it('leaves composing shortcuts and the Windows candidate confirmation key to the IME', () => {
    const onChange = vi.fn();
    const onSave = vi.fn();
    const { container } = render(<SourceEditor value="输入中" mode="markdown" onChange={onChange}
      onSave={onSave} fontSize={17} wrap writing />);
    const content = container.querySelector<HTMLElement>('.cm-content')!;
    expect(fireEvent.keyDown(content, { key: 'b', ctrlKey: true, isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(content, { key: 's', ctrlKey: true, keyCode: 229 })).toBe(true);
    expect(fireEvent.keyDown(content, { key: 'Enter', keyCode: 229 })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(content, { key: 's', ctrlKey: true });
    expect(onSave).toHaveBeenCalledOnce();
  });

  it('moves across escaped pipes and empty cells, skips the delimiter and appends an undoable row in writing mode', () => {
    const value = '| 名称 | 数量 |\n| :--- | ---: |\n| 茶\\|咖啡 |  |\n\n正文';
    const handle = createRef<SourceEditorHandle>();
    const { container } = render(<SourceEditor value={value} mode="markdown" handleRef={handle} onChange={vi.fn()}
      onSave={vi.fn()} fontSize={17} wrap writing />);
    const content = container.querySelector<HTMLElement>('.cm-content')!;
    const view = EditorView.findFromDOM(content)!;
    const tab = (shiftKey = false) => fireEvent.keyDown(content, { key: 'Tab', shiftKey });
    const selected = () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    act(() => handle.current?.revealRange(value.indexOf('数量'), value.indexOf('数量') + 2));
    tab();
    expect(selected()).toBe('茶\\|咖啡');
    tab(true);
    expect(selected()).toBe('数量');
    tab();
    tab();
    expect(view.state.selection.main.head).toBe(value.lastIndexOf('  |') + 1);
    tab();
    expect(view.state.doc.toString()).toBe(value.replace('\n\n正文', '\n|  |  |\n\n正文'));
    act(() => handle.current?.undo());
    expect(view.state.doc.toString()).toBe(value);
    const end = value.indexOf('\n\n正文');
    act(() => handle.current?.revealRange(end, end));
    tab(true);
    expect(selected()).toBe('茶\\|咖啡');
    act(() => handle.current?.revealRange(end, end));
    tab();
    expect(view.state.doc.toString()).toBe(value.replace('\n\n正文', '\n|  |  |\n\n正文'));
  });

  it('does not rescan the document on selection-only updates', () => {
    const handle = createRef<SourceEditorHandle>();
    render(
      <SourceEditor
        handleRef={handle}
        value="alpha beta"
        onChange={vi.fn()}
        onSave={vi.fn()}
        onStats={vi.fn()}
        fontSize={14}
        wrap={false}
        mode="plain"
      />,
    );
    expect(wordCountMock).toHaveBeenCalledTimes(1);

    act(() => handle.current?.revealRange(0, 5));
    expect(wordCountMock).toHaveBeenCalledTimes(1);

    act(() => {
      handle.current?.insertText('gamma ');
      vi.advanceTimersByTime(239);
    });
    expect(wordCountMock).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1));
    expect(wordCountMock).toHaveBeenCalledTimes(2);
  });

  it('reconfigures JSON highlighting without rebuilding the editor', () => {
    const props = {
      value: '{"enabled":true}',
      onChange: vi.fn(),
      onSave: vi.fn(),
      fontSize: 14,
      wrap: false,
    };
    const { container, rerender } = render(<SourceEditor {...props} mode="plain" />);
    const editor = container.querySelector('.cm-editor');
    const plainSpanCount = container.querySelectorAll('.cm-line span').length;

    rerender(<SourceEditor {...props} mode="json" />);

    expect(container.querySelector('.cm-editor')).toBe(editor);
    expect(container.querySelectorAll('.cm-line span').length).toBeGreaterThan(plainSpanCount);
  });

  it('keeps read-only previews selectable while rejecting edit commands and accepting a reload', () => {
    const handle = createRef<SourceEditorHandle>();
    const onChange = vi.fn();
    const onSave = vi.fn();
    const props = { handleRef: handle, onChange, onSave, fontSize: 13, wrap: false, mode: 'plain' as const, ariaLabel: 'Preview' };
    const { container, rerender } = render(<SourceEditor {...props} value="original" readOnly />);
    const content = container.querySelector<HTMLElement>('.cm-content')!;
    const view = EditorView.findFromDOM(content)!;
    expect(content).toHaveAttribute('contenteditable', 'false');
    expect(content).toHaveAttribute('aria-readonly', 'true');
    act(() => {
      handle.current?.selectAll();
      handle.current?.insertText('overwrite');
      handle.current?.toggleWrap('**');
      handle.current?.setHeading(1);
      handle.current?.insertLink();
    });
    fireEvent.keyDown(content, { key: 's', ctrlKey: true });
    expect(view.state.doc.toString()).toBe('original');
    expect(view.state.selection.main.to).toBe('original'.length);
    expect(onChange).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    expect(wordCountMock).not.toHaveBeenCalled();

    rerender(<SourceEditor {...props} value="reloaded" readOnly />);
    expect(view.state.doc.toString()).toBe('reloaded');
    expect(onChange).not.toHaveBeenCalled();
    rerender(<SourceEditor {...props} value="reloaded" />);
    expect(content).toHaveAttribute('contenteditable', 'true');
    act(() => handle.current?.insertText('edited'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('renders prose without gutters while preserving source text and selection across typography changes', () => {
    const value = '第一章 开始\n\n原文包含  两个空格，排版不会改变它们。\n';
    const handle = createRef<SourceEditorHandle>();
    const props = { value, handleRef: handle, readOnly: true, presentation: 'prose' as const, fontSize: 17, wrap: true, mode: 'plain' as const, onChange: vi.fn(), onSave: vi.fn(), headings: [{ id: 'first', text: '第一章 开始', depth: 1, from: 0 }] };
    const { container, rerender } = render(<SourceEditor {...props} />);
    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!;
    expect(container.querySelector('.cm-gutters')).toBeNull();
    expect(container.querySelector('.document-prose-heading')).toHaveTextContent('第一章 开始');
    act(() => handle.current?.selectAll());
    rerender(<SourceEditor {...props} fontSize={20} lineHeight={2.1} columnWidth="60rem" />);
    expect(view.state.doc.toString()).toBe(value);
    expect(view.state.selection.main.to).toBe(value.length);
    expect(props.onChange).not.toHaveBeenCalled();
  });

  it('emphasizes log severity and table separators without changing the document', () => {
    const props = { readOnly: true, fontSize: 14, wrap: false, mode: 'plain' as const, onChange: vi.fn(), onSave: vi.fn() };
    const { container, rerender } = render(<SourceEditor {...props} value="2026-09-15 ERROR connection failed" presentation="log" />);
    expect(container.querySelector('.document-log-error')).toHaveTextContent('ERROR');
    rerender(<SourceEditor {...props} value={'name\tcount\nalpha\t2'} presentation="table" sourcePath="/report.TSV" />);
    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!;
    expect(view.state.doc.toString()).toBe('name\tcount\nalpha\t2');
    expect(container.querySelectorAll('.document-table-separator')).toHaveLength(2);
    expect(props.onChange).not.toHaveBeenCalled();
  });
});
