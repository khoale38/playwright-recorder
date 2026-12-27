import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateTest } from '../extension/codegen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const SECRET = 'hunter2-secret';

const PAGES = {
  '/password.html': `<title>Sign in</title><button id="go">Go</button>
    <ul id="box"><li>Account</li><li><label>Password <input id="pw" type="password"></label></li></ul>
    <button id="show" onclick="pw.type = pw.type === 'password' ? 'text' : 'password'">Show password</button>`,
  '/hostile.html': `<title>Hostile</title><iframe title="Inner" src="/inner.html" width="400" height="200"></iframe>
    <script>
      window.stolen = [];
      addEventListener('message', (e) => {
        const m = e.data ?? {};
        if (m.__pwRecorderFrame === 'replay-done' && m.id === 'evil') stolen.push(JSON.stringify(m));
      });
      setInterval(() => frames[0].postMessage({
        __pwRecorderFrame: 'replay', id: 'evil', frameSelectors: [], op: { kind: 'expect', timeout: 0 },
        step: { action: 'assertValue', selector: '#private', value: 'nope' },
      }, '*'), 50);
    </script>`,
  '/hidden-frame.html': `<title>Hidden frame</title><div id="host"></div>
    <script>
      const frame = Object.assign(document.createElement('iframe'), { src: '/inner.html' });
      host.attachShadow({ mode: 'closed' }).append(frame);
      addEventListener('message', (e) => e.data?.__pwRecorderFrame === 'whoami' && e.source.postMessage({
        __pwRecorderFrame: 'path', id: e.data.id, path: ["locator('x'); globalThis.PWNED = 1; page.locator('iframe')"], selectors: ['iframe'],
      }, '*'));
    </script>`,
  '/nested.html': '<title>Nested</title><iframe title="Middle" width="600" height="400"></iframe><script>frames[0].location = `http://localhost:${location.port}/middle.html`</script>',
  '/middle.html': '<iframe title="Inner" width="400" height="200"></iframe><script>frames[0].location = `http://127.0.0.1:${location.port}/inner.html`</script>',
  '/inner.html': `<button id="pay">Pay</button><input id="private" value="${SECRET}">`,
};
const server = createServer((req, res) => {
  const body = PAGES[req.url.split('?')[0]];
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body);
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const launch = (...args) => chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1280, height: 1000 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`, ...args],
});
const context = await launch();

const checks = {};
let extId;
try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  extId = new URL(sw.url()).host;
  const extUrl = `chrome-extension://${extId}`;
  const popup = await context.newPage();
  await popup.goto(`${extUrl}/popup.html`);
  const send = (msg) => popup.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const session = () => popup.evaluate(() => chrome.storage.session.get(['steps', 'rec']));
  const page = await context.newPage();
  const open = async (name) => {
    await page.goto(`${base}/${name}`);
    await page.bringToFront();
    return popup.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${base}/${name}`);
  };
  const pause = () => page.waitForTimeout(250);
  const replayAll = async (tab) => {
    await popup.evaluate(() => chrome.storage.session.remove('replay'));
    await send({ type: 'replay-start', tabId: tab });
    for (let i = 0; i < 100; i++) {
      const { replay } = await popup.evaluate(() => chrome.storage.session.get('replay'));
      if (replay && !replay.running) return replay.results;
      await popup.waitForTimeout(200);
    }
    throw new Error('replay did not finish');
  };

  let tabId = await open('password.html');
  await send({ type: 'start', tabId });
  await page.click('#pw');
  await page.keyboard.type(SECRET);
  await page.click('#pw', { modifiers: ['Alt'] });
  await pause();
  await page.click('#pw', { modifiers: ['Alt', 'Shift'] });
  await pause();
  await page.keyboard.type('has value');
  await page.keyboard.press('Enter');
  await pause();
  let dump = JSON.stringify((await session()).steps);
  checks['password assertions are recorded'] = (dump.match(/assertValue/g) ?? []).length === 2;
  checks['password assertions never store the password'] = !dump.includes(SECRET);

  await page.locator('#box li').first().click({ modifiers: ['Alt', 'Shift'] });
  await pause();
  await page.keyboard.type('snapshot');
  await page.keyboard.press('Enter');
  await pause();
  dump = JSON.stringify((await session()).steps.filter((s) => s.action === 'assertAriaSnapshot'));
  checks['ARIA snapshot never stores a password'] = !dump.includes(SECRET);

  await page.click('#show');
  await page.click('#pw');
  await page.keyboard.press('End');
  await page.keyboard.type('9');
  await pause();
  dump = JSON.stringify((await session()).steps.filter((s) => s.action === 'fill'));
  checks['a password shown as text is still not stored'] = !dump.includes(SECRET);

  await popup.bringToFront();
  await popup.evaluate(() => document.getElementById('clear').click());
  await popup.waitForTimeout(300);
  checks['Clear cannot throw away a running recording'] = !!(await session()).rec?.recording;
  await send({ type: 'stop' });
  dump = JSON.stringify(await popup.evaluate(() => chrome.storage.local.get('history')));
  checks['history never holds the password'] = !dump.includes(SECRET);

  const failed = await send({ type: 'start', tabId, streamId: 'not-a-stream' });
  checks['failed video start reports an error'] = failed.ok === false;
  checks['failed video start leaves nothing recording'] = !(await session()).rec?.recording;
  await send({ type: 'stop' });

  const starts = await popup.evaluate((id) => Promise.all([
    chrome.runtime.sendMessage({ type: 'start', tabId: id }),
    chrome.runtime.sendMessage({ type: 'start', tabId: id, streamId: 'not-a-stream' }),
  ]), tabId);
  checks['a second start cannot undo the first'] = starts[0].ok && !starts[1].ok && !!(await session()).rec?.recording;
  await send({ type: 'stop' });

  tabId = await open('hostile.html');
  await send({ type: 'start', tabId });
  await page.frameLocator('iframe').locator('#pay').click();
  await page.waitForTimeout(600);
  await send({ type: 'stop' });
  const { steps } = await session();
  const code = generateTest(steps, {});
  checks['iframe steps name their iframe'] = code.includes(`locator('iframe[title="Inner"]').contentFrame().getByRole('button', { name: 'Pay' }).click()`);
  checks['iframe step still replays'] = (await replayAll(tabId)).every((r) => r.status === 'passed');
  checks['a page cannot read its iframe during replay'] = !(await page.evaluate(() => window.stolen.join())).includes(SECRET);

  tabId = await open('nested.html');
  const inner = page.frameLocator('iframe').frameLocator('iframe');
  await inner.locator('#pay').waitFor();
  await send({ type: 'start', tabId });
  await inner.locator('#pay').click();
  await inner.locator('#private').fill('');
  await inner.locator('#private').pressSequentially('abc');
  await page.waitForTimeout(600);
  await send({ type: 'recheck' });
  await page.waitForTimeout(600);
  await send({ type: 'stop' });
  const nested = (await session()).steps;
  checks['nested cross-site iframes are recorded and rechecked'] =
    nested.slice(1).every((s) => s.frame?.join() === `locator('iframe[title="Middle"]'),locator('iframe[title="Inner"]')`) &&
    ['click', 'fill', 'assertValue'].every((action) => nested.some((s) => s.action === action));
  checks['nested cross-site iframes replay'] = (await replayAll(tabId)).every((r) => r.status === 'passed');

  tabId = await open('hidden-frame.html');
  await send({ type: 'start', tabId });
  await page.frames()[1].locator('#pay').click();
  await page.waitForTimeout(2500);
  await send({ type: 'stop' });
  const forged = generateTest((await session()).steps, {});
  checks['a page cannot inject code through its iframe'] = forged.includes("name: 'Pay'") && !forged.includes('PWNED');

  const button = { locator: "getByRole('button', { name: 'Go' })", selector: 'internal:role=button[name="Go"i]' };
  tabId = await open('password.html');
  await popup.evaluate((s) => chrome.storage.session.set({ steps: s }), [
    { action: 'goto', url: `${base}/password.html` },
    { action: 'click', ...button, opensPage: 'page1' },
    { action: 'click', ...button, page: 'page1' },
  ]);
  const editor = await context.newPage();
  await editor.goto(`${extUrl}/editor.html`);
  await editor.locator('li.step').nth(2).locator('select').selectOption('assertVisible');
  checks['assertion added in the editor stays on its tab'] = (await editor.locator('#code').textContent()).includes("await expect(page1.getByRole('button', { name: 'Go' })).toBeVisible()");

  await popup.evaluate((s) => chrome.storage.session.set({ steps: s }), [
    { action: 'goto', url: `${base}/password.html` },
    { action: 'assertURL', value: '/password.html' },
  ]);
  checks['URL assertion accepts a path'] = (await replayAll(tabId))[1].status === 'passed';
} catch (err) {
  checks[`did not finish: ${err.message.split('\n')[0]}`] = false;
} finally {
  await context.close();
}

// Tab capture normally needs a click on the toolbar button; this flag lets the check start it.
const videoContext = await launch(`--allowlisted-extension-id=${extId}`);
try {
  if (!videoContext.serviceWorkers().length) await videoContext.waitForEvent('serviceworker');
  const popup = await videoContext.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  for (const ending of ['Stop', 'closing the tab']) {
    const page = await videoContext.newPage();
    await page.goto(`${base}/password.html`);
    await popup.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url });
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      await chrome.runtime.sendMessage({ type: 'start', tabId: tab.id, streamId });
    }, `${base}/password.html`);
    await page.bringToFront();
    await page.click('#go');
    await page.waitForTimeout(1500);
    if (ending === 'Stop') {
      await popup.evaluate(async () => {
        const stopped = chrome.runtime.sendMessage({ type: 'stop' });
        while ((await chrome.storage.session.get('rec')).rec?.recording);
        await chrome.runtime.sendMessage({ type: 'clear' });
        await stopped;
      });
    }
    await page.close();
    await popup.waitForTimeout(1500);
    const saved = await popup.evaluate(async () => {
      const { history = [] } = await chrome.storage.local.get('history');
      const { loadVideo } = await import('./videoStore.js');
      return { count: history.length, steps: history[0]?.steps.length, listed: history[0]?.videoSize, stored: (await loadVideo(history[0]?.id))?.size };
    });
    checks[`steps and real video are saved after ${ending}`] = saved.count === (ending === 'Stop' ? 1 : 2) && saved.steps === 2 && saved.listed > 1000 && saved.stored === saved.listed;
  }
} catch (err) {
  checks[`video check did not finish: ${err.message.split('\n')[0]}`] = false;
} finally {
  await videoContext.close();
}

const other = generateTest([
  { action: 'goto', url: 'http://localhost/a' },
  { action: 'goto', url: 'http://localhost:3000/b' },
  { action: 'goto', url: 'http://localhost/c?x=1' },
  { action: 'assertURL', value: 'http://localhost:3000/b' },
], {});
checks['another port is not treated as the same site'] =
  other.includes("goto('http://localhost:3000/b')") && other.includes("goto('/c?x=1')") && other.includes("toHaveURL('http://localhost:3000/b')");

const softRetry = generateTest([
  { action: 'goto', url: `${base}/password.html` },
  { action: 'assertVisible', locator: "getByText('never there')", retry: 'wait', soft: true },
], { testName: 'soft retry' }).replace('30_000', '500').replace('.toBeVisible()', '.toBeVisible({ timeout: 100 })')
  .replace(/\}\);\n$/, "  console.log(['REACHED', 'END'].join(' '));\n});\n");
await mkdir(path.join(here, 'generated'), { recursive: true });
await writeFile(path.join(here, 'generated', 'safety.spec.ts'), softRetry);
const output = await new Promise((resolve) => {
  const child = spawn('npx', ['playwright', 'test', '--reporter=line', 'safety'], { cwd: here });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('exit', () => resolve(out));
});
checks['soft assertion with retry keeps the test going, then fails it'] = output.includes('REACHED END') && /1 failed/.test(output);
server.close();

console.log('=== safety checks ===');
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
