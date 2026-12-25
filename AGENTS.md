# Playwright Recorder

Chrome extension (Manifest V3, plain JavaScript, no build step) that records a browser tab and generates a Playwright test.

## Where things are

- `extension/background.js`: service worker, recording state, replay
- `extension/content.js`: runs in every frame, turns events into steps
- `extension/codegen.js`: pure module that turns steps into the test; shared by the worker, popup and checks
- `extension/editor.*`, `dashboard.*`, `popup.*`: the screens
- `extension/vendor/`: Playwright's own selector engine. Generated, never edited by hand
- `e2e/`: demo pages and the browser checks

The README describes each feature and is the reference for intended behaviour. Update it with every change users can see.

## Rules

- **Recordings can hold private data.** They stay in the extension's local storage. Passwords are never stored. Do not add a network request without the owner's approval.
- Generated tests must run unchanged in Playwright, so keep `codegen.js` free of browser APIs.
- A new browser permission needs the owner's approval.
- After changing the Playwright version, run `npm run vendor` in `e2e/`.
- `e2e/.auth/` and `e2e/tenant/` hold sign-ins and customer sites. They are ignored by git and must stay that way.

## Commands

Run in `e2e/`:

```bash
npm ci && npx playwright install chromium
npm run verify
```

To try it by hand, load `extension/` as an unpacked extension in `chrome://extensions`.

## How work runs

- Read `docs/WORKBOARD.md` first and take the next approved item. Keep it current.
- Push straight to `main` once `npm run verify` passes. No pull requests. Only the owner submits to the Chrome Web Store.
- Always finish, then commit and push, before ending a session. Never push half-done work.

## Done when

`npm run verify` passes, the changed flow was tried in a real browser, someone other than the author reviewed it, and anything not checked is stated.
