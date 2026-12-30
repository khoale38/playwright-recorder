import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const server = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/save') {
    releaseReply = () => res.writeHead(201).end('saved');
    requestSeen();
  } else if (req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<button id="save" onclick="fetch('/save',{method:'POST',body:'recorded'})">Save</button>
      <label>Account password <input id="plainPassword" name="accountPassword"></label>
      <input id="user_password2">
      <input id="sitePassword" type="search">
      <ul><li id="phrase">Phrase <textarea id="recoveryPassphrase"></textarea></li></ul>
      <input id="passport" name="passport">
      <input id="passwordHint" placeholder="Password hint">
      `);
  } else res.writeHead(404).end();
});
let requestSeen;
let releaseReply;
const seen = new Promise((resolve) => (requestSeen = resolve));
await new Promise((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true, viewport: { width: 1000, height: 800 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

const checks = {};
try {
  const initial = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const extId = new URL(initial.url()).host;
  const page = await context.newPage();
  const control = await context.newPage();
  await Promise.all([page.goto(base), control.goto(`chrome-extension://${extId}/popup.html`)]);
  const send = (msg) => control.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const tabId = await control.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${base}/`);
  await send({ type: 'start', tabId });
  await page.locator('#plainPassword').fill('text-secret');
  await page.locator('#user_password2').fill('third-secret');
  await page.locator('#plainPassword').evaluate((el) => { el.type = 'password'; });
  await page.locator('#plainPassword').fill('second-secret');
  await page.locator('#recoveryPassphrase').fill('area-secret');
  await page.locator('#phrase').click({ position: { x: 3, y: 3 }, modifiers: ['Alt', 'Shift'] });
  await page.waitForTimeout(300);
  await page.keyboard.type('ARIA snapshot');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.locator('#sitePassword').fill('search-secret');
  await page.locator('#passport').fill('passport-value');
  await page.locator('#passwordHint').fill('hint-value');
  await page.locator('#save').click();
  await Promise.race([seen, page.waitForTimeout(5000).then(() => { throw new Error('POST did not reach server'); })]);
  let persisted = false;
  for (let i = 0; i < 20; i++) {
    persisted = await control.evaluate(async () => Object.values((await chrome.storage.session.get('pendingRequests')).pendingRequests ?? {}).some((r) => r.path === '/save'));
    if (persisted) break;
    await page.waitForTimeout(25);
  }
  checks['pending request metadata reached session storage'] = persisted;
  if (!persisted) throw new Error('pending request metadata was not persisted');

  const cdp = await context.newCDPSession(control);
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  const getWorker = async () => (await cdp.send('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extId}/`));
  let worker = await getWorker();
  if (!worker) throw new Error('extension worker target not found');
  await initial.evaluate(() => { globalThis.__workerInstanceMarker = 'before-stop'; });
  await cdp.send('Target.closeTarget', { targetId: worker.targetId });
  for (let i = 0; i < 10 && await getWorker(); i++) await page.waitForTimeout(100);
  checks['CDP stopped the worker while the POST reply was held'] = !(await getWorker());

  releaseReply();
  releaseReply = null;
  // Nothing else may wake it: the returning response has to.
  for (let i = 0; i < 30 && !(await getWorker()); i++) await page.waitForTimeout(100);
  worker = await getWorker();
  checks['the returning response restarts the worker'] = !!worker;
  const restarted = context.serviceWorkers().find((w) => w.url() === worker?.url);
  const marker = await restarted?.evaluate(() => globalThis.__workerInstanceMarker ?? 'fresh');
  checks['the restarted worker has fresh globals'] = marker === 'fresh';

  await page.waitForTimeout(400);
  await send({ type: 'stop' });
  const { steps = [] } = await control.evaluate(() => chrome.storage.session.get('steps'));
  const save = steps.find((s) => s.action === 'click' && s.responses?.some((r) => r.path === '/save'));
  checks['the interrupted click keeps its POST response status'] = save?.responses?.some((r) => r.path === '/save' && r.status === 201) === true;

  const dump = JSON.stringify(steps);
  const code = await control.evaluate(async () => {
    const [{ steps }, mod] = await Promise.all([chrome.storage.session.get('steps'), import(chrome.runtime.getURL('codegen.js'))]);
    return mod.generateTest(steps, {});
  });
  checks['text password fields generate E2E_PASSWORD without storing input'] = code.includes('E2E_PASSWORD') && !dump.includes('text-secret') && !dump.includes('second-secret') && !dump.includes('third-secret');
  checks['a password name with underscore and digit is private'] = steps.some((s) => s.action === 'fill' && s.locator.includes('user_password2') && s.sensitive && s.value === '');
  checks['a password text area is never stored, not even in an ARIA snapshot'] =
    steps.some((s) => s.action === 'fill' && s.locator.includes('recoveryPassphrase') && s.sensitive) && !dump.includes('area-secret');
  checks['a search box named as a password is never stored'] =
    steps.some((s) => s.action === 'fill' && s.locator.includes('sitePassword') && s.sensitive) && !dump.includes('search-secret');
  checks['passport remains a normal recorded value'] = steps.some((s) => s.action === 'fill' && s.field?.label === 'passport' && s.value === 'passport-value');
  const hintStep = steps.find((s) => s.action === 'fill' && s.field?.label === 'Password hint');
  const accountPasswordSteps = steps.filter((s) => s.action === 'fill' && s.field?.label === 'Account password');
  checks['password hint stays ordinary and a later password type stays private'] = hintStep?.value === 'hint-value' && !hintStep.sensitive && accountPasswordSteps.length >= 2 && accountPasswordSteps.every((s) => s.value === '' && s.sensitive);
  const { history = [] } = await control.evaluate(() => chrome.storage.local.get('history'));
  checks['history does not retain password inputs'] = !JSON.stringify(history).match(/text-secret|second-secret|third-secret/);
} catch (err) {
  checks[`did not finish: ${err.message.split('\n')[0]}`] = false;
} finally {
  releaseReply?.();
  await context.close();
  await new Promise((resolve) => server.close(resolve));
}

console.log('=== worker and password checks ===');
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
