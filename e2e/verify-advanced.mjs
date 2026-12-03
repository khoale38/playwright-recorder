import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const server_state = { savedAt: 0, saveMode: 'ok' };
const resetServer = (saveMode = 'ok') => Object.assign(server_state, { savedAt: 0, saveMode });

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (url.pathname === '/api/graphql') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { operationName } = JSON.parse(body);
    if (operationName !== 'UpdateJob') return json(200, { data: { jobs: [] } });
    if (server_state.saveMode === 'status500') return json(500, { message: 'boom' });
    if (server_state.saveMode === 'errors') return json(200, { errors: [{ message: 'Permission denied' }] });
    server_state.savedAt = Date.now();
    return json(200, { data: { updateJob: { ok: true } } });
  }
  if (url.pathname === '/api/jobs') {
    return json(200, { jobs: server_state.savedAt && Date.now() - server_state.savedAt > 2000 ? ['Pump repair'] : [] });
  }
  if (url.pathname === '/collect') return res.writeHead(204).end();
  try {
    const file = await readFile(path.join(here, 'demo', url.pathname === '/' ? 'index.html' : url.pathname));
    res.writeHead(200, { 'content-type': 'text/html' }).end(file);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const PINNED = { time: '2024-02-29T22:30:00.000Z', timezoneId: 'Pacific/Auckland' };
const PINNED_TEXT = 'Today Fri Mar 01 2024 11:30';

const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1280, height: 1000 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

const checks = {};
let code = '';
let replay;
try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`${base}/advanced.html`);
  const ctl = await context.newPage();
  await ctl.goto(`chrome-extension://${extId}/editor.html`);
  const tabId = await ctl.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${base}/advanced.html`);
  const send = (msg) => ctl.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const getSteps = async () => (await ctl.evaluate(() => chrome.storage.session.get('steps'))).steps ?? [];
  await ctl.evaluate(async () => {
    const { options = {} } = await chrome.storage.local.get('options');
    await chrome.storage.local.set({ options: { ...options, testName: 'Advanced flow', pinClock: true } });
  });

  resetServer();
  await send({ type: 'start', tabId });
  await page.bringToFront();
  const pause = (ms = 250) => page.waitForTimeout(ms);
  await page.click('#jobName'); await page.keyboard.type('Pump repair'); await pause();
  await page.click('#save'); await pause(800);
  await page.waitForTimeout(2200);
  await page.reload(); await pause(400);
  await page.reload(); await pause(600);
  await page.click('#jobs li', { modifiers: ['Alt'] }); await pause();
  page.once('dialog', (d) => d.accept());
  await page.click('#delete'); await pause(400);
  await page.click('#status', { modifiers: ['Alt'] }); await pause();
  const [details] = await Promise.all([context.waitForEvent('page'), page.click('text=Open details')]);
  await details.waitForLoadState(); await details.waitForTimeout(600);
  await details.click('h1', { modifiers: ['Alt'] }); await details.waitForTimeout(300);
  await details.close(); await pause(400);
  await page.bringToFront();
  await page.click('[data-testid=today]', { modifiers: ['Alt'] }); await pause();
  await send({ type: 'stop' });

  let steps = await getSteps();
  const save = steps.find((s) => s.action === 'click' && s.locator.includes('Save job'));
  checks['captures the save mutation only'] = save?.responses?.length === 1 && save.responses[0].operation === 'UpdateJob' && save.responses[0].opSource === 'operationName';
  checks['turns repeated reloads into a retry'] = steps.some((s) => s.action === 'assertText' && s.retry === 'reload') && !steps.some((s) => s.action === 'reload');
  const dialog = steps.find((s) => s.action === 'dialog');
  checks['records the confirm dialog'] = dialog?.kind === 'confirm' && dialog.message === 'Delete Pump repair?' && dialog.accept === true;
  const opener = steps.find((s) => s.opensPage);
  checks['follows the new tab'] = opener?.opensPage === 'page1' && steps.some((s) => s.page === 'page1' && s.action.startsWith('assert')) && steps.some((s) => s.action === 'closePage' && s.page === 'page1');
  checks['stores the recording clock'] = typeof steps[0].clock?.time === 'string' && typeof steps[0].clock?.timezoneId === 'string';

  steps = steps.map((s, i) => {
    if (i === 0) return { ...s, clock: PINNED };
    if (s.action === 'assertText' && s.locator.includes("getByTestId('today')")) return { ...s, value: PINNED_TEXT, soft: true };
    return s;
  });
  await ctl.evaluate((st) => chrome.storage.session.set({ steps: st }), steps);
  await ctl.reload();
  await ctl.waitForFunction(() => document.querySelector('#code')?.textContent.includes('Advanced flow'));
  code = await ctl.locator('#code').textContent();
  checks['waits for the save response'] = code.includes("const updateJobResponse = page.waitForResponse((r) => r.url().includes('/api/graphql') && r.request().method() === 'POST' && r.request().postDataJSON()?.operationName === 'UpdateJob');")
    && code.includes('expect((await updateJobResponse).status()).toBeLessThan(400);')
    && code.includes('expect((await (await updateJobResponse).json()).errors).toBeUndefined();')
    && !code.includes('/collect') && !code.includes("'Jobs'");
  checks['handles the dialog before the click'] = /page\.once\('dialog', async \(dialog\) => \{\n {4}await dialog\.accept\(\);\n {4}expect\(dialog\.message\(\)\)\.toBe\(`Delete \$\{data\.jobName\}\?`\);\n {2}\}\);\n {2}await page\.getByRole\('button', \{ name: 'Delete job' \}\)\.click\(\);/.test(code);
  checks['uses the popup page'] = code.includes("const page1Promise = page.waitForEvent('popup');") && code.includes('page1 = await page1Promise;') && code.includes('await page1.close();') && code.includes('type Page');
  checks['retries with reloads'] = /await expect\(async \(\) => \{\n {4}await page\.reload\(\);\n {4}await expect\(page\.getByRole\('listitem'\)\)\.toHaveText\(data\.jobName\);\n {2}\}\)\.toPass\(\{ timeout: 30_000 \}\);/.test(code);
  checks['pins clock and time zone'] = code.includes("timezoneId: 'Pacific/Auckland'") && code.includes("await page.clock.install({ time: new Date('2024-02-29T22:30:00.000Z') });");
  checks['writes soft assertions'] = code.includes(`await expect.soft(page.getByTestId('today')).toHaveText('${PINNED_TEXT}');`);

  await ctl.getByRole('button', { name: 'Edit step 3' }).click();
  checks['editor shows the response wait'] = await ctl.getByText('waits for POST /api/graphql (UpdateJob) to succeed').isVisible();
  await ctl.getByRole('button', { name: 'Cancel' }).click();

  resetServer();
  await page.goto(`${base}/advanced.html`);
  await send({ type: 'replay-start', tabId });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(500);
    replay = (await ctl.evaluate(() => chrome.storage.session.get('replay'))).replay;
    if (replay && !replay.running) break;
  }
  const failed = (replay?.results ?? []).filter((r) => r.status === 'failed');
  checks['in-browser replay runs every feature'] = replay && !replay.running && failed.length === 1 && failed[0].index === steps.length - 1 && failed[0].note.includes('(soft: replay kept going)');

  resetServer('status500');
  await page.goto(`${base}/advanced.html`);
  await send({ type: 'replay-start', tabId });
  while (Date.now() < deadline + 60_000) {
    await page.waitForTimeout(500);
    replay = (await ctl.evaluate(() => chrome.storage.session.get('replay'))).replay;
    if (replay && !replay.running) break;
  }
  const saveFail = replay.results.find((r) => r.status === 'failed');
  checks['replay catches a failed save'] = saveFail?.note === 'POST /api/graphql (UpdateJob) failed with status 500';
} finally {
  await context.close();
}

const outDir = path.join(here, 'generated');
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'advanced.spec.ts'), code);
const run = () => new Promise((resolve) => {
  let out = '';
  const child = spawn('npx', ['playwright', 'test', '--reporter=line', 'advanced'], { cwd: here, env: { ...process.env, BASE_URL: base } });
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('exit', (exitCode) => resolve({ exitCode, out }));
});
resetServer();
const good = await run();
checks['generated test passes in Playwright'] = good.exitCode === 0;
if (good.exitCode !== 0) console.log(good.out);
resetServer('errors');
const bad = await run();
checks['generated test fails on GraphQL errors'] = bad.exitCode !== 0 && bad.out.includes('errors') && bad.out.includes('Permission denied');
server.close();

console.log('\n----- replay -----');
for (const r of replay?.results ?? []) console.log(r.status.padEnd(7), r.label, r.note ? `— ${r.note}` : '');
console.log('\n----- generated test -----\n' + code);
console.log(checks);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? 'Advanced PASSED' : 'Advanced FAILED');
process.exitCode = ok ? 0 : 1;
