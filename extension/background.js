import { appendStep, attachFiles, generateTest, primaryTestIdAttribute, stepCodes } from './codegen.js';
import { cleanSteps } from './clean.js';

const DEFAULT_OPTIONS = { video: true, hover: true, testName: 'recorded flow', embedFiles: true };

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
      await chrome.storage.local.set({ history: await fn(history) });
    })
    .catch((err) => console.error('[pw-recorder] history update failed', err));
  return historyQueue;
}

function queueHistory(work) {
  const operation = historyQueue.then(work);
  historyQueue = operation.catch((err) => console.error('[pw-recorder] history update failed', err));
  return operation;
}

// Storage hands objects back with their keys sorted, so compare them in one order.
const canonical = (value) =>
  JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));

async function writeChecked(key, value) {
  await chrome.storage.local.set({ [key]: value });
  const stored = (await chrome.storage.local.get(key))[key];
  if (canonical(stored) !== canonical(value)) throw new Error('Could not verify the saved recordings');
}

let cleaning = null;
function cleanPasswords() {
  cleaning ??= removePasswords().finally(() => (cleaning = null));
  return cleaning;
}

async function removePasswords() {
  const busy = 'Stop recording or replay before removing saved passwords';
  if (starting || replayRunning) throw new Error(busy);
  // A stop still in progress has not saved its recording yet.
  await stopping?.catch(() => {});
  return queueHistory(async () => {
    if ((await getRec()).recording) throw new Error(busy);
    const [{ history = [] }, { steps = [] }] = await Promise.all([
      chrome.storage.local.get('history'), chrome.storage.session.get('steps'),
    ]);
    const results = history.map((entry) => {
      const result = cleanSteps(entry.steps ?? []);
      return { entry: result.removed ? { ...entry, steps: result.steps } : entry, removed: result.removed };
    });
    const current = cleanSteps(steps);
    const summary = {
      ok: true,
      removed: results.reduce((n, result) => n + result.removed, 0),
      recordings: results.filter((result) => result.removed).length,
      sessionRemoved: current.removed,
    };
    const temporaryKey = 'passwordCleanTemp';
    await chrome.storage.local.remove(temporaryKey);
    if (!summary.removed && !summary.sessionRemoved) return summary;
    const updated = results.map((result) => result.entry);
    let replaced;
    try {
      await writeChecked(temporaryKey, updated);
      await writeChecked('history', updated);
      // Read again: the step editor writes these directly and may have saved since.
      const { steps: latest = [] } = await chrome.storage.session.get('steps');
      const cleaned = cleanSteps(latest);
      summary.sessionRemoved = cleaned.removed;
      if (cleaned.removed) {
        replaced = latest;
        await chrome.storage.session.set({ steps: cleaned.steps });
      }
      // Tells an open step editor to drop undo states that may still hold a password.
      await chrome.storage.session.set({ passwordsCleanedAt: Date.now() });
      await chrome.storage.local.remove(temporaryKey);
      return summary;
    } catch (err) {
      await writeChecked('history', history).catch((e) => console.error('[pw-recorder] could not restore history', e));
      if (replaced) await chrome.storage.session.set({ steps: replaced }).catch(() => {});
      await chrome.storage.local.remove(temporaryKey).catch(() => {});
      throw err;
    }
  });
}

async function deleteRecording(id) {
  return queueHistory(async () => {
    const { history = [] } = await chrome.storage.local.get('history');
    await chrome.storage.local.set({ history: history.filter((entry) => entry.id !== id) });
    return { ok: true };
  });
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
      pinClock: !!options.pinClock,
    },
    videoSize,
  };
  await mutateHistory((history) => [entry, ...history.filter((h) => h.id !== entry.id)]);
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'session' || !changes.steps?.newValue) return;
  const duringCleanup = !!cleaning;
  const rec = await getRec();
  if (rec.recording || !rec.id) return;
  await mutateHistory(async (history) => {
    // A cleanup may have run while this waited, so prefer what the session holds now.
    const now = await chrome.storage.session.get(['rec', 'steps']);
    const steps = now.rec?.id === rec.id && now.steps ? now.steps : changes.steps.newValue;
    const safe = duringCleanup ? cleanSteps(steps).steps : steps;
    return history.map((h) => (h.id === rec.id ? { ...h, steps: safe } : h));
  });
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
const PAGE_SCRIPTS = ['page-hooks.js'];
const pageOf = (step) => step.page ?? 'page';
const aliasOf = (rec, tabId) => rec.pages?.[tabId] ?? (tabId === rec.tabId ? 'page' : null);
const WATCHED_FILES = [
  'manifest.json', 'background.js', 'clean.js', 'codegen.js', 'content.js', 'offscreen.html', 'offscreen.js',
  'popup.html', 'popup.css', 'popup.js', 'editor.html', 'editor.css', 'editor.js', 'videoStore.js',
  'dashboard.html', 'dashboard.css', 'dashboard.js',
  'vendor/playwright-injected.js', 'page-hooks.js',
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

if (isUnpacked && chrome.alarms) {
  chrome.alarms.create('auto-reload', { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((alarm) => alarm.name === 'auto-reload' && reloadIfSourcesChanged().catch(() => {}));
  setInterval(() => reloadIfSourcesChanged().catch(() => {}), 1500);
  reloadIfSourcesChanged().catch(() => {});
}

chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] });
  for (const tab of tabs) {
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: PAGE_SCRIPTS, world: 'MAIN' }).catch(() => {});
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: CONTENT_SCRIPTS }).catch(() => {});
  }
});

async function ensureContentScript(tabId) {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: PAGE_SCRIPTS, world: 'MAIN' }).catch(() => {});
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: CONTENT_SCRIPTS });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_SCRIPTS });
  }
}

const NOISE = /(analytics|telemetry|segment\.io|sentry|datadog|amplitude|mixpanel|hotjar|intercom|google|doubleclick|newrelic|nr-data|launchdarkly|fullstory|heapanalytics|bugsnag|logrocket|\/(log|logs|metrics|track|collect|beacon|events?|rum)(\/|$))/i;

function describeRequest(d) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(d.method)) return null;
  let url;
  try {
    url = new URL(d.url);
  } catch {
    return null;
  }
  if (NOISE.test(url.hostname + url.pathname)) return null;
  const info = { method: d.method, path: url.pathname };
  const raw = d.requestBody?.raw?.[0]?.bytes;
  if (!raw) return info;
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return info;
  }
  const ops = [].concat(body).filter((b) => typeof b?.query === 'string');
  if (!ops.length) return info;
  const mutations = ops.filter((b) => /^\s*mutation\b/.test(b.query));
  if (!mutations.length) return null;
  if (ops.length > 1) return info;
  const [m] = mutations;
  const named = m.query.match(/^\s*mutation\s+(\w+)/)?.[1];
  if (m.operationName) return { ...info, operation: m.operationName, opSource: 'operationName' };
  if (named) return { ...info, operation: named, opSource: 'query' };
  return { ...info, opSource: 'graphql' };
}

const TRIGGERS = new Set(['click', 'dblclick', 'press']);
const sameRequest = (a, b) => a.method === b.method && a.path === b.path && (a.operation ?? null) === (b.operation ?? null);

function attachResponse(steps, req, alias) {
  let j = steps.length - 1;
  while (j >= 0 && (pageOf(steps[j]) !== alias || steps[j].action.startsWith('assert') || steps[j].action === 'dialog')) j--;
  const step = steps[j];
  if (!step || !TRIGGERS.has(step.action) || req.t < step.t - 1000 || req.t > step.t + 4000) return steps;
  const responses = step.responses ?? [];
  if (responses.length >= 3 || responses.some((r) => sameRequest(r, req))) return steps;
  const { method, path, operation, opSource, status } = req;
  const saved = { method, path, status, ...(operation ? { operation } : {}), ...(opSource ? { opSource } : {}) };
  return steps.map((s, k) => (k === j ? { ...s, responses: [...responses, saved] } : s));
}

const pendingRequests = new Map();
let pendingStore = Promise.resolve();
// Chrome may stop this worker while a slow save is still running, so the request is also kept in session storage.
function storePending(change) {
  pendingStore = pendingStore
    .then(async () => {
      const { pendingRequests: stored = {} } = await chrome.storage.session.get('pendingRequests');
      change(stored);
      await chrome.storage.session.set({ pendingRequests: stored });
    })
    .catch((err) => console.error('[pw-recorder] pending request update failed', err));
  return pendingStore;
}
const requestWatchers = new Set();
const REQUEST_FILTER = { urls: ['<all_urls>'], types: ['xmlhttprequest'] };

chrome.webRequest.onBeforeRequest.addListener(async (d) => {
  if (d.tabId < 0) return;
  const info = describeRequest(d);
  if (!info) return;
  const req = { ...info, tabId: d.tabId, t: d.timeStamp };
  pendingRequests.set(d.requestId, req);
  const rec = await getRec();
  if (rec.recording && aliasOf(rec, d.tabId) && pendingRequests.has(d.requestId)) await storePending((stored) => (stored[d.requestId] = req));
}, REQUEST_FILTER, ['requestBody']);

async function requestFinished(d, status) {
  if (d.tabId < 0 || d.method === 'GET') return;
  const req = pendingRequests.get(d.requestId) ?? (await chrome.storage.session.get('pendingRequests')).pendingRequests?.[d.requestId];
  if (!req) return;
  pendingRequests.delete(d.requestId);
  req.status = status;
  for (const watcher of [...requestWatchers]) watcher(req);
  const rec = await getRec();
  const alias = rec.recording && aliasOf(rec, req.tabId);
  if (!alias) return;
  storePending((stored) => delete stored[d.requestId]);
  await mutateSteps((steps) => attachResponse(steps, req, alias));
}
chrome.webRequest.onCompleted.addListener((d) => requestFinished(d, d.statusCode), REQUEST_FILTER);
chrome.webRequest.onErrorOccurred.addListener((d) => requestFinished(d, 0), REQUEST_FILTER);

function watchResponses(tabId, expected, timeout = 15000) {
  const slots = expected.map((e) => ({ e, got: null }));
  return new Promise((resolve) => {
    const finish = () => {
      requestWatchers.delete(watcher);
      clearTimeout(timer);
      resolve(slots);
    };
    const watcher = (req) => {
      if (req.tabId !== tabId) return;
      const slot = slots.find((x) => !x.got && sameRequest(x.e, req));
      if (slot) slot.got = req;
      if (slots.every((x) => x.got)) finish();
    };
    const timer = setTimeout(finish, timeout);
    requestWatchers.add(watcher);
  });
}

function watchPopup(sourceTabId, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      chrome.webNavigation.onCreatedNavigationTarget.removeListener(listener);
      clearTimeout(timer);
      fn(value);
    };
    const listener = (d) => d.sourceTabId === sourceTabId && finish(resolve, d.tabId);
    const timer = setTimeout(() => finish(reject, new Error('no popup or new tab opened')), timeout);
    chrome.webNavigation.onCreatedNavigationTarget.addListener(listener);
  });
}

chrome.webNavigation.onCreatedNavigationTarget.addListener(async (d) => {
  const rec = await getRec();
  const source = rec.recording && aliasOf(rec, d.sourceTabId);
  if (!source) return;
  const alias = `page${rec.nextPage ?? 1}`;
  await chrome.storage.session.set({ rec: { ...rec, pages: { ...rec.pages, [d.tabId]: alias }, nextPage: (rec.nextPage ?? 1) + 1 } });
  await mutateSteps((steps) => {
    let j = steps.length - 1;
    while (j >= 0 && (pageOf(steps[j]) !== source || !TRIGGERS.has(steps[j].action))) j--;
    return j < 0 ? steps : steps.map((s, k) => (k === j ? { ...s, opensPage: alias } : s));
  });
});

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
      if (step.files?.length !== step.value.length) return { skipped: 'the file contents were not copied into this recording' };
      await pageOp(tabId, step, { kind: 'setFiles' });
      await settle(tabId);
      return {};
    case 'assertScreenshot':
      return { skipped: 'screenshots are compared by Playwright only' };
    case 'closePage':
      await chrome.tabs.remove(tabId);
      return {};
    case 'assertValue':
      if (step.sensitive) return { skipped: 'password comes from E2E_PASSWORD in the generated test' };
      return replayExpect(tabId, step);
    default:
      if (!step.action.startsWith('assert')) throw new Error(`replay does not support ${step.action}`);
      return replayExpect(tabId, step);
  }
}

const RETRY_MS = 30000;

async function replayExpect(tabId, step) {
  if (step.retry === 'wait') {
    await pageOp(tabId, step, { kind: 'expect', timeout: RETRY_MS });
    return {};
  }
  if (step.retry !== 'reload') {
    await pageOp(tabId, step, { kind: 'expect' });
    return {};
  }
  const deadline = Date.now() + RETRY_MS;
  for (;;) {
    await chrome.tabs.reload(tabId);
    await settle(tabId);
    try {
      await pageOp(tabId, step, { kind: 'expect', timeout: 3000 });
      return {};
    } catch (err) {
      if (Date.now() > deadline) throw err;
    }
  }
}

async function frameIds(tabId) {
  return ((await chrome.webNavigation.getAllFrames({ tabId })) ?? [{ frameId: 0 }]).map((f) => f.frameId);
}

async function armDialogs(tabId, answers) {
  for (const frameId of await frameIds(tabId)) {
    await chrome.tabs.sendMessage(tabId, { type: 'dialog-arm', answers }, { frameId }).catch(() => {});
  }
}

async function takeDialog(tabId, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const frameId of await frameIds(tabId)) {
      const res = await chrome.tabs.sendMessage(tabId, { type: 'dialog-take' }, { frameId }).catch(() => null);
      if (res?.dialog) return res.dialog;
    }
    await sleep(100);
  }
  return null;
}

const describe = (r) => `${r.method} ${r.path}${r.operation ? ` (${r.operation})` : ''}`;

async function runWithExtras(steps, i, tabs, modes) {
  const step = steps[i];
  const tabId = tabs[pageOf(step)];
  if (!tabId) throw new Error(`${pageOf(step)} is not open`);

  if (step.action === 'dialog') {
    const seen = await takeDialog(tabId);
    if (!seen) throw new Error(`no ${step.kind} dialog appeared`);
    if ((seen.message ?? '') !== (step.message ?? '')) throw new Error(`dialog said ${JSON.stringify(seen.message)}`);
    return {};
  }

  const dialogs = [];
  for (let j = i + 1; steps[j]?.action === 'dialog'; j++) dialogs.push({ accept: steps[j].accept !== false, value: steps[j].value });
  if (dialogs.length) await armDialogs(tabId, dialogs);
  const popup = step.opensPage ? watchPopup(tabId) : null;
  popup?.catch(() => {});
  const responses = step.responses?.length ? watchResponses(tabId, step.responses) : null;

  const outcome = await runReplayStep(tabId, step, modes[tabId]);

  if (popup) {
    const newTab = await popup;
    tabs[step.opensPage] = newTab;
    try {
      await chrome.debugger.attach({ tabId: newTab }, '1.3');
      modes[newTab] = 'cdp';
    } catch {
      modes[newTab] = 'synthetic';
    }
    await waitForPage(newTab);
  }
  if (step.action === 'closePage') {
    delete modes[tabId];
    delete tabs[pageOf(step)];
  }
  for (const { e, got } of (await responses) ?? []) {
    if (!got) throw new Error(`no ${describe(e)} response within 15s`);
    if (!got.status || got.status >= 400) throw new Error(`${describe(e)} failed with status ${got.status || 'network error'}`);
  }
  return outcome;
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
    await cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
  } catch {
    mode = 'synthetic';
  }
  const tabs = { page: tabId };
  const modes = { [tabId]: mode };
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'replay-mode', on: true }).catch(() => {});
    for (const result of results.slice(from)) {
      const step = steps[result.index];
      if (step.page && !tabs[step.page]) {
        result.status = 'skipped';
        result.note = `${step.page} was opened before the replay start point`;
        continue;
      }
      result.status = 'running';
      await publishReplay(tabId, { running: true, mode, results });
      const started = Date.now();
      try {
        const outcome = await runWithExtras(steps, result.index, tabs, modes);
        result.status = outcome.skipped ? 'skipped' : 'passed';
        result.note = outcome.skipped;
      } catch (err) {
        result.status = 'failed';
        result.note = step.soft ? `${err.message} (soft: replay kept going)` : err.message;
      }
      result.ms = Date.now() - started;
      if (result.status === 'failed' && !step.soft) break;
    }
  } finally {
    replayRunning = false;
    for (const [id, m] of Object.entries(modes)) {
      if (m === 'cdp') await chrome.debugger.detach({ tabId: Number(id) }).catch(() => {});
    }
    await armDialogs(tabId, []).catch(() => {});
    await chrome.tabs.sendMessage(tabId, { type: 'replay-mode', on: false }).catch(() => {});
    await publishReplay(tabId, { running: false, mode, results });
  }
  return { ok: true, results };
}

let starting = false;
async function startRecording(request) {
  if (starting) throw new Error('Already recording');
  starting = true;
  try {
    await beginRecording(request);
  } finally {
    starting = false;
  }
}

async function beginRecording({ tabId, streamId }) {
  await stopping?.catch(() => {});
  await cleaning?.catch(() => {});
  const current = await getRec();
  if (current.recording) throw new Error('Already recording');
  if (replayRunning) throw new Error('Wait for the replay to finish');

  const tab = await chrome.tabs.get(tabId);
  if (!/^(https?|file):/.test(tab.url ?? '')) {
    throw new Error(`Cannot record on this page (${tab.url}). Open an http(s) page first.`);
  }

  await ensureContentScript(tabId);
  const options = await getOptions();
  const { steps: previousSteps = [] } = await chrome.storage.session.get('steps');

  await chrome.storage.session.set({
    rec: {
      id: crypto.randomUUID(), recording: true, tabId, pages: { [tabId]: 'page' }, nextPage: 1,
      startUrl: tab.url, startedAt: Date.now(), video: !!streamId,
    },
    steps: [{
      action: 'goto', url: tab.url, t: Date.now(),
      clock: { time: new Date().toISOString(), timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone },
    }],
    pointerFrameId: 0,
  });

  try {
    if (streamId) {
      await ensureOffscreen();
      const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start-video', streamId });
      if (!res?.ok) throw new Error(res?.error ?? 'Could not start video capture');
    }
    await chrome.tabs.sendMessage(tabId, { type: 'recording', on: true, options });
  } catch (err) {
    await chrome.storage.session.set({ rec: current, steps: previousSteps });
    if (streamId) await closeOffscreen();
    throw err;
  }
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
    pinClock: !!options.pinClock,
  });
  await chrome.tabs.sendMessage(tabId, {
      type: 'show-result',
      code,
      stepCount: steps.length,
      testName: options.testName,
      warnings: steps.filter((s) => s.health?.level === 'warn').length,
    }, { frameId: 0 }).catch(() => {});
}

let stopping = null;
function stopRecording(opts) {
  stopping ??= finishRecording(opts).finally(() => (stopping = null));
  return stopping;
}

async function finishRecording({ showResult = false } = {}) {
  const rec = await getRec();
  if (!rec.recording) return { ok: true };

  await chrome.storage.session.set({ rec: { ...rec, recording: false, stoppedAt: Date.now() } });
  await chrome.action.setBadgeText({ text: '' });
  for (const tabId of Object.keys(rec.pages ?? { [rec.tabId]: 'page' })) {
    chrome.tabs.sendMessage(Number(tabId), { type: 'recording', on: false }).catch(() => {});
  }

  let videoSize = 0;
  let videoError;
  if (rec.video) {
    try {
      const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop-video', id: rec.id });
      videoSize = res?.size ?? 0;
      if (!res?.ok) videoError = res?.error ?? 'unknown error';
    } catch (err) {
      videoError = err.message;
    }
    await closeOffscreen().catch(() => {});
  }
  await queue;
  await storePending((stored) => Object.keys(stored).forEach((id) => delete stored[id]));
  await saveToHistory(rec, videoSize);
  if (showResult) await showResultInPage(rec.tabId);
  if (videoError) return { ok: false, error: `The steps were saved, but the video was not: ${videoError}` };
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
      case 'frame-relay':
        await chrome.tabs.sendMessage(sender.tab.id, msg);
        return { ok: true };
      case 'clear':
        await stopping?.catch(() => {});
        await cleaning?.catch(() => {});
        if ((await getRec()).recording) return { ok: false, error: 'Stop recording before clearing' };
        await chrome.storage.session.remove(['steps', 'rec']);
        return { ok: true };
      case 'clean-passwords':
        return cleanPasswords();
      case 'delete-recording':
        return deleteRecording(msg.id);
      case 'hello': {
        const rec = await getRec();
        const recording = !!(rec.recording && aliasOf(rec, sender.tab?.id));
        return { recording, options: recording ? await getOptions() : null };
      }
      case 'pointer-frame': {
        const rec = await getRec();
        if (!rec.recording || !aliasOf(rec, sender.tab?.id)) return { ok: false };
        const { pointerFrameId = 0, pointerTabId = rec.tabId } = await chrome.storage.session.get(['pointerFrameId', 'pointerTabId']);
        if (pointerFrameId !== sender.frameId || pointerTabId !== sender.tab.id) {
          chrome.tabs.sendMessage(pointerTabId, { type: 'pointer-left' }, { frameId: pointerFrameId }).catch(() => {});
          await chrome.storage.session.set({ pointerFrameId: sender.frameId, pointerTabId: sender.tab.id });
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
        const tabId = aliasOf(rec, sender.tab?.id) ? sender.tab.id : (await chrome.storage.session.get('pointerTabId')).pointerTabId ?? rec.tabId;
        return { ok: true, ...(await recheckInputs(tabId)) };
      }
      case 'step': {
        const rec = await getRec();
        const alias = rec.recording && aliasOf(rec, sender.tab?.id);
        if (!alias) return { ok: false };
        const step = alias === 'page' ? msg.step : { ...msg.step, page: alias };
        await mutateSteps((steps) => appendStep(steps, { ...step, t: Date.now() }));
        return { ok: true };
      }
      case 'upload-content': {
        const rec = await getRec();
        if (!aliasOf(rec, sender.tab?.id)) return { ok: false };
        let kept = false;
        await mutateSteps((steps) => {
          const next = attachFiles(steps, msg.uploadId, msg.files);
          kept = next !== steps;
          return next;
        });
        return { ok: true, kept };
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
  const alias = rec.recording && aliasOf(rec, details.tabId);
  if (!alias) return;
  const page = alias === 'page' ? {} : { page: alias };

  const typed =
    ['typed', 'auto_bookmark', 'generated', 'keyword'].includes(details.transitionType) ||
    details.transitionQualifiers.includes('from_address_bar') ||
    details.transitionQualifiers.includes('forward_back');

  if (details.transitionType === 'reload') {
    await mutateSteps((steps) => appendStep(steps, { action: 'reload', ...page, t: Date.now() }));
  } else if (typed) {
    await mutateSteps((steps) => appendStep(steps, { action: 'goto', url: details.url, ...page, t: Date.now() }));
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const rec = await getRec();
  if (!rec.recording) return;
  if (rec.tabId === tabId) return stopRecording();
  const alias = aliasOf(rec, tabId);
  if (!alias) return;
  const pages = { ...rec.pages };
  delete pages[tabId];
  await chrome.storage.session.set({ rec: { ...rec, pages } });
  await mutateSteps((steps) => appendStep(steps, { action: 'closePage', page: alias, t: Date.now() }));
});

function typedFields(steps) {
  const fields = new Map();
  for (const s of steps) {
    if (!['fill', 'select', 'check', 'uncheck'].includes(s.action) || !s.selector || s.sensitive) continue;
    if (s.action === 'select' && Array.isArray(s.value)) continue;
    const frameSelectors = s.frameSelectors ?? [];
    fields.set(JSON.stringify([pageOf(s), frameSelectors, s.selector]), {
      action: s.action, locator: s.locator, selector: s.selector, frameSelectors, value: s.value, label: s.field?.label, page: pageOf(s),
    });
  }
  return [...fields.values()];
}

async function recheckInputs(tabId) {
  const [{ steps = [] }, rec] = await Promise.all([chrome.storage.session.get('steps'), getRec()]);
  const alias = aliasOf(rec, tabId) ?? 'page';
  const fields = typedFields(steps).filter((f) => f.page === alias);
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
    const { pointerFrameId = 0, pointerTabId = rec.tabId } = await chrome.storage.session.get(['pointerFrameId', 'pointerTabId']);
    chrome.tabs.sendMessage(pointerTabId, { type: 'assert', kind }, { frameId: pointerFrameId }).catch(() => {});
    return;
  }
  if (command === 'recheck-inputs') {
    if (rec.recording) await recheckInputs((await chrome.storage.session.get('pointerTabId')).pointerTabId ?? rec.tabId);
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
