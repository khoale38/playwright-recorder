import { generateTest } from './codegen.js';
import { deleteVideo, loadVideo } from './videoStore.js';

const $ = (id) => document.getElementById(id);
const expanded = new Set();
let history = [];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recorded-flow';
const stamp = (t) => new Date(t).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function page(url) {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch {
    return url ?? '';
  }
}

const codeFor = (entry) => generateTest(entry.steps, { testName: entry.name, startUrl: entry.startUrl, ...entry.codegen });

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function button(label, onClick, className = '') {
  const b = document.createElement('button');
  b.textContent = label;
  if (className) b.className = className;
  b.addEventListener('click', onClick);
  return b;
}

async function remove(entry) {
  await deleteVideo(entry.id).catch(() => {});
  const result = await chrome.runtime.sendMessage({ type: 'delete-recording', id: entry.id });
  if (!result?.ok) throw new Error(result?.error ?? 'Could not delete recording');
}

function card(entry) {
  const li = document.createElement('li');
  li.className = 'rec';
  li.dataset.id = entry.id;

  const head = document.createElement('div');
  head.className = 'rec-head';
  const name = Object.assign(document.createElement('span'), { className: 'rec-name', textContent: entry.name });
  const where = Object.assign(document.createElement('span'), { className: 'rec-page', textContent: page(entry.startUrl), title: entry.startUrl });
  head.append(name, where);

  const meta = document.createElement('div');
  meta.className = 'rec-meta';
  const fragile = entry.steps.filter((s) => s.health?.level === 'warn').length;
  const facts = [
    new Date(entry.startedAt).toLocaleString(),
    `${duration(entry.stoppedAt - entry.startedAt)} long`,
    `${entry.steps.length} step${entry.steps.length === 1 ? '' : 's'}`,
    entry.videoSize ? `video ${mb(entry.videoSize)}` : 'no video',
  ];
  for (const fact of facts) meta.append(Object.assign(document.createElement('span'), { textContent: fact }));
  if (fragile) meta.append(Object.assign(document.createElement('span'), { className: 'warn', textContent: `⚠ ${fragile} fragile locator${fragile === 1 ? '' : 's'}` }));

  const actions = document.createElement('div');
  actions.className = 'rec-actions';
  const open = expanded.has(entry.id);
  actions.append(button(open ? 'Hide code' : 'Show code', () => {
    if (open) expanded.delete(entry.id);
    else expanded.add(entry.id);
    render();
  }));
  const video = button('⬇ .webm', async () => {
    const blob = await loadVideo(entry.id).catch(() => null);
    if (blob) download(blob, `${slug(entry.name)}-${stamp(entry.startedAt)}.webm`);
    else video.textContent = 'Video missing';
  });
  video.title = 'Download the video to watch it in your local player';
  video.disabled = !entry.videoSize;
  actions.append(video);
  actions.append(button('⬇ .spec.ts', () => download(new Blob([codeFor(entry)], { type: 'text/plain' }), `${slug(entry.name)}.spec.ts`)));
  const del = button('Delete', () => {
    if (del.classList.contains('confirm')) return remove(entry);
    del.classList.add('confirm');
    del.textContent = 'Delete?';
    setTimeout(() => {
      del.classList.remove('confirm');
      del.textContent = 'Delete';
    }, 3000);
  }, 'danger');
  actions.append(del);

  li.append(head, meta, actions);

  if (open) {
    const box = document.createElement('div');
    box.className = 'code';
    const pre = document.createElement('pre');
    const code = codeFor(entry);
    pre.textContent = code;
    const row = document.createElement('div');
    row.className = 'rec-actions';
    const copy = button('Copy', async () => {
      await navigator.clipboard.writeText(code);
      copy.textContent = 'Copied';
      setTimeout(() => (copy.textContent = 'Copy'), 1200);
    });
    row.append(copy);
    box.append(pre, row);
    li.append(box);
  }
  return li;
}

function matches(entry, query) {
  if (!query) return true;
  const haystack = [entry.name, entry.startUrl, new Date(entry.startedAt).toLocaleString()].join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

function render() {
  const query = $('search').value.trim();
  const shown = history.filter((h) => matches(h, query));
  $('list').replaceChildren(...shown.map(card));
  $('empty').hidden = shown.length > 0;
  $('empty').textContent = history.length ? `No recordings match "${query}".` : 'No recordings yet. Stop a recording and it shows up here.';
  const videoBytes = history.reduce((sum, h) => sum + (h.videoSize || 0), 0);
  $('usage').textContent = `${history.length} recording${history.length === 1 ? '' : 's'} · ${mb(videoBytes)} of video`;
}

async function init() {
  ({ history = [] } = await chrome.storage.local.get('history'));
  $('search').addEventListener('input', render);
  $('clean-passwords').addEventListener('click', async () => {
    const status = $('clean-status');
    const button = $('clean-passwords');
    button.disabled = true;
    status.textContent = 'Checking saved recordings…';
    try {
      const result = await chrome.runtime.sendMessage({ type: 'clean-passwords' });
      if (!result?.ok) throw new Error(result?.error ?? 'Could not clean recordings');
      const count = result.sessionRemoved ? ` Also removed ${result.sessionRemoved} value${result.sessionRemoved === 1 ? '' : 's'} from the current session.` : '';
      const warning = ' Passwords typed while “show password” was on cannot be found, so delete recordings where that was done. Videos and uploaded files are not changed.';
      status.textContent = result.removed
        ? `Removed ${result.removed} saved password value${result.removed === 1 ? '' : 's'} from ${result.recordings} recording${result.recordings === 1 ? '' : 's'}.${count}${warning}`
        : `No saved passwords were found.${count}${warning}`;
    } catch (err) {
      status.textContent = `Could not remove saved passwords: ${err.message}`;
    } finally {
      button.disabled = false;
    }
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.history) return;
    history = changes.history.newValue ?? [];
    render();
  });
  render();
  // Older builds kept a single video under this key; it's never shown now.
  deleteVideo('latest').catch(() => {});
}

init();
