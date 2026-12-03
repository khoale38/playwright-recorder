import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateTest, primaryTestIdAttribute } from '../extension/codegen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../extension');
const authDir = path.join(here, '.auth');
export const stateFile = path.join(authDir, 'state.json');
export const tenantDir = path.join(here, 'tenant');

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recorded-flow';

export function launchWithExtension({ headless = false, profileDir = path.join(authDir, 'profile') } = {}) {
  return chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless,
    viewport: null,
    args: [
      `--disable-extensions-except=${extPath}`,
      `--load-extension=${extPath}`,
      ...(process.env.CDP_PORT ? [`--remote-debugging-port=${process.env.CDP_PORT}`] : []),
    ],
  });
}

async function extensionWorker(context) {
  const existing = context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'));
  return existing ?? context.waitForEvent('serviceworker', { timeout: 5000 });
}

async function readVideoBase64(sw) {
  return sw.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('pw-recorder', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('videos');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const blob = await new Promise((resolve, reject) => {
      const req = db.transaction('videos').objectStore('videos').get('latest');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  });
}

export async function exportRecording(context, outDir = tenantDir) {
  const sw = await extensionWorker(context);
  const { rec, steps, options = {} } = await sw.evaluate(async () => ({
    ...(await chrome.storage.session.get(['rec', 'steps'])),
    ...(await chrome.storage.local.get('options')),
  }));
  if (!steps?.length) return null;

  const testName = options.testName ?? 'recorded flow';
  const base = path.join(outDir, slug(testName));
  await mkdir(outDir, { recursive: true });

  const spec = `${base}.spec.ts`;
  await writeFile(
    spec,
    generateTest(steps, {
      testName,
      viewport: rec?.viewport,
      startUrl: rec?.startUrl,
      dynamic: options.dynamic ?? true,
      uniqueText: !!options.uniqueText,
      testIdAttribute: primaryTestIdAttribute(options.testIdAttributes),
    }),
  );
  await writeFile(`${base}.steps.json`, JSON.stringify(steps, null, 2));

  let video = null;
  const b64 = rec?.video ? await readVideoBase64(sw) : null;
  if (b64) {
    video = `${base}.webm`;
    await writeFile(video, Buffer.from(b64, 'base64'));
  }
  return { spec, video, steps: steps.length };
}

async function main() {
  const url = process.argv[2];
  if (!url) {
    console.error('Usage: npm run record -- <tenant-url>');
    process.exit(1);
  }

  const context = await launchWithExtension();
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(url);

  console.log(`
Chromium is open with the Playwright Recorder extension loaded.
  1. Sign in to the tenant in that window.
  2. Click the puzzle icon → Playwright Recorder → Start recording.
  3. Run your flow, then open the popup and click Stop.
The spec (and video) are saved to e2e/tenant/ automatically. Close the window when done.
`);

  let busy = false;
  let lastStoppedAt = null;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await context.storageState({ path: stateFile });
      const sw = await extensionWorker(context);
      const rec = await sw.evaluate(async () => (await chrome.storage.session.get('rec')).rec);
      const settled = rec && !rec.recording && rec.stoppedAt && Date.now() - rec.stoppedAt > 2000;
      if (settled && rec.stoppedAt !== lastStoppedAt) {
        lastStoppedAt = rec.stoppedAt;
        const result = await exportRecording(context);
        if (result) {
          console.log(`Saved ${result.steps} steps → ${path.relative(process.cwd(), result.spec)}`);
          if (result.video) console.log(`Saved video → ${path.relative(process.cwd(), result.video)}`);
        }
      }
    } catch {
      // The extension worker can be briefly unavailable while Chrome restarts it; retry on the next tick.
    } finally {
      busy = false;
    }
  }, 1500);

  context.on('close', () => {
    clearInterval(timer);
    console.log(`Session saved to ${path.relative(process.cwd(), stateFile)}. Replay with: npm run replay`);
    process.exit(0);
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
