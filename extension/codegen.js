export const q = (s) =>
  "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";

const sameTarget = (a, b) => a && b && a.locator && a.locator === b.locator;

export function appendStep(steps, step) {
  const out = [...steps];
  const last = out.at(-1);

  switch (step.action) {
    case 'fill':
      if (last?.action === 'fill' && sameTarget(last, step)) out.pop();
      else if (last?.action === 'click' && sameTarget(last, step) && !last.modifiers?.length && !last.button) out.pop();
      break;
    case 'dblclick':
      for (let i = 0; i < 2 && out.at(-1)?.action === 'click' && sameTarget(out.at(-1), step); i++) out.pop();
      break;
    case 'click':
      if (last?.action === 'hover' && sameTarget(last, step)) {
        out.pop();
        step = { ...step, path: [...(last.path ?? []), ...(step.path ?? [])] };
      }
      break;
    case 'hover':
      if (last?.action === 'hover' && sameTarget(last, step)) return out;
      break;
    case 'goto':
      if (last?.action === 'goto' && last.url === step.url) return out;
      break;
    case 'check':
    case 'uncheck':
      if ((last?.action === 'check' || last?.action === 'uncheck') && sameTarget(last, step)) out.pop();
      break;
  }

  out.push(step);
  return out;
}

const UNIQUE_SKIP_TYPES = new Set([
  'email', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week',
  'color', 'range', 'search', 'tel', 'url', 'select', 'select-one', 'select-multiple',
]);
const MIN_SUBSTITUTION_LENGTH = 3;

function camelKey(label) {
  const words = label.normalize('NFKD').replace(/[^A-Za-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 4);
  if (!words.length) return '';
  const key = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join('');
  return /^\d/.test(key) ? `field${key}` : key;
}

export function extractData(steps, { uniqueText = false } = {}) {
  const used = new Set();
  const entries = [];
  steps.forEach((step, index) => {
    const isFill = step.action === 'fill';
    const isSelect = step.action === 'select' && !Array.isArray(step.value);
    if ((!isFill && !isSelect) || step.sensitive || step.value === '') return;
    const base = camelKey(step.field?.label ?? '') || (isSelect ? 'option' : 'text');
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}${n}`;
    used.add(key);
    const unique =
      uniqueText && isFill && step.value.length >= 2 &&
      !UNIQUE_SKIP_TYPES.has(step.field?.type) && !/search|filter/i.test(step.field?.label ?? '');
    entries.push({ key, value: step.value, unique, index });
  });
  return entries;
}

const templateText = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');

function dynamicLiteral(raw, entries) {
  let parts = [{ text: raw }];
  for (const e of entries) {
    if (e.value.length < MIN_SUBSTITUTION_LENGTH) continue;
    parts = parts.flatMap((p) => {
      if (p.ref || !p.text.includes(e.value)) return [p];
      return p.text.split(e.value).flatMap((text, i, arr) => (i < arr.length - 1 ? [{ text }, { ref: e.key }] : [{ text }]));
    });
  }
  parts = parts.filter((p) => p.ref || p.text);
  if (!parts.some((p) => p.ref)) return q(raw);
  if (parts.length === 1) return `data.${parts[0].ref}`;
  return '`' + parts.map((p) => (p.ref ? `\${data.${p.ref}}` : templateText(p.text))).join('') + '`';
}

const unescapeLiteral = (body) => body.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c));

function dynamicLocator(code, entries) {
  if (!entries.length) return code;
  return code.replace(/'((?:\\.|[^'\\])*)'/g, (match, body, offset) =>
    code.slice(0, offset).endsWith('getByRole(') ? match : dynamicLiteral(unescapeLiteral(body), entries),
  );
}

function makeContext(steps, { dynamic, uniqueText, startUrl }) {
  const data = dynamic ? extractData(steps, { uniqueText }) : [];
  const byIndex = new Map(data.map((e) => [e.index, e]));
  const origin = dynamic && startUrl ? new URL(startUrl).origin : null;

  const known = (i) => data.filter((e) => e.index < i).sort((a, b) => b.value.length - a.value.length);

  return {
    data,
    origin,
    loc: (code, i) => (code ? `page.${dynamicLocator(code, known(i))}` : null),
    text: (raw, i) => (dynamic ? dynamicLiteral(raw, known(i)) : q(raw)),
    input: (step, i) => (byIndex.has(i) ? `data.${byIndex.get(i).key}` : q(step.value)),
    url: (url) => (origin && url.startsWith(origin) ? q(url.slice(origin.length) || '/') : q(url)),
  };
}

function mouseMoves(path) {
  if (!path?.length) return [];
  const pts = path.map((p) => `[${p.x}, ${p.y}]`).join(', ');
  return [`for (const [x, y] of [${pts}]) await page.mouse.move(x, y, { steps: 3 });`];
}

function clickOptions(step) {
  const opts = [];
  if (step.button && step.button !== 'left') opts.push(`button: ${q(step.button)}`);
  if (step.modifiers?.length) opts.push(`modifiers: [${step.modifiers.map(q).join(', ')}]`);
  return opts.length ? `{ ${opts.join(', ')} }` : '';
}

const SECRET = "process.env.E2E_PASSWORD ?? ''";

function stepLines(step, i, ctx, { mousePath }) {
  const loc = ctx.loc(step.locator, i);
  const moves = mousePath ? mouseMoves(step.path) : [];

  switch (step.action) {
    case 'goto':
      return [`await page.goto(${ctx.url(step.url)});`];
    case 'reload':
      return ['await page.reload();'];
    case 'click':
      return [...moves, `await ${loc}.click(${clickOptions(step)});`];
    case 'dblclick':
      return [...moves, `await ${loc}.dblclick();`];
    case 'hover':
      return [...moves, `await ${loc}.hover();`];
    case 'fill':
      return [`await ${loc}.fill(${step.sensitive ? SECRET : ctx.input(step, i)});`];
    case 'press':
      return [loc ? `await ${loc}.press(${q(step.key)});` : `await page.keyboard.press(${q(step.key)});`];
    case 'check':
      return [`await ${loc}.check();`];
    case 'uncheck':
      return [`await ${loc}.uncheck();`];
    case 'select': {
      const v = Array.isArray(step.value) ? `[${step.value.map(q).join(', ')}]` : ctx.input(step, i);
      return [`await ${loc}.selectOption(${v});`];
    }
    case 'upload':
      return [`await ${loc}.setInputFiles([${step.value.map(q).join(', ')}]); // TODO: point these at real fixture files`];
    case 'drag':
      if (mousePath && step.from && step.to) {
        return [
          `await page.mouse.move(${step.from.x}, ${step.from.y});`,
          'await page.mouse.down();',
          ...mouseMoves(step.path),
          `await page.mouse.move(${step.to.x}, ${step.to.y}, { steps: 10 });`,
          'await page.mouse.up();',
        ];
      }
      return [`await ${loc}.dragTo(${ctx.loc(step.target, i)});`];
    case 'assertText':
      if (step.locator.startsWith('getByText(')) return [`await expect(${loc}).toBeVisible();`];
      return [`await expect(${loc}).toHaveText(${ctx.text(step.value, i)});`];
    case 'assertValue':
      return [`await expect(${loc}).toHaveValue(${step.sensitive ? SECRET : ctx.text(step.value, i)});`];
    case 'assertChecked':
      return [`await expect(${loc}).${step.value ? '' : 'not.'}toBeChecked();`];
    case 'assertVisible':
      return [`await expect(${loc}).toBeVisible();`];
    default:
      return [`// unsupported step: ${JSON.stringify(step)}`];
  }
}

export function generateTest(
  steps,
  { testName = 'recorded flow', viewport, mousePath = false, dynamic = true, uniqueText = false, startUrl } = {},
) {
  const ctx = makeContext(steps, { dynamic, uniqueText, startUrl: startUrl ?? steps.find((s) => s.action === 'goto')?.url });
  const usesExpect = steps.some((s) => s.action.startsWith('assert'));
  const lines = [`import { test${usesExpect ? ', expect' : ''} } from '@playwright/test';`, ''];

  const use = [];
  if (ctx.origin) use.push(`baseURL: process.env.BASE_URL ?? ${q(ctx.origin)}`);
  if (viewport?.width && viewport?.height) use.push(`viewport: { width: ${viewport.width}, height: ${viewport.height} }`);
  if (use.length) lines.push(`test.use({ ${use.join(', ')} });`, '');

  if (ctx.data.length) {
    if (ctx.data.some((e) => e.unique)) lines.push('const runId = Date.now().toString(36);', '');
    lines.push('const data = {');
    for (const e of ctx.data) {
      lines.push(`  ${e.key}: ${e.unique ? '`' + templateText(e.value) + '-${runId}`' : q(e.value)},`);
    }
    lines.push("  ...JSON.parse(process.env.E2E_DATA ?? '{}'),", '};', '');
  }

  lines.push(`test(${q(testName)}, async ({ page }) => {`);
  steps.forEach((step, i) => {
    for (const line of stepLines(step, i, ctx, { mousePath })) lines.push(`  ${line}`);
  });
  lines.push('});', '');
  return lines.join('\n');
}
