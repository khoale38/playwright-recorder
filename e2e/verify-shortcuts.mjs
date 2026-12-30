import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const pages = {
  '/main.html': `<title>Shortcut checks</title>
    <button id="visible">Visible target</button>
    <button id="hide" onclick="document.querySelector('#gone').remove()">Hide target</button><div id="gone">Gone target</div>
    <label>Name <input id="name"></label>
    <iframe title="Inner" src="/frame.html" width="360" height="120"></iframe>
    <a id="popup" target="_blank" href="/popup.html">Open popup tab</a>`,
  '/frame.html': '<button id="inside">Frame target</button>',
  '/popup.html': '<button id="pop">Popup target</button>',
};
const server = createServer((req, res) => {
  const body = pages[new URL(req.url, 'http://localhost').pathname];
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? 'missing');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let context;
const checks = {};
try {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1100, height: 800 },
    args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
  });
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  const send = (msg) => popup.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const session = () => popup.evaluate(() => chrome.storage.session.get(['steps', 'rec']));
  const page = await context.newPage();
  await page.goto(`${base}/main.html`);
  await page.bringToFront();
  const tabIdFor = (url) => popup.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}*` }))[0]?.id, url);
  const tabId = await tabIdFor(`${base}/main.html`);
  const command = async (name, id = tabId) => sw.evaluate(({ name: n, id: tab }) => {
    if (!chrome.commands?.onCommand || typeof chrome.commands.onCommand.dispatch !== 'function') {
      throw new Error('chrome.commands.onCommand.dispatch is unavailable; cannot trigger real extension command listeners');
    }
    chrome.commands.onCommand.dispatch(n, { id: tab });
  }, { name, id });
  const pause = (ms = 220) => page.waitForTimeout(ms);
  const hover = async (locator) => {
    await locator.hover();
    await pause();
  };
  const start = async () => {
    const result = await send({ type: 'start', tabId });
    if (!result?.ok) throw new Error(`could not start recording: ${result?.error ?? 'unknown error'}`);
    await pause(350);
  };
  const stop = () => send({ type: 'stop' });

  await start();
  await hover(page.locator('#visible'));
  await command('assert-visible');
  await pause();
  checks['visible records the hovered element'] = (await session()).steps?.some((s) => s.action === 'assertVisible' && /Visible target/.test(s.locator)) ?? false;

  await hover(page.locator('#gone'));
  await command('assert-hidden');
  await command('assert-hidden');
  await page.locator('#hide').click();
  await pause(450);
  checks['hidden twice cancels before the element disappears'] = !(await session()).steps?.some((s) => s.action === 'assertHidden');
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="gone">Gone target</div>'));
  await hover(page.locator('#gone'));
  await command('assert-hidden');
  await pause();
  checks['hidden waits until the element is gone'] = !(await session()).steps.some((s) => s.action === 'assertHidden');
  await page.locator('#hide').click();
  await pause(450);
  const hiddenSteps = (await session()).steps ?? [];
  checks['hidden records only after the click that hid the element'] =
    hiddenSteps.filter((s) => s.action === 'assertHidden').length === 1 && hiddenSteps.at(-1).action === 'assertHidden' &&
    hiddenSteps.at(-2).action === 'click' && /Hide target/.test(hiddenSteps.at(-2).locator);

  await hover(page.locator('#visible'));
  await command('assert-menu');
  await pause();
  await page.keyboard.type('enabled');
  await page.keyboard.press('Enter');
  await pause();
  checks['menu Enter records the selected assertion'] = (await session()).steps.some((s) => s.action === 'assertEnabled');

  await page.locator('#name').fill('Typed value');
  await pause();
  await command('recheck-inputs');
  await pause(350);
  const rechecked = (await session()).steps?.filter((s) => s.action === 'assertValue') ?? [];
  checks['recheck records soft assertions for typed fields'] = rechecked.some((s) => s.value === 'Typed value' && s.soft === true);

  await stop();
  await command('toggle-recording', tabId);
  await pause(450);
  checks['toggle starts recording'] = !!(await session()).rec?.recording;
  await command('toggle-recording', tabId);
  await pause(500);
  checks['toggle stops and shows the result panel'] = !(await session()).rec?.recording &&
    await page.locator('pw-recorder-result').count() === 1;

  await send({ type: 'start', tabId });
  await pause(350);
  const frame = page.frameLocator('iframe[title="Inner"]');
  await hover(frame.locator('#inside'));
  await command('assert-visible');
  await pause();
  checks['visible works in an iframe under the pointer'] = (await session()).steps?.some((s) => s.action === 'assertVisible' && s.frame?.length) ?? false;

  const [popupPage] = await Promise.all([
    context.waitForEvent('page'),
    page.locator('#popup').click(),
  ]);
  await popupPage.waitForLoadState();
  await popupPage.bringToFront();
  const popupTabId = await tabIdFor(`${base}/popup.html`);
  await hover(popupPage.locator('#pop'));
  await command('assert-visible', popupTabId);
  await pause();
  checks['visible works in a popup tab under the pointer'] = (await session()).steps?.some((s) => s.action === 'assertVisible' && /Popup target/.test(s.locator)) ?? false;

  await stop();
  const before = JSON.stringify((await session()).steps ?? []);
  for (const name of ['assert-visible', 'assert-hidden', 'assert-menu', 'recheck-inputs']) {
    await command(name, popupTabId);
    await pause(100);
  }
  const stopped = await session();
  checks['all assertion commands do nothing when not recording'] = !stopped.rec?.recording && JSON.stringify(stopped.steps ?? []) === before;
} catch (err) {
  checks[`did not finish: ${err.message.split('\n')[0]}`] = false;
} finally {
  try {
    await context?.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

console.log('=== shortcut checks ===');
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(Object.values(checks).length && Object.values(checks).every(Boolean) ? 0 : 1);
