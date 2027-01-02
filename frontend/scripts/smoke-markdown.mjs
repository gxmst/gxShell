// Real Mermaid + Chromium layout; all Wails APIs and files are isolated mocks.
/* global window, document */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sample = await readFile(join(root, 'src/test/fixtures/mermaid-workflows.md'), 'utf8');
const source = sample.split('```mermaid')[1].split('```')[0].trim().replace(/\r\n/g, '\n');
const out = await mkdtemp(join(tmpdir(), 'gxshell-markdown-'));
const production = process.argv.includes('--preview');
const server = production
  ? await preview({ root, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
  : await createServer({ root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
if (!production) await server.listen();
let browser;
let page;
try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  context.setDefaultTimeout(30000);
  context.setDefaultNavigationTimeout(30000);
  await context.addInitScript(({ sample }) => {
    const events = new Map();
    window.mdSmokeEmit = (name, data) => { for (const callback of events.get(name) || []) callback(data); };
    window.mdSmokeClipboard = '';
    const settings = {
      themeName: 'Light', language: 'zh-CN', highlightLevel: 'off', highlightRules: [], monitorEnabled: false, monitorIntervalSec: 5, connectionTimeout: 15,
      sidebarWidth: 290, sidebarSplitPct: 45, smartHighlight: true, restoreWorkspace: false, cliServerEnabled: false, updateCheckEnabled: false,
      ai: { provider: '', apiKey: '', endpoint: '', model: '' }, sessionLog: { enabled: false, timestamps: true, maxFileMb: 10, maxSessionMb: 100 },
      terminal: { fontFamily: 'Consolas, monospace', fontSize: 14, lineHeight: 1.25, cursorStyle: 'block', cursorBlink: true, themeName: 'Light', backgroundOpacity: 1, scrollbackLines: 5000 },
    };
    const files = {
      '/workflows.md': sample,
      '/errors.md': '# Errors\n\n```mermaid\nflowchart TD\n A[broken --> B\n```\n\n正文仍可阅读。\n\n```mermaid\nsequenceDiagram\n participant A as 用户\n participant B as 服务\n A->>B: 提问\n B-->>A: 回答\n```',
      '/wide.md': '# Wide diagram\n\n```mermaid\nflowchart LR\n A[开始] --> B[提取文本] --> C[分块] --> D[向量化] --> E[索引] --> F[检索] --> G[模型] --> H[检查引用] --> I[回答]\n```',
      '/writing.md': [
        '\ufeff# 旅行手记', '同一段话', '同一段话', '第一站，打开 [行程](stops.md#第二站)。',
        '- [ ] 查阅路线', '| 项目 | 进度 |\n| --- | --- |\n| 地图 | 待办 |', '公式 $E=mc^2$。',
        '![车站|120](assets/station.png)', '~~~md\n![例子](assets/station.png)\n~~~',
        '~~~mermaid\nflowchart LR\n A[出发] --> B[到达]\n~~~', '<script>window.fromSource = true</script>',
      ].join('\n\n'),
      '/stops.md': '# 行程\n\n' + '在路上。\n\n'.repeat(60) + '## 第二站\n\n' + '继续向前。\n\n'.repeat(40),
      '/other.md': '# Other\n\n普通文档内容。',
      '/images.md': '![首图](first.png)\n\n' + '正文段落。\n\n'.repeat(100) + '![尾图](last.png)',
      '/code.md': '> ```json\n> {"nested":true}\n> ```',
      '/editing.md': '# 重复段落\r\n\r\n同一段话\r\n\r\n同一段话',
      '/pie.md': '# Checks\n\n```mermaid\npie title Checks\n  "Passed" : 4\n  "Pending" : 1\n```',
      ...Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`/note-${index}.md`, `# Note ${index}\n\n用于检查长文件列表的自动定位。`])),
      '/labels.md': '# Label variants\n\n```mermaid\nflowchart LR\n A["中文<br/>换行"] -->|证据| B["`**模型** 回答`"]\n```\n\n```mermaid\nstateDiagram-v2\n state "中文状态" as Ready\n [*] --> Ready\n Ready --> [*]\n```\n\n```mermaid\nclassDiagram\n class Document["文档"]\n class Answer["回答"]\n Document --> Answer : 引用\n```',
    };
    const versions = {};
    window.mdSmokeUpdate = (path, content) => {
      files[path] = content;
      versions[path] = (versions[path] || 1) + 1;
      window.dispatchEvent(new window.Event('focus'));
    };
    const drafts = {};
    const history = {};
    window.mdSmokeFiles = files;
    window.mdSmokeDrafts = drafts;
    window.mdSmokeReads = [];
    window.mdSmokeImages = [];
    const readerFiles = ['/reader.md'];
    files['/reader.md'] = [
      '# 城市漫步手记', '一月的清晨，从江边的旧车站出发，沿着河岸向东走。',
      '## 今日路线', '穿过 **滨江公园**，再到老街喝一杯热茶。全程约 \x606 km\x60，预留两小时慢慢走。',
      '> 途经图书馆时，记得归还上次借的书。',
      '## 途中记录', '- 清晨的轮渡每十分钟一班。\n- 在桥头向右转，沿石阶下到亲水步道。',
    ].join('\n\n');
    const app = {
      GetReaderFile: () => readerFiles.shift() || '',
      CloseConnectionWindow: () => {
        if (window.rejectReaderClose) return Promise.reject(new Error('Reader close failed'));
        window.readerClosed = true;
      },
      ShowWorkbench: () => { window.workbenchShown = true; },
      GetSettings: () => settings, UpdateSettings: (value) => Object.assign(settings, value), GetVersion: () => '1.8.0', GetStartupFile: () => '',
      ListProfiles: () => [], ListCommands: () => [], ListSessions: () => [], GetAppInfo: () => ({ dataDir: 'isolated-smoke-data' }),
      ReadLocalFile: (path) => {
        window.mdSmokeReads.push(path);
        return { content: files[path], version: String(versions[path] || 1) };
      },
      ListTextFilesInDir: () => Object.keys(files), RestoreTextFiles: (paths) => paths,
      ReadLocalMarkdownResourceDataURL: (_path, href) => {
        window.mdSmokeImages.push(href);
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      },
      CheckLocalFileVersion: (path, version) => String(versions[path] || 1) !== version,
      WriteLocalFile: (path, content, version) => {
        if (String(versions[path] || 1) !== version) return { conflict: true, version: String(versions[path] || 1) };
        (history[path] ??= []).unshift({ content: files[path], version });
        files[path] = content;
        versions[path] = (versions[path] || 1) + 1;
        return { saved: true, version: String(versions[path]) };
      },
      ResolveLocalMarkdownLink: (_path, href) => '/' + href.split('#')[0],
      SearchMarkdownFolder: (_path, query) => ({
        hits: files['/writing.md'].split('\n').flatMap((line, index) => line === query
          ? [{ path: '/writing.md', line: index + 1, before: '', match: query, after: '' }] : []),
        skipped: 0, limited: false,
      }),
      ListMarkdownHistory: path => (history[path] || []).map((entry, index) => ({
        id: String(index), savedAt: '2026-12-30T13:44:35Z', size: entry.content.length,
      })),
      ReadMarkdownHistory: (path, id) => history[path][Number(id)],
      ListMarkdownImages: () => [{ path: 'assets/station.png', size: 2048 }, { path: 'assets/next (2).png', size: 4096 }],
      ExportMarkdownHTML: (title, html) => { window.mdSmokeExport = { title, html }; return '/writing.html'; },
      ReadMarkdownDraft: path => drafts[path] || null,
      SaveMarkdownDraft: (path, content, version) => { drafts[path] = { content, version }; },
      DeleteMarkdownDraft: path => {
        delete drafts[path];
        if (window.openDuringDiscard && path === '/other.md') window.mdSmokeEmit('file:open-external', '/editing.md');
      },
      SaveMarkdownImage: (path, mime, data) => {
        if (path !== '/editing.md' || mime !== 'image/png' || !data.startsWith('iVBOR')) throw new Error('Unexpected image');
        return 'assets/image-test.png';
      },
      CreateMarkdownFile: (content, copyOf) => {
        const path = copyOf ? '/copy.md' : '/new.md';
        files[path] = content;
        return path;
      },
      IsTextContextMenuRegistered: () => false, IsWindowMaximised: () => false,
    };
    window.go = { app: { App: new Proxy(app, { get: (target, key) => (...args) => Promise.resolve(target[key] ? target[key](...args) : /^List|^Read/.test(String(key)) ? [] : undefined) }) } };
    window.runtime = new Proxy({
      ClipboardSetText: (text) => { window.mdSmokeClipboard = text; return true; },
      EventsOnMultiple: (name, callback) => {
        const list = events.get(name) || new Set(); list.add(callback); events.set(name, list);
        if (name === 'file:open-external') window.mdSmokeReady = true;
        return () => list.delete(callback);
      },
    }, { get: (target, key) => target[key] || (() => undefined) });
  }, { sample });
  page = await context.newPage();
  const errors = [];
  const scripts = new Set();
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('.js')) scripts.add(path.split('/').pop());
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.mdSmokeReady, null, { timeout: 30000 });
  const open = async (path) => {
    await page.evaluate((path) => window.mdSmokeEmit('file:open-external', path), path);
    await page.waitForFunction((path) => document.querySelector('.markdown-viewer[data-active="true"]')?.getAttribute('data-document-path') === path, path);
  };
  const active = () => page.locator('.markdown-viewer[data-active="true"]');
  const drawing = () => active().locator('.md-diagram-svg > svg').first();
  const navigation = page.locator('.activity-rail');
  const setSidebarCollapsed = async (collapsed) => {
    const toggle = navigation.locator('button[aria-expanded]');
    if (await toggle.getAttribute('aria-expanded') === String(collapsed)) await toggle.click();
    await page.waitForFunction((collapsed) => document.querySelector('.app-shell').dataset.collapsed === String(collapsed), collapsed, { timeout: 30000 });
    await page.locator('.workspace').evaluate(async (node) => {
      await Promise.all(node.getAnimations().map((animation) => animation.finished));
    });
  };
  const assertNavigationVisible = async (scenario) => {
    const state = await navigation.evaluate((nav) => {
      const rail = nav.closest('.left-rail');
      const bounds = rail.getBoundingClientRect();
      return {
        scrollLeft: rail.scrollLeft,
        scrollTop: rail.scrollTop,
        buttons: [...nav.querySelectorAll('button')].map((button) => {
          const box = button.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          return {
            name: button.getAttribute('aria-label'),
            reachable: box.width > 0 && box.height > 0
              && box.left >= bounds.left && box.right <= bounds.right
              && box.top >= bounds.top && box.bottom <= bounds.bottom
              && button.contains(document.elementFromPoint(x, y)),
          };
        }),
      };
    });
    assert(state.scrollLeft === 0 && state.scrollTop === 0 && state.buttons.length >= 6 && state.buttons.every((button) => button.reachable), `${scenario}: ${JSON.stringify(state)}`);
  };
  const assertCurrentFileVisible = async () => {
    await page.waitForFunction(() => {
      const list = document.querySelector('.text-file-section-current .text-file-list');
      const current = list?.querySelector('[aria-current="page"]');
      if (!current || !list.clientHeight) return false;
      const row = current.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      return row.top >= bounds.top - 1 && row.bottom <= bounds.top + list.clientHeight + 1;
    }, null, { timeout: 30000 });
  };
  const labels = ['文档入库：资料新增或更新时', '选择授权资料', '提取和清理文本', '分块并保留来源', '建立检索索引', '在线问答：用户提问时', '用户问题', '在可见范围内检索', '挑选证据并控制长度', '问题与证据送入模型', '回答、引用、原文与运行记录'];
  await setSidebarCollapsed(true);
  await assertNavigationVisible('Collapsed sidebar before opening Markdown');
  if (production) {
    await open('/other.md');
    await active().getByText('普通文档内容。', { exact: true }).waitFor();
    const eager = [...scripts].filter(name => /^(xterm|terminalRuntime|re2js|mermaid[.-]|markdownHighlight-|SourceEditor-)/.test(name));
    assert.deepEqual(eager, [], 'Plain Markdown loaded terminal, editor, highlighting or diagram code');
  }
  await open('/images.md');
  await active().locator('img[alt="首图"][data-md-loaded="true"]').waitFor({ state: 'attached' });
  assert.deepEqual(await page.evaluate(() => window.mdSmokeImages), ['first.png']);
  await active().locator('img[alt="尾图"]').scrollIntoViewIfNeeded();
  await active().locator('img[alt="尾图"][data-md-loaded="true"]').waitFor({ state: 'attached' });
  assert.deepEqual(await page.evaluate(() => window.mdSmokeImages), ['first.png', 'last.png']);
  await open('/code.md');
  await active().locator('.md-code-block .hljs-attr').waitFor();
  if (production) assert([...scripts].some(name => name.startsWith('markdownHighlight-')));
  await open('/workflows.md');
  await active().locator('.md-mermaid[data-md-rendered="true"]').waitFor({ timeout: 30000 });
  await assertNavigationVisible('Opening Markdown with the sidebar collapsed');
  await page.screenshot({ path: join(out, 'sidebar-collapsed-document.png'), animations: 'disabled' });
  await setSidebarCollapsed(false);
  await assertCurrentFileVisible();
  await open('/note-39.md');
  await assertCurrentFileVisible();
  assert(await page.locator('.text-file-section-current .text-file-list').evaluate((list) => list.scrollTop > 0), 'Current file at the end of a long folder is not revealed');
  await assertNavigationVisible('Revealing a document at the end of a long folder');
  await setSidebarCollapsed(true);
  await open('/workflows.md');
  await assertNavigationVisible('Switching documents with the sidebar collapsed');
  await setSidebarCollapsed(false);
  await assertCurrentFileVisible();
  for (const [theme, width, height] of [['Light', 1440, 960], ['Dark', 1440, 960], ['Light', 900, 700], ['Light', 540, 720]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate((theme) => document.querySelector('.app-shell').setAttribute('data-theme', theme), theme);
    await active().locator(`.md-diagram[data-theme-mode="${theme === 'Dark' ? 'dark' : 'default'}"] .md-diagram-svg > svg`).waitFor();
    await page.waitForTimeout(150);
    const text = await drawing().evaluate((svg) => svg.textContent.replace(/\s/g, ''));
    for (const label of labels) assert(text.includes(label), `${theme} ${width}px missing label: ${label}`);
    const textBoxes = await drawing().locator('text').evaluateAll((nodes) => nodes.filter((node) => node.textContent.trim()).map((node) => { const box = node.getBoundingClientRect(); return { text: node.textContent, width: box.width, height: box.height }; }));
    assert(textBoxes.length >= 11 && textBoxes.every((box) => box.width > 0 && box.height > 0), JSON.stringify(textBoxes));
    assert(await active().locator('.md-mermaid').evaluate((card) => card.scrollWidth <= card.clientWidth + 1), `Diagram card overflows at ${width}px`);
    assert(await active().locator('.markdown-viewer-toolbar').evaluate((bar) => bar.scrollWidth <= bar.clientWidth + 1), `Document toolbar overflows at ${width}px`);
    await page.screenshot({ path: join(out, `workflows-${theme}-${width}.png`), animations: 'disabled' });
    if (width === 540) {
      assert.equal(await active().locator('.markdown-viewer-outline').count(), 0, 'Narrow reading area has a duplicate outline');
      const outlineToggle = page.locator('.document-panel-outline .document-section-toggle');
      await outlineToggle.click();
      await page.locator('.document-panel-outline-list').waitFor({ state: 'hidden' });
      await outlineToggle.click();
      await page.locator('.document-panel-outline-list').waitFor();
    }
    await assertNavigationVisible(`${theme} ${width}px expanded sidebar`);
    await setSidebarCollapsed(true);
    await open('/note-39.md');
    await assertNavigationVisible(`${theme} ${width}px collapsed sidebar`);
    await open('/workflows.md');
    await setSidebarCollapsed(false);
    await assertCurrentFileVisible();
    await assertNavigationVisible(`${theme} ${width}px expanded after switching documents`);
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  const firstId = await drawing().getAttribute('id');
  await active().getByRole('button', { name: '放大图表', exact: true }).click();
  assert.equal(await drawing().getAttribute('id'), firstId, 'Zoom rerendered Mermaid');
  await active().getByRole('button', { name: '复制图表源码', exact: true }).click();
  assert.equal((await page.evaluate(() => window.mdSmokeClipboard)).replace(/\r\n/g, '\n').trim(), source);
  await active().getByTitle('查看图表源码', { exact: true }).click();
  assert.equal((await active().getByLabel('图表源码', { exact: true }).textContent()).trim(), source);
  await active().getByTitle('查看图表源码', { exact: true }).click();
  await active().locator('.md-diagram-viewport').evaluate((node) => { node.scrollTop = 120; });
  const inlineHeight = await active().locator('.md-mermaid').evaluate((node) => node.clientHeight);
  await active().getByRole('button', { name: '展开图表', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Mermaid 图表 1', exact: true });
  await dialog.waitFor();
  assert.equal(await page.locator('.md-diagram-svg > svg').count(), 1, 'Expanded graph duplicates SVG IDs');
  assert((await dialog.boundingBox()).width > 1000, 'Diagram expansion is too narrow');
  assert.equal(await active().locator('.md-mermaid').evaluate((node) => node.clientHeight), inlineHeight, 'Opening a diagram changes the document height');
  await page.screenshot({ path: join(out, 'workflows-expanded.png'), animations: 'disabled' });
  await dialog.getByRole('region', { name: '图表，可滚动查看' }).focus();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('.markdown-viewer[data-active="true"] .md-diagram-viewport').scrollTop === 120, null, { timeout: 30000 });
  await active().getByRole('button', { name: '查找', exact: true }).click();
  await active().getByPlaceholder('查找').fill('检索');
  await active().locator('.markdown-search-count', { hasText: '1/2' }).waitFor();
  await active().getByPlaceholder('查找').press('Escape');
  await active().getByRole('button', { name: '排版', exact: true }).click();
  const zoom = active().getByLabel('文档缩放', { exact: true });
  await zoom.fill('1.5');
  await active().getByRole('button', { name: '重置文档缩放' }).click();
  assert.equal(await zoom.inputValue(), '1');
  assert.equal(await active().locator('.md-document').evaluate((node) => node.style.zoom), '1');
  await page.keyboard.press('Escape');
  const cachedId = await drawing().getAttribute('id');
  await open('/other.md');
  await active().getByText('普通文档内容。', { exact: true }).waitFor();
  await open('/workflows.md');
  await active().locator('.md-mermaid[data-md-rendered="true"]').waitFor();
  assert.equal(await drawing().getAttribute('id'), cachedId, 'Tab reactivation rerenders the same diagram');

  await open('/wide.md');
  await active().locator('.md-mermaid[data-md-rendered="true"]').waitFor();
  await active().getByTitle('原始大小（100%）').click();
  assert(await active().locator('.md-diagram-viewport').evaluate((node) => node.scrollWidth > node.clientWidth), 'Wide diagram cannot scroll at 100%');
  await active().getByRole('button', { name: '适应宽度' }).click();
  await page.waitForTimeout(100);
  assert(await active().locator('.md-diagram-viewport').evaluate((node) => node.scrollWidth <= node.clientWidth + 1), 'Fit width still overflows');
  await page.screenshot({ path: join(out, 'wide-fit.png'), animations: 'disabled' });

  await open('/errors.md');
  await active().getByText('图表解析失败', { exact: true }).waitFor();
  await active().locator('.md-mermaid[data-md-rendered="true"]').waitFor();
  await active().getByText('正文仍可阅读。', { exact: true }).waitFor();
  assert.equal(await page.locator('.md-mermaid-measure').count(), 0, 'Render container leaked');
  assert((await active().locator('.md-diagram-source').textContent()).includes('A[broken --> B'));
  await active().getByRole('button', { name: '重试', exact: true }).click();
  await active().getByText('图表解析失败', { exact: true }).waitFor();
  await page.screenshot({ path: join(out, 'parse-error.png'), animations: 'disabled' });
  await open('/labels.md');
  await page.waitForFunction(() => document.querySelectorAll('.markdown-viewer[data-active="true"] .md-mermaid[data-md-rendered="true"]').length === 3, null, { timeout: 30000 });
  const variantText = (await active().locator('.md-diagram-svg').allTextContents()).join('').replace(/\s/g, '');
  for (const label of ['中文', '换行', '模型', '回答', '中文状态', '文档', '引用']) assert(variantText.includes(label), `Missing variant label: ${label}`);
  await page.screenshot({ path: join(out, 'label-variants.png'), animations: 'disabled' });
  await setSidebarCollapsed(true);
  await page.reload();
  await page.waitForFunction(() => window.mdSmokeReady, null, { timeout: 30000 });
  await page.waitForFunction(() => window.mdSmokeReads.length > 0);
  assert.equal(new Set(await page.evaluate(() => window.mdSmokeReads)).size, 1, 'Restoring hidden tabs read their contents');
  await open('/workflows.md');
  await active().locator('.md-mermaid[data-md-rendered="true"]').waitFor({ timeout: 30000 });
  await assertNavigationVisible('Restored collapsed sidebar');
  await navigation.getByRole('button', { name: '文档', exact: true }).click();
  await setSidebarCollapsed(false);
  await assertCurrentFileVisible();
  await navigation.getByRole('button', { name: '连接', exact: true }).click();
  await page.locator('.side-content[data-section="connections"]').waitFor();
  await navigation.getByRole('button', { name: '文档', exact: true }).click();
  await assertCurrentFileVisible();
  await assertNavigationVisible('Navigating between connections and documents');
  await open('/pie.md');
  await active().locator('.md-mermaid[data-md-rendered="true"]').waitFor();
  assert.match(await drawing().textContent(), /Passed/);
  await open('/editing.md');
  await active().getByText('同一段话', { exact: true }).last().dblclick({ position: { x: 1, y: 12 } });
  const editor = active().locator('.cm-content[contenteditable="true"]');
  await editor.waitFor();
  await page.keyboard.insertText('最后的');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.mdSmokeFiles['/editing.md'].endsWith('同一段话\r\n\r\n最后的同一段话'));
  await page.keyboard.insertText('一行');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.mdSmokeFiles['/editing.md'].endsWith('最后的一行同一段话'));
  await page.keyboard.press('Escape');
  await active().getByText('最后的一行同一段话', { exact: true }).waitFor();
  const lastParagraph = active().getByText('最后的一行同一段话', { exact: true });
  const point = await lastParagraph.evaluate(node => {
    const range = document.createRange();
    range.setStart(node.firstChild, 3);
    range.setEnd(node.firstChild, 4);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 1, y: rect.top + rect.height / 2 };
  });
  await page.mouse.dblclick(point.x, point.y);
  await editor.waitFor();
  await active().getByText('第 5 行，第 4 列', { exact: true }).waitFor();
  await page.keyboard.press('Control+z');
  assert(!(await editor.textContent()).includes('最后的一行'), 'Undo history lost across reading mode');
  await page.keyboard.press('Control+Shift+z');
  assert((await editor.textContent()).includes('最后的一行'), 'Redo history lost across reading mode');
  await editor.evaluate(node => {
    const transfer = new window.DataTransfer();
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    transfer.items.add(new window.File([bytes], '截图.png', { type: 'image/png' }));
    node.dispatchEvent(new window.ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
  });
  await page.waitForFunction(() => window.mdSmokeDrafts['/editing.md']?.content.includes('![截图](assets/image-test.png)'));
  await page.keyboard.press('Control+Shift+s');
  await active().locator('.md-document img[alt="截图"]').waitFor({ state: 'attached' });
  assert(await page.evaluate(() => window.mdSmokeFiles['/copy.md'] === window.mdSmokeDrafts['/editing.md'].content));
  await open('/editing.md');
  await editor.waitFor();
  await active().getByRole('button', { name: '源码', exact: true }).click();
  await active().locator('.source-editor[data-presentation=code]').waitFor();
  assert((await editor.textContent()).includes('assets/image-test.png'));
  await page.evaluate(() => window.mdSmokeUpdate('/editing.md', '外部版本\n'));
  await active().getByRole('button', { name: '查看差异' }).click();
  const comparison = page.getByRole('dialog', { name: '文件已在磁盘上被修改' });
  await comparison.locator('.diff-line-remove', { hasText: '外部版本' }).waitFor();
  await comparison.locator('.diff-line-add', { hasText: 'assets/image-test.png' }).waitFor();
  await page.screenshot({ path: join(out, 'external-comparison.png'), animations: 'disabled' });
  await comparison.getByRole('button', { name: '继续编辑' }).click();
  await comparison.waitFor({ state: 'hidden' });
  assert((await editor.textContent()).includes('assets/image-test.png'));
  assert.equal(await page.evaluate(() => window.mdSmokeFiles['/editing.md']), '外部版本\n');
  await editor.focus();
  await page.keyboard.press('Control+s');
  await comparison.getByRole('button', { name: '使用磁盘上的版本' }).click();
  await comparison.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !window.mdSmokeDrafts['/editing.md']);
  assert((await editor.textContent()).includes('外部版本'));
  await page.getByRole('button', { name: '新建 Markdown 文档', exact: true }).click();
  await page.locator('.markdown-viewer[data-document-path="/new.md"] .cm-content[contenteditable="true"]').waitFor();
  await checkWriting(open, active, editor);
  if (process.argv.includes('--benchmark')) await benchmarkOpening();
  await checkReader(scripts);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ status: 'passed', mode: production ? 'production' : 'development', screenshots: out, checks: [
    ...(production ? ['plain Markdown defers terminal, editor, highlighting and diagram scripts'] : []),
    'standalone reader startup, outline, click to write, reopen, dirty close and workbench handoff',
    'viewport image reads', 'nested code highlighting', 'external comparison, keep editing and reload',
    'lazy workspace restore', 'paragraph editing, repeated saves and Escape', 'image paste, draft, copy and new tab',
    'folder line match, linked heading, table navigation, slash and selection commands, task and image edits',
    'regular expression replacement, draft preview, history undo, asset references, offline HTML, PDF and print cleanup',
    '11 Chinese flowchart labels', 'paper and diagram theme changes', '1440/900/540px reading',
    '420px document drawer, stacked editing and sidebar preference',
    'navigation remains reachable when opening/switching documents with a collapsed sidebar', 'long-folder current-file reveal after expansion',
    'restored sidebar and navigation between sections', 'sidebar outline navigation and folding', 'independent diagram zoom', 'copy source',
    'expanded dialog and scroll restoration', 'document search and zoom reset', 'cached diagrams across tab switches', 'wide diagram scrolling and fit',
    'parse-error source and retry', 'sequence/state/class diagrams and multiline labels', 'pie diagram', 'render container cleanup',
  ] }));
} catch (error) {
  if (page) await page.screenshot({ path: join(out, 'failure.png'), animations: 'disabled' }).catch(() => undefined);
  console.error(JSON.stringify({ status: 'failed', screenshots: out }));
  throw error;
} finally {
  if (browser) await browser.close();
  if (production) {
    await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
  } else await server.close();
}

async function checkReader(scripts) {
  await page.setViewportSize({ width: 1040, height: 760 });
  await page.addInitScript(() => {
    window.localStorage.setItem('gx:workspaceLocalFiles', '["/other.md"]');
    window.localStorage.removeItem('gx:documentAppearance');
  });
  scripts.clear();
  await page.goto(new URL('?reader=1', server.resolvedUrls.local[0]).href);
  const current = page.locator('.markdown-viewer[data-active=true]');
  await current.locator('.md-document h1').waitFor();
  if (production) assert.deepEqual([...scripts].filter(name => /^(App-|xterm|terminalRuntime|mermaid[.-]|SourceEditor-)/.test(name)), []);
  assert.deepEqual(await page.evaluate(() => window.mdSmokeReads), ['/reader.md']);
  await page.screenshot({ path: join(out, 'reader.png') });
  await page.getByRole('button', { name: '显示侧栏', exact: true }).click();
  await page.locator('.document-panel-heading').last().click();
  await page.screenshot({ path: join(out, 'reader-outline.png') });
  await current.locator('.md-document p').first().click();
  await current.locator('.cm-content[contenteditable=true]').waitFor();
  await page.keyboard.insertText('阅读器草稿');
  await current.locator('.source-editor-status-dirty').waitFor();
  await page.evaluate(() => window.mdSmokeEmit('file:open-external', '/other.md'));
  await current.getByText('普通文档内容。').waitFor();
  await current.getByText('普通文档内容。').click();
  await current.locator('.cm-content[contenteditable=true]').waitFor();
  await page.keyboard.insertText('第二份草稿');
  await current.locator('.source-editor-status-dirty').waitFor();
  await page.evaluate(() => window.mdSmokeEmit('file:open-external', '/reader.md'));
  await current.locator('.cm-line').filter({ hasText: '阅读器草稿' }).waitFor();
  assert.equal(await page.locator('.reader-tab').count(), 2);
  await page.getByRole('button', { name: '打开工作台' }).click();
  assert(await page.evaluate(() => window.workbenchShown));
  await page.evaluate(() => window.mdSmokeEmit('connection:close-requested'));
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert(!await page.evaluate(() => window.readerClosed));
  await page.evaluate(() => window.mdSmokeEmit('connection:close-requested'));
  await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('dialog').getByText('/other.md', { exact: true }).waitFor();
  assert(!await page.evaluate(() => window.readerClosed));
  await page.evaluate(() => { window.rejectReaderClose = true; });
  await page.getByRole('dialog').getByRole('button', { name: '不保存', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('Error: Reader close failed').waitFor();
  assert(!await page.locator('.reader-stage').evaluate(el => el.inert));
  await page.evaluate(() => {
    window.rejectReaderClose = false;
    window.openDuringDiscard = true;
    window.mdSmokeEmit('connection:close-requested');
  });
  await page.getByRole('dialog').getByRole('button', { name: '不保存', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.markdown-viewer[data-active=true]')?.dataset.documentPath === '/editing.md');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert(!await page.evaluate(() => window.readerClosed));
  await page.evaluate(() => window.mdSmokeEmit('connection:close-requested'));
  await page.waitForFunction(() => window.readerClosed);
  assert(!(await page.evaluate(() => window.mdSmokeFiles['/other.md'])).includes('第二份草稿'));
  assert((await page.evaluate(() => window.mdSmokeFiles['/reader.md'])).includes('阅读器草稿'));
  assert.equal(await page.evaluate(() => window.localStorage.getItem('gx:workspaceLocalFiles')), '["/other.md"]');
}

async function checkWriting(open, active, editor) {
  await page.setViewportSize({ width: 1440, height: 1080 });
  const button = name => active().getByRole('button', { name, exact: true });
  const sidebar = page.locator('.document-panel');
  const label = '搜索同目录 Markdown 正文';
  await sidebar.getByRole('button', { name: label }).click();
  const search = sidebar.getByRole('textbox', { name: label });
  await search.fill('同一段话');
  await search.press('Enter');
  await sidebar.locator('.md-folder-hit').nth(1).click();
  await page.waitForFunction(() => {
    const selection = window.getSelection();
    return selection.toString() === '同一段话' && Number(selection.anchorNode.parentElement.dataset.mdFrom)
      === window.mdSmokeFiles['/writing.md'].slice(1).lastIndexOf('同一段话');
  });
  await search.press('Escape');
  await button('写作').click();
  await editor.locator('.md-live-link').click({ modifiers: ['Control'] });
  await page.waitForFunction(() => {
    const heading = document.querySelector('.markdown-viewer[data-active=true] [data-md-heading="第二站"]');
    return heading && heading.getBoundingClientRect().top < window.innerHeight / 3;
  });
  await open('/writing.md');
  await editor.locator('.katex').waitFor();
  await editor.locator('.md-live-fence svg').waitFor();
  await page.screenshot({ path: join(out, 'writing.png'), animations: 'disabled' });
  const choosePaper = async paper => {
    await active().locator('.markdown-viewer-appearance-button').click();
    await active().getByRole('combobox', { name: '纸张主题' }).selectOption(paper);
    await page.keyboard.press('Escape');
  };
  await choosePaper('Dark');
  await editor.locator('.md-live-fence[data-theme-mode=dark] svg').waitFor();
  await choosePaper('auto');
  await editor.locator('.md-live-fence[data-theme-mode=default] svg').waitFor();
  await editor.locator('input.md-task').click();
  await editor.locator('td').last().click();
  await page.keyboard.insertText('完成');
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('下一项');
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\n\n/h2');
  await active().getByRole('menuitem', { name: '二级标题' }).waitFor();
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('计划');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await button('粗体 (Ctrl+B)').click();
  const handle = editor.locator('.md-live-image button');
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + 4, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + 64, box.y + 6, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press('Control+/');
  await active().locator('.source-editor[data-presentation=code]').waitFor();
  await page.keyboard.press('Control+h');
  await button('正则表达式').click();
  await active().getByPlaceholder('查找').fill('同一(段话)');
  await active().getByPlaceholder('替换').fill('两处$1');
  // Confirm while the worker is still computing the new backreference text.
  await active().getByPlaceholder('替换').press('Control+Enter');
  await active().locator('.markdown-search-count', { hasText: '0/0' }).waitFor();
  await page.keyboard.press('Escape');
  await button('阅读').click();
  await active().locator('h2 strong', { hasText: '计划' }).waitFor();
  await active().getByText('正在预览未保存的草稿').waitFor();
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.mdSmokeFiles['/writing.md'].includes('## **计划**'));
  const saved = await page.evaluate(() => window.mdSmokeFiles['/writing.md']);
  assert.equal(saved.charCodeAt(0), 0xfeff);
  assert.equal(saved.match(/两处段话/g)?.length, 2);
  assert(saved.includes('- [x] 查阅路线'));
  assert(saved.includes('| 地图 | 完成 |\n| 下一项 |  |'));
  assert(saved.includes('![车站|180](assets/station.png)'));

  const library = page.locator('.md-library');
  await button('文档操作').click();
  await button('本地历史版本').click();
  await library.locator('.md-library-list button').first().click();
  await page.getByRole('button', { name: '恢复为草稿' }).click();
  await editor.waitFor();
  await active().locator('.source-editor-status-dirty').waitFor();
  assert.equal(await page.evaluate(() => window.mdSmokeFiles['/writing.md']), saved);
  await page.keyboard.press('Control+z');
  await active().locator('.source-editor-status-dirty').waitFor({ state: 'hidden' });
  await button('文档操作').click();
  await button('文档图片').click();
  await library.getByRole('button', { name: '替换引用' }).click();
  await library.locator('.md-library-list button').last().click();
  await library.getByRole('button', { name: '替换 1 处引用' }).click();
  await button('源码').click();
  const text = await editor.textContent();
  assert(text.includes('![车站|180](assets/next%20%282%29.png)'));
  assert(text.includes('![例子](assets/station.png)'), 'A fenced example was rewritten as an image');
  await editor.focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.waitForFunction(() => window.getSelection().toString() === '*');
  await open('/stops.md');
  assert.equal(await page.evaluate(() => !!window.getSelection().anchorNode?.parentElement?.closest('.markdown-viewer[data-visible=false]')), false);
  await open('/writing.md');
  await page.waitForFunction(() => window.getSelection().toString() === '*');
  await button('文档操作').click();
  await button('导出 HTML').click();
  await page.waitForFunction(() => window.mdSmokeExport?.html);
  const { title, html } = await page.evaluate(() => window.mdSmokeExport);
  assert.equal(title, 'writing.md');
  assert(html.includes('Content-Security-Policy'));
  const exported = await page.context().newPage();
  await exported.setContent(html, { waitUntil: 'load' });
  assert.equal(await exported.locator('script,button,iframe,.md-heading-anchor').count(), 0);
  assert.equal(await exported.locator('math').count(), 1);
  const images = await exported.evaluate(() => Array.from(document.images, img => [img.src.split(',')[0], img.naturalWidth]));
  assert.equal(images.length, 2);
  assert(images.every(([src, width]) => src.startsWith('data:image/') && width > 0));
  assert.equal((await exported.pdf({ format: 'A4' })).subarray(0, 4).toString(), '%PDF');
  await exported.close();

  // Intercept the browser dialog at its normal entry point. The content and
  // afterprint cleanup are real, while this smoke never opens a system dialog.
  await page.evaluate(() => {
    const append = document.body.append;
    document.body.append = function (...nodes) {
      for (const frame of nodes) {
        if (frame.className !== 'md-print-frame') continue;
        document.body.append = append;
        frame.addEventListener('load', () => {
          frame.contentWindow.print = () => {
            window.mdPrinted = frame.contentDocument.querySelector('article h1')?.textContent;
            frame.contentWindow.dispatchEvent(new window.Event('afterprint'));
          };
        }, { capture: true });
      }
      append.apply(this, nodes);
    };
  });
  await page.keyboard.press('Control+p');
  await page.waitForFunction(() => window.mdPrinted === '旅行手记' && !document.querySelector('.md-print-frame'));
  assert.equal(await page.evaluate(() => window.mdSmokeFiles['/writing.md']), saved, 'Publishing changed the original');

  const preference = await page.evaluate(() => window.localStorage.getItem('gx:sidebarCollapsed'));
  await page.setViewportSize({ width: 420, height: 680 });
  await page.locator('.app-shell[data-collapsed=true]').waitFor();
  const width = await active().evaluate(viewer => viewer.clientWidth);
  assert(width > 300, 'The navigation panel squeezed the editor out of view');
  await page.getByRole('button', { name: '显示侧栏', exact: true }).click();
  await sidebar.locator('.document-panel-heading').first().click();
  await page.locator('.app-shell[data-collapsed=true]').waitFor();
  await active().getByTitle('分栏预览').click();
  await active().locator('.markdown-viewer-split-content h1').waitFor();
  const stacked = await active().evaluate(viewer => {
    const source = viewer.querySelector('.source-editor').getBoundingClientRect();
    const preview = viewer.querySelector('.markdown-viewer-split-content').getBoundingClientRect();
    return preview.top >= source.bottom - 1 && source.height > 100 && preview.height > 100;
  });
  assert(stacked, 'Narrow Markdown preview needs two readable rows');
  await page.setViewportSize({ width: 1440, height: 1080 });
  await page.locator('.app-shell[data-collapsed=false]').waitFor();
  assert.equal(await page.evaluate(() => window.localStorage.getItem('gx:sidebarCollapsed')), preference);
  await active().getByTitle('分栏预览').click();
}

// The mock bridge deliberately excludes filesystem and WebView creation time.
// Compare only runs on the same machine. A timing fluctuation should never fail
// CI, but eagerly creating all fences or retaining old surfaces should.
async function benchmarkOpening() {
  const data = await page.evaluate(async () => {
    const encoder = new window.TextEncoder();
    const heading = '# 编辑与阅读\n\n';
    const ending = '\n\n## FIN';
    const paragraph = '窗外的水面映出整座城市，远处的列车缓慢开过。'.repeat(9) + '\n\n';
    const block = '~~~js\n' + 'const next = items.filter(item => item.id > 1);\n'.repeat(22) + '~~~\n\n';
    const short = '~~~js\nlet x = 1;\n~~~\n\n';
    const samples = [[100, 0], [100, 92], [400, 366], [60, 2700, short]].map(([size, fences, snippet = block]) => {
      const budget = size * 1024 - encoder.encode(heading + ending).length;
      const body = fences ? snippet.repeat(fences) : paragraph.repeat(Math.floor(budget / encoder.encode(paragraph).length));
      const gap = budget - encoder.encode(body).length;
      const text = heading + body + '段'.repeat(Math.floor(gap / 3)) + ' '.repeat(gap % 3) + ending;
      return { size, fences, text, runs: [] };
    });
    const frame = () => new Promise(resolve => window.requestAnimationFrame(resolve));
    for (let round = 0; round <= 7; round++) {
      for (const sample of samples) {
        const path = '/bench-' + sample.size + '-' + sample.fences + '-' + round + '.md';
        window.mdSmokeFiles[path] = sample.text;
        await frame();
        const start = window.performance.now();
        window.mdSmokeEmit('file:open-external', path);
        let first;
        let firstBlocks;
        let root;
        for (;;) {
          await frame();
          const elapsed = Math.round(window.performance.now() - start);
          if (elapsed > 10000) throw new Error('Document did not finish rendering: ' + path);
          root = document.querySelector('.markdown-viewer[data-active=true][data-document-path="' + path + '"] .md-document');
          if (!root?.querySelector('h1')?.getBoundingClientRect().height) continue;
          if (first === undefined) {
            first = elapsed;
            firstBlocks = root.querySelectorAll('code[data-md-lang]').length;
          }
          if (root.querySelector('h2:last-child')?.textContent.includes('FIN')) break;
        }
        const full = Math.round(window.performance.now() - start);
        const blocks = root.querySelectorAll('code[data-md-lang]').length;
        for (let i = 0; i < 3; i++) await frame();
        const highlighted = root.querySelectorAll('code[data-highlighted]').length;
        if (round) sample.runs.push({ first, full, firstBlocks, blocks, highlighted });
      }
    }
    return {
      samples: samples.map(({ size, fences, runs }) => ({ size, fences, runs })),
      previews: document.querySelectorAll('.markdown-viewer .md-document').length,
    };
  });
  const results = data.samples.map(({ size, fences, runs }) => {
    for (const run of runs) {
      assert.equal(run.blocks, fences);
      if (fences) assert(run.highlighted < fences, 'Offscreen code highlighted eagerly');
    }
    const median = field => runs.map(run => run[field]).sort((a, b) => a - b)[Math.floor(runs.length / 2)];
    if (fences) assert(median('firstBlocks') < fences, 'First screen mounted all code blocks');
    return { sizeKiB: size, fences, firstMs: median('first'), fullMs: median('full'),
      firstBlocks: median('firstBlocks'), highlighted: median('highlighted') };
  });
  assert(data.previews <= 4, 'Old document previews retained');
  console.log(JSON.stringify({ benchmark: 'Markdown opening', rounds: 7, results, previews: data.previews }));
}
