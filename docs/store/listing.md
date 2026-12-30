# Chrome Web Store listing

Prepared, not submitted. Submitting needs the owner's yes. Build the upload with `node scripts/package.mjs` (writes `dist/`).

## Before submitting

- **Name.** Microsoft's [trademark rules](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks/usage/general) say not to use its brand names in a product name, so "Playwright Recorder" risks rejection or a takedown. Recommended: a name of your own, described as "for Playwright" in the text.
- **Account.** A developer account with a one-time fee, 2-step verification, a contact email (cannot be changed later), a publisher name and a trader or non-trader declaration.
- **Encryption.** The store's [user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) asks for strong encryption of stored user data. Recordings are not encrypted by the extension, and a reviewer may raise it.

## Store listing

- **Summary** (132 characters at most): Record what you do in a tab and get a Playwright test, with a video. Recordings stay in your browser.
- **Category:** Developer Tools
- **Language:** English
- **Icon:** `extension/icons/icon128.png`
- **Screenshots** (1280×800): `screenshot-1-assertions.png`, `screenshot-2-editor.png`, `screenshot-3-dashboard.png`
- **Privacy policy:** https://github.com/khoale38/playwright-recorder/blob/main/PRIVACY.md

**Description:**

> Turn what you do in a browser tab into a Playwright test.
>
> Press Start, use your app, press Stop. You get a .spec.ts that replays your clicks, typing, selections and small file uploads (up to 1 MB a file, 4 MB a recording), waits for your saves, and checks what you asked it to check.
>
> - Add checks while recording: text, value, visibility, count, ARIA snapshot, screenshot
> - Edit, reorder and replay steps before you export
> - Text in recognised password boxes is not stored; the test reads E2E_PASSWORD
> - Optionally keep a video of the tab with a recording
> - No account and no server: recordings stay in your browser
>
> This is an independent tool. It is not made, endorsed or supported by Microsoft or the Playwright project.

## Privacy tab

**Single purpose:** record the user's actions in a browser tab and turn them into an automated browser test.

| Permission | Justification |
|---|---|
| `activeTab` | Act on the tab where the user opened the extension; Chrome requires that before `tabCapture` can record its video. |
| `scripting` | Add the recorder to the tab being recorded, including tabs opened before install. |
| `storage` | Keep the steps, options and recordings in the browser. |
| `unlimitedStorage` | Recordings with video exceed the normal storage quota. |
| `tabCapture` | Record video of the tab the user chooses to record. |
| `offscreen` | Run the video recorder, which a service worker cannot do. |
| `webNavigation` | Record page loads, reloads, frames and new tabs as test steps. |
| `webRequest` | Note which save request a click caused, so the test waits for it. Requests are observed, never changed or blocked. |
| `debugger` | In-browser replay only: send real clicks and key presses to the tab being replayed. Chrome shows its debugging bar while attached. |
| Host access to all sites | The user can record a test on any site, including their own local and private apps. |

**Remote code:** none. All scripts ship in the package. `vendor/playwright-injected.js` is Playwright's own selector engine (Apache-2.0, licence included); it contains `eval` calls for Playwright features this extension does not use.

**Data collected** (tick these, stored on the device only): web history, user activity, website content. Tick "authentication information" and "personally identifiable information" too: recordings can contain either when the user types them.

**Certifications:** no selling, no use unrelated to the single purpose, no creditworthiness use.

## Notes for the reviewer

1. Open any page with a form, open the popup, press **Start recording**.
2. Type in a field and press a button, then **Alt+Shift+click** some text to add a check.
3. Press **Stop**. The popup shows the test. **Edit steps** and **Dashboard** show the rest.
4. No sign-in or account is needed.
