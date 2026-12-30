import { generateTest, primaryTestIdAttribute, stepCodes } from './codegen.js';

const $ = (id) => document.getElementById(id);
const ICONS = { pending: '○', running: '◌', passed: '✓', failed: '✗', skipped: '–' };

const FIELDS = {
  goto: [{ key: 'url', label: 'URL' }],
  fill: [{ key: 'value', label: 'Text to type' }],
  press: [{ key: 'key', label: 'Key (e.g. Enter, Control+a)' }],
  select: [{ key: 'value', label: 'Option value(s), comma-separated', list: true }],
  assertText: [{ key: 'value', label: 'Expected text' }],
  assertContainsText: [{ key: 'value', label: 'Expected substring' }],
  assertValue: [{ key: 'value', label: 'Expected value' }],
  assertTitle: [{ key: 'value', label: 'Expected page title' }],
  assertURL: [{ key: 'value', label: 'Expected URL (its path is matched)' }],
  assertAccessibleName: [{ key: 'value', label: 'Expected accessible name' }],
  assertAttribute: [{ key: 'name', label: 'Attribute' }, { key: 'value', label: 'Expected value' }],
  assertClass: [{ key: 'value', label: 'Class name' }],
  assertCount: [{ key: 'value', label: 'Expected count', number: true }],
  assertChecked: [{ key: 'value', label: 'Should be checked', boolean: true }],
  assertAriaSnapshot: [{ key: 'value', label: 'ARIA snapshot (YAML)', multiline: true }],
  dialog: [
    { key: 'message', label: 'Expected dialog message' },
    { key: 'accept', label: 'Accept (OK); unticked = Cancel', boolean: true },
    { key: 'value', label: 'Text to enter (prompt dialogs only)' },
  ],
};
const ASSERTION_EXTRAS = [
  { key: 'soft', label: 'Soft: keep going if this fails (expect.soft)', boolean: true },
  { key: 'retry', label: 'Retry', choices: [['', 'No, fail after 5s'], ['wait', 'Wait up to 30s'], ['reload', 'Reload the page until it passes (30s)']] },
];
const fieldsFor = (step) => [...(FIELDS[step.action] ?? []), ...(step.action.startsWith('assert') ? ASSERTION_EXTRAS : [])];
const CONVERTIBLE = new Set(['click', 'dblclick', 'hover']);
const NEW_ASSERTIONS = [
  ['assertVisible', 'is visible'],
  ['assertHidden', 'is hidden'],
  ['assertText', 'has text…', ''],
  ['assertEnabled', 'is enabled'],
  ['assertDisabled', 'is disabled'],
  ['assertChecked', 'is checked', true],
  ['assertCount', 'has count…', 1],
];

let steps = [];
let options = {};
let rec = { recording: false };
let replay = null;
let editing = null;
const history = [];

const locked = () => rec.recording || replay?.running;

function save(next) {
  history.push(steps);
  if (history.length > 50) history.shift();
  steps = next;
  replay = null;
  chrome.storage.session.set({ steps });
  chrome.storage.session.remove('replay');
  render();
}

function undo() {
  if (!history.length) return;
  steps = history.pop();
  editing = null;
  replay = null;
  chrome.storage.session.set({ steps });
  chrome.storage.session.remove('replay');
  render();
}

const move = (i, delta) => {
  const next = [...steps];
  [next[i], next[i + delta]] = [next[i + delta], next[i]];
  save(next);
};
const remove = (i) => save(steps.filter((_, j) => j !== i));
const duplicate = (i) => save([...steps.slice(0, i + 1), structuredClone(steps[i]), ...steps.slice(i + 1)]);
const setGroup = (i, group) => save(steps.map((s, j) => (j === i ? { ...s, group: group.trim() || undefined } : s)));

function insertAssertion(i, action, defaultValue) {
  const base = steps[i];
  const step = {
    action,
    locator: base.locator,
    selector: base.selector,
    frame: base.frame,
    frameSelectors: base.frameSelectors,
    group: base.group,
    page: base.page,
  };
  if (defaultValue !== undefined) step.value = defaultValue;
  editing = defaultValue !== undefined && action !== 'assertChecked' ? i + 1 : null;
  save([...steps.slice(0, i + 1), step, ...steps.slice(i + 1)]);
}

const HEALTH_ICONS = { warn: '⚠', info: 'ℹ', ok: '' };
const HEALTH_WORDS = { warn: 'Fragile', info: 'Fine', ok: 'Solid' };

function useAlternative(i, alt) {
  const step = steps[i];
  const previous = { locator: step.locator, selector: step.selector, health: step.health };
  const alternatives = [previous, ...(step.alternatives ?? []).filter((a) => a.selector !== alt.selector)];
  save(steps.map((s, j) => (j === i ? { ...s, locator: alt.locator, selector: alt.selector, health: alt.health, alternatives } : s)));
}

function healthPanel(step, i) {
  const panel = document.createElement('div');
  panel.className = 'health-panel';
  const verdict = document.createElement('div');
  verdict.className = 'verdict';
  const level = step.health?.level ?? 'ok';
  verdict.textContent = `Locator health: ${HEALTH_WORDS[level]}${step.health?.reasons?.length ? `: ${step.health.reasons.join('; ')}` : ''}`;
  panel.appendChild(verdict);
  if (step.alternatives?.length) {
    const list = document.createElement('ul');
    list.className = 'alts';
    list.setAttribute('aria-label', `Alternative locators for step ${i + 1}`);
    for (const alt of step.alternatives) {
      const li = document.createElement('li');
      li.className = 'alt';
      const badge = document.createElement('span');
      badge.className = `level ${alt.health.level}`;
      badge.textContent = HEALTH_WORDS[alt.health.level];
      badge.title = alt.health.reasons.join('; ');
      const code = document.createElement('code');
      code.textContent = alt.locator;
      li.append(badge, code, button('Use this', () => useAlternative(i, alt), `Use ${alt.locator} for step ${i + 1}`));
      list.appendChild(li);
    }
    panel.appendChild(list);
  }
  return panel;
}

function responsesPanel(step, i) {
  const list = document.createElement('ul');
  list.className = 'alts';
  list.setAttribute('aria-label', `Responses step ${i + 1} waits for`);
  step.responses.forEach((r, n) => {
    const li = document.createElement('li');
    li.className = 'alt';
    const code = document.createElement('code');
    code.textContent = `waits for ${r.method} ${r.path}${r.operation ? ` (${r.operation})` : ''} to succeed`;
    const rest = step.responses.filter((_, k) => k !== n);
    li.append(code, button('Remove', () => save(steps.map((s, j) => (j === i ? { ...s, responses: rest.length ? rest : undefined } : s))), `Stop waiting for ${r.method} ${r.path}${r.operation ? ` ${r.operation}` : ''}`));
    list.appendChild(li);
  });
  return list;
}

function convertToAssertion(i) {
  const { action: _action, button: _button, modifiers: _modifiers, responses: _responses, opensPage: _opensPage, ...rest } = steps[i];
  editing = null;
  save(steps.map((s, j) => (j === i ? { ...rest, action: 'assertVisible' } : s)));
}

function readField(field, input, step) {
  if (field.choices) return input.value || undefined;
  if (field.boolean) return input.checked;
  if (field.number) return Number(input.value);
  if (field.list) {
    const values = input.value.split(',').map((v) => v.trim()).filter(Boolean);
    return Array.isArray(step.value) ? values : values[0] ?? '';
  }
  return input.value;
}

function editPanel(step, i) {
  const panel = document.createElement('div');
  panel.className = 'edit';
  if (step.locator) {
    const loc = document.createElement('div');
    loc.className = 'locator';
    loc.textContent = `Locator: ${step.frame?.length ? `${step.frame.join(' → ')} → ` : ''}${step.locator}`;
    panel.appendChild(loc);
    if (step.selector) panel.appendChild(healthPanel(step, i));
  }
  const inputs = [];
  for (const field of fieldsFor(step)) {
    const label = document.createElement('label');
    label.textContent = field.label;
    let input;
    if (field.choices) {
      input = document.createElement('select');
      for (const [value, text] of field.choices) input.add(new Option(text, value));
      input.value = step[field.key] ?? '';
    } else if (field.multiline) {
      input = document.createElement('textarea');
      input.value = step[field.key] ?? '';
    } else {
      input = document.createElement('input');
      if (field.boolean) {
        input.type = 'checkbox';
        input.checked = !!step[field.key];
      } else {
        input.type = field.number ? 'number' : 'text';
        input.value = Array.isArray(step[field.key]) ? step[field.key].join(', ') : step[field.key] ?? '';
      }
    }
    if (step.sensitive && field.key === 'value') {
      input.disabled = true;
      input.placeholder = 'Comes from E2E_PASSWORD';
    }
    label.appendChild(input);
    panel.appendChild(label);
    inputs.push([field, input]);
  }

  if (step.responses?.length) panel.appendChild(responsesPanel(step, i));

  const buttons = document.createElement('div');
  buttons.className = 'edit-buttons';
  if (inputs.length) {
    const ok = button('Save', () => {
      const updated = { ...step };
      for (const [field, input] of inputs) if (!input.disabled) updated[field.key] = readField(field, input, step);
      editing = null;
      save(steps.map((s, j) => (j === i ? updated : s)));
    });
    ok.className = 'primary';
    buttons.appendChild(ok);
  }
  if (CONVERTIBLE.has(step.action)) buttons.appendChild(button('Turn into "is visible" assertion', () => convertToAssertion(i)));
  buttons.appendChild(button('Cancel', () => {
    editing = null;
    render();
  }));
  panel.appendChild(buttons);
  if (!inputs.length && !CONVERTIBLE.has(step.action) && !step.alternatives?.length && !step.responses?.length) {
    const none = document.createElement('div');
    none.className = 'locator';
    none.textContent = 'This step has nothing to edit. Delete it or re-record it.';
    panel.prepend(none);
  }
  return panel;
}

function button(text, onClick, title) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  if (title) {
    b.title = title;
    b.setAttribute('aria-label', title);
  }
  b.addEventListener('click', onClick);
  return b;
}

function stepRow(step, i, label, result) {
  const li = document.createElement('li');
  li.className = `step ${result?.status ?? ''}`;
  li.dataset.index = String(i);

  const row = document.createElement('div');
  row.className = 'row';
  const status = document.createElement('span');
  status.className = 'status';
  status.textContent = result ? ICONS[result.status] : '';
  const num = document.createElement('span');
  num.className = 'num';
  num.textContent = `#${i + 1}`;
  const health = document.createElement('span');
  const level = step.health?.level ?? 'ok';
  health.className = `health ${level}`;
  health.textContent = HEALTH_ICONS[level];
  if (step.health?.reasons?.length) {
    health.title = `${HEALTH_WORDS[level]} locator: ${step.health.reasons.join('; ')}`;
    health.setAttribute('aria-label', health.title);
  }
  const group = document.createElement('input');
  group.className = 'group';
  group.placeholder = 'step group';
  group.setAttribute('aria-label', `Group for step ${i + 1}`);
  group.setAttribute('list', 'groups');
  group.value = step.group ?? '';
  group.addEventListener('change', () => setGroup(i, group.value));
  const code = document.createElement('code');
  code.className = 'label';
  code.textContent = label;
  code.title = label;

  const actions = document.createElement('div');
  actions.className = 'actions';
  const up = button('↑', () => move(i, -1), `Move step ${i + 1} up`);
  up.disabled = i === 0;
  const down = button('↓', () => move(i, 1), `Move step ${i + 1} down`);
  down.disabled = i === steps.length - 1;
  actions.append(
    up,
    down,
    button('⧉', () => duplicate(i), `Duplicate step ${i + 1}`),
    button('✎', () => {
      editing = editing === i ? null : i;
      render();
    }, `Edit step ${i + 1}`),
    button('🗑', () => remove(i), `Delete step ${i + 1}`),
    button('▶', () => startReplay(i), `Replay from step ${i + 1}`),
  );
  if (step.locator) {
    const add = document.createElement('select');
    add.setAttribute('aria-label', `Add assertion after step ${i + 1}`);
    add.innerHTML = '<option value="">+ assert</option>';
    for (const [action, text] of NEW_ASSERTIONS) add.add(new Option(text, action));
    add.addEventListener('change', () => {
      const chosen = NEW_ASSERTIONS.find(([action]) => action === add.value);
      if (chosen) insertAssertion(i, chosen[0], chosen[2]);
    });
    actions.appendChild(add);
  }
  for (const control of actions.querySelectorAll('button, select')) control.disabled ||= locked();
  group.disabled = locked();

  row.append(status, num, health, group, code, actions);
  li.appendChild(row);
  if (result?.note) {
    const note = document.createElement('div');
    note.className = 'note';
    note.textContent = result.note;
    li.appendChild(note);
  }
  if (editing === i && !locked()) li.appendChild(editPanel(step, i));
  return li;
}

function render() {
  const labels = stepCodes(steps).map((label) => label.replace(/^(expect\()?page\./, '$1'));
  const results = replay?.results?.length === steps.length ? replay.results : null;
  $('steps').replaceChildren(...steps.map((step, i) => stepRow(step, i, labels[i], results?.[i])));
  $('empty').hidden = steps.length > 0;
  $('groups').replaceChildren(...[...new Set(steps.map((s) => s.group).filter(Boolean))].map((g) => new Option(g)));
  $('undo').disabled = !history.length || locked();
  $('replayAll').disabled = !steps.length || locked();

  $('notice').hidden = !locked();
  $('notice').textContent = rec.recording
    ? 'Recording in progress. Stop it to edit or replay these steps.'
    : 'Replay in progress…';

  const summary = $('replaySummary');
  summary.hidden = !results;
  if (results) {
    const failed = results.find((r) => r.status === 'failed');
    const passed = results.filter((r) => r.status === 'passed').length;
    summary.className = `summary ${replay.running ? '' : failed ? 'failed' : 'passed'}`;
    summary.textContent = replay.running
      ? `Replaying… ${passed} passed so far`
      : failed
        ? `Replay failed at step ${failed.index + 1}: ${failed.note}`
        : `Replay passed: ${passed} replayed${skippedCount(results) ? `, ${skippedCount(results)} skipped` : ''}${replay.mode === 'synthetic' ? ' (synthetic input)' : ''}`;
  }

  const fragile = steps.filter((s) => s.health?.level === 'warn').length;
  $('healthSummary').hidden = !fragile;
  $('healthSummary').textContent = `⚠ ${fragile} fragile locator${fragile === 1 ? '' : 's'}. Open ✎ on the marked steps to see why, and pick a sturdier alternative.`;

  $('code').textContent = steps.length
    ? generateTest(steps, {
        testName: options.testName,
        startUrl: rec.startUrl,
        dynamic: options.dynamic ?? true,
        uniqueText: !!options.uniqueText,
        testIdAttribute: primaryTestIdAttribute(options.testIdAttributes),
        pinClock: !!options.pinClock,
      })
    : '';
  for (const id of ['copy', 'download']) $(id).disabled = !steps.length;
}

const skippedCount = (results) => results.filter((r) => r.status === 'skipped').length;

async function refreshTargets() {
  const select = $('target');
  const current = select.value;
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] });
  select.replaceChildren(...tabs.map((t) => new Option(`${t.title?.slice(0, 50) || t.url}`, String(t.id))));
  const preferred = [current, String(rec.tabId ?? '')].find((id) => tabs.some((t) => String(t.id) === id));
  if (preferred) select.value = preferred;
}

async function startReplay(from = 0) {
  const tabId = Number($('target').value);
  if (!tabId) {
    $('notice').hidden = false;
    $('notice').textContent = 'Open the page to replay in a normal tab first.';
    return;
  }
  const res = await chrome.runtime.sendMessage({ type: 'replay-start', tabId, from });
  if (!res?.ok) {
    $('notice').hidden = false;
    $('notice').textContent = res?.error ?? 'Could not start replay';
    return;
  }
  await chrome.tabs.update(tabId, { active: true });
}

function download(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  Object.assign(document.createElement('a'), { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function init() {
  const [session, local] = await Promise.all([
    chrome.storage.session.get(['steps', 'rec', 'replay']),
    chrome.storage.local.get('options'),
  ]);
  steps = session.steps ?? [];
  rec = session.rec ?? { recording: false };
  replay = session.replay ?? null;
  options = local.options ?? {};
  $('testName').value = options.testName ?? 'recorded flow';

  $('testName').addEventListener('change', async () => {
    options = { ...options, testName: $('testName').value.trim() || 'recorded flow' };
    await chrome.storage.local.set({ options });
    render();
  });
  $('replayAll').addEventListener('click', () => startReplay(0));
  $('undo').addEventListener('click', undo);
  $('target').addEventListener('focus', refreshTargets);
  $('copy').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('code').textContent);
    $('copy').textContent = 'Copied';
    setTimeout(() => ($('copy').textContent = 'Copy'), 1200);
  });
  $('download').addEventListener('click', () => {
    const slug = (options.testName ?? 'recorded flow').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recorded-flow';
    download($('code').textContent, `${slug}.spec.ts`);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.options) {
      options = changes.options.newValue ?? {};
      render();
    }
    if (area !== 'session') return;
    if (changes.passwordsCleanedAt) history.length = 0;
    if (changes.rec) rec = changes.rec.newValue ?? { recording: false };
    if (changes.replay) replay = changes.replay.newValue ?? null;
    if (changes.steps && JSON.stringify(changes.steps.newValue ?? []) !== JSON.stringify(steps)) {
      steps = changes.steps.newValue ?? [];
      history.length = 0;
      editing = null;
    }
    render();
  });

  await refreshTargets();
  render();
}

init();
