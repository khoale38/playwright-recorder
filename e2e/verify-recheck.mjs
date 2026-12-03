import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
let notesFixed = false;

const server = createServer(async (req, res) => {
  try {
    let body = await readFile(path.join(here, 'demo', req.url === '/' ? 'index.html' : req.url.split('?')[0]), 'utf8');
    if (notesFixed) body = body.replace('<script>', '<script>window.NOTES_FIXED = true;</script><script>');
    res.writeHead(200, { 'content-type': 'text/html' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1280, height: 1000 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

const checks = {};
let code = '';
let recheck;
try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`${base}/form.html`);
  const ctl = await context.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const tabId = await ctl.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${base}/form.html`);
  const send = (msg) => ctl.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const steps = async () => (await ctl.evaluate(() => chrome.storage.session.get('steps'))).steps ?? [];

  await send({ type: 'start', tabId });
  await page.bringToFront();
  const pause = () => page.waitForTimeout(200);
  await page.click('#jobName'); await page.keyboard.type('Pump repair'); await pause();
  await page.click('#notes'); await page.keyboard.type('Bring the long ladder'); await pause();
  await page.focus('#priority'); await page.keyboard.type('h'); await pause();
  await page.check('[value=s]'); await pause();
  await page.check('[value=l]'); await pause();
  await page.check('#urgent'); await pause();
  await page.click('#pin'); await page.keyboard.type('1234'); await pause();
  await page.click('#save'); await pause();
  await page.reload(); await page.waitForTimeout(500);

  const before = (await steps()).length;
  recheck = await send({ type: 'recheck' });
  await page.waitForTimeout(500);
  const added = (await steps()).slice(before);
  const byLabel = Object.fromEntries(recheck.results.map((r) => [r.label, r]));

  checks['rechecks every typed field on the page'] = recheck.total === 6 && recheck.results.length === 5;
  checks['skips the earlier radio in a group'] = !added.some((s) => s.selector?.includes('Small'));
  checks['skips password fields'] = !added.some((s) => s.selector?.includes('PIN'));
  checks['matching fields pass'] = ['Job name', 'Priority', 'Large', 'Urgent'].every((l) => byLabel[l]?.ok) && recheck.results.filter((r) => r.ok).length === 4;
  checks['catches the field that changed'] = byLabel.Notes?.ok === false && byLabel.Notes.actual === 'Bring' && byLabel.Notes.expected === 'Bring the long ladder';
  checks['records value and checked assertions'] =
    added.filter((s) => s.action === 'assertValue').length === 3 && added.filter((s) => s.action === 'assertChecked' && s.value === true).length === 2;

  await page.goto(`${base}/page2.html`); await page.waitForTimeout(300);
  const elsewhere = await send({ type: 'recheck' });
  checks['reports fields not on this page'] = elsewhere.total === 6 && elsewhere.results.length === 0;

  await send({ type: 'stop' });
  const editor = await context.newPage();
  await editor.goto(`chrome-extension://${extId}/editor.html`);
  await editor.waitForFunction(() => document.querySelector('#code')?.textContent.includes('toHaveValue'));
  code = await editor.locator('#code').textContent();
  checks['uses the typed data in assertions'] = ['jobName', 'notes', 'priority'].every((k) => code.includes(`.toHaveValue(data.${k});`));
  checks['asserts checked boxes'] = (code.match(/\)\.toBeChecked\(\);/g) ?? []).length === 2;
  checks['rechecks are soft so every field is reported'] = (code.match(/await expect\.soft\(/g) ?? []).length === 5;
} finally {
  await context.close();
}

const outDir = path.join(here, 'generated');
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'recheck.spec.ts'), code);
const run = () => new Promise((resolve) => {
  let out = '';
  const child = spawn('npx', ['playwright', 'test', '--reporter=line', 'recheck'], { cwd: here, env: { ...process.env, BASE_URL: base } });
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('exit', (exitCode) => resolve({ exitCode, out }));
});
const buggy = await run();
checks['generated test fails on the lost notes'] = buggy.exitCode !== 0 && /toHaveValue/.test(buggy.out) && buggy.out.includes('Bring the long ladder');
checks['soft rechecks keep the test going'] = (buggy.out.match(/Error: expect\(locator\)\.toHaveValue/g) ?? []).length === 1 && buggy.out.includes('1 failed');
notesFixed = true;
const fixed = await run();
checks['generated test passes once notes are kept'] = fixed.exitCode === 0;
if (fixed.exitCode !== 0) console.log(fixed.out);
server.close();

console.log('\n----- recheck results -----');
for (const r of recheck?.results ?? []) console.log(r.ok ? '✓' : '✗', r.label, r.ok ? '' : `typed "${r.expected}", now "${r.actual}"`);
console.log('\n----- generated test -----\n' + code);
console.log(checks);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? 'Recheck PASSED' : 'Recheck FAILED');
process.exitCode = ok ? 0 : 1;
