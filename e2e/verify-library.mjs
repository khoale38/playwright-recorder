import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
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
try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`${base}/index.html`);
  const ctl = await context.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const tabId = await ctl.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${base}/index.html`);
  const send = (msg) => ctl.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const library = async () => (await ctl.evaluate(() => chrome.storage.local.get('library'))).library ?? [];
  const pause = () => page.waitForTimeout(200);

  await send({ type: 'start', tabId });
  await page.bringToFront();
  await page.click('#itemName'); await page.keyboard.type('Report Q4'); await pause();
  await page.click('#addItem'); await pause();
  await page.click('#items li', { modifiers: ['Alt'] }); await pause();
  await page.click('#email'); await page.keyboard.type('a@b.co'); await pause();
  await page.click('button[type=submit]'); await pause();
  await page.click('#out', { modifiers: ['Alt'] }); await pause();
  await send({ type: 'stop' });
  const first = await send({ type: 'library-save', name: 'Add an item' });

  await page.goto(`${base}/index.html`);
  await page.waitForTimeout(500);
  await send({ type: 'start', tabId });
  await page.bringToFront();
  await page.click('#showBanner'); await pause();
  await page.click('#closeBanner'); await pause();
  await send({ type: 'stop' });
  await send({ type: 'library-save', name: 'Banner' });
  checks['saves recordings as separate tests'] = first.ok && (await library()).length === 2;

  const lib = await context.newPage();
  await lib.goto(`chrome-extension://${extId}/library.html`);
  await lib.waitForFunction(() => document.querySelectorAll('li.test').length === 2);
  await lib.locator('#target').selectOption(String(tabId));

  const card = lib.locator('li.test[data-name="Add an item"]');
  await card.getByRole('button', { name: 'Inputs for Add an item' }).click();
  await card.getByLabel('Item name').fill('Weekly report');
  await card.getByLabel('Email').fill('qa@example.com');
  await card.getByRole('button', { name: 'Save & run' }).click();
  await lib.waitForFunction(() => /Last run .*: [✓✗]/.test(document.querySelector('li.test .meta')?.textContent ?? ''), null, { timeout: 60_000 });
  const saved = (await library()).find((t) => t.name === 'Add an item');
  const values = saved.steps.map((s) => s.value).filter((v) => typeof v === 'string');
  checks['changed inputs carry into dependent assertions'] =
    values.includes('Weekly report') && values.includes('Signed in as qa@example.com') && !values.some((v) => /Report Q4|a@b\.co/.test(v));
  checks['runs a saved test with new inputs'] = saved.lastRun?.status === 'passed';
  checks['page actually used the new inputs'] = (await page.locator('#out').textContent()) === 'Signed in as qa@example.com';

  await lib.bringToFront();
  await lib.getByRole('button', { name: 'Run all' }).click();
  await lib.waitForFunction(() => /Run all finished/.test(document.querySelector('#runAllSummary').textContent), null, { timeout: 90_000 });
  checks['runs all saved tests'] = (await lib.locator('#runAllSummary').textContent()) === 'Run all finished: 2 passed, 0 failed';

  await lib.bringToFront();
  const banner = lib.locator('li.test[data-name="Banner"]');
  const editorOpened = context.waitForEvent('page');
  await banner.getByRole('button', { name: 'Open Banner in the step editor' }).click();
  const editor = await editorOpened;
  await editor.waitForFunction(() => document.querySelectorAll('li.step').length === 3);
  checks['opens a saved test in the editor'] = (await editor.locator('#code').textContent()).includes("{ name: 'Dismiss' }).click()");

  await lib.bringToFront();
  await banner.getByRole('button', { name: 'Delete Banner' }).click();
  await banner.getByRole('button', { name: 'Delete Banner' }).click();
  await lib.waitForFunction(() => document.querySelectorAll('li.test').length === 1);
  checks['deletes with a confirming second click'] = (await library()).length === 1;
  if (process.env.LIBRARY_SCREENSHOT) {
    const toggle = card.getByRole('button', { name: 'Inputs for Add an item' });
    if ((await toggle.textContent()) === 'Inputs') await toggle.click();
    await lib.screenshot({ path: process.env.LIBRARY_SCREENSHOT, fullPage: true });
  }
} finally {
  await context.close();
  server.close();
}

console.log(checks);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? 'Saved tests PASSED' : 'Saved tests FAILED');
process.exitCode = ok ? 0 : 1;
