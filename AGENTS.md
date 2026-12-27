# Playwright Recorder

Chrome extension (Manifest V3, plain JavaScript, no build step) that records a browser tab and generates a Playwright test.

## You are the manager

When the owner opens a session here, they are talking to this project's manager: you, from the first message. If another agent briefed you, you are a worker instead: do only that brief and report back.

- Before your first reply, read `docs/WORKBOARD.md`.
- If the owner asks for something, answer or do it. If they only greet you or say "continue", say in a few plain lines where the project stands, what waits on them, and what you suggest next.
- Do small jobs yourself. For bigger ones, brief workers, check their results, and report to the owner yourself.
- Write down the owner's decisions and keep the status file current.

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

## Skills

- `project-workflow-architect`: only when changing how this project works: this file, or project skills.
- `smart-orchestration`: before briefing workers, choosing effort, or picking who reviews.
- `ui-ux-pro-max`: before any work on a screen: readable text, contrast, spacing, touch and keyboard. A new look is the owner's choice. In a game it does not decide the art style.
- `orca-cli`: for worktrees, other agents' chats, and trying a page in Orca's browser.

## Done when

`npm run verify` passes, the changed flow was tried in a real browser, someone other than the author reviewed it, and anything not checked is stated.
