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

function stepLines(step, { mousePath }) {
  const loc = step.locator ? `page.${step.locator}` : null;
  const moves = mousePath ? mouseMoves(step.path) : [];

  switch (step.action) {
    case 'goto':
      return [`await page.goto(${q(step.url)});`];
    case 'reload':
      return ['await page.reload();'];
    case 'click':
      return [...moves, `await ${loc}.click(${clickOptions(step)});`];
    case 'dblclick':
      return [...moves, `await ${loc}.dblclick();`];
    case 'hover':
      return [...moves, `await ${loc}.hover();`];
    case 'fill':
      return [`await ${loc}.fill(${step.sensitive ? "process.env.E2E_PASSWORD ?? ''" : q(step.value)});`];
    case 'press':
      return [loc ? `await ${loc}.press(${q(step.key)});` : `await page.keyboard.press(${q(step.key)});`];
    case 'check':
      return [`await ${loc}.check();`];
    case 'uncheck':
      return [`await ${loc}.uncheck();`];
    case 'select': {
      const v = Array.isArray(step.value) ? `[${step.value.map(q).join(', ')}]` : q(step.value);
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
      return [`await ${loc}.dragTo(page.${step.target});`];
    case 'assertText':
      if (step.locator.startsWith('getByText(')) return [`await expect(${loc}).toBeVisible();`];
      return [`await expect(${loc}).toHaveText(${q(step.value)});`];
    case 'assertValue':
      return [`await expect(${loc}).toHaveValue(${step.sensitive ? "process.env.E2E_PASSWORD ?? ''" : q(step.value)});`];
    case 'assertChecked':
      return [`await expect(${loc}).${step.value ? '' : 'not.'}toBeChecked();`];
    case 'assertVisible':
      return [`await expect(${loc}).toBeVisible();`];
    default:
      return [`// unsupported step: ${JSON.stringify(step)}`];
  }
}

export function generateTest(steps, { testName = 'recorded flow', viewport, mousePath = false } = {}) {
  const usesExpect = steps.some((s) => s.action.startsWith('assert'));
  const lines = [`import { test${usesExpect ? ', expect' : ''} } from '@playwright/test';`, ''];
  if (viewport?.width && viewport?.height) {
    lines.push(`test.use({ viewport: { width: ${viewport.width}, height: ${viewport.height} } });`, '');
  }
  lines.push(`test(${q(testName)}, async ({ page }) => {`);
  for (const step of steps) {
    for (const line of stepLines(step, { mousePath })) lines.push(`  ${line}`);
  }
  lines.push('});', '');
  return lines.join('\n');
}
