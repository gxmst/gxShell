import { act, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Drawer, Tab } from '../types';
import { useMarkdownTabs } from './useMarkdownTabs';

const appMocks = vi.hoisted(() => ({
  create: vi.fn(),
  listLocal: vi.fn(),
  listRemote: vi.fn(),
  restoreLocal: vi.fn(),
  openRemote: vi.fn(),
}));

vi.mock('../../wailsjs/go/app/App', () => ({
  CreateMarkdownFile: appMocks.create,
  ListRemoteTextFilesInDir: appMocks.listRemote,
  ListTextFilesInDir: appMocks.listLocal,
  OpenRecentTextFile: vi.fn(),
  OpenRemoteDocumentWindow: appMocks.openRemote,
  RestoreTextFiles: appMocks.restoreLocal,
  SelectTextFile: vi.fn(),
  SetOpenMarkdownFiles: vi.fn(),
}));

function useHarness() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTab, setActiveTab] = useState('');
  const documents = useMarkdownTabs({
    tabs,
    activeTab,
    profiles: [],
    language: 'en',
    setTabs,
    setActiveTab,
    setDrawer: vi.fn<(drawer: Drawer) => void>(),
    notify: vi.fn(),
  });
  return { activeTab, documents, tabs, setTabs };
}

describe('useMarkdownTabs sibling loading', () => {
  const originalPlatform = navigator.platform;

  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); },
    });
    appMocks.listLocal.mockReset().mockResolvedValue(['C:\\docs\\notes.txt']);
    appMocks.listRemote.mockReset().mockResolvedValue(['/srv/notes.txt']);
    appMocks.restoreLocal.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: originalPlatform });
    vi.unstubAllGlobals();
  });

  it('reopens the exact remote session first and only follows the same endpoint and instance', async () => {
    const { result } = renderHook(() => useHarness());
    const original = { id: 'on-a', profileId: 'db', title: 'db', state: 'connected', endpointId: 'a', runtimeId: 'profile:db', host: 'a.test', username: 'ops' };
    const other = { ...original, id: 'on-b', endpointId: 'b', host: 'b.test' };
    const anotherInstance = { ...original, id: 'another', runtimeId: 'profile:db:terminal:other' };
    act(() => result.current.setTabs([other, anotherInstance, original]));
    act(() => result.current.documents.rememberRemote('on-a', '/same.txt'));
    const recent = result.current.documents.recentMarkdown[0];
    expect(recent.host).toBe('ops@a.test');
    await result.current.documents.handleOpenRecentMarkdown(recent);
    expect(appMocks.openRemote).toHaveBeenCalledWith('on-a', '/same.txt');
    act(() => result.current.setTabs([other, anotherInstance]));
    await result.current.documents.handleOpenRecentMarkdown(recent);
    await result.current.documents.handleOpenRecentMarkdown({ ...recent, endpointId: undefined });
    expect(appMocks.openRemote).toHaveBeenCalledTimes(1);
    act(() => result.current.setTabs([other, { ...original, id: 'on-a-again' }]));
    await result.current.documents.handleOpenRecentMarkdown(recent);
    expect(appMocks.openRemote).toHaveBeenLastCalledWith('on-a-again', '/same.txt');
  });

  it('opens an empty new file for editing and a copy for reading, leaving the original open', async () => {
    const { result } = renderHook(() => useHarness());
    appMocks.create.mockResolvedValueOnce('').mockResolvedValueOnce('/docs/new.md').mockResolvedValueOnce('/docs/copy.md');
    await act(async () => result.current.documents.createMarkdown());
    expect(result.current.tabs).toHaveLength(0);
    await act(async () => result.current.documents.createMarkdown());
    expect(result.current.tabs[0]).toMatchObject({ filePath: '/docs/new.md', editOnOpen: true });
    await act(async () => result.current.documents.createMarkdown('changed', '/docs/new.md', 'UTF-16LE'));
    expect(appMocks.create).toHaveBeenLastCalledWith('changed', '/docs/new.md', 'UTF-16LE');
    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.tabs[1]).toMatchObject({ filePath: '/docs/copy.md', editOnOpen: false, id: result.current.activeTab });
    expect(appMocks.listLocal).toHaveBeenLastCalledWith('/docs/copy.md');
  });

  it('delivers a new heading request on every relative link click without duplicating tabs', async () => {
    const { result } = renderHook(() => useHarness());
    const target = { source: 'local' as const, path: '/docs/other.md', heading: '第二节' };
    act(() => result.current.documents.openMarkdownTarget(target));
    const first = result.current.tabs[0].documentMatch;
    expect(first).toEqual({ heading: '第二节' });
    act(() => result.current.documents.openMarkdownTarget(target));
    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.tabs[0].documentMatch).toEqual(first);
    expect(result.current.tabs[0].documentMatch).not.toBe(first);
  });

  it('opens a repeated native launch only once even in a single render batch', async () => {
    const { result } = renderHook(() => useHarness());
    await act(async () => {
      void result.current.documents.openMarkdownFile('/docs/one.md');
      void result.current.documents.openMarkdownFile('/docs/two.md');
      void result.current.documents.openMarkdownFile('/docs/one.md');
    });
    expect(result.current.tabs.map(tab => tab.filePath)).toEqual(['/docs/one.md', '/docs/two.md']);
    expect(result.current.activeTab).toBe(result.current.tabs[0].id);
  });

  it('lists a local directory once when opening a new document', async () => {
    const { result } = renderHook(() => useHarness());

    await act(async () => {
      await result.current.documents.openMarkdownFile('C:\\docs\\notes.txt');
    });

    await waitFor(() => expect(appMocks.listLocal).toHaveBeenCalledTimes(1));
    expect(appMocks.listLocal).toHaveBeenCalledWith('C:\\docs\\notes.txt');
  });

  it.each(['local', 'remote'])('keeps a newly opened %s document active after historical files restore', async (source) => {
    const oldPath = 'C:\\docs\\old.md';
    localStorage.setItem('gx:workspaceLocalFiles', JSON.stringify([oldPath]));
    localStorage.setItem('gx:workspaceActiveLocalFile', oldPath);
    let restore!: (paths: string[]) => void;
    appMocks.restoreLocal.mockReturnValue(new Promise<string[]>((resolve) => { restore = resolve; }));
    const { result } = renderHook(() => useHarness());

    await act(async () => {
      if (source === 'local') await result.current.documents.openMarkdownFile('C:\\docs\\new.md');
      else await result.current.documents.openRemoteMarkdownFile('session-1', '/srv/new.md');
    });
    const openedTab = result.current.activeTab;
    await act(async () => { restore([oldPath]); });

    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.tabs.find((tab) => tab.filePath === oldPath)).toBeDefined();
    expect(result.current.activeTab).toBe(openedTab);
  });

  it('selects the saved local document when no new document was opened', async () => {
    const paths = ['C:\\docs\\one.md', 'C:\\docs\\two.md'];
    localStorage.setItem('gx:workspaceLocalFiles', JSON.stringify(paths));
    localStorage.setItem('gx:workspaceActiveLocalFile', paths[1]);
    appMocks.restoreLocal.mockResolvedValue(paths);
    const { result } = renderHook(() => useHarness());

    await waitFor(() => expect(result.current.tabs).toHaveLength(2));
    expect(result.current.tabs.find((tab) => tab.id === result.current.activeTab)?.filePath).toBe(paths[1]);
  });

  it('lists a remote directory once when opening a new document', async () => {
    const { result } = renderHook(() => useHarness());

    await act(async () => {
      await result.current.documents.openRemoteMarkdownFile('session-1', '/srv/notes.txt');
    });

    await waitFor(() => expect(appMocks.listRemote).toHaveBeenCalledTimes(1));
    expect(appMocks.listRemote).toHaveBeenCalledWith('session-1', '/srv/notes.txt');
  });

  it('reuses a sibling listing and refreshes it on request', async () => {
    const { result } = renderHook(() => useHarness());
    await act(async () => { await result.current.documents.openMarkdownFile('/docs/first.md'); });
    await act(async () => { await result.current.documents.openMarkdownFile('/docs/second.md'); });
    expect(appMocks.listLocal).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.documents.refreshMarkdownSiblings(); });
    expect(appMocks.listLocal).toHaveBeenCalledTimes(2);
    expect(appMocks.listLocal).toHaveBeenLastCalledWith('/docs/second.md');
  });

  it('hides the previous server listing while the next server is still loading', async () => {
    let finish!: (files: string[]) => void;
    appMocks.listRemote.mockResolvedValueOnce(['/srv/server-a.txt']).mockImplementationOnce(() => new Promise<string[]>((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useHarness());
    await act(async () => { await result.current.documents.openRemoteMarkdownFile('server-a', '/srv/notes.txt'); });
    expect(result.current.documents.markdownSiblings).toEqual(['/srv/server-a.txt']);
    await act(async () => { await result.current.documents.openRemoteMarkdownFile('server-b', '/srv/notes.txt'); });
    expect(result.current.documents.markdownSiblings).toEqual([]);
    expect(result.current.documents.markdownSiblingsBusy).toBe(true);
    await act(async () => { finish(['/srv/server-b.txt']); });
    expect(result.current.documents.markdownSiblings).toEqual(['/srv/server-b.txt']);
    expect(result.current.documents.markdownSiblingsBusy).toBe(false);
  });

  it('ignores an older directory response after the active document changes', async () => {
    let resolveFirst!: (paths: string[]) => void;
    const first = new Promise<string[]>((resolve) => { resolveFirst = resolve; });
    appMocks.listRemote
      .mockReset()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce(['/second/current.pdf']);
    const { result } = renderHook(() => useHarness());

    await act(async () => {
      await result.current.documents.openRemoteMarkdownFile('session-1', '/first/old.pdf');
    });
    await waitFor(() => expect(appMocks.listRemote).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.documents.openRemoteMarkdownFile('session-1', '/second/current.pdf');
    });
    await waitFor(() => expect(result.current.documents.markdownSiblings).toEqual(['/second/current.pdf']));

    await act(async () => { resolveFirst(['/first/old.pdf']); });
    expect(result.current.documents.markdownSiblings).toEqual(['/second/current.pdf']);
  });

  it('deduplicates local Windows paths regardless of slash style or case', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' });
    const { result } = renderHook(() => useHarness());

    await act(async () => {
      await result.current.documents.openMarkdownFile('C:\\DOCS\\manual.PDF');
    });
    await act(async () => {
      await result.current.documents.openMarkdownFile('c:/docs/manual.pdf');
    });

    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.tabs[0].filePath).toBe('C:\\DOCS\\manual.PDF');
    expect(result.current.documents.recentMarkdown).toHaveLength(1);
  });

  it('keeps differently cased local paths distinct on case-sensitive platforms', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' });
    const { result } = renderHook(() => useHarness());

    await act(async () => {
      await result.current.documents.openMarkdownFile('/docs/A.txt');
      await result.current.documents.openMarkdownFile('/docs/a.txt');
    });

    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.documents.recentMarkdown).toHaveLength(2);
  });
});
