import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');

const server = createServer(async (req, res) => {
  try {
    const body = await readFile(path.join(here, 'demo', req.url === '/' ? 'index.html' : req.url.split('?')[0]));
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
try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`${base}/index.html`);
  const ctl = await context.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const tabId = await ctl.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${base}/index.html`);
  await ctl.close();

  const editor = await context.newPage();
  await editor.goto(`chrome-extension://${extId}/editor.html`);
  const send = (msg) => editor.evaluate((m) => chrome.runtime.sendMessage(m), msg);

  await send({ type: 'start', tabId });
  await page.bringToFront();
  const pause = () => page.waitForTimeout(200);
  await page.click('#email'); await page.keyboard.type('a@b.co'); await pause();
  await page.click('button[type=submit]'); await pause();
  await page.click('#showBanner'); await pause();
  await page.click('#closeBanner'); await pause();
  await page.click('#cardA'); await pause();
  await send({ type: 'stop' });

  await editor.bringToFront();
  const rows = editor.locator('li.step');
  await editor.waitForFunction(() => document.querySelectorAll('li.step').length === 6);
  checks['lists recorded steps'] = (await rows.count()) === 6;
  checks['flags the fragile locator'] = (await editor.locator('#healthSummary').textContent()).startsWith('⚠ 1 fragile locator');

  await editor.getByRole('button', { name: 'Edit step 2' }).click();
  await editor.getByLabel('Text to type').fill('z@y.co');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  code = await editor.locator('#code').textContent();
  checks['edits a typed value'] = code.includes("email: 'z@y.co'");

  await editor.getByLabel('Group for step 2').fill('Sign in');
  await editor.getByLabel('Group for step 2').press('Tab');
  await editor.getByLabel('Group for step 3').fill('Sign in');
  await editor.getByLabel('Group for step 3').press('Tab');
  code = await editor.locator('#code').textContent();
  checks['groups steps into test.step'] = /await test\.step\('Sign in', async \(\) => \{\n {4}await page\.getByRole\('textbox', \{ name: 'Email' \}\)\.fill\(data\.email\);\n {4}await page\.getByRole\('button', \{ name: 'Sign in' \}\)\.click\(\);\n {2}\}\);/.test(code);

  await editor.getByLabel('Add assertion after step 4').selectOption('assertEnabled');
  code = await editor.locator('#code').textContent();
  checks['adds an assertion after a step'] = code.includes("await expect(page.getByRole('button', { name: 'Show banner' })).toBeEnabled();");

  await editor.getByRole('button', { name: 'Duplicate step 3' }).click();
  await editor.getByRole('button', { name: 'Edit step 4' }).click();
  await editor.getByRole('button', { name: 'Turn into "is visible" assertion' }).click();
  await editor.getByRole('button', { name: 'Move step 4 up' }).click();
  code = await editor.locator('#code').textContent();
  checks['converts a click into an assertion'] = code.includes("await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();");
  checks['moves a step'] = code.indexOf("{ name: 'Sign in' })).toBeVisible()") < code.indexOf("{ name: 'Sign in' }).click()");

  await editor.getByRole('button', { name: 'Delete step 3' }).click();
  const afterDelete = await rows.count();
  await editor.getByRole('button', { name: 'Undo' }).click();
  checks['deletes and undoes'] = afterDelete === 7 && (await rows.count()) === 8;
  await editor.getByRole('button', { name: 'Delete step 3' }).click();

  await editor.getByRole('button', { name: 'Edit step 7' }).click();
  if (process.env.HEALTH_SCREENSHOT) await editor.screenshot({ path: process.env.HEALTH_SCREENSHOT, fullPage: true });
  await editor.getByRole('button', { name: "Use locator('#cardA') for step 7" }).click();
  code = await editor.locator('#code').textContent();
  checks['swaps to an alternative locator'] = code.includes("await page.locator('#cardA').click();") && (await editor.locator('#healthSummary').isHidden());

  await editor.locator('#target').selectOption(String(tabId));
  await editor.getByRole('button', { name: 'Replay all' }).click();
  await editor.waitForFunction(() => /Replay (passed|failed)/.test(document.querySelector('#replaySummary').textContent), null, { timeout: 60_000 });
  const summary = await editor.locator('#replaySummary').textContent();
  checks['replays all from the editor'] = summary.startsWith('Replay passed');
  checks['shows per-step results'] = (await editor.locator('li.step.passed').count()) === 7;

  await editor.bringToFront();
  await editor.getByRole('button', { name: 'Replay from step 4' }).click();
  await editor.waitForFunction(() => /Replay (passed|failed)/.test(document.querySelector('#replaySummary').textContent) && document.querySelectorAll('li.step.skipped').length === 3, null, { timeout: 60_000 });
  checks['replays from a chosen step'] = (await editor.locator('li.step.skipped').count()) === 3 && (await editor.locator('#replaySummary').textContent()).startsWith('Replay passed');
  console.log(summary);
  if (process.env.EDITOR_SCREENSHOT) await editor.screenshot({ path: process.env.EDITOR_SCREENSHOT, fullPage: true });
} finally {
  await context.close();
}

const outDir = path.join(here, 'generated');
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'editor-edited.spec.ts'), code);
const exitCode = await new Promise((resolve) =>
  spawn('npx', ['playwright', 'test', '--reporter=line', 'editor-edited'], { cwd: here, stdio: 'inherit' }).on('exit', resolve),
);
checks['edited test passes in Playwright'] = exitCode === 0;
server.close();

console.log('\n----- edited test -----\n' + code);
console.log(checks);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? 'Step editor PASSED' : 'Step editor FAILED');
process.exitCode = ok ? 0 : 1;
