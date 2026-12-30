import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateTest } from '../extension/codegen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const secrets = ['old-sensitive', 'field-secret', 'snap-secret', 'repeat-secret', 'aria-secret', 'colon: secret'];
const step = (action, value, extra = {}) => ({ action, value, locator: "getByRole('textbox')", ...extra });

const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<title>Clean check</title>
  <form id="f"><label>Password <input value="aria-secret" placeholder="Enter it"></label>
  <label>Password: <input value="colon: secret"></label>
  <label>New password <input value="12345678" disabled></label>
  <label>Passport <input value="passport-value"></label></form>`));
await new Promise((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});
const checks = {};
try {
  const sw = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(base);
  const realSnapshot = await page.locator('#f').ariaSnapshot();

  const changing = [
    { id: 'sensitive', steps: [step('assertValue', 'old-sensitive', { sensitive: true })] },
    { id: 'typed', steps: [step('fill', 'field-secret', { field: { type: 'password', label: 'Secret' } })] },
    { id: 'snapshot', steps: [step('assertAriaSnapshot', '- textbox "Password" [disabled]: snap-secret\n- button "Go"')] },
    { id: 'real', steps: [step('assertAriaSnapshot', realSnapshot)] },
    { id: 'repeat', steps: [
      step('fill', 'repeat-secret', { field: { type: 'text', label: 'Password' } }),
      step('fill', 'repeat-secret', { field: { type: 'text', label: 'Account' } }),
      step('assertAriaSnapshot', '- textbox "Email": repeat-secret\n- textbox: repeat-secret\n- textbox "Name": Ada'),
    ] },
  ];
  const untouched = [
    { id: 'passport', steps: [step('fill', 'passport-value', { field: { type: 'text', label: 'Passport' } })] },
    { id: 'hint', steps: [step('fill', 'hint-value', { field: { type: 'text', label: 'Password hint' } }), step('assertAriaSnapshot', '- textbox "Password hint": hint-value')] },
    { id: 'unknown', steps: [step('fill', 'unidentified-secret', { field: { type: 'text', label: 'Account' } })] },
    { id: 'form', steps: [step('assertValue', 'ada@example.test', { locator: "getByTestId('password-form').getByLabel('Email')" })] },
    { id: 'email', steps: [step('fill', 'grace@example.test', { field: { type: 'email', label: 'Password reset email' } })] },
    { id: 'plain', steps: [step('click', undefined, { locator: "getByRole('button', { name: 'Save' })" })] },
  ];
  const seed = [...changing, ...untouched].map((entry) => ({ ...entry, name: entry.id, startUrl: base, startedAt: 1, stoppedAt: 2, videoSize: 0 }));
  const sessionSeed = [step('goto', undefined, { url: base }), step('fill', 'session-secret', { field: { type: 'password', label: 'Password' } })];

  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html`);
  const button = dashboard.getByRole('button', { name: 'Remove saved passwords' });
  const status = dashboard.locator('#clean-status');
  const put = (history, steps = [], rec = { recording: false }) => dashboard.evaluate(async (s) => {
    await chrome.storage.local.set({ history: s.history });
    await chrome.storage.session.set({ rec: s.rec });
    await chrome.storage.session.set({ steps: s.steps });
  }, { history, steps, rec });
  const read = () => dashboard.evaluate(async () => ({
    history: (await chrome.storage.local.get('history')).history,
    temp: (await chrome.storage.local.get('passwordCleanTemp')).passwordCleanTemp,
    steps: (await chrome.storage.session.get('steps')).steps,
  }));
  const run = async (expected) => {
    await dashboard.evaluate(() => (document.querySelector('#clean-status').textContent = ''));
    await button.click();
    await status.filter({ hasText: expected }).waitFor({ timeout: 10000 });
    return status.textContent();
  };
  const entry = (state, id) => state.history.find((h) => h.id === id);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  await put(seed, sessionSeed);
  const before = await read();
  const message = await run('Videos and uploaded files are not changed.');
  const after = await read();
  const stored = JSON.stringify(after);
  checks['removes every identifiable password from history and session and leaves no temporary copy'] =
    [...secrets, 'session-secret', '12345678'].every((s) => !stored.includes(s)) && after.temp === undefined && after.history.length === seed.length;
  checks['the ARIA snapshot taken by Playwright keeps everything but the passwords'] =
    entry(after, 'real').steps[0].value === realSnapshot.split('\n').filter((l) => !l.includes('aria-secret')).join('\n')
      .replace(/: "?colon: secret"?/, '').replace(/: "12345678"/, '') && entry(after, 'real').steps[0].value.includes('passport-value');
  checks['repeated passwords go from unnamed and other text boxes only when they match'] =
    entry(after, 'repeat').steps[2].value === '- textbox "Email"\n- textbox\n- textbox "Name": Ada';
  checks['passport, password hint, unknown, email and ordinary recordings are unchanged'] =
    untouched.every(({ id }) => same(entry(after, id), entry(before, id)));
  checks['generated code takes every removed password from E2E_PASSWORD'] = ['sensitive', 'typed', 'repeat'].every((id) => {
    const code = generateTest(entry(after, id).steps, {});
    return code.includes('process.env.E2E_PASSWORD') && !secrets.some((s) => code.includes(s));
  });
  checks['announces the count and both limits'] = /^Removed \d+ saved password values from 5 recordings\./.test(message) &&
    message.includes('Passwords typed while “show password” was on cannot be found') && message.includes('Videos and uploaded files are not changed.');

  await run('No saved passwords');
  checks['a second run changes nothing'] = same(await read(), after);

  await put(seed, sessionSeed, { recording: true });
  await run('Stop recording or replay');
  checks['refuses while recording and changes nothing'] = same((await read()).history, before.history);

  await sw.evaluate(() => {
    globalThis.__set = { local: chrome.storage.local.set, session: chrome.storage.session.set, get: chrome.storage.session.get };
  });
  const restore = () => sw.evaluate(() => {
    chrome.storage.local.set = __set.local;
    chrome.storage.session.set = __set.session;
    chrome.storage.session.get = __set.get;
  });

  for (const [name, area, key] of [['saved recordings', 'local', 'history'], ['current session', 'session', 'steps']]) {
    await restore();
    await put(seed, sessionSeed);
    const original = await read();
    await sw.evaluate(([a, k]) => {
      const set = chrome.storage[a].set.bind(chrome.storage[a]);
      let failed = false;
      chrome.storage[a].set = async (items) => {
        await set(items);
        if (!failed && Object.hasOwn(items, k)) {
          failed = true;
          throw new Error('forced write failure');
        }
      };
    }, [area, key]);
    await run('forced write failure');
    checks[`a failure after writing the ${name} restores the originals`] = same(await read(), original);
  }

  await restore();
  await put([], sessionSeed, { recording: true, id: 'live', pages: {}, video: false, startUrl: base, startedAt: 1 });
  await sw.evaluate(() => {
    const get = chrome.storage.session.get.bind(chrome.storage.session);
    chrome.storage.session.get = async (key) => {
      if (key === 'pendingRequests') await new Promise((resolve) => setTimeout(resolve, 700));
      return get(key);
    };
  });
  await dashboard.evaluate(() => void chrome.runtime.sendMessage({ type: 'stop' }));
  const stopping = await run('Videos and uploaded files are not changed.');
  const stopped = await read();
  checks['waits for a recording that is still being saved'] =
    stopping.includes('from 1 recording.') && !JSON.stringify(stopped).includes('session-secret') && entry(stopped, 'live')?.steps.length === 2;

  await restore();
  const current = { ...seed[0], id: 'current', steps: sessionSeed };
  await put([current], sessionSeed, { recording: false, id: 'current' });
  await sw.evaluate(() => {
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = async (items) => {
      await set(items);
      if (Object.hasOwn(items, 'history') && !globalThis.__slowed) {
        globalThis.__slowed = true;
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
    };
  });
  const edited = [...sessionSeed, step('click', undefined, { locator: "getByText('Added in the editor')" })];
  await dashboard.evaluate(() => {
    let cleaned = false;
    window.leakedAgain = false;
    chrome.storage.onChanged.addListener((changes) => {
      if (!changes.history) return;
      const leaks = JSON.stringify(changes.history.newValue).includes('session-secret');
      if (cleaned && leaks) window.leakedAgain = true;
      cleaned ||= !leaks;
    });
    void chrome.runtime.sendMessage({ type: 'clean-passwords' });
  });
  while (!(await sw.evaluate(() => globalThis.__slowed))) await dashboard.waitForTimeout(20);
  await dashboard.evaluate((steps) => chrome.storage.session.set({ steps }), edited);
  await dashboard.waitForTimeout(1500);
  const afterEdit = await read();
  checks['an editor save made during the cleanup is kept and cleaned'] = [afterEdit.steps, entry(afterEdit, 'current').steps]
    .every((steps) => steps.length === 3 && !JSON.stringify(steps).includes('session-secret'));
  checks['that editor save never puts the password back into history'] = !(await dashboard.evaluate(() => window.leakedAgain));

  await restore();
  await put(seed, sessionSeed);
  await sw.evaluate(() => {
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = async (items) => {
      if (Object.hasOwn(items, 'passwordCleanTemp')) await new Promise((resolve) => setTimeout(resolve, 700));
      return set(items);
    };
  });
  const tabId = await dashboard.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, base);
  const started = await dashboard.evaluate(async (id) => {
    const results = await Promise.all([
      chrome.runtime.sendMessage({ type: 'clean-passwords' }),
      chrome.runtime.sendMessage({ type: 'start', tabId: id }),
    ]);
    const { steps } = await chrome.storage.session.get('steps');
    await chrome.runtime.sendMessage({ type: 'stop' });
    return { results, steps };
  }, tabId);
  checks['a recording started during the cleanup keeps its own steps'] =
    started.results.every((r) => r.ok) && started.steps.length === 1 && started.steps[0].action === 'goto' && !!started.steps[0].t;
} catch (err) {
  checks[`did not finish: ${err.message.split('\n')[0]}`] = false;
} finally {
  await context.close();
  server.close();
}
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(Object.keys(checks).length && Object.values(checks).every(Boolean) ? 0 : 1);
