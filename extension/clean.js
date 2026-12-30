const namesPassword = (text) => {
  const words = (text ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
  return /\b(password|passwd|pwd|passcode|passphrase)\d*\b(?! hint)/i.test(words);
};

// Only the element itself counts: getByTestId('password-form').getByLabel('Email') is an email box.
function targetOfLocator(locator = '') {
  const parts = locator.split(/\.(?=(?:getBy\w+|locator|frameLocator|nth|first|last|filter)\()/);
  while (parts.length > 1 && /^(nth|first|last|filter)\(/.test(parts.at(-1))) parts.pop();
  const last = parts.at(-1);
  return last.startsWith('locator(') ? last.split(/>>|\s+(?![^[\]]*\])/).at(-1) : last;
}

const targetOfSelector = (selector = '') => selector.split(' >> ').filter((part) => !part.startsWith('nth=')).at(-1);

const namedField = (step) =>
  step.field?.type === 'password' || step.type === 'password' ||
  (step.field?.type !== 'email' &&
    [step.field?.label, step.label, step.field?.name, step.name, targetOfLocator(step.locator), targetOfSelector(step.selector)].some(namesPassword));

const unquote = (raw) => {
  const text = raw.trim();
  if (/^'.*'$/.test(text)) return text.slice(1, -1).replace(/''/g, "'");
  if (!/^".*"$/.test(text)) return text;
  try {
    return JSON.parse(text.replace(/\\x([0-9a-f]{2})/gi, '\\u00$1'));
  } catch {
    return text.slice(1, -1);
  }
};

const FIELD_KEY = /^(?:textbox|searchbox|combobox|spinbutton)(?: ("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|\/(?:[^/\\]|\\.)*\/))?(?: \[[^\]]*\])*$/;

function parseLine(line) {
  const item = line.match(/^(\s*)- (.*)$/);
  if (!item) return null;
  const [, indent, body] = item;
  // Playwright wraps the whole key in quotes when the name holds characters such as ": ".
  const quoted = body.match(/^('(?:[^']|'')*')(?=:|$)(.*)$/);
  const [, key, rest] = quoted ?? body.match(/^((?:"(?:[^"\\]|\\.)*"|\/(?:[^/\\]|\\.)*\/|[^:])*)(.*)$/);
  return { indent: indent.length, key, rest, head: `${indent}- ${key}` };
}

function scrubSnapshot(yaml, isSecret) {
  const lines = yaml.split('\n');
  const out = [];
  let removed = 0;
  let field = null;
  const found = (raw, name) => {
    const value = unquote(raw);
    if (!value || !isSecret(value, name)) return false;
    removed++;
    return true;
  };
  const closeField = () => {
    if (field && out.length === field.at + 1) out[field.at] = out[field.at].replace(/:\s*$/, '');
    field = null;
  };

  for (const line of lines) {
    const parsed = parseLine(line);
    if (field && (!parsed || parsed.indent <= field.indent)) closeField();
    if (field && parsed.key === 'text' && found(parsed.rest.replace(/^:/, ''), field.name)) continue;
    const match = parsed && (parsed.key.startsWith("'") ? unquote(parsed.key) : parsed.key).match(FIELD_KEY);
    if (!match) {
      out.push(line);
      continue;
    }
    const name = match[1] ? unquote(match[1]) : '';
    const value = parsed.rest.replace(/^:/, '');
    if (!value.trim()) {
      if (parsed.rest) field = { indent: parsed.indent, name, at: out.length };
      out.push(line);
    } else out.push(found(value, name) ? parsed.head : line);
  }
  closeField();
  return { yaml: out.join('\n'), removed };
}

export function cleanSteps(steps = []) {
  const cleaned = structuredClone(steps);
  const secrets = new Set();
  let removed = 0;
  const remember = (value) => value.length >= 4 && secrets.add(value);
  const redact = (step) => {
    if (typeof step.value !== 'string' || !step.value) return;
    remember(step.value);
    step.value = '';
    step.sensitive = true;
    removed++;
  };
  const scrub = (step, isSecret) => {
    const result = scrubSnapshot(step.value, isSecret);
    step.value = result.yaml;
    removed += result.removed;
  };
  const valueSteps = cleaned.filter((s) => ['fill', 'assertValue'].includes(s.action));
  const snapshots = cleaned.filter((s) => s.action === 'assertAriaSnapshot' && typeof s.value === 'string');

  for (const s of valueSteps) if (s.sensitive || namedField(s)) redact(s);
  for (const s of snapshots) {
    scrub(s, (value, name) => {
      if (!namesPassword(name)) return false;
      remember(value);
      return true;
    });
  }
  for (const s of valueSteps) if (secrets.has(s.value)) redact(s);
  for (const s of snapshots) scrub(s, (value) => secrets.has(value));
  return { steps: cleaned, removed };
}
