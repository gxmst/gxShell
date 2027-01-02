import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drainLaunchFiles, openLiveLaunch, preloadLaunch, takeLaunchRead } from './documentLaunch';

const bridge = vi.hoisted(() => ({
  get: vi.fn(), read: vi.fn(), draft: vi.fn(), off: vi.fn(), on: vi.fn(),
}));
vi.mock('../../wailsjs/go/app/App', () => ({
  GetStartupFile: bridge.get, ReadLocalFile: bridge.read, ReadMarkdownDraft: bridge.draft,
}));
vi.mock('../../wailsjs/runtime/runtime', () => ({ EventsOn: bridge.on }));

describe('launching documents while the workbench loads', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    bridge.get.mockResolvedValue('');
    bridge.on.mockReturnValue(bridge.off);
    bridge.read.mockResolvedValue({ content: 'loaded', version: 'v1' });
    bridge.draft.mockResolvedValue(null);
  });
  afterEach(() => vi.useRealTimers());

  it('opens queued files in order and claims the prefetched read only for its original path', async () => {
    const open = vi.fn();
    bridge.get.mockResolvedValueOnce('/first.md').mockResolvedValueOnce('/second.md');
    preloadLaunch();
    await drainLaunchFiles(open);
    expect(bridge.off).toHaveBeenCalledOnce();
    expect(bridge.get).toHaveBeenCalledTimes(3);
    expect(open.mock.calls).toEqual([['/first.md'], ['/second.md']]);
    expect(bridge.read.mock.calls).toEqual([['/first.md']]);
    expect(bridge.draft.mock.calls).toEqual([['/first.md']]);
    expect(takeLaunchRead('/second.md')).toBeNull();
    expect(await takeLaunchRead('/first.md')).toEqual([{ content: 'loaded', version: 'v1' }, null]);
    expect(takeLaunchRead('/first.md')).toBeNull();
  });

  it('buffers live opens between an empty startup result and React subscribing', async () => {
    const open = vi.fn();
    preloadLaunch();
    await vi.waitFor(() => expect(bridge.get).toHaveBeenCalledOnce());
    const [name, emit] = bridge.on.mock.calls[0];
    expect(name).toBe('file:open-external');
    emit('/one.md');
    emit('/two.md');
    await drainLaunchFiles(open);
    expect(open.mock.calls).toEqual([['/one.md'], ['/two.md']]);
    expect(bridge.get).toHaveBeenCalledOnce();
    expect(bridge.off).toHaveBeenCalledOnce();
    expect(bridge.read).not.toHaveBeenCalled();
  });

  it('keeps the latest live launch active through the native queue handoff', async () => {
    const open = vi.fn();
    bridge.get.mockResolvedValueOnce('/first.md').mockResolvedValueOnce('/second.md');
    preloadLaunch();
    bridge.on.mock.calls[0][1]('/early.md');
    const drained = drainLaunchFiles(open);
    openLiveLaunch('/latest.md', open);
    await drained;
    openLiveLaunch('/after.md', open);
    expect(open.mock.calls.flat()).toEqual(['/first.md', '/second.md', '/early.md', '/latest.md', '/after.md']);
  });

  it('retains a dequeued file for a normal load after an early bridge failure', async () => {
    const open = vi.fn();
    bridge.get.mockResolvedValueOnce('/first.md');
    bridge.draft.mockImplementationOnce(() => { throw new Error('bridge not ready'); });
    preloadLaunch();
    await drainLaunchFiles(open);
    expect(open).toHaveBeenCalledWith('/first.md');
    expect(await takeLaunchRead('/first.md')).toBeNull();
  });

  it('expires unclaimed prefetches when another tab wins focus', async () => {
    vi.useFakeTimers();
    bridge.get.mockResolvedValueOnce('/first.md').mockResolvedValueOnce('/second.txt');
    preloadLaunch();
    await drainLaunchFiles(vi.fn());
    await vi.advanceTimersByTimeAsync(3000);
    expect(takeLaunchRead('/first.md')).toBeNull();
  });
});
