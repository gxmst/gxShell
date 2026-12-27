// Isolated Wails mocks: no application data, credentials or real connections.
/* global window, document */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, preview } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const production = process.argv.includes('--preview');
const server = production ? await preview({ root, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' }) : await createServer({ root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
if (!production) await server.listen();
const out = await mkdtemp(join(tmpdir(), 'gxshell-tabs-'));
let browser, page;
try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  context.setDefaultTimeout(15000);
  await context.addInitScript(() => {
    const events = new Map();
    window.smokeEmit = (name, data) => { for (const callback of events.get(name) || []) callback(data); };
    window.smokeClosed = []; window.smokeSaved = []; window.smokeFailSave = false;
    const settings = { themeName: 'Light', language: 'zh-CN', monitorEnabled: false, monitorIntervalSec: 5, connectionTimeout: 15, sidebarWidth: 290, sidebarSplitPct: 45, highlightLevel: 'off', highlightRules: [], restoreWorkspace: false, cliServerEnabled: false, updateCheckEnabled: false, ai: { provider: '', endpoint: '', apiKey: '', model: '' }, terminal: { fontFamily: 'Consolas', fontSize: 14, lineHeight: 1.25, scrollbackLines: 5000, cursorStyle: 'block', themeName: 'Light' } };
    const hostIds = window.location.search === '?mixed' ? ['db', 'web'] : ['db', 'web', 'cache'];
    const profiles = hostIds.map((id) => ({ id, name: `${id}-01`, host: `${id}.example.test`, username: 'ops', port: 22, group: 'Production', authType: 'agent', tunnels: [] }));
    let sessions = profiles.flatMap((profile) => Array.from({ length: 8 }, (_, index) => ({ id: `session-${profile.id}-${index}`, profileId: profile.id, instanceId: index ? `instance-${index}` : '', runtimeId: `profile:${profile.id}:${index}`, generation: 1, name: profile.name, state: 'connected', cols: 80, rows: 24 })));
    const app = {
      GetSettings: () => settings, UpdateSettings: (value) => Object.assign(settings, value), GetVersion: () => '1.8.0', GetAppInfo: () => ({ dataDir: 'isolated-data' }), GetStartupFile: () => '',
      ListProfiles: () => profiles, ListSessions: () => sessions, ListCommands: () => [], IsWindowMaximised: () => false, IsTextContextMenuRegistered: () => false,
      Disconnect: (id) => { window.smokeClosed.push(id); sessions = sessions.filter((session) => session.id !== id); },
      ReadLocalFile: () => ({ content: '# Notes\n\nOriginal content.', version: 'original' }), ListTextFilesInDir: () => ['/notes.md', '/other.md'], RestoreTextFiles: (paths) => paths,
      WriteLocalFile: (path, content) => { if (window.smokeFailSave) throw new Error('Isolated save failure'); window.smokeSaved.push({ path, content }); return { version: 'saved', conflict: false }; },
    };
    window.go = { app: { App: new Proxy(app, { get: (target, key) => (...args) => Promise.resolve(target[key] ? target[key](...args) : /^List|^Read/.test(String(key)) ? [] : undefined) }) } };
    window.runtime = new Proxy({ EventsOnMultiple: (name, callback) => { const handlers = events.get(name) || new Set(); handlers.add(callback); events.set(name, handlers); if (name === 'file:open-external') window.smokeReady = true; return () => handlers.delete(callback); } }, { get: (target, key) => target[key] || (() => undefined) });
  });
  page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.smokeReady && document.querySelector('.tab-list-toggle'));
  const allTabs = page.getByRole('button', { name: '全部标签', exact: true });
  const picker = page.getByRole('dialog', { name: '全部标签' });
  const regular = page.locator('.tabs-scroll[data-pinned="false"]');
  const pinned = page.locator('.tabs-scroll[data-pinned="true"]');
  const tab = (id) => page.locator(`.tab[data-tab-id="${id}"]`);
  const openAll = async () => {
    await allTabs.click();
    await picker.waitFor({ state: 'visible' });
    return picker;
  };
  const dismissPicker = async () => {
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
  };
  const assertTabCount = async (count) => {
    await openAll();
    await page.waitForFunction((count) => document.querySelectorAll('.tab-overflow-dropdown .tab-overflow-main').length === count, count);
    await dismissPicker();
  };
  const pick = async (label) => {
    const menu = await openAll();
    await menu.getByRole('textbox').fill(label);
    await menu.getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('tab', { name: label, exact: true, selected: true }).waitFor();
    await menu.waitFor({ state: 'hidden' });
  };
  const menuFor = async (id, label) => {
    await pick(label);
    await tab(id).click({ button: 'right' });
    return page.getByRole('menu');
  };
  const visibleIds = (region) => region.locator('.tab').evaluateAll((nodes) => nodes.map((node) => node.dataset.tabId));
  const assertLayout = async (total, activeId) => {
    const geometry = await page.locator('.topbar').evaluate((bar) => {
      const strips = [...bar.querySelectorAll('.tabs-scroll')];
      const tabs = [...bar.querySelectorAll('.tab')];
      return {
        widths: tabs.map((tab) => tab.offsetWidth),
        activeId: bar.querySelector('.tab-active')?.dataset.tabId,
        badge: bar.querySelector('.tab-list-toggle .tab-count').textContent,
        arrows: bar.querySelectorAll('.tab-scroll-button').length,
        fits: bar.scrollWidth <= bar.clientWidth + 1 && strips.every((strip) => strip.scrollLeft === 0 && strip.scrollWidth <= strip.clientWidth + 1),
      };
    });
    const { widths, badge, arrows, fits } = geometry;
    const hidden = total - widths.length;
    assert.equal(geometry.activeId, activeId);
    assert(widths.length > 0 && widths.every((width) => width >= 110 && Math.abs(width - widths[0]) <= 1), JSON.stringify(geometry));
    assert(fits, `Some tab controls extend beyond their row: ${JSON.stringify(geometry)}`);
    assert.equal(arrows, 0, 'Tab row still has scroll buttons');
    assert.equal(badge, hidden ? `+${hidden}` : String(total));
    return geometry;
  };
  const fixedTabs = [
    ['session-db-0', 'db-01 · 1'],
    ['session-db-1', 'db-01 · 2'],
    ['session-web-0', 'web-01 · 1'],
    ['session-cache-0', 'cache-01 · 1'],
  ];
  await assertTabCount(24);
  for (const [id, label] of fixedTabs) {
    await (await menuFor(id, label)).getByRole('menuitem', { name: '固定标签', exact: true }).click();
  }
  await pick('db-01 · 3');
  const before = await assertLayout(24, 'session-db-2');
  const visiblePinned = await visibleIds(pinned);
  const visibleRegular = await visibleIds(regular);
  const minPinnedSlots = Math.max(1, Math.ceil(before.widths.length * 0.4));
  assert(visiblePinned.length > 0 && visiblePinned.length <= minPinnedSlots && visibleRegular.length >= 2);
  assert.equal(await tab('session-cache-7').count(), 0, 'Last tab should be in the picker before selecting it');
  await pick('cache-01 · 8');
  assert.deepEqual(await visibleIds(pinned), visiblePinned, 'Selecting a regular tab displaced a pinned tab');
  assert.deepEqual(await visibleIds(regular), [...visibleRegular.slice(0, -1), 'session-cache-7']);
  assert.deepEqual((await assertLayout(24, 'session-cache-7')).widths, before.widths, 'Selecting a hidden tab changed the slot widths');
  const grouped = await openAll();
  assert.equal(await grouped.locator('.tab-overflow-group').count(), 3);
  await grouped.getByRole('textbox').fill('db.example.test');
  assert.equal(await grouped.locator('.tab-overflow-main').count(), 8);
  await page.screenshot({ path: join(out, 'groups.png') });
  await dismissPicker();
  await pick('db-01 · 3');
  await tab('session-db-2').locator('.tab-main').focus();
  await page.keyboard.press('End');
  await page.getByRole('tab', { name: 'cache-01 · 8', exact: true, selected: true }).waitFor();
  assert(await tab('session-cache-7').locator('.tab-main').evaluate((node) => node === document.activeElement), 'Keyboard activation lost focus when revealing an overflowed tab');

  await pick('db-01 · 3');
  const firstBox = await tab('session-db-2').boundingBox();
  const secondBox = await tab('session-db-3').boundingBox();
  assert(firstBox && secondBox, 'Drag targets were not visible together');
  await page.mouse.move(firstBox.x + 40, firstBox.y + 14); await page.mouse.down();
  await page.mouse.move(secondBox.x + 60, secondBox.y + 14, { steps: 12 }); await page.mouse.up();
  await page.waitForFunction(() => {
    const ids = [...document.querySelectorAll('.tabs-scroll[data-pinned="false"] .tab')].map((tab) => tab.dataset.tabId);
    return ids.indexOf('session-db-3') >= 0 && ids.indexOf('session-db-3') < ids.indexOf('session-db-2');
  });
  assert.equal(await tab('session-db-2').locator('.tab-main').getAttribute('aria-label'), 'db-01 · 3', 'Reordering changed the terminal number');
  for (const width of [1440, 900, 540]) {
    await page.setViewportSize({ width, height: 720 });
    await pick('cache-01 · 8');
    const tabsAtWidth = await assertLayout(24, 'session-cache-7');
    if (width >= 900) assert(tabsAtWidth.widths.length >= 2 && await pinned.locator('.tab').count() > 0 && await regular.locator('.tab').count() > 0);
    if (width === 540) {
      await page.getByRole('button', { name: '固定标签', exact: true }).click();
      const fixedMenu = picker;
      assert.equal(await fixedMenu.locator('.tab-overflow-main').count(), 4);
      await fixedMenu.getByRole('textbox').fill('cache.example.test');
      await fixedMenu.getByRole('button', { name: 'cache-01 · 1', exact: true }).click();
      await pinned.getByRole('tab', { name: 'cache-01 · 1', exact: true, selected: true }).waitFor();
      await fixedMenu.waitFor({ state: 'hidden' });
      await assertLayout(24, 'session-cache-0');
      await pick('cache-01 · 8');
      const compactWidth = await tab('session-cache-7').evaluate((node) => node.offsetWidth);
      assert(await tab('session-cache-7').evaluate((node) => {
        const number = node.querySelector('.tab-number');
        const title = node.querySelector('.tab-title');
        const bounds = node.querySelector('.tab-main').getBoundingClientRect();
        const suffix = number.getBoundingClientRect();
        return number.textContent === '· 8' && number.scrollWidth <= number.clientWidth && suffix.left >= bounds.left && suffix.right <= bounds.right + 1 && title.clientWidth >= 24;
      }), 'Narrow tab hid its terminal number or name');
      await pick('cache-01 · 7');
      assert.equal(await tab('session-cache-6').evaluate((node) => node.offsetWidth), compactWidth, 'Selection changed the narrow tab width');
      await pick('cache-01 · 8');
    }
    await page.screenshot({ path: join(out, `tabs-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => window.smokeEmit('file:open-external', '/notes.md'));
  await pick('notes.md');
  await page.evaluate(() => window.smokeEmit('file:open-external', '/other.md'));
  await pick('other.md');
  await assertTabCount(26);
  await pick('notes.md');
  const documentView = page.locator('.markdown-viewer[data-active="true"]');
  await documentView.getByTitle('编辑', { exact: true }).click();
  await documentView.locator('.cm-content[contenteditable="true"]').click();
  await page.keyboard.press('Control+End'); await page.keyboard.type(' updated');
  await tab(await page.getByRole('tab', { name: 'notes.md', exact: true }).evaluate((button) => button.closest('.tab').dataset.tabId)).locator('.tab-dirty-dot').waitFor();
  const closeRight = async () => (await menuFor('session-cache-7', 'cache-01 · 8')).getByRole('menuitem', { name: '关闭右侧标签', exact: true }).click();
  await closeRight();
  let confirmation = page.getByRole('dialog', { name: '保存更改？', exact: true });
  await confirmation.getByRole('button', { name: '取消', exact: true }).click();
  await confirmation.waitFor({ state: 'hidden' });
  await assertTabCount(26);
  await closeRight();
  confirmation = page.getByRole('dialog', { name: '保存更改？', exact: true });
  await page.evaluate(() => { window.smokeFailSave = true; });
  await confirmation.getByRole('button', { name: '保存', exact: true }).click();
  await confirmation.getByRole('alert').waitFor();
  assert.equal(await page.locator('.terminal-stage .terminal-host').count(), 26, 'Failed save closed a terminal or document');
  await page.evaluate(() => { window.smokeFailSave = false; });
  await confirmation.getByRole('button', { name: '保存', exact: true }).click();
  await confirmation.waitFor({ state: 'hidden' });
  await assertTabCount(24);
  assert.equal(await page.evaluate(() => window.smokeSaved.length), 1);
  assert((await page.evaluate(() => window.smokeSaved[0].content)).includes('updated'));
  await (await menuFor('session-db-2', 'db-01 · 3')).getByRole('menuitem', { name: '关闭其他标签', exact: true }).click();
  await assertTabCount(5);
  for (const [id, label] of fixedTabs) {
    await (await menuFor(id, label)).getByRole('menuitem', { name: '取消固定', exact: true }).click();
  }
  await pick('cache-01 · 1');
  assert.equal((await assertLayout(5, 'session-cache-0')).badge, '5');
  await page.setViewportSize({ width: 540, height: 720 });
  await page.waitForFunction(() => document.querySelector('.tab-list-toggle .tab-count').textContent.startsWith('+'));
  await assertLayout(5, 'session-cache-0');
  await assertTabCount(5);

  // Recreate the mixed workspace from the review in a fresh document. Open
  // the files after hydration so the third document is always tab 19.
  await page.setViewportSize({ width: 900, height: 720 });
  await page.goto(server.resolvedUrls.local[0] + '?mixed');
  await page.waitForFunction(() => window.smokeReady && document.querySelector('.tab-list-toggle'));
  await assertTabCount(16);
  await page.evaluate(() => {
    for (let index = 1; index <= 8; index++) window.smokeEmit('file:open-external', `/note-${index}.md`);
  });
  await assertTabCount(24);
  const selected = (label) => page.getByRole('tab', { name: label, exact: true, selected: true });
  const goToTerminal = async (label, id) => {
    await page.keyboard.press('Control+k');
    const palette = page.locator('.cmdk-global');
    const search = palette.getByRole('combobox');
    await search.fill('@' + label);
    const result = palette.getByRole('option', { selected: true });
    assert.equal(await result.getAttribute('aria-setsize'), '1', 'A numbered search matched multiple tabs');
    assert.equal(await result.locator('.cmdk-item-title').textContent(), label);
    await search.press('Enter');
    await palette.waitFor({ state: 'hidden' });
    await selected(label).waitFor();
    assert.equal(await page.locator('.terminal-stage .terminal-host:not(.terminal-hidden)').getAttribute('data-tab-id'), id);
  };
  await goToTerminal('db-01 · 3', 'session-db-2');
  await pick('db-01 · 2');
  await pick('note-3.md');
  const hosts = page.locator('.terminal-stage .terminal-host');
  assert.equal(await hosts.nth(1).getAttribute('data-tab-id'), 'session-db-1');
  assert.equal(await hosts.nth(18).getAttribute('data-tab-id'), await page.locator('.tab-active').getAttribute('data-tab-id'));
  await page.keyboard.press('Control+Shift+e');
  await selected('db-01 · 2').waitFor();
  await page.keyboard.press('Control+Shift+e');
  await selected('note-3.md').waitFor();
  await page.locator('.markdown-viewer[data-active="true"]').waitFor();

  const filter = page.getByRole('button', { name: '显示全部标签（当前只看 db-01）', exact: true });
  const filterDb = async () => {
    await pick('db-01 · 8');
    const menu = await openAll();
    await menu.getByRole('button', { name: '只看 db-01 的标签', exact: true }).click();
    await menu.waitFor({ state: 'hidden' });
    await filter.waitFor();
    await selected('db-01 · 8').waitFor();
  };
  await filterDb();
  await page.keyboard.press('Control+Tab');
  await selected('db-01 · 1').waitFor();
  await page.keyboard.press('Control+Shift+Tab');
  await selected('db-01 · 8').waitFor();
  await page.evaluate(() => {
    window.smokeEmit('terminal:data', { sessionId: 'session-web-2', runtimeId: 'profile:web:2', generation: 1, data: 'New output' });
    window.smokeEmit('terminal:disconnected', { id: 'session-web-3', runtimeId: 'profile:web:3', generation: 1, state: 'disconnected' });
  });
  const unread = allTabs.locator('.tab-unread-dot');
  await unread.waitFor();
  await allTabs.locator('.tab-hidden-issues').waitFor();
  const summary = await allTabs.getAttribute('aria-description');
  assert.match(summary, /有新输出的隐藏标签 1 个/);
  assert.match(summary, /异常或断开的隐藏标签 1 个/);
  await assertLayout(24, 'session-db-7');
  await page.screenshot({ path: join(out, 'filtered-tabs.png') });
  await goToTerminal('web-01 · 3', 'session-web-2');
  await filter.waitFor({ state: 'hidden' });
  await unread.waitFor({ state: 'hidden' });

  await filterDb();
  await tab('session-db-7').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭其他标签', exact: true }).click();
  await assertTabCount(17);
  assert.deepEqual(await page.evaluate(() => window.smokeClosed), Array.from({ length: 7 }, (_, index) => 'session-db-' + index));
  await selected('db-01 · 8').waitFor();
  await filter.click();
  await pick('note-3.md');
  await pick('web-01 · 3');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    status: 'passed', mode: production ? 'production' : 'development', screenshots: out,
    checks: [
      '24 numbered terminals', 'equal-width tabs and overflow count', 'selecting a hidden tab preserves its group and width',
      'keyboard focus follows an overflowed tab', 'server grouping and address search', 'drag reorder preserves numbering',
      '1440/900/540px layouts and compact pinned picker', 'close-right cancel and failed-save protection', 'save before bulk close',
      'close-others preserves pinned tabs', 'resizing with five tabs preserves the active tab',
      '16 terminals and 8 files: exact numbered palette selection', 'last-used switch between tabs 2 and 19',
      'host-scoped cycling and bulk close', 'hidden output and disconnect indicators', 'cross-host search clears the filter',
    ],
  }));
} catch (error) {
  if (page) await page.screenshot({ path: join(out, 'failure.png') }).catch(() => undefined);
  console.error(JSON.stringify({ status: 'failed', screenshots: out }));
  throw error;
} finally {
  if (browser) await browser.close();
  await server.close();
}
