import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateTest } from '../extension/codegen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const demoDir = path.join(here, 'demo');

const server = createServer(async (req, res) => {
  try {
    const file = path.join(demoDir, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
    const body = await readFile(file);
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
  viewport: { width: 1000, height: 1000 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;

  const page = await context.newPage();
  await page.goto(`${base}/index.html`);

  const ctl = await context.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const send = (msg) => ctl.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const tabId = await ctl.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${base}/index.html`);

  console.log('shortcuts:', await ctl.evaluate(async () => (await chrome.commands.getAll()).map((c) => `${c.name}=${c.shortcut}`).join(', ')));
  console.log('start:', await send({ type: 'start', tabId }));
  await page.bringToFront();
  const pause = () => page.waitForTimeout(150);

  await page.click('#email'); await page.keyboard.type('a@b.co'); await pause();
  await page.click('#pw'); await page.keyboard.type('secret'); await pause();
  await page.focus('#plan'); await page.keyboard.type('p'); await pause();
  await page.click('#terms'); await pause();
  await page.click('button[type=submit]'); await pause();
  await page.click('#out', { modifiers: ['Alt'] }); await pause();

  const pick = async (selector, filter, position) => {
    await page.click(selector, { modifiers: ['Alt', 'Shift'], position }); await pause();
    await page.keyboard.type(filter); await page.keyboard.press('Enter'); await pause();
  };
  await pick('li[data-testid=row-alpha]', 'listitems', { x: 5, y: 5 });
  await pick('li[data-testid=row-alpha]', 'aria snapshot', { x: 5, y: 5 });
  await pick('#terms', 'enabled');
  await pick('#saveDraft .label', 'enabled');
  await pick('h1', 'title');
  await pick('h1', 'page url');
  await page.click('h1', { modifiers: ['Alt', 'Shift'] }); await pause();
  await page.keyboard.press('Escape'); await pause();
  await page.click('h1', { modifiers: ['Alt', 'Shift'] }); await pause();
  await page.click('#showBanner'); await pause();
  const bannerAfterDismiss = await page.isVisible('#banner');
  await page.click('#itemName'); await page.keyboard.type('Report Q4'); await pause();
  await page.click('#addItem'); await pause();
  await page.click('#items li', { modifiers: ['Alt'] }); await pause();

  const shortcut = (kind) =>
    ctl.evaluate(async ([t, k]) => {
      const { pointerFrameId = 0 } = await chrome.storage.session.get('pointerFrameId');
      return chrome.tabs.sendMessage(t, { type: 'assert', kind: k }, { frameId: pointerFrameId });
    }, [tabId, kind]);
  await page.click('[data-testid="refresh-summary"]'); await pause();
  await page.click('[data-testid="summary-card"] span', { modifiers: ['Alt'] }); await pause();
  await page.click('#showBanner'); await pause();
  await page.hover('#banner', { position: { x: 3, y: 3 } }); await pause();
  await shortcut('visible'); await pause();
  await shortcut('hidden'); await pause();
  await page.click('#closeBanner'); await page.waitForTimeout(400);

  const payFrame = page.frameLocator('#payFrame');
  await payFrame.locator('#card').click(); await page.keyboard.type('Ada Lovelace'); await pause();
  await payFrame.locator('#pay').click(); await pause();
  await payFrame.locator('#paid').click({ modifiers: ['Alt'] }); await pause();
  await payFrame.locator('#paid').hover(); await pause();
  await shortcut('visible'); await pause();
  await page.hover('#out'); await pause();
  await shortcut('visible'); await pause();

  await page.locator('x-page .note').click(); await page.keyboard.type('LGTM'); await pause();
  await page.locator('x-page x-button').click(); await pause();
  await page.locator('x-page .status').click({ modifiers: ['Alt'] }); await pause();
  await page.locator('x-page x-heading').click({ modifiers: ['Alt'] }); await pause();
  await page.mouse.click(990, 990); await pause();
  await page.locator('#login').click({ position: { x: 900, y: 5 } }); await pause();
  await page.getByText('Item name').click(); await pause();

  await page.hover('#account-menu > button'); await page.waitForTimeout(900);
  await page.click('text=Settings'); await pause();

  await page.click('li[data-testid=row-beta] button'); await pause();
  await page.dragAndDrop('#cardA', '#zone'); await pause();
  await page.click('#out4', { modifiers: ['Alt'] }); await pause();

  await page.click('text=Go to page 2');
  await page.waitForLoadState('load'); await page.waitForTimeout(500);
  await page.click('input[placeholder="Search docs"]', { clickCount: 3 }); await page.keyboard.type('locators'); await pause();
  await page.click('h1', { modifiers: ['Alt'] }); await pause();

  console.log('stop:', await send({ type: 'stop' }));

  const { steps, rec } = await ctl.evaluate(() => chrome.storage.session.get(['steps', 'rec']));
  await ctl.reload();
  const popupCode = await ctl.textContent('#code');

  const outDir = path.join(here, 'generated');
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, 'steps.json'), JSON.stringify(steps, null, 2));
  await writeFile(path.join(outDir, 'recorded.spec.ts'), popupCode);
  const variants = {
    'unique-text': { uniqueText: true },
    static: { dynamic: false },
  };
  for (const [name, opts] of Object.entries(variants)) {
    await writeFile(
      path.join(outDir, `recorded-${name}.spec.ts`),
      generateTest(steps, { testName: `recorded flow (${name})`, startUrl: rec.startUrl, ...opts }),
    );
  }
  console.log('\n----- unique-text variant (header) -----\n' + (await readFile(path.join(outDir, 'recorded-unique-text.spec.ts'), 'utf8')).split('test(')[0]);
  console.log('\n----- popup output -----\n' + popupCode);
  const expectations = {
    'shadow button by role': popupCode.includes("getByRole('button', { name: 'Approve' })"),
    'shadow textbox by role': popupCode.includes("getByRole('textbox', { name: 'Note' })"),
    'shadow heading text': popupCode.includes('Shadow jobs'),
    'no dblclick from triple-click': !popupCode.includes('dblclick'),
    'no blank-space click': !/locator\('(html|body|#login)/.test(popupCode) && !popupCode.includes("getByText('Email"),
    'only the menu hover': (popupCode.match(/\.hover\(\)/g) ?? []).length === 1,
    'picker: count': popupCode.includes(".getByRole('listitem')).toHaveCount(2)"),
    'picker: aria snapshot': popupCode.includes('toMatchAriaSnapshot(`'),
    'picker: enabled': popupCode.includes("{ name: 'I accept the terms' })).toBeEnabled()"),
    'picker: span inside button targets the button': popupCode.includes("{ name: 'Save draft' })).toBeEnabled()"),
    'picker: title': popupCode.includes("toHaveTitle('Recorder demo')"),
    'picker: url': popupCode.includes('toHaveURL(/\\/index\\.html/)'),
    'picker: dismiss click not recorded or applied': !bannerAfterDismiss && (popupCode.match(/name: 'Show banner' }\)\.click\(/g) ?? []).length === 1,
    'label click recorded once': (popupCode.match(/name: 'Item name' }\)\.click\(|getByText\('Item name'\)\.click\(/g) ?? []).length === 1,
  };
  console.log(expectations);
  if (Object.values(expectations).includes(false)) throw new Error('Recorder expectations failed');

  await page.bringToFront();
  console.log('\n----- in-browser replay -----');
  await ctl.evaluate((t) => chrome.runtime.sendMessage({ type: 'replay-start', tabId: t }), tabId);
  let replay;
  for (let i = 0; i < 240; i++) {
    await page.waitForTimeout(500);
    replay = (await ctl.evaluate(() => chrome.storage.session.get('replay'))).replay;
    if (replay && !replay.running) break;
  }
  for (const r of replay?.results ?? []) {
    if (r.status !== 'passed') console.log(`  ${r.status.padEnd(7)} #${r.index + 1} ${r.label}${r.note ? `  -> ${r.note}` : ''}`);
  }
  const counts = (replay?.results ?? []).reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});
  console.log('replay mode:', replay?.mode, counts);
  if (!replay || replay.running || counts.failed || counts.pending) throw new Error('In-browser replay failed');
  const replayPanel = await page.evaluate(() => document.querySelector('pw-recorder-replay')?.dataset.status);
  if (replayPanel !== 'passed') throw new Error(`Replay panel status: ${replayPanel}`);

  const savedSteps = (await ctl.evaluate(() => chrome.storage.session.get('steps'))).steps;
  await ctl.evaluate((url) => chrome.storage.session.set({ steps: [
    { action: 'goto', url },
    { action: 'click', locator: "getByRole('button', { name: 'Delete' })", selector: 'internal:role=button[name="Delete"i]' },
  ] }), `${base}/index.html`);
  await ctl.evaluate((t) => chrome.runtime.sendMessage({ type: 'replay-start', tabId: t }), tabId);
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(500);
    replay = (await ctl.evaluate(() => chrome.storage.session.get('replay'))).replay;
    if (replay && !replay.running) break;
  }
  const strict = replay.results[1];
  console.log('ambiguous locator replay:', strict.status, '-', strict.note);
  if (strict.status !== 'failed' || !/strict mode violation: locator matches 2 elements/.test(strict.note)) {
    throw new Error('Replay did not catch the strict-mode violation');
  }
  await ctl.evaluate((steps) => chrome.storage.session.set({ steps }), savedSteps);
  await page.goto(`${base}/page2.html`);
  await page.waitForTimeout(500);

  await page.keyboard.press('Alt+Shift+KeyR'); await page.waitForTimeout(800);
  const overlayOn = await page.evaluate(() => !!document.querySelector('pw-recorder-overlay'));
  await page.click('input[placeholder="Search docs"]'); await page.keyboard.type(' again'); await page.waitForTimeout(200);
  await page.keyboard.press('Alt+Shift+KeyR'); await page.waitForTimeout(1000);
  const panelCode = await page.evaluate(() => document.querySelector('pw-recorder-result')?.shadowRoot.querySelector('pre').textContent ?? '');
  console.log('\n----- in-page toggle -----\noverlay shown:', overlayOn, '\n' + panelCode);
  if (!overlayOn || !/getBy(Placeholder|Role)\([^)]*Search docs/.test(panelCode)) throw new Error('In-page toggle or results panel failed');
} finally {
  await context.close();
}

const runTests = (args, env = {}) =>
  new Promise((resolve) =>
    spawn('npx', ['playwright', 'test', '--reporter=list', ...args], { cwd: here, stdio: 'inherit', env: { ...process.env, ...env } }).on('exit', resolve),
  );

const allCode = await runTests([]);
console.log('\n----- override run: E2E_DATA + BASE_URL -----');
const overrideCode = await runTests(['generated/recorded.spec.ts'], {
  E2E_DATA: JSON.stringify({ email: 'override@example.com', itemName: 'Overridden item' }),
  BASE_URL: base,
});
server.close();
const ok = allCode === 0 && overrideCode === 0;
console.log(ok ? '\nGenerated tests PASSED' : '\nGenerated tests FAILED');
process.exitCode = ok ? 0 : 1;
