import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachFiles } from '../extension/codegen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const spec = path.join(here, 'generated', `upload-${process.pid}.spec.ts`);
// The page empties the input straight away, as many upload widgets do.
const html = `<title>Upload</title>
  <label>Photo <input type="file" id="one"></label><p id="oneOut">none</p>
  <label>Papers <input type="file" id="many" multiple></label><p id="manyOut">none</p>
  <script>
    for (const id of ['one', 'many']) document.getElementById(id).addEventListener('change', async (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      const parts = await Promise.all(files.map(async (f) =>
        f.name + ' ' + f.type + ' ' + [...new Uint8Array(await f.arrayBuffer())].reduce((a, b) => (a * 31 + b) % 100003, f.size)));
      document.getElementById(id + 'Out').textContent = parts.join(', ');
    });
  </script>`;
const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const file = (name, mimeType, buffer) => ({ name, mimeType, buffer });
const photo = file("it's a photo.png", 'image/png', Buffer.from(Array.from({ length: 4000 }, (_, i) => i % 256)));
const papers = [file('notes.txt', 'text/plain', Buffer.from('héllo')), file('data.bin', 'application/octet-stream', Buffer.from([0, 255, 10]))];

// Only files from disk give the trusted change event a person's choice gives.
const disk = await mkdtemp(path.join(tmpdir(), 'pw-upload-'));
const onDisk = async (...files) => Promise.all(files.map(async (f) => {
  await writeFile(path.join(disk, f.name), f.buffer);
  return path.join(disk, f.name);
}));

const play = () => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(here, 'node_modules/@playwright/test/cli.js'), 'test', '--config=playwright.config.mjs', '--reporter=line', path.basename(spec)], { cwd: here });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  child.on('close', (code) => resolve({ code, output }));
});

const checks = {};
let context;
try {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
  });
  const sw = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await page.goto(base);
  const tabId = await popup.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, base);
  const send = (message) => popup.evaluate((m) => chrome.runtime.sendMessage(m), message);
  const steps = async () => (await popup.evaluate(() => chrome.storage.session.get('steps'))).steps ?? [];
  const uploads = async () => (await steps()).filter((s) => s.action === 'upload');
  const record = async (actions) => {
    await page.goto(base);
    const started = await send({ type: 'start', tabId });
    if (!started?.ok) throw new Error(started?.error);
    await page.waitForTimeout(300);
    await actions();
    await page.waitForTimeout(500);
    await send({ type: 'stop' });
    await popup.reload();
  };
  const code = () => popup.locator('#code').textContent();

  await record(async () => {
    await page.locator('#one').setInputFiles(await onDisk(photo));
    await page.locator('#oneOut', { hasText: 'photo.png' }).click({ modifiers: ['Alt'] });
    await page.locator('#many').setInputFiles(await onDisk(...papers));
    await page.locator('#manyOut', { hasText: 'data.bin' }).click({ modifiers: ['Alt'] });
  });
  const recorded = await code();
  checks['the test carries the file contents and needs no editing'] =
    recorded.includes('Buffer.from(') && !recorded.includes('TODO') && (await uploads()).length === 2;
  await mkdir(path.dirname(spec), { recursive: true });
  await writeFile(spec, recorded);
  const run = await play();
  checks['the downloaded test passes in Playwright'] = run.code === 0 && /1 passed/.test(run.output);

  await page.goto(base);
  await send({ type: 'replay-start', tabId });
  let replay;
  for (let i = 0; i < 100 && replay?.running !== false; i++) {
    await page.waitForTimeout(300);
    ({ replay } = await popup.evaluate(() => chrome.storage.session.get('replay')));
  }
  checks['in-browser replay sets the files'] = replay.results.every((r) => r.status === 'passed') && replay.results.length > 3;
  checks['step labels do not carry file contents'] = replay.results.every((r) => r.label.length < 200);

  await record(async () => page.locator('#one').setInputFiles(await onDisk(file('big.bin', 'application/octet-stream', Buffer.alloc(1024 * 1024 + 1)))));
  checks['a file over 1 MB is named but not copied'] = !(await code()).includes('Buffer.from(') && (await code()).includes("['big.bin']); // TODO");

  await popup.locator('#optFiles').uncheck();
  await record(async () => page.locator('#one').setInputFiles(await onDisk(photo)));
  checks['unticking the option copies nothing'] =
    !JSON.stringify(await steps()).includes(photo.buffer.toString('base64')) && (await code()).includes('TODO');

  const sized = (bytes) => ({ data: Buffer.alloc(bytes).toString('base64') });
  let many = ['a', 'b', 'c'].map((uploadId) => ({ action: 'upload', uploadId, value: ['f'] }));
  many = attachFiles(many, 'a', [sized(4 * 1024 * 1024 - 1)]);
  many = attachFiles(many, 'b', [sized(2)]);
  many = attachFiles(many, 'c', [sized(1)]);
  checks['a recording holds at most 4 MB of files, to the byte'] = many.map((s) => !!s.files).join() === 'true,false,true';
} catch (err) {
  checks[`did not finish: ${err.message.split('\n')[0]}`] = false;
} finally {
  await context?.close();
  server.close();
  await rm(spec, { force: true });
  await rm(disk, { recursive: true, force: true });
}
console.log('=== upload checks ===');
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(Object.keys(checks).length && Object.values(checks).every(Boolean) ? 0 : 1);
