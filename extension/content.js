(() => {
  if (window.__pwRecorderLoaded && window.__pwRecorderAlive?.()) return;
  window.__pwRecorderLoaded = true;
  window.__pwRecorderAlive = () => !!chrome.runtime?.id;
  document.querySelectorAll('pw-recorder-overlay, pw-recorder-result').forEach((el) => el.remove());

  const DEFAULT_TEST_ID_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'];
  const INTERACTIVE_BASE = [
    'button', 'a[href]', 'input', 'select', 'textarea', 'summary', 'label',
    '[role=button]', '[role=link]', '[role=checkbox]', '[role=radio]', '[role=tab]', '[role=menuitem]',
    '[role=menuitemcheckbox]', '[role=menuitemradio]', '[role=option]', '[role=switch]', '[role=combobox]',
    '[role=textbox]', '[role=treeitem]', '[contenteditable=""]', '[contenteditable=true]',
  ];
  let testIdAttrs = DEFAULT_TEST_ID_ATTRS;
  const buildInteractive = () => [...INTERACTIVE_BASE, ...testIdAttrs.map((a) => `[${a}]`)].join(',');
  let interactiveSelector = buildInteractive();

  function applyTestIdAttrs(value) {
    const list = String(value ?? '').split(/[\s,]+/).filter((a) => /^[A-Za-z_][\w:.-]*$/.test(a));
    testIdAttrs = list.length ? list : DEFAULT_TEST_ID_ATTRS;
    interactiveSelector = buildInteractive();
    pwEngine = undefined;
  }

  let pwEngine;

  function playwrightEngine() {
    if (pwEngine === undefined) {
      try {
        pwEngine = new globalThis.__pwInjectedScriptClass(window, {
          isUnderTest: false,
          sdkLanguage: 'javascript',
          testIdAttributeName: testIdAttrs[0],
          stableRafCount: 1,
          browserName: 'chromium',
          customEngines: [],
        });
      } catch (err) {
        console.warn('[pw-recorder] Playwright selector engine unavailable, using fallback', err);
        pwEngine = null;
      }
    }
    return pwEngine;
  }
  const NAME_FROM_CONTENT = new Set([
    'button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'option', 'heading', 'cell', 'columnheader', 'rowheader', 'switch', 'treeitem', 'tooltip',
  ]);
  const TEXT_INPUT_TYPES = new Set([
    '', 'text', 'email', 'password', 'search', 'tel', 'url', 'number', 'date', 'time',
    'datetime-local', 'month', 'week', 'color', 'range',
  ]);
  const SPECIAL_KEYS = new Set([
    'Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'Backspace', 'Delete', 'PageUp', 'PageDown', 'Home', 'End', ' ',
  ]);

  let recording = false;
  let options = {};

  const q = (s) =>
    "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";
  const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
  const cssAttr = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

  const isTop = window.top === window;
  const FRAME_MSG = '__pwRecorderFrame';
  const UNKNOWN_FRAME = { locators: ["locator('iframe').first()"], selectors: ['iframe >> nth=0'] };
  const selectorByLocator = new Map();
  const elementByLocator = new Map();

  function remember(pw, selector, el) {
    const locator = pw.utils.asLocator('javascript', selector);
    selectorByLocator.set(locator, selector);
    if (el) elementByLocator.set(locator, new WeakRef(el));
    return locator;
  }

  function locatorHealth(selector, locator) {
    const reasons = [];
    let level = 'ok';
    const warn = (reason) => {
      reasons.push(reason);
      level = 'warn';
    };
    const info = (reason) => {
      reasons.push(reason);
      if (level === 'ok') level = 'info';
    };
    if (/>> nth=|\.nth\(|\.first\(\)|\.last\(\)/.test(`${selector} ${locator}`)) warn('depends on element order (nth)');
    if (/:nth-(child|of-type)\(/.test(selector)) warn('depends on page structure (CSS position)');
    else if (!/internal:/.test(selector) && /[a-z\])]\s*>\s*[a-z]/i.test(selector)) warn('CSS path tied to page structure');
    const last = selector.split(' >> ').pop();
    if (/^[a-z][a-z0-9-]*$/i.test(last)) warn(`matches by tag name "${last}" only`);
    if (/^internal:role=[a-z]+$/i.test(last)) info('role without a name: breaks if another element with this role appears');
    const id = selector.match(/#([\w-]+)/);
    if (id && /\d{3,}|[a-f0-9]{10,}/i.test(id[1])) warn(`id "${id[1]}" looks auto-generated`);
    const text = selector.match(/internal:(?:has-)?text="((?:[^"\\]|\\.)*)"([is])?/);
    if (text) {
      const value = text[1].replace(/\\(.)/g, '$1');
      if (/\d/.test(value)) warn(`text "${value}" contains data that can differ between runs or environments`);
      else if (text[2] !== 's' && value.length <= 12) warn(`short text "${value}" matches substrings and may match other elements on other screens`);
      else info('depends on visible text');
    }
    return { level, reasons };
  }

  function alternativesFor(el, pw, current) {
    const found = [];
    const tries = [
      () => pw.generateSelectorSimple(el),
      () => pw.generateSelector(el, { testIdAttributeName: testIdAttrs[0], forTextExpect: true }).selector,
      () => pw.generateSelector(el, { testIdAttributeName: testIdAttrs[0], noText: true }).selector,
      () => pw.generateSelector(el, { testIdAttributeName: testIdAttrs[0], omitInternalEngines: true }).selector,
    ];
    for (const attempt of tries) {
      try {
        const selector = attempt();
        if (selector === current || found.some((a) => a.selector === selector)) continue;
        const matches = pw.querySelectorAll(pw.parseSelector(selector), document);
        if (matches.length !== 1 || matches[0] !== el) continue;
        const locator = pw.utils.asLocator('javascript', selector);
        found.push({ locator, selector, health: locatorHealth(selector, locator) });
      } catch {}
    }
    const rank = { ok: 0, info: 1, warn: 2 };
    return found.sort((a, b) => rank[a.health.level] - rank[b.health.level]);
  }
  let framePathPromise = null;

  // Pages can read and forge window messages, so those only carry ids. Content goes through the extension.
  const relayed = new Map();
  const relayWaiters = new Map();
  const relay = (key, data) => chrome.runtime.sendMessage({ type: 'frame-relay', key, data });

  function receiveRelay(key, timeout) {
    if (relayed.has(key)) {
      const data = relayed.get(key);
      relayed.delete(key);
      return Promise.resolve(data);
    }
    return new Promise((resolve) => {
      const done = (data) => {
        clearTimeout(timer);
        relayWaiters.delete(key);
        resolve(data);
      };
      const timer = setTimeout(done, timeout);
      relayWaiters.set(key, done);
    });
  }

  async function requestFramePath() {
    const id = Math.random().toString(36).slice(2);
    const path = receiveRelay(`path:${id}`, 2000);
    window.parent.postMessage({ [FRAME_MSG]: 'whoami', id }, '*');
    return (await path) ?? UNKNOWN_FRAME;
  }

  const framePath = () =>
    (framePathPromise ??= isTop ? Promise.resolve({ locators: [], selectors: [] }) : requestFramePath());

  addEventListener('message', async (e) => {
    if (e.data?.[FRAME_MSG] !== 'whoami' || !e.source) return;
    const iframe = [...document.querySelectorAll('iframe, frame')].find((f) => f.contentWindow === e.source);
    if (!iframe) return;
    const parent = await framePath();
    const locator = locatorFor(iframe);
    const locators = [...parent.locators, locator];
    const selectors = [...parent.selectors, selectorByLocator.get(locator) ?? 'iframe'];
    relay(`path:${e.data.id}`, { locators, selectors }).catch(() => {});
  });

  function send(step, { quiet = false } = {}) {
    lastHoverLocator = step.action === 'hover' ? step.locator : null;
    const withSelectors = {
      ...step,
      selector: step.selector ?? selectorByLocator.get(step.locator),
      targetSelector: step.target ? selectorByLocator.get(step.target) : undefined,
    };
    if (withSelectors.selector) {
      withSelectors.health = locatorHealth(withSelectors.selector, step.locator);
      const el = elementByLocator.get(step.locator)?.deref();
      const pw = playwrightEngine();
      if (el?.isConnected && pw && !['assertCount', 'assertAriaSnapshot'].includes(step.action)) {
        withSelectors.alternatives = alternativesFor(el, pw, withSelectors.selector);
      }
      if (withSelectors.health.level === 'warn' && !quiet) toast(`⚠ ${step.locator}: ${withSelectors.health.reasons[0]}`);
    }
    return framePath()
      .then(({ locators, selectors }) => {
        const full = locators.length ? { ...withSelectors, frame: locators, frameSelectors: selectors } : withSelectors;
        return chrome.runtime.sendMessage({ type: 'step', step: full });
      })
      .catch(() => {});
  }


  const MAX_UPLOAD_BYTES = 1024 * 1024;
  const MAX_SELECTION_BYTES = 4 * MAX_UPLOAD_BYTES;

  const readFile = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ mimeType: file.type || 'application/octet-stream', data: reader.result.slice(reader.result.indexOf(',') + 1) });
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });

  function recordUpload(el) {
    const files = [...el.files];
    const uploadId = Math.random().toString(36).slice(2);
    const keep = options.embedFiles !== false && !el.webkitdirectory && files.length && files.every((f) => f.size <= MAX_UPLOAD_BYTES) &&
      files.reduce((n, f) => n + f.size, 0) <= MAX_SELECTION_BYTES;
    // Read now: the page may empty the input as soon as this event reaches it.
    const reading = keep ? Promise.all(files.map(readFile)) : null;
    const sent = send({ action: 'upload', locator: locatorFor(el), value: files.map((f) => f.name), uploadId });
    if (!reading) {
      if (files.length) toast('⚠ The uploaded file was not copied into the test (over 1 MB a file or 4 MB in all, a folder, or copying is off).');
      return;
    }
    Promise.all([reading, sent])
      .then(([contents]) => chrome.runtime.sendMessage({ type: 'upload-content', uploadId, files: contents }))
      .then((res) => res?.kept === false && toast('⚠ The uploaded file was not copied: this recording already holds 4 MB of files.'))
      .catch(() => toast('⚠ The uploaded file could not be read, so the test will need it added by hand.'));
  }

  function isHidden(el) {
    if (el.closest('[aria-hidden="true"]')) return true;
    const style = getComputedStyle(el);
    if (style.display === 'contents') return false;
    if (typeof el.checkVisibility === 'function') {
      return !el.checkVisibility({ visibilityProperty: true });
    }
    return style.display === 'none' || style.visibility === 'hidden';
  }

  function implicitRole(el) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    switch (tag) {
      case 'button': return 'button';
      case 'a': case 'area': return el.hasAttribute('href') ? 'link' : null;
      case 'input':
        if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
        if (type === 'checkbox') return 'checkbox';
        if (type === 'radio') return 'radio';
        if (type === 'range') return 'slider';
        if (type === 'number') return 'spinbutton';
        if (type === 'search') return el.hasAttribute('list') ? 'combobox' : 'searchbox';
        if (['', 'text', 'email', 'tel', 'url'].includes(type)) return el.hasAttribute('list') ? 'combobox' : 'textbox';
        return null;
      case 'textarea': return 'textbox';
      case 'select': return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
      case 'option': return 'option';
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return 'heading';
      case 'img': return el.getAttribute('alt') === '' ? 'presentation' : 'img';
      case 'dialog': return 'dialog';
      case 'nav': return 'navigation';
      case 'li': return 'listitem';
      case 'td': return 'cell';
      case 'th': return 'columnheader';
      case 'tr': return 'row';
      default: return null;
    }
  }

  const roleOf = (el) => (el.getAttribute('role') || '').trim().split(/\s+/)[0] || implicitRole(el);

  const parentDeep = (el) => el.parentElement ?? el.getRootNode()?.host ?? null;

  function flatChildren(node) {
    if (node.tagName === 'SLOT') {
      const assigned = node.assignedNodes({ flatten: true });
      return assigned.length ? assigned : node.childNodes;
    }
    return node.childNodes;
  }

  function flatText(node) {
    let out = '';
    for (const n of flatChildren(node)) {
      if (n.nodeType === Node.TEXT_NODE) out += n.data;
      else if (n.nodeType === Node.ELEMENT_NODE && !['SCRIPT', 'STYLE', 'TEMPLATE'].includes(n.tagName)) out += flatText(n);
    }
    return out;
  }

  function textFromContent(el) {
    let out = '';
    for (const node of flatChildren(el)) {
      if (node.nodeType === Node.TEXT_NODE) out += node.data;
      else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.tagName === 'SLOT') {
          out += ' ' + textFromContent(node) + ' ';
          continue;
        }
        if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(node.tagName) || isHidden(node)) continue;
        if (node.hasAttribute('aria-label')) out += ' ' + node.getAttribute('aria-label') + ' ';
        else if (node.tagName === 'IMG') out += ' ' + (node.getAttribute('alt') || '') + ' ';
        else out += ' ' + textFromContent(node) + ' ';
      }
    }
    return out;
  }

  function idsText(ids) {
    return norm(ids.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map((n) => textFromContent(n)).join(' '));
  }

  function labelText(el) {
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) return idsText(labelledby);
    if (el.getAttribute('aria-label')) return norm(el.getAttribute('aria-label'));
    if (el.labels?.length) {
      return norm([...el.labels].map((l) => {
        const clone = l.cloneNode(true);
        clone.querySelectorAll('input,select,textarea').forEach((c) => c.remove());
        return clone.textContent;
      }).join(' '));
    }
    return '';
  }

  function accName(el, role = roleOf(el)) {
    const label = labelText(el);
    if (label) return label;
    const tag = el.tagName;
    if (tag === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type)) {
      return norm(el.value) || (el.type === 'submit' ? 'Submit' : el.type === 'reset' ? 'Reset' : '');
    }
    if (tag === 'INPUT' && el.type === 'image') return norm(el.alt);
    if (tag === 'IMG') return norm(el.getAttribute('alt'));
    if (NAME_FROM_CONTENT.has(role)) {
      const text = norm(textFromContent(el));
      if (text) return text;
    }
    return norm(el.getAttribute('title'));
  }


  const testIdOf = (el) => {
    for (const attr of testIdAttrs) {
      const value = el.getAttribute(attr);
      if (value) return { attr, value };
    }
    return null;
  };

  const isStableId = (id) => id && !/\d{3,}|^[:_-]|:r\w+:|^ember|^react|^mui-|^radix-/i.test(id);

  const nameMatches = (actual, wanted, exact) =>
    exact ? actual === wanted : actual.toLowerCase().includes(wanted.toLowerCase());

  function shortenName(name) {
    if (name.length <= 50) return name;
    const cut = name.slice(0, 50);
    return cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : 50);
  }

  let deepCache = null;

  function deepAll(root) {
    const hit = deepCache?.get(root);
    if (hit) return hit;
    const out = [];
    const visit = (r) => {
      for (const el of r.querySelectorAll('*')) {
        out.push(el);
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    if (root.shadowRoot) visit(root.shadowRoot);
    visit(root);
    deepCache?.set(root, out);
    return out;
  }

  const deepQuery = (root, sel) => deepAll(root).filter((e) => e.matches(sel));
  const all = deepAll;

  function matchByRole(root, role, name, exact) {
    const out = [];
    for (const e of all(root)) {
      if (roleOf(e) !== role || isHidden(e)) continue;
      if (nameMatches(accName(e, role), name, exact)) out.push(e);
    }
    return out;
  }

  function matchByLabel(root, text) {
    const t = text.toLowerCase();
    return deepQuery(root, 'input,select,textarea,[aria-label],[aria-labelledby]').filter((e) =>
      labelText(e).toLowerCase().includes(t),
    );
  }

  function matchByText(root, text) {
    return [...all(root)].filter((e) => {
      if (['SCRIPT', 'STYLE', 'HEAD', 'TITLE'].includes(e.tagName)) return false;
      if (norm(flatText(e)) !== text) return false;
      return ![...e.children].some((c) => norm(flatText(c)) === text);
    });
  }

  const matchByAttr = (root, attr, value) => deepQuery(root, `[${attr}="${cssAttr(value)}"]`);

  function candidates(el) {
    const out = [];
    const tid = testIdOf(el);
    if (tid) {
      const code = tid.attr === 'data-testid' ? `getByTestId(${q(tid.value)})` : `locator(${q(`[${tid.attr}="${cssAttr(tid.value)}"]`)})`;
      out.push({ code, match: (root) => matchByAttr(root, tid.attr, tid.value) });
    }

    const role = roleOf(el);
    const name = role ? accName(el, role) : '';
    if (role && name) {
      const short = shortenName(name);
      out.push({ code: `getByRole(${q(role)}, { name: ${q(short)} })`, match: (root) => matchByRole(root, role, short, false) });
      out.push({ code: `getByRole(${q(role)}, { name: ${q(name)}, exact: true })`, match: (root) => matchByRole(root, role, name, true) });
    }

    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      const label = labelText(el);
      if (label) out.push({ code: `getByLabel(${q(label)})`, match: (root) => matchByLabel(root, label) });
      const ph = el.getAttribute('placeholder');
      if (ph) out.push({ code: `getByPlaceholder(${q(ph)})`, match: (root) => matchByAttr(root, 'placeholder', ph) });
    }

    const alt = el.getAttribute('alt');
    if (alt) out.push({ code: `getByAltText(${q(alt)})`, match: (root) => matchByAttr(root, 'alt', alt) });
    const title = el.getAttribute('title');
    if (title) out.push({ code: `getByTitle(${q(title)})`, match: (root) => matchByAttr(root, 'title', title) });

    const text = norm(flatText(el));
    const controls = 'button, a[href], input, select, textarea, [role=button], [role=link]';
    const wrapsControls = el.querySelector(controls) || el.shadowRoot?.querySelector(controls);
    if (text && text.length <= 80 && !wrapsControls && !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      out.push({ code: `getByText(${q(text)}, { exact: true })`, match: (root) => matchByText(root, text) });
    }

    if (el.id && isStableId(el.id)) {
      const sel = `#${CSS.escape(el.id)}`;
      out.push({ code: `locator(${q(sel)})`, match: (root) => deepQuery(root, sel) });
    }
    const nameAttr = el.getAttribute('name');
    if (nameAttr && /^(INPUT|SELECT|TEXTAREA|BUTTON|IFRAME|FRAME)$/.test(el.tagName)) {
      const sel = `${el.tagName.toLowerCase()}[name="${cssAttr(nameAttr)}"]`;
      out.push({ code: `locator(${q(sel)})`, match: (root) => deepQuery(root, sel) });
    }
    return out;
  }

  function uniqueIn(root, el) {
    for (const c of candidates(el)) {
      const found = c.match(root);
      if (found.length === 1 && found[0] === el) return c.code;
    }
    return null;
  }

  function scopeFor(el) {
    for (let cur = parentDeep(el); cur && cur !== document.body; cur = parentDeep(cur)) {
      const tid = testIdOf(cur);
      const hasId = cur.id && isStableId(cur.id);
      if (!tid && !hasId) continue;
      const scopeCode = uniqueIn(document, cur);
      if (!scopeCode) continue;
      const inner = uniqueIn(cur, el);
      if (inner) return `${scopeCode}.${inner}`;
    }
    return null;
  }

  function cssPath(el) {
    const parts = [];
    for (let cur = el; cur && cur.nodeType === 1 && cur !== document.documentElement; cur = cur.parentElement) {
      if (cur.id && isStableId(cur.id)) {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        break;
      }
      const tid = testIdOf(cur);
      if (tid && cur !== el) {
        parts.unshift(`[${tid.attr}="${cssAttr(tid.value)}"]`);
        break;
      }
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === cur.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      if (deepQuery(document, parts.join(' > ')).length === 1) break;
    }
    return parts.join(' > ');
  }

  function nearTestIdScope(el) {
    let cur = parentDeep(el);
    for (let depth = 0; cur && cur !== document.body && depth < 3; depth++, cur = parentDeep(cur)) {
      if (!testIdOf(cur)) continue;
      const scopeCode = uniqueIn(document, cur);
      const inner = scopeCode && uniqueIn(cur, el);
      if (inner) return `${scopeCode}.${inner}`;
    }
    return null;
  }

  function locatorFor(el) {
    const pw = playwrightEngine();
    if (pw) {
      try {
        return remember(pw, pw.generateSelectorSimple(el), el);
      } catch (err) {
        console.warn('[pw-recorder] Playwright could not generate a locator, using fallback', err);
      }
    }
    return fallbackLocatorFor(el);
  }

  function fallbackLocatorFor(el) {
    deepCache = new Map();
    try {
      return computeLocator(el);
    } finally {
      deepCache = null;
    }
  }

  function computeLocator(el) {
    if (testIdOf(el)) {
      const own = uniqueIn(document, el);
      if (own) return own;
    }
    const near = nearTestIdScope(el);
    if (near) return near;
    const direct = uniqueIn(document, el);
    if (direct) return direct;
    const scoped = scopeFor(el);
    if (scoped) return scoped;

    for (const c of candidates(el)) {
      const found = c.match(document);
      const idx = found.indexOf(el);
      if (idx >= 0 && found.length <= 10 && !c.code.startsWith('locator(')) {
        return idx === 0 ? `${c.code}.first()` : `${c.code}.nth(${idx})`;
      }
    }
    return `locator(${q(cssPath(el))})`;
  }

  const SHADOW_CONTROLS = [
    'button', 'a[href]', 'input', 'select', 'textarea', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    '[role=button]', '[role=link]', '[role=checkbox]', '[role=radio]', '[role=tab]', '[role=menuitem]',
    '[role=option]', '[role=switch]', '[role=combobox]', '[role=textbox]', '[role=searchbox]', '[role=heading]',
  ].join(',');

  function innerControl(host) {
    if (!host.shadowRoot || !host.tagName.includes('-')) return null;
    const found = host.shadowRoot.querySelectorAll(SHADOW_CONTROLS);
    return found.length === 1 ? found[0] : null;
  }

  function normalizeTarget(node) {
    let el = node instanceof Element ? node : node?.parentElement;
    while (el?.tagName === 'SLOT') el = parentDeep(el);
    return el;
  }

  function actionTarget(node) {
    const el = normalizeTarget(node);
    if (!el) return document.body;
    if (el.tagName === 'OPTION') return el.closest('select') ?? el;
    let depth = 0;
    let leftShadow = false;
    for (let cur = el; cur && cur !== document.body && cur !== document.documentElement; depth++) {
      if (cur.matches(interactiveSelector)) return cur;
      const inner = depth <= 2 && !leftShadow ? innerControl(cur) : null;
      if (inner) return inner;
      leftShadow = !cur.parentElement;
      cur = parentDeep(cur);
    }
    return el;
  }

  const deepTarget = (e) => normalizeTarget(e.composedPath?.()[0] ?? e.target);

  function isBlankClick(el) {
    if (el.matches(interactiveSelector) || testIdOf(el)) return false;
    if (getComputedStyle(el).cursor === 'pointer') return false;
    return ![...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim());
  }

  const opensSomething = (el) =>
    el.matches(interactiveSelector) || !!el.closest('[aria-haspopup]:not([aria-haspopup=false]), [aria-expanded]');

  const isTextEntry = (el) =>
    (el.tagName === 'INPUT' && TEXT_INPUT_TYPES.has((el.type || '').toLowerCase())) ||
    el.tagName === 'TEXTAREA' ||
    el.isContentEditable;

  const shownPasswords = new WeakSet();
  const namesPassword = (text) => {
    const words = (text ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
    return /\b(password|passwd|pwd|passcode|passphrase)\d*\b(?! hint)/i.test(words);
  };
  const isSecret = (el) =>
    el.type === 'password' || shownPasswords.has(el) || /(current|new)-password/.test(el.autocomplete ?? '') ||
    (['text', 'search', 'tel', 'url', 'number', 'textarea'].includes(el.type) && [el.name, el.id, el.placeholder, labelText(el)].some(namesPassword));

  const isCheckable = (el) => el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio');

  function labelsCheckable(el) {
    const label = el.tagName === 'LABEL' ? el : el.closest('label');
    return !!label?.control && isCheckable(label.control);
  }

  const fieldInfo = (el) => ({
    type: el.isContentEditable ? 'contenteditable' : (el.getAttribute('type') || el.tagName).toLowerCase(),
    label: labelText(el) || el.getAttribute('placeholder') || el.getAttribute('name') || el.id || '',
  });

  const modifiersOf = (e) => ['Control', 'Meta', 'Shift'].filter((m) => e.getModifierState(m));


  let pointer = null;
  let pointerActive = false;
  const pendingHidden = new Map();
  let hiddenWatch = null;

  let mutationCount = 0;
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.attributeName === 'type') {
        if (m.oldValue?.toLowerCase() === 'password') shownPasswords.add(m.target);
      } else mutationCount += m.type === 'childList' ? m.addedNodes.length : 1;
    }
    if (pendingHidden.size) checkPendingHidden();
  }).observe(document, {
    childList: true, subtree: true, attributes: true, attributeOldValue: true,
    attributeFilter: ['style', 'class', 'hidden', 'aria-expanded', 'open', 'type'],
  });

  let hoverEl = null;
  let hoverTimer = null;
  let lastHoverLocator = null;

  function trackHover(e) {
    if (!options.hover) return;
    const el = actionTarget(deepTarget(e));
    if (el === hoverEl) return;
    hoverEl = el;
    clearTimeout(hoverTimer);
    const before = mutationCount;
    hoverTimer = setTimeout(() => {
      if (!recording || mutationCount === before || el === document.body || el === document.documentElement || isGone(el)) return;
      if (!opensSomething(el)) return;
      const r = el.getBoundingClientRect();
      if (r.width * r.height > innerWidth * innerHeight * 0.4) return;
      const locator = locatorFor(el);
      if (locator !== lastHoverLocator) send({ action: 'hover', locator });
    }, 600);
  }

  let down = null;
  let suppressClickUntil = 0;
  let lastLabelClick = null;


  let overlay = null;

  function mountOverlay() {
    if (overlay) return;
    const host = document.createElement('pw-recorder-overlay');
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .cursor{position:fixed;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;
          background:rgba(255,64,64,.35);border:2px solid rgba(255,64,64,.9);transition:transform .08s;left:-50px;top:-50px}
        .cursor.down{transform:scale(.7)}
        .ripple{position:fixed;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;
          border:3px solid #1a73e8;animation:r .5s ease-out forwards}
        .ripple.assert{border-color:#188038}
        @keyframes r{to{transform:scale(4);opacity:0}}
        .badge{position:fixed;bottom:10px;left:50%;transform:translateX(-50%);font:600 12px/1 system-ui,sans-serif;color:#fff;
          background:rgba(217,48,37,.92);padding:6px 10px;border-radius:12px;box-shadow:0 1px 4px rgba(0,0,0,.3)}
        .badge span{font-weight:400;opacity:.85;margin-left:6px}
        .badge.compact span{display:none}
        .pending{position:fixed;outline:2px dashed #e37400;outline-offset:2px;border-radius:2px}
        .picker{position:fixed;pointer-events:auto;width:320px;max-height:340px;display:flex;flex-direction:column;
          background:#fff;color:#1f1f1f;border:1px solid #dadce0;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.25);
          font:13px system-ui,sans-serif;overflow:hidden}
        .picker input{margin:8px;padding:6px 8px;border:1px solid #dadce0;border-radius:6px;font:inherit;outline:none}
        .picker ul{list-style:none;margin:0;padding:0 0 6px;overflow:auto}
        .picker li{padding:5px 12px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .picker li.active,.picker li:hover{background:#e8f0fe}
        .toast{position:fixed;left:50%;bottom:44px;transform:translateX(-50%);max-width:min(640px,90vw);padding:8px 12px;
          border-radius:8px;background:#3c2a00;color:#fde293;font:12px/1.4 system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.3)}
        .flash{position:fixed;outline:3px solid #188038;outline-offset:2px;border-radius:2px;animation:f .8s forwards}
        .flash.bad{outline-color:#d93025;animation-duration:2.5s}
        .toast.result{white-space:pre-line;background:#0d3b1e;color:#ceead6}
        .toast.result.bad{background:#5c1a14;color:#fad2cf}
        @keyframes f{to{opacity:0}}
      </style>
      ${isTop ? '<div class="badge">● REC<span class="hint"></span></div>' : ''}
      <div class="cursor"></div>`;
    (document.documentElement || document).appendChild(host);
    overlay = { host, root, cursor: root.querySelector('.cursor'), hint: root.querySelector('.hint') };
    const badge = root.querySelector('.badge');
    if (badge) setTimeout(() => badge.classList.add('compact'), 6000);
  }

  function unmountOverlay() {
    overlay?.host.remove();
    overlay = null;
  }

  function toast(message, { className = '', ms = 4500 } = {}) {
    if (!overlay) return;
    if (className) overlay.root.querySelectorAll('.toast.result').forEach((t) => t.remove());
    const el = document.createElement('div');
    el.className = `toast ${className}`.trim();
    el.textContent = message;
    overlay.root.appendChild(el);
    setTimeout(() => el.remove(), ms);
  }

  function ripple(x, y, cls = '') {
    if (!overlay) return;
    const r = document.createElement('div');
    r.className = `ripple ${cls}`;
    r.style.left = `${x}px`;
    r.style.top = `${y}px`;
    overlay.root.appendChild(r);
    setTimeout(() => r.remove(), 600);
  }

  function flash(el, bad = false) {
    if (!overlay) return;
    const rect = el.getBoundingClientRect();
    const f = document.createElement('div');
    f.className = bad ? 'flash bad' : 'flash';
    Object.assign(f.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    overlay.root.appendChild(f);
    setTimeout(() => f.remove(), bad ? 2600 : 900);
  }


  function updateBadge() {
    if (!overlay?.hint) return;
    const keys = options.shortcuts ?? {};
    const parts = ['Alt+click: text', 'Alt+Shift+click: more'];
    if (keys['assert-visible']) parts.push(`${keys['assert-visible']}: visible`);
    if (keys['assert-hidden']) parts.push(`${keys['assert-hidden']}: hidden`);
    if (keys['recheck-inputs']) parts.push(`${keys['recheck-inputs']}: recheck typed values`);
    if (!keys['assert-visible'] && !keys['assert-hidden']) parts.push('bind visible/hidden keys in chrome://extensions/shortcuts');
    if (pendingHidden.size) parts.push(`waiting for ${pendingHidden.size} to hide`);
    overlay.hint.textContent = parts.join(' · ');
    if (pendingHidden.size) overlay.hint.parentElement.classList.remove('compact');
  }

  function elementUnderPointer() {
    if (!pointer) return null;
    const el = document.elementFromPoint(pointer.x, pointer.y);
    if (!el || el === document.documentElement || el === document.body) return null;
    return /^(IFRAME|FRAME)$/.test(el.tagName) ? null : el;
  }

  function isGone(el) {
    if (!el.isConnected || isHidden(el)) return true;
    const r = el.getBoundingClientRect();
    return r.width === 0 || r.height === 0;
  }

  function placeMarker(marker, el) {
    const r = el.getBoundingClientRect();
    Object.assign(marker.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  function assertVisibleAtPointer() {
    const el = elementUnderPointer();
    if (!el) return;
    send({ action: 'assertVisible', locator: locatorFor(el) });
    flash(el);
  }

  function armHiddenAtPointer() {
    const el = elementUnderPointer();
    if (!el || !overlay) return;
    const armed = [...pendingHidden.keys()].find((k) => k === el || k.contains(el));
    if (armed) {
      pendingHidden.get(armed).marker.remove();
      pendingHidden.delete(armed);
    } else {
      const marker = document.createElement('div');
      marker.className = 'pending';
      placeMarker(marker, el);
      overlay.root.appendChild(marker);
      pendingHidden.set(el, { locator: locatorFor(el), marker });
      hiddenWatch ??= setInterval(checkPendingHidden, 150);
    }
    updateBadge();
  }

  function checkPendingHidden() {
    for (const [el, pending] of pendingHidden) {
      if (isGone(el)) {
        send({ action: 'assertHidden', locator: pending.locator });
        pending.marker.remove();
        pendingHidden.delete(el);
      } else {
        placeMarker(pending.marker, el);
      }
    }
    if (!pendingHidden.size) {
      clearInterval(hiddenWatch);
      hiddenWatch = null;
    }
    updateBadge();
  }

  function clearPendingHidden() {
    for (const pending of pendingHidden.values()) pending.marker.remove();
    pendingHidden.clear();
    clearInterval(hiddenWatch);
    hiddenWatch = null;
  }

  function textAssertion(target, text) {
    const pw = playwrightEngine();
    if (pw) {
      try {
        const selector = pw.generateSelector(target, { testIdAttributeName: testIdAttrs[0], forTextExpect: true }).selector;
        const resolved = pw.querySelector(pw.parseSelector(selector), document, false);
        if (resolved && pw.utils.elementText(new Map(), resolved).normalized === text) {
          return { action: 'assertText', locator: remember(pw, selector, resolved), value: text };
        }
      } catch (err) {
        console.warn('[pw-recorder] text assertion locator failed, using fallback', err);
      }
    }
    const locator = locatorFor(target);
    return /(^|\.)getByText\(/.test(locator)
      ? { action: 'assertVisible', locator }
      : { action: 'assertText', locator, value: text };
  }

  function textPlaywrightCompares(el) {
    const pw = playwrightEngine();
    return pw ? pw.utils.elementText(new Map(), el).normalized : norm(el.textContent);
  }

  const CONTROL_SELECTOR = 'button, a[href], summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=switch]';

  function assertionTarget(node) {
    const el = normalizeTarget(node);
    const action = actionTarget(el);
    if (isTextEntry(action) || isCheckable(action) || action.tagName === 'SELECT') return action;
    if (action !== el && action.matches(CONTROL_SELECTOR)) return action;
    return innerControl(el) ?? el;
  }

  const ITEM_ROLES = new Set(['row', 'listitem', 'option', 'treeitem', 'tab', 'menuitem']);
  const GROUP_SELECTOR = 'table,[role=table],[role=grid],[role=treegrid],ul,ol,[role=list],[role=listbox],[role=tree],[role=tablist],[role=menu]';
  const STATE_ATTRS = ['aria-expanded', 'aria-selected', 'aria-pressed', 'aria-current', 'href', 'placeholder', 'title'];
  const STATE_CLASS = /^(is-|has-)?(active|selected|open|disabled|error|invalid|checked|current|expanded|collapsed)$/;
  const clip = (s, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

  function closestDeep(el, selector) {
    for (let cur = el; cur; cur = parentDeep(cur)) if (cur.matches?.(selector)) return cur;
    return null;
  }

  function deepActiveElement() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  }

  function structuralLocator(el, pw) {
    try {
      const normal = remember(pw, pw.generateSelectorSimple(el), el);
      if (!normal.includes('getByText(')) return normal;
      const textFree = pw.generateSelector(el, { testIdAttributeName: testIdAttrs[0], forTextExpect: true }).selector;
      const matches = pw.querySelectorAll(pw.parseSelector(textFree), document);
      if (matches.length === 1 && matches[0] === el) return remember(pw, textFree, el);
      const role = pw.utils.getAriaRole(el);
      if (role) {
        const sameRole = pw.querySelectorAll(pw.parseSelector(`internal:role=${role}`), document);
        const index = sameRole.indexOf(el);
        if (sameRole.length === 1) return remember(pw, `internal:role=${role}`, el);
        if (index >= 0) return remember(pw, `internal:role=${role} >> nth=${index}`, el);
      }
      return normal;
    } catch {
      return locatorFor(el);
    }
  }

  function countOption(target, pw) {
    for (let cur = target; cur && cur !== document.body; cur = parentDeep(cur)) {
      const role = pw.utils.getAriaRole(cur);
      if (!ITEM_ROLES.has(role)) continue;
      const group = closestDeep(parentDeep(cur), GROUP_SELECTOR);
      if (!group) return null;
      const count = pw.querySelectorAll(pw.parseSelector(`internal:role=${role}`), group).length;
      const groupLocator = structuralLocator(group, pw);
      const locator = `${groupLocator}.getByRole(${q(role)})`;
      const groupSelector = selectorByLocator.get(groupLocator);
      if (groupSelector) selectorByLocator.set(locator, `${groupSelector} >> internal:role=${role}`);
      return {
        label: `has ${count} ${role}${count === 1 ? '' : 's'}`,
        step: { action: 'assertCount', locator, value: count },
      };
    }
    return null;
  }

  function closestItem(target, pw) {
    for (let cur = target; cur && cur !== document.body; cur = parentDeep(cur)) {
      if (ITEM_ROLES.has(pw.utils.getAriaRole(cur))) return cur;
    }
    return null;
  }

  function snapshotOption(target, pw) {
    const candidates = [closestDeep(target, GROUP_SELECTOR), closestItem(target, pw), target.children.length ? target : null];
    for (const el of candidates.filter(Boolean)) {
      if (deepQuery(el, 'input, textarea').some((input) => isSecret(input) && input.value)) continue;
      let yaml;
      try {
        yaml = pw.ariaSnapshot(el, { mode: 'codegen' }).trim();
      } catch {
        continue;
      }
      const lines = yaml.split('\n');
      if (!yaml || lines.length > 60) continue;
      const scope = el === candidates[0] ? pw.utils.getAriaRole(el) ?? 'group' : el === candidates[1] ? pw.utils.getAriaRole(el) : 'element';
      return {
        label: `matches ARIA snapshot of this ${scope} (${lines.length} line${lines.length === 1 ? '' : 's'})`,
        step: { action: 'assertAriaSnapshot', locator: structuralLocator(el, pw), value: yaml },
      };
    }
    return null;
  }

  function assertionOptions(node) {
    const target = assertionTarget(node);
    const pw = playwrightEngine();
    const locator = locatorFor(target);
    const options = [];
    const add = (label, step) => options.push({ label, step: { locator, ...step } });

    add('is visible', { action: 'assertVisible' });
    const isField = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
    const shown = norm(flatText(target));
    if (isField && !isCheckable(target)) {
      const sensitive = isSecret(target);
      add(sensitive ? 'has value from E2E_PASSWORD' : `has value "${clip(target.value)}"`, { action: 'assertValue', value: sensitive ? '' : target.value, sensitive });
    } else if (!isField && shown && textPlaywrightCompares(target) === shown) {
      if (shown.length <= 120) options.push({ label: `has text "${clip(shown)}"`, step: textAssertion(target, shown) });
      const part = shown.length > 60 ? shown.slice(0, 60).replace(/\s+\S*$/, '') : shown;
      add(`contains text "${clip(part)}"`, { action: 'assertContainsText', value: part });
    }

    const role = pw ? pw.utils.getAriaRole(target) : roleOf(target);
    if (isCheckable(target) || ['checkbox', 'radio', 'switch', 'menuitemcheckbox'].includes(role)) {
      const checked = isCheckable(target) ? target.checked : target.getAttribute('aria-checked') === 'true';
      add(checked ? 'is checked' : 'is not checked', { action: 'assertChecked', value: checked });
    }
    if (target.matches('button, input, select, textarea, [role=button], [role=checkbox], [role=switch], [role=textbox], [role=combobox]')) {
      const disabled = target.disabled || target.getAttribute('aria-disabled') === 'true';
      add(disabled ? 'is disabled' : 'is enabled', { action: disabled ? 'assertDisabled' : 'assertEnabled' });
    }
    if (isTextEntry(target) && !target.readOnly && !target.disabled) add('is editable', { action: 'assertEditable' });
    if (deepActiveElement() === target) add('is focused', { action: 'assertFocused' });
    if (isField ? target.value === '' : !shown && !target.children.length) add('is empty', { action: 'assertEmpty' });

    const name = pw && role ? norm(pw.utils.getElementAccessibleNameText(target, false)) : '';
    if (name && name !== shown) add(`has accessible name "${clip(name)}"`, { action: 'assertAccessibleName', value: name });
    for (const attr of STATE_ATTRS) {
      const value = target.getAttribute(attr);
      if (value !== null) add(`has ${attr}="${clip(value, 30)}"`, { action: 'assertAttribute', name: attr, value });
    }
    for (const cls of [...target.classList].filter((c) => STATE_CLASS.test(c)).slice(0, 2)) {
      add(`has class "${cls}"`, { action: 'assertClass', value: cls });
    }

    if (pw) {
      const count = countOption(target, pw);
      if (count) options.push(count);
      const snapshot = snapshotOption(target, pw);
      if (snapshot) options.push(snapshot);
    }
    add('matches screenshot', { action: 'assertScreenshot' });
    if (isTop) {
      options.push({ label: `page URL is ${clip(location.pathname, 36)}`, step: { action: 'assertURL', value: location.href } });
      if (document.title) options.push({ label: `page title is "${clip(document.title)}"`, step: { action: 'assertTitle', value: document.title } });
    }
    return { target, options };
  }

  let picker = null;
  let dismissing = false;

  function closePicker() {
    picker?.el.remove();
    picker = null;
  }

  function openPicker(node, x, y) {
    if (!overlay || !node) return;
    closePicker();
    const { target, options } = assertionOptions(node);
    const el = document.createElement('div');
    el.className = 'picker';
    el.innerHTML = '<input class="filter" placeholder="Filter assertions…" aria-label="Filter assertions"><ul role="listbox"></ul>';
    overlay.root.appendChild(el);
    const input = el.querySelector('input');
    const list = el.querySelector('ul');
    let shownOptions = options;
    let active = 0;

    const choose = (option) => {
      if (!option) return;
      if (option.run) option.run();
      else {
        send(option.step);
        flash(target);
      }
      closePicker();
    };
    const render = () => {
      list.replaceChildren(...shownOptions.map((option, i) => {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.textContent = option.label;
        if (i === active) li.className = 'active';
        li.addEventListener('mousedown', (e) => {
          e.preventDefault();
          choose(option);
        });
        return li;
      }));
      list.children[active]?.scrollIntoView({ block: 'nearest' });
    };

    input.addEventListener('input', () => {
      const filter = input.value.toLowerCase();
      shownOptions = options.filter((o) => o.label.toLowerCase().includes(filter));
      active = 0;
      render();
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      const n = shownOptions.length;
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) {
        e.preventDefault();
        active = (active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
        render();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        choose(shownOptions[active]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePicker();
      }
    });

    render();
    chrome.runtime.sendMessage({ type: 'recheck-count' }).then(({ count } = {}) => {
      if (!count || picker?.el !== el) return;
      options.push({ label: `recheck all ${count} typed field${count === 1 ? '' : 's'}`, run: () => chrome.runtime.sendMessage({ type: 'recheck' }).catch(() => {}) });
      input.dispatchEvent(new Event('input'));
    }).catch(() => {});
    const box = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(x, innerWidth - box.width - 8))}px`;
    el.style.top = `${y + box.height + 12 > innerHeight ? Math.max(8, y - box.height - 8) : y + 8}px`;
    picker = { el, target };
    flash(target);
    input.focus();
  }

  function recheckStep(field, el) {
    const base = { locator: field.locator, selector: field.selector, soft: true };
    if (field.action === 'check' || field.action === 'uncheck') {
      const expected = field.action === 'check';
      return { step: { ...base, action: 'assertChecked', value: expected }, ok: el.checked === expected, actual: el.checked ? 'checked' : 'unchecked' };
    }
    if (el.isContentEditable) {
      return { step: { ...base, action: 'assertText', value: field.value }, ok: norm(el.innerText) === norm(field.value), actual: el.innerText };
    }
    return { step: { ...base, action: 'assertValue', value: field.value }, ok: el.value === field.value, actual: el.value };
  }

  async function recheckFields(fields) {
    const pw = playwrightEngine();
    if (!recording || !pw) return [];
    const here = JSON.stringify((await framePath()).selectors);
    const found = [];
    for (const field of fields) {
      if (JSON.stringify(field.frameSelectors) !== here) continue;
      let matches;
      try {
        matches = pw.querySelectorAll(pw.parseSelector(field.selector), document);
      } catch {
        continue;
      }
      if (matches.length === 1 && pw.utils.isElementVisible(matches[0])) found.push({ field, el: matches[0] });
    }
    const radioGroup = ({ el }) => el.type === 'radio' && el.name ? `${[...document.forms].indexOf(el.form)}|${el.name}` : null;
    const lastInGroup = new Map(found.filter(radioGroup).map((f) => [radioGroup(f), f]));
    const results = [];
    for (const f of found) {
      const group = radioGroup(f);
      if (group && lastInGroup.get(group) !== f) continue;
      const { step, ok, actual } = recheckStep(f.field, f.el);
      send(step, { quiet: true });
      flash(f.el, !ok);
      results.push({ label: f.field.label || f.field.locator, ok, actual, expected: String(step.value) });
    }
    return results;
  }

  function showRecheckSummary(total, results) {
    if (!total) return toast('Nothing typed yet to recheck.');
    if (!results.length) return toast(`None of the ${total} field${total === 1 ? '' : 's'} you typed into ${total === 1 ? 'is' : 'are'} on this page.`);
    const bad = results.filter((r) => !r.ok);
    const lines = results.map((r) => r.ok ? `✓ ${clip(r.label, 40)}` : `✗ ${clip(r.label, 40)}: typed "${clip(r.expected, 30)}", now "${clip(r.actual, 30)}"`);
    const missing = total - results.length;
    const head = `Rechecked ${results.length} field${results.length === 1 ? '' : 's'}${bad.length ? `, ${bad.length} changed` : ', all match'}${missing ? ` · ${missing} not on this page` : ''}`;
    toast([head, ...lines].join('\n'), { className: bad.length ? 'result bad' : 'result', ms: bad.length ? 9000 : 5000 });
  }

  function recordAssertion(node) {
    const target = assertionTarget(node);
    if (isCheckable(target)) send({ action: 'assertChecked', locator: locatorFor(target), value: target.checked });
    else if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) {
      const sensitive = isSecret(target);
      send({ action: 'assertValue', locator: locatorFor(target), value: sensitive ? '' : target.value, sensitive });
    } else {
      const shown = norm(flatText(target));
      const compared = textPlaywrightCompares(target);
      if (shown && shown.length <= 120 && compared === shown) {
        send(textAssertion(target, compared));
      } else {
        send({ action: 'assertVisible', locator: locatorFor(target) });
      }
    }
    flash(target);
  }

  function swallow(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  const handlers = {
    mousemove(e) {
      if (overlay) {
        overlay.cursor.style.left = `${e.clientX}px`;
        overlay.cursor.style.top = `${e.clientY}px`;
      }
      pointer = { x: e.clientX, y: e.clientY };
      if (!pointerActive) {
        pointerActive = true;
        chrome.runtime.sendMessage({ type: 'pointer-frame' }).catch(() => {});
      }
      trackHover(e);
    },

    mouseout(e) {
      if (e.relatedTarget && !/^(IFRAME|FRAME)$/.test(e.relatedTarget.tagName)) return;
      pointer = null;
      if (overlay) overlay.cursor.style.left = '-50px';
    },

    pointerdown(e) {
      if (e.altKey) swallow(e);
    },

    mousedown(e) {
      overlay?.cursor.classList.add('down');
      if (e.altKey) return swallow(e);
      if (e.button !== 0) return;
      const el = actionTarget(deepTarget(e));
      down = { x: e.clientX, y: e.clientY, el, locator: locatorFor(el), html5: false };
    },

    dragstart() {
      if (down) down.html5 = true;
    },

    mouseup(e) {
      overlay?.cursor.classList.remove('down');
      if (e.altKey) return swallow(e);
      const start = down;
      down = null;
      if (!start || e.button !== 0) return;
      const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      const selecting = String(getSelection() ?? '').length > 0;
      if (dist < 12 || (selecting && !start.html5) || start.el.tagName === 'INPUT') return;
      const targetEl = actionTarget(deepTarget(e));
      if (targetEl === start.el && !start.html5) return;
      send({
        action: 'drag',
        locator: start.locator,
        target: locatorFor(targetEl),
      });
      suppressClickUntil = performance.now() + 150;
    },

    drop(e) {
      if (!down?.html5) return;
      handlers.mouseup(e);
    },

    click(e) {
      if (e.altKey && e.shiftKey) {
        swallow(e);
        openPicker(deepTarget(e), e.clientX, e.clientY);
        return;
      }
      if (e.altKey) {
        swallow(e);
        recordAssertion(deepTarget(e));
        ripple(e.clientX, e.clientY, 'assert');
        return;
      }
      if (performance.now() < suppressClickUntil) return;
      const target = actionTarget(deepTarget(e));
      if (isCheckable(target) || labelsCheckable(target) || target.tagName === 'SELECT') return;
      if (e.detail === 0) return;
      clearTimeout(hoverTimer);
      hoverEl = target;
      if (isBlankClick(target)) return;
      const now = performance.now();
      if (target.tagName === 'LABEL') {
        lastLabelClick = { control: target.control, at: now };
      } else if (lastLabelClick?.control === target && now - lastLabelClick.at < 100) {
        return;
      }
      const locator = locatorFor(target);
      ripple(e.clientX, e.clientY);
      send({ action: 'click', locator, modifiers: modifiersOf(e) });
    },

    dblclick(e) {
      if (e.altKey) return;
      const target = actionTarget(deepTarget(e));
      if (isCheckable(target) || target.tagName === 'SELECT') return;
      send({ action: 'dblclick', locator: locatorFor(target) });
    },

    contextmenu(e) {
      if (e.altKey) return;
      send({ action: 'click', button: 'right', locator: locatorFor(actionTarget(deepTarget(e))) });
    },

    input(e) {
      const raw = deepTarget(e);
      const el = raw.isContentEditable ? raw.closest('[contenteditable]:not([contenteditable=false])') ?? raw : raw;
      if (!isTextEntry(el)) return;
      const sensitive = isSecret(el);
      if (sensitive) shownPasswords.add(el);
      send({
        action: 'fill',
        locator: locatorFor(el),
        value: sensitive ? '' : el.isContentEditable ? el.innerText : el.value,
        sensitive,
        field: fieldInfo(el),
      });
    },

    change(e) {
      const el = deepTarget(e);
      if (isCheckable(el)) {
        send({ action: el.checked || el.type === 'radio' ? 'check' : 'uncheck', locator: locatorFor(el), field: fieldInfo(el) });
      } else if (el.tagName === 'SELECT') {
        const values = [...el.selectedOptions].map((o) => o.value);
        send({ action: 'select', locator: locatorFor(el), value: el.multiple ? values : values[0], field: fieldInfo(el) });
      } else if (el.tagName === 'INPUT' && el.type === 'file') {
        recordUpload(el);
      }
    },

    keydown(e) {
      if (e.altKey && e.key === 'Alt') return;
      const el = actionTarget(deepTarget(e));
      const textEntry = isTextEntry(el);
      const hasMod = e.ctrlKey || e.metaKey;
      if (textEntry && !['Enter', 'Escape'].includes(e.key)) return;
      if (!textEntry && !SPECIAL_KEYS.has(e.key) && !hasMod) return;
      if (hasMod && ['Control', 'Meta', 'Shift'].includes(e.key)) return;
      if (e.key === ' ' && isCheckable(el)) return;

      const combo = [...modifiersOf(e).filter((m) => m !== e.key), e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toLowerCase() : e.key].join('+');
      const onPage = el === document.body || el === document.documentElement;
      send({ action: 'press', locator: onPage ? null : locatorFor(el), key: combo });
    },
  };

  function showResult(code, stepCount, testName, warnings = 0) {
    document.querySelector('pw-recorder-result')?.remove();
    const host = document.createElement('pw-recorder-result');
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        .panel{width:min(640px,calc(100vw - 32px));background:#fff;color:#1f1f1f;border:1px solid #dadce0;
          border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.25);font:13px system-ui,sans-serif}
        header{display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-bottom:1px solid #dadce0}
        button{font:inherit;padding:3px 10px;border:1px solid #dadce0;border-radius:6px;background:#fff;cursor:pointer;margin-left:4px}
        pre{margin:0;padding:10px 12px;max-height:50vh;overflow:auto;font:12px/1.5 ui-monospace,Menlo,monospace;white-space:pre}
      </style>
      <div class="panel" role="dialog" aria-label="Generated Playwright test">
        <header><b></b><span><button class="replay">▶ Replay</button><button class="edit">✎ Edit</button><button class="copy">Copy</button><button class="close" aria-label="Close">×</button></span></header>
        <pre></pre>
      </div>`;
    root.querySelector('pre').textContent = code;
    root.querySelector('header b').textContent =
      `${testName || 'Playwright test'} · ${stepCount} step${stepCount === 1 ? '' : 's'}` +
      (warnings ? ` · ⚠ ${warnings} fragile locator${warnings === 1 ? '' : 's'} (see ✎ Edit)` : '');
    root.querySelector('.copy').addEventListener('click', async (e) => {
      await navigator.clipboard.writeText(code).catch(() => {});
      e.target.textContent = 'Copied';
    });
    root.querySelector('.close').addEventListener('click', () => host.remove());
    root.querySelector('.edit').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'open-editor' }).catch(() => {});
    });
    root.querySelector('.replay').addEventListener('click', () => {
      host.remove();
      chrome.runtime.sendMessage({ type: 'replay-start' }).catch(() => {});
    });
    (document.documentElement || document).appendChild(host);
  }

  if (isTop) {
    window.addEventListener('keydown', (e) => {
      if (!e.isTrusted || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyR') return;
      if (!chrome.runtime?.id) return retireOrphan();
      swallow(e);
      chrome.runtime.sendMessage({ type: 'page-toggle' }).catch(() => {});
    }, true);
  }

  for (const [type, fn] of Object.entries(handlers)) {
    window.addEventListener(type, (e) => {
      if (!recording || !e.isTrusted) return;
      if (!chrome.runtime?.id) return retireOrphan();
      if (overlay && e.composedPath().includes(overlay.host)) return;
      if (type === 'mousedown') dismissing = false;
      if (picker && (type === 'pointerdown' || type === 'mousedown')) {
        closePicker();
        dismissing = true;
        swallow(e);
        return;
      }
      if (dismissing && (type === 'pointerdown' || type === 'mousedown' || type === 'mouseup' || type === 'click')) {
        if (type === 'click') dismissing = false;
        swallow(e);
        return;
      }
      fn(e);
    }, true);
  }

  const REPLAY_TIMEOUT = 5000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let replaying = false;

  function replayEngine() {
    const pw = playwrightEngine();
    if (!pw) throw new Error('Playwright engine unavailable in this frame');
    return pw;
  }

  async function waitForTarget(selector, { visible = true } = {}) {
    if (!selector) throw new Error('step has no Playwright selector (re-record it)');
    const pw = replayEngine();
    const parsed = pw.parseSelector(selector);
    const deadline = Date.now() + REPLAY_TIMEOUT;
    for (;;) {
      const found = pw.querySelectorAll(parsed, document);
      if (found.length > 1) throw new Error(`strict mode violation: locator matches ${found.length} elements`);
      if (found.length === 1 && (!visible || pw.utils.isElementVisible(found[0]))) return found[0];
      if (Date.now() > deadline) throw new Error(found.length ? 'element is not visible' : 'no element matches the locator');
      await sleep(100);
    }
  }

  function expectSpec(step) {
    const text = (string, extra = {}) => [{ string, normalizeWhiteSpace: true, ...extra }];
    switch (step.action) {
      case 'assertVisible': return { expression: 'to.be.visible' };
      case 'assertHidden': return { expression: 'to.be.hidden' };
      case 'assertText': return { expression: 'to.have.text', expectedText: text(step.value) };
      case 'assertContainsText': return { expression: 'to.have.text', expectedText: text(step.value, { matchSubstring: true }) };
      case 'assertValue': return { expression: 'to.have.value', expectedText: [{ string: step.value }] };
      case 'assertChecked': return { expression: 'to.be.checked', expectedValue: { checked: true }, isNot: !step.value };
      case 'assertEnabled': return { expression: 'to.be.enabled' };
      case 'assertDisabled': return { expression: 'to.be.disabled' };
      case 'assertEditable': return { expression: 'to.be.editable' };
      case 'assertFocused': return { expression: 'to.be.focused' };
      case 'assertEmpty': return { expression: 'to.be.empty' };
      case 'assertAttribute': return { expression: 'to.have.attribute.value', expressionArg: step.name, expectedText: [{ string: step.value }] };
      case 'assertClass': return { expression: 'to.contain.class', expectedText: [{ string: step.value }] };
      case 'assertAccessibleName': return { expression: 'to.have.accessible.name', expectedText: text(step.value) };
      case 'assertCount': return { expression: 'to.have.count', expectedNumber: Number(step.value) };
      case 'assertURL': return { expression: 'to.have.url', expectedText: [{ regexSource: escapeRegExp(new URL(step.value, location.href).pathname) }] };
      case 'assertTitle': return { expression: 'to.have.title', expectedText: text(step.value) };
      default: throw new Error(`replay does not support ${step.action}`);
    }
  }

  async function runExpect(step, timeout = REPLAY_TIMEOUT) {
    const pw = replayEngine();
    if (step.action === 'assertAriaSnapshot') {
      const el = await waitForTarget(step.selector, { visible: false });
      const deadline = Date.now() + timeout;
      for (;;) {
        const received = pw.ariaSnapshot(el, { mode: 'codegen' }).trim();
        if (received === step.value.trim()) return {};
        if (Date.now() > deadline) throw new Error(`ARIA snapshot differs:\n${received}`);
        await sleep(100);
      }
    }
    const spec = { isNot: false, ...expectSpec(step) };
    const isArray = spec.expression === 'to.have.count';
    const pageLevel = spec.expression === 'to.have.url' || spec.expression === 'to.have.title';
    const parsed = step.selector && !pageLevel ? pw.parseSelector(step.selector) : null;
    const deadline = Date.now() + timeout;
    for (;;) {
      const found = parsed ? pw.querySelectorAll(parsed, document) : [];
      if (!isArray && !pageLevel && found.length > 1) throw new Error(`strict mode violation: locator matches ${found.length} elements`);
      let received = 'no element matches the locator';
      const waitingForElement = !isArray && !pageLevel && !found.length && spec.expression !== 'to.be.hidden';
      if (!waitingForElement) {
        const result = await pw.expect(found[0] ?? (pageLevel ? document.documentElement : null), spec, found, true);
        if (result.matches !== spec.isNot) return {};
        received = result.received?.value;
      }
      if (Date.now() > deadline) throw new Error(`expected ${spec.isNot ? 'not ' : ''}${spec.expression}, received ${JSON.stringify(received)}`);
      await sleep(100);
    }
  }

  function selectAllIn(el) {
    if (el.matches?.('input, textarea')) el.select();
    else if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }
  }

  async function localReplayOp(op, step) {
    const pw = replayEngine();
    const selector = op.useTarget ? step.targetSelector : step.selector;
    switch (op.kind) {
      case 'point': {
        const el = await waitForTarget(selector);
        el.scrollIntoView({ block: 'center', inline: 'center' });
        await sleep(50);
        const r = el.getBoundingClientRect();
        return { point: { x: r.left + r.width / 2, y: r.top + r.height / 2 } };
      }
      case 'focusSelect': {
        const el = pw.retarget(await waitForTarget(selector), 'follow-label');
        if (!el.matches('input, textarea') && !el.isContentEditable) throw new Error('element is not an input, textarea or contenteditable');
        el.focus();
        selectAllIn(el);
        return {};
      }
      case 'focus':
        (await waitForTarget(selector)).focus();
        return {};
      case 'checked': {
        const el = pw.retarget(await waitForTarget(selector), 'follow-label');
        return { checked: el.matches('input') ? el.checked : el.getAttribute('aria-checked') === 'true' };
      }
      case 'select': {
        const el = pw.retarget(await waitForTarget(selector), 'follow-label');
        if (el.tagName !== 'SELECT') throw new Error('element is not a <select>');
        const wanted = [].concat(step.value);
        const options = [...el.options];
        for (const want of wanted) {
          if (!options.some((o) => o.value === want || o.label === want)) throw new Error(`no option "${want}"`);
        }
        for (const o of options) o.selected = wanted.includes(o.value) || wanted.includes(o.label);
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return {};
      }
      case 'setFiles': {
        const el = pw.retarget(await waitForTarget(selector, { visible: false }), 'follow-label');
        const transfer = new DataTransfer();
        step.files.forEach((file, i) => {
          const bytes = Uint8Array.from(atob(file.data), (ch) => ch.charCodeAt(0));
          transfer.items.add(new File([bytes], step.value[i], { type: file.mimeType }));
        });
        el.files = transfer.files;
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return {};
      }
      case 'expect':
        return runExpect(step, op.timeout);
      case 'synthetic': {
        const el = await waitForTarget(selector);
        if (step.action === 'hover') el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, composed: true }));
        else if (step.action === 'dblclick') el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
        else el.click();
        return {};
      }
      case 'syntheticFill': {
        const el = pw.retarget(await waitForTarget(selector), 'follow-label');
        el.focus();
        if (el.isContentEditable) el.textContent = step.value;
        else el.value = step.value;
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return {};
      }
      default:
        throw new Error(`unknown replay operation ${op.kind}`);
    }
  }

  async function askFrame(frameEl, frameSelectors, op, step) {
    const id = Math.random().toString(36).slice(2);
    const answer = receiveRelay(`done:${id}`, Math.max(REPLAY_TIMEOUT * 3, (op.timeout ?? 0) + 5000));
    await relay(`op:${id}`, { frameSelectors, op, step });
    frameEl.contentWindow.postMessage({ [FRAME_MSG]: 'replay', id }, '*');
    const { result, error } = (await answer) ?? { error: 'iframe did not answer' };
    if (error) throw new Error(error);
    return result;
  }

  async function replayOp(frameSelectors, op, step) {
    if (!frameSelectors?.length) return localReplayOp(op, step);
    const frameEl = await waitForTarget(frameSelectors[0]);
    if (op.kind === 'point') frameEl.scrollIntoView({ block: 'nearest' });
    const result = await askFrame(frameEl, frameSelectors.slice(1), op, step);
    if (result?.point) {
      const r = frameEl.getBoundingClientRect();
      const style = getComputedStyle(frameEl);
      result.point = {
        x: result.point.x + r.left + frameEl.clientLeft + parseFloat(style.paddingLeft),
        y: result.point.y + r.top + frameEl.clientTop + parseFloat(style.paddingTop),
      };
    }
    return result;
  }

  addEventListener('message', async (e) => {
    if (e.data?.[FRAME_MSG] !== 'replay' || e.source !== window.parent || !replaying) return;
    const { id } = e.data;
    const request = await receiveRelay(`op:${id}`, REPLAY_TIMEOUT);
    if (!request) return;
    const answer = await replayOp(request.frameSelectors, request.op, request.step)
      .then((result) => ({ result }), (err) => ({ error: err.message }));
    relay(`done:${id}`, answer).catch(() => {});
  });

  const REPLAY_ICONS = { pending: '○', running: '◌', passed: '✓', failed: '✗', skipped: '–' };

  function renderReplay({ results, running, mode }) {
    let host = document.querySelector('pw-recorder-replay');
    if (!host) {
      document.querySelector('pw-recorder-result')?.remove();
      host = document.createElement('pw-recorder-replay');
      host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML = `
        <style>
          .panel{width:min(560px,calc(100vw - 32px));background:#fff;color:#1f1f1f;border:1px solid #dadce0;border-radius:8px;
            box-shadow:0 4px 16px rgba(0,0,0,.25);font:12px system-ui,sans-serif}
          header{display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-bottom:1px solid #dadce0;font-size:13px}
          button{font:inherit;padding:2px 8px;border:1px solid #dadce0;border-radius:6px;background:#fff;cursor:pointer}
          ol{margin:0;padding:6px 0;max-height:45vh;overflow:auto;list-style:none}
          li{display:grid;grid-template-columns:16px 1fr;gap:6px;padding:3px 12px;font:11px/1.4 ui-monospace,Menlo,monospace}
          li .note{grid-column:2;color:#5f6368;font-family:system-ui,sans-serif;white-space:pre-wrap}
          .passed .icon{color:#188038}.failed .icon,.failed .note{color:#d93025}.running{background:#e8f0fe}.skipped .icon{color:#5f6368}
          .code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        </style>
        <div class="panel" role="dialog" aria-label="Replay">
          <header><b class="title"></b><button class="close" aria-label="Close">×</button></header>
          <ol></ol>
        </div>`;
      root.querySelector('.close').addEventListener('click', () => host.remove());
      host.__root = root;
      (document.documentElement || document).appendChild(host);
    }
    const root = host.__root;
    const passed = results.filter((r) => r.status === 'passed').length;
    const failed = results.find((r) => r.status === 'failed');
    const skipped = results.filter((r) => r.status === 'skipped').length;
    const status = running ? 'running' : failed ? 'failed' : 'passed';
    root.querySelector('.title').textContent = running
      ? `Replaying… ${passed}/${results.length}`
      : failed
        ? `Replay failed at step ${failed.index + 1}`
        : `Replay passed · ${passed} steps${skipped ? `, ${skipped} skipped` : ''}${mode === 'synthetic' ? ' (synthetic input)' : ''}`;
    root.querySelector('ol').replaceChildren(...results.map((r) => {
      const li = document.createElement('li');
      li.className = r.status;
      li.innerHTML = '<span class="icon"></span><span class="code"></span>';
      li.querySelector('.icon').textContent = REPLAY_ICONS[r.status];
      li.querySelector('.code').textContent = r.label;
      li.querySelector('.code').title = r.label;
      if (r.note) {
        const note = document.createElement('span');
        note.className = 'note';
        note.textContent = r.note;
        li.appendChild(note);
      }
      return li;
    }));
    root.querySelector('.running')?.scrollIntoView({ block: 'nearest' });
    host.dataset.status = status;
    host.dataset.summary = failed ? `step ${failed.index + 1}: ${failed.note}` : `${passed}/${results.length} passed${skipped ? `, ${skipped} skipped` : ''}`;
  }

  function retireOrphan() {
    recording = false;
    clearTimeout(hoverTimer);
    clearPendingHidden();
    closePicker();
    unmountOverlay();
  }

  function setRecording(on, opts) {
    recording = on;
    options = opts ?? options;
    applyTestIdAttrs(options.testIdAttributes);
    framePathPromise = null;
    pointer = null;
    pointerActive = false;
    clearPendingHidden();
    closePicker();
    down = null;
    lastHoverLocator = null;
    clearTimeout(hoverTimer);
    if (on) {
      document.querySelector('pw-recorder-result')?.remove();
      mountOverlay();
    } else {
      unmountOverlay();
    }
    updateBadge();
  }

  const replayDialogs = [];
  document.addEventListener('__pwrec_dialog', (e) => {
    let dialog;
    try {
      dialog = JSON.parse(e.detail);
    } catch {
      return;
    }
    if (dialog.replayed) replayDialogs.push(dialog);
    else if (recording) {
      send({ action: 'dialog', kind: dialog.kind, message: dialog.message, accept: dialog.accept, ...(dialog.value === undefined ? {} : { value: dialog.value }) });
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'ping') sendResponse({ ok: true });
    else if (msg.type === 'show-result') {
      showResult(msg.code, msg.stepCount, msg.testName, msg.warnings);
      sendResponse({ ok: true });
    } else if (msg.type === 'pointer-left') {
      pointerActive = false;
      pointer = null;
      sendResponse({ ok: true });
    } else if (msg.type === 'assert') {
      if (recording && msg.kind === 'menu') openPicker(elementUnderPointer(), pointer?.x ?? 0, pointer?.y ?? 0);
      else if (recording) (msg.kind === 'hidden' ? armHiddenAtPointer : assertVisibleAtPointer)();
      sendResponse({ ok: true });
    } else if (msg.type === 'dialog-arm') {
      document.dispatchEvent(new CustomEvent('__pwrec_arm_dialog', { detail: JSON.stringify(msg.answers ?? []) }));
      replayDialogs.length = 0;
      sendResponse({ ok: true });
    } else if (msg.type === 'dialog-take') {
      sendResponse({ dialog: replayDialogs.shift() ?? null });
    } else if (msg.type === 'recheck') {
      recheckFields(msg.fields).then((results) => sendResponse({ results })).catch(() => sendResponse({ results: [] }));
      return true;
    } else if (msg.type === 'recheck-summary') {
      showRecheckSummary(msg.total, msg.results);
      sendResponse({ ok: true });
    } else if (msg.type === 'frame-relay') {
      const waiter = relayWaiters.get(msg.key);
      if (waiter) waiter(msg.data);
      else if (replaying) relayed.set(msg.key, msg.data);
      sendResponse({ ok: true });
    } else if (msg.type === 'replay-mode') {
      replaying = msg.on;
      if (!replaying) relayed.clear();
      sendResponse({ ok: true });
    } else if (msg.type === 'replay-op') {
      replayOp(msg.step.frameSelectors, msg.op, msg.step)
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    } else if (msg.type === 'replay-progress') {
      renderReplay(msg);
      sendResponse({ ok: true });
    } else if (msg.type === 'recording') {
      setRecording(msg.on, msg.options);
      sendResponse({ ok: true });
    }
  });

  chrome.runtime.sendMessage({ type: 'hello' })
    .then((res) => res?.recording && setRecording(true, res.options))
    .catch(() => {});
})();
