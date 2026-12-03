# Playwright Recorder (Chrome extension)

Records a browser tab (WebM video + mouse/keyboard interactions) and turns the session into a Playwright `.spec.ts` test.

## Install

1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** → select the `extension/` folder.
3. Pin the extension.

## Use

1. Open the page you want to test (http/https).
2. Click the extension → **Start recording**. A red `● REC` badge and a cursor highlight appear on the page.
3. Interact normally. To add assertions, point at an element and:
   - **Alt+click**: assert its text or value, instead of clicking it.
   - **Alt+Shift+click**: open the **assertion picker**, a filterable menu of every assertion that fits the element right now. Type to filter, ↑/↓ and Enter to pick, Esc to close.
   - **Your "visible" shortcut**: assert it's visible (`toBeVisible()`).
   - **Your "hidden" shortcut**: assert it disappears (`toBeHidden()`). The element gets a dashed orange outline, and the step is recorded at the moment it hides, so it lands after the click that hid it. Press again on the same element to cancel.
4. Open the popup → **Stop**. Copy or download the `.spec.ts`, and download the `.webm` video.

The visible/hidden shortcuts have **no default keys**. Bind your own at `chrome://extensions/shortcuts` (the popup links there, and the REC badge shows your current keys). `Alt+Shift+R` toggles recording without video and can be rebound there too.

## What gets recorded

| Interaction | Generated code |
| --- | --- |
| Click / right-click / modifier-click | `locator.click({ button, modifiers })` |
| Double-click | `locator.dblclick()` |
| Typing | `locator.fill(value)` (consecutive keystrokes merged) |
| Password fields | `fill(process.env.E2E_PASSWORD ?? '')`, never stored |
| Enter / Escape / arrows / shortcuts | `locator.press(key)` or `page.keyboard.press(key)` |
| Checkbox / radio | `check()` / `uncheck()` |
| `<select>` | `selectOption(value)` |
| Mouse dwell that changes the DOM (menus, tooltips) | `locator.hover()` |
| Drag and drop (HTML5 or mouse-based) | `source.dragTo(target)` |
| Alt+click | `toHaveText`, `toHaveValue`, `toBeChecked`, `toBeVisible` |
| Visible / hidden shortcut on the element under the cursor | `toBeVisible()` / `toBeHidden()` |
| Address-bar navigation / reload | `page.goto(url)` / `page.reload()` |

### Saved tests: recheck on the go

Keep recordings as named tests that survive browser restarts (stored in `chrome.storage.local`), and re-run them whenever you want.

- **Save:** use **💾 Save** in the results panel, **💾 Save test** in the popup, or **💾 Save to library** in the step editor. A test opened from the library is updated in place; a new recording becomes a new test.
- **Re-run from the popup:** the **Saved tests** list puts ▶ next to each test, which runs it in the current tab using in-browser replay. Each shows its last result (✓ / ✗).
- **Library page:** click **All…** in the popup. Rename tests, **▶ Run** or **▶ Run all** in a tab you choose, **✎ Open in editor**, download `.spec.ts`, or delete (click 🗑 twice).
- **Inputs:** a test's **Inputs** lists every value it types or selects, labelled by field. Change one and **Save & run**. Later steps that used the old value change with it, including expected text and text-based locators. For example, changing the email from `a@b.co` to `qa@example.com` also updates the `Signed in as …` assertion. Values are swapped as whole words, with the right escaping for the locator, the selector and the text.

### Step editor

Open it with **Edit steps** in the popup or **✎ Edit** in the results panel. It's a full tab listing every recorded step, with the generated test beside it.

- **Change steps:** move ↑/↓, duplicate ⧉, delete 🗑, with **Undo** for each change.
- **Edit values (✎):** the typed text, key, URL, option, expected text, value, count, attribute or ARIA snapshot. Locators are shown but can't be edited: replay matches the selector stored at record time.
- **Assertions:** turn a click or hover into an "is visible" assertion, or use **+ assert** to add visible / hidden / text / enabled / disabled / checked / count after any step, on that step's locator.
- **Groups:** consecutive steps with the same name are wrapped in `await test.step('…', async () => { … })`, so Playwright reports read like a script.
- **Replay:** **▶ Replay all**, or **▶** on a step to replay from there. Earlier steps are marked skipped, so the page needs to already be in the right state. Each row shows ✓ / ✗ / – live.

Editing is locked while a recording or replay is running.

### Locator health

Every recorded locator is scored when it's created:

| Verdict | Examples |
| --- | --- |
| **Solid** | `getByTestId(…)`, `getByRole('button', { name: 'Save' })`, a stable `#id` |
| **Fine** (ℹ) | longer visible text, e.g. `getByText('Changes saved')`; a role with no name |
| **Fragile** (⚠) | order-dependent (`.nth(…)`, `:nth-child`), CSS paths, bare tag names, auto-generated ids, short text like `getByText('Queued')` (matches substrings, case-insensitively), text containing data like `JOB-0100` |

- **While recording:** a fragile locator shows a ⚠ toast with the reason, and the results panel counts them.
- **In the step editor:** the step is marked ⚠. Its ✎ panel explains why and lists **alternatives** Playwright can also generate for the same element (test id, role, id, text-free), each scored, with **Use this** to swap. Swapping keeps the matching selector, so replay keeps working, and the old locator stays in the list.

The real fix for a fragile locator is often in the app: a `data-testid` on the element makes it solid.

### In-browser replay

Check a recording straight away in your own signed-in tab, with no Playwright install or login. Click **▶ Replay** in the results panel or the popup.

- **Real input:** the extension attaches Chrome's debugger to the tab, so clicks and typing are genuine input events, like Playwright's. Chrome shows a "started debugging this browser" bar while it runs.
- **Playwright's rules:** each step uses the **Playwright selector** stored with it. Before acting, replay waits up to 5 s for exactly one visible match. More than one match fails immediately with `strict mode violation`, as it would in Playwright.
- **Assertions:** checked with **Playwright's own in-page `expect` evaluator**, retrying for up to 5 s. ARIA snapshots are compared as exact text, because full template matching needs Playwright's Node side.
- **Results:** each step shows ✓ / ✗ / – live in a panel on the page. Replay stops at the first failure and shows the reason.
- **Skipped steps:** passwords (from `E2E_PASSWORD`), file uploads and screenshot assertions.
- **Fallback:** if another debugger is already attached to the tab, replay falls back to simulated events. That covers clicks, fills and selects; key presses and drags are skipped.

Recordings made before this feature have no stored selectors and need re-recording.

### Assertion picker

Alt+Shift+click (or your "assertion picker" shortcut) lists only what applies to the element's current state:

| Picker option | Generated code |
| --- | --- |
| is visible | `toBeVisible()` |
| has text / contains text | `toHaveText()` / `toContainText()` |
| has value | `toHaveValue()` |
| is checked / is not checked | `toBeChecked()` / `not.toBeChecked()` |
| is enabled / is disabled / is editable | `toBeEnabled()` / `toBeDisabled()` / `toBeEditable()` |
| is focused / is empty | `toBeFocused()` / `toBeEmpty()` |
| has accessible name | `toHaveAccessibleName()`, for icon buttons and slotted text |
| has `aria-expanded` / `aria-selected` / `aria-pressed` / `aria-current` / `href` / `placeholder` / `title` | `toHaveAttribute(name, value)` |
| has class `active` / `selected` / `open` / … | `toContainClass()` (state-like class names only) |
| has N rows / listitems / options / tabs | `toHaveCount(N)` on the enclosing table, list or tab list |
| matches ARIA snapshot | `toMatchAriaSnapshot()`, using the YAML Playwright's codegen produces, for the enclosing list or table |
| matches screenshot | `toHaveScreenshot()`. The baseline is written on the first run. |
| page URL / page title | `expect(page).toHaveURL(/\/path/)` / `toHaveTitle()` |

Containers used for counts and snapshots get a locator that doesn't depend on their text (e.g. `getByRole('table')`), so the assertion doesn't break when the rows change.

### Dynamic tests

With **Dynamic** on (the default), the generated spec isn't tied to one tenant or one dataset:

```ts
test.use({ baseURL: process.env.BASE_URL ?? 'https://dev-tenant.example.com' });

const runId = Date.now().toString(36);          // only with "Unique text per run"
const data = {
  email: 'a@b.co',
  itemName: `Report Q4-${runId}`,
  ...JSON.parse(process.env.E2E_DATA ?? '{}'),
};

test('recorded flow', async ({ page }) => {
  await page.goto('/index.html');
  await page.getByRole('textbox', { name: 'Item name' }).fill(data.itemName);
  await page.getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByText(data.itemName, { exact: true })).toBeVisible();
});
```

- **URLs** on the recorded origin become relative paths. Point the test at another tenant with `BASE_URL`.
- **Typed values and selects** move into a `data` object, with keys named after the field label. Override any of them with `E2E_DATA='{"email":"qa@example.com"}'`.
- **Later references** to a typed value, in assertions or locators such as a row with the name you just created, use `data.<key>`, so they follow overrides.
- **Unique text per run** (off by default) adds `-${runId}` to free-text fields, so records you create don't collide between runs. It skips email, number, date, search and filter fields.
- Passwords always come from `E2E_PASSWORD`.

```bash
BASE_URL=https://other-tenant.example.com E2E_DATA='{"itemName":"Smoke job"}' npx playwright test
```

### Web components and shadow DOM

Playwright's engine looks inside open shadow roots and follows `<slot>`s, so component libraries like Skedulo's Breeze work. On top of that:

- **A clicked custom element** with a single control in its shadow root, like a `<brz-button>` wrapping a `<button>`, is recorded as that control: `getByRole('button', { name: 'Save' })`.
- **Text that only arrives through a slot** is asserted with `toBeVisible()` on a role/name locator. Playwright's `toHaveText()` reads `textContent`, which is empty for slotted content.

Closed shadow roots can't be seen into.

### Iframes

The recorder runs in every frame, cross-origin ones included. When recording starts, each frame asks its parent window which `<iframe>` element holds it, and the parent answers with a locator for that element. Nested frames chain the answers. Steps inside a frame come out as:

```ts
await page.getByTitle('Payment form').contentFrame().getByRole('button', { name: 'Pay' }).click();
```

Give your iframes a `title`, `name`, `id` or `data-testid` so the frame locator is stable. Shortcuts go to whichever frame the cursor is in.

### Pointer handling

Tests never contain raw mouse coordinates. The cursor position is only used to:

- **Detect hovers.** If the pointer rests on an element for 600ms and the DOM changes, a `hover()` step is added (dropped automatically if the next step clicks the same element).
- **Detect drags.** Mouse down → move >12px → release on a different element.
- **Pick the element** for the visible/hidden shortcuts.
- **Show the cursor in the video.** A cursor dot and click ripples are drawn in a closed shadow root so the recording shows exactly what was clicked.

### Locator strategy

Locators come from **Playwright's own selector generator**, the same code `npx playwright codegen` uses. It's vendored from `playwright-core` into `extension/vendor/`. So every recorded locator is one Playwright resolves the same way on replay: roles, accessible names, shadow DOM, test ids and scoping all follow Playwright's rules.

- **Test ids:** the first attribute in the popup's **Test ID attributes** field (default `data-testid`) is passed to Playwright as its test-id attribute. If it isn't `data-testid`, the generated test sets `testIdAttribute` in `test.use()` so `getByTestId()` keeps working.
- **Text assertions (Alt+click):** these use Playwright's `forTextExpect` mode, which avoids text-based locators, so the assertion doesn't just repeat itself: `expect(getByTestId('summary-card').locator('span')).toHaveText('Total: 4 items')`. The asserted text is what Playwright's `toHaveText()` will compare. If that locator would point at a bigger container, the recorder falls back to `toBeVisible()` on the element's own locator.
- **Fallback:** if the vendored engine fails to load, a built-in approximation takes over (test id → role → label/placeholder → text → id → scoped → CSS path).

**Upgrading Playwright:** after bumping `@playwright/test` in `e2e/`, run `npm run vendor` there and reload the extension, so recorded locators match the version you test with.

## Architecture

```
popup.js ──start(tabId, streamId)──▶ background.js (service worker)
   ▲  storage.session (steps)            │  ├─ offscreen.html ── MediaRecorder(tabCapture) ─▶ IndexedDB (video)
   └─ codegen.js renders the spec        │  └─ webNavigation → goto / reload steps
                                         ▼
                           content.js (every page in the recorded tab)
                           events + pointer + overlay → step messages
```

- Steps live in `chrome.storage.session`, so recording survives page navigations and service-worker restarts.
- `codegen.js` is a pure module (`appendStep`, `generateTest`) shared by the service worker, popup, and tests.

## Development: auto-reload

When the extension is loaded unpacked, it reloads itself whenever its files change. You only click reload in `chrome://extensions` once, to get this version.

- **How it works:** the background worker fingerprints its own source files every 1.5 s, plus a 30-second alarm while Chrome would otherwise let it sleep. On a change it calls `chrome.runtime.reload()`.
- **Open tabs:** the recorder is injected again into open tabs, and any copy left over from the old version removes itself, so pages don't need refreshing.
- **Timing:** a reload clears the recording state, so it waits until no recording or replay is running and the extension has been idle for 3 s. A change never lands in the middle of what you're doing.
- **Store builds:** Chrome Web Store installs (which have an `update_url`) never do this.

Playwright-launched Chromium can't reload command-line-loaded extensions, so auto-reload isn't covered by `npm run verify`.

## Record and replay on a real tenant

```bash
cd e2e && npm install && npx playwright install chromium
npm run record -- https://your-tenant.example.com
```

This opens Chromium with the extension already loaded and a persistent profile in `e2e/.auth/`. Sign in, start recording from the puzzle-icon menu, run the flow, then click **Stop**. The launcher writes `e2e/tenant/<test-name>.spec.ts`, the steps JSON and the `.webm`, and saves your signed-in session to `e2e/.auth/state.json`.

```bash
npm run replay              # headless, reuses the saved session
HEADED=1 npm run replay     # watch it run
```

On failure, the trace and video are kept in `test-results/`. `e2e/.auth/` and `e2e/tenant/` are git-ignored because they hold session cookies and tenant data.

## Verify

`e2e/` loads the unpacked extension into headless Chromium, drives a demo app (form, created item, banner shown and dismissed, hover menu, duplicate buttons, drag and drop, page navigation), then runs the generated specs with Playwright:

```bash
cd e2e && npm install && npx playwright install chromium && npm run verify   # recorder + replay, step editor, saved tests
```

## Limitations

- Chrome/Chromium only (MV3 + `tabCapture` + offscreen documents).
- Locators are unique when recorded. Text that also appears elsewhere later (e.g. a status name that's also a badge) can become ambiguous on replay. A `data-testid` in the app is the robust fix.
- Hover detection is heuristic. Turn it off in the popup if a page animates constantly.
- File uploads emit a `setInputFiles` with the original file names. Point those at real fixtures.
