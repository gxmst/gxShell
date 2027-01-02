// Requires Playwright on Node's module path. Verifies standalone Wails 3
// sub-window routes, dark-mode boot without light flash, reveal/entrance state,
// settings:changed race protection, dual-pane SFTP, monitor trends, and
// detached terminal handshake states. Pass --preview to test dist/.
/* global window, document */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const out = await mkdtemp(join(tmpdir(), 'gxshell-subwindows-'));
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const production = process.argv.includes('--preview');
const server = production
  ? await preview({ root, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
  : await createServer({ root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
if (!production) await server.listen();

let browser;
const errors = [];
try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
  const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');

  async function openRoute(query, setup = {}) {
    const context = await browser.newContext({ viewport: { width: 920, height: 640 } });
    context.setDefaultTimeout(20000);
    await context.addInitScript((cfg) => {
      const events = new Map();
      window.__emit = (name, data) => { for (const cb of events.get(name) || []) cb(data); };
      window.__bgCalls = [];
      window.__revealCalls = 0;
      const settings = {
        themeName: cfg.theme || 'Dark',
        language: cfg.lang || 'zh-CN',
        highlightLevel: 'basic',
        highlightRules: [],
        monitorEnabled: true,
        monitorIntervalSec: 5,
        connectionTimeout: 15,
        sidebarWidth: 328,
        sidebarSplitPct: 0,
        smartHighlight: true,
        restoreWorkspace: false,
        cliServerEnabled: false,
        updateCheckEnabled: false,
        ai: { provider: '', apiKey: '', endpoint: '', model: '' },
        sessionLog: { enabled: false, timestamps: true, maxFileMb: 10, maxSessionMb: 100 },
        terminal: { fontFamily: 'Consolas, monospace', fontSize: 14, lineHeight: 1.25, cursorStyle: 'block', cursorBlink: true, themeName: cfg.theme || 'Dark', backgroundOpacity: 1, scrollbackLines: 5000 },
      };
      const route = { endpointId: 'route-prod', host: 'prod.test', port: 22, username: 'ops' };
      const sessions = [{ ...route, id: 's1', profileId: 'p1', runtimeId: 'profile:p1', generation: 2, name: 'prod-api', state: 'connected', cols: 100, rows: 30 }];
      const profiles = [{ ...route, id: 'p1', name: 'prod-api', group: 'Prod', authType: 'agent', rememberPassword: false, favorite: true, tags: [], tunnels: [], cliEnabled: false, autoReconnect: false, description: '' }];
      for (let index = 2; index <= cfg.profileCount; index++) {
        profiles.push({ ...profiles[0], id: `p${index}`, host: `prod-${index}.test`, endpointId: `route-${index}` });
      }
      window.__downloads = [];
      window.__acknowledgements = [];
      window.__retries = [];
      window.__transferControls = [];
      let speedRevision = 0;
      let speedLimit = 0;
      const app = {
        GetSettings: () => settings,
        AcknowledgeTerminalOutput: (id, offset) => window.__acknowledgements.push([id, offset]),
        SelectDownloadPath: name => '/downloads/' + name,
        ListProfiles: () => profiles,
        TestProfileConnection: () => {
          const request = new Promise(resolve => { window.__finishTest = resolve; });
          request.cancelOn = (signal) => {
            signal.addEventListener('abort', () => { window.__testAborted = true; });
            return request;
          };
          return request;
        },
        ListCommands: () => [],
        ListSessions: () => sessions,
        GetAppInfo: () => ({ dataDir: 'smoke' }),
        GetVersion: () => '1.8.4',
        GetStartupFile: () => '',
        GetLatestMetrics: () => ({
          sessionId: 's1', online: true, host: 'prod.test', os: 'linux', uptime: '5d 2h',
          cpuPercent: 24, cpuCount: 4, memoryPercent: 58, memoryUsedMb: 4096, memoryTotalMb: 8192,
          diskPercent: 40, diskUsed: '40 GB', diskTotal: '100 GB', loadAverage: '0.20 0.15 0.10',
          networkRxPerSec: 65536, networkTxPerSec: 32768, latencyMs: 12,
          topProcesses: [{ pid: '101', user: 'root', command: 'nginx', cpu: 3.2, memory: 1.5 }],
        }),
        OpenPanelDocument: path => { window.__openedDocument = path; },
        ListRemoteDir: (_id, path) => {
          window.__remoteReads = (window.__remoteReads || 0) + 1;
          return Array.from({ length: cfg.files || 1 }, (_, index) => {
            const name = cfg.archive || (cfg.files ? `report-${index + 1}.csv` : 'README.md');
            return { name, path: `${path}/${name}`, isDir: false, size: 512, modTime: '2026-12-12T00:00:00Z' };
          });
        },
        GetTransferSnapshot: () => ({ revision: 1, events: cfg.history || [], speedLimit, speedLimitRevision: speedRevision }),
        PreviewRemoteArchiveMerge: () => ({ version: 'reviewed', total: 4, conflicts: [
          { path: 'etc/app.conf', canReplace: true }, { path: 'reports/summary.csv', canReplace: true },
          { path: 'release.zip', canReplace: false },
        ] }),
        ApplyRemoteArchiveMerge: (...args) => {
          window.__merge = args;
          return { written: 3, skipped: 1, failed: 0, errors: [] };
        },
        SetTransferSpeedLimit: (limit) => {
          speedLimit = limit;
          window.__emit('sftp:speed-limit', { bytesPerSecond: limit, revision: ++speedRevision });
        },
        PauseTransfer: (id) => { window.__transferControls.push(['pause', id]); return true; },
        ResumeTransfer: (id) => { window.__transferControls.push(['resume', id]); return true; },
        CancelTransfer: (id) => { window.__transferControls.push(['cancel', id]); return true; },
        RetryTransfer: (...args) => {
          window.__retries.push(args);
          if (cfg.conflict && !args[3]) return { overwriteVersion: 'current', size: 512 };
          return {};
        },
        DownloadFileWithPolicy: (...args) => window.__downloads.push(args),
        TransferPlannedFile: (sessionId, plan) => {
          window.__downloads.push([sessionId, plan]);
          if (cfg.batch && !window.__retriedBatch && plan.name === 'report-2.csv') {
            throw new Error('Connection interrupted while downloading report-2.csv');
          }
        },
        ListLocalDir: (dir) => [{ name: 'notes.txt', path: `${dir}/notes.txt`, isDir: false, size: 128, modTime: '2026-12-12T00:00:00Z' }],
        LocalHomeDir: () => '/home/smoke',
        RegisterConnectionWindow: () => undefined,
        SetWindowBackgroundColour: (r, g, b) => { window.__bgCalls.push([r, g, b]); },
        RevealWindow: () => {
          window.__revealCalls += 1;
          setTimeout(() => window.__emit('window:revealed'), 5);
        },
      };
      window.go = { app: { App: new Proxy(app, { get: (t, k) => (...a) => Promise.resolve(t[k] ? t[k](...a) : undefined) }) } };
      window.runtime = new Proxy({
        EventsOnMultiple: (name, cb) => {
          const list = events.get(name) || new Set();
          list.add(cb);
          events.set(name, list);
          return () => list.delete(cb);
        },
      }, { get: (t, k) => t[k] || (() => undefined) });
    }, setup);
    const page = await context.newPage();
    let resumeTerminal;
    if (production && setup.holdTerminal) {
      const pending = new Promise(resolve => { resumeTerminal = resolve; });
      await page.route('**/assets/xterm-*.js', async route => {
        await pending;
        await route.continue();
      });
    }
    page.on('pageerror', (e) => errors.push(`${query}: ${e}`));
    await page.goto(`${baseUrl}/${query}`, { waitUntil: 'domcontentloaded' });
    return { context, page, resumeTerminal };
  }

  // 1. Every native background update during dark boot must match the themed root.
  {
    const { context, page } = await openRoute('?theme=Dark&lang=zh-CN', { theme: 'Dark', lang: 'zh-CN', profileCount: 27 });
    await page.locator('.app-shell[data-theme="Dark"]').waitFor();
    await page.waitForFunction(() => window.__bgCalls.length > 0);
    const { bgCalls, rootRGB } = await page.evaluate(() => ({
      bgCalls: window.__bgCalls,
      rootRGB: window.getComputedStyle(document.documentElement).backgroundColor.match(/\d+/g).map(Number),
    }));
    assert(rootRGB.every(channel => channel < 128), 'Expected a dark root background');
    for (const rgb of bgCalls) assert.deepEqual(rgb, rootRGB, 'Native and CSS dark backgrounds disagree');
    await page.keyboard.press('Control+k');
    const input = page.locator('.cmdk-global [role="combobox"]');
    await input.fill('# prod-api');
    const selected = page.locator('.cmdk-global [role="option"][aria-selected="true"]');
    await page.locator('.cmdk-global [aria-setsize="27"]').first().waitFor();
    await input.press('PageDown');
    assert.equal(await selected.getAttribute('aria-posinset'), '13');
    await page.locator('.cmdk-footer .result-pager button').last().click();
    assert.equal(await selected.getAttribute('aria-posinset'), '25');
    assert.equal(await input.getAttribute('aria-activedescendant'), await selected.getAttribute('id'));
    assert(await input.evaluate(el => document.activeElement === el));
    await input.press('Escape');
    await input.waitFor({ state: 'hidden' });
    await context.close();
  }

  // 2. Quick connect renders immediately, reveals, and enters smoothly.
  {
    const { context, page } = await openRoute('?connection=quick&theme=Dark&lang=zh-CN', { theme: 'Dark', lang: 'zh-CN' });
    await page.locator('.app-shell.connection-window[data-window-entered="true"]').waitFor();
    assert((await page.evaluate(() => window.__revealCalls)) >= 1);
    await context.close();
  }

  // A validation failure from another tab must reveal all fields and keep the footer reachable.
  {
    const { context, page } = await openRoute('?connection=new&theme=Light&lang=zh-CN', { theme: 'Light', lang: 'zh-CN' });
    await page.setViewportSize({ width: 680, height: 684 });
    await page.locator('.connection-window[data-window-entered="true"]').waitFor();
    const host = page.getByLabel('主机', { exact: true });
    await page.waitForFunction(() => document.activeElement === document.querySelector('.connection-fields input'));
    assert(await page.locator('.connection-scroll').evaluate(el => el.scrollHeight <= el.clientHeight + 1));
    assert.equal(await page.locator('.connection-fields input:required').count(), 3);
    await page.getByLabel('端口').fill('');
    await page.getByLabel('用户名', { exact: true }).fill('');
    await page.getByRole('tab', { name: '隧道' }).click();
    await page.keyboard.press('Control+s');
    await page.locator('.connection-fields [aria-invalid="true"]').first().waitFor();
    assert.equal(await page.locator('.connection-field-error').count(), 3);
    assert(await host.evaluate(el => el === document.activeElement));
    await host.fill('dev@server.test:2222');
    await page.getByRole('button', { name: '测试连接' }).click();
    await page.getByText('正在测试 SSH 连接…').waitFor();
    assert.equal(await host.inputValue(), 'server.test');
    assert.equal(await page.getByLabel('端口').inputValue(), '2222');
    assert.equal(await page.getByLabel('用户名', { exact: true }).inputValue(), 'dev');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__testAborted), true);
    await page.evaluate(() => window.__finishTest());
    await page.setViewportSize({ width: 390, height: 278 });
    await page.getByRole('tab', { name: '终端与日志' }).click();
    assert(await page.locator('.profile-modal-footer button').evaluateAll(buttons => buttons.every(button => {
      const box = button.getBoundingClientRect();
      return box.bottom <= window.innerHeight && box.left >= 0 && box.right <= window.innerWidth;
    })));
    assert.equal(await page.locator('.profile-connection-test').innerText(), '');
    await context.close();
  }

  // A filtered batch still includes previously checked servers outside the filter.
  {
    const { context, page } = await openRoute('?connection=bulk&theme=Light&lang=zh-CN', { theme: 'Light', lang: 'zh-CN', profileCount: 501 });
    const rows = page.locator('.bulk-profile-row input');
    await page.getByLabel('选择筛选结果').check();
    await page.getByText('一次最多修改 500 台服务器').waitFor();
    assert(await page.getByRole('button', { name: '保存修改' }).isDisabled());
    await rows.first().uncheck();
    await rows.first().press('End');
    assert(await rows.last().evaluate(row => document.activeElement === row));
    await rows.last().press('Tab');
    assert(await page.getByLabel('修改分组').evaluate(row => document.activeElement === row));
    const filter = page.getByLabel('筛选服务器');
    await filter.fill('ops@prod-203.test:22');
    await page.getByRole('button', { name: '其中 499 台在筛选外' }).waitFor();
    assert.equal(await rows.count(), 1);
    await filter.press('Escape');
    assert.equal(await rows.count(), 501);
    await page.getByRole('button', { name: '清空选择' }).click();
    await page.getByText('已选 0 台').waitFor();
    await context.close();
  }

  // 3. Standalone Monitor renders dashboard + live trend boxes.
  {
    const { context, page } = await openRoute('?monitor=s1&title=prod-api&state=connected&theme=Dark&lang=zh-CN', { theme: 'Dark', lang: 'zh-CN' });
    await page.locator('.monitor-standalone').waitFor();
    await page.locator('.monitor-trend-box').first().waitFor();
    await page.locator('.app-shell[data-window-entered="true"]').waitFor();
    await context.close();
  }

  // 4. Standalone SFTP toggles cleanly between Remote and Dual pane.
  {
    const { context, page } = await openRoute('?sftp=s1&title=prod-api&state=connected&theme=Light&lang=zh-CN', { theme: 'Light', lang: 'zh-CN', files: 10000 });
    await page.locator('.sftp-window-bar').waitFor();
    const single = page.getByRole('grid');
    await page.locator('.sftp-file-body[aria-rowcount="10000"]').waitFor();
    await single.press('End');
    const finalRow = single.locator('[aria-rowindex="10000"][aria-selected="true"]');
    await finalRow.waitFor();
    assert.equal(await finalRow.getAttribute('id'), await single.getAttribute('aria-activedescendant'));
    assert(await finalRow.evaluate(row => {
      const list = row.closest('[role="grid"]').getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      // offsetHeight is the virtualizer's unscaled size during the entrance transition.
      return row.offsetHeight === 27 && rect.top >= list.top && rect.bottom <= list.bottom + 1;
    }), 'Single-pane rows should fit their virtual offsets at End');
    assert(await single.getByRole('row').count() < 100);
    await single.press('Shift+F10');
    await page.getByRole('menu').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    assert(await single.evaluate(el => el === document.activeElement));
    const filter = page.getByLabel('筛选文件…');
    await filter.fill('report-2.csv');
    await single.locator('[aria-rowindex="1"]').waitFor();
    assert.equal(await single.getByRole('row').count(), 1);
    await filter.press('Escape');
    assert.equal(await single.locator('[aria-selected="true"]').count(), 0);
    const singlePath = page.getByLabel('目录路径', { exact: true });
    await singlePath.fill('/var/www');
    await singlePath.press('Enter');
    await page.locator('.sftp-panel[data-directory="/var/www"] [role="grid"][aria-busy="false"]').waitFor();
    const reads = await page.evaluate(() => window.__remoteReads);
    await page.getByRole('tab', { name: '本地 / 远程双栏' }).click();
    await page.locator('.sftp-dual-standalone').waitFor();
    const remote = page.locator('.sftp-dual-standalone [role="listbox"]').last();
    const rows = remote.getByRole('option');
    await remote.locator('[aria-setsize="10000"]').first().waitFor();
    const remotePath = page.getByLabel('远程 目录路径');
    assert.equal(await remotePath.inputValue(), '/var/www');
    assert.equal(await page.evaluate(() => window.__remoteReads), reads, 'Switching layout must reuse the current listing');
    assert(await rows.count() < 100, 'The file list should render a bounded range');
    await remote.press('End');
    const last = remote.locator('[aria-posinset="10000"][aria-selected="true"]');
    await last.waitFor();
    assert.equal(await last.getAttribute('id'), await remote.getAttribute('aria-activedescendant'));
    assert(await last.evaluate(row => {
      const list = row.closest('[role="listbox"]').getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      return rect.top >= list.top - 1 && rect.bottom <= list.bottom + 1;
    }), 'End should scroll the selected file fully into view');
    const endOffset = await remote.evaluate(list => list.scrollTop);
    await page.getByRole('button', { name: '远程 刷新', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.sftp-dual-standalone [role="listbox"]')[1]?.getAttribute('aria-busy') === 'false');
    await last.waitFor();
    assert.equal(await remote.evaluate(list => list.scrollTop), endOffset, 'Refresh must keep the viewport and selection');
    const mounted = await rows.count();
    assert(mounted < 100, 'Jumping to End should keep the mounted range bounded');
    console.log(`Dual pane: ${mounted} rows mounted at End out of 10000`);
    await remote.press('F2');
    const rename = page.getByRole('dialog', { name: '重命名文件' });
    const field = rename.getByRole('textbox');
    assert.equal(await field.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), 'report-10000');
    await field.press('Escape');
    await rename.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'listbox');
    await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: '打开文档' }).click();
    assert.equal(await page.evaluate(() => window.__openedDocument), '/var/www/report-10000.csv');
    await remotePath.fill('/other');
    await remotePath.press('Enter');
    await remote.locator('[aria-posinset="1"]').waitFor();
    await page.getByRole('tab', { name: '单栏远程' }).click();
    assert.equal(await singlePath.inputValue(), '/other');
    await context.close();
  }

  // The standalone route has no workbench CSS. Its floating transfer card
  // must still be positioned over the file list after a download.
  {
    const { context, page } = await openRoute('?sftp=s1&theme=Light&lang=en', { theme: 'Light', lang: 'en', archive: 'report.bin' });
    await page.locator('.sftp-file-row').getByTitle('Download', { exact: true }).click();
    const card = page.locator('.floating-card');
    await card.locator('.xfer-center').waitFor();
    assert.equal(await card.evaluate(node => window.getComputedStyle(node).position), 'fixed');
    await card.locator('.floating-card-close').click();
    await card.waitFor({ state: 'hidden' });
    await context.close();
  }

  // Force the snapshot and live bytes to arrive before the terminal renderer.
  {
    const { context, page, resumeTerminal } = await openRoute('?terminal=s1&title=prod-api&theme=Dark&lang=zh-CN', { theme: 'Dark', lang: 'zh-CN', holdTerminal: true });
    await page.locator('.terminal-statusbar[data-state="restoring"]').waitFor();
    await page.evaluate(async () => {
      const peer = new window.BroadcastChannel('gx:terminal-window:s1');
      const settings = await window.go.app.App.GetSettings();
      peer.onmessage = ({ data }) => {
        if (data.kind === 'ready' && !window.__terminalClient) {
          window.__terminalClient = data.client;
          peer.postMessage({ kind: 'screen', client: data.client, info: { state: 'connected', title: 'prod-api', settings },
            snapshot: { screen: 'hello', cols: 80, rows: 24, seq: 5, outputOffset: 5 } });
        } else if (data.kind === 'restored' && data.client === window.__terminalClient) {
          window.__restored = true;
          peer.close();
        }
      };
    });
    await page.locator('.terminal-statusbar[data-state="connected"]').waitFor();
    await page.evaluate(() => window.__emit('terminal:data', { sessionId: 's1', data: ' world', seq: 6, outputOffset: 11 }));
    if (resumeTerminal) {
      assert.equal(await page.locator('.xterm').count(), 0);
      assert.equal(await page.evaluate(() => !!window.__restored), false, 'Child confirmed an unrendered snapshot');
      resumeTerminal();
    }
    await page.waitForFunction(() => window.__restored);
    await page.waitForFunction(() => window.__acknowledgements.some(([id, offset]) => id === 's1' && offset === 11));
    await page.keyboard.press('Control+f');
    await page.locator('.cmdk-find input').fill('hello world');
    await page.locator('.cmdk-find').getByText('1/1', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.xterm-helper-textarea:focus').waitFor({ state: 'attached' });
    await context.close();
  }

  // Long paths must wrap without hiding the keyboard-accessible retry action.
  for (const [theme, lang] of [['Dark', 'zh-CN'], ['Light', 'en']]) {
    const name = `release-${'abcdef'.repeat(14)}.zip`;
    const sourcePath = `/srv/releases/${name}`;
    const targetPath = `C:/Downloads/${name}`;
    const history = [{
      sessionId: 's1', jobId: 'download-1', path: sourcePath, sourcePath, targetPath,
      runtimeId: 'profile:p1', endpointId: 'route-prod',
      revision: 1, direction: 'download', status: 'failed', error: `Interrupted while downloading ${name}`,
      done: 0, total: 1024, retryable: true, finishedAt: 1797033600000,
    }];
    const { context, page } = await openRoute(`?transfers=s1&theme=${theme}&lang=${lang}`, { theme, lang, history });
    await page.setViewportSize({ width: 360, height: 640 });
    const row = page.locator('.xfer-history-row');
    await row.locator('.xfer-history-summary').click();
    const details = row.locator('.xfer-history-details');
    assert.deepEqual(await details.locator('dd').allTextContents(), [sourcePath, targetPath]);
    assert.equal(await details.locator('.xfer-history-error').textContent(), history[0].error);
    const overflow = await page.locator('.xfer-center, .xfer-history, .xfer-history-details, .xfer-history-details dd, .xfer-history-error')
      .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName));
    assert.deepEqual(overflow, [], `${lang} transfer history overflows: ${overflow.join(', ')}`);
    await page.keyboard.press('Tab');
    const retry = row.locator('.mini-btn');
    assert(await retry.evaluate(el => document.activeElement === el));
    await retry.click({ trial: true });
    await page.keyboard.press('Enter');
    await row.locator('.xfer-retry-state[data-failed="false"]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.__retries), [['download-1', 's1', false, '']]);
    assert.deepEqual(await page.evaluate(() => window.__downloads), []);
    await context.close();
  }

  // Reusing the same terminal slot must not silently move an overwrite to another host.
  {
    const history = [{
      sessionId: 'old', jobId: 'upload-1', profileId: 'p1', runtimeId: 'profile:p1', generation: 1,
      endpointId: 'route-old', host: 'old.test', username: 'ops', port: 22, direction: 'upload',
      path: '/srv/report.csv', sourcePath: 'report.csv', targetPath: '/srv/report.csv',
      revision: 1, status: 'failed', retryable: true, overwrite: true, done: 0, total: 1024,
    }];
    const { context, page } = await openRoute('?transfers=s1&lang=en', { lang: 'en', history, conflict: true });
    await page.setViewportSize({ width: 360, height: 640 });
    const row = page.locator('.xfer-history-row');
    const retry = row.locator('.mini-btn');
    await retry.click();
    await row.getByText('ops@old.test:22 · old', { exact: true }).first().waitFor();
    assert(await retry.isDisabled());
    assert.deepEqual(await page.evaluate(() => window.__retries), []);
    const choice = row.locator('.xfer-retry-target select');
    assert.match(await choice.innerText(), /ops@prod.test:22/);
    await choice.selectOption('s1');
    await retry.click();
    const prompt = page.getByRole('dialog');
    await prompt.getByText(/ops@prod.test:22/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__retries), [['upload-1', 's1', true, '']]);
    await prompt.locator('.btn-danger').click();
    await row.locator('.xfer-retry-state[data-failed="false"]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.__retries), [
      ['upload-1', 's1', true, ''], ['upload-1', 's1', true, 'current'],
    ]);
    await context.close();
  }

  for (const theme of ['Dark', 'Light']) for (const lang of ['zh-CN', 'en']) {
    const history = [
      { sessionId: 's1', jobId: 'job-a', path: '/srv/first.bin', direction: 'download', status: 'progress', done: 100, total: 1000 },
      { sessionId: 's1', jobId: 'job-b', path: '/srv/second.bin', direction: 'upload', status: 'paused', done: 200, total: 1000, paused: true },
      { sessionId: 'other', jobId: 'foreign', path: '/srv/foreign.bin', direction: 'upload', status: 'progress', done: 0, total: 1000 },
    ];
    const { context, page } = await openRoute('?transfers=s1&theme=' + theme + '&lang=' + lang, { theme, lang, history });
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator('.xfer-center-item').last().waitFor();
    assert.equal(await page.locator('.xfer-center-item').count(), 2, 'Unrelated transfers appeared in the session window');
    const limit = page.locator('.xfer-speed-limit select');
    await limit.selectOption(String(1024 * 1024));
    await page.waitForFunction(() => document.querySelector('.xfer-speed-limit select').value === '1048576');
    await page.evaluate(() => window.__emit('sftp:speed-limit', { bytesPerSecond: 5242880, revision: 3 }));
    await page.waitForFunction(() => document.querySelector('.xfer-speed-limit select').value === '5242880');
    await page.evaluate(() => window.__emit('sftp:speed-limit', { bytesPerSecond: 0, revision: 2 }));
    assert.equal(await limit.inputValue(), '5242880', 'A stale window update reset the shared limit');
    const actions = page.locator('.xfer-bulk-actions button');
    await actions.nth(0).click();
    await actions.nth(1).click();
    await actions.nth(2).click();
    const confirmation = page.getByRole('dialog');
    await confirmation.waitFor();
    await page.evaluate(() => window.__emit('sftp:progress', {
      sessionId: 's1', jobId: 'new-job', path: '/srv/new.bin', direction: 'download', status: 'started', revision: 2, total: 1000,
    }));
    await confirmation.locator('.btn-danger').click();
    await confirmation.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.__transferControls), [
      ['pause', 'job-a'], ['resume', 'job-b'], ['cancel', 'job-a'], ['cancel', 'job-b'],
    ], 'Bulk controls included transfers outside the confirmed session and job set');
    const overflow = await page.locator('.xfer-center, .xfer-speed-limit, .xfer-bulk-actions')
      .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, [], lang + ' transfer controls overflow in ' + theme);
    await page.screenshot({ path: join(out, 'transfers-' + theme + '-' + lang + '.png'), animations: 'disabled' });
    await context.close();
  }

  {
    const { context, page } = await openRoute('?sftp=s1&theme=Light&lang=en', { theme: 'Light', lang: 'en', archive: 'release.zip' });
    await page.locator('.sftp-mode-switch [role="tab"]').last().click();
    await page.locator('.sftp-dual-standalone [role="listbox"]').last().getByRole('option').first().click();
    await page.getByRole('button', { name: 'Extract to a new folder' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Preview merge here' }).click();
    const conflicts = dialog.locator('.sftp-merge-conflicts select');
    await conflicts.first().waitFor();
    assert.deepEqual(await conflicts.evaluateAll(nodes => nodes.map(node => node.value)), ['skip', 'skip', 'skip']);
    assert.equal(await conflicts.last().locator('option[value="replace"]').count(), 0);
    await conflicts.nth(0).selectOption('replace');
    await conflicts.nth(1).selectOption('rename');
    const confirm = dialog.getByRole('button', { name: 'Confirm replacement (1)' });
    assert(await confirm.isDisabled());
    await dialog.getByRole('textbox').fill('new-summary.csv');
    await page.setViewportSize({ width: 360, height: 640 });
    assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Archive merge dialog overflows');
    await confirm.click();
    await dialog.waitFor({ state: 'hidden' });
    const [id, archive, version, choices] = await page.evaluate(() => window.__merge);
    assert.equal(id, 's1');
    assert(archive.endsWith('/release.zip'));
    assert.equal(version, 'reviewed');
    assert.deepEqual(choices, [
      { path: 'etc/app.conf', action: 'replace' },
      { path: 'reports/summary.csv', action: 'rename', name: 'new-summary.csv' },
      { path: 'release.zip', action: 'skip' },
    ]);
    await context.close();
  }

  for (const [theme, lang] of [['Dark', 'zh-CN'], ['Light', 'en']]) {
    const { context, page } = await openRoute('?sftp=s1&theme=' + theme + '&lang=' + lang, { theme, lang, files: 3, batch: true });
    const initialPath = page.locator('.sftp-path-input');
    await initialPath.fill('/reports');
    await initialPath.press('Enter');
    await page.locator('.sftp-panel[data-directory="/reports"] [role="grid"][aria-busy="false"]').waitFor();
    await page.locator('.sftp-mode-switch [role="tab"]').last().click();
    const remote = page.locator('.sftp-dual-standalone [role="listbox"]').last();
    await remote.getByRole('option').last().waitFor();
    await remote.press('Control+a');
    await page.locator('.sftp-dual-transfer-btn').last().click();
    const batch = page.locator('.sftp-batch');
    await page.waitForFunction(() => document.querySelector('.sftp-batch [role="progressbar"]')?.getAttribute('aria-valuenow') === '3');
    assert.equal((await page.evaluate(() => window.__downloads)).length, 3, 'The queue stopped after the failed file');
    await batch.locator('summary').click();
    await batch.getByText('Connection interrupted while downloading report-2.csv', { exact: false }).waitFor();
    for (const width of [920, 360]) {
      await page.setViewportSize({ width, height: 640 });
      const overflow = await page.locator('.sftp-dual-workspace, .sftp-batch, .sftp-batch-heading')
        .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      assert.deepEqual(overflow, [], lang + ' batch controls overflow at ' + width + 'px');
      assert(await batch.locator('.sftp-batch-retry').isVisible(), 'Retry is hidden by the batch layout');
      await page.screenshot({ path: join(out, 'batch-' + theme + '-' + lang + '-' + width + '.png'), animations: 'disabled' });
    }
    await page.evaluate(() => { window.__retriedBatch = true; });
    await batch.locator('.sftp-batch-retry').click();
    await page.waitForFunction(() => window.__downloads.length === 4);
    assert.deepEqual(await page.evaluate(() => window.__downloads[3]), ['s1', {
      direction: 'download', localDir: '/home/smoke', remoteDir: '/reports', name: 'report-2.csv',
      source: { size: 512, modTime: '2026-12-12T00:00:00Z' },
    }]);
    await context.close();
  }

  assert.equal(errors.length, 0, 'Unexpected page errors\n' + errors.join('\n'));
  console.log(JSON.stringify({ status: 'passed', mode: production ? 'production' : 'development', screenshots: out,
    checks: ['dark boot', 'quick connect', 'first-page validation and test cancellation', 'batch selection across filters', 'monitor trends', '10,000-file single/dual virtual lists', 'shared folder, file shortcuts and document opening', 'standalone transfer card', 'terminal restore acknowledgement and queued output', 'focus after terminal search',
      'shared speed limit revisions', 'scoped bulk controls and cancel confirmation', 'batch failure continuation and retry',
      'route-bound retry and overwrite confirmation', 'previewed archive conflicts', '360px transfer layouts in both themes and languages'] }));
} finally {
  if (browser) await browser.close();
  if (production) {
    await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
  } else await server.close();
}
