import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateTest } from '../extension/codegen.js';
const shown = async (tab) => {
  await tab.locator('#code', { hasText: "import { test" }).waitFor({ state: 'attached', timeout: 10000 });
  return tab.locator('#code').textContent();
};

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const nonce = `${process.pid}-${Date.now().toString(36)}`;
const screenshotName = `options-screenshot-${nonce}`;
const customName = `options-custom-${nonce}`;
const generatedDir = path.join(here, 'generated');
const screenshotSpec = path.join(generatedDir, `${screenshotName}.spec.ts`);
const customSpec = path.join(generatedDir, `${customName}.spec.ts`);
const screenshotSnapshots = path.join(generatedDir, `${screenshotName}.spec.ts-snapshots`);
const customSnapshots = path.join(generatedDir, `${customName}.spec.ts-snapshots`);
let changed = false;
const pages = {
  '/shot.html': `<title>Screenshot fixture</title><main><h1>Screenshot baseline</h1></main>`,
  '/people.html': `<title>People</title><label>Name <input id="name"></label><button id="add" onclick="const input=document.getElementById('name');const li=document.createElement('li');li.dataset.qa='person';li.textContent=input.value;document.getElementById('people').append(li);input.value=''">Add</button><ul id="people"><li>Existing person</li></ul>`,
};
const server = createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  let body = pages[pathname];
  if (pathname === '/shot.html' && changed) body = body.replace('<h1>', '<h1 style="background:red">');
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? 'Not found');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const launch = () => chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});
const checks = {};
let context;

async function play(specPath, update = false) {
  return new Promise((resolve) => {
    const args = [path.join(here, 'node_modules/@playwright/test/cli.js'), 'test', '--config=playwright.config.mjs', '--reporter=line', path.basename(specPath)];
    if (update) args.push('--update-snapshots=missing');
    const child = spawn(process.execPath, args, { cwd: here });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', (error) => resolve({ code: 1, output: error.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

try {
  await mkdir(generatedDir, { recursive: true });
  context = await launch();
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const page = await context.newPage();
  const ctl = await context.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const send = (message) => ctl.evaluate((m) => chrome.runtime.sendMessage(m), message);
  const tabId = async (url) => ctl.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, url);
  const steps = async () => (await ctl.evaluate(() => chrome.storage.session.get('steps'))).steps ?? [];
  const stop = async () => { await send({ type: 'stop' }); };
  const pause = () => page.waitForTimeout(250);

  await page.goto(`${base}/shot.html`);
  let id = await tabId(`${base}/shot.html`);
  await send({ type: 'start', tabId: id });
  await page.click('h1', { modifiers: ['Alt', 'Shift'] }); await pause();
  await page.keyboard.type('matches screenshot'); await page.keyboard.press('Enter'); await pause();
  await stop();
  const shotSteps = await steps();
  const shotCode = generateTest(shotSteps, { startUrl: `${base}/shot.html` });
  checks['picker records a screenshot assertion'] = shotSteps.some((step) => step.action === 'assertScreenshot') && shotCode.includes('toHaveScreenshot(');
  await writeFile(screenshotSpec, shotCode);
  const baseline = await play(screenshotSpec, true);
  const matched = await play(screenshotSpec);
  changed = true;
  const difference = await play(screenshotSpec);
  checks['screenshot baseline is written on first run'] = baseline.code === 0 && /1 passed/.test(baseline.output);
  checks['screenshot passes against its baseline'] = matched.code === 0 && /1 passed/.test(matched.output);
  checks['changed screenshot fails with an image difference'] = difference.code !== 0 && /1 failed/.test(difference.output) && /pixels .*different/.test(difference.output);

  changed = false;
  await page.goto(`${base}/people.html`);
  id = await tabId(`${base}/people.html`);
  await ctl.evaluate(async () => {
    const { options = {} } = await chrome.storage.local.get('options');
    await chrome.storage.local.set({ options: { ...options, testIdAttributes: 'data-qa', dynamic: true, uniqueText: true } });
  });
  await ctl.reload();
  await send({ type: 'start', tabId: id });
  await page.getByLabel('Name').fill('Ada Lovelace'); await pause();
  await page.getByRole('button', { name: 'Add' }).click(); await pause();
  await page.locator('li[data-qa="person"]').last().click({ modifiers: ['Alt'] }); await pause();
  await sw.evaluate(() => {
    const send = chrome.tabs.sendMessage.bind(chrome.tabs);
    chrome.tabs.sendMessage = (tab, message, ...rest) => {
      if (message.type === 'show-result') globalThis.__panelCode = message.code;
      return send(tab, message, ...rest);
    };
  });
  await send({ type: 'page-toggle' });
  const customSteps = await steps();
  const honoursOptions = (code) =>
    code.includes("testIdAttribute: 'data-qa'") && code.includes('getByTestId(') && code.includes('data.name') && code.includes('runId');
  const customCode = await shown(ctl);
  checks['popup code uses the custom test ID and unique text'] = honoursOptions(customCode);
  checks['in-page result panel code uses the custom test ID and unique text'] = honoursOptions(await sw.evaluate(() => globalThis.__panelCode ?? ''));
  const editor = await context.newPage();
  await editor.goto(`chrome-extension://${extId}/editor.html`);
  checks['editor code uses the custom test ID and unique text'] = honoursOptions(await shown(editor));
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extId}/dashboard.html`);
  await dashboard.getByRole('button', { name: 'Show code' }).first().click();
  const saved = dashboard.locator('.code pre').first();
  await saved.waitFor();
  checks['dashboard code uses the custom test ID and unique text'] = honoursOptions(await saved.textContent());
  await dashboard.close();
  await editor.close();
  checks['recorded list assertion uses the custom test ID'] = customSteps.some((step) => step.action === 'assertText' && step.locator?.includes('getByTestId('));
  await writeFile(customSpec, customCode);
  const customRun = await play(customSpec);
  checks['custom test ID and unique text test passes in Playwright'] = customRun.code === 0 && /1 passed/.test(customRun.output);
} catch (error) {
  checks[`did not finish: ${String(error.message).split('\n')[0]}`] = false;
} finally {
  await context?.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
  for (const artifact of [screenshotSpec, customSpec, screenshotSnapshots, customSnapshots]) await rm(artifact, { recursive: true, force: true });
}

console.log('=== option checks ===');
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(Object.values(checks).length && Object.values(checks).every(Boolean) ? 0 : 1);
