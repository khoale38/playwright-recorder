# Workboard

## Approved, in order

1. Password cleaner for old recordings (owner said go, 2026-12-27). See In progress.

## In progress

Two pieces, being finished together by one background job (`/tmp/pwr2/run.sh`, started 2026-12-27 evening):

- **Half done, never run in a browser:** slow saves survive Chrome stopping the background worker; text boxes named as passwords are private; new checks `verify-options`, `verify-shortcuts`, `verify-worker`. Saved on the local branch `safety-followup` in this folder. Not pushed.
- **Password cleaner:** Codex writes it on top of that branch in `/tmp/pwr2/job`, from the brief `/tmp/pwr2/brief.md`.
- **Results:** `/tmp/pwr2/RESULT.md` (suites, proof on the old code, Gemini review), `/tmp/pwr2/codex.md` (what Codex wrote).
- **Next step:** read RESULT.md, read the diff in `/tmp/pwr2/job` against `origin/main`, fix what failed, rerun `npm run verify` while holding the heavy-work slot, then commit to main and push. An empty Gemini answer is not a pass. If `/tmp` was emptied, start again from the branch and the decision below.

## Needs owner

- Still open, asked 2026-12-27: file uploads that work without hand-editing, and Chrome Web Store preparation (nothing submitted). Neither is approved.

## Decisions

- 2026-12-27, owner: build a cleaner that removes the passwords it can identify from old recordings without deleting the recordings. It must say plainly that passwords typed with "show password" on cannot be found and that those recordings should be deleted. The original stays safe until the cleaned one is written.
- 2026-12-27, owner: answers typed into browser `prompt()` boxes stay saved as plain text, as the README says.

## Known gaps

- No automated check: "matches screenshot" assertions run twice against a baseline, the visible/hidden/recheck/picker keys pressed as real Chrome shortcuts, and a custom test ID attribute together with unique text.
- Unproven: if Chrome stops the extension's background worker while a save request is still running, the wait for that save may be missing from the test.
- A password box that the page first shows as plain text, without a password `autocomplete`, cannot be recognised as a password.
- A failed video save was checked with a simulated full disk, not a real one.

## Finished

- 2026-12-27: Bug, privacy and test check, reviewed by a second model. Fixed: stored passwords; pages able to put code into a test or read their iframes during replay; recordings or videos lost through Clear, a failed start, a double start, a failed video save or closing the tab; editor assertions on the wrong tab; URL path assertions failing in replay; other ports treated as the same site; Soft ignored with Retry. New `verify-safety.mjs` covers these with real video capture and nested cross-site iframes.
- 2026-12-25: Project instructions and this workboard added.
