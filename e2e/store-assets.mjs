// Draws the icons and the store screenshots from the real extension and the demo pages.
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const out = path.resolve(here, '../docs/store');
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect x="16" y="16" width="96" height="96" rx="22" fill="#202a3a"/>
  <path d="M34 50V34h16M78 34h16v16M94 78v16H78M50 94H34V78" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="64" cy="64" r="17" fill="#ff5247"/>
</svg>`;

const server = createServer(async (req, res) => {
  const name = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  try {
    const body = await readFile(path.join(here, 'demo', path.basename(name)));
    res.writeHead(200, { 'content-type': 'text/html' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(3000, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:3000/';

const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});
try {
  const page = await context.newPage();
  for (const size of [16, 48, 128]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${icon}`);
    await page.screenshot({ path: path.join(extPath, `icons/icon${size}.png`), omitBackground: true });
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  const sw = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const id = new URL(sw.url()).host;
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await page.goto(base);
  const tabId = await popup.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, base);
  await popup.evaluate((t) => chrome.runtime.sendMessage({ type: 'start', tabId: t }), tabId);
  const pause = () => page.waitForTimeout(350);
  await pause();
  const fields = page.locator('input[type=text], input:not([type])');
  await fields.first().pressSequentially('Replace air filter');
  await pause();
  await page.getByRole('button').first().click();
  await pause();
  await page.getByRole('heading').first().click({ modifiers: ['Alt', 'Shift'] });
  await pause();
  await page.screenshot({ path: path.join(out, 'screenshot-1-assertions.png') });
  await page.keyboard.press('Enter');
  await pause();
  await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'stop' }));
  for (const [name, file] of [['editor', 'screenshot-2-editor.png'], ['dashboard', 'screenshot-3-dashboard.png']]) {
    const tab = await context.newPage();
    await tab.goto(`chrome-extension://${id}/${name}.html`);
    if (name === 'dashboard') await tab.getByRole('button', { name: 'Show code' }).first().click();
    await tab.waitForTimeout(500);
    await tab.screenshot({ path: path.join(out, file) });
    await tab.close();
  }
} finally {
  await context.close();
  server.close();
}
