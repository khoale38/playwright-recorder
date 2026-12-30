import { generateTest, primaryTestIdAttribute } from './codegen.js';
import { loadVideo } from './videoStore.js';

const $ = (id) => document.getElementById(id);
const DEFAULT_OPTIONS = {
  video: true,
  hover: true,
  dynamic: true,
  uniqueText: false,
  pinClock: false,
  embedFiles: true,
  testName: 'recorded flow',
  testIdAttributes: 'data-testid, data-test-id, data-test, data-cy, data-qa',
};

let options = { ...DEFAULT_OPTIONS };
let state = { rec: { recording: false }, steps: [] };

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recorded-flow';

function showError(msg) {
  $('error').textContent = msg ?? '';
  $('error').hidden = !msg;
}

function render() {
  const recording = !!state.rec?.recording;
  $('status').textContent = recording ? 'Recording' : 'Idle';
  $('status').classList.toggle('rec', recording);
  $('start').hidden = recording;
  $('stop').hidden = !recording;
  for (const id of ['optVideo', 'testName', 'testIdAttrs', 'optFiles']) $(id).disabled = recording;

  const steps = state.steps ?? [];
  $('stepCount').textContent = `${steps.length} step${steps.length === 1 ? '' : 's'}`;
  $('code').textContent = steps.length
    ? generateTest(steps, {
        testName: options.testName,
        startUrl: state.rec?.startUrl,
        dynamic: options.dynamic,
        uniqueText: options.uniqueText,
        testIdAttribute: primaryTestIdAttribute(options.testIdAttributes),
        pinClock: options.pinClock,
      })
    : '// Press "Start recording", then interact with the page.';
  for (const id of ['copy', 'download', 'edit']) $(id).disabled = !steps.length;
  for (const id of ['replay', 'clear']) $(id).disabled = !steps.length || recording;
  $('optUnique').disabled = !options.dynamic;
}

async function refreshVideoButton() {
  const blob = state.rec?.id ? await loadVideo(state.rec.id).catch(() => null) : null;
  $('video').hidden = !blob || state.rec?.recording;
  if (blob) $('video').textContent = `.webm (${(blob.size / 1e6).toFixed(1)} MB)`;
}

async function saveOptions() {
  options = {
    testName: $('testName').value.trim() || DEFAULT_OPTIONS.testName,
    testIdAttributes: $('testIdAttrs').value.trim() || DEFAULT_OPTIONS.testIdAttributes,
    video: $('optVideo').checked,
    hover: $('optHover').checked,
    dynamic: $('optDynamic').checked,
    uniqueText: $('optUnique').checked,
    pinClock: $('optPinClock').checked,
    embedFiles: $('optFiles').checked,
  };
  await chrome.storage.local.set({ options });
  render();
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function start() {
  showError();
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active tab');
    let streamId;
    if (options.video) {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    }
    const res = await chrome.runtime.sendMessage({ type: 'start', tabId: tab.id, streamId });
    if (!res?.ok) throw new Error(res?.error ?? 'Failed to start');
    window.close();
  } catch (err) {
    showError(err.message);
  }
}

async function stop() {
  showError();
  const res = await chrome.runtime.sendMessage({ type: 'stop' });
  if (!res?.ok) showError(res?.error ?? 'Failed to stop');
  await refreshVideoButton();
}

async function init() {
  const [{ options: saved }, session] = await Promise.all([
    chrome.storage.local.get('options'),
    chrome.storage.session.get(['rec', 'steps']),
  ]);
  options = { ...DEFAULT_OPTIONS, ...saved };
  state = { rec: session.rec ?? { recording: false }, steps: session.steps ?? [] };

  $('testName').value = options.testName;
  $('testIdAttrs').value = options.testIdAttributes;
  $('optVideo').checked = options.video;
  $('optHover').checked = options.hover;
  $('optDynamic').checked = options.dynamic;
  $('optUnique').checked = options.uniqueText;
  $('optPinClock').checked = options.pinClock;
  $('optFiles').checked = options.embedFiles;

  for (const id of ['testName', 'testIdAttrs', 'optVideo', 'optHover', 'optDynamic', 'optUnique', 'optPinClock', 'optFiles']) $(id).addEventListener('change', saveOptions);
  $('start').addEventListener('click', start);
  $('stop').addEventListener('click', stop);
  $('dashboard').addEventListener('click', async () => {
    const url = chrome.runtime.getURL('dashboard.html');
    const [existing] = await chrome.tabs.query({ url });
    if (existing) await chrome.tabs.update(existing.id, { active: true });
    else await chrome.tabs.create({ url });
    window.close();
  });
  $('edit').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'open-editor' });
    window.close();
  });
  $('replay').addEventListener('click', async () => {
    showError();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const res = await chrome.runtime.sendMessage({ type: 'replay-start', tabId: tab?.id });
    if (!res?.ok) showError(res?.error ?? 'Could not start replay');
    else window.close();
  });
  $('copy').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('code').textContent);
    $('copy').textContent = 'Copied';
    setTimeout(() => ($('copy').textContent = 'Copy'), 1200);
  });
  $('download').addEventListener('click', () =>
    downloadBlob(new Blob([$('code').textContent], { type: 'text/plain' }), `${slug(options.testName)}.spec.ts`),
  );
  $('video').addEventListener('click', async () => {
    const blob = state.rec?.id && (await loadVideo(state.rec.id));
    if (blob) downloadBlob(blob, `${slug(options.testName)}.webm`);
  });
  $('clear').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'clear' });
    await refreshVideoButton();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session') return;
    if (changes.rec) state.rec = changes.rec.newValue ?? { recording: false };
    if (changes.steps) state.steps = changes.steps.newValue ?? [];
    render();
    if (changes.rec) refreshVideoButton();
  });

  const keyIds = { 'assert-visible': 'keyVisible', 'assert-hidden': 'keyHidden', 'assert-menu': 'keyMenu', 'recheck-inputs': 'keyRecheck', 'toggle-recording': 'keyToggle' };
  for (const c of await chrome.commands.getAll()) {
    if (keyIds[c.name]) $(keyIds[c.name]).textContent = c.shortcut || '(not set)';
  }
  $('shortcuts').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  render();
  await refreshVideoButton();
}

init();
