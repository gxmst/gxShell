// Requires Playwright on Node's module path. Uses isolated mocked Wails APIs;
// no running desktop app, server credentials or application data are touched.
// Pass --preview after a build to check the production bundle and worker assets.
/* global window, document */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const out = await mkdtemp(join(tmpdir(), 'gxshell-workbench-'));
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const production = process.argv.includes('--preview');
const server = production
  ? await preview({ root, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
  : await createServer({ root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
if (!production) await server.listen();
let browser;
let page;
const errors = [];
try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true, args: ['--enable-webgl', '--use-angle=swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  context.setDefaultTimeout(30000);
  context.setDefaultNavigationTimeout(30000);
  await context.addInitScript(() => {
    const events = new Map();
    window.smokeEmit = (name, data) => { for (const callback of events.get(name) || []) callback(data); };
    window.smokeWrites = [];
    window.smokeDocumentWrites = [];
    window.smokeDocuments = {};
    window.smokeSiblings = null;
    window.smokeBackups = [];
    window.smokeQuit = false;
    const vaultNames = new Set(['teldrive-api-hash', 'a'.repeat(64)]);
    let settings = {
      themeName: 'Light', language: 'zh-CN', highlightLevel: 'basic', highlightRules: [], monitorEnabled: false, monitorIntervalSec: 5, connectionTimeout: 15,
      sidebarWidth: 290, sidebarSplitPct: 45, smartHighlight: true, restoreWorkspace: false, cliServerEnabled: false, updateCheckEnabled: false,
      ai: { provider: '', apiKey: '', endpoint: '', model: '' }, sessionLog: { enabled: false, timestamps: true, maxFileMb: 10, maxSessionMb: 100 },
      terminal: { fontFamily: 'Consolas, monospace', fontSize: 14, lineHeight: 1.25, cursorStyle: 'block', cursorBlink: true, themeName: 'Light', backgroundOpacity: 1, scrollbackLines: 5000 },
    };
    let profiles = ['web-01', 'api-01', 'db-01', 'backup-01'].map((id, index) => ({ id, name: index === 0 ? '生产环境 / 华东区域 / primary-database-cluster / maintenance-connection-web-01' : id, group: index < 2 ? 'Production' : 'Infrastructure', host: `${id}.test`, port: 22, username: 'ops', authType: 'agent', rememberPassword: false, favorite: false, tags: [], tunnels: [], cliEnabled: false, autoReconnect: false, description: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...(index === 2 ? { terminal: { ...settings.terminal, themeName: 'Dark', fontSize: 18, backspaceKey: 'ctrl-h', deleteKey: 'del' } } : {}) }));
    profiles = profiles.map(p => ({ ...p, endpointId: 'endpoint-' + p.id }));
    let sessions = profiles.map((p) => ({ id: `session-${p.id}`, profileId: p.id, runtimeId: `profile:${p.id}`, generation: 1, name: p.name, state: 'connected', cols: 80, rows: 24, endpointId: p.endpointId, host: p.host, port: p.port, username: p.username }));
    const source = { rootId: 'root-2', relPath: 'health.md', revision: 'version-a' };
    const step = { name: '检查主机运行时间', startLine: 3, endLine: 3, command: 'uptime' };
    let operation;
    const app = {
      GetSettings: () => settings, UpdateSettings: (value) => { settings = value; return value; }, GetVersion: () => '1.8.0', GetStartupFile: () => '',
      UpdatePreferences: (value) => { settings = { ...settings, ...value }; window.smokeEmit('settings:changed', settings); return settings; },
      OpenConnectionWindow: (kind, id) => { window.smokeWindowRequest = { kind, id }; },
      OpenSettingsWindow: () => { window.smokeWindowRequest = { kind: 'settings' }; },
      CloseConnectionWindow: () => { window.smokeWindowClosed = true; },
      ListProfiles: () => profiles, ListCommands: () => [], ListSessions: () => sessions, GetAppInfo: () => ({ dataDir: 'isolated-smoke-data' }),
      SearchRunbookReport: () => ({ scannedFiles: 500, truncated: true, rootCount: 2, skippedRoots: [], readErrors: 0, omittedHits: 0,
        matches: [{ ...source, startLine: 1, endLine: 4, excerpt: '1: # 健康检查\n3: uptime' }] }),
      ReadRunbookDocument: () => ({ steps: [step], excerpt: { startLine: 1, endLine: 4, totalLines: 4, content: '1: # 健康检查\n2: ```sh name="检查主机运行时间"\n3: uptime\n4: ```' } }),
      ExecuteRunbookStep: request => {
        window.smokeStep = JSON.parse(JSON.stringify(request));
        operation = { id: 'audit-runbook', timestamp: new Date().toISOString(), source: 'gui', operation: 'runbook.step',
          target: step.name, hostLabel: 'api-01', sessionId: request.sessionId, durationMs: 83, outcome: 'success',
          runbook: { ...source, startLine: 3, endLine: 3, mode: request.mode, exitCode: 0 } };
        window.smokeEmit('audit:recorded', operation);
        return { entry: operation, output: 'up 1 day', truncated: false, auditSaved: true };
      },
      ReviewRunbookStep: (id, review, note) => {
        operation = { ...operation, id, runbook: { ...operation.runbook, review, note, reviewedAt: new Date().toISOString() } };
        window.smokeEmit('audit:recorded', operation);
        return operation;
      },
      GetLatestMetrics: (sessionId) => ({
        sessionId, online: true, cpuPercent: 12, memoryPercent: 62, memoryUsedMb: 1211, memoryTotalMb: 1936,
        diskPercent: 38, diskUsed: '7.5 GB', diskTotal: '19.5 GB', latencyMs: 382,
        probeHistory: [{ method: 'icmp', state: 'reply', rttMs: 18, at: new Date().toISOString() }],
        networkRxPerSec: 21900, networkTxPerSec: 19800, loadAverage: '0.10 0.08 0.04',
      }),
      ListLogFiles: () => [], ListSessionLogFiles: () => [{ name: '2026-09-08-web-01.log', size: 1234, modTime: new Date().toISOString() }], ReadSessionLogFile: () => '[2026-09-08] session log entry',
      LocalHomeDir: () => '/home/smoke',
      ListLocalDir: dir => [{ name: 'notes.txt', path: dir + '/notes.txt', isDir: false, size: 128 }],
      ListRemoteDir: (_id, path) => {
        window.smokeRemoteReads = (window.smokeRemoteReads || 0) + 1;
        return ['.cache', '.config', '.docker', '.ssh', 'application-production.yaml', 'README.md'].map((name, i) => ({ name, path: `${path}/${name}`, isDir: i < 4, size: 2048, modTime: '2026-09-28T10:00:00Z' }));
      }, ListTextFilesInDir: () => window.smokeSiblings || ['/notes.md', '/deploy.md', '/Dockerfile', '/.env.production', '/settings.jsonc', '/events.ndjson', '/service.yml'], ReadLocalFile: (path) => ({ version: 'smoke-version', content: window.smokeDocuments[path] ?? (path.endsWith('.jsonc') ? '// deployment note\n{"big":9007199254740993,"enabled":true,}\n' : '# Notes\n\n中文说明\n\n```sh\necho ready\n```') }), RestoreTextFiles: (paths) => paths,
      WriteLocalFile: (path, content) => { window.smokeDocumentWrites.push({ path, content }); return { version: 'smoke-saved', conflict: false }; },
      WriteToTerminal: (id, data) => { window.smokeWrites.push({ id, data }); },
      UpdateProfilesBatch: (ids, patch) => { profiles = profiles.map((p) => ids.includes(p.id) ? { ...p, ...patch } : p); return profiles; },
      Disconnect: (id) => { sessions = sessions.filter((s) => s.id !== id); },
      IsRecording: () => false, IsTextContextMenuRegistered: () => false, IsWindowMaximised: () => false,
      CloseWindow: () => { window.smokeQuit = true; },
      ExportBackup: (_passphrase, _workspaces, includeSecrets, includePrivateKeys) => {
        window.smokeBackups.push({ action: 'export', includeSecrets, includePrivateKeys });
        return { path: 'isolated-smoke-backup.gxbak', warnings: window.smokeExportWarnings || [] };
      },
      PreviewBackup: (_passphrase, workspaces, policy, restoreSettings) => {
        window.smokeBackups.push({ action: 'preview', policy, restoreSettings });
        window.smokeBackupPrevious = workspaces;
        return JSON.stringify({
          token: 'smoke-preview', createdAt: '2026-09-10T00:00:00Z', profiles: 1, commands: 2, workspacesAdded: 0, skipped: 1,
          privateKeys: 1, namedSecrets: 1, knownHosts: 2, settings: restoreSettings, workspaces,
          aiChanges: restoreSettings ? [
            { field: 'provider', before: 'openai', after: 'custom' },
            { field: 'endpoint', before: 'https://current-ai.invalid/v1', after: 'https://very-long-imported-ai-host.invalid/compatibility/api/v1' },
            { field: 'model', before: 'current-model', after: 'imported-model' },
          ] : [],
          changes: [{ kind: 'profile', name: 'Imported server', action: 'add' }, { kind: 'profile', name: 'Existing server', action: 'keep' }],
          warnings: ['External document is unavailable; copy it separately: /previous-computer/operations/runbooks/long-document-name.md'],
        });
      },
      ApplyBackup: (token, previous) => {
        if (token !== 'smoke-preview' || previous !== window.smokeBackupPrevious) throw new Error('Wrong backup preview');
        return new Promise((resolve) => { window.smokeFinishImport = () => { window.smokeBackups.push({ action: 'apply' }); resolve(); }; });
      },
      DiscardBackupPreview: () => undefined,
      ListNamedSecrets: () => [...vaultNames].sort().map((alias) => ({ alias, reference: `secret://${alias}` })),
      SaveNamedSecret: (alias, value, replace) => {
        assertMock(value === 'isolated-fake-value' && replace === vaultNames.has(alias));
        vaultNames.add(alias);
      },
      DeleteNamedSecret: (alias) => { vaultNames.delete(alias); },
    };
    function assertMock(ok) { if (!ok) throw new Error('Unexpected isolated credential operation'); }
    window.go = { app: { App: new Proxy(app, { get: (target, key) => (...args) => Promise.resolve(target[key] ? target[key](...args) : /^List|^Read/.test(String(key)) ? [] : undefined) }) } };
    window.runtime = new Proxy({ EventsOnMultiple: (name, callback) => { const list = events.get(name) || new Set(); list.add(callback); events.set(name, list); return () => list.delete(callback); } }, { get: (target, key) => target[key] || (() => undefined) });
  });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error' && /Maximum update|Cannot update|ErrorBoundary/.test(message.text())) errors.push(message.text()); });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.xterm').first().waitFor();
  // Hover actions must leave the center of a narrow server row clickable.
  // The row itself connects, so only the duplicate play button can collapse.
  for (const width of [240, 328, 480]) {
    const grip = page.getByRole('separator', { name: '调整侧栏宽度', exact: true });
    await grip.focus();
    await page.keyboard.press('Home');
    for (let value = 240; value < width; value += 16) await page.keyboard.press('ArrowRight');
    const row = page.locator('.server-row').filter({ hasText: 'maintenance-connection-web-01' }).first();
    await row.hover();
    assert(await row.evaluate((node, width) => {
      const bounds = node.getBoundingClientRect();
      const list = node.closest('.server-list').getBoundingClientRect();
      const actions = [...node.querySelectorAll('.row-actions button')];
      const buttons = actions.filter(button => button.getClientRects().length).map(button => button.getBoundingClientRect());
      const row = node.querySelector('.server-row-main');
      const hit = row.getBoundingClientRect();
      const center = document.elementFromPoint(hit.x + hit.width / 2, hit.y + hit.height / 2);
      const title = node.querySelector('.server-title-line').getBoundingClientRect();
      const address = node.querySelector('.server-subtitle').getBoundingClientRect();
      return bounds.right <= list.right + 1 && row.contains(center) && actions.length === 4 &&
        buttons.length === (width === 240 ? 3 : 4) && buttons.every((box, index) =>
        box.width >= 24 && box.left >= bounds.left && box.right <= bounds.right &&
        box.bottom <= address.top + 1 && (!index || box.left >= buttons[index - 1].right)) &&
        title.right - parseFloat(window.getComputedStyle(node.querySelector('.server-title-line')).paddingRight) <= buttons[0].left;
    }, width), `Server controls overlap at sidebar width ${width}`);
    await page.screenshot({ path: join(out, `server-actions-${width}.png`), animations: 'disabled' });
  }
  if (process.argv.includes('--runbooks')) {
    await page.setViewportSize({ width: 900, height: 620 });
    await page.getByRole('separator', { name: '调整侧栏宽度', exact: true }).press('Home');
    const current = await page.locator('.terminal-stage .terminal-host:not(.terminal-hidden)').getAttribute('data-tab-id');
    const palette = page.locator('.cmdk-global');
    const search = palette.getByRole('combobox');
    await page.keyboard.press('Control+k');
    await search.fill('runbooks');
    await search.press('Enter');
    const modal = page.locator('.runbook-dialog');
    await modal.getByRole('searchbox').fill('健康检查');
    await modal.getByRole('searchbox').press('Enter');
    await modal.locator('.runbook-match').click();
    assert.equal(await modal.getByRole('combobox', { name: '执行目标' }).inputValue(), current);
    await modal.getByRole('button', { name: '关闭' }).click();
    await modal.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '折叠侧栏', exact: true }).click();
    await page.keyboard.press('Control+Shift+F11');
    await page.locator('.app-shell[data-zen="true"][data-collapsed="true"]').waitFor();
    await page.keyboard.press('Control+k');
    await search.fill('命令');
    await palette.locator('.cmdk-item-title').filter({ hasText: /^命令$/ }).click();
    const commands = page.locator('.app-shell[data-zen="false"][data-collapsed="false"] .command-panel');
    const header = commands.locator('.panel-page-header');
    await header.waitFor();
    assert(await header.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'Narrow command header overflows');
    await commands.getByRole('textbox').fill('健康检查');
    await commands.getByRole('combobox').selectOption('session-api-01');
    await commands.getByRole('button', { name: '运维手册', exact: true }).click();
    await modal.getByText(/搜索范围不完整/).waitFor();
    await modal.locator('.runbook-match').click();
    await modal.getByRole('combobox', { name: '具名步骤' }).selectOption('3');
    assert.equal(await modal.getByRole('combobox', { name: '执行目标' }).inputValue(), 'session-api-01');
    assert.equal(await page.evaluate(() => window.smokeStep), undefined);
    assert(await modal.locator('.runbook-body').evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'Runbook preview overflows');
    await page.screenshot({ path: join(out, 'runbook-preview.png'), animations: 'disabled' });
    await modal.getByRole('button', { name: /前往审批/ }).click();
    await modal.getByText('up 1 day').waitFor();
    assert.deepEqual(await page.evaluate(() => window.smokeStep), {
      source: { rootId: 'root-2', relPath: 'health.md', revision: 'version-a' }, startLine: 3, sessionId: 'session-api-01',
      mode: 'exec', target: { endpointId: 'endpoint-api-01', profileEndpointId: 'endpoint-api-01', generation: 1, production: false },
    });
    await modal.getByRole('button', { name: '关闭' }).click();
    await page.getByRole('button', { name: '通知中心' }).click();
    await page.getByRole('tab', { name: '变更审计' }).click();
    await page.getByRole('button', { name: '复查步骤' }).click();
    assert.equal(await modal.getByText('up 1 day').count(), 0);
    await modal.getByRole('button', { name: '查看原始步骤' }).click();
    await modal.getByText('uptime', { exact: true }).waitFor();
    await modal.getByRole('button', { name: '仍需处理' }).click();
    await modal.getByRole('textbox').fill('需核对运行时间');
    await modal.getByRole('button', { name: '保存', exact: true }).click();
    await modal.getByText(/复查已保存/).waitFor();
    await modal.getByText(/退出码 0/).waitFor();
    await page.screenshot({ path: join(out, 'runbook-review.png'), animations: 'disabled' });
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log(JSON.stringify({ status: 'passed', screenshots: out, checks: ['palette runbooks', 'reveal collapsed tools from Zen mode', 'narrow command header', 'runbook coverage', 'physical SSH target', 'audit review', 'original step'] }));
  } else if (process.argv.includes('--tab-readability')) {
    const longDocument = 'troubleshooting-production-database-pool.md';
    const shortDocument = 'ops.yml';
    const fixtures = ['部署备注.md', shortDocument, longDocument];
    for (const filename of fixtures) {
      await page.evaluate(name => window.smokeEmit('file:open-external', '/' + name), filename);
      await page.getByRole('tab', { name: filename, exact: true }).waitFor();
    }

    const expectedTitles = [
      '生产环境 / 华东区域 / primary-database-cluster / maintenance-connection-web-01',
      'api-01', 'db-01', 'backup-01', ...fixtures,
    ].sort();
    const readVisibleTitles = () => page.locator('.tabs-scroll .tab').evaluateAll(tabs => tabs.flatMap(tab => {
      const title = tab.querySelector('.tab-title');
      const strip = tab.closest('.tabs-scroll').getBoundingClientRect();
      const button = tab.getBoundingClientRect();
      const box = title.getBoundingClientRect();
      if (button.width === 0 || button.right <= strip.left || button.left >= strip.right) return [];
      return [{
        text: title.textContent,
        active: tab.classList.contains('tab-active'),
        wholeTab: button.left >= strip.left - 1 && button.right <= strip.right + 1,
        slotWidth: button.width,
        titleWidth: Math.min(box.right, strip.right) - Math.max(box.left, strip.left),
        fullTitle: title.scrollWidth <= title.clientWidth + 1,
      }];
    }));
    const viewports = [1280, 1156, 900, 540];
    const layoutMeasurements = [];
    for (const width of viewports) {
      await page.setViewportSize({ width, height: 720 });
      await page.getByRole('button', { name: '全部标签', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '全部标签', exact: true });
      const labels = await picker.locator('.tab-overflow-main').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')).sort());
      assert.deepEqual(labels, expectedTitles, 'The tab picker must include every complete title');
      const filter = picker.getByRole('textbox');
      assert(await filter.evaluate(input => document.activeElement === input), 'Tab picker did not focus search');
      if (width === 900) await picker.screenshot({ path: join(out, 'tab-picker-900.png'), animations: 'disabled' });
      await filter.fill(longDocument);
      await filter.press('Enter');
      await picker.waitFor({ state: 'hidden' });
      const active = page.getByRole('tab', { name: longDocument, exact: true, selected: true });
      await active.waitFor();
      await page.waitForTimeout(180);
      assert.equal(await page.locator('.tab-active .tab-title').textContent(), longDocument, 'Enter did not activate the filtered document');
      const titles = await readVisibleTitles();
      const selected = titles.find(title => title.active);
      assert(selected?.wholeTab && selected.titleWidth >= 52, `Active title is clipped at ${width}px: ${JSON.stringify(titles)}`);
      assert(titles.every(title => title.wholeTab && (title.text.length > 12 ? title.titleWidth >= 52 : title.fullTitle)), `Visible titles lost their readable width at ${width}px: ${JSON.stringify(titles)}`);
      const hidden = expectedTitles.length - titles.length;
      if (width === 1280) assert.equal(hidden, 0, 'All seven tabs should fit at 1280px');
      if (width === 1156) assert(titles.length >= 5, 'Most tabs should fit at the screenshot width');
      if (width <= 900) assert(hidden > 0, `Expected some tabs to be in the picker at ${width}px`);
      const widths = titles.map(title => title.slotWidth);
      assert(Math.max(...widths) - Math.min(...widths) <= 6, `Tab widths diverged at ${width}px: ${widths}`);
      assert.equal(await page.locator('.tab-list-toggle .tab-count').innerText(), hidden ? `+${hidden}` : String(expectedTitles.length));
      const topbar = page.locator('.topbar');
      assert(await topbar.evaluate(bar => bar.scrollWidth <= bar.clientWidth + 1), `Window controls overflow at ${width}px`);
      assert(await topbar.evaluate(bar => {
        const draggable = (selector) => window.getComputedStyle(bar.querySelector(selector)).getPropertyValue('--wails-draggable').trim();
        return draggable('.topbar-brand') === 'drag' && draggable('.tabs-scroll') === 'drag' &&
          ['.tab-main', '.tab-list-toggle', '.window-controls button'].every(selector => draggable(selector) === 'no-drag');
      }), 'Tabs and controls must opt out of title bar dragging');
      await topbar.screenshot({ path: join(out, `tab-readability-${width}.png`), animations: 'disabled' });
      layoutMeasurements.push({ width, hidden, slotWidth: Math.round(widths[0]), titleWidths: titles.map(title => Math.round(title.titleWidth)) });

      await active.focus();
      await page.keyboard.press('ArrowLeft');
      const next = page.getByRole('tab', { name: shortDocument, exact: true, selected: true });
      await next.waitFor();
      assert(await next.evaluate(button => document.activeElement === button), 'Arrow navigation moved focus out of the tab strip');
      const short = (await readVisibleTitles()).find(title => title.active);
      assert(short?.wholeTab && short.fullTitle, `A short tab title was truncated at ${width}px`);
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status: 'passed', mode: production ? 'production' : 'development', screenshots: out, layoutMeasurements, checks: ['seven mixed-length titles', 'equal-width tab slots and readable labels', 'complete tab picker with keyboard selection', 'arrow navigation preserves focus', 'title bar drag and button hit areas'] }));
  } else if (process.argv.includes('--vault')) {
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.waitForFunction(() => window.smokeWindowRequest?.kind === 'settings');
    page = await context.newPage();
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(new URL('?settings', server.resolvedUrls.local[0]).href);
    await page.getByRole('tab', { name: '凭据与密钥库', exact: true }).click();
    const vault = page.locator('.settings-card[data-category="vault"]');
    await vault.getByRole('button', { name: '添加凭据', exact: true }).waitFor();
    await vault.locator('.named-secret-row').first().waitFor();
    for (const width of [440, 640, 980]) {
      await page.setViewportSize({ width, height: 660 });
      await vault.scrollIntoViewIfNeeded();
      assert(await vault.locator('.named-secret-row').evaluateAll((rows) => rows.every((row) => {
        const box = row.getBoundingClientRect();
        const actions = row.querySelector('.named-secret-actions').getBoundingClientRect();
        const copy = row.querySelector('.named-secret-copy').getBoundingClientRect();
        return row.scrollWidth <= row.clientWidth + 1 && (copy.right <= actions.left || copy.bottom <= actions.top) && actions.right <= box.right;
      })), `Vault rows overflow at ${width}`);
      await page.screenshot({ path: join(out, `vault-${width}.png`), animations: 'disabled' });
    }
    await vault.getByRole('button', { name: '添加凭据', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: '添加凭据', exact: true });
    await dialog.getByLabel('凭据名称', { exact: true }).fill('teldrive-api-id');
    const input = dialog.getByLabel('凭据内容', { exact: true });
    assert.equal(await input.getAttribute('type'), 'password');
    await input.fill('isolated-fake-value');
    assert.equal(await input.getAttribute('value'), null);
    await page.screenshot({ path: join(out, 'vault-masked-entry.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '保存凭据', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const row = vault.locator('.named-secret-row').filter({ hasText: 'teldrive-api-id' });
    await row.getByRole('button', { name: '替换凭据', exact: true }).click();
    dialog = page.getByRole('dialog', { name: '替换凭据', exact: true });
    assert.equal(await dialog.getByLabel('凭据内容', { exact: true }).inputValue(), '');
    await dialog.getByLabel('凭据内容', { exact: true }).fill('isolated-fake-value');
    await dialog.getByRole('button', { name: '保存凭据', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await row.getByRole('button', { name: '删除凭据', exact: true }).click();
    dialog = page.getByRole('dialog', { name: '删除凭据', exact: true });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await row.waitFor();
    await row.getByRole('button', { name: '删除凭据', exact: true }).click();
    await page.getByRole('dialog', { name: '删除凭据', exact: true }).getByRole('button', { name: '删除凭据', exact: true }).click();
    await row.waitFor({ state: 'hidden' });
    await page.locator('.app-shell').evaluate((node) => { node.dataset.theme = 'Dark'; });
    await vault.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, 'vault-dark.png'), animations: 'disabled' });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status: 'passed', screenshots: out, checks: ['vault rows at three widths', 'masked manual entry', 'reference-only list', 'blank replacement form', 'cancelled and confirmed deletion', 'light and dark themes'] }));
  } else if (process.argv.includes('--sftp')) {
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await page.locator('.sftp-file-row').first().waitFor();
    const reads = await page.evaluate(() => window.smokeRemoteReads);
    await page.locator('.activity-rail .rail-btn').first().click();
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await page.locator('.sftp-file-row').first().waitFor();
    assert.equal(await page.evaluate(() => window.smokeRemoteReads), reads, 'Switching drawers refetched a fresh directory');
    const grid = page.getByRole('grid', { name: '远程文件' });
    await grid.press('End');
    await grid.press('F2');
    const rename = page.getByRole('dialog', { name: '重命名文件' });
    const filename = rename.getByRole('textbox');
    assert.equal(await filename.inputValue(), 'README.md');
    assert.equal(await filename.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), 'README');
    await filename.press('Escape');
    await rename.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'grid');
    await page.keyboard.press('Control+f');
    assert(await page.getByLabel('筛选文件…').evaluate(el => document.activeElement === el));
    await page.keyboard.press('Control+l');
    assert(await page.getByLabel('目录路径').evaluate(el => document.activeElement === el));
    await page.keyboard.press('Escape');
    await page.locator('.sftp-suggest').waitFor({ state: 'hidden' });
    const beforeRefresh = await page.evaluate(() => window.smokeRemoteReads);
    await page.keyboard.press('F5');
    await page.waitForFunction(count => window.smokeRemoteReads > count, beforeRefresh);
    for (const width of [240, 328, 480]) {
      const grip = page.getByRole('separator', { name: '调整侧栏宽度', exact: true });
      await grip.focus(); await page.keyboard.press('Home');
      for (let value = 240; value < width; value += 16) await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(100);
      if (width < 380) {
        const sorting = page.getByRole('group', { name: '文件排序' });
        const widths = await sorting.getByRole('button').evaluateAll(buttons => buttons.map(button => button.clientWidth));
        assert.equal(widths.length, 3);
        assert(Math.max(...widths) - Math.min(...widths) <= 1, 'Narrow lists need equal-width sort buttons');
        const bySize = sorting.getByRole('button', { name: '大小' });
        await bySize.click();
        assert.equal(await bySize.getAttribute('aria-pressed'), 'true');
        await sorting.getByRole('button', { name: '名称' }).click();
      }
      const name = page.locator('.sftp-file-name').filter({ hasText: '.config' });
      assert(await name.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), `Short filename truncated at ${width}`);
      await page.screenshot({ path: join(out, `sftp-${width}.png`), animations: 'disabled' });
    }
    for (const theme of ['Light', 'Dark', 'Sakura Mist', 'Matcha Green', 'Yuzu Study', 'Deep Blue', 'Ember Terminal', 'Twilight Amber']) {
      await page.locator('.app-shell').evaluate((node, theme) => { node.dataset.theme = theme; }, theme);
      await page.screenshot({ path: join(out, `theme-${theme}.png`), animations: 'disabled' });
    }
    const path = page.getByLabel('目录路径', { exact: true });
    await path.fill('/srv/site');
    await path.press('Enter');
    await page.locator('.sftp-panel[data-directory="/srv/site"] [role="grid"][aria-busy="false"]').waitFor();
    await page.getByTitle('双栏传输浏览器').click();
    const card = page.locator('.floating-card');
    const remote = card.getByRole('listbox', { name: '远程' });
    await remote.getByRole('option', { name: 'README.md' }).waitFor();
    assert.equal(await card.getByLabel('远程 目录路径').inputValue(), '/srv/site');
    await remote.press('Control+f');
    await page.keyboard.type('readme');
    await page.keyboard.press('Escape');
    assert.equal(await card.getByLabel('远程 筛选文件…').inputValue(), '');
    await page.keyboard.press('Escape');
    assert(await remote.evaluate(el => el === document.activeElement));
    for (const width of [910, 620, 465]) {
      await page.setViewportSize({ width, height: 520 });
      await page.waitForFunction(() => {
        const box = document.querySelector('.floating-card')?.getBoundingClientRect();
        return box && box.left >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight;
      });
    }
    await page.keyboard.press('Escape');
    await card.waitFor({ state: 'hidden' });
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log(JSON.stringify({ status: 'passed', screenshots: out, checks: ['directory cache on drawer switches', 'file shortcuts and focus after rename', 'file names at three panel widths', 'eight theme surfaces', 'floating transfer folder and bounds'] }));
  } else if (process.argv.includes('--ui')) {
    const filter = page.locator('.sidebar-filter input');
    await filter.focus();
    await page.evaluate(() => {
      for (const message of ['已复制', '文件已保存', '正在加载']) window.smokeEmit('terminal:notice', { message });
    });
    const toast = page.locator('.toast-stack');
    await toast.locator('.toast-more').waitFor();
    assert.equal(await toast.locator('.toast').count(), 1);
    assert(await toast.evaluate(el => el.getBoundingClientRect().bottom < window.innerHeight / 2));
    await toast.locator('.toast-more').click();
    assert.equal(await toast.locator('.toast').count(), 3);
    assert(await filter.evaluate(el => el === document.activeElement));
    await page.keyboard.press('Escape');
    assert.equal(await toast.locator('.toast').count(), 1);
    assert(await filter.evaluate(el => el === document.activeElement));
    await page.mouse.move(0, 0);
    await toast.waitFor({ state: 'hidden' });
    await page.evaluate(() => {
      for (const jobId of ['one', 'two']) window.smokeEmit('sftp:progress', {
        sessionId: 'session-web-01', jobId, direction: 'upload', path: '/test/' + jobId, done: 2, total: 8,
      });
    });
    await page.locator('.transfer-indicator').waitFor();
    assert.equal(await page.locator('.transfer-progress-chip').count(), 0);
    await page.locator('.activity-center-trigger').click();
    await page.locator('.transfer-progress-chip').first().waitFor();
    assert.equal(await page.locator('.transfer-progress-chip').count(), 2);
    await filter.click();
    await page.locator('.activity-center-panel').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '展开监控卡片', exact: true }).click();
    await page.screenshot({ path: join(out, 'monitor-expanded.png'), animations: 'disabled' });
    assert.equal(await page.locator('.probe-values strong').first().innerText(), '18 ms');
    assert.equal(await page.locator('.tsb-latency-bad').count(), 0);
    await page.setViewportSize({ width: 540, height: 260 });
    const monitorInView = () => page.waitForFunction(() => {
      const body = document.querySelector('.current-server-block .tool-body')?.getBoundingClientRect();
      return body && body.height > 0 && body.top > 0 && body.bottom <= window.innerHeight;
    });
    await monitorInView();
    await page.getByRole('button', { name: '折叠监控卡片' }).click();
    await page.locator('.current-server-title-bar').click();
    await monitorInView();
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log(JSON.stringify({ status: 'passed', screenshots: out, checks: ['safe server actions at three sidebar widths', 'grouped notifications and focus retention', 'in-panel transfer progress', 'monitor controls after resize', 'probe latency independent of collection duration'] }));
  } else {
  // Restore the fixture's preferred width before the existing geometry checks.
  await page.evaluate(() => { window.location.reload(); });
  await page.locator('.xterm').first().waitFor();
  // Selecting another session moves the accent without remounting the host.
  // Exercise keyboard navigation while the previous transition is running.
  const tabButtons = page.locator('.tabs-scroll .tab-main');
  const firstHost = await page.locator('.terminal-host').first().elementHandle();
  await tabButtons.first().focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => {
    const marker = document.querySelector('.tab-indicator');
    const active = document.querySelector('.tab-active');
    if (!marker || !active || document.activeElement !== active.querySelector('.tab-main')) return false;
    const rect = marker.getBoundingClientRect();
    const target = active.getBoundingClientRect();
    return Math.abs(rect.left - target.left) < 1 && Math.abs(rect.width - target.width) < 1;
  });
  assert(await tabButtons.nth(2).evaluate(button => button === document.activeElement));
  assert(await firstHost.evaluate(host => host.isConnected && host.classList.contains('terminal-hidden')));
  await page.keyboard.press('Home');

  const toolNav = page.locator('.activity-rail').getByRole('button', { name: '工具', exact: true });
  await toolNav.click();
  const strip = await page.locator('.subnav-strip').elementHandle();
  const logs = page.locator('.subnav-chip').filter({ hasText: '日志' });
  await logs.click();
  assert(await strip.evaluate(node => node.isConnected), 'Switching tools replaced their navigation');
  assert.equal(await logs.getAttribute('aria-pressed'), 'true');
  await page.locator('.activity-rail').getByRole('button', { name: '连接', exact: true }).click();

  // A menu in its exit phase must stop accepting input. Reopen before the
  // exit timer fires to ensure focus returns even when React recycles it.
  const picker = page.locator('.tab-list-toggle');
  await picker.click();
  assert(await picker.evaluate(async button => {
    const menu = document.querySelector('.tab-overflow-dropdown');
    const input = menu.querySelector('input');
    button.click();
    await Promise.resolve();
    if (!menu.inert || !menu.isConnected) return false;
    button.click();
    await Promise.resolve();
    return !menu.inert && input === document.activeElement;
  }), 'A fading tab picker still accepts input or loses focus on rapid reopen');
  await page.keyboard.press('Escape');
  await page.locator('.tab-overflow-dropdown').waitFor({ state: 'detached' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await picker.click();
  assert(await picker.evaluate(async button => {
    const menu = document.querySelector('.tab-overflow-dropdown');
    button.click();
    await Promise.resolve();
    return !menu.isConnected;
  }), 'Reduced motion should unmount a menu immediately');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // Exercise the installed xterm parser and the actual scrollback marker.
  const shellOutput = data => page.evaluate(data => window.smokeEmit('terminal:data', {
    sessionId: 'session-web-01', data,
  }), data);
  await shellOutput('prompt\r\n\x1b]133;C\x07');
  await page.locator('.tsb-command[data-outcome="running"]').waitFor();
  await shellOutput('start\r\n' + 'working\r\n'.repeat(150) + '\x1b]133;D;7\x07');
  const failed = page.locator('.tsb-command[data-outcome="failure"]');
  await failed.waitFor();
  assert.equal(await failed.textContent(), '退出码 7');
  // xterm 6 draws its own scrollbar, independent of DOM scrollTop.
  const slider = '.terminal-host:not(.terminal-hidden) .xterm .scrollbar.vertical .slider';
  await page.waitForFunction(selector => document.querySelector(selector)?.offsetTop > 0, slider);
  await failed.click();
  await page.waitForFunction(selector => document.querySelector(selector)?.offsetTop === 0, slider);
  await shellOutput('\x1b]633;C\x07\x1b]633;D\x07');
  await page.locator('.tsb-command[data-outcome="unknown"]').waitFor();
  await shellOutput('\x1b]633;C\x07\x1b]633;D;0\x07');
  await page.locator('.tsb-command[data-outcome="success"]').waitFor();
  await page.locator('.terminal-host:not(.terminal-hidden) .xterm-helper-textarea').focus();
  await page.keyboard.press('Control+f');
  await page.locator('.cmdk-find input').fill('working');
  await page.keyboard.press('Escape');
  await page.locator('.terminal-host:not(.terminal-hidden) .xterm-helper-textarea:focus').waitFor({ state: 'attached' });
  // The zoom shortcut must not submit a pending shell line when the current
  // terminal has no split. A following ordinary key flushes the input queue.
  await page.keyboard.press('Control+Shift+Enter');
  await page.keyboard.press('s');
  await page.waitForFunction(() => window.smokeWrites.some(write => write.data.includes('s')));
  assert.deepEqual(await page.evaluate(() => window.smokeWrites.splice(0)), [{ id: 'session-web-01', data: 's' }]);
  await page.locator('.tab-tools-toggle').click();
  await page.getByRole('menuitem', { name: '四分屏' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.terminal-split-pane .xterm').length === 4, null, { timeout: 30000 });
  const emit = () => page.evaluate(() => {
    for (const id of ['web-01', 'api-01', 'db-01', 'backup-01']) window.smokeEmit('terminal:data', { sessionId: `session-${id}`, data: `${id} ready\r\n中文终端输出\r\nERROR test\r\n$ ` });
  });
  await emit();
  await page.waitForTimeout(250);

  // Both terminals already own a live xterm. Type immediately after each
  // switch so a delayed focus transfer cannot send the first key to its peer.
  const paneInput = (id) => page.locator(`.terminal-split-pane[data-tab-id="${id}"] .xterm-helper-textarea`);
  await paneInput('session-api-01').focus();
  await paneInput('session-web-01').focus();
  await page.evaluate(() => { window.smokeWrites = []; });
  for (const [id, data] of [['session-api-01', 'a'], ['session-web-01', 'w']]) {
    await page.keyboard.press('Control+Shift+e');
    await page.keyboard.press(data);
    await page.waitForFunction(() => window.smokeWrites.length > 0, null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.smokeWrites.splice(0)), [{ id, data }]);
    assert.equal(await page.locator('.terminal-split-active').getAttribute('data-tab-id'), id);
  }

  const columns = page.getByRole('separator', { name: '调整窗格宽高', exact: true });
  const rows = page.getByRole('separator', { name: '调整窗格高度', exact: true });
  const paneLayout = () => page.locator('.terminal-split-pane').evaluateAll(nodes => nodes.map(node => ({
    id: node.dataset.tabId, column: node.style.gridColumn, row: node.style.gridRow,
    width: node.clientWidth, height: node.clientHeight,
  })));
  const original = await paneLayout();
  for (let i = 0; i < 3; i++) await columns.press('ArrowRight');
  await rows.press('ArrowDown');
  assert.equal(await columns.getAttribute('aria-valuenow'), '65');
  assert.equal(await rows.getAttribute('aria-valuenow'), '55');
  const adjusted = await paneLayout();
  assert.equal(adjusted.length, 4);
  assert(adjusted[0].width > original[0].width && adjusted[0].height > original[0].height);
  await paneInput('session-web-01').focus();
  await page.keyboard.press('Control+Shift+Enter');
  const restore = page.getByRole('button', { name: '还原分屏', exact: true });
  await restore.waitFor();
  assert.equal(await page.locator('.terminal-host:not(.terminal-hidden)').getAttribute('data-tab-id'), 'session-web-01');
  assert.equal(await page.locator('.terminal-host .xterm').count(), 4, 'Zooming discarded an existing terminal');
  await restore.click();
  await rows.waitFor();
  assert.deepEqual(await paneLayout(), adjusted, 'Restoring zoom changed the split layout');
  assert.equal(await columns.getAttribute('aria-valuenow'), '65');
  assert.equal(await rows.getAttribute('aria-valuenow'), '55');
  for (let i = 0; i < 3; i++) await columns.press('ArrowLeft');
  await rows.press('ArrowUp');
  assert.deepEqual(await paneLayout(), original);
  assert.deepEqual(await page.evaluate(() => window.smokeWrites), [], 'The zoom shortcut wrote to the terminal');

  // Recreate the previous width transition in-page, then compare the shipped
  // layout. Count geometry changes instead of imposing machine-specific FPS.
  const measureCollapse = (legacy) => page.evaluate(async (legacy) => {
    const style = document.createElement('style');
    if (legacy) style.textContent = '.workspace { transition: grid-template-columns 320ms ease-out !important; }';
    document.head.append(style);
    const pane = document.querySelector('.terminal-split-pane');
    const widths = [];
    const observer = new window.ResizeObserver(() => widths.push(pane.clientWidth));
    observer.observe(pane);
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    document.querySelector('.activity-rail button[aria-expanded]').click();
    await new Promise((resolve) => setTimeout(resolve, 500));
    observer.disconnect();
    style.remove();
    return { resizeEvents: widths.length, distinctWidths: new Set(widths).size };
  }, legacy);
  const legacyCollapse = await measureCollapse(true);
  const optimizedExpand = await measureCollapse(false);
  const optimizedCollapse = await measureCollapse(false);
  assert(optimizedCollapse.distinctWidths <= 2 && optimizedExpand.distinctWidths <= 2, 'Sidebar animation still changes terminal geometry every frame');
  await page.locator('.activity-rail button[aria-expanded]').click();
  const sidebarPerformance = { legacyCollapse, optimizedCollapse, optimizedExpand };
  for (const [index, width, height] of [[0, 1440, 960], [1, 900, 700], [2, 540, 720]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    assert(await page.locator('.panel-head').evaluate((head) => {
      const bounds = head.getBoundingClientRect();
      return [...head.children].every((child) => {
        const box = child.getBoundingClientRect();
        return box.left >= bounds.left - 1 && box.right <= bounds.right + 1;
      }) && head.querySelector('.panel-head-primary').getBoundingClientRect().height <= 32;
    }), `Sidebar controls overflow at ${width}px`);
    const hosts = page.locator('.terminal-split-pane');
    assert.equal(await hosts.count(), 4);
    const boxes = await hosts.evaluateAll((nodes) => nodes.map((n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }));
    assert(boxes.every((r) => r.width > 40 && r.height > 50 && r.x + r.width <= width + 1 && r.y + r.height <= height + 1), JSON.stringify(boxes));
    for (let i = 0; i < 4; i++) {
      const pixels = await sharp(await hosts.nth(i).screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const colors = new Set();
      for (let p = 0; p < pixels.data.length; p += 3) colors.add(`${pixels.data[p]},${pixels.data[p + 1]},${pixels.data[p + 2]}`);
      assert(colors.size > 12, `Pane ${i} appears blank at ${width}px`);
    }
    await page.screenshot({ path: join(out, `panes-${index}.png`) });
  }
  await page.setViewportSize({ width: 900, height: 260 });
  await page.getByRole('button', { name: '全部标签', exact: true }).click();
  const tabsDialog = page.getByRole('dialog', { name: '全部标签', exact: true });
  const tabsFilter = tabsDialog.getByRole('textbox');
  const selectedBeforeIME = await page.locator('.tab-active').getAttribute('data-tab-id');
  await tabsFilter.evaluate((input) => {
    for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ['Enter', 'Escape', 'ArrowDown']) input.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...composition }));
    }
  });
  assert(await tabsDialog.isVisible(), 'IME candidate selection dismissed the tab picker');
  assert(await tabsFilter.evaluate((input) => document.activeElement === input), 'IME candidate selection moved focus');
  assert.equal(await page.locator('.tab-active').getAttribute('data-tab-id'), selectedBeforeIME);
  await tabsFilter.press('ArrowDown');
  assert(await tabsDialog.locator('.tab-overflow-main').first().evaluate((button) => document.activeElement === button));
  await page.keyboard.press('End');
  assert(await tabsDialog.locator('.tab-overflow-main').last().evaluate((button) => document.activeElement === button));
  assert(await tabsDialog.evaluate((node) => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.bottom <= window.innerHeight - 10; }), 'Tab picker exceeds a short viewport');
  await page.screenshot({ path: join(out, 'tab-picker-short.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.locator('[data-tab-id="session-db-01"] .xterm-helper-textarea').focus();
  await page.keyboard.type('pwd');
  // The input queue can flush between any two key events. Wait for all
  // three characters, then verify the exact bytes and every destination.
  await page.waitForFunction(() => window.smokeWrites.map(write => write.data).join('').length >= 3, null, { timeout: 5000 });
  const typed = await page.evaluate(() => window.smokeWrites.splice(0));
  assert.equal(typed.map(write => write.data).join(''), 'pwd');
  assert(typed.every(write => write.id === 'session-db-01'), JSON.stringify(typed));
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Delete');
  await page.waitForFunction(() => window.smokeWrites.map((write) => write.data).join('') === '\x08\x7f', null, { timeout: 30000 });
  await page.locator('.tab-tools-toggle').click();
  await page.getByRole('menuitem', { name: '同步输入到所有终端', exact: true }).click();
  await page.locator('[data-tab-id="session-db-01"] .xterm-helper-textarea').focus();
  await page.evaluate(() => { window.smokeWrites = []; });
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => window.smokeWrites.length === 4, null, { timeout: 30000 });
  const broadcastWrites = await page.evaluate(() => window.smokeWrites);
  assert(broadcastWrites.every(({ id, data }) => data === (id === 'session-db-01' ? '\x08' : '\x7f')), JSON.stringify(broadcastWrites));
  await page.locator('.broadcast-banner-off').click();
  const sidebarWidth = await page.locator('.left-rail').evaluate((n) => n.getBoundingClientRect().width);
  await page.evaluate(() => window.smokeEmit('file:open-external', '/notes.md'));
  await page.getByRole('heading', { name: /^#?\s*Notes$/ }).waitFor();
  assert.equal(await page.locator('.left-rail').evaluate((n) => n.getBoundingClientRect().width), sidebarWidth);
  await page.screenshot({ path: join(out, 'document.png') });
  const measureSidebar = () => page.locator('.left-rail').evaluate((rail) => {
    const nav = rail.querySelector('.activity-rail').getBoundingClientRect();
    const panel = rail.querySelector('.side-content').getBoundingClientRect();
    const outer = rail.getBoundingClientRect();
    return { width: outer.width, nav: nav.width, panel: panel.width, gap: outer.right - panel.right };
  });
  const switchTab = async (name) => {
    const tab = page.getByRole('tab', { name, exact: true });
    if (await tab.isVisible()) {
      await tab.click();
    } else {
      await page.getByRole('button', { name: '全部标签', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '全部标签', exact: true });
      await picker.getByRole('button', { name, exact: true }).click();
      await picker.waitFor({ state: 'hidden' });
    }
    await page.getByRole('tab', { name, exact: true, selected: true }).waitFor();
  };
  for (const [width, height] of [[1440, 960], [900, 700], [540, 720]]) {
    await page.setViewportSize({ width, height });
    await page.locator('.document-panel').waitFor();
    await page.waitForTimeout(120);
    const documentSidebar = await measureSidebar();
    const tabBounds = await page.locator('.tabs-scroll').evaluate((host) => {
      const active = host.querySelector('.tab-active').getBoundingClientRect();
      const bounds = host.getBoundingClientRect();
      return { activeLeft: active.left, activeRight: active.right, left: bounds.left, right: bounds.right, scrollLeft: host.scrollLeft, clientWidth: host.clientWidth, scrollWidth: host.scrollWidth };
    });
    assert(tabBounds.activeLeft >= tabBounds.left - 1 && tabBounds.activeRight <= tabBounds.right + 1, `Active document tab disappeared at ${width}px: ${JSON.stringify(tabBounds)}`);
    assert.equal(documentSidebar.nav, 48, 'Activity rail width changed');
    assert(Math.abs(documentSidebar.gap - 1) <= 1, `Document panel disagrees with sidebar width: ${JSON.stringify(documentSidebar)}`);
    await page.getByRole('textbox', { name: '筛选文件…' }).fill('Docker');
    assert.equal(await page.locator('.document-files .text-file-row').count(), 1);
    await page.getByRole('button', { name: '定位当前文档' }).click();
    await page.screenshot({ path: join(out, `document-navigation-${width}.png`), animations: 'disabled' });
    await switchTab('db-01');
    await page.locator('.current-server-block').waitFor();
    assert.deepEqual(await measureSidebar(), documentSidebar, 'Terminal/document sidebar dimensions differ');
    await switchTab('notes.md');
    await page.locator('.document-panel').waitFor();
    assert.equal(await page.locator('.current-server-block').count(), 0, 'Document focus left the server monitor visible');
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.waitForTimeout(100);
  assert.equal((await measureSidebar()).panel, 290, 'Narrowing the window lost the preferred sidebar width');
  for (const [width, height] of [[1440, 960], [540, 720]]) {
    await page.setViewportSize({ width, height });
    await switchTab(/maintenance-connection-web-01$/);
    await page.getByRole('button', { name: '全部标签', exact: true }).click();
    await page.getByRole('textbox', { name: '按名称、主机或路径查找标签…' }).fill('web-01.test');
    const menu = page.locator('.tab-overflow-dropdown');
    assert.equal(await menu.locator('.tab-overflow-main').count(), 1);
    assert((await menu.locator('.tab-overflow-text strong').innerText()).includes('maintenance-connection-web-01'));
    assert(await menu.evaluate((node) => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= window.innerWidth && node.scrollWidth <= node.clientWidth + 1; }), 'Long-title menu is clipped');
    await page.screenshot({ path: join(out, `long-titles-${width}.png`), animations: 'disabled' });
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await switchTab('notes.md');
  await page.evaluate(() => window.smokeEmit('file:open-external', '/settings.jsonc'));
  const jsonc = page.locator('.markdown-viewer[data-active="true"]');
  await jsonc.locator('.cm-content[aria-readonly="true"]').waitFor();
  await jsonc.getByTitle('编辑', { exact: true }).click();
  await jsonc.locator('.cm-editor').waitFor();
  await jsonc.getByTitle('格式化 JSON', { exact: true }).click();
  await jsonc.getByTitle('保存 (Ctrl+S)', { exact: true }).click();
  await page.waitForFunction(() => window.smokeDocumentWrites.length === 1, null, { timeout: 30000 });
  const savedJsonc = await page.evaluate(() => window.smokeDocumentWrites[0]);
  assert.equal(savedJsonc.path, '/settings.jsonc');
  assert(savedJsonc.content.includes('// deployment note') && savedJsonc.content.includes('9007199254740993'), 'JSONC formatting or saving lost comments/numeric precision');
  await page.screenshot({ path: join(out, 'jsonc-document.png'), animations: 'disabled' });

  await page.evaluate(() => { window.smokeSiblings = [...Array.from({ length: 5000 }, (_, index) => `/file-${index}.txt`), '/notes.md']; });
  await page.getByRole('button', { name: '刷新目录', exact: true }).click();
  await page.locator('.document-pagination').waitFor();
  await page.evaluate(() => window.smokeEmit('file:open-external', '/file-4321.txt'));
  await page.locator('.text-file-row[aria-current="page"][title="/file-4321.txt"]').waitFor();
  assert.equal(await page.locator('.document-files .text-file-row').count(), 200, 'Large directory rendered more than one page');
  await page.getByRole('textbox', { name: '筛选文件…' }).fill('file-4999.txt');
  assert.equal(await page.locator('.document-files .text-file-row').count(), 1, 'File filter did not search the full folder');
  await page.locator('.text-file-row[title="/file-4999.txt"]').click();
  await page.getByRole('button', { name: '定位当前文档', exact: true }).click();
  await page.locator('.text-file-row[aria-current="page"][title="/file-4999.txt"]').waitFor();
  assert.equal(await page.locator('.document-files .text-file-row').count(), 200, 'Reveal rendered all earlier pages');
  await page.screenshot({ path: join(out, 'document-large-folder.png'), animations: 'disabled' });
  await page.evaluate(() => { window.smokeSiblings = null; });
  await switchTab('notes.md');
  await page.getByRole('button', { name: '刷新目录', exact: true }).click();

  await page.evaluate(() => {
    window.smokeDocuments['/events.ndjson'] = '{"event":"ready","id":9007199254740993,"ok":true}\n'.repeat(100000);
    window.smokeEmit('file:open-external', '/events.ndjson');
  });
  const ndjson = page.locator('.markdown-viewer[data-active="true"]');
  const readOnlyPreview = ndjson.locator('.text-document-virtual .cm-content');
  await readOnlyPreview.waitFor();
  assert.equal(await readOnlyPreview.getAttribute('aria-readonly'), 'true');
  assert.equal(await readOnlyPreview.getAttribute('contenteditable'), 'false');
  assert(await readOnlyPreview.locator('.cm-line').count() < 250, 'Large preview rendered the whole document');
  await ndjson.getByRole('button', { name: '查找', exact: true }).click();
  const largeSearch = ndjson.getByPlaceholder('查找');
  await largeSearch.pressSequentially('ready');
  assert(await largeSearch.evaluate((input) => document.activeElement === input), 'Finding a source match stole search input focus');
  await ndjson.locator('.markdown-search-count', { hasText: '1/100000' }).waitFor();
  await largeSearch.press('Escape');
  await readOnlyPreview.focus();
  await page.keyboard.press('Control+a');
  const copiedPreview = await readOnlyPreview.evaluate((node) => {
    const clipboardData = new window.DataTransfer();
    node.dispatchEvent(new window.ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }));
    const text = clipboardData.getData('text/plain');
    return { lines: text.split('\n').length - 1, exactNumber: text.includes('9007199254740993') };
  });
  assert.deepEqual(copiedPreview, { lines: 100000, exactNumber: true }, 'Virtual preview copy omitted offscreen lines');
  await page.screenshot({ path: join(out, 'document-large-preview.png'), animations: 'disabled' });
  await ndjson.getByTitle('编辑', { exact: true }).click();
  await ndjson.locator('.cm-editor').waitFor();
  await page.evaluate(() => {
    window.smokeWorkerFrames = 0;
    window.smokeMeasureWorker = true;
    const frame = () => {
      if (!window.smokeMeasureWorker) return;
      window.smokeWorkerFrames += 1;
      window.requestAnimationFrame(frame);
    };
    window.requestAnimationFrame(frame);
  });
  const formatWorker = page.waitForEvent('worker', { timeout: 30000 });
  await ndjson.getByTitle('格式化 JSON', { exact: true }).click();
  assert((await formatWorker).url().includes('jsonDocument.worker'), 'Large JSON formatting did not start a worker');
  await page.waitForFunction(() => {
    const button = document.querySelector('.markdown-viewer[data-active="true"] button[title="格式化 JSON"]');
    return button && !button.disabled;
  }, null, { timeout: 30000 });
  const workerFrames = await page.evaluate(() => { window.smokeMeasureWorker = false; return window.smokeWorkerFrames; });
  assert(workerFrames > 1, 'UI frames did not advance while the large document was processed');
  await ndjson.getByRole('button', { name: '查找', exact: true }).click();
  await ndjson.getByPlaceholder('查找').fill('ready');
  await ndjson.locator('.markdown-search-count', { hasText: '1/100000' }).waitFor();
  const saveWorker = page.waitForEvent('worker', { timeout: 30000 });
  await ndjson.getByTitle('保存 (Ctrl+S)', { exact: true }).click();
  assert((await saveWorker).url().includes('jsonDocument.worker'), 'Large JSON save validation did not start a worker');
  await page.waitForFunction(() => window.smokeDocumentWrites.length === 2, null, { timeout: 30000 });
  const savedNdjson = await page.evaluate(() => {
    const saved = window.smokeDocumentWrites[1];
    return { path: saved.path, lines: saved.content.split('\n').length - 1, exactNumber: saved.content.includes('9007199254740993') };
  });
  assert.deepEqual(savedNdjson, { path: '/events.ndjson', lines: 100000, exactNumber: true });
  console.log(`Large JSON worker smoke: 5,000,000 bytes / 100,000 lines, ${workerFrames} UI frames during format.`);
  await ndjson.locator('.text-document-virtual .cm-editor').waitFor();
  // Saving recreates the read-only view; select text explicitly instead of
  // relying on the editor's old search selection surviving that remount.
  await ndjson.locator('.text-document-virtual .cm-content').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+End');
  await ndjson.locator('.text-document-virtual .cm-selectionBackground').first().waitFor();
  await ndjson.getByPlaceholder('查找').press('Escape');
  await page.getByRole('button', { name: '关闭 events.ndjson', exact: true }).click();
  await switchTab('notes.md');
  await page.getByRole('button', { name: '工作区', exact: true }).click();
  await page.getByRole('textbox', { name: '工作区名称' }).fill('日常运维');
  await page.getByRole('button', { name: '保存当前' }).click();
  await page.getByRole('button', { name: /日常运维/ }).waitFor();
  await page.screenshot({ path: join(out, 'workspaces.png') });
  await page.setViewportSize({ width: 540, height: 720 });
  assert(await page.locator('.workspace-name-row').evaluate((row) => {
    const bounds = row.getBoundingClientRect();
    return [...row.children].every((child) => {
      const box = child.getBoundingClientRect();
      return box.right <= bounds.right + 1 && box.height <= 36;
    });
  }), 'Workspace name controls wrap or overflow');
  await page.screenshot({ path: join(out, 'workspaces-narrow.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole('dialog', { name: '工作区' }).getByTitle('关闭', { exact: true }).click();
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page.getByRole('button', { name: '批量修改、导入或导出服务器', exact: true }).click();
  await page.getByRole('menuitem', { name: '批量修改服务器', exact: true }).click();
  await page.waitForFunction(() => window.smokeWindowRequest?.kind === 'bulk');
  const workbenchPage = page;
  page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(new URL('?connection=bulk', server.resolvedUrls.local[0]).href);
  await page.getByLabel('筛选服务器').fill('web-01');
  await page.getByLabel('选择筛选结果').check();
  await page.getByLabel('修改分组').check();
  await page.getByLabel('分组', { exact: true }).fill('New group');
  await page.screenshot({ path: join(out, 'bulk.png') });
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await page.waitForFunction(() => window.smokeWindowClosed);
  assert(await page.evaluate(async () => (await window.go.app.App.ListProfiles())[0].group === 'New group'));
  await page.close();
  page = workbenchPage;
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.waitForFunction(() => window.smokeWindowRequest?.kind === 'settings');
  page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(new URL('?settings', server.resolvedUrls.local[0]).href);
  await page.getByRole('tab', { name: '终端', exact: true }).click();
  await page.getByTitle('添加规则', { exact: true }).click();
  await page.getByLabel('匹配内容').fill('ERROR');
  await page.getByLabel('颜色', { exact: true }).fill('#ef4444');
  await page.getByLabel('匹配内容').scrollIntoViewIfNeeded();
  assert(await page.locator('.highlight-rule-row').evaluate((row) => {
    const bounds = row.closest('.settings-card').getBoundingClientRect();
    return [...row.querySelectorAll('input, select, button')].every((child) => {
      const box = child.getBoundingClientRect();
      return box.left >= bounds.left && box.right <= bounds.right;
    });
  }), 'Highlight controls are clipped by the sidebar');
  await page.screenshot({ path: join(out, 'settings.png') });
  await page.getByRole('tab', { name: '连接与自动化', exact: true }).click();
  const applicationProxy = page.locator('.settings-card').filter({ has: page.getByText('应用代理', { exact: true }) });
  assert.equal(await applicationProxy.locator('select').inputValue(), 'system', 'Older settings must default to the system proxy');
  assert.equal(await applicationProxy.locator('input[type="checkbox"]').isChecked(), false, 'SSH proxying must require opt-in');
  await applicationProxy.locator('select').selectOption('direct');
  await applicationProxy.locator('select').selectOption('manual');
  await applicationProxy.getByPlaceholder('http://127.0.0.1:7890', { exact: true }).fill('socks5://127.0.0.1:1080');
  await applicationProxy.getByPlaceholder('*.example.com,10.0.0.0/8,<local>', { exact: true }).fill('10.0.0.0/8,<local>');
  await applicationProxy.locator('input[type="checkbox"]').check();
  await page.setViewportSize({ width: 540, height: 720 });
  await applicationProxy.scrollIntoViewIfNeeded();
  assert(await applicationProxy.evaluate((section) => section.scrollWidth <= section.clientWidth + 1), 'Proxy controls overflow on a narrow screen');
  await page.screenshot({ path: join(out, 'proxy-narrow.png'), animations: 'disabled' });
  await page.getByRole('tab', { name: '终端', exact: true }).click();
  const retention = page.getByLabel('自动清理历史会话日志（所有服务器）', { exact: true });
  assert.equal(await retention.isChecked(), false, 'Log retention must require an explicit opt-in');
  await retention.check();
  await page.getByLabel('保留天数', { exact: true }).fill('14');
  await page.getByLabel('日志总容量上限 (MB)', { exact: true }).fill('512');
  await retention.scrollIntoViewIfNeeded();
  assert(await retention.evaluate((input) => {
    const group = input.closest('.workbench-fields');
    return group.scrollWidth <= group.clientWidth + 1;
  }), 'Log retention settings overflow on a narrow screen');
  await page.screenshot({ path: join(out, 'log-retention-narrow.png'), animations: 'disabled' });
  await page.locator('.settings-save').click();
  assert.deepEqual(await page.evaluate(async () => (await window.go.app.App.GetSettings()).sessionLogRetention), { enabled: true, maxAgeDays: 14, maxTotalMb: 512 });
  assert.deepEqual(await page.evaluate(async () => (await window.go.app.App.GetSettings()).proxy), { mode: 'manual', url: 'socks5://127.0.0.1:1080', ssh: true, bypass: '10.0.0.0/8,<local>' });
  await page.getByRole('tab', { name: '备份与更新', exact: true }).click();
  await page.getByRole('button', { name: '导出加密备份', exact: true }).click();
  let backupDialog = page.getByRole('dialog', { name: '导出加密备份', exact: true });
  await backupDialog.getByLabel('备份口令', { exact: true }).fill('smoke passphrase');
  await backupDialog.getByLabel('确认口令', { exact: true }).fill('smoke passphrase');
  assert.equal(await backupDialog.locator('input[type="password"]').count(), 2);
  await page.setViewportSize({ width: 540, height: 720 });
  await page.screenshot({ path: join(out, 'backup-export-narrow.png'), animations: 'disabled' });
  await backupDialog.getByRole('button', { name: '导出备份', exact: true }).click();
  await backupDialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.smokeBackups[0]), { action: 'export', includeSecrets: false, includePrivateKeys: false });
  await page.evaluate(() => { window.smokeExportWarnings = ['Deleted workspace server skipped: Daily / Old server', 'Empty workspace skipped: Obsolete']; });
  await page.getByRole('button', { name: '导出加密备份', exact: true }).click();
  backupDialog = page.getByRole('dialog', { name: '导出加密备份', exact: true });
  await backupDialog.getByLabel('备份口令', { exact: true }).fill('smoke passphrase');
  await backupDialog.getByLabel('确认口令', { exact: true }).fill('smoke passphrase');
  await backupDialog.getByRole('button', { name: '导出备份', exact: true }).click();
  await backupDialog.getByRole('status').filter({ hasText: '加密备份已导出' }).waitFor();
  await backupDialog.getByText('已跳过工作区中已删除的服务器：Daily / Old server', { exact: true }).waitFor();
  await backupDialog.getByText('已跳过空工作区：Obsolete', { exact: true }).waitFor();
  assert.equal(await backupDialog.locator('input[type="password"]').count(), 0);
  assert(await backupDialog.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1), 'Export omission summary overflows on a narrow screen');
  await page.screenshot({ path: join(out, 'backup-export-omissions.png'), animations: 'disabled' });
  await backupDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await backupDialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '导入加密备份', exact: true }).click();
  backupDialog = page.getByRole('dialog', { name: '导入加密备份', exact: true });
  await backupDialog.getByLabel('备份口令', { exact: true }).fill('smoke passphrase');
  await backupDialog.getByRole('button', { name: '选择文件并预览', exact: true }).click();
  await backupDialog.getByText('服务器 · Existing server', { exact: true }).waitFor();
  const aiChanges = backupDialog.getByRole('table', { name: 'AI 配置将发生变化' });
  await aiChanges.getByText('https://current-ai.invalid/v1', { exact: true }).waitFor();
  await aiChanges.getByText('https://very-long-imported-ai-host.invalid/compatibility/api/v1', { exact: true }).waitFor();
  for (const [width, height] of [[540, 720], [1440, 960]]) {
    await page.setViewportSize({ width, height });
    assert(await backupDialog.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1), `Backup preview overflows at ${width}px`);
    assert(await aiChanges.evaluate((table) => table.scrollWidth <= table.clientWidth + 1), `AI configuration comparison overflows at ${width}px`);
    await page.screenshot({ path: join(out, `backup-preview-${width}.png`), animations: 'disabled' });
  }
  assert.equal(await page.evaluate(() => window.smokeBackups.filter((item) => item.action === 'apply').length), 0);
  await backupDialog.getByRole('button', { name: '确认导入', exact: true }).click();
  await page.waitForFunction(() => typeof window.smokeFinishImport === 'function', null, { timeout: 30000 });
  await page.evaluate(() => window.smokeEmit('connection:close-requested'));
  assert.equal(await page.evaluate(() => window.smokeWindowClosed === true), false, 'Settings window closed during backup import');
  await page.evaluate(() => window.smokeFinishImport());
  await backupDialog.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.smokeBackups.filter((item) => item.action === 'apply').length), 1);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    status: 'passed', mode: production ? 'production' : 'development', screenshots: out,
    sidebarPerformance, workerFrames, viewports: ['1440x960', '900x700', '900x260', '540x720'],
    checks: [
      'four nonblank terminal panes', 'per-pane input routing', 'physical Backspace and Delete', 'per-server broadcast key mapping',
      'immediate input on last-used pane switches', 'zoom shortcut guarded in a single pane', 'zoom and restore four panes at custom ratios',
      'document focus and shared sidebar geometry', '5001 sibling files paged with full-folder filtering and reveal',
      'JSONC format/save preserves comments and numeric precision', '5 MB NDJSON worker formatting and save validation',
      'preferred width after viewport changes', 'long-title search and complete names', 'IME-safe tab picker with keyboard navigation and short-window bounds',
      'bounded terminal geometry changes on collapse', 'workspace persistence', 'atomic batch UI', 'highlight settings',
      'opt-in log retention and saved limits', 'masked backup passphrases', 'localized export omission summary',
      'AI configuration comparison before import', 'backup preview and explicit apply', 'close gate during import',
    ],
  }));
  }
} catch (error) {
  if (page && !page.isClosed()) {
    console.error(JSON.stringify({ screenshots: out, errors }));
    await page.screenshot({ path: join(out, 'failure.png'), animations: 'disabled', timeout: 5000 }).catch(() => undefined);
  }
  throw error;
} finally {
  if (browser) await browser.close();
  if (production) {
    await new Promise((resolve, reject) => server.httpServer.close((error) => error ? reject(error) : resolve()));
  } else {
    await server.close();
  }
}
