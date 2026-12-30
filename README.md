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
   - **Your "recheck" shortcut**: check that every field you typed into still holds what you typed (see [Recheck typed values](#recheck-typed-values)).
4. Open the popup → **Stop**. Copy or download the `.spec.ts`, and download the `.webm` video.
5. Every stopped recording is kept. Open **Dashboard** in the popup to find it again later.

The visible/hidden/recheck shortcuts have **no default keys**. Bind your own at `chrome://extensions/shortcuts` (the popup links there, and the REC badge shows your current keys). `Alt+Shift+R` toggles recording without video and can be rebound there too.

## What gets recorded

| Interaction | Generated code |
| --- | --- |
| Click / right-click / modifier-click | `locator.click({ button, modifiers })` |
| Double-click | `locator.dblclick()` |
| Typing | `locator.fill(value)` (consecutive keystrokes merged) |
| Password fields, also while shown as text, and text, search, phone, URL or number boxes and text areas named or labelled as a password | `fill(process.env.E2E_PASSWORD ?? '')`, never stored |
| Enter / Escape / arrows / shortcuts | `locator.press(key)` or `page.keyboard.press(key)` |
| Checkbox / radio | `check()` / `uncheck()` |
| `<select>` | `selectOption(value)` |
| Mouse dwell that changes the DOM (menus, tooltips) | `locator.hover()` |
| Drag and drop (HTML5 or mouse-based) | `source.dragTo(target)` |
| Alt+click | `toHaveText`, `toHaveValue`, `toBeChecked`, `toBeVisible` |
| Visible / hidden shortcut on the element under the cursor | `toBeVisible()` / `toBeHidden()` |
| Address-bar navigation / reload | `page.goto(url)` / `page.reload()` |

### Recordings dashboard

**Dashboard** in the popup opens a page listing every recording, newest first. Each one shows its test name, page, date, length, step count, video size and any fragile locators.

- **Show code**: the generated `.spec.ts`, with **Copy**. **⬇ .spec.ts** downloads it.
- **⬇ .webm**: downloads the video to watch in your local player (QuickTime, VLC, or drag it into a Chrome tab). Greyed out when the recording had no video.
- **Search**: by test name, page URL or date.
- **Delete**: click twice. It removes the recording and its video.
- **Remove saved passwords**: clears the passwords it can identify from saved recordings and the current session without deleting any recording. It finds values recorded as private, values in boxes named as passwords (including inside ARIA snapshots), and the same value of 4 characters or more elsewhere in that recording. Those steps then use `E2E_PASSWORD`. It is refused while recording or replaying, and if saving fails your recordings are left as they were. It cannot find a password typed while “show password” was on in a box not named as a password, so delete recordings where that was done. It does not look inside web addresses. Videos and uploaded files are not changed. If the extension is loaded unpacked, reload it in `chrome://extensions` after updating.

Changes you make in the step editor after stopping are saved to that recording. Recordings and videos stay in the extension's local storage (`unlimitedStorage`) until you delete them; the header shows how much video you're keeping.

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
- **Skipped steps:** passwords (from `E2E_PASSWORD`), screenshot assertions, and uploads whose contents were not copied.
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
| matches ARIA snapshot | `toMatchAriaSnapshot()`, using the YAML Playwright's codegen produces, for the enclosing list or table. Not offered when it would contain a filled-in password |
| matches screenshot | `toHaveScreenshot()`. The baseline is written on the first run. |
| page URL / page title | `expect(page).toHaveURL(/\/path/)` / `toHaveTitle()` |

Containers used for counts and snapshots get a locator that doesn't depend on their text (e.g. `getByRole('table')`), so the assertion doesn't break when the rows change.

### Recheck typed values

For "does it actually save?" checks: fill a form, save it, reload or reopen it, then press your **recheck** shortcut (or pick **recheck all N typed fields** at the bottom of the assertion picker). Every field you typed into, selected or ticked during the recording that is on the page now gets an assertion with the value you entered:

```ts
await page.getByRole('button', { name: 'Save' }).click();
await page.reload();
await expect(page.getByRole('textbox', { name: 'Job name' })).toHaveValue(data.jobName);
await expect(page.getByRole('textbox', { name: 'Notes' })).toHaveValue(data.notes);
await expect(page.getByLabel('Priority')).toHaveValue(data.priority);
await expect(page.getByRole('radio', { name: 'Large' })).toBeChecked();
```

The rechecks are soft assertions (`expect.soft`), so the test checks every field and reports all the ones that changed, instead of stopping at the first.

You get the answer straight away as well: a toast lists each field with ✓, or ✗ with what you typed and what the field holds now, and changed fields flash red. The assertion is recorded with the typed value either way, so the generated test fails on the same bug.

- The last value per field counts. In a radio group only the radio you picked last is checked.
- Password fields are skipped. Fields that aren't on the current page (or are hidden) are reported as "not on this page" and get no assertion.
- With dynamic tests on, the assertions use the same `data.*` values as the fills, so `E2E_DATA` overrides carry through.
- Works across iframes: each frame rechecks its own fields.

### Saves, dialogs, new tabs, time and slow updates

**Waiting for saves.** When a click or Enter sends a request that changes data (a GraphQL mutation, or a POST/PUT/PATCH/DELETE), the test waits for that response and checks it succeeded. GraphQL reads and analytics/telemetry calls are ignored.

```ts
const updateJobResponse = page.waitForResponse((r) => r.url().includes('/graphql') && r.request().method() === 'POST' && r.request().postDataJSON()?.operationName === 'UpdateJob');
await page.getByRole('button', { name: 'Save job' }).click();
expect((await updateJobResponse).status()).toBeLessThan(400);
expect((await (await updateJobResponse).json()).errors).toBeUndefined();
```

The editor lists each wait under ✎ with a **Remove** button. In-browser replay checks the status code too, but it can't read the response body, so GraphQL `errors` are only caught by Playwright.

**Dialogs.** Native `alert`/`confirm`/`prompt` dialogs are recorded with your answer. The handler is registered before the click that opens the dialog, as Playwright requires:

```ts
page.once('dialog', async (dialog) => {
  await dialog.accept();
  expect(dialog.message()).toBe(`Delete ${data.jobName}?`);
});
await page.getByRole('button', { name: 'Delete job' }).click();
```

Custom modals (like Breeze dialogs) are ordinary page elements and are recorded as clicks.

**New tabs and popups.** A click that opens a new tab is followed: recording carries on in the new tab as `page1`, `page2`… and closing it records `page1.close()`. Video only covers the tab you started in.

```ts
const page1Promise = page.waitForEvent('popup');
await page.getByRole('link', { name: 'Open details' }).click();
page1 = await page1Promise;
await expect(page1.getByRole('heading')).toHaveText(`${data.jobName} details`);
```

**Pinned date and time zone.** Tick **Pin date and time zone to when you recorded** in the popup and the test starts at the moment you recorded, in your time zone. Schedule and calendar screens then show the same days on every run and in CI. Time still moves forward from that moment, so timers and debounced inputs keep working. In-browser replay uses the real clock.

```ts
test.use({ timezoneId: 'Australia/Brisbane' });
await page.clock.install({ time: new Date('2026-12-03T00:46:13.000Z') });
```

**Slow updates.** If you reload the page two or more times in a row and then add an assertion, the recorder takes it that you were waiting for something to sync. It writes a single assertion that keeps reloading for up to 30 s:

```ts
await expect(async () => {
  await page.reload();
  await expect(page.getByRole('listitem')).toHaveText(data.jobName);
}).toPass({ timeout: 30_000 });
```

In the step editor, every assertion has **Retry** (no / wait up to 30 s / reload until it passes) and **Soft** (keep going if it fails) options.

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
cd e2e && npm install && npx playwright install chromium && npm run verify   # recorder + replay, step editor, recheck, dashboard, advanced, password cleanup, uploads, safety, options, shortcuts, worker suites
```

## Store package

`node scripts/package.mjs` writes the Chrome Web Store zip to `dist/`. It uploads nothing. The listing text, permission reasons and open points are in [docs/store/listing.md](docs/store/listing.md), and the privacy policy is [PRIVACY.md](PRIVACY.md). `node e2e/store-assets.mjs` redraws the icons and screenshots (run it from `e2e/`).

## Limitations

- Chrome/Chromium only (MV3 + `tabCapture` + offscreen documents).
- Locators are unique when recorded. Text that also appears elsewhere later (e.g. a status name that's also a badge) can become ambiguous on replay. A `data-testid` in the app is the robust fix.
- Hover detection is heuristic. Turn it off in the popup if a page animates constantly.
- With **Copy uploaded files into the test** ticked (the default), a file chosen through a file input is copied into the recording and the test, so the test runs as downloaded. Limits: 1 MB per file and 4 MB per recording. Larger files, folders, and files dropped onto a page are not copied; the test then has a TODO with the file names, or no step for a drop.
- **A copied file is part of the test.** Anyone who gets the `.spec.ts` gets the file. Untick **Copy uploaded files into the test** before uploading anything private.
- Response waits match a request by path, method and GraphQL operation name. Batched GraphQL requests are matched by path and method only.
