import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalArea } from './TerminalArea';
import type { Tab } from '../../types';

vi.mock('./TerminalStatusBar', () => ({ TerminalStatusBar: () => null }));
vi.mock('../MarkdownViewer/MarkdownViewer', () => ({
  default: ({ filePath }: { filePath: string }) => <textarea aria-label={filePath} />,
}));

describe('TerminalArea split dragging', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: vi.fn(),
    });
  });

  it('does not mount background local documents until first shown, then keeps their drafts', async () => {
    const tabs = ['one.md', 'two.md', 'three.md'].map(filePath => ({
      id: filePath, profileId: '', title: filePath, filePath, type: 'markdown' as const, state: 'connected',
    }));
    const props = { tabs, profiles: [], terminalHosts: { current: {} }, onActive: vi.fn(), onClose: vi.fn(),
      onReconnect: vi.fn(), onNewConnection: vi.fn(), language: 'en' };
    const view = render(<TerminalArea {...props} activeTab="one.md" />);
    const editor = await screen.findByLabelText('one.md');
    expect(screen.queryByLabelText('two.md')).toBeNull();
    fireEvent.change(editor, { target: { value: 'unsaved' } });
    view.rerender(<TerminalArea {...props} activeTab="two.md" />);
    await screen.findByLabelText('two.md');
    view.rerender(<TerminalArea {...props} activeTab="one.md" />);
    expect(screen.getByLabelText('one.md')).toHaveValue('unsaved');
    expect(screen.queryByLabelText('three.md')).toBeNull();
  });

  it('updates the grid live and commits split state only on pointer release', () => {
    const tabs = [
      { id: 'left', title: 'Left', state: 'connected' },
      { id: 'right', title: 'Right', state: 'connected' },
    ] as Tab[];
    const onSplitChange = vi.fn();
    const { container } = render(
      <TerminalArea
        tabs={tabs}
        activeTab="left"
        profiles={[]}
        terminalHosts={{ current: {} }}
        onActive={vi.fn()}
        onClose={vi.fn()}
        onReconnect={vi.fn()}
        onNewConnection={vi.fn()}
        language="en"
        splitPane={{ left: 'left', right: 'right', direction: 'horizontal', ratio: 0.5 }}
        onSplitChange={onSplitChange}
      />,
    );
    const stage = container.querySelector<HTMLElement>('.terminal-stage')!;
    stage.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 600,
      width: 1000, height: 600, toJSON: () => ({}),
    });
    const divider = container.querySelector<HTMLElement>('.split-divider')!;

    fireEvent.pointerDown(divider, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 700, clientY: 300 });
    expect(onSplitChange).not.toHaveBeenCalled();

    fireEvent.pointerUp(divider, { pointerId: 1, clientX: 700, clientY: 300 });
    expect(onSplitChange).toHaveBeenCalledTimes(1);
    expect(onSplitChange).toHaveBeenCalledWith(expect.objectContaining({ ratio: 0.7 }));
  });

  it('keeps four hosts visible, adjusts row ratios by keyboard, and shows an outside document', () => {
    const tabs = ['a', 'b', 'c', 'd'].map((id) => ({ id, profileId: id, title: id, state: 'connected' })) as Tab[];
    const change = vi.fn();
    const props = { tabs, activeTab: 'a', profiles: [], terminalHosts: { current: {} }, onActive: vi.fn(), onClose: vi.fn(), onReconnect: vi.fn(), onNewConnection: vi.fn(), language: 'en', splitPane: { left: 'a', right: 'b', bottom: ['c', 'd'] as [string, string], direction: 'grid' as const, ratio: 0.5, rowRatio: 0.5 }, onSplitChange: change };
    const view = render(<TerminalArea {...props} />);
    expect(view.container.querySelectorAll('.terminal-split-pane')).toHaveLength(4);
    fireEvent.keyDown(view.getByRole('separator', { name: 'Resize pane rows' }), { key: 'ArrowDown' });
    expect(change).toHaveBeenCalledWith(expect.objectContaining({ rowRatio: 0.55 }));
    const document = { id: 'doc', profileId: '', title: 'Notes', type: 'markdown' as const, state: 'connected' };
    view.rerender(<TerminalArea {...props} tabs={[...tabs, document]} activeTab="doc" />);
    expect(view.container.querySelector('[data-tab-id="doc"]')).not.toHaveClass('terminal-hidden');
    expect(view.container.querySelectorAll('.terminal-split-pane')).toHaveLength(0);
  });
});
