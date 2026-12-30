export const q = (s) =>
  "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";

const sameTarget = (a, b) =>
  a && b && a.locator && a.locator === b.locator && (a.frame ?? []).join() === (b.frame ?? []).join();

const pageOf = (step) => step.page ?? 'page';

// Steps live in session storage, which holds 10 MB in all, and base64 adds a third.
const UPLOAD_TOTAL_LIMIT = 4 * 1024 * 1024;
const decodedBytes = ({ data }) => (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);

export function attachFiles(steps, uploadId, files) {
  const total = [...steps.flatMap((s) => s.files ?? []), ...files].reduce((n, f) => n + decodedBytes(f), 0);
  if (total > UPLOAD_TOTAL_LIMIT) return steps;
  return steps.map((s) => (s.uploadId === uploadId ? { ...s, files } : s));
}

export function appendStep(steps, incoming) {
  const out = [...steps];
  let step = incoming;
  if (step.action.startsWith('assert')) {
    let reloads = 0;
    while (out.at(-1 - reloads)?.action === 'reload' && pageOf(out.at(-1 - reloads)) === pageOf(step)) reloads++;
    if (reloads >= 2) {
      out.splice(out.length - reloads, reloads);
      step = { ...step, retry: 'reload' };
    }
  }
  const last = out.at(-1);

  switch (step.action) {
    case 'upload':
      // Replaying the click would only open the system file chooser.
      if (last?.action === 'click' && sameTarget(last, step)) out.pop();
      break;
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

  const onOrigin = (url) => !!origin && (url === origin || url.startsWith(`${origin}/`));

  const known = (i) => data.filter((e) => e.index < i).sort((a, b) => b.value.length - a.value.length);

  return {
    data,
    origin,
    loc: (code, i, frame = [], pageVar = 'page') => {
      if (!code) return null;
      const frames = frame.map((f) => `${dynamicLocator(f, known(i))}.contentFrame().`).join('');
      return `${pageVar}.${frames}${dynamicLocator(code, known(i))}`;
    },
    text: (raw, i) => (dynamic ? dynamicLiteral(raw, known(i)) : q(raw)),
    value: (raw, i) => {
      const exact = dynamic && known(i).find((e) => e.value === raw);
      return exact ? `data.${exact.key}` : dynamic ? dynamicLiteral(raw, known(i)) : q(raw);
    },
    input: (step, i) => (byIndex.has(i) ? `data.${byIndex.get(i).key}` : q(step.value)),
    url: (url) => (onOrigin(url) ? q(url.slice(origin.length) || '/') : q(url)),
    urlMatcher: (url) => {
      if (!onOrigin(url)) return q(url);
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

function dialogLines(dialogs, i, ctx) {
  const [d, ...rest] = dialogs;
  const pg = pageOf(d);
  const answer = d.accept === false && d.kind !== 'alert'
    ? 'await dialog.dismiss();'
    : d.kind === 'prompt' ? `await dialog.accept(${ctx.text(d.value ?? '', i)});` : 'await dialog.accept();';
  const inner = [...(rest.length ? dialogLines(rest, i, ctx) : []), answer, `expect(dialog.message()).toBe(${ctx.text(d.message ?? '', i)});`];
  return [`${pg}.once('dialog', async (dialog) => {`, ...inner.map((line) => `  ${line}`), '});'];
}

function responseCheck(r, name) {
  const conds = [`r.url().includes(${q(r.path)})`, `r.request().method() === ${q(r.method)}`];
  if (r.operation && r.opSource === 'operationName') conds.push(`r.request().postDataJSON()?.operationName === ${q(r.operation)}`);
  else if (r.operation) conds.push(`(r.request().postData() ?? '').includes(${q(`mutation ${r.operation}`)})`);
  const after = [`expect((await ${name}).status()).toBeLessThan(400);`];
  if (r.opSource) after.push(`expect((await (await ${name}).json()).errors).toBeUndefined();`);
  return { conds: conds.join(' && '), after };
}

function stepLines(step, i, ctx) {
  const pg = pageOf(step);
  const loc = ctx.loc(step.locator, i, step.frame, pg);

  switch (step.action) {
    case 'goto':
      return [`await ${pg}.goto(${ctx.url(step.url)});`];
    case 'reload':
      return [`await ${pg}.reload();`];
    case 'dialog':
      return dialogLines([step], i, ctx);
    case 'closePage':
      return [`await ${pg}.close();`];
    case 'click':
      return [`await ${loc}.click(${clickOptions(step)});`];
    case 'dblclick':
      return [`await ${loc}.dblclick();`];
    case 'hover':
      return [`await ${loc}.hover();`];
    case 'fill':
      return [`await ${loc}.fill(${step.sensitive ? SECRET : ctx.input(step, i)});`];
    case 'press':
      return [loc ? `await ${loc}.press(${q(step.key)});` : `await ${pg}.keyboard.press(${q(step.key)});`];
    case 'check':
      return [`await ${loc}.check();`];
    case 'uncheck':
      return [`await ${loc}.uncheck();`];
    case 'select': {
      const v = Array.isArray(step.value) ? `[${step.value.map(q).join(', ')}]` : ctx.input(step, i);
      return [`await ${loc}.selectOption(${v});`];
    }
    case 'upload': {
      const names = `[${step.value.map(q).join(', ')}]`;
      if (!step.value.length) return [`await ${loc}.setInputFiles([]);`];
      if (step.files?.length !== step.value.length) {
        return [`await ${loc}.setInputFiles(${names}); // TODO: file contents were not copied; point these at real files`];
      }
      const payloads = step.value.map((name, n) =>
        `{ name: ${q(name)}, mimeType: ${q(step.files[n].mimeType)}, buffer: Buffer.from(${q(step.files[n].data)}, 'base64') }`);
      return [`await ${loc}.setInputFiles(${payloads.length === 1 ? payloads[0] : `[${payloads.join(', ')}]`});`];
    }
    case 'drag':
      return [`await ${loc}.dragTo(${ctx.loc(step.target, i, step.frame, pg)});`];
    case 'assertText':
      if (/(^|\.)getByText\([^)]*\)$/.test(step.locator)) return [`await expect(${loc}).toBeVisible();`];
      return [`await expect(${loc}).toHaveText(${ctx.text(step.value, i)});`];
    case 'assertValue':
      return [`await expect(${loc}).toHaveValue(${step.sensitive ? SECRET : ctx.value(step.value, i)});`];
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
      return [`await expect(${pg}).toHaveURL(${ctx.urlMatcher(step.value)});`];
    case 'assertTitle':
      return [`await expect(${pg}).toHaveTitle(${ctx.text(step.value, i)});`];
    default:
      return [`// unsupported step: ${JSON.stringify(step)}`];
  }
}

export const primaryTestIdAttribute = (list) =>
  String(list ?? '').split(/[\s,]+/).find((a) => /^[A-Za-z_][\w:.-]*$/.test(a)) ?? 'data-testid';

const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);

function wrappedLines(steps, i, ctx, names) {
  const step = steps[i];
  const pg = pageOf(step);
  const before = [];
  const after = [];

  const dialogs = [];
  for (let j = i + 1; steps[j]?.action === 'dialog'; j++) dialogs.push(steps[j]);
  if (dialogs.length && step.action !== 'dialog') before.push(...dialogLines(dialogs, i, ctx));

  if (step.opensPage) {
    before.push(`const ${step.opensPage}Promise = ${pg}.waitForEvent('popup');`);
    after.push(`${step.opensPage} = await ${step.opensPage}Promise;`);
  }
  for (const r of step.responses ?? []) {
    const base = r.operation ? `${lowerFirst(r.operation.replace(/\W/g, ''))}Response` : 'saveResponse';
    let name = base;
    for (let n = 2; names.has(name); n++) name = `${base}${n}`;
    names.add(name);
    const check = responseCheck(r, name);
    before.push(`const ${name} = ${pg}.waitForResponse((r) => ${check.conds});`);
    after.push(...check.after);
  }

  let body = stepLines(step, i, ctx);
  if (step.action.startsWith('assert') && step.retry) {
    body = [
      `await expect${step.soft ? '.soft' : ''}(async () => {`,
      ...(step.retry === 'reload' ? [`  await ${pg}.reload();`] : []),
      ...body.map((line) => `  ${line}`),
      '}).toPass({ timeout: 30_000 });',
    ];
  } else if (step.action.startsWith('assert') && step.soft) {
    body = body.map((line, n) => (n === 0 ? line.replace(/^await expect\(/, 'await expect.soft(') : line));
  }
  return [...before, ...body, ...after];
}

const isConsumedDialog = (steps, i) => {
  if (steps[i].action !== 'dialog') return false;
  let j = i - 1;
  while (steps[j]?.action === 'dialog') j--;
  return j >= 0;
};

export function generateTest(
  steps,
  { testName = 'recorded flow', dynamic = true, uniqueText = false, startUrl, testIdAttribute = 'data-testid', pinClock = false } = {},
) {
  const ctx = makeContext(steps, { dynamic, uniqueText, startUrl: startUrl ?? steps.find((s) => s.action === 'goto')?.url });
  const clock = pinClock ? steps.find((s) => s.action === 'goto' && s.clock)?.clock : null;
  const pages = [...new Set(steps.map((s) => s.opensPage).filter(Boolean))];

  const body = [];
  if (pages.length) body.push(`  let ${pages.map((p) => `${p}: Page`).join(', ')};`);
  if (clock) body.push(`  await page.clock.install({ time: new Date(${q(clock.time)}) });`);
  const names = new Set();
  let group = null;
  steps.forEach((step, i) => {
    if (isConsumedDialog(steps, i)) return;
    const stepGroup = step.group?.trim() || null;
    if (stepGroup !== group) {
      if (group) body.push('  });');
      if (stepGroup) body.push(`  await test.step(${q(stepGroup)}, async () => {`);
      group = stepGroup;
    }
    const indent = group ? '    ' : '  ';
    for (const line of wrappedLines(steps, i, ctx, names)) body.push(`${indent}${line}`);
  });
  if (group) body.push('  });');

  const imports = ['test'];
  if (body.some((line) => /\bexpect[.(]/.test(line))) imports.push('expect');
  if (pages.length) imports.push('type Page');
  const lines = [`import { ${imports.join(', ')} } from '@playwright/test';`, ''];

  const use = [];
  if (ctx.origin) use.push(`baseURL: process.env.BASE_URL ?? ${q(ctx.origin)}`);
  if (testIdAttribute !== 'data-testid' && steps.some((s) => /getByTestId\(/.test(`${s.locator} ${s.target ?? ''} ${(s.frame ?? []).join(' ')}`))) {
    use.push(`testIdAttribute: ${q(testIdAttribute)}`);
  }
  if (clock?.timezoneId) use.push(`timezoneId: ${q(clock.timezoneId)}`);
  if (use.length) lines.push(`test.use({ ${use.join(', ')} });`, '');

  if (ctx.data.length) {
    if (ctx.data.some((e) => e.unique)) lines.push('const runId = Date.now().toString(36);', '');
    lines.push('const data = {');
    for (const e of ctx.data) {
      lines.push(`  ${e.key}: ${e.unique ? '`' + templateText(e.value) + '-${runId}`' : q(e.value)},`);
    }
    lines.push("  ...JSON.parse(process.env.E2E_DATA ?? '{}'),", '};', '');
  }

  lines.push(`test(${q(testName)}, async ({ page }) => {`, ...body, '});', '');
  return lines.join('\n');
}

export function stepCodes(steps) {
  const ctx = makeContext(steps, { dynamic: false });
  return steps.map((step, i) =>
    step.action === 'upload'
      ? `${ctx.loc(step.locator, i, step.frame, pageOf(step))}.setInputFiles([${step.value.map(q).join(', ')}])`
      : stepLines(step, i, ctx).join(' ').replace(/^await /, ''));
}
