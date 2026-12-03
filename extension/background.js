import { appendStep, generateTest, primaryTestIdAttribute } from './codegen.js';

const DEFAULT_OPTIONS = { video: true, hover: true, testName: 'recorded flow' };

let queue = Promise.resolve();
function mutateSteps(fn) {
  queue = queue
    .then(async () => {
      const { steps = [] } = await chrome.storage.session.get('steps');
      await chrome.storage.session.set({ steps: fn(steps) });
    })
    .catch((err) => console.error('[pw-recorder] step update failed', err));
  return queue;
}

async function getRec() {
  const { rec } = await chrome.storage.session.get('rec');
  return rec ?? { recording: false };
}

async function getOptions() {
  const [{ options }, commands] = await Promise.all([chrome.storage.local.get('options'), chrome.commands.getAll()]);
  const shortcuts = Object.fromEntries(commands.map((c) => [c.name, c.shortcut]));
  return { ...DEFAULT_OPTIONS, ...options, shortcuts };
}

const CONTENT_SCRIPTS = ['vendor/playwright-injected.js', 'content.js'];
const WATCHED_FILES = [
  'manifest.json', 'background.js', 'codegen.js', 'content.js', 'offscreen.html', 'offscreen.js',
  'popup.html', 'popup.css', 'popup.js', 'videoStore.js', 'vendor/playwright-injected.js',
];
const isUnpacked = !('update_url' in chrome.runtime.getManifest());

async function sourceFingerprint() {
  const texts = await Promise.all(
    WATCHED_FILES.map((file) =>
      fetch(chrome.runtime.getURL(file), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => ''),
    ),
  );
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texts.join('\0')));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let checkingSources = false;
async function reloadIfSourcesChanged() {
  if (checkingSources) return;
  checkingSources = true;
  try {
    const fingerprint = await sourceFingerprint();
    const { sourceFingerprint: baseline } = await chrome.storage.session.get('sourceFingerprint');
    if (!baseline) await chrome.storage.session.set({ sourceFingerprint: fingerprint });
    else if (fingerprint !== baseline && !(await getRec()).recording) chrome.runtime.reload();
  } finally {
    checkingSources = false;
  }
}

if (isUnpacked) {
  chrome.alarms.create('auto-reload', { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((alarm) => alarm.name === 'auto-reload' && reloadIfSourcesChanged().catch(() => {}));
  setInterval(() => reloadIfSourcesChanged().catch(() => {}), 1500);
  reloadIfSourcesChanged().catch(() => {});
}

chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] });
  for (const tab of tabs) {
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: CONTENT_SCRIPTS }).catch(() => {});
  }
});

async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: CONTENT_SCRIPTS });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_SCRIPTS });
  }
}

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Record the captured tab to a WebM video',
  });
}

async function closeOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) await chrome.offscreen.closeDocument();
}

async function startRecording({ tabId, streamId }) {
  const current = await getRec();
  if (current.recording) throw new Error('Already recording');

  const tab = await chrome.tabs.get(tabId);
  if (!/^(https?|file):/.test(tab.url ?? '')) {
    throw new Error(`Cannot record on this page (${tab.url}). Open an http(s) page first.`);
  }

  await ensureContentScript(tabId);
  const options = await getOptions();
  const { viewport } = await chrome.tabs.sendMessage(tabId, { type: 'get-viewport' }, { frameId: 0 });

  await chrome.storage.session.set({
    rec: { recording: true, tabId, startUrl: tab.url, viewport, startedAt: Date.now(), video: !!streamId },
    steps: [{ action: 'goto', url: tab.url, t: Date.now() }],
    pointerFrameId: 0,
  });

  if (streamId) {
    await ensureOffscreen();
    const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start-video', streamId });
    if (!res?.ok) throw new Error(res?.error ?? 'Could not start video capture');
  }

  await chrome.tabs.sendMessage(tabId, { type: 'recording', on: true, options });
  await chrome.action.setBadgeBackgroundColor({ color: '#d93025' });
  await chrome.action.setBadgeText({ text: 'REC' });
}

async function showResultInPage(tabId) {
  const [{ steps = [], rec }, options] = await Promise.all([chrome.storage.session.get(['steps', 'rec']), getOptions()]);
  if (!steps.length) return;
  const code = generateTest(steps, {
    testName: options.testName,
    viewport: rec?.viewport,
    startUrl: rec?.startUrl,
    dynamic: options.dynamic ?? true,
    uniqueText: !!options.uniqueText,
    testIdAttribute: primaryTestIdAttribute(options.testIdAttributes),
  });
  await chrome.tabs.sendMessage(tabId, { type: 'show-result', code, stepCount: steps.length, testName: options.testName }, { frameId: 0 }).catch(() => {});
}

async function stopRecording({ showResult = false } = {}) {
  const rec = await getRec();
  if (!rec.recording) return { ok: true };

  await chrome.storage.session.set({ rec: { ...rec, recording: false, stoppedAt: Date.now() } });
  await chrome.action.setBadgeText({ text: '' });
  chrome.tabs.sendMessage(rec.tabId, { type: 'recording', on: false }).catch(() => {});

  let videoSize = 0;
  if (rec.video) {
    try {
      const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop-video' });
      videoSize = res?.size ?? 0;
    } finally {
      await closeOffscreen();
    }
  }
  await queue;
  if (showResult) await showResultInPage(rec.tabId);
  return { ok: true, videoSize };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen') return false;

  const handle = async () => {
    switch (msg.type) {
      case 'start':
        await startRecording(msg);
        return { ok: true };
      case 'stop':
        return stopRecording();
      case 'page-toggle': {
        if (sender.frameId !== 0 || !sender.tab?.id) return { ok: false };
        const rec = await getRec();
        if (rec.recording) return stopRecording({ showResult: true });
        await startRecording({ tabId: sender.tab.id });
        return { ok: true };
      }
      case 'clear':
        await chrome.storage.session.remove(['steps', 'rec']);
        return { ok: true };
      case 'hello': {
        const rec = await getRec();
        const recording = rec.recording && sender.tab?.id === rec.tabId;
        return { recording, options: recording ? await getOptions() : null };
      }
      case 'pointer-frame': {
        const rec = await getRec();
        if (!rec.recording || sender.tab?.id !== rec.tabId) return { ok: false };
        const { pointerFrameId = 0 } = await chrome.storage.session.get('pointerFrameId');
        if (pointerFrameId !== sender.frameId) {
          chrome.tabs.sendMessage(rec.tabId, { type: 'pointer-left' }, { frameId: pointerFrameId }).catch(() => {});
          await chrome.storage.session.set({ pointerFrameId: sender.frameId });
        }
        return { ok: true };
      }
      case 'step': {
        const rec = await getRec();
        if (!rec.recording || sender.tab?.id !== rec.tabId) return { ok: false };
        await mutateSteps((steps) => appendStep(steps, { ...msg.step, t: Date.now() }));
        return { ok: true };
      }
      default:
        return { ok: false, error: `Unknown message ${msg.type}` };
    }
  };

  handle()
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err.message }));
  return true;
});

chrome.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  const rec = await getRec();
  if (!rec.recording || details.tabId !== rec.tabId) return;

  const typed =
    ['typed', 'auto_bookmark', 'generated', 'keyword'].includes(details.transitionType) ||
    details.transitionQualifiers.includes('from_address_bar') ||
    details.transitionQualifiers.includes('forward_back');

  if (details.transitionType === 'reload') {
    await mutateSteps((steps) => appendStep(steps, { action: 'reload', t: Date.now() }));
  } else if (typed) {
    await mutateSteps((steps) => appendStep(steps, { action: 'goto', url: details.url, t: Date.now() }));
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const rec = await getRec();
  if (rec.recording && rec.tabId === tabId) await stopRecording();
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  const rec = await getRec();
  const assertKinds = { 'assert-visible': 'visible', 'assert-hidden': 'hidden', 'assert-menu': 'menu' };
  if (assertKinds[command]) {
    if (!rec.recording) return;
    const kind = assertKinds[command];
    const { pointerFrameId = 0 } = await chrome.storage.session.get('pointerFrameId');
    chrome.tabs.sendMessage(rec.tabId, { type: 'assert', kind }, { frameId: pointerFrameId }).catch(() => {});
    return;
  }
  if (command !== 'toggle-recording') return;
  try {
    if (rec.recording) await stopRecording({ showResult: true });
    else if (tab?.id) await startRecording({ tabId: tab.id });
  } catch (err) {
    console.warn('[pw-recorder]', err.message);
  }
});
