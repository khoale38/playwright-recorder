import { applyInputs, extractData, generateTest, primaryTestIdAttribute } from './codegen.js';

const $ = (id) => document.getElementById(id);
const ICONS = { passed: '✓', failed: '✗', running: '◌' };

let library = [];
let options = {};
let replay = null;
let runAll = null;
const openInputs = new Set();
const armedDelete = new Set();

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function ago(timestamp) {
  const seconds = Math.round((timestamp - Date.now()) / 1000);
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]]) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return relative.format(seconds, 'second');
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recorded-flow';

function button(text, onClick, label) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  if (label) b.setAttribute('aria-label', label);
  b.addEventListener('click', onClick);
  return b;
}

async function saveLibrary(next) {
  library = next;
  await chrome.storage.local.set({ library });
}

const updateTest = (id, patch) => saveLibrary(library.map((t) => (t.id === id ? { ...t, ...patch, updatedAt: Date.now() } : t)));

function showNotice(text) {
  $('notice').hidden = !text;
  $('notice').textContent = text ?? '';
}

async function run(id) {
  showNotice();
  const tabId = Number($('target').value);
  if (!tabId) return showNotice('Open the app in a normal tab first, then pick it under "Run in".');
  const res = await chrome.runtime.sendMessage({ type: 'library-run', id, tabId });
  if (!res?.ok) return showNotice(res?.error ?? 'Could not start the run');
  await chrome.tabs.update(tabId, { active: true });
}

function inputsPanel(test) {
  const panel = document.createElement('div');
  panel.className = 'inputs';
  const entries = extractData(test.steps);
  if (!entries.length) {
    const none = document.createElement('div');
    none.className = 'none';
    none.textContent = 'This test has no typed inputs to change.';
    panel.appendChild(none);
    return panel;
  }
  const fields = entries.map((entry) => {
    const label = document.createElement('label');
    label.textContent = test.steps[entry.index].field?.label || entry.key;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = entry.value;
    label.appendChild(input);
    panel.appendChild(label);
    return { entry, input };
  });
  const applyChanges = async () => {
    const changes = {};
    for (const { entry, input } of fields) if (input.value !== entry.value) changes[entry.index] = input.value;
    if (Object.keys(changes).length) await updateTest(test.id, { steps: applyInputs(test.steps, changes) });
  };
  const buttons = document.createElement('div');
  buttons.className = 'input-buttons';
  const saveAndRun = button('Save & run', async () => {
    await applyChanges();
    await run(test.id);
  });
  saveAndRun.className = 'primary';
  buttons.append(button('Save inputs', applyChanges), saveAndRun);
  panel.appendChild(buttons);
  return panel;
}

function testCard(test) {
  const li = document.createElement('li');
  const running = replay?.running && replay.libraryId === test.id;
  const status = running ? 'running' : test.lastRun?.status;
  li.className = `test ${status ?? ''}`;
  li.dataset.id = test.id;
  li.dataset.name = test.name;

  const head = document.createElement('div');
  head.className = 'test-head';
  const icon = document.createElement('span');
  icon.className = 'icon';
  icon.textContent = ICONS[status] ?? '○';

  const name = document.createElement('input');
  name.className = 'name';
  name.value = test.name;
  name.setAttribute('aria-label', 'Test name');
  name.addEventListener('change', () => updateTest(test.id, { name: name.value.trim() || test.name }));

  const actions = document.createElement('div');
  actions.className = 'test-actions';
  const runButton = button('▶ Run', () => run(test.id), `Run ${test.name}`);
  runButton.disabled = !!replay?.running;
  const del = button(armedDelete.has(test.id) ? 'Delete?' : '🗑', async () => {
    if (!armedDelete.has(test.id)) {
      armedDelete.add(test.id);
      render();
      setTimeout(() => armedDelete.delete(test.id) && render(), 3000);
      return;
    }
    armedDelete.delete(test.id);
    await saveLibrary(library.filter((t) => t.id !== test.id));
  }, `Delete ${test.name}`);
  actions.append(
    runButton,
    button('✎ Open in editor', () => chrome.runtime.sendMessage({ type: 'library-open', id: test.id }), `Open ${test.name} in the step editor`),
    button(openInputs.has(test.id) ? 'Hide inputs' : 'Inputs', () => {
      if (!openInputs.delete(test.id)) openInputs.add(test.id);
      render();
    }, `Inputs for ${test.name}`),
    button('⬇ .spec.ts', () => {
      const code = generateTest(test.steps, {
        testName: test.name,
        startUrl: test.startUrl,
        dynamic: options.dynamic ?? true,
        uniqueText: !!options.uniqueText,
        testIdAttribute: primaryTestIdAttribute(options.testIdAttributes),
      });
      const url = URL.createObjectURL(new Blob([code], { type: 'text/plain' }));
      Object.assign(document.createElement('a'), { href: url, download: `${slug(test.name)}.spec.ts` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }, `Download ${test.name}`),
    del,
  );
  head.append(icon, name, actions);
  li.appendChild(head);

  const meta = document.createElement('div');
  meta.className = 'meta';
  const host = test.startUrl ? new URL(test.startUrl).host : 'unknown page';
  meta.textContent = `${test.steps.length} steps · ${host} · saved ${ago(test.updatedAt ?? test.createdAt)}`;
  const last = document.createElement('span');
  last.className = 'last';
  if (running) last.textContent = 'Running now…';
  else if (test.lastRun) last.textContent = `Last run ${ago(test.lastRun.at)}: ${test.lastRun.status === 'passed' ? '✓' : '✗'} ${test.lastRun.summary}`;
  else last.textContent = 'Never run';
  meta.appendChild(last);
  li.appendChild(meta);

  if (openInputs.has(test.id)) li.appendChild(inputsPanel(test));
  return li;
}

function render() {
  $('tests').replaceChildren(...library.map(testCard));
  $('empty').hidden = library.length > 0;
  $('runAll').disabled = !library.length || !!replay?.running || !!runAll?.running;

  const summary = $('runAllSummary');
  summary.hidden = !runAll;
  if (runAll) {
    const failed = runAll.outcomes.filter((o) => o.status === 'failed').length;
    const done = runAll.outcomes.length;
    summary.className = `summary ${runAll.running ? '' : failed ? 'failed' : 'passed'}`;
    summary.textContent = runAll.running
      ? `Running all… ${done} of ${runAll.total} done${failed ? `, ${failed} failed` : ''}`
      : `Run all finished: ${done - failed} passed, ${failed} failed`;
  }
}

async function refreshTargets() {
  const select = $('target');
  const current = select.value;
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] });
  select.replaceChildren(...tabs.map((t) => new Option(t.title?.slice(0, 50) || t.url, String(t.id))));
  if (tabs.some((t) => String(t.id) === current)) select.value = current;
}

async function init() {
  const [local, session] = await Promise.all([
    chrome.storage.local.get(['library', 'options']),
    chrome.storage.session.get(['replay', 'runAll']),
  ]);
  library = local.library ?? [];
  options = local.options ?? {};
  replay = session.replay ?? null;
  runAll = session.runAll ?? null;

  $('target').addEventListener('focus', refreshTargets);
  $('runAll').addEventListener('click', async () => {
    showNotice();
    const tabId = Number($('target').value);
    if (!tabId) return showNotice('Open the app in a normal tab first, then pick it under "Run in".');
    const res = await chrome.runtime.sendMessage({ type: 'library-run-all', tabId });
    if (!res?.ok) showNotice(res?.error ?? 'Could not start the run');
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
      if (changes.library) library = changes.library.newValue ?? [];
      if (changes.options) options = changes.options.newValue ?? {};
    }
    if (area === 'session') {
      if (changes.replay) replay = changes.replay.newValue ?? null;
      if (changes.runAll) runAll = changes.runAll.newValue ?? null;
    }
    if (document.activeElement?.matches?.('.inputs input, .name')) return;
    render();
  });

  await refreshTargets();
  render();
}

init();
