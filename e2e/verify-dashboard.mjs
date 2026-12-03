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
  acceptDownloads: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

const checks = {};
try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`${base}/index.html`);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  const tabId = await popup.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${base}/index.html`);
  let ctl = popup;
  const send = (msg) => ctl.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const setName = (testName) => popup.evaluate(async (n) => {
    const { options = {} } = await chrome.storage.local.get('options');
    await chrome.storage.local.set({ options: { ...options, testName: n } });
  }, testName);
  const pause = () => page.waitForTimeout(200);

  await setName('Sign in flow');
  await send({ type: 'start', tabId });
  await page.bringToFront();
  await page.click('#email'); await page.keyboard.type('a@b.co'); await pause();
  await page.click('button[type=submit]'); await pause();
  await send({ type: 'stop' });

  await setName('Item flow');
  await send({ type: 'start', tabId });
  await page.click('#itemName'); await page.keyboard.type('Weekly report'); await pause();
  await send({ type: 'stop' });

  await popup.reload();
  checks['popup has a Dashboard button'] = await popup.getByRole('button', { name: 'Dashboard' }).isVisible();
  const [dash] = await Promise.all([context.waitForEvent('page'), popup.getByRole('button', { name: 'Dashboard' }).click()]);
  ctl = dash;
  await dash.waitForSelector('li.rec');
  const cards = dash.locator('li.rec');
  const names = await dash.locator('.rec-name').allTextContents();
  checks['lists every recording, newest first'] = names.join('|') === 'Item flow|Sign in flow';
  const first = cards.nth(1);
  const meta = await first.locator('.rec-meta').textContent();
  checks['shows page, steps and video state'] =
    (await first.locator('.rec-page').textContent()) === `127.0.0.1:${new URL(base).port}/index.html` && meta.includes('3 steps') && meta.includes('no video');
  checks['shows the usage summary'] = (await dash.locator('#usage').textContent()) === '2 recordings · 0.0 MB of video';

  await first.getByRole('button', { name: 'Show code' }).click();
  const code = await first.locator('pre').textContent();
  checks['shows the generated code'] = code.includes("test('Sign in flow'") && code.includes('.fill(data.email)');

  await send({ type: 'clear' });
  await page.goto(`${base}/index.html`);
  const latestSteps = await dash.evaluate(async () => (await chrome.storage.local.get('history')).history[0].steps);
  const edited = latestSteps.map((s) => (s.action === 'fill' ? { ...s, value: 'Monthly report' } : s));
  await dash.evaluate(async ({ id, steps }) => {
    await chrome.storage.session.set({ rec: { id, recording: false }, steps });
  }, { id: await cards.nth(0).getAttribute('data-id'), steps: edited });
  await cards.nth(0).getByRole('button', { name: 'Show code' }).click();
  await dash.waitForFunction(() => document.querySelector('li.rec pre')?.textContent.includes('Monthly report'));
  checks['keeps edits made after stopping'] = true;

  const downloadName = async (card, label) => {
    const [d] = await Promise.all([dash.waitForEvent('download'), card.getByRole('button', { name: label }).click()]);
    return d.suggestedFilename();
  };
  checks['downloads the test'] = (await downloadName(cards.nth(0), '⬇ .spec.ts')) === 'item-flow.spec.ts';

  checks['video button is off without a video'] = await cards.nth(0).getByRole('button', { name: '⬇ .webm' }).isDisabled();
  const id = await cards.nth(0).getAttribute('data-id');
  await dash.evaluate(async (recId) => {
    const { saveVideo } = await import('./videoStore.js');
    const blob = new Blob([new Uint8Array(2_500_000)], { type: 'video/webm' });
    await saveVideo(recId, blob);
    const { history } = await chrome.storage.local.get('history');
    await chrome.storage.local.set({ history: history.map((h) => (h.id === recId ? { ...h, videoSize: blob.size } : h)) });
  }, id);
  await dash.waitForFunction(() => document.querySelector('#usage').textContent.endsWith('2.5 MB of video'));
  checks['downloads the video for a local player'] = /^item-flow-\d{8}-\d{4}\.webm$/.test(await downloadName(cards.nth(0), '⬇ .webm'));

  if (process.env.DASHBOARD_SCREENSHOT) await dash.screenshot({ path: process.env.DASHBOARD_SCREENSHOT, fullPage: true });

  await dash.getByLabel('Search recordings').fill('sign');
  checks['search filters by name'] = (await cards.count()) === 1 && (await dash.locator('.rec-name').textContent()) === 'Sign in flow';
  await dash.getByLabel('Search recordings').fill('nothing here');
  checks['search shows an empty message'] = (await cards.count()) === 0 && (await dash.locator('#empty').textContent()).startsWith('No recordings match');
  await dash.getByLabel('Search recordings').fill('');

  await cards.nth(0).getByRole('button', { name: 'Delete' }).click();
  const asked = (await cards.count()) === 2 && (await cards.nth(0).getByRole('button', { name: 'Delete?' }).isVisible());
  await cards.nth(0).getByRole('button', { name: 'Delete?' }).click();
  await dash.waitForFunction(() => document.querySelectorAll('li.rec').length === 1);
  const videoGone = await dash.evaluate(async (recId) => !(await (await import('./videoStore.js')).loadVideo(recId)), id);
  checks['deletes after a second click, with its video'] = asked && videoGone && (await dash.locator('.rec-name').textContent()) === 'Sign in flow';

} finally {
  await context.close();
  server.close();
}

console.log(checks);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? 'Dashboard PASSED' : 'Dashboard FAILED');
process.exitCode = ok ? 0 : 1;
