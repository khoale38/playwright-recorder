export const q = (s) =>
  "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";

const sameTarget = (a, b) =>
  a && b && a.locator && a.locator === b.locator && (a.frame ?? []).join() === (b.frame ?? []).join();

export function appendStep(steps, step) {
  const out = [...steps];
  const last = out.at(-1);

  switch (step.action) {
    case 'fill': {
      const isPlainClick = (s) =>
        (s?.action === 'click' || s?.action === 'dblclick') && sameTarget(s, step) && !s.modifiers?.length && !s.button;
      while (isPlainClick(out.at(-1))) out.pop();
      if (out.at(-1)?.action === 'fill' && sameTarget(out.at(-1), step)) out.pop();
      break;
    }
    case 'dblclick':
      for (let i = 0; i < 2 && out.at(-1)?.action === 'click' && sameTarget(out.at(-1), step); i++) out.pop();
      break;
    case 'click':
      if (last?.action === 'hover' && sameTarget(last, step)) {
        out.pop();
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

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeValue = (value) => new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(value)}(?![A-Za-z0-9])`);

const templateText = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');

function dynamicLiteral(raw, entries) {
  let parts = [{ text: raw }];
  for (const e of entries) {
    if (e.value.length < MIN_SUBSTITUTION_LENGTH) continue;
    const re = wholeValue(e.value);
    parts = parts.flatMap((p) => {
      if (p.ref || !re.test(p.text)) return [p];
      return p.text
        .split(new RegExp(re.source, 'g'))
        .flatMap((text, i, arr) => (i < arr.length - 1 ? [{ text }, { ref: e.key }] : [{ text }]));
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

const regexLiteral = (s) => `/${escapeRegExp(s).replace(/\//g, '\\/')}/`;

function makeContext(steps, { dynamic, uniqueText, startUrl }) {
  const data = dynamic ? extractData(steps, { uniqueText }) : [];
  const byIndex = new Map(data.map((e) => [e.index, e]));
  const origin = dynamic && startUrl ? new URL(startUrl).origin : null;

  const known = (i) => data.filter((e) => e.index < i).sort((a, b) => b.value.length - a.value.length);

  return {
    data,
    origin,
    loc: (code, i, frame = []) => {
      if (!code) return null;
      const frames = frame.map((f) => `${dynamicLocator(f, known(i))}.contentFrame().`).join('');
      return `page.${frames}${dynamicLocator(code, known(i))}`;
    },
    text: (raw, i) => (dynamic ? dynamicLiteral(raw, known(i)) : q(raw)),
    input: (step, i) => (byIndex.has(i) ? `data.${byIndex.get(i).key}` : q(step.value)),
    url: (url) => (origin && url.startsWith(origin) ? q(url.slice(origin.length) || '/') : q(url)),
    urlMatcher: (url) => {
      if (!origin || !url.startsWith(origin)) return q(url);
      return regexLiteral(new URL(url).pathname);
    },
  };
}

function clickOptions(step) {
  const opts = [];
  if (step.button && step.button !== 'left') opts.push(`button: ${q(step.button)}`);
  if (step.modifiers?.length) opts.push(`modifiers: [${step.modifiers.map(q).join(', ')}]`);
  return opts.length ? `{ ${opts.join(', ')} }` : '';
}

const SECRET = "process.env.E2E_PASSWORD ?? ''";

function stepLines(step, i, ctx) {
  const loc = ctx.loc(step.locator, i, step.frame);

  switch (step.action) {
    case 'goto':
      return [`await page.goto(${ctx.url(step.url)});`];
    case 'reload':
      return ['await page.reload();'];
    case 'click':
      return [`await ${loc}.click(${clickOptions(step)});`];
    case 'dblclick':
      return [`await ${loc}.dblclick();`];
    case 'hover':
      return [`await ${loc}.hover();`];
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
      return [`await ${loc}.dragTo(${ctx.loc(step.target, i, step.frame)});`];
    case 'assertText':
      if (/(^|\.)getByText\([^)]*\)$/.test(step.locator)) return [`await expect(${loc}).toBeVisible();`];
      return [`await expect(${loc}).toHaveText(${ctx.text(step.value, i)});`];
    case 'assertValue':
      return [`await expect(${loc}).toHaveValue(${step.sensitive ? SECRET : ctx.text(step.value, i)});`];
    case 'assertChecked':
      return [`await expect(${loc}).${step.value ? '' : 'not.'}toBeChecked();`];
    case 'assertVisible':
      return [`await expect(${loc}).toBeVisible();`];
    case 'assertHidden':
      return [`await expect(${loc}).toBeHidden();`];
    case 'assertContainsText':
      return [`await expect(${loc}).toContainText(${ctx.text(step.value, i)});`];
    case 'assertEnabled':
      return [`await expect(${loc}).toBeEnabled();`];
    case 'assertDisabled':
      return [`await expect(${loc}).toBeDisabled();`];
    case 'assertEditable':
      return [`await expect(${loc}).toBeEditable();`];
    case 'assertFocused':
      return [`await expect(${loc}).toBeFocused();`];
    case 'assertEmpty':
      return [`await expect(${loc}).toBeEmpty();`];
    case 'assertAttribute':
      return [`await expect(${loc}).toHaveAttribute(${q(step.name)}, ${ctx.text(step.value, i)});`];
    case 'assertClass':
      return [`await expect(${loc}).toContainClass(${q(step.value)});`];
    case 'assertAccessibleName':
      return [`await expect(${loc}).toHaveAccessibleName(${ctx.text(step.value, i)});`];
    case 'assertCount':
      return [`await expect(${loc}).toHaveCount(${Number(step.value)});`];
    case 'assertAriaSnapshot':
      return [
        `await expect(${loc}).toMatchAriaSnapshot(\``,
        ...step.value.split('\n').map((line) => `  ${templateText(line)}`),
        '`);',
      ];
    case 'assertScreenshot':
      return [`await expect(${loc}).toHaveScreenshot();`];
    case 'assertURL':
      return [`await expect(page).toHaveURL(${ctx.urlMatcher(step.value)});`];
    case 'assertTitle':
      return [`await expect(page).toHaveTitle(${ctx.text(step.value, i)});`];
    default:
      return [`// unsupported step: ${JSON.stringify(step)}`];
  }
}

export const primaryTestIdAttribute = (list) =>
  String(list ?? '').split(/[\s,]+/).find((a) => /^[A-Za-z_][\w:.-]*$/.test(a)) ?? 'data-testid';

export function generateTest(
  steps,
  { testName = 'recorded flow', dynamic = true, uniqueText = false, startUrl, testIdAttribute = 'data-testid' } = {},
) {
  const ctx = makeContext(steps, { dynamic, uniqueText, startUrl: startUrl ?? steps.find((s) => s.action === 'goto')?.url });
  const usesExpect = steps.some((s) => s.action.startsWith('assert'));
  const lines = [`import { test${usesExpect ? ', expect' : ''} } from '@playwright/test';`, ''];

  const use = [];
  if (ctx.origin) use.push(`baseURL: process.env.BASE_URL ?? ${q(ctx.origin)}`);
  if (testIdAttribute !== 'data-testid' && steps.some((s) => /getByTestId\(/.test(`${s.locator} ${s.target ?? ''} ${(s.frame ?? []).join(' ')}`))) {
    use.push(`testIdAttribute: ${q(testIdAttribute)}`);
  }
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
  let group = null;
  steps.forEach((step, i) => {
    const stepGroup = step.group?.trim() || null;
    if (stepGroup !== group) {
      if (group) lines.push('  });');
      if (stepGroup) lines.push(`  await test.step(${q(stepGroup)}, async () => {`);
      group = stepGroup;
    }
    const indent = group ? '    ' : '  ';
    for (const line of stepLines(step, i, ctx)) lines.push(`${indent}${line}`);
  });
  if (group) lines.push('  });');
  lines.push('});', '');
  return lines.join('\n');
}

export function stepCodes(steps) {
  const ctx = makeContext(steps, { dynamic: false });
  return steps.map((step, i) => stepLines(step, i, ctx).join(' ').replace(/^await /, ''));
}

export function applyInputs(steps, changes) {
  let next = steps.map((s) => ({ ...s }));
  for (const [key, newValue] of Object.entries(changes)) {
    const i = Number(key);
    const old = next[i]?.value;
    if (typeof old !== 'string' || old === newValue) continue;
    next[i] = { ...next[i], value: newValue };
    if (old.length < MIN_SUBSTITUTION_LENGTH) continue;
    const pattern = new RegExp(wholeValue(old).source, 'g');
    const swap = (escape) => (v) => (typeof v === 'string' ? v.replace(pattern, () => escape(newValue)) : v);
    const plain = swap((s) => s);
    const inLocator = swap((s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
    const inSelector = swap((s) => JSON.stringify(s).slice(1, -1));
    next = next.map((s, j) =>
      j <= i
        ? s
        : {
            ...s,
            value: Array.isArray(s.value) ? s.value : plain(s.value),
            locator: inLocator(s.locator),
            selector: inSelector(s.selector),
            target: inLocator(s.target),
            targetSelector: inSelector(s.targetSelector),
            frame: s.frame?.map(inLocator),
            frameSelectors: s.frameSelectors?.map(inSelector),
            alternatives: s.alternatives?.map((a) => ({ ...a, locator: inLocator(a.locator), selector: inSelector(a.selector) })),
          },
    );
  }
  return next;
}
