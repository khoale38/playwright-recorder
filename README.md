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

Locators look inside open shadow roots, the same way Playwright's do, so component libraries like Skedulo's Breeze work:

- **Slotted text** is followed through `<slot>`s when computing names and text.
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

Like Playwright codegen, it picks the first locator that matches exactly one element:

1. A test-id attribute on the element, in priority order: `data-testid` (as `getByTestId`), then `data-test-id`, `data-test`, `data-cy`, `data-qa` (as `locator('[attr="…"]')`). Change the list in the popup's **Test ID attributes** field.
   - If the element has none but a parent up to 3 levels up does, the locator is scoped to that parent: `getByTestId('summary-card').getByText('Total: 4 items')`.
2. `getByRole(role, { name })`, then `exact: true`
3. `getByLabel`, `getByPlaceholder`, `getByAltText`, `getByTitle`
4. `getByText(text, { exact: true })`
5. Stable `#id` or `[name=…]`
6. Scoped to a unique ancestor, e.g. `getByTestId('row-beta').getByRole('button', { name: 'Delete' })`
7. `.nth(i)` on the best candidate, then a CSS path as a last resort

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
cd e2e && npm install && npx playwright install chromium && npm run verify
```

## Limitations

- Chrome/Chromium only (MV3 + `tabCapture` + offscreen documents).
- Role/name detection approximates Playwright's engine. If a generated locator is off, edit it or add `data-testid`.
- Hover detection is heuristic. Turn it off in the popup if a page animates constantly.
- File uploads emit a `setInputFiles` with the original file names. Point those at real fixtures.
