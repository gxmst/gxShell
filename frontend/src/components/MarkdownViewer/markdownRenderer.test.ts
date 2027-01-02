import { describe, expect, it, vi } from 'vitest';
import { observeMarkdownCode } from './markdownCode';
import { buildMarkdown, sanitizeMermaidSVG, stripAnimationKeyframes } from './markdownRenderer';
import { findHeadingElement } from '../../utils/markdownHeadings';
import workflowMarkdown from '../../test/fixtures/mermaid-workflows.md?raw';

describe('markdownRenderer', () => {
  it('maps repeated blocks and list items to their own source offsets', async () => {
    const blocks = ['# 说明', '相同 **内容**', '相同 **内容**', '- item\n- next', '> quote', '| A |\n|---|\n| B |', '```js\ntrue\n```'];
    const source = blocks.join('\n\n');
    const root = document.createElement('div');
    root.innerHTML = (await buildMarkdown(source)).html;
    const offsets = Array.from(root.querySelectorAll<HTMLElement>('[data-md-from]'), node => Number(node.dataset.mdFrom));
    expect(offsets).toEqual([0, source.indexOf('相同'), source.lastIndexOf('相同'), source.indexOf('- item'),
      source.indexOf('- next'), source.indexOf('> quote'), source.indexOf('| A'), source.indexOf('```js')]);
    expect((await buildMarkdown('[see](other.markdown#section)')).html).toContain('data-md-link="other.markdown#section"');
  });

  it('shares reference definitions and unique headings across sanitized progressive sections', async () => {
    const prefix = '# Header\n\n[Next][link]\n\n' + '第一段。\n\n'.repeat(200);
    const text = prefix + '# Header\n\n~~~js\nx < y && y > z\n~~~\n\n[link]: next.md\n';
    const first = vi.fn();
    const rendered = await buildMarkdown(text, 'en', { signal: new AbortController().signal, first });
    expect(first).toHaveBeenCalledOnce();
    const partial = first.mock.calls[0][0];
    expect(partial.partial).toBe(true);
    expect(partial.toc).toHaveLength(1);
    expect(partial.html).toContain('data-md-link="next.md"');
    expect(partial.html).toBe(rendered.sections?.[0]);
    expect(rendered.toc.map(item => item.id)).toEqual(['header', 'header-2']);
    expect(rendered.html).toBe(rendered.sections?.join(''));
    const root = document.createElement('div');
    root.innerHTML = rendered.html;
    expect(root.querySelector<HTMLElement>('#md-header-2')?.dataset.mdFrom).toBe(String(prefix.length));
    expect(root.querySelector('code')?.textContent).toBe('x < y && y > z');
    expect((await buildMarkdown(text)).html).toBe(rendered.html);
  });

  it('renders the first rows of dense lists and tables without duplicating headings or changing the final HTML', async () => {
    const entries = Array.from({ length: 350 }, (_, i) => 'Item ' + i);
    for (const [selector, body] of [
      ['ol li', entries.map(text => '1. ' + text).join('\n')],
      ['table tbody tr', '| Name |\n| --- |\n' + entries.map(text => '| ' + text + ' |').join('\n')],
    ]) {
      const first = vi.fn();
      const text = '# Heading\n\n' + body + '\n\n# Heading';
      const rendered = await buildMarkdown(text, 'en', { signal: new AbortController().signal, first });
      expect(first).toHaveBeenCalledOnce();
      const root = document.createElement('div');
      root.innerHTML = first.mock.calls[0][0].html;
      expect(root.querySelectorAll(selector)).toHaveLength(40);
      expect(root.querySelector<HTMLElement>('[data-md-from]:not(h1)')?.dataset.mdFrom).toBe('11');
      expect(rendered.toc.map(item => item.id)).toEqual(['heading', 'heading-2']);
      expect(rendered.html).toBe((await buildMarkdown(text)).html);
      root.innerHTML = rendered.html;
      expect(root.querySelectorAll(selector)).toHaveLength(entries.length);
    }
  });

  it('cancels a superseded preview and keeps HTML containers intact', async () => {
    const controller = new AbortController();
    const text = 'paragraph\n\n'.repeat(100);
    await expect(buildMarkdown(text, 'en', {
      signal: controller.signal, first: () => controller.abort(),
    })).rejects.toMatchObject({ name: 'AbortError' });
    const first = vi.fn();
    const raw = await buildMarkdown('<section>\n\n' + text + '</section>', 'en', {
      signal: new AbortController().signal, first,
    });
    expect(first).not.toHaveBeenCalled();
    expect(raw.sections).toBeUndefined();
    expect(raw.html).toContain('</section>');
  });

  it('recognizes inline and block TeX without changing prices, escapes, inline code or fences', async () => {
    const root = document.createElement('div');
    const doc = [
      'Costs $5 and $10. Escaped \\$y$ and `$z$`',
      '正文 $x^2 + y^2$ 和 $2 + 3$。',
      '$$\n\\sum_{n=1}^5 n = 15\n$$',
      '~~~tex\n$a+b$\n~~~',
    ].join('\n\n');
    root.innerHTML = (await buildMarkdown(doc)).html;
    expect(Array.from(root.querySelectorAll('.md-formula'), element => element.textContent))
      .toEqual(['x^2 + y^2', '2 + 3', '\\sum_{n=1}^5 n = 15']);
    expect(root.textContent).toContain('Costs $5 and $10. Escaped $y$ and $z$');
    expect(root.querySelector('pre code')?.textContent).toBe('$a+b$');
  });

  it('starts a display formula on the next line and leaves unmatched double dollars literal', async () => {
    const root = document.createElement('div');
    root.innerHTML = (await buildMarkdown('正文\n$$x^2$$\n下一段\n\n价格 $$x$ 和 $y$')).html;
    expect(root.querySelector('div.md-formula')?.textContent).toBe('x^2');
    expect(Array.from(root.querySelectorAll('span.md-formula'), el => el.textContent)).toEqual(['y']);
    expect(root.textContent).toContain('价格 $$x$');
  });

  it('only colors visible code and cancels pending highlighter work when leaving the tab', async () => {
    let notify!: (nodes: HTMLElement[]) => void;
    const disconnect = vi.fn();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { target: HTMLElement; isIntersecting: boolean }[]) => void) {
        notify = nodes => callback(nodes.map(target => ({ target, isIntersecting: true })));
      }
      observe() {}
      unobserve() {}
      disconnect = disconnect;
    });
    try {
      const root = document.createElement('div');
      root.innerHTML = (await buildMarkdown('~~~json\n{"yes":1}\n~~~\n\n'.repeat(3))).html;
      const [visible, offscreen, last] = root.querySelectorAll<HTMLElement>('code');
      const stop = observeMarkdownCode(root, root);
      notify([visible]);
      await vi.waitFor(() => expect(visible.dataset.highlighted).toBe('true'));
      expect(offscreen.dataset.highlighted).toBeUndefined();
      notify([last]);
      stop?.();
      await new Promise(requestAnimationFrame);
      expect(last.dataset.highlighted).toBeUndefined();
      expect(disconnect).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves headings, code highlighting, links, and relative image metadata', async () => {
    const rendered = await buildMarkdown([
      '# Intro',
      '',
      '[Next](next.md)',
      '',
      '![Diagram](diagram.png)',
      '',
      '```json',
      '{"ready": true}',
      '```',
    ].join('\n'));

    expect(rendered.toc).toEqual([{ id: 'intro', text: 'Intro', depth: 1 }]);
    expect(rendered.html).toContain('data-md-link="next.md"');
    expect(rendered.html).toContain('data-md-src="diagram.png"');
    expect(rendered.html).toContain('language-json');
    expect(rendered.html).toContain('data-md-lang="json"');
    expect(rendered.html).not.toContain('hljs-attr');
  });

  it('highlights code nested inside block quotes and lists', async () => {
    const { html } = await buildMarkdown('> - Example\n>\n>   ```json\n>   {"nested":true}\n>   ```');
    const root = document.createElement('div');
    root.innerHTML = html;
    const text = root.querySelector('code')?.textContent;
    const stop = observeMarkdownCode(root, root);
    await vi.waitFor(() => expect(root.querySelector('.hljs-attr')).toBeTruthy());
    expect(root.querySelector('code')?.textContent).toBe(text);
    stop?.();
  });

  it('sanitizes Markdown HTML and Mermaid SVG', async () => {
    const rendered = await buildMarkdown('<img src=x onerror="alert(1)"><script>alert(2)</script>');
    expect(rendered.html).not.toContain('onerror');
    expect(rendered.html).not.toContain('<script');

    const svg = sanitizeMermaidSVG('<svg><script>alert(1)</script><circle cx="4" cy="4" r="2" /></svg>');
    expect(svg).toContain('<circle');
    expect(svg).not.toContain('<script');
  });

  // The rendered document shares a document with the rest of the app, so a
  // stylesheet smuggled through Markdown can restyle or hide application UI —
  // including the approval panel. These are the payloads that survived the
  // default DOMPurify profile.
  it('reserves viewer controls for generated markup and keeps mixed HTML containers intact', async () => {
    const raw = [
      '<details open><summary>Notes</summary>',
      '<a href="https://example.org/" data-md-link="wrong.md">site</a>',
      '<div class="md-code-block" data-md-from="99"><button data-code-copy="true">button</button></div>',
      '<img src="/__gxshell/document/invalid"><img src="assets/picture.png">',
      '![bad](/__gxshell/document/invalid)',
      '[doc](ok.md)',
      '- [x] done',
      '~~~js\nconst ok = 1;\n~~~',
      '</details>',
    ].join('\n\n');
    const root = document.createElement('div');
    root.innerHTML = (await buildMarkdown(raw)).html;
    expect(root.querySelector('details[open] .md-code-block code')?.textContent).toBe('const ok = 1;');
    expect(root.querySelectorAll('button, [data-code-copy]')).toHaveLength(1);
    expect(root.querySelectorAll('.md-code-block')).toHaveLength(1);
    expect(root.querySelectorAll('[data-md-link]')).toHaveLength(1);
    expect(root.querySelector('[data-md-link]')?.getAttribute('data-md-link')).toBe('ok.md');
    expect(root.querySelector('input[type=checkbox][checked][disabled]')).toBeTruthy();
    expect(root.querySelector('img[src]')).toBeNull();
    expect(root.querySelector('img[data-md-src="assets/picture.png"]')).toBeTruthy();
    expect(root.innerHTML).not.toContain('data-gx-');
  });

  it('keeps Mermaid local paint references and removes network resources and uppercase animations', () => {
    const svg = sanitizeMermaidSVG('<svg><style>@KEYFRAMES shift{to{opacity:0}}#a{fill:red}</style>' +
      '<path marker-end="url(#arrow)" style="fill:url(https://example.org/fill)"/>' +
      '<image href="https://example.org/image.png"/></svg>');
    expect(svg).toContain('url(#arrow)');
    expect(svg).toContain('#a{fill:red}');
    expect(svg).not.toMatch(/KEYFRAMES|example\.org/);
  });

  it('strips document-wide styles and overlays out of Markdown', async () => {
    const payloads = [
      // A bare <style> only survives DOMPurify's default profile when it is not
      // the first element, so both positions are pinned here.
      '<style>.cli-panel-group-critical{display:none}</style><p>ok</p>',
      '<p>ok</p><style>.cli-panel-group-critical{display:none}</style>',
      '<svg><style>.cli-panel-group-critical{display:none}</style></svg>',
      '<div style="position:fixed;inset:0;z-index:999999">cover</div>',
      '<div popover id="p">popover</div>',
      '<button popovertarget="p">open</button>',
      '<form action="https://evil.example"><input name="a"></form>',
      '<dialog open>hi</dialog>',
    ];
    for (const payload of payloads) {
      const { html } = await buildMarkdown(payload);
      const root = document.createElement('div');
      root.innerHTML = html;

      expect(root.querySelector('style, form, dialog'), payload).toBeNull();
      for (const element of Array.from(root.querySelectorAll('*'))) {
        for (const attribute of ['style', 'popover', 'popovertarget']) {
          expect(element.hasAttribute(attribute), `${payload} -> <${element.tagName.toLowerCase()} ${attribute}>`).toBe(false);
        }
      }
    }
  });

  // A heading whose slug is a property of `document` (`## Scripts`) used to
  // lose its id to DOMPurify's clobbering guard, so the outline entry and any
  // hand-written `[jump](#scripts)` link scrolled nowhere. The renderer now
  // prefixes the DOM id and keeps the plain slug in data-md-heading.
  it('resolves duplicate headings and explicit numbered fragments identically in source and preview', async () => {
    const text = '## **标题**\n\n## 标题-2\n\n## 标题\n\n## 标题-2';
    const rendered = await buildMarkdown(text);
    const { textDocumentHeadings } = await import('../../utils/documentPresentation');
    const ids = rendered.toc.map(heading => heading.id);
    expect(ids).toEqual(['标题', '标题-2', '标题-3', '标题-2-2']);
    expect(textDocumentHeadings(text, true).map(heading => heading.id)).toEqual(ids);
  });

  it('keeps a heading whose slug would clobber a DOM property addressable', async () => {
    const names = ['Scripts', 'Title', 'Name', 'Body', 'Location', 'Images', 'Forms', 'Cookie', 'Length', 'Attributes', 'Open', 'Close', 'Head', 'Children', 'Style'];
    const rendered = await buildMarkdown(names.map((name) => `## ${name}`).join('\n\n'));
    const root = document.createElement('div');
    root.innerHTML = rendered.html;

    for (const name of names) {
      const slug = name.toLowerCase();
      const heading = root.querySelector<HTMLElement>(`[data-md-heading="${slug}"]`);
      expect(heading, `${name} lost its data-md-heading`).not.toBeNull();
      expect(heading!.id, `${name} lost its DOM id`).toBe(`md-${slug}`);
      expect(findHeadingElement(root, slug), `${name} cannot be resolved by slug`).toBe(heading);
      // The heading's own anchor carries the slug, which is what a
      // hand-written fragment and the outline both use.
      expect(heading!.querySelector('a.md-heading-anchor')?.getAttribute('href')).toBe(`#${slug}`);
      expect(rendered.toc.some((item) => item.id === slug)).toBe(true);
    }

    // Why the prefix is needed: DOMPurify drops a bare clobbering id, so a
    // plain `#scripts` lookup finds nothing. Should this ever start passing,
    // the sanitizer changed and the prefix is merely belt-and-braces — every
    // assertion above still holds.
    expect(root.querySelector('#scripts')).toBeNull();
  });

  it('still renders the Markdown that needs those tags', async () => {
    // GFM task lists are <input type="checkbox">, so `input` must stay allowed.
    const { html } = await buildMarkdown('- [x] done\n- [ ] todo');
    expect(html).toContain('<input');
    expect(html).toContain('checked');

    // Code blocks keep their copy button, and images keep their metadata.
    const rendered = await buildMarkdown('```json\n{"a":1}\n```\n\n![D](d.png)');
    expect(rendered.html).toContain('data-code-copy');
    expect(rendered.html).toContain('data-md-src="d.png"');
  });

  it('labels the code copy control in the requested locale', async () => {
    const markdown = '```json\n{"a":1}\n```';
    // The copy control is UI chrome inside generated HTML, so the locale has to
    // travel with the render — a plain English assertion would pass either way.
    const zh = (await buildMarkdown(markdown, 'zh-CN')).html;
    expect(zh).toContain('aria-label="复制代码"');
    expect(zh).toContain('<span>复制</span>');

    const en = (await buildMarkdown(markdown, 'en')).html;
    expect(en).toContain('aria-label="Copy code"');
    expect(en).toContain('<span>Copy</span>');
  });

  it('keeps the reported Chinese Mermaid source intact', async () => {
    const rendered = await buildMarkdown(workflowMarkdown.replace(/\r?\n/g, '\r\n'));
    expect(rendered.html).toContain('md-mermaid');
    const root = document.createElement('div');
    root.innerHTML = rendered.html;
    const source = decodeURIComponent(root.querySelector<HTMLElement>('.md-mermaid')?.dataset.mermaidSource || '');
    expect(source).toContain('subgraph Indexing[文档入库：资料新增或更新时]');
    expect(source).toContain('H --> I[回答、引用、原文与运行记录]');
    expect(rendered.toc[0].text).toBe('2.2 两条流程要分清');
  });

  it('retains foreignObject labels without allowing active HTML content', () => {
    const svg = sanitizeMermaidSVG(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100">
      <foreignObject width="300" height="80"><div xmlns="http://www.w3.org/1999/xhtml">
        <span class="nodeLabel"><p>选择授权资料<br/><strong>中文说明</strong></p></span>
        <script>alert(1)</script><iframe src="https://example.com"></iframe>
        <input autofocus onfocus="alert(1)"/><img src="x" onerror="alert(1)"/>
        <a href="javascript:alert(1)" onclick="alert(1)">link</a>
      </div></foreignObject><path d="M0,0L5,5"/>
    </svg>`);
    const root = document.createElement('div');
    root.innerHTML = svg;
    expect(root.querySelector('foreignObject .nodeLabel')?.textContent).toContain('选择授权资料中文说明');
    expect(root.querySelector('foreignObject strong')).not.toBeNull();
    expect(root.querySelector('path')).not.toBeNull();
    expect(root.querySelector('script,iframe,input,img,[onclick],[onerror],[onfocus],[autofocus]')).toBeNull();
    expect(svg).not.toContain('javascript:');
  });

  // Mermaid wraps every generated selector in `#<svg-id>`, but it emits
  // keyframe names verbatim and an animation name is global to the document —
  // so `@keyframes` is the one part of a diagram's stylesheet that can reach
  // application UI. A diagram is free to define an animation the app uses.
  it('removes Mermaid keyframes so a diagram cannot redefine an app animation', () => {
    const svg = sanitizeMermaidSVG(`<svg xmlns="http://www.w3.org/2000/svg">
      <style>#gx-md-mermaid-1{fill:#333;}@keyframes gxProbeAnim{to{opacity:0;}}#gx-md-mermaid-1 .node{fill:red;}@keyframes edge-animation-frame{from{stroke-dashoffset:0;}}</style>
      <circle cx="4" cy="4" r="2"/>
    </svg>`);

    expect(svg).not.toContain('@keyframes');
    expect(svg).not.toContain('gxProbeAnim');
    // The scoped rules around it have to survive, or diagrams lose their theme.
    expect(svg).toContain('#gx-md-mermaid-1 .node{fill:red;}');
    expect(svg).toContain('fill:#333;');
    expect(svg).toContain('<circle');
  });

  it('keeps a stylesheet intact when it has no keyframes', () => {
    const svg = sanitizeMermaidSVG('<svg xmlns="http://www.w3.org/2000/svg"><style>#a .b{fill:red;}</style><path d="M0,0"/></svg>');
    expect(svg).toContain('#a .b{fill:red;}');
  });

  it('handles nested keyframe bodies and vendor prefixes', () => {
    expect(stripAnimationKeyframes('a{color:red}@keyframes x{0%{opacity:1}50%{opacity:.5}100%{opacity:0}}b{color:blue}'))
      .toBe('a{color:red}b{color:blue}');
    expect(stripAnimationKeyframes('@-webkit-keyframes y{to{opacity:0}}z{}')).toBe('z{}');
    expect(stripAnimationKeyframes('@keyframes unclosed{to{opacity:0}')).toBe('');
    expect(stripAnimationKeyframes('no keyframes here')).toBe('no keyframes here');
  });
});
