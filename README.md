# Playwright Recorder (Chrome extension)

Records a browser tab (WebM video + mouse/keyboard interactions) and turns the session into a Playwright `.spec.ts` test.

## Install

1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** → select the `extension/` folder.
3. Pin the extension.

## Use

1. Open the page you want to test (http/https).
2. Click the extension → **Start recording**. A red `● REC` badge and a cursor highlight appear on the page.
3. Interact normally. **Alt+click** any element to add an assertion instead of clicking it.
4. Open the popup → **Stop**. Copy or download the `.spec.ts`, and download the `.webm` video.

`Alt+Shift+R` toggles recording without video.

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
| Address-bar navigation / reload | `page.goto(url)` / `page.reload()` |

### Mouse tracker

The content script samples the cursor every ~40ms. It's used to:

- **Detect hovers.** If the pointer rests on an element for 600ms and the DOM changes, a `hover()` step is added (dropped automatically if the next step clicks the same element).
- **Detect drags.** Mouse down → move >12px → release on a different element.
- **Replay the real path (optional).** With **Replay raw mouse path** checked, each action is preceded by the recorded `page.mouse.move(...)` points, and drags are replayed as `mouse.down → moves → mouse.up`. The test pins the recorded viewport via `test.use({ viewport })` so the coordinates line up.
- **Show the cursor in the video.** A cursor dot and click ripples are drawn in a closed shadow root so the recording shows exactly what was clicked.

### Locator strategy

Like Playwright codegen, it picks the first locator that matches exactly one element:

1. `getByTestId` (`data-testid`; also `data-test`, `data-cy`, `data-qa` via CSS)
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
                           events + mouse tracker + overlay → step messages
```

- Steps live in `chrome.storage.session`, so recording survives page navigations and service-worker restarts.
- `codegen.js` is a pure module (`appendStep`, `generateTest`) shared by the service worker, popup, and tests.

## Verify

`e2e/` loads the unpacked extension into headless Chromium, drives a demo app (form, hover menu, duplicate buttons, drag and drop, page navigation), then runs the generated specs with Playwright:

```bash
cd e2e && npm install && npx playwright install chromium && npm run verify
```

## Limitations

- Chrome/Chromium only (MV3 + `tabCapture` + offscreen documents).
- Records the top frame only. Iframes and closed shadow roots aren't covered.
- Role/name detection approximates Playwright's engine. If a generated locator is off, edit it or add `data-testid`.
- Hover detection is heuristic. Turn it off in the popup if a page animates constantly.
- File uploads emit a `setInputFiles` with the original file names. Point those at real fixtures.
