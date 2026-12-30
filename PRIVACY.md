# Privacy policy

Last updated 30 December 2026. This covers the Playwright Recorder browser extension.

**The extension sends your recordings to nobody.** It has no server, no account, no analytics and no advertising. The developer receives none of your data and does not sell or share any. The sites you use still receive your actions, as they would without the recorder.

## What is collected, and only while you record

- Addresses of the pages you visit in the recorded tabs.
- What you click, type and choose, and the text you check with an assertion. Text typed into boxes recognised as password boxes is not saved. A box first shown as plain text, with no password name, label or `autocomplete`, is not recognised, and neither is an editable text block.
- Method, path, status and GraphQL operation name of the requests that save data, so the test can wait for them.
- Video of the recorded tab, if you keep video on.
- Names of files you pick in a file box, and their contents if "Copy uploaded files into the test" is on and they are within 1 MB each and 4 MB per recording.
- Answers typed into browser prompt boxes, as plain text.

Recordings can therefore hold personal or confidential information from the pages you record.

## Where it is kept

In the extension's own storage in your browser. It is not separately encrypted. The extension transfers it nowhere; a test or video you copy or download goes wherever you send it. In-browser replay repeats your steps on the site you recorded, which sends them to that site as your own actions would.

## Deleting it

Delete a recording in the Dashboard, clear the current one in the popup, or remove the extension, which deletes everything it stored. "Remove saved passwords" clears the passwords it can identify from older recordings.

## Limited use

Data is used only to make and replay your tests. The use of information received from Chrome APIs adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements.

## Contact

Open an issue at https://github.com/khoale38/playwright-recorder/issues. Do not include recorded data there; issues are public.
