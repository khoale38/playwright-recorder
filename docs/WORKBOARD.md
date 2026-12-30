# Workboard

## Approved, in order

Nothing approved is waiting.

## In progress

Nothing.

## Needs owner

- Chrome Web Store: material is ready, nothing submitted ([listing](store/listing.md)). Choose a name, because Microsoft's trademark rules say not to use "Playwright" in one (recommended: your own name, described as "for Playwright"). Then open a developer account and say whether to submit.

## Decisions

- 2026-12-27, owner: build a cleaner that removes the passwords it can identify from old recordings without deleting the recordings. It must say plainly that passwords typed with "show password" on cannot be found and that those recordings should be deleted. The original stays safe until the cleaned one is written.
- 2026-12-27, owner: answers typed into browser `prompt()` boxes stay saved as plain text, as the README says.
- 2026-12-30, owner: yes to deleting `safety-followup`, cleaning old recordings, file uploads that need no hand-editing, and preparing the Web Store material. Submitting was not part of it.
- 2026-12-30: no old recordings to clean on the Mac. The extension is not installed in its Chrome and no storage for it exists.

## Known gaps

- No automated check of the visible, hidden, recheck and picker keys pressed as real Chrome shortcuts; the checks fire the commands directly.
- A password box that the page first shows as plain text, without a password `autocomplete` or a password name or label, cannot be recognised. Neither can an editable block (`contenteditable`).
- "Remove saved passwords" does not look inside web addresses.
- Not tested: Chrome stopping the background worker while a finished recording is still being saved.
- A failed video save was checked with a simulated full disk, not a real one.
- Files dropped onto a page are not recorded as uploads. Uploads were tried on test pages only, not a real site.
- The store's user data FAQ asks for encryption of stored data; recordings are not encrypted by the extension.

## Finished

- 2026-12-30: files chosen in a file box are copied into the test, so it runs unedited. Web Store icons, package script, privacy policy, listing text and screenshots prepared; unused `downloads` permission removed. Reviewed by a second model family; `npm run verify` passed on the source and on the store package.
- 2026-12-30: "Remove saved passwords" on the Dashboard; slow saves survive Chrome stopping the background worker; boxes named as passwords are private. Reviewed by a second model family, `npm run verify` passed, and tried in a real browser by recording with the pre-fix version, then cleaning with this one (invented passwords).
- 2026-12-27: Bug, privacy and test check, reviewed by a second model. Fixed: stored passwords; pages able to put code into a test or read their iframes during replay; recordings or videos lost through Clear, a failed start, a double start, a failed video save or closing the tab; editor assertions on the wrong tab; URL path assertions failing in replay; other ports treated as the same site; Soft ignored with Retry. New `verify-safety.mjs` covers these with real video capture and nested cross-site iframes.
- 2026-12-25: Project instructions and this workboard added.
