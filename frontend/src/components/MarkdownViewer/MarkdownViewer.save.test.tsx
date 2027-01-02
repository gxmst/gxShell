import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentTestWorker } from '../../test/documentWorker';
import { memoryStorage } from '../../test/memoryStorage';
import { updateDocumentAppearance } from '../../utils/documentReadingState';
import { WorkspaceWindow } from '../NativeTerminal/WorkspaceWindow';
import MarkdownViewer from './MarkdownViewer';

const appMocks = vi.hoisted(() => ({
  events: new Map<string, (data?: unknown) => void>(),
  resolveSession: vi.fn(),
  closeWindow: vi.fn(async () => undefined),
  listRemoteBackups: vi.fn(async () => [{ name: 'notes.txt.bak.snap', path: '/notes.txt.bak.snap', size: 19 }]),
  readRemoteBackup: vi.fn(),
  restoreRemoteBackup: vi.fn(),
  readLocalFile: vi.fn(),
  readDraft: vi.fn(),
  saveDraft: vi.fn(),
  readRemoteDraft: vi.fn(),
  saveRemoteDraft: vi.fn(),
  deleteRemoteDraft: vi.fn(),
  deleteDraft: vi.fn(),
  checkVersion: vi.fn(),
  readLocalPdf: vi.fn(),
  readLocalResource: vi.fn(),
  readRemoteFile: vi.fn(),
  readRemoteResource: vi.fn(),
  resolveLocalLink: vi.fn(),
  resolveRemoteLink: vi.fn(),
  writeLocalFile: vi.fn(),
  recreate: vi.fn(),
  writeRemoteFile: vi.fn(),
  // The version every loaded document reports, and the envelope the write
  // adapter returns. A test that exercises the conflict dialog swaps
  // saveResult for a conflict envelope.
  documentVersion: 'v1',
  saveResult: { saved: true, conflict: false, version: 'v2' },
}));

vi.mock('../../../wailsjs/runtime/runtime', () => ({
  EventsOn: (name: string, handle: (data?: unknown) => void) => {
    appMocks.events.set(name, handle);
    return () => appMocks.events.delete(name);
  },
  BrowserOpenURL: vi.fn(),
}));

// The viewer loads a document together with the version it has to send back
// when saving. These tests are about the text, so the adapter fills the version
// in and the mocks keep their plain-string contract; the write mocks still see
// the version so the assertions can check it is the one that was loaded.
vi.mock('../../../wailsjs/go/app/App', () => ({
  ReadMarkdownDraft: appMocks.readDraft,
  RecreateMarkdownFile: appMocks.recreate,
  CheckLocalFileVersion: appMocks.checkVersion,
  SaveMarkdownDraft: appMocks.saveDraft,
  DeleteMarkdownDraft: appMocks.deleteDraft,
  ReadRemoteMarkdownDraft: appMocks.readRemoteDraft,
  SaveRemoteMarkdownDraft: appMocks.saveRemoteDraft,
  DeleteRemoteMarkdownDraft: appMocks.deleteRemoteDraft,
  GetSettings: async () => ({ language: 'en' }),
  RegisterConnectionWindow: async () => undefined,
  RevealWindow: async () => undefined,
  CloseConnectionWindow: appMocks.closeWindow,
  ResolveRemoteDocumentSession: appMocks.resolveSession,
  ListRemoteBackups: appMocks.listRemoteBackups,
  ReadRemoteBackup: appMocks.readRemoteBackup,
  RestoreRemoteBackup: appMocks.restoreRemoteBackup,
  ReadLocalFile: async (path: string) => ({ content: await appMocks.readLocalFile(path), version: appMocks.documentVersion }),
  ReadLocalPDFBase64: appMocks.readLocalPdf,
  ReadLocalMarkdownResourceDataURL: appMocks.readLocalResource,
  ReadRemoteTextFile: async (sessionId: string, path: string) => ({ content: await appMocks.readRemoteFile(sessionId, path), version: appMocks.documentVersion }),
  ReadRemoteMarkdownResourceDataURL: appMocks.readRemoteResource,
  ResolveLocalMarkdownLink: appMocks.resolveLocalLink,
  ResolveRemoteMarkdownLink: appMocks.resolveRemoteLink,
  WriteLocalFile: async (path: string, content: string, version: string) => {
    await appMocks.writeLocalFile(path, content, version);
    return { ...appMocks.saveResult };
  },
  WriteRemoteTextFile: async (sessionId: string, path: string, content: string, version: string) => {
    await appMocks.writeRemoteFile(sessionId, path, content, version);
    return { ...appMocks.saveResult };
  },
}));

vi.mock('./SourceEditor', () => ({
  default: ({ value, onChange, readOnly, ariaLabel }: { value: string; onChange: (value: string) => void; readOnly?: boolean; ariaLabel?: string }) => (
    <div className="source-editor">
      <div className="cm-editor">
        <textarea
          aria-label={ariaLabel || 'Source editor'}
          readOnly={readOnly}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    </div>
  ),
}));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('MarkdownViewer saving', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    DocumentTestWorker.instances = [];
    appMocks.events.clear();
    appMocks.resolveSession.mockReset();
    appMocks.closeWindow.mockClear();
    appMocks.listRemoteBackups.mockClear();
    appMocks.readRemoteBackup.mockResolvedValue({ content: 'old snapshot', version: 'snapshot-version' });
    appMocks.restoreRemoteBackup.mockReset();
    appMocks.readLocalFile.mockReset().mockResolvedValue('original\n');
    vi.stubGlobal('localStorage', memoryStorage());
    appMocks.readDraft.mockReset().mockResolvedValue(null);
    appMocks.readRemoteDraft.mockReset().mockResolvedValue(null);
    appMocks.saveRemoteDraft.mockReset().mockResolvedValue(undefined);
    appMocks.deleteRemoteDraft.mockReset().mockResolvedValue(undefined);
    appMocks.saveDraft.mockReset().mockResolvedValue(undefined);
    appMocks.deleteDraft.mockReset().mockResolvedValue(undefined);
    appMocks.checkVersion.mockReset().mockResolvedValue(false);
    appMocks.documentVersion = 'v1';
    appMocks.writeLocalFile.mockReset();
    appMocks.recreate.mockReset();
    appMocks.readRemoteFile.mockReset();
    appMocks.writeRemoteFile.mockReset();
    // A test that exercises the conflict dialog swaps this envelope; reset it
    // so the swap cannot leak into the next test.
    appMocks.saveResult = { saved: true, conflict: false, version: 'v2' };
  });

  it('saves successive local Markdown versions in place and leaves editing on Escape', async () => {
    const copy = vi.fn();
    appMocks.readLocalFile.mockResolvedValue('original\r\n');
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} onSaveCopy={copy} />);
    fireEvent.doubleClick(await screen.findByText('original', {}, { timeout: 5000 }));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.change(editor, { target: { value: 'first\n' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true, shiftKey: true });
    expect(copy).toHaveBeenCalledWith('first\r\n', '/note.md', 'UTF-8');
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(appMocks.deleteDraft).toHaveBeenCalledOnce());
    expect(appMocks.writeLocalFile).toHaveBeenCalledWith('/note.md', 'first\r\n', 'v1');
    expect(screen.getByLabelText('Source editor')).toBe(editor);
    fireEvent.change(editor, { target: { value: 'second\n' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(appMocks.deleteDraft).toHaveBeenCalledTimes(2));
    expect(appMocks.writeLocalFile).toHaveBeenLastCalledWith('/note.md', 'second\r\n', 'v2');
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(screen.queryByLabelText('Source editor')).toBeNull();
    await screen.findByText('second');
  });

  it('keeps the UTF-8 signature and CRLF on copy, recovery and saving from reading mode', async () => {
    const copy = vi.fn();
    appMocks.readLocalFile.mockResolvedValue('\ufeff# 原文\r\n');
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} onSaveCopy={copy} />);
    await screen.findByText('UTF-8 BOM');
    fireEvent.click(screen.getByRole('button', { name: 'Write' }));
    const editor = await screen.findByLabelText('Source editor');
    expect(editor).toHaveValue('# 原文\n');
    fireEvent.change(editor, { target: { value: '修改\n' } });
    fireEvent.blur(window);
    await waitFor(() => expect(appMocks.saveDraft).toHaveBeenCalledWith('/note.md', '\ufeff修改\r\n', 'v1'));
    fireEvent.click(screen.getByRole('button', { name: 'Read' }));
    await screen.findByText('Reading unsaved draft');
    fireEvent.keyDown(window, { key: 's', ctrlKey: true, shiftKey: true });
    expect(copy).toHaveBeenCalledWith('\ufeff修改\r\n', '/note.md', 'UTF-8 BOM');
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(appMocks.deleteDraft).toHaveBeenCalledOnce());
    expect(appMocks.writeLocalFile).toHaveBeenCalledWith('/note.md', '\ufeff修改\r\n', 'v1');
    expect(screen.queryByText('Reading unsaved draft')).toBeNull();
    expect(screen.queryByLabelText('Source editor')).toBeNull();
    expect(screen.getByText('修改')).toBeVisible();
  });

  it('defers idle save and draft writes during composition and stops after a rejected write', async () => {
    localStorage.setItem('gx:documentAppearance', JSON.stringify({ autoSave: 'idle' }));
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} />);
    fireEvent.doubleClick(await screen.findByText('original'));
    const editor = await screen.findByLabelText('Source editor');
    vi.useFakeTimers();
    fireEvent.compositionStart(editor);
    fireEvent.change(editor, { target: { value: '拼音' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
    expect(appMocks.saveDraft).not.toHaveBeenCalled();
    fireEvent.compositionEnd(editor);
    appMocks.saveResult = { saved: false, conflict: false, version: '' };
    await act(async () => vi.advanceTimersByTimeAsync(1499));
    expect(appMocks.saveDraft).toHaveBeenCalledWith('/note.md', '拼音', 'v1');
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(appMocks.writeLocalFile).toHaveBeenCalledOnce();
    expect(appMocks.deleteDraft).not.toHaveBeenCalled();
    expect(screen.getByText('Unsaved')).toBeVisible();
    appMocks.saveResult = { saved: true, conflict: false, version: 'v2' };
    fireEvent.change(editor, { target: { value: '新文字' } });
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(appMocks.writeLocalFile).toHaveBeenLastCalledWith('/note.md', '新文字', 'v1');
    expect(appMocks.deleteDraft).toHaveBeenCalledOnce();
  });

  it.each(['idle', 'blur'] as const)('leaves an inactive manual draft alone when another tab enables %s saving', async mode => {
    const props = { filePath: '/original.md', onClose: vi.fn() };
    const { rerender } = render(<MarkdownViewer active {...props} />);
    fireEvent.doubleClick(await screen.findByText('original'));
    const editor = await screen.findByLabelText('Source editor');
    vi.useFakeTimers();
    fireEvent.change(editor, { target: { value: 'for my copy' } });
    rerender(<MarkdownViewer active={false} {...props} />);
    act(() => updateDocumentAppearance({ autoSave: mode }));
    fireEvent.blur(window);
    await act(async () => vi.advanceTimersByTimeAsync(1600));
    rerender(<MarkdownViewer active {...props} />);
    fireEvent.blur(window);
    await act(async () => vi.advanceTimersByTimeAsync(1600));
    expect(appMocks.saveDraft).toHaveBeenCalledWith('/original.md', 'for my copy', 'v1');
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
    expect(appMocks.deleteDraft).not.toHaveBeenCalled();

    fireEvent.change(editor, { target: { value: 'for the original' } });
    fireEvent.blur(window);
    await act(async () => vi.advanceTimersByTimeAsync(1600));
    expect(appMocks.writeLocalFile).toHaveBeenCalledOnce();
    expect(appMocks.writeLocalFile).toHaveBeenCalledWith('/original.md', 'for the original', 'v1');
  });

  it('preserves an undo made during save and writes it on a pending tab blur against the new version', async () => {
    localStorage.setItem('gx:documentAppearance', JSON.stringify({ autoSave: 'blur' }));
    const write = deferred<void>();
    appMocks.writeLocalFile.mockReturnValueOnce(write.promise);
    const props = { filePath: '/note.md', onClose: vi.fn() };
    const { rerender } = render(<MarkdownViewer active {...props} />);
    fireEvent.doubleClick(await screen.findByText('original'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.change(editor, { target: { value: 'first\n' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(appMocks.writeLocalFile).toHaveBeenCalledWith('/note.md', 'first\n', 'v1'));
    fireEvent.change(editor, { target: { value: 'original\n' } });
    rerender(<MarkdownViewer active={false} {...props} />);
    expect(appMocks.deleteDraft).not.toHaveBeenCalled();
    await act(async () => write.resolve());
    await waitFor(() => expect(appMocks.writeLocalFile).toHaveBeenCalledTimes(2));
    expect(appMocks.writeLocalFile).toHaveBeenLastCalledWith('/note.md', 'original\n', 'v2');
    expect(appMocks.deleteDraft).toHaveBeenCalledOnce();
  });

  it('holds automatic writes for recovered or externally changed documents', async () => {
    localStorage.setItem('gx:documentAppearance', JSON.stringify({ autoSave: 'blur' }));
    appMocks.readDraft.mockResolvedValue({ content: 'draft', version: 'v1' });
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText('Recover draft'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.blur(window);
    await waitFor(() => expect(appMocks.saveDraft).toHaveBeenCalledWith('/note.md', 'draft', 'v1'));
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(appMocks.deleteDraft).toHaveBeenCalledOnce());
    fireEvent.change(editor, { target: { value: 'next' } });
    appMocks.checkVersion.mockResolvedValue(true);
    fireEvent.focus(window);
    await screen.findByText('Review changes');
    fireEvent.blur(window);
    await waitFor(() => expect(appMocks.saveDraft).toHaveBeenCalledWith('/note.md', 'next', 'v2'));
    expect(appMocks.writeLocalFile).toHaveBeenCalledOnce();
  });

  it('renders saved edits only when visible and reuses a matching split preview on Escape', async () => {
    const build = vi.spyOn(await import('./markdownRenderer'), 'buildMarkdown');
    try {
      render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} />);
      fireEvent.doubleClick(await screen.findByText('original'));
      const editor = await screen.findByLabelText('Source editor');
      fireEvent.change(editor, { target: { value: 'updated' } });
      fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
      await waitFor(() => expect(appMocks.deleteDraft).toHaveBeenCalledOnce());
      expect(build).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByTitle('Split preview'));
      await screen.findByText('updated', { selector: 'p' });
      expect(build).toHaveBeenCalledTimes(2);
      fireEvent.keyDown(editor, { key: 'Escape' });
      expect(screen.queryByLabelText('Source editor')).toBeNull();
      expect(screen.getByText('updated', { selector: 'p' })).toBeInTheDocument();
      await act(async () => Promise.resolve());
      expect(build).toHaveBeenCalledTimes(2);
    } finally {
      build.mockRestore();
    }
  });

  it('retains the recovery version when a different file is already on disk', async () => {
    appMocks.readDraft.mockResolvedValue({ content: 'recovered\r\n', version: 'older' });
    appMocks.saveResult = { saved: false, conflict: true, version: 'v1' };
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText('Recover draft'));
    const editor = await screen.findByLabelText('Source editor');
    expect(editor).toHaveValue('recovered\n');
    expect(screen.getByText('Review changes')).toBeInTheDocument();
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    const reload = await screen.findByRole('button', { name: 'Use the version on disk' });
    expect(appMocks.writeLocalFile).toHaveBeenCalledWith('/note.md', 'recovered\r\n', 'older');
    expect(appMocks.deleteDraft).not.toHaveBeenCalled();
    fireEvent.click(reload);
    await waitFor(() => expect(editor).toHaveValue('original\n'));
    await waitFor(() => expect(appMocks.deleteDraft).toHaveBeenCalledWith('/note.md'));
  });

  it('stops using the older recovery version after undoing back to the loaded document', async () => {
    appMocks.readDraft.mockResolvedValue({ content: 'unsaved\n', version: 'before' });
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText('Recover draft'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.blur(window);
    await waitFor(() => expect(appMocks.saveDraft).toHaveBeenCalledWith('/note.md', 'unsaved\n', 'before'));
    fireEvent.change(editor, { target: { value: 'original\n' } });
    await waitFor(() => expect(appMocks.deleteDraft).toHaveBeenCalledWith('/note.md'));
    fireEvent.focus(window);
    expect(appMocks.checkVersion).toHaveBeenLastCalledWith('/note.md', 'v1');
    fireEvent.change(editor, { target: { value: 'new edit\n' } });
    expect(screen.queryByText('Review changes')).toBeNull();
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(appMocks.writeLocalFile).toHaveBeenCalledWith('/note.md', 'new edit\n', 'v1'));
  });

  it('clears a recovery record when its exact contents are already on disk', async () => {
    appMocks.readDraft.mockResolvedValue({ content: 'original\n', version: 'before' });
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} />);
    await screen.findByText('original');
    expect(screen.queryByText('Recover draft')).toBeNull();
    expect(appMocks.deleteDraft).toHaveBeenCalledWith('/note.md');
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
  });

  it('reloads clean documents but protects typing that races an external update', async () => {
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} />);
    await screen.findByText('original');
    appMocks.checkVersion.mockResolvedValue(true);
    appMocks.documentVersion = 'v2';
    appMocks.readLocalFile.mockResolvedValue('external');
    fireEvent.focus(window);
    fireEvent.doubleClick(await screen.findByText('external'));
    const editor = await screen.findByLabelText('Source editor');
    const read = deferred<string>();
    appMocks.readLocalFile.mockReturnValueOnce(read.promise);
    fireEvent.focus(window);
    await waitFor(() => expect(appMocks.readLocalFile).toHaveBeenCalledTimes(3));
    fireEvent.change(editor, { target: { value: 'mine' } });
    await act(async () => read.resolve('newer'));
    expect(editor).toHaveValue('mine');
    expect(screen.getByText('Review changes')).toBeInTheDocument();
    fireEvent.blur(window);
    await waitFor(() => expect(appMocks.saveDraft).toHaveBeenCalledWith('/note.md', 'mine', 'v2'));
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
  });

  it('compares against the latest disk text and asks again if it changes during review', async () => {
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} />);
    fireEvent.doubleClick(await screen.findByText('original'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.change(editor, { target: { value: 'my draft\n' } });
    appMocks.documentVersion = 'v2';
    appMocks.readLocalFile.mockResolvedValue('first external edit\r\n');
    appMocks.checkVersion.mockResolvedValue(true);
    fireEvent.focus(window);
    fireEvent.click(await screen.findByText('Review changes'));
    const diff = await screen.findByRole('region', { name: 'File changed on disk' });
    expect(within(diff).getByText('first external edit')).toBeInTheDocument();
    expect(within(diff).getByText('my draft')).toBeInTheDocument();
    expect(screen.getByText('CRLF → LF')).toBeInTheDocument();
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();

    appMocks.documentVersion = 'v3';
    appMocks.readLocalFile.mockResolvedValue('second external edit\n');
    fireEvent.click(screen.getByRole('button', { name: 'Use the version on disk' }));
    await screen.findByText('second external edit');
    expect(editor).toHaveValue('my draft\n');
    expect(appMocks.deleteDraft).not.toHaveBeenCalled();

    appMocks.documentVersion = 'v4';
    appMocks.readLocalFile.mockResolvedValue('third external edit\n');
    appMocks.saveResult = { saved: false, conflict: true, version: 'v4' };
    fireEvent.click(screen.getByRole('button', { name: 'Overwrite with mine' }));
    await screen.findByText('third external edit');
    expect(appMocks.writeLocalFile).toHaveBeenLastCalledWith('/note.md', 'my draft\n', 'v3');
    expect(appMocks.deleteDraft).not.toHaveBeenCalled();
    appMocks.saveResult = { saved: true, conflict: false, version: 'v5' };
    fireEvent.click(screen.getByRole('button', { name: 'Overwrite with mine' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(appMocks.writeLocalFile).toHaveBeenLastCalledWith('/note.md', 'my draft\n', 'v4');
    expect(editor).toHaveValue('my draft\n');
  });

  it('only recreates missing Markdown after confirmation and compares a file that reappeared', async () => {
    appMocks.readLocalFile.mockResolvedValueOnce('\ufefforiginal\r\n').mockRejectedValueOnce(new Error('missing'))
      .mockResolvedValueOnce('new file\n');
    appMocks.saveResult = { saved: false, conflict: true, version: '' };
    appMocks.recreate.mockResolvedValueOnce({ saved: false, conflict: true, version: 'v2' });
    render(<MarkdownViewer active filePath="/notes.md" onClose={vi.fn()} />);
    fireEvent.doubleClick(await screen.findByText('original'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.change(editor, { target: { value: 'my draft\n' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'Original file is missing' });
    expect(within(dialog).queryByRole('button', { name: 'Use the version on disk' })).toBeNull();
    expect(appMocks.recreate).not.toHaveBeenCalled();
    appMocks.documentVersion = 'v2';
    fireEvent.click(within(dialog).getByRole('button', { name: 'Recreate file' }));
    const comparison = await screen.findByRole('dialog', { name: 'File changed on disk' });
    expect(appMocks.recreate).toHaveBeenCalledWith('/notes.md', '\ufeffmy draft\r\n', 'UTF-8 BOM');
    expect(appMocks.writeLocalFile).toHaveBeenCalledTimes(1);
    expect(comparison).toHaveTextContent('new file');
    expect(editor).toHaveValue('my draft\n');
    appMocks.saveResult = { saved: true, conflict: false, version: 'v3' };
    fireEvent.click(within(comparison).getByRole('button', { name: 'Overwrite with mine' }));
    await waitFor(() => expect(appMocks.writeLocalFile).toHaveBeenLastCalledWith('/notes.md', 'my draft\r\n', 'v2'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('UTF-8')).toBeInTheDocument();
  });

  it('keeps recovery records separate when the same viewer changes documents mid-edit', async () => {
    const props = { active: true, onClose: vi.fn() };
    const { rerender } = render(<MarkdownViewer {...props} filePath="/first.md" />);
    fireEvent.doubleClick(await screen.findByText('original'));
    fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: 'first draft' } });
    appMocks.readDraft.mockResolvedValue({ content: 'second draft', version: 'v1' });
    rerender(<MarkdownViewer {...props} filePath="/second.md" />);
    fireEvent.click(await screen.findByText('Recover draft'));
    expect(await screen.findByLabelText('Source editor')).toHaveValue('second draft');
    expect(appMocks.deleteDraft).not.toHaveBeenCalled();
    expect(appMocks.saveDraft).toHaveBeenCalledWith('/first.md', 'first draft', 'v1');
  });

  it('serializes draft cleanup after an in-flight write, including on explicit discard', async () => {
    const savingDraft = deferred<void>();
    appMocks.saveDraft.mockReturnValueOnce(savingDraft.promise);
    const dirty = vi.fn();
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} onDirtyChange={dirty} />);
    fireEvent.doubleClick(await screen.findByText('original'));
    fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: 'unsaved' } });
    fireEvent.blur(window);
    await waitFor(() => expect(appMocks.saveDraft).toHaveBeenCalledOnce());
    const cleanup = dirty.mock.calls.at(-1)?.[2]();
    expect(appMocks.deleteDraft).not.toHaveBeenCalled();
    savingDraft.resolve();
    await cleanup;
    expect(appMocks.deleteDraft).toHaveBeenCalledWith('/note.md');
  });

  it('exposes only unsaved drafts for comparison and releases the text on undo and close', async () => {
    const onDraftChange = vi.fn();
    const { unmount } = render(<MarkdownViewer active filePath="/notes.txt" onClose={vi.fn()} onDraftChange={onDraftChange} />);
    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    const editor = await screen.findByLabelText('Source editor');
    expect(onDraftChange).not.toHaveBeenCalled();
    fireEvent.change(editor, { target: { value: '' } });
    expect(onDraftChange).toHaveBeenLastCalledWith('', 'lf');
    fireEvent.change(editor, { target: { value: 'original\n' } });
    expect(onDraftChange).toHaveBeenLastCalledWith(null, 'lf');
    fireEvent.change(editor, { target: { value: 'unsaved' } });
    expect(onDraftChange).toHaveBeenLastCalledWith('unsaved', 'lf');
    unmount();
    expect(onDraftChange).toHaveBeenLastCalledWith(null, 'lf');
  });

  it('recovers standalone Markdown through reconnect, then saves the current draft from reading mode', async () => {
    const document = { sessionId: 'old', path: '/same.md', profileId: 'profile' };
    appMocks.readRemoteFile.mockResolvedValue('original\n');
    appMocks.resolveSession.mockResolvedValue('old');
    const first = render(<WorkspaceWindow document={document} />);
    fireEvent.doubleClick(await screen.findByText('original'));
    const original = await screen.findByLabelText('Source editor');
    fireEvent.change(original, { target: { value: 'draft\n' } });
    appMocks.resolveSession.mockResolvedValue('');
    fireEvent.blur(window);
    await waitFor(() => expect(appMocks.saveRemoteDraft).toHaveBeenCalledWith('draft\n', 'v1'));
    fireEvent.keyDown(original, { key: 's', ctrlKey: true });
    await screen.findByText(/Reconnect the original terminal/);
    expect(appMocks.deleteRemoteDraft).not.toHaveBeenCalled();
    first.unmount();

    appMocks.resolveSession.mockResolvedValue('old');
    appMocks.readRemoteDraft.mockResolvedValue({ content: 'draft\n', version: 'v1' });
    appMocks.documentVersion = 'v2';
    appMocks.readRemoteFile.mockResolvedValue('updated on server\n');
    render(<WorkspaceWindow document={document} />);
    fireEvent.click(await screen.findByText('Recover draft'));
    const editor = await screen.findByLabelText('Source editor');
    expect(editor).toHaveValue('draft\n');
    appMocks.resolveSession.mockResolvedValue('new');
    await act(async () => appMocks.events.get('terminal:connected')?.({ profileId: 'profile', id: 'new' }));
    fireEvent.click(screen.getByText('Review changes'));
    const conflict = await screen.findByRole('dialog', { name: 'File changed on disk' });
    expect(appMocks.readRemoteFile).toHaveBeenLastCalledWith('new', '/same.md');
    expect(await within(conflict).findByText('updated on server')).toBeVisible();
    appMocks.saveResult = { saved: true, conflict: false, version: 'v3' };
    fireEvent.click(within(conflict).getByRole('button', { name: /Overwrite/ }));
    await waitFor(() => expect(appMocks.deleteRemoteDraft).toHaveBeenCalledOnce());
    expect(appMocks.writeRemoteFile).toHaveBeenCalledWith('new', '/same.md', 'draft\n', 'v2');
    expect(screen.getByLabelText('Source editor')).toBe(editor);
    fireEvent.change(editor, { target: { value: 'again\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Read' }));
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(appMocks.deleteRemoteDraft).toHaveBeenCalledTimes(2));
    expect(appMocks.writeRemoteFile).toHaveBeenLastCalledWith('new', '/same.md', 'again\n', 'v3');
    expect(appMocks.saveDraft).not.toHaveBeenCalled();
  });

  it('keeps a standalone draft across a disconnect and checks the loaded version on each replacement', async () => {
    appMocks.readRemoteFile.mockResolvedValue('original');
    appMocks.resolveSession.mockResolvedValue('old');
    render(<WorkspaceWindow document={{ sessionId: 'old', path: '/same.txt', profileId: 'profile' }} />);
    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.change(editor, { target: { value: 'draft' } });

    // A connected sibling is ineligible. Closing with Save must leave the
    // detached editor open so the original terminal can reconnect later.
    appMocks.resolveSession.mockResolvedValue('');
    await act(async () => appMocks.events.get('terminal:connected')?.({ profileId: 'profile', id: 'sibling' }));
    act(() => appMocks.events.get('connection:close-requested')?.());
    const saveDialog = await screen.findByRole('dialog', { name: 'Save changes?' });
    fireEvent.click(within(saveDialog).getByRole('button', { name: 'Save' }));
    await screen.findByText(/Reconnect the original terminal/);
    expect(appMocks.writeRemoteFile).not.toHaveBeenCalled();
    expect(appMocks.closeWindow).not.toHaveBeenCalled();
    expect(editor).toHaveValue('draft');

    appMocks.resolveSession.mockResolvedValue('new');
    await act(async () => appMocks.events.get('terminal:connected')?.({ profileId: 'profile', id: 'new' }));
    expect(appMocks.readRemoteFile).toHaveBeenCalledTimes(1);
    appMocks.saveResult = { saved: false, conflict: true, version: 'disk-v2' };
    fireEvent.click(screen.getByTitle('Save (Ctrl+S)'));
    const conflict = await screen.findByRole('dialog', { name: 'File changed on disk' });
    expect(appMocks.writeRemoteFile).toHaveBeenCalledWith('new', '/same.txt', 'draft', 'v1');
    expect(editor).toHaveValue('draft');

    // Even when the reconnect event was missed, a deliberate conflict retry
    // must resolve the original window's latest transport and compare again.
    appMocks.resolveSession.mockResolvedValue('latest');
    appMocks.saveResult = { saved: true, conflict: false, version: 'disk-v3' };
    fireEvent.click(within(conflict).getByRole('button', { name: 'Overwrite with mine' }));
    await waitFor(() => expect(appMocks.writeRemoteFile).toHaveBeenLastCalledWith('latest', '/same.txt', 'draft', 'disk-v2'));
    expect(appMocks.resolveSession).toHaveBeenLastCalledWith('/same.txt');
    expect(appMocks.writeRemoteFile).toHaveBeenCalledTimes(2);
  });

  it('keeps a standalone save valid when a sibling connects during session lookup', async () => {
    const lookup = deferred<string>();
    appMocks.readRemoteFile.mockResolvedValue('original');
    appMocks.resolveSession.mockResolvedValue('original-id');
    render(<WorkspaceWindow document={{ sessionId: 'original-id', path: '/notes.txt', profileId: 'profile' }} />);
    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: 'draft' } });
    appMocks.resolveSession.mockClear().mockReturnValueOnce(lookup.promise);
    fireEvent.click(screen.getByTitle('Save (Ctrl+S)'));
    await waitFor(() => expect(appMocks.resolveSession).toHaveBeenCalledOnce());
    await act(async () => appMocks.events.get('terminal:connected')?.({ profileId: 'profile', id: 'sibling' }));
    await act(async () => lookup.resolve('original-id'));
    expect(appMocks.writeRemoteFile).toHaveBeenCalledWith('original-id', '/notes.txt', 'draft', 'v1');
    expect(screen.queryByText(/Reconnect the original terminal/)).toBeNull();
  });

  it('keeps a disconnected draft and reloads a conflict through a missed reconnect', async () => {
    appMocks.readRemoteFile.mockResolvedValue('original');
    appMocks.resolveSession.mockResolvedValue('old');
    appMocks.saveResult = { saved: false, conflict: true, version: 'changed' };
    render(<WorkspaceWindow document={{ sessionId: 'old', path: '/notes.txt', profileId: 'profile' }} />);
    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: 'draft' } });
    fireEvent.click(screen.getByTitle('Save (Ctrl+S)'));
    const reload = await screen.findByRole('button', { name: 'Use the version on disk' });
    appMocks.resolveSession.mockResolvedValue('');
    fireEvent.click(reload);
    await screen.findByText(/Reconnect the original terminal/);
    expect(screen.getByLabelText('Source editor')).toHaveValue('draft');
    expect(appMocks.readRemoteFile).toHaveBeenCalledOnce();

    appMocks.resolveSession.mockResolvedValue('new');
    fireEvent.click(screen.getByTitle('Save (Ctrl+S)'));
    const retry = await screen.findByRole('button', { name: 'Use the version on disk' });
    appMocks.resolveSession.mockResolvedValue('latest');
    appMocks.readRemoteFile.mockResolvedValue('on disk');
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByLabelText('Source editor')).toHaveValue('on disk'));
    expect(appMocks.readRemoteFile).toHaveBeenLastCalledWith('latest', '/notes.txt');
  });

  it('resolves each standalone backup action and retains both versions across missed reconnects', async () => {
    appMocks.readRemoteFile.mockResolvedValue('original');
    appMocks.resolveSession.mockResolvedValue('old');
    appMocks.restoreRemoteBackup.mockResolvedValue({ content: 'restored', version: 'v2' });
    render(<WorkspaceWindow document={{ sessionId: 'old', path: '/notes.txt', profileId: 'profile' }} />);
    await screen.findByText('original');
    appMocks.resolveSession.mockResolvedValue('list');
    fireEvent.click(screen.getByRole('button', { name: 'Remote backups' }));
    const backup = await screen.findByRole('menuitem');
    expect(appMocks.listRemoteBackups).toHaveBeenCalledWith('list', '/notes.txt');
    appMocks.resolveSession.mockResolvedValue('preview');
    fireEvent.click(backup);
    const restore = await screen.findByRole('button', { name: 'Restore this backup' });
    expect(appMocks.readRemoteBackup).toHaveBeenCalledWith('preview', '/notes.txt', '/notes.txt.bak.snap');
    appMocks.resolveSession.mockResolvedValue('restore');
    fireEvent.click(restore);
    await screen.findByText('restored');
    expect(appMocks.restoreRemoteBackup).toHaveBeenCalledWith('restore', '/notes.txt', '/notes.txt.bak.snap', 'v1', 'snapshot-version');
  });

  it('keeps a standalone window open when the draft is undone during a pending save', async () => {
    const firstWrite = deferred<void>();
    appMocks.readRemoteFile.mockResolvedValue('original');
    appMocks.resolveSession.mockResolvedValue('current');
    appMocks.writeRemoteFile.mockReturnValueOnce(firstWrite.promise);
    render(<WorkspaceWindow document={{ sessionId: 'current', path: '/notes.txt', profileId: 'profile' }} />);
    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.change(editor, { target: { value: 'first draft' } });
    fireEvent.click(screen.getByTitle('Save (Ctrl+S)'));
    await waitFor(() => expect(appMocks.writeRemoteFile).toHaveBeenCalledTimes(1));
    fireEvent.change(editor, { target: { value: 'original' } });
    act(() => appMocks.events.get('connection:close-requested')?.());
    const dialog = await screen.findByRole('dialog', { name: 'Save changes?' });
    expect(appMocks.closeWindow).not.toHaveBeenCalled();
    await act(async () => firstWrite.resolve());
    expect(editor).toHaveValue('original');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(appMocks.closeWindow).toHaveBeenCalledTimes(1));
    expect(appMocks.writeRemoteFile).toHaveBeenLastCalledWith('current', '/notes.txt', 'original', 'v2');
  });

  it('allows restoring a CRLF backup when only the line endings differ', async () => {
    appMocks.readRemoteFile.mockResolvedValue('original\n');
    appMocks.readRemoteBackup.mockResolvedValue({ content: 'original\r\n', version: 'crlf' });
    appMocks.restoreRemoteBackup.mockResolvedValue({ content: 'original\r\n', version: 'v2' });
    render(<MarkdownViewer active source="remote" sessionId="current" remotePath="/notes.txt" onClose={vi.fn()} />);
    await screen.findByText('original');
    fireEvent.click(screen.getByRole('button', { name: 'Remote backups' }));
    fireEvent.click(await screen.findByRole('menuitem'));
    const restore = await screen.findByRole('button', { name: 'Restore this backup' });
    expect(restore).toBeEnabled();
    fireEvent.click(restore);
    await waitFor(() => expect(appMocks.restoreRemoteBackup).toHaveBeenCalledWith('current', '/notes.txt', '/notes.txt.bak.snap', 'v1', 'crlf'));
  });

  it('preserves unsaved edits and binds restore to both preview versions', async () => {
    appMocks.readRemoteFile.mockResolvedValue('original');
    appMocks.restoreRemoteBackup.mockResolvedValue({ conflict: true });
    const onNotify = vi.fn();
    render(<MarkdownViewer active source="remote" sessionId="current" remotePath="/notes.txt" onClose={vi.fn()} onNotify={onNotify} />);
    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.change(editor, { target: { value: 'unsaved draft' } });
    expect(screen.getByRole('button', { name: 'Remote backups' })).toBeDisabled();
    expect(editor).toHaveValue('unsaved draft');
    fireEvent.change(editor, { target: { value: 'original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remote backups' }));
    fireEvent.click(await screen.findByRole('menuitem'));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore this backup' }));
    await waitFor(() => expect(appMocks.restoreRemoteBackup).toHaveBeenCalledWith('current', '/notes.txt', '/notes.txt.bak.snap', 'v1', 'snapshot-version'));
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('backup has changed'), 'error');
    expect(editor).toHaveValue('original');
  });

  it('keeps the draft and saves through the replacement SSH session', async () => {
    appMocks.readRemoteFile.mockResolvedValue('original\n');
    appMocks.writeRemoteFile.mockResolvedValue(undefined);
    let saveCurrent = async () => false;
    const onDirtyChange = vi.fn((dirty: boolean, save: () => Promise<boolean>) => {
      if (dirty) saveCurrent = save;
    });
    const props = { active: true, source: 'remote' as const, remotePath: '/notes.txt', onClose: vi.fn(), onDirtyChange };
    const { rerender } = render(<MarkdownViewer {...props} sessionId="old" />);
    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: 'unsaved draft\n' } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true, expect.any(Function)));
    rerender(<MarkdownViewer {...props} sessionId="new" />);
    expect(screen.getByLabelText('Source editor')).toHaveValue('unsaved draft\n');
    expect(appMocks.readRemoteFile).toHaveBeenCalledTimes(1);
    await act(async () => { expect(await saveCurrent()).toBe(true); });
    expect(appMocks.writeRemoteFile).toHaveBeenCalledWith('new', '/notes.txt', 'unsaved draft\n', 'v1');
  });

  it('ignores a read from the old SSH session that finishes after reconnect', async () => {
    const oldRead = deferred<string>();
    appMocks.readRemoteFile.mockReturnValueOnce(oldRead.promise).mockResolvedValueOnce('current contents');
    const props = { active: true, source: 'remote' as const, remotePath: '/notes.txt', onClose: vi.fn() };
    const { rerender } = render(<MarkdownViewer {...props} sessionId="old" />);
    await waitFor(() => expect(appMocks.readRemoteFile).toHaveBeenCalledTimes(1));
    rerender(<MarkdownViewer {...props} sessionId="new" />);
    await screen.findByText('current contents');
    await act(async () => { oldRead.resolve('stale contents'); });
    expect(screen.getByText('current contents')).toBeInTheDocument();
    expect(screen.queryByText('stale contents')).not.toBeInTheDocument();
  });

  it('deduplicates concurrent saves and preserves edits made while a snapshot is being written', async () => {
    const firstWrite = deferred<void>();
    appMocks.writeLocalFile
      .mockReturnValueOnce(firstWrite.promise)
      .mockResolvedValueOnce(undefined);

    let saveCurrent = async () => false;
    const onDirtyChange = vi.fn((dirty: boolean, save: () => Promise<boolean>) => {
      if (dirty) saveCurrent = save;
    });

    const { container } = render(
      <MarkdownViewer
        active
        filePath={'C:\\notes.txt'}
        onClose={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    );

    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));

    const editor = await screen.findByLabelText('Source editor');
    fireEvent.change(editor, { target: { value: 'first draft\n' } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true, expect.any(Function)));

    let firstSave!: Promise<boolean>;
    let duplicateSave!: Promise<boolean>;
    act(() => {
      firstSave = saveCurrent();
      duplicateSave = saveCurrent();
    });

    expect(duplicateSave).toBe(firstSave);
    await waitFor(() => expect(appMocks.writeLocalFile).toHaveBeenCalledTimes(1));
    expect(appMocks.writeLocalFile).toHaveBeenCalledWith('C:\\notes.txt', 'first draft\n', 'v1');

    // These changes happen after the write has started. They must remain in the
    // editor and must not be reported as saved by the first operation.
    fireEvent.change(editor, { target: { value: 'second draft\n' } });
    const eolButton = container.querySelector<HTMLButtonElement>('.source-editor-status-btn');
    expect(eolButton).not.toBeNull();
    fireEvent.click(eolButton!);
    expect(eolButton).toHaveTextContent('CRLF');

    let firstResult = true;
    await act(async () => {
      firstWrite.resolve();
      firstResult = await firstSave;
    });

    expect(firstResult).toBe(false);
    expect(screen.getByLabelText('Source editor')).toHaveValue('second draft\n');
    expect(screen.getByText('Unsaved')).toBeInTheDocument();

    let secondResult = false;
    await act(async () => {
      secondResult = await saveCurrent();
    });

    expect(secondResult).toBe(true);
    expect(appMocks.writeLocalFile).toHaveBeenCalledTimes(2);
    expect(appMocks.writeLocalFile).toHaveBeenLastCalledWith('C:\\notes.txt', 'second draft\r\n', 'v2');
    await waitFor(() => expect(screen.queryByLabelText('Source editor')).not.toBeInTheDocument());
  });

  it('rejects invalid JSON before writing and reports the error in Chinese', async () => {
    appMocks.readLocalFile.mockResolvedValue('{"ok":true}\n');
    const onNotify = vi.fn();
    let saveCurrent = async () => false;
    const onDirtyChange = vi.fn((dirty: boolean, save: () => Promise<boolean>) => {
      if (dirty) saveCurrent = save;
    });

    render(
      <MarkdownViewer
        active
        locale="zh-CN"
        filePath={'C:\\settings.json'}
        onClose={vi.fn()}
        onNotify={onNotify}
        onDirtyChange={onDirtyChange}
      />,
    );

    await screen.findByText('{"ok":true}');
    fireEvent.click(screen.getByTitle('编辑'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.change(editor, { target: { value: '{"ok":}' } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true, expect.any(Function)));

    let saved = true;
    await act(async () => { saved = await saveCurrent(); });

    expect(saved).toBe(false);
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
    expect(onNotify).toHaveBeenCalledWith('JSON 格式错误：第 1 行，第 7 列', 'error');
  });

  it('formats JSON from the localized toolbar command', async () => {
    appMocks.readLocalFile.mockResolvedValue('{"a":1,"nested":{"ok":true}}');
    render(
      <MarkdownViewer active locale="zh-CN" filePath={'C:\\settings.json'} onClose={vi.fn()} />,
    );

    await screen.findByText('{"a":1,"nested":{"ok":true}}');
    fireEvent.click(screen.getByTitle('编辑'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.click(screen.getByTitle('格式化 JSON'));

    await waitFor(() => expect(editor).toHaveValue(`{
  "a": 1,
  "nested": {
    "ok": true
  }
}`));
  });

  it('defers live validation for large JSON while retaining save-time validation', async () => {
    appMocks.readLocalFile.mockResolvedValue(`{"payload":"${'x'.repeat(256 * 1024)}"}`);
    render(
      <MarkdownViewer active filePath={'C:\\large.json'} onClose={vi.fn()} />,
    );

    fireEvent.click(await screen.findByTitle('Edit'));
    expect(await screen.findByText('Large document: validate on save')).toBeInTheDocument();
  });

  it('uses a read-only source view for large text previews and enables editing explicitly', async () => {
    const text = '{"big":9007199254740993}\n'.repeat(15_000);
    appMocks.readLocalFile.mockResolvedValue(text);
    const { container } = render(<MarkdownViewer active filePath="/events.ndjson" onClose={vi.fn()} />);
    const preview = await screen.findByLabelText('Read-only document preview');
    expect(preview).toHaveAttribute('readonly');
    expect(preview).toHaveValue(text);
    expect(container.querySelector('pre.text-document')).toBeNull();
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTitle('Edit'));
    expect(await screen.findByLabelText('Source editor')).not.toHaveAttribute('readonly');
  });

  it('keeps edits made while background formatting is in flight', async () => {
    vi.stubGlobal('Worker', DocumentTestWorker);
    const initial = '{"big":9007199254740993}\n'.repeat(15_000);
    appMocks.readLocalFile.mockResolvedValue(initial);
    const notify = vi.fn();
    render(<MarkdownViewer active filePath="/events.ndjson" onClose={vi.fn()} onNotify={notify} />);
    fireEvent.click(await screen.findByTitle('Edit'));
    const editor = await screen.findByLabelText('Source editor');
    fireEvent.click(screen.getByTitle('Format JSON'));
    await waitFor(() => expect(DocumentTestWorker.instances).toHaveLength(1));
    expect(screen.getByRole('status')).toHaveTextContent('Processing document');
    fireEvent.change(editor, { target: { value: '{"new":true}\n' } });
    await act(async () => { DocumentTestWorker.instances[0].reply({ result: { ok: true, text: initial } }); });
    expect(editor).toHaveValue('{"new":true}\n');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('document changed while formatting'), 'info');
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
  });

  it('validates the save snapshot in the worker without overwriting newer edits', async () => {
    vi.stubGlobal('Worker', DocumentTestWorker);
    const initial = '{"big":9007199254740993}\n'.repeat(15_000);
    appMocks.readLocalFile.mockResolvedValue(initial);
    appMocks.writeLocalFile.mockResolvedValue(undefined);
    let saveCurrent = async () => false;
    render(<MarkdownViewer active filePath="/events.ndjson" onClose={vi.fn()} onDirtyChange={(dirty, save) => { if (dirty) saveCurrent = save; }} />);
    fireEvent.click(await screen.findByTitle('Edit'));
    const editor = await screen.findByLabelText('Source editor');
    const snapshot = initial + '{"last":true}\n';
    fireEvent.change(editor, { target: { value: snapshot } });
    let operation!: Promise<boolean>;
    act(() => { operation = saveCurrent(); });
    await waitFor(() => expect(DocumentTestWorker.instances).toHaveLength(1));
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
    fireEvent.change(editor, { target: { value: '{"latest":true}\n' } });
    let saved = true;
    await act(async () => {
      DocumentTestWorker.instances[0].reply({ result: { valid: true } });
      saved = await operation;
    });
    expect(saved).toBe(false);
    expect(appMocks.writeLocalFile).toHaveBeenCalledWith('/events.ndjson', snapshot, 'v1');
    expect(editor).toHaveValue('{"latest":true}\n');
  });

  it('cancels background validation when its document is closed', async () => {
    vi.stubGlobal('Worker', DocumentTestWorker);
    appMocks.readLocalFile.mockResolvedValue('{"big":9007199254740993}\n'.repeat(15_000));
    const { unmount } = render(<MarkdownViewer active filePath="/events.ndjson" onClose={vi.fn()} />);
    fireEvent.click(await screen.findByTitle('Edit'));
    await screen.findByLabelText('Source editor');
    fireEvent.click(screen.getByTitle('Save (Ctrl+S)'));
    await waitFor(() => expect(DocumentTestWorker.instances).toHaveLength(1));
    const worker = DocumentTestWorker.instances[0];
    unmount();
    await act(async () => { worker.reply({ result: { valid: true } }); });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
  });

  it('saves through the replacement SSH session when reconnect happens during validation', async () => {
    vi.stubGlobal('Worker', DocumentTestWorker);
    const initial = '{"big":9007199254740993}\n'.repeat(15_000);
    appMocks.readRemoteFile.mockResolvedValue(initial);
    appMocks.writeRemoteFile.mockResolvedValue(undefined);
    const props = { active: true, source: 'remote' as const, remotePath: '/events.ndjson', onClose: vi.fn() };
    const { rerender } = render(<MarkdownViewer {...props} sessionId="old" />);
    fireEvent.click(await screen.findByTitle('Edit'));
    await screen.findByLabelText('Source editor');
    fireEvent.click(screen.getByTitle('Save (Ctrl+S)'));
    await waitFor(() => expect(DocumentTestWorker.instances).toHaveLength(1));

    rerender(<MarkdownViewer {...props} sessionId="new" />);
    expect(appMocks.readRemoteFile).toHaveBeenCalledTimes(1);
    await act(async () => { DocumentTestWorker.instances[0].reply({ result: { valid: true } }); });
    await waitFor(() => expect(appMocks.writeRemoteFile).toHaveBeenCalledWith('new', '/events.ndjson', initial, 'v1'));
    expect(appMocks.writeRemoteFile).toHaveBeenCalledTimes(1);
  });

  it('cancels pending validation before reusing the viewer for another document', async () => {
    vi.stubGlobal('Worker', DocumentTestWorker);
    appMocks.readLocalFile.mockResolvedValueOnce('{"big":9007199254740993}\n'.repeat(15_000)).mockResolvedValueOnce('other document');
    const props = { active: true, onClose: vi.fn() };
    const { rerender } = render(<MarkdownViewer {...props} filePath="/events.ndjson" />);
    fireEvent.click(await screen.findByTitle('Edit'));
    await screen.findByLabelText('Source editor');
    fireEvent.click(screen.getByTitle('Save (Ctrl+S)'));
    await waitFor(() => expect(DocumentTestWorker.instances).toHaveLength(1));
    const worker = DocumentTestWorker.instances[0];

    rerender(<MarkdownViewer {...props} filePath="/other.txt" />);
    await screen.findByText('other document');
    await act(async () => { worker.reply({ result: { valid: true } }); });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(appMocks.writeLocalFile).not.toHaveBeenCalled();
    expect(screen.getByText('other document')).toBeInTheDocument();
  });

  it('explains a rejected binary document without exposing an editor', async () => {
    appMocks.readLocalFile.mockRejectedValue(new Error('GX_DOCUMENT_NOT_TEXT: binary content'));
    render(<MarkdownViewer active locale="zh-CN" filePath="/Dockerfile.exe" onClose={vi.fn()} />);
    await screen.findByText('此文件包含二进制数据或使用了不支持的编码。请使用 UTF-8 文本文件进行编辑。');
    expect(screen.queryByTitle('编辑')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Source editor')).not.toBeInTheDocument();
  });

  it('leaves Chinese search candidate confirmation and cancellation to the IME', async () => {
    appMocks.readLocalFile.mockResolvedValue('中文 中文');
    const { container } = render(<MarkdownViewer active locale="zh-CN" filePath="/notes.txt" onClose={vi.fn()} />);
    await screen.findByText('中文 中文');
    // Edit search shares the input handler without requiring CSS Highlights in jsdom.
    fireEvent.click(screen.getByTitle('编辑'));
    await screen.findByLabelText('Source editor');
    fireEvent.click(screen.getByRole('button', { name: '查找' }));
    const input = screen.getByPlaceholderText('查找');
    fireEvent.change(input, { target: { value: '中文' } });
    await waitFor(() => expect(container.querySelector('.markdown-search-count')).toHaveTextContent('1/2'));
    for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
      fireEvent.keyDown(input, { key: 'Enter', ...composition });
      fireEvent.keyDown(input, { key: 'Escape', ...composition });
    }
    expect(input).toBeInTheDocument();
    expect(container.querySelector('.markdown-search-count')).toHaveTextContent('1/2');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(container.querySelector('.markdown-search-count')).toHaveTextContent('2/2');
  });

  // A tab can sit open for hours while certbot, ansible or a colleague's SSH
  // session rewrites the file underneath it. Saving has to report that instead
  // of quietly discarding the other change.
  it('asks which version to keep instead of overwriting a file changed on disk', async () => {
    appMocks.saveResult = { saved: false, conflict: true, version: 'disk-v2' };
    let saveCurrent = async () => false;
    render(
      <MarkdownViewer
        active
        filePath={'C:\\nginx.conf'}
        onClose={vi.fn()}
        onDirtyChange={(dirty, save) => { if (dirty) saveCurrent = save; }}
      />,
    );

    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: 'edited\n' } });

    let saved = true;
    await act(async () => { saved = await saveCurrent(); });

    expect(saved).toBe(false);
    // The save carried the version the editor loaded, which is what let the
    // backend notice the file had moved on.
    expect(appMocks.writeLocalFile).toHaveBeenCalledWith('C:\\nginx.conf', 'edited\n', 'v1');

    const dialog = await screen.findByRole('dialog', { name: 'File changed on disk' });
    // Nothing was written and the draft is intact, so the question is a real
    // choice rather than a warning about work already lost.
    expect(screen.getByLabelText('Source editor')).toHaveValue('edited\n');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog', { name: 'File changed on disk' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Source editor')).toHaveValue('edited\n');

    // Saving again asks again: the file on disk is still not the one the editor
    // loaded, so the answer cannot be assumed from last time.
    await act(async () => { saved = await saveCurrent(); });
    expect(saved).toBe(false);
    expect(await screen.findByRole('dialog', { name: 'File changed on disk' })).toBeInTheDocument();
  });

  it('overwrites with the version the conflict reported, and only when asked', async () => {
    appMocks.saveResult = { saved: false, conflict: true, version: 'disk-v2' };
    let saveCurrent = async () => false;
    render(
      <MarkdownViewer
        active
        filePath={'C:\\nginx.conf'}
        onClose={vi.fn()}
        onDirtyChange={(dirty, save) => { if (dirty) saveCurrent = save; }}
      />,
    );

    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: 'edited\n' } });
    await act(async () => { await saveCurrent(); });

    const dialog = await screen.findByRole('dialog', { name: 'File changed on disk' });
    // The retry has to send the version the conflict reported. Sending the one
    // the editor loaded would conflict again and never land.
    appMocks.saveResult = { saved: true, conflict: false, version: 'v3' };
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite with mine' }));

    await waitFor(() => expect(appMocks.writeLocalFile).toHaveBeenLastCalledWith('C:\\nginx.conf', 'edited\n', 'disk-v2'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'File changed on disk' })).not.toBeInTheDocument());
  });

  it('takes the version on disk when the user chooses to reload', async () => {
    appMocks.readLocalFile
      .mockResolvedValueOnce('original\n')
      .mockResolvedValueOnce('changed by certbot\n');
    appMocks.saveResult = { saved: false, conflict: true, version: 'disk-v2' };
    let saveCurrent = async () => false;
    render(
      <MarkdownViewer
        active
        filePath={'C:\\nginx.conf'}
        onClose={vi.fn()}
        onDirtyChange={(dirty, save) => { if (dirty) saveCurrent = save; }}
      />,
    );

    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: 'my draft\n' } });
    await act(async () => { await saveCurrent(); });

    const dialog = await screen.findByRole('dialog', { name: 'File changed on disk' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use the version on disk' }));

    // The draft is gone because the user asked for it to be, and the editor now
    // holds what is actually on disk.
    await waitFor(() => expect(screen.getByLabelText('Source editor')).toHaveValue('changed by certbot\n'));
    expect(screen.queryByRole('dialog', { name: 'File changed on disk' })).not.toBeInTheDocument();
  });

  it('asks before discarding a draft instead of using the one native prompt left', async () => {
    const nativeConfirm = vi.fn(() => true);
    vi.stubGlobal('confirm', nativeConfirm);

    render(<MarkdownViewer active filePath={'C:\\notes.txt'} onClose={vi.fn()} />);
    await screen.findByText('original');
    fireEvent.click(screen.getByTitle('Edit'));
    fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: 'edited\n' } });

    fireEvent.click(screen.getByTitle('Cancel'));
    const dialog = await screen.findByRole('dialog', { name: 'Discard changes' });
    // Nothing is discarded until the question is answered, and the question is
    // part of the application rather than a "wails.localhost says" prompt.
    expect(screen.getByLabelText('Source editor')).toHaveValue('edited\n');
    expect(nativeConfirm).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Discard changes' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Source editor')).toHaveValue('edited\n');

    fireEvent.click(screen.getByTitle('Cancel'));
    const reopened = await screen.findByRole('dialog', { name: 'Discard changes' });
    fireEvent.click(within(reopened).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByLabelText('Source editor')).not.toBeInTheDocument());
    expect(screen.getByText('original')).toBeInTheDocument();
  });
});

describe('MarkdownViewer PDF browsing', () => {
  beforeEach(() => {
    appMocks.readLocalFile.mockClear();
    appMocks.readRemoteFile.mockClear();
  });

  it('opens a local PDF through the authorized range-streaming asset route', async () => {
    render(
      <MarkdownViewer active source="local" filePath={'C:\\docs\\manual #1.pdf'} onClose={vi.fn()} />,
    );

    const frame = await waitFor(() => {
      const element = document.querySelector<HTMLIFrameElement>('.pdf-viewer-frame');
      expect(element).not.toBeNull();
      return element!;
    });
    const src = frame.getAttribute('src') || '';
    expect(src).toContain('/__gxshell/document/pdf?');
    expect(src).toContain('path=C%3A%5Cdocs%5Cmanual%20%231.pdf');
    expect(appMocks.readLocalFile).not.toHaveBeenCalled();
  });

  it('opens a remote PDF through the range-streaming asset route', async () => {
    render(
      <MarkdownViewer
        active
        source="remote"
        sessionId="session 5"
        remotePath="/srv/docs/a #1.pdf"
        onClose={vi.fn()}
      />,
    );

    const frame = await waitFor(() => {
      const element = document.querySelector<HTMLIFrameElement>('.pdf-viewer-frame');
      expect(element).not.toBeNull();
      return element!;
    });
    const src = frame.getAttribute('src') || '';
    expect(src).toContain('/__gxshell/document/remote-pdf?');
    expect(src).toContain('sessionId=session%205');
    expect(src).toContain('path=%2Fsrv%2Fdocs%2Fa%20%231.pdf');
    expect(appMocks.readRemoteFile).not.toHaveBeenCalled();
  });
});

describe('MarkdownViewer performance-sensitive interactions', () => {
  beforeAll(async () => {
    // Keep the cold import of the parser outside the DOM assertion timeout.
    await import('./markdownRenderer');
  });

  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    appMocks.readLocalFile.mockReset();
    appMocks.readLocalResource.mockReset();
    appMocks.readLocalResource.mockResolvedValue('data:image/png;base64,cG5n');
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: vi.fn(),
    });
  });

  it('previews pointer zoom with a transform and commits layout on release', async () => {
    appMocks.readLocalFile.mockResolvedValue('# Heading\n\nBody\n');
    const { container } = render(
      <MarkdownViewer active filePath={'C:\\notes.md'} onClose={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getAllByText('Heading')).toHaveLength(2));

    fireEvent.click(screen.getByRole('button', { name: 'Typography' }));
    const input = screen.getByLabelText('Document zoom') as HTMLInputElement;
    const viewer = container.querySelector<HTMLElement>('.markdown-viewer')!;
    const document = container.querySelector<HTMLElement>('.md-document')!;
    expect(document.style.zoom).toBe('1');

    fireEvent.pointerDown(input, { pointerId: 1 });
    fireEvent.input(input, { target: { value: '1.5' } });
    expect(viewer).toHaveClass('markdown-viewer-zooming');
    expect(viewer.style.getPropertyValue('--md-live-scale')).toBe('1.5');
    expect(document.style.zoom).toBe('1');

    fireEvent.pointerUp(input, { pointerId: 1 });
    await waitFor(() => expect(document.style.zoom).toBe('1.5'));
    expect(viewer).not.toHaveClass('markdown-viewer-zooming');
  });

  it('uses the same live zoom preview while editing', async () => {
    appMocks.readLocalFile.mockResolvedValue('plain text\n');
    const { container } = render(
      <MarkdownViewer active filePath={'C:\\notes.txt'} onClose={vi.fn()} />,
    );
    await screen.findByText('plain text');
    fireEvent.click(screen.getByTitle('Edit'));
    await screen.findByLabelText('Source editor');

    fireEvent.click(screen.getByRole('button', { name: 'Typography' }));
    const input = screen.getByLabelText('Document zoom') as HTMLInputElement;
    const viewer = container.querySelector<HTMLElement>('.markdown-viewer')!;
    expect(container.querySelector('.source-editor .cm-editor')).not.toBeNull();

    fireEvent.pointerDown(input, { pointerId: 2 });
    fireEvent.input(input, { target: { value: '1.4' } });
    expect(viewer).toHaveClass('markdown-viewer-zooming');
    expect(viewer.style.getPropertyValue('--md-live-scale')).toBe('1.4');

    fireEvent.pointerUp(input, { pointerId: 2 });
    await waitFor(() => expect(viewer).not.toHaveClass('markdown-viewer-zooming'));
  });

  it('does not reload an already resolved image when the tab is reactivated', async () => {
    appMocks.readLocalFile.mockResolvedValue('![diagram](diagram.png)\n');
    const props = { filePath: 'C:\\notes.md', onClose: vi.fn() };
    const { rerender } = render(<MarkdownViewer active {...props} />);
    await waitFor(() => expect(appMocks.readLocalResource).toHaveBeenCalledTimes(1));

    rerender(<MarkdownViewer active={false} {...props} />);
    rerender(<MarkdownViewer active {...props} />);
    await act(async () => Promise.resolve());
    expect(appMocks.readLocalResource).toHaveBeenCalledTimes(1);
  });

  it('restores relative images when returning from the editor without changes', async () => {
    appMocks.readLocalFile.mockResolvedValue('![diagram](diagram.png)\n');
    render(<MarkdownViewer active filePath="/note.md" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByAltText('diagram')).toHaveAttribute('src'));
    fireEvent.click(screen.getByTitle('Edit'));
    fireEvent.keyDown(await screen.findByLabelText('Source editor'), { key: 'Escape' });
    await waitFor(() => expect(screen.getByAltText('diagram')).toHaveAttribute('src'));
  });

  it('retries a failed image when the tab is reactivated', async () => {
    appMocks.readLocalFile.mockResolvedValue('![diagram](diagram.png)\n');
    appMocks.readLocalResource
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce('data:image/png;base64,cmV0cnk=');
    const props = { filePath: 'C:\\notes.md', onClose: vi.fn() };
    const { container, rerender } = render(<MarkdownViewer active {...props} />);
    await waitFor(() => {
      expect(appMocks.readLocalResource).toHaveBeenCalledTimes(1);
      expect(container.querySelector('img')).toHaveAttribute('data-md-loaded', 'error');
    });

    rerender(<MarkdownViewer active={false} {...props} />);
    rerender(<MarkdownViewer active {...props} />);
    await waitFor(() => {
      expect(appMocks.readLocalResource).toHaveBeenCalledTimes(2);
      expect(container.querySelector('img')).toHaveAttribute('data-md-loaded', 'true');
    });
  });
});
