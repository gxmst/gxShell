import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MarkdownViewer from './MarkdownViewer';
import { memoryStorage } from '../../test/memoryStorage';

const appMocks = vi.hoisted(() => ({
  readLocalFile: vi.fn(),
}));

const rendererMocks = vi.hoisted(() => ({
  buildMarkdown: vi.fn(),
  sanitizeMermaidSVG: vi.fn((svg: string) => svg),
}));

vi.mock('../../../wailsjs/go/app/App', () => ({
  ReadMarkdownDraft: async () => null,
  CheckLocalFileVersion: async () => false,
  SaveMarkdownDraft: async () => undefined,
  DeleteMarkdownDraft: async () => undefined,
  // The viewer loads a document together with the version it has to send back
  // when saving; these tests are about the text.
  ReadLocalFile: async (path: string) => ({ content: await appMocks.readLocalFile(path), version: 'v1' }),
  ReadLocalMarkdownResourceDataURL: vi.fn(),
  ReadRemoteTextFile: vi.fn(),
  ReadRemoteMarkdownResourceDataURL: vi.fn(),
  ResolveLocalMarkdownLink: vi.fn(),
  ResolveRemoteMarkdownLink: vi.fn(),
  WriteLocalFile: vi.fn(async () => ({ saved: true, conflict: false, version: 'v1' })),
  WriteRemoteTextFile: vi.fn(async () => ({ saved: true, conflict: false, version: 'v1' })),
}));

vi.mock('./markdownRenderer', () => ({
  buildMarkdown: rendererMocks.buildMarkdown,
  sanitizeMermaidSVG: rendererMocks.sanitizeMermaidSVG,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

describe('MarkdownViewer deferred rendering', () => {
  it('shows HTML documents as source text without executing or rendering their markup', async () => {
    const source = '<script>window.untrusted = true</script><h1>HTML source</h1>';
    appMocks.readLocalFile.mockResolvedValue(source);
    const { container } = render(<MarkdownViewer active filePath='/docs/index.html' onClose={vi.fn()} />);
    await waitFor(() => expect(container.querySelector('.cm-content')).toHaveTextContent(source), { timeout: 5000 });
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('.cm-content h1')).toBeNull();
    expect(rendererMocks.buildMarkdown).not.toHaveBeenCalled();
  });
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    Range.prototype.getClientRects = vi.fn(() => []) as unknown as typeof Range.prototype.getClientRects;
    Range.prototype.getBoundingClientRect = vi.fn(() => new DOMRect()) as unknown as typeof Range.prototype.getBoundingClientRect;
    appMocks.readLocalFile.mockReset();
    rendererMocks.buildMarkdown.mockReset();
    rendererMocks.buildMarkdown.mockImplementation((text: string) => ({
      html: `<p>${text}</p>`,
      toc: [],
    }));
  });

  it('opens large Markdown with a bounded source viewport and usable headings', async () => {
    appMocks.readLocalFile.mockResolvedValue('# Start\n' + 'A paragraph of text.\n'.repeat(70000) + '\n## End');
    const { container } = render(<MarkdownViewer active filePath="/large.md" onClose={vi.fn()} />);
    await waitFor(() => expect(container.querySelector('.cm-content')).toHaveAttribute('aria-readonly', 'true'));
    expect(container.querySelectorAll('.cm-line').length).toBeLessThan(250);
    expect(screen.getByTitle('End')).toBeInTheDocument();
    expect(rendererMocks.buildMarkdown).not.toHaveBeenCalled();
  });

  it('copies a complete progressive document and extends select-all as the rest mounts', async () => {
    const source = 'begin\n\n' + 'long document '.repeat(6000) + '\n\nend';
    appMocks.readLocalFile.mockResolvedValue(source);
    const done = deferred<void>();
    const first = '<p>begin</p>';
    const last = '<p>end</p>';
    rendererMocks.buildMarkdown.mockImplementation(async (_text, _lang, progress) => {
      progress.first({ html: first, sections: [first], toc: [], partial: true });
      await done.promise;
      return { html: first + last, sections: [first, last], toc: [] };
    });
    render(<MarkdownViewer active filePath="/long.md" onClose={vi.fn()} />);
    const paragraph = await screen.findByText('begin');
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true });
    expect(window.getSelection()?.toString()).toBe('begin');
    const setData = vi.fn();
    fireEvent.copy(paragraph, { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith('text/plain', expect.stringContaining('end'));
    await act(async () => done.resolve());
    expect(screen.getByText('begin')).toBe(paragraph);
    expect(window.getSelection()?.toString()).toBe('beginend');
  });

  it('does not parse a hidden Markdown tab until it becomes active', async () => {
    appMocks.readLocalFile.mockResolvedValue('hidden document');
    const props = { filePath: 'C:\\hidden.md', onClose: vi.fn() };
    const { rerender } = render(<MarkdownViewer active={false} {...props} />);

    await waitFor(() => expect(appMocks.readLocalFile).toHaveBeenCalledTimes(1));
    await act(async () => Promise.resolve());
    expect(rendererMocks.buildMarkdown).not.toHaveBeenCalled();

    rerender(<MarkdownViewer active {...props} />);
    await waitFor(() => expect(rendererMocks.buildMarkdown).toHaveBeenCalledWith('hidden document', 'en'));
    await screen.findByText('hidden document');
    rerender(<MarkdownViewer active={false} {...props} />);
    rerender(<MarkdownViewer active {...props} />);
    await act(async () => Promise.resolve());
    expect(rendererMocks.buildMarkdown).toHaveBeenCalledTimes(1);
    rerender(<MarkdownViewer active {...props} locale="zh-CN" />);
    await waitFor(() => expect(rendererMocks.buildMarkdown).toHaveBeenLastCalledWith('hidden document', 'zh-CN'));
  });

  it('renders a visible split Markdown pane without enabling its global shortcuts', async () => {
    appMocks.readLocalFile.mockResolvedValue('split document');
    const { container } = render(<MarkdownViewer active={false} visible filePath={'C:\\split.md'} onClose={vi.fn()} />);

    await waitFor(() => expect(rendererMocks.buildMarkdown).toHaveBeenCalledWith('split document', 'en'));
    expect(container.querySelector('.markdown-viewer')).toHaveAttribute('data-active', 'false');
    expect(container.querySelector('.markdown-viewer')).toHaveAttribute('data-visible', 'true');
  });

  it('does not let a stale render overwrite a newer document', async () => {
    const firstRender = deferred<{ html: string; toc: [] }>();
    const secondRender = deferred<{ html: string; toc: [] }>();
    appMocks.readLocalFile.mockImplementation((path: string) => (
      Promise.resolve(path.endsWith('first.md') ? 'first source' : 'second source')
    ));
    rendererMocks.buildMarkdown.mockImplementation((text: string) => {
      if (!text) return { html: '', toc: [] };
      return text === 'first source' ? firstRender.promise : secondRender.promise;
    });

    const { rerender } = render(
      <MarkdownViewer active filePath={'C:\\first.md'} onClose={vi.fn()} />,
    );
    await waitFor(() => expect(rendererMocks.buildMarkdown).toHaveBeenCalledWith('first source', 'en'));

    rerender(<MarkdownViewer active filePath={'C:\\second.md'} onClose={vi.fn()} />);
    await waitFor(() => expect(rendererMocks.buildMarkdown).toHaveBeenCalledWith('second source', 'en'));

    await act(async () => { secondRender.resolve({ html: '<p>new result</p>', toc: [] }); });
    expect(screen.getByText('new result')).toBeInTheDocument();

    await act(async () => { firstRender.resolve({ html: '<p>stale result</p>', toc: [] }); });
    expect(screen.getByText('new result')).toBeInTheDocument();
    expect(screen.queryByText('stale result')).not.toBeInTheDocument();
  });

  it('updates active search results when a diagram finishes rendering', async () => {
    const highlights = new Map();
    vi.stubGlobal('CSS', { highlights });
    vi.stubGlobal('Highlight', class extends Set<Range> {
      constructor(...ranges: Range[]) { super(ranges); }
    });
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();
    try {
      appMocks.readLocalFile.mockResolvedValue('document');
      rendererMocks.buildMarkdown.mockReturnValue({ html: '<p>文档正文</p><div id="diagram-target"></div>', toc: [] });
      const { container } = render(<MarkdownViewer active filePath={'C:\\notes.md'} onClose={vi.fn()} />);
      await screen.findByText('文档正文');
      fireEvent.click(screen.getByRole('button', { name: 'Find' }));
      fireEvent.change(screen.getByPlaceholderText('Find'), { target: { value: '证据' } });
      expect(screen.getByText('0/0')).toBeInTheDocument();
      await act(async () => {
        container.querySelector('#diagram-target')!.innerHTML = '<svg><style>.证据{fill:red}</style><text>证据引用</text></svg>';
      });
      await screen.findByText('1/1');
      expect(highlights.has('md-search-active')).toBe(true);
      const target = container.querySelector('#diagram-target')!;
      target.innerHTML += '<p>证据记录</p>';
      await screen.findByText('1/2');
      fireEvent.keyDown(screen.getByPlaceholderText('Find'), { key: 'Enter' });
      await screen.findByText('2/2');
      target.innerHTML += '<p>其他证据</p>';
      await screen.findByText('2/3');
      expect([...highlights.get('md-search-active')][0].startContainer.textContent).toBe('证据记录');
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView;
    }
  });
});
