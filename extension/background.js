import { appendStep, generateTest, primaryTestIdAttribute, stepCodes } from './codegen.js';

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

let historyQueue = Promise.resolve();
function mutateHistory(fn) {
  historyQueue = historyQueue
    .then(async () => {
      const { history = [] } = await chrome.storage.local.get('history');
      await chrome.storage.local.set({ history: fn(history) });
    })
    .catch((err) => console.error('[pw-recorder] history update failed', err));
  return historyQueue;
}

async function saveToHistory(rec, videoSize) {
  const [{ steps = [] }, options] = await Promise.all([chrome.storage.session.get('steps'), getOptions()]);
  if (steps.length < 2 && !videoSize) return;
  const entry = {
    id: rec.id,
    name: options.testName,
    startUrl: rec.startUrl,
    startedAt: rec.startedAt,
    stoppedAt: Date.now(),
    steps,
    codegen: {
      dynamic: options.dynamic ?? true,
      uniqueText: !!options.uniqueText,
      testIdAttribute: primaryTestIdAttribute(options.testIdAttributes),
    },
    videoSize,
  };
  await mutateHistory((history) => [entry, ...history.filter((h) => h.id !== entry.id)]);
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'session' || !changes.steps?.newValue) return;
  const rec = await getRec();
  if (rec.recording || !rec.id) return;
  await mutateHistory((history) => history.map((h) => (h.id === rec.id ? { ...h, steps: changes.steps.newValue } : h)));
});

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
  'popup.html', 'popup.css', 'popup.js', 'editor.html', 'editor.css', 'editor.js', 'videoStore.js',
  'dashboard.html', 'dashboard.css', 'dashboard.js',
  'vendor/playwright-injected.js',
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
let lastActivity = Date.now();
let replayRunning = false;
const RELOAD_IDLE_MS = 3000;

async function reloadIfSourcesChanged() {
  if (checkingSources) return;
  checkingSources = true;
  try {
    const fingerprint = await sourceFingerprint();
    const { sourceFingerprint: baseline } = await chrome.storage.session.get('sourceFingerprint');
    if (!baseline) await chrome.storage.session.set({ sourceFingerprint: fingerprint });
    else if (fingerprint !== baseline && Date.now() - lastActivity > RELOAD_IDLE_MS && !replayRunning && !(await getRec()).recording) {
      chrome.runtime.reload();
    }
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cdp = (tabId, method, params) => chrome.debugger.sendCommand({ tabId }, method, params);
const MODIFIER_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const KEYS = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' }, Escape: { code: 'Escape', keyCode: 27 }, Tab: { code: 'Tab', keyCode: 9 },
  Backspace: { code: 'Backspace', keyCode: 8 }, Delete: { code: 'Delete', keyCode: 46 }, Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 }, ArrowDown: { code: 'ArrowDown', keyCode: 40 }, ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 }, Home: { code: 'Home', keyCode: 36 }, End: { code: 'End', keyCode: 35 },
  PageUp: { code: 'PageUp', keyCode: 33 }, PageDown: { code: 'PageDown', keyCode: 34 },
};

async function pressKey(tabId, combo) {
  const parts = combo.split('+');
  const name = parts.pop();
  const modifiers = parts.reduce((bits, m) => bits | (MODIFIER_BITS[m] ?? 0), 0);
  const def = KEYS[name] ?? {
    key: name, code: /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : /^\d$/.test(name) ? `Digit${name}` : name,
    keyCode: name.toUpperCase().charCodeAt(0), text: name,
  };
  const text = modifiers & (MODIFIER_BITS.Control | MODIFIER_BITS.Meta) ? undefined : def.text;
  const base = { key: def.key ?? name, code: def.code, windowsVirtualKeyCode: def.keyCode, modifiers };
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...base });
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

async function mouseClick(tabId, { x, y }, { button = 'left', clickCount = 1, modifiers = 0 } = {}) {
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
  for (let n = 1; n <= clickCount; n++) {
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: n, modifiers });
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: n, modifiers });
  }
}

async function waitForPage(tabId, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') {
      try {
        await chrome.tabs.sendMessage(tabId, { type: 'ping' }, { frameId: 0 });
        await chrome.tabs.sendMessage(tabId, { type: 'replay-mode', on: true }).catch(() => {});
        return;
      } catch {}
    }
    await sleep(150);
  }
  throw new Error('page did not finish loading');
}

async function settle(tabId) {
  await sleep(300);
  await waitForPage(tabId);
}

async function pageOp(tabId, step, op) {
  const res = await chrome.tabs.sendMessage(tabId, { type: 'replay-op', step, op }, { frameId: 0 });
  if (!res?.ok) throw new Error(res?.error ?? 'page did not respond');
  return res.result ?? {};
}

async function runReplayStep(tabId, step, mode) {
  const real = mode === 'cdp';
  const modifiers = (step.modifiers ?? []).reduce((bits, m) => bits | (MODIFIER_BITS[m] ?? 0), 0);
  switch (step.action) {
    case 'goto':
      await chrome.tabs.update(tabId, { url: step.url });
      await settle(tabId);
      return {};
    case 'reload':
      await chrome.tabs.reload(tabId);
      await settle(tabId);
      return {};
    case 'click':
    case 'dblclick':
    case 'hover': {
      if (!real) {
        await pageOp(tabId, step, { kind: 'synthetic' });
      } else {
        const { point } = await pageOp(tabId, step, { kind: 'point' });
        if (step.action === 'hover') await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
        else await mouseClick(tabId, point, { button: step.button ?? 'left', clickCount: step.action === 'dblclick' ? 2 : 1, modifiers });
      }
      await settle(tabId);
      return {};
    }
    case 'fill':
      if (step.sensitive) return { skipped: 'password comes from E2E_PASSWORD in the generated test' };
      if (!real) {
        await pageOp(tabId, step, { kind: 'syntheticFill' });
      } else {
        await pageOp(tabId, step, { kind: 'focusSelect' });
        if (step.value) await cdp(tabId, 'Input.insertText', { text: step.value });
        else await pressKey(tabId, 'Delete');
      }
      await settle(tabId);
      return {};
    case 'press':
      if (!real) return { skipped: 'key presses need the debugger (another debugger is attached)' };
      if (step.selector) await pageOp(tabId, step, { kind: 'focus' });
      await pressKey(tabId, step.key);
      await settle(tabId);
      return {};
    case 'check':
    case 'uncheck': {
      const want = step.action === 'check';
      const { checked } = await pageOp(tabId, step, { kind: 'checked' });
      if (checked !== want) {
        if (real) await mouseClick(tabId, (await pageOp(tabId, step, { kind: 'point' })).point);
        else await pageOp(tabId, step, { kind: 'synthetic' });
      }
      const after = await pageOp(tabId, step, { kind: 'checked' });
      if (after.checked !== want) throw new Error(`clicking did not ${step.action} the element`);
      await settle(tabId);
      return {};
    }
    case 'select':
      await pageOp(tabId, step, { kind: 'select' });
      await settle(tabId);
      return {};
    case 'drag': {
      if (!real) return { skipped: 'drag and drop needs the debugger' };
      const from = (await pageOp(tabId, step, { kind: 'point' })).point;
      const to = (await pageOp(tabId, step, { kind: 'point', useTarget: true })).point;
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...from });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 10; i++) {
        await cdp(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10, button: 'left', buttons: 1,
        });
      }
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', clickCount: 1 });
      await settle(tabId);
      return {};
    }
    case 'upload':
      return { skipped: 'file uploads need real fixture files' };
    case 'assertScreenshot':
      return { skipped: 'screenshots are compared by Playwright only' };
    case 'assertValue':
      if (step.sensitive) return { skipped: 'password comes from E2E_PASSWORD in the generated test' };
      await pageOp(tabId, step, { kind: 'expect' });
      return {};
    default:
      if (!step.action.startsWith('assert')) throw new Error(`replay does not support ${step.action}`);
      await pageOp(tabId, step, { kind: 'expect' });
      return {};
  }
}

async function publishReplay(tabId, state) {
  await chrome.storage.session.set({ replay: { ...state, tabId } });
  await chrome.tabs.sendMessage(tabId, { type: 'replay-progress', ...state }, { frameId: 0 }).catch(() => {});
}

async function startReplay(tabId, { from = 0 } = {}) {
  if (replayRunning) throw new Error('A replay is already running');
  if ((await getRec()).recording) throw new Error('Stop recording before replaying');
  const { steps = [] } = await chrome.storage.session.get('steps');
  if (!steps.length) throw new Error('Nothing recorded yet');

  replayRunning = true;
  const labels = stepCodes(steps);
  const results = steps.map((_, index) => ({
    index,
    label: labels[index],
    status: index < from ? 'skipped' : 'pending',
    note: index < from ? 'before the replay start point' : undefined,
  }));
  let mode = 'cdp';
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch {
    mode = 'synthetic';
  }
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'replay-mode', on: true }).catch(() => {});
    for (const result of results.slice(from)) {
      result.status = 'running';
      await publishReplay(tabId, { running: true, mode, results });
      const started = Date.now();
      try {
        const outcome = await runReplayStep(tabId, steps[result.index], mode);
        result.status = outcome.skipped ? 'skipped' : 'passed';
        result.note = outcome.skipped;
      } catch (err) {
        result.status = 'failed';
        result.note = err.message;
      }
      result.ms = Date.now() - started;
      if (result.status === 'failed') break;
    }
  } finally {
    replayRunning = false;
    if (mode === 'cdp') await chrome.debugger.detach({ tabId }).catch(() => {});
    await chrome.tabs.sendMessage(tabId, { type: 'replay-mode', on: false }).catch(() => {});
    await publishReplay(tabId, { running: false, mode, results });
  }
  return { ok: true, results };
}

async function startRecording({ tabId, streamId }) {
  const current = await getRec();
  if (current.recording) throw new Error('Already recording');
  if (replayRunning) throw new Error('Wait for the replay to finish');

  const tab = await chrome.tabs.get(tabId);
  if (!/^(https?|file):/.test(tab.url ?? '')) {
    throw new Error(`Cannot record on this page (${tab.url}). Open an http(s) page first.`);
  }

  await ensureContentScript(tabId);
  const options = await getOptions();

  await chrome.storage.session.set({
    rec: { id: crypto.randomUUID(), recording: true, tabId, startUrl: tab.url, startedAt: Date.now(), video: !!streamId },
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
    startUrl: rec?.startUrl,
    dynamic: options.dynamic ?? true,
    uniqueText: !!options.uniqueText,
    testIdAttribute: primaryTestIdAttribute(options.testIdAttributes),
  });
  await chrome.tabs.sendMessage(tabId, {
      type: 'show-result',
      code,
      stepCount: steps.length,
      testName: options.testName,
      warnings: steps.filter((s) => s.health?.level === 'warn').length,
    }, { frameId: 0 }).catch(() => {});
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
      const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop-video', id: rec.id });
      videoSize = res?.size ?? 0;
    } finally {
      await closeOffscreen();
    }
  }
  await queue;
  await saveToHistory(rec, videoSize);
  if (showResult) await showResultInPage(rec.tabId);
  return { ok: true, videoSize };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  lastActivity = Date.now();
  if (msg.target === 'offscreen') return false;

  const handle = async () => {
    switch (msg.type) {
      case 'start':
        await startRecording(msg);
        return { ok: true };
      case 'stop':
        return stopRecording();
      case 'replay-start': {
        const tabId = msg.tabId ?? sender.tab?.id;
        if (!tabId) return { ok: false, error: 'No tab to replay in' };
        if (replayRunning) return { ok: false, error: 'A replay is already running' };
        startReplay(tabId, { from: msg.from ?? 0 }).catch((err) => console.warn('[pw-recorder] replay failed', err));
        return { ok: true };
      }
      case 'open-editor': {
        const url = chrome.runtime.getURL('editor.html');
        const [existing] = await chrome.tabs.query({ url });
        if (existing) await chrome.tabs.update(existing.id, { active: true });
        else await chrome.tabs.create({ url });
        return { ok: true };
      }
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
      case 'recheck-count': {
        const { steps = [] } = await chrome.storage.session.get('steps');
        return { count: typedFields(steps).length };
      }
      case 'recheck': {
        const rec = await getRec();
        if (!rec.recording) return { ok: false };
        return { ok: true, ...(await recheckInputs(rec.tabId)) };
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

function typedFields(steps) {
  const fields = new Map();
  for (const s of steps) {
    if (!['fill', 'select', 'check', 'uncheck'].includes(s.action) || !s.selector || s.sensitive) continue;
    if (s.action === 'select' && Array.isArray(s.value)) continue;
    const frameSelectors = s.frameSelectors ?? [];
    fields.set(JSON.stringify([frameSelectors, s.selector]), {
      action: s.action, locator: s.locator, selector: s.selector, frameSelectors, value: s.value, label: s.field?.label,
    });
  }
  return [...fields.values()];
}

async function recheckInputs(tabId) {
  const { steps = [] } = await chrome.storage.session.get('steps');
  const fields = typedFields(steps);
  const frames = fields.length ? (await chrome.webNavigation.getAllFrames({ tabId })) ?? [] : [];
  const replies = await Promise.all(frames.map((f) =>
    chrome.tabs.sendMessage(tabId, { type: 'recheck', fields }, { frameId: f.frameId }).catch(() => null),
  ));
  const results = replies.flatMap((r) => r?.results ?? []);
  await chrome.tabs.sendMessage(tabId, { type: 'recheck-summary', total: fields.length, results }, { frameId: 0 }).catch(() => {});
  return { total: fields.length, results };
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  lastActivity = Date.now();
  const rec = await getRec();
  const assertKinds = { 'assert-visible': 'visible', 'assert-hidden': 'hidden', 'assert-menu': 'menu' };
  if (assertKinds[command]) {
    if (!rec.recording) return;
    const kind = assertKinds[command];
    const { pointerFrameId = 0 } = await chrome.storage.session.get('pointerFrameId');
    chrome.tabs.sendMessage(rec.tabId, { type: 'assert', kind }, { frameId: pointerFrameId }).catch(() => {});
    return;
  }
  if (command === 'recheck-inputs') {
    if (rec.recording) await recheckInputs(rec.tabId);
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
