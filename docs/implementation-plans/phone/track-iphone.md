# phone-ios: The iPhone track

[Index](index.md) · [Design](../../designs/phone.md) · Tier: sonnet engineer, sonnet reviewer, reviewed after each stage

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This track:** make it work well on an iPhone, from trusting the computer to a tap on an alert.

## How this track fits in

- The desktop app serves a web app to phones. There's no store app and no server of ours. The phone trusts the computer through the app's own certificate authority (CA), which the user installs once.
- **Core** builds everything shared. **You** build what's particular to the iPhone. **Another agent** builds Android at the same time, in its own worktree. You don't need to talk to each other.
- Work on the branch `phone-ios`, in a worktree of your own, made from `phone`. At each checkpoint, merge `phone` into it. When a stage has been reviewed, the orchestrator merges it back.
- You may edit **only the files listed below**. If you need anything else, including a word of text, write it under "Asked of core", tell the orchestrator, and carry on with something else.
- Update only your own row in the [index](index.md).

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-TRACKS`, `C-SAFE`, `C-UNTRUSTED`, `C-LOOK`, `C-DEVICES`, `C-GIT`. The [design](../../designs/phone.md), sections 4.1 to 4.7 and 5.3. You don't need the other task files. The two contracts you build on are at the end of this file, copied from [contracts.md](contracts.md).

## Files you own

| File | What |
|---|---|
| `src/phone/platform/ios.ts`, `ios.css` | `PhonePlatform` for the iPhone, and its styles. Core made placeholders |
| `src/shared/phone/trust-ios.ts` | The certificate profile and the steps |
| `tools/phone-ios/` | The S1 test page, and scripts to run the simulator |
| `docs/phone-iphone.md` | The iPhone page of the guide |
| `docs/media/phone-iphone/` | Its pictures |
| `test/phone-ios-*.test.cjs` | Tests |

## Your simulator

**The iOS simulator is available on this Mac,** with Xcode and iOS 27.2. Make devices of your own, and use only those:

```sh
xcrun simctl create office-species-ios "iPhone 17" com.apple.CoreSimulator.SimRuntime.iOS-27-2
xcrun simctl create office-species-ios-small "iPhone SE (3rd generation)" com.apple.CoreSimulator.SimRuntime.iOS-27-2   # for the narrow screen
xcrun simctl boot office-species-ios && open -a Simulator
xcrun simctl openurl office-species-ios <url>
xcrun simctl io office-species-ios screenshot <file>
xcrun simctl shutdown office-species-ios
```

- **Leave the others alone.** The simulators called "Kanji …" and `ky-*` belong to another project. Don't start, change, erase or delete them, or use the ready-made ones. Always give a device's name: `booted` could be somebody else's.
- It shares the Mac's network, so it reaches the fixture at the Mac's own private address (`ipconfig getifaddr en0`) or at 127.0.0.1. Browsers treat 127.0.0.1 specially, so use the private address for anything you want to believe.
- Your fixture's ports are **47831** and, for control, **47832**.
- **It has no camera,** so the scanner can't be tried there. Check that the app offers typing instead, and pair with the digits. The scanner itself has tests in core, and the user tries it on a real iPhone.
- `xcrun simctl keychain office-species-ios add-root-cert <file>` trusts the CA without the steps a person takes. Use it to save time, but go through the real steps by hand once.
- **It can't settle alerts.** We found no documentation that it supports web push. A pass there is encouraging, and a failure proves nothing.
- `simctl` can't tap. Use the `computer-use` skill if you have it, or an XCUITest, which can also press buttons on the Home Screen. Keep whatever you use in `tools/phone-ios`.
- **This Mac has no Java.** You don't need it, and shouldn't install it.

## Stage 1: S1, for the user to try

**Can start after phone-01,** which has `makeChain` in `src/main/phone/cert.ts` (P3) and the `web-push` package. It uses nothing else from core.

The question: does an app on the Home Screen, under our CA on an IP address, get alerts? Everything around it has worked, but nobody has seen that exact combination, and only a real iPhone can show it.

Build `tools/phone-ios/s1/`: one command that makes a certificate for a given address, serves a small page over HTTPS, and writes the certificate file for AirDrop. The page checks one thing at a time and shows a tick or a cross with the error's text, in Japanese and English:

1. Is it open from the Home Screen?
2. Was the service worker registered?
3. Can it make a key that can't be exported, and is it still there after closing the app and restarting the phone?
4. Does the camera read a QR code that the command prints in the terminal? Ask from a tap.
5. "Allow alerts," from a tap. Then the command sends one alert after 15 seconds, so there's time to lock the phone, and shows what Apple's service answered.
6. Does tapping the alert open the app at `#/open/test`? Try it both with the app closed and with it open.
7. The badge.

Also take `--cert` and `--key`, so the same page runs with your own certificate if S1 fails (Q6 in the design).

Try it all in the simulator first. Then check that the instructions under "First sitting" in [real-phones.md](real-phones.md) match what you built, and give the orchestrator any correction.

**Carry on with stage 2 without waiting for the user's answer.** Stage 3 needs it.

## Stage 2: Trust, install and layout

**Starts at checkpoint A** (phone-09): the fixture, the phone app and the frozen seam.

- **Trust:** `iosTrust.file` is a `.mobileconfig` profile with the root in it. iOS 27 calls it unverified, because it isn't signed. The user then has two separate things to do: install the profile in Settings, and turn on full trust under General → About → Certificate Trust Settings. People forget the second, so the steps have to say what goes wrong without it.
- **`install()`:** in Safari it's `needs-install`, with the steps for the Home Screen. From the Home Screen it's `ready`. Other browsers on iOS: find out what works, and say so.
- **Pairing:** scanning the desktop's QR with the Camera app opens Safari, which shows how to add the app and doesn't use the code. In the app, "Scan" reads the same QR.
- **Layout:** safe areas in both directions, the keyboard covering a text box, a page that bounces, zoom on focus, 200% text through the system's setting, VoiceOver's order, Japanese line breaks.
- **`onFront`:** iOS freezes a page in the background and may drop its connection without saying so. Coming back has to reconnect at once.
- **Removing:** the app, the profile, and how to check that it's gone.
- **Forged certificate (from phone-01):** with our root trusted, show that Safari on the simulator refuses a certificate for a DNS name (such as `bank.example`) signed by the intermediate's key, and one for another address. The name limit has only been checked against OpenSSL and macOS's verifier. Sign the forgeries the way `forge` in `test/phone-cert.test.cjs` does, and report anything accepted to core at once.
- The first version of `docs/phone-iphone.md`, with pictures from the simulator that show only the made-up office.

**Check** in the simulator: pair by hand once through the real steps; every connection command in P12; relaunching the app stays paired; both languages; the small device. `test/phone-ios-platform.test.cjs` covers the profile's content and `install()` for different browsers. The `C-CHECKS` for a step with screens.

## Stage 3: Alerts

**Starts after phone-11, and needs a pass from S1.** If S1 failed, the orchestrator says what to try. Do what the simulator allows, and mark the rest.

- `askForAlerts` from a tap, with the steps for each refusal: not on the Home Screen, or turned off, and then where to turn it on in Settings. `currentSubscription`, which can be gone after an update. `setBadge`.
- Check the declarative message that core sends: with the app closed, in front and in the background, and with our worker failing. It must never show twice.
- Tapping an alert has to land on the right page after connecting, also when the VPN is slow to wake.

## Stage 4: Instructions and approvals

**Starts at checkpoint B** (phone-14).

- Every command, and every state of an approval that the fixture can make, on both of your devices. Drop the connection and send the app to the background in the middle of each.
- A long approval: can you reach the end, and does Allow come on only then, also with 200% text and with VoiceOver?
- The Japanese keyboard: the Enter that picks a kanji doesn't send. What's typed is still there after coming back.
- Finish `docs/phone-iphone.md`, and go through it once from nothing on a new device of your own.
- Report anything wrong in the shared screens under "Asked of core", with the fixture commands that show it.

## Done when

- [ ] S1 is ready, and its result is recorded here
- [ ] Stages 2 to 4 pass in the simulator, with pictures in both languages
- [ ] The guide's page works from nothing
- [ ] Whatever only a real iPhone can show is in `real-phones.md`, not marked as passed here
- [ ] Your simulators are shut down

## Asked of core

| Date | What and why | Answer |
| --- | --- | --- |
| 2026-12-26 | **All tests fail until this is done.** `test/phone-server.test.cjs` ("the setup page has the certificate…") expects the placeholder: the root itself as `office-species.cer`. An iPhone now gets `office-species.mobileconfig`. Replace the loop over the two names with one over `iosTrust` and `androidTrust` that compares each file's type and body with what `trust.file` gives (tried on a copy, #913: 64 pass) |Done, and the certificate inside each file is checked against the page's fingerprint (phone-09) |
| 2026-12-26 | Text of `native.phone.steps`, all languages, from the iOS 27.2 simulator set to Japanese. `ios.install`: the entry is 「ダウンロード済みのプロファイル」, and add that 「未署名」 is expected. `ios.trust` has to say what goes wrong without it (stage 2 asks for this): 「これを忘れると、Safariに「接続はプライベートではありません」と表示されます。」 `ios.home`: 「…」→「共有」→「表示を増やす」→「ホーム画面に追加」, with 「ウェブアプリとして開く」 on. `ios.removeApp`: the menu says 「ブックマークを削除」 |Done in all languages (phone-09). Apple's names outside Japanese and English weren't seen |
| 2026-12-26 | `connection.front(true)` keeps a connection that was heard from in the last 30 seconds. If iOS dropped it without a word during a shorter absence, the old picture shows as connected until the watchdog. `onFront` can only say visible or not, so the fix is core's: after being hidden, reconnect (or wait a few seconds for an answer, then reconnect). Not seen on the simulator, which doesn't drop connections that way |Done: coming back connects again at once (phone-09) |
| 2026-12-26 | For phone-10: on an address that isn't a VPN, the guide has the person send the saved certificate to the iPhone. For an iPhone, `phone:saveRoot` should save `iosTrust.file` (name, type and body), the same as the setup page gives |Noted in [10-desktop.md](10-desktop.md) |
| 2026-12-26 | For phone-11: `askForAlerts` and `currentSubscription` can reject, or never answer. Whoever calls them needs to show both. P2 has no `why` for it |Noted in [11-alerts.md](11-alerts.md) |
| 2026-12-27 | Minor, `reasonFor` (`src/phone/approval.ts`): an answer refused as `answered` shows the reason of any `terminal` need the agent still has, so an older one gives "時間切れです" over "パソコンで回答済みです". Fixture: `approval`, `time-out`, `approval`, tap Deny, `{"do":"settle","how":"desk"}` | Done: an answer refused as `answered` shows no terminal reason. A request that goes without a tap can still show an older one, as a `terminal` need has no request ID |

## Execution record

| Stage | Check | Run ID | Result |
| --- | --- | --- | --- |
| 1 | `phone-cert` before the change | #250 | 18 passed |
| 1 | `phone-ios-s1` | #259 | 7 passed |
| 1 | Forged certificates on the iOS 27.2 simulator (`forged-check.cjs`) | #276 | Safari and the system verifier refuse every forgery and accept every control. #265 failed only on Safari's first, slow start |
| 1 | All tests | #331 | 1409 passed, 7 skipped |
| 1 | Types | #333 | ok |
| 1 | S1 page by hand on the simulator, through the real profile and trust steps | none | Home Screen, service worker, key (still there after closing the app) and badge call pass. No camera to read with. `pushManager.subscribe` never answers, so no alert was sent |
| 1 | S1 on a real iPhone | none | **Not run yet** (user) |
| 1 | `phone-ios-s1` after the review, red then green | #465, #467 | 1 failed, then 8 pass |
| 2 | Baseline: iPhone, protocol, server and app tests at 4e98a8b | #808 | 123 pass |
| 2 | Profile, red then green | #815, #816 | 4 failed, then 7 pass |
| 2 | Browsers on iOS, red then green | #818, #819 | failed, then 30 pass |
| 2 | Styles, red then green | #852, #853 | 1 failed, then 12 pass |
| 2 | Forged certificates | #276 (stage 1) | `cert.ts` is unchanged since |
| 2 | By hand, iPhone 17, iOS 27.2 in Japanese, fixture on 127.0.0.1: the setup page, profile, full trust, Add to Home Screen, typed code and the four digits | none | Pass. Without full trust Safari refuses. A Safari tab doesn't use the code |
| 2 | By hand: relaunch; `drop`, `question`, `sleep`, `wake`, `quit`, `restart`, `silence`, `remove`; home and back, also after 100 s | none | Pass |
| 2 | By hand: the simulator's WebKit network process killed, to stand in for iOS dropping storage | none | Reconnects, still paired, no storage notice |
| 2 | By hand: text size `accessibility-large` in both languages, both landscape ways, iPhone SE, keyboard on the code box, Japanese and English, the accessibility tree's order | none | Pass after the styles. Before them the text size was ignored and the header was blurred |
| 2 | By hand: delete the app and the profile | none | Gone from Settings. Safari can still show the page from its cache |
| 2 | Types, locales, licences, build, smoke | #895, #899, #900, #901, #902 | pass |
| 2 | All tests | #906 | **1696 pass, 1 fails**, 7 skipped: core's setup page test (see "Asked of core") |

| 3 | Baseline: iPhone, alert, approval and app tests at 999b324 | #1565 | 156 pass |
| 3 | By hand, iPhone 17 in Japanese, fixture on the Mac's private address: refuse alerts, allow them in Settings, press the switch again, the number on the icon | none | Refusal and the iPhone's step show. `pushManager.subscribe` never answers, so after 60 s "couldn't be turned on". The number is right. **No alert was received** |
| 3 | Core's declarative message against WebKit's parser (`NotificationJSONParser.cpp`, read on 2026-12-27) | none | Valid: `web_push` 8030, `title`, an absolute `navigate`, `app_badge` at the top. No `mutable`, so an iPhone that takes it shows it itself and never runs our worker |
| 4 | Buttons moving, red then green | #1576, #1577, #1589, #1590 | 3 failed, 17 pass; then 1 failed, 17 pass |
| 4 | Room for a command at large sizes, red then green | #1594, #1595 | 1 failed, then 17 pass |
| 4 | By hand, iPhone 17 (Japanese) and SE (English), largest text size: buttons while an identical request arrives and goes, and while the action changes to a shorter one | none | Still, after the fix |
| 4 | By hand: pinch zoom, stacked marks, long joined letters, U+FDFD, emoji; Allow only after the end; applied, desk, back, time-out, sleep, wake, quit, restart, home and back before and after a tap; an instruction with the connection dropped; the Japanese on-screen keyboard's 確定; the accessibility tree's order | none | Pass |
| 4 | The guide from nothing on a new iPhone 17 in English (made, used, deleted): setup page, profile, trust, Add to Home Screen, typed code, four digits, then removal | none | Pass. No camera. The website data list was empty |
| 3, 4 | All tests; types; locales; licences; build; smoke | #1597, #1598, #1599, #1600, #1601, #1602 | 2597 pass, 7 skipped; all pass |
| 4 | `tools/demo-phone.cjs` | #1603 | pass |
| 4 | WebKit's anchoring off only where the buttons are, red then green; all tests; the buttons again on the iPhone 17 | #1604, #1605, #1607 | 1 failed, then 17 pass; 2597 pass, 7 skipped; still |

| Stage | Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- | --- |
| 1 | 1 | A `/report` of `null` or one that can't be printed stops the server; no README; Add to Home Screen steps and Android steps in `real-phones.md` were wrong | All | |
| 2 | 1 | The guide assumed a setup QR code, which only a VPN address gets (design 5.3); two pictures older than the final styles; no way to tell old profiles apart; the pictures' folder not in the file table | All | |

Deviations:

- The S1 profile is built in `tools/phone-ios/s1`, not by `trust-ios.ts`, which needs core's `trust.ts`.
- S1 has two more files under `tools/phone-ios`: `forged-check.cjs`, and `drive/`, an XCUITest that takes taps from files.
- The app's script for the S1 page has no unit test. It was tried on the simulator.

Stage 2 deviations:

- `onFront` is the plain browser's. `visibilitychange` fires in the Home Screen app, and nothing more was needed on the simulator.
- A browser inside another app is `unsupported`, told by a user agent without `Safari/` or with a known app's name. One that opens pages in Safari's own view can't be told apart.
- Chrome, Firefox and Edge are treated as Safari (`needs-install`). The simulator has none of them, so that isn't verified.
- The fixture ran on ports 47851 and 47852: 47831 was in use by the S1 test page, and 47841 by another process.
- `Drive.swift` gained `rotate`.
- After the review: the pairing screen, and `digits.jpg`, `home-ja.jpg` and `home-en.jpg`, redone with the final styles. None of this has a run ID. A profile's details and fingerprint checked there too.
- A deleted Home Screen icon came back once, when the simulator was shut down seconds after deleting it. Deleting again removed it for good.
- Sending the saved file to a phone (AirDrop or cable) hasn't been tried.
- Not tried on the simulator: a private network address (loopback only, which browsers treat specially), the scanner reading a code (its camera shows a test pattern), and VoiceOver itself.

Stage 3 and 4 deviations:

- The user had stage 3's simulator part done without S1's result, which is still not in.
- Two iPhone faults, both fixed in the track's files. At the largest text size a request arriving above moved the buttons off the screen (683 to 1694 points), and with WebKit's own anchoring, one leaving sent the page to its end. `ios.ts` now keeps the buttons where they were, and `ios.css` turns WebKit's anchoring off on pages that have them. It starts from `ios.onFront`, which the app calls once: P2 has no other place. It finds the buttons by `[data-deny]`.
- On the SE at the largest size a command had three letters a line: `ios.css` caps the margins and line numbers.
- `Drive.swift` gained flings and `pinch`.
- The fixture ran on 47861 and 47862: the user's S1 server had 47831.
- VoiceOver itself isn't in the simulator: only the accessibility tree was read.

Only a real iPhone can show (stages 3 and 4; [real-phones.md](real-phones.md) rows 23 to 31): alerts, and everything about them; VoiceOver; the keyboard and the buttons on a real screen; the number on the icon; alerts turned off in Settings.

Only a real iPhone can show: alerts (S1, **result not in**, stage 3 waits for it), the camera reading the QR code, what iOS does to the connection and storage after hours in the background, VoiceOver, other browsers on iOS, and the trust steps on a real device.

Hand-off:

**For stage 3:** give `askForAlerts` and `currentSubscription` a time limit in `ios.ts`. `tools/phone-ios/drive` taps by label, or `at` a point; an alert or a sheet can take 20 seconds to appear when the Mac is busy. The simulators `office-species-ios` (set to Japanese) and `office-species-ios-small` are shut down, not deleted.

**From phone-09 (P2 changed):** `install()` may answer `unsupported`, for a browser on the iPhone that can't be used (see the seam below). Merge `phone` to get the type and the text. With `needs-install` or `unsupported` the app never uses a code.

**From phone-11 (stage 3 can start once S1 is in):** as above for the app: switches in Settings, `push` and `notificationclick` in `src/phone/sw.js` (the push is declarative, so iOS may show it itself), `#/open/<alert ID>`. The 60 second limit on `askForAlerts` and `currentSubscription` is in `src/phone/alerts.ts`; one in `ios.ts` isn't needed. The fixture's `alert` sends a real push, and none to an app in front.

**From phone-04:** the placeholders are in place. The plain platform is `browser` in `src/phone/platform/browser.ts`; yours spreads it and replaces what differs. Tests load TypeScript with `test/load-ts.cjs`, which skips `.css` imports. `test/phone-protocol.test.cjs` (core's) checks only what has to survive your work: your platform's `kind`, that every one of your `StepId`s is in `steps` or `removeSteps`, and the plain browser's behavior. The placeholder's certificate file, `install()` and refusal steps are tested in `test/phone-ios-platform.test.cjs`, which is yours to replace. `browser.askForAlerts` rejects if `pushManager.subscribe` throws (a bad key, or a push service that can't be reached): it has no `why` for that. Handle that where you use it.

- iOS 27 steps, as seen: Settings shows "Profile Downloaded"; Install, Install, Install. General → About → Certificate Trust Settings, switch, Continue. Safari: "…" → Share → View More → Add to Home Screen, "Open as Web App" on.
- Correction to the first sitting's steps: it is not just Share → Add to Home Screen. In iOS 27's Safari it is "…" → Share → View More → Add to Home Screen, with "Open as Web App" on. `real-phones.md` and `tools/phone-ios/s1/README.md` say so.
- `simctl keychain reset` leaves added roots trusted. Delete the simulator to be rid of them.
- A web push subscription can wait for ever (it does on the simulator), so `askForAlerts` needs a time limit, and `getSubscription` can hang too.

## Contracts, copied from contracts.md

### P2, the seam

*Made by 04. Used by 06, 09, 11 and both tracks. Frozen at checkpoint A.*

```ts
// src/shared/phone/trust.ts
export type StepId =
  | 'ios.download' | 'ios.install' | 'ios.trust' | 'ios.home' | 'ios.open' | 'ios.scan' | 'ios.alerts' | 'ios.alertsOff' | 'ios.removeApp' | 'ios.removeTrust'
  | 'android.download' | 'android.install' | 'android.warning' | 'android.open' | 'android.app' | 'android.shortcut' | 'android.alerts' | 'android.alertsOff' | 'android.removeApp' | 'android.removeTrust';
export interface TrustSteps { file: { name: string; type: string; body(root: Uint8Array): Uint8Array }; steps: StepId[]; removeSteps: StepId[] }

// src/phone/platform/types.ts
export interface PhonePlatform {
  kind: 'ios' | 'android' | 'other';
  /** Is it running the way it has to for pairing and alerts? */
  install(): { state: 'ready' | 'needs-install' | 'optional' | 'unsupported'; steps: StepId[] };
  /** Must be called from a tap. */
  askForAlerts(vapidKey: string): Promise<{ ok: true; subscription: PushSubscriptionJSON } | { ok: false; why: 'denied' | 'needs-install' | 'unsupported'; steps: StepId[] }>;
  currentSubscription(): Promise<PushSubscriptionJSON | null>;
  setBadge(count: number): void;
  onFront(cb: (visible: boolean) => void): () => void;
}
```

- `unsupported`: this browser can't be used at all. The phone app says so in its own words (`phone.pair.unsupported`), shows any `steps`, and doesn't use a code. With `optional`, the app shows `steps` on the first page once paired. // added by 09
- The text of each step is `native.phone.steps.<id>`, because both the setup page (main) and the phone app show it.
- `trust-ios.ts` exports `iosTrust: TrustSteps`, `trust-android.ts` exports `androidTrust: TrustSteps`, `ios.ts` exports `ios: PhonePlatform`, and `android.ts` exports `android: PhonePlatform`.
- `<html>` has `data-platform="ios"`, `"android"` or `"other"`. Each track has a stylesheet of its own, `ios.css` or `android.css`, imported by its platform file.

### P12, the fixture

*Made by 08. Extended by 11, 12 and 14. Used by 09 and both tracks.*

```sh
node tools/phone-fixture/serve.cjs --address <ip> [--bind <ip>] [--port 47820] [--control 47900] [--state <folder>] [--lang ja|en] [--vpn] [--auto-pair]
```

- It prints one line of JSON when it's ready: `{ "url", "setupUrl", "rootFile", "code", "control" }`. `setupUrl` is null without `--vpn`.
- `--state` keeps the certificates and phones between runs, so the root is installed only once. The default is a temporary folder.
- `--bind` is needed for the Android emulator, which sees this Mac's loopback as `10.0.2.2`: `--address 10.0.2.2 --bind 127.0.0.1`.
- `--auto-pair` presses the desktop's Pair button for you.
- Control it with `POST http://127.0.0.1:<control>/` and `{ "do": <name>, … }`:

| `do` | Does |
|---|---|
| `code`, `confirm`, `remove`, `permit` (`can`) | What the desktop's settings do |
| `drop`, `silence` (`ms`), `sleep`, `wake`, `quit`, `restart` | The connection closes, goes quiet, the computer sleeps or wakes, the app quits, or it comes back with a new run ID |
| `question`, `answer-at-desk`, `deliver`, `fail`, `cut-off` | Something happens in the office |
| `alert` (`kind`) | From 11: a real push to the paired phone |
| `delay` (`stage`, `ms`), `halt-at` (`stage`) | From 12: a command waits, or the app dies, before a stage |
| `approval` (`tool`, `input`), `change`, `withdraw`, `time-out`, `back`, `settle` (`how`) | From 14: a request arrives, changes, goes away, runs out, or the person comes back to the desk; and how an answer turned out |
| `state` | Answers with what the office holds, to compare with the phone |
