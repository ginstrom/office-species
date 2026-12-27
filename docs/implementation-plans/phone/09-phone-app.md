# phone-09: The phone app

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** the web app: pairing, scanning, the reading screens, connection states, and all its text.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SHARED-FILES`, `C-UNTRUSTED`, `C-TEXT`, `C-LOOK`, `C-GIT`. [contracts.md](contracts.md): P1, P2, P12. The [design](../../designs/phone.md), sections 4.1 to 4.3 and 5.9, for the screens and wording.

## Requirements

- **Home** is one page: name and connection; who's waiting, oldest first; active jobs with faces and stage; the last 10 results. When nobody needs you, the bear says so, from `flavor.json`. The first line uses the tray's words and number.
- **A job, an agent, a question and Settings** have pages of their own, as in 4.2. There's no terminal text. A file shows its path with a note that it's on the computer.
- **Pairing:** `#/pair/<code>` in the address, a scanner in the app, or typing the digits. Then the four digits to compare. The code leaves the address and the history once read.
- **Connection states** as in 4.3, with the time of the last contact. Reconnect after 1, 2, 4, 8 and then every 15 seconds, and at once when the page comes to the front or the network returns. A gap in `n` or a new `run` means a new connection and snapshot.
- The last view is saved without the contents of approvals. A removed phone deletes its key and saved data and says so.
- Versions differ: reload once, then ask the person to update the app on the computer.

## Dependencies

phone-04's protocol, `PhonePlatform` and `browser.ts`. phone-08's fixture. phone-02's shared question helpers. `jsqr` was added by phone-01.

## Guidance

- `src/phone/`, built by a Vite configuration of its own, `vite.phone.config.ts`, into `out/phone`. Add it to `npm run build` and to `files` in `electron-builder.yml`, and update `test/package-contents.test.cjs`, which lists those folders. Pictures from the demos mustn't land in `out/phone`.
- React and the same i18next setup, with only offered languages. The page starts in the language of `hello`, and follows `office.lang`. Give the pages a hash address each, through the browser's history, so Android's back button works.
- **Keep the connection apart from the screens:** a class with no React in it, that takes a clock, a socket and storage, so tests can run it in Node.
- The device key is ECDSA P-256 from WebCrypto, not extractable, in IndexedDB with the last snapshot. Safari may refuse storage in private mode: say so.
- **An iPhone's Home Screen app doesn't share storage with Safari.** So if `install().state` is `needs-install`, show those steps and **don't use the code**.
- The scanner asks for the camera only after a tap, stops it as soon as the page is left, and accepts only a code for this office's own address. If the camera is missing or refused, it offers typing. Decoding is a function that takes pixels, so a test can give it a picture.
- The service worker keeps the app's own files and always asks the office first. It never saves the office's data or holds commands. phone-11 adds alerts to it.
- Paths from agents and `https` links: plain text, `rel="noreferrer"`, a new tab.
- Fonts come from `src/locales/<code>/fonts` for headings. Sprites come from `assets/sprites`. Draw them at whole multiples.
- Commands come in phone-12 and approvals in phone-14. Leave room for them, but show no dead buttons.
- **Text, last and in one commit** (`C-SHARED-FILES`): the block `phone`, and `native.phone` with the setup page and every `StepId`. Write good first wording for the steps. The tracks will ask for corrections once they've seen the real screens.
- `check:locales` reads the code for text. Add `src/phone` to what it reads, if it doesn't already.

## Verification

- `test/phone-app.test.cjs`: the connection class against the real server: pairing, a wrong code, reconnecting with each delay, a missed update, a new run, stale after 30 seconds, removed, a version that differs, and a phone whose clock is an hour off. The scanner's function on a drawn QR code, a rotated one, and one for another address.
- `tools/demo-phone.cjs`, new: starts the fixture and opens the built page in an Electron window at 320, 375 and 430 px, in Japanese and English, at 100% and 200% text. It fails if anything is wider than the page, a button is under 44 px, or the page reports an error. Pictures go in `out/phone-demo`. Chromium's `--use-fake-device-for-media-stream` and `--use-file-for-fake-video-capture` can show a QR code to the scanner.
- Extend `tools/walk-locale.cjs`, or the demo, to look for untranslated text on the phone's pages.
- Look at the pictures yourself. Then the full `C-CHECKS`.

**Checkpoint A.** With this step reviewed, tell the orchestrator that P1 and P2 are frozen.

## Done when

- [x] A browser at phone width pairs with the fixture and comes through every connection command
- [x] The demo passes in both languages and is in CI and the roadmap's list
- [x] The built size is in `log.md`
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Red: connection and scanner tests against stubs | #637 | 15 of 15 fail |
| `test/phone-app.test.cjs` | #710 | 20 pass |
| `npm run typecheck` | #732 | pass |
| `npm run check:locales` | #731 | pass; drafts still lack 742 keys each, none of them the phone's |
| `npm run check:licenses` | #736 | pass |
| `npm run build` | #737 | pass |
| `node tools/smoke.cjs` | #744 | pass |
| `npm run test:focused` | #745 | 1670 pass, 7 skipped. The run before it, #741, at a load average near 100, failed one assertion in `test/hook-user-status-line.test.cjs`, which passes alone |
| `node tools/demo-phone.cjs` | #748 | pass in Japanese and English |
| Review 1, red | #766 | 18 fail, the new tests |
| Review 1: screens, and the reviewer's six probes | #776, #778 | 9 pass, 6 pass. Probe C's stand-in storage still has the old `forget`, so it shows a key left; the new test covers it |
| Review 1: typecheck, locales, licences, build, smoke | #777, #779, #780, #781, #785 | pass |
| Review 1: `npm run test:focused` | #787 | 1688 pass, 7 skipped |
| Review 1: `node tools/demo-phone.cjs` | #789 | pass in Japanese and English |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | B1 old picture shown as connected; B2 the worker hangs on a dropping network; B3 no install steps after pairing, no way to say a browser can't be used; N1 to N6; a killed test run left its fixture running | All | |

Deviations:

- The service worker is `src/phone/sw.js`, filled in by the Vite build, so that it knows the hashed file names.
- A phone that isn't paired connects once to hear the language from `hello`, then closes.
- The phone build cuts `app.json` down to the blocks the phone shows.
- A new flavor sign, `phoneClear`, is the bear's line when nobody needs you. The demo never reaches that state, so the line hasn't been looked at.
- The demo went into CI and the roadmap, which are shared files beyond text.
- No answer controls here, so sending `ref.labels` as shown is carried to phone-12.
- Only Japanese headings use a pixel font. Latin ones use the system font.
- Not tried: a real phone, simulator or emulator, Safari, its private mode, and a real camera. The scanner read Chromium's fake camera, and the demo accepts the fixture's certificate without checking it.
- Checkpoint A: P1 is unchanged and now frozen. P2 is frozen too, after one change from the review: `install()` may answer `unsupported`.
- `PhoneStorage.forget` takes no device when the person presses Forget. The view's `storage` may be `kept`: a deletion failed.
- The fixture stops when a parent that opened an IPC channel to it goes away. Tests and the demo do.

Hand-off:

**From phone-04:** `browser.askForAlerts` rejects if `pushManager.subscribe` throws (a bad key, or a push service that can't be reached): it has no `why` for that. Catch it wherever the app asks for alerts.

**From phone-08:** the fixture is `tools/phone-fixture` (see its README). It serves `out/phone` when `out/phone/index.html` exists, read once at each start. Its setup page shows the text's keys until `native.phone` is in the locale files (`steps.<StepId>` can be nested or one key). With `--port 0 --control 0` it takes free ports and prints them in its first line. `--auto-pair` pairs, and `permit` gives permissions.

**From phone-06:** the setup page's text is `native.phone.setup.{title,download,fingerprint,other.ios,other.android}` and `native.phone.steps.<id>`. The files are served with `style-src 'self'` and `script-src 'self'`: no inline scripts, `<style>` or `style` attributes written in HTML (setting styles from script through the DOM is allowed). Files under `assets/` with a hash of 8 or more characters after a `-` are cached for long; the rest is `no-cache`. A query string is ignored. After `paired` a `welcome` follows on the same connection. `no` comes with `code`, `auth`, `full` or `declined`, then the close; `declined` also means a newer code or request replaced this one.
