# phone-android: The Android track

[Index](index.md) · [Design](../../designs/phone.md) · Tier: sonnet engineer, sonnet reviewer, reviewed after each stage

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This track:** make it work well on an Android phone, from trusting the computer to a tap on an alert.

## How this track fits in

- The desktop app serves a web app to phones. There's no store app and no server of ours. The phone trusts the computer through the app's own certificate authority (CA), which the user installs once.
- **Core** builds everything shared. **You** build what's particular to Android. **Another agent** builds the iPhone at the same time, in its own worktree. You don't need to talk to each other.
- Work on the branch `phone-android`, in a worktree of your own, made from `phone`. At each checkpoint, merge `phone` into it. When a stage has been reviewed, the orchestrator merges it back.
- You may edit **only the files listed below**. If you need anything else, including a word of text, write it under "Asked of core", tell the orchestrator, and carry on with something else.
- Update only your own row in the [index](index.md).

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-TRACKS`, `C-SAFE`, `C-UNTRUSTED`, `C-LOOK`, `C-DEVICES`, `C-GIT`. The [design](../../designs/phone.md), sections 4.1 to 4.7 and 5.3. You don't need the other task files. The two contracts you build on are at the end of this file, copied from [contracts.md](contracts.md).

## Files you own

| File | What |
|---|---|
| `src/phone/platform/android.ts`, `android.css` | `PhonePlatform` for Android, and its styles. Core made placeholders |
| `src/shared/phone/trust-android.ts` | The certificate file and the steps |
| `tools/phone-android/` | The S2 test page, and scripts to make and run the emulator |
| `docs/phone-android.md` | The Android page of the guide |
| `test/phone-android-*.test.cjs` | Tests |

## Your emulator

**The Android emulator is available on this Mac,** version 37.3, with an Android 15 image that has Play services (`system-images/android-35/google_apis_playstore/arm64-v8a`), in `~/Library/Android/sdk`. The emulator is at `~/Library/Android/sdk/emulator/emulator`, which isn't on the path. `adb` is.

**This Mac has no Java** (`/usr/bin/java` is only a stub), so `sdkmanager`, `avdmanager` and Gradle don't run. You don't need them, and shouldn't install Java. Make the device by writing two files:

```ini
# ~/.android/avd/office-species-android.ini
avd.ini.encoding=UTF-8
path=~/.android/avd/office-species-android.avd
path.rel=avd/office-species-android.avd
target=android-35
```

```ini
# ~/.android/avd/office-species-android.avd/config.ini
avd.ini.encoding=UTF-8
PlayStore.enabled=yes
abi.type=arm64-v8a
hw.cpu.arch=arm64
hw.cpu.ncore=4
hw.ramSize=2048
hw.lcd.width=1080
hw.lcd.height=2400
hw.lcd.density=420
hw.keyboard=yes
hw.gpu.enabled=yes
hw.gpu.mode=host
hw.camera.back=virtualscene
disk.dataPartition.size=6G
image.sysdir.1=system-images/android-35/google_apis_playstore/arm64-v8a/
tag.id=google_apis_playstore
tag.display=Google Play
target=android-35
```

```sh
~/Library/Android/sdk/emulator/emulator -avd office-species-android -port 5590 -no-boot-anim
adb -s emulator-5590 wait-for-device
adb -s emulator-5590 shell am start -a android.intent.action.VIEW -d '<url>'
adb -s emulator-5590 exec-out screencap -p > <file>
adb -s emulator-5590 emu kill
```

We haven't started a device made from exactly these lines. If it doesn't boot, look at the settings the emulator adds itself, and correct this file. For the narrow screen, change the size with `adb -s emulator-5590 shell wm size 720x1280` and `wm density`, and put it back with `reset`.

- **Leave the others alone.** The `ky-*` devices belong to another project. Don't start, change or delete them, and don't copy their disks. Always use `-s emulator-5590`. Never run `adb kill-server`: it would cut off somebody else's device.
- **It sees this Mac's loopback as `10.0.2.2`.** Your fixture is `--address 10.0.2.2 --bind 127.0.0.1 --port 47841 --control 47842`. The certificate is then for 10.0.2.2, as the phone sees it.
- The image doesn't allow `adb root`, so the CA is installed by hand through Settings, as a person does. That needs a screen lock: `adb -s emulator-5590 shell locksettings set-pin 1111`. Keep the fixture's `--state` folder, so it's needed only once.
- `adb shell input` and `uiautomator dump` can press things. Keep your scripts in `tools/phone-android`.
- **It gets real alerts.** One was delivered in our test, without signing in to anything. They go through Google with general text only, and cost nothing.
- It has Chrome 124. A newer one needs somebody to sign in to the Play Store, so that check belongs to a real phone. Don't sign in to anything.
- **It can't show** a real change between Wi-Fi and mobile data through a VPN.

## Stage 1: S2

**Can start after phone-01,** which has `makeChain` in `src/main/phone/cert.ts` (P3) and the `web-push` package. It uses nothing else from core.

Two questions. Does Chrome really install the app from a private address, or only make a shortcut? Google's server builds the installed package, and it may not be able to fetch the icons. And do alerts work with a current Chrome? They already work in a tab with Chrome 124.

Build `tools/phone-android/s2/`: one command that makes a certificate for a given address, serves a small page over HTTPS with a manifest, icons and a worker, and hands out the certificate. The page shows a tick or a cross with the error's text, in Japanese and English, for: the worker; a key that can't be exported and survives closing; installing, and what Chrome made of it; alerts, sent 15 seconds after the tap; tapping the alert with the app closed and open; and the badge.

Record what happens in the emulator: the install menu's words, whether the app appears in the app list or only on the Home Screen, whether it opens without an address bar, and what `adb -s emulator-5590 shell pm list packages | grep webapk` says. Alerts mustn't depend on installing.

Then check that the instructions under "First sitting" in [real-phones.md](real-phones.md) match what you built, and give the orchestrator any correction. **Carry on without waiting for the user's answer.** It only affects wording.

## Stage 2: Trust, install and layout

**Starts at checkpoint A** (phone-09): the fixture, the phone app and the frozen seam.

- **Trust:** `androidTrust.file` is the root as a certificate file that Android offers to install as a **CA certificate**, not as one for VPN or Wi-Fi. Android warns that somebody could watch your traffic, and later keeps a notice that the network may be monitored. Say so in advance, and why this one can only be used for this one address. Settings differ between makers, so give the search word as well as the path.
- **`install()`:** `optional` in a tab, `ready` when installed. Use what S2 found for the wording. Samsung Internet and Firefox: Firefox isn't supported, and the page has to say so.
- **Pairing:** scanning the desktop's QR opens the page, which pairs straight away. Then it offers to install. Check whether the installed app shares its storage with the tab, so that nobody pairs twice.
- **Layout:** the back button on every page and from an alert, gesture bars, the keyboard covering a text box, 200% text through the system's setting, TalkBack's order, Japanese line breaks.
- **`onFront`:** coming back from the background, and after Android has closed the page.
- **Removing:** the app, the certificate, and how to check that it's gone.
- **Forged certificate (from phone-01):** with our root trusted, show that Chrome on the emulator refuses a certificate for a DNS name (such as `bank.example`) signed by the intermediate's key, and one for another address. The name limit has only been checked against OpenSSL and macOS's verifier. Sign the forgeries the way `forge` in `test/phone-cert.test.cjs` does, and report anything accepted to core at once.
- The first version of `docs/phone-android.md`, with pictures from the emulator that show only the made-up office.

**Check** in the emulator: pair by hand once through the real steps; every connection command in P12; closing and opening stays paired; both languages; the narrow screen. `test/phone-android-platform.test.cjs` covers the file and `install()` for different browsers. The `C-CHECKS` for a step with screens.

## Stage 3: Alerts

**Starts after phone-11.**

- `askForAlerts` from a tap, with the steps for each refusal: denied once, denied for good, and turned off in Android's settings. The channel, and which sound and importance it has. `currentSubscription`, `setBadge` where it exists.
- Real alerts from the fixture on a locked screen, for each kind: general text only, once, opening the right page, with the app closed, in front and in the background. A copy with the same tag doesn't sound again.
- In doze: `adb -s emulator-5590 shell dumpsys deviceidle force-idle`. Do urgent ones arrive? Put it back with `unforce`.
- The core step phone-11 counts on you to show that a real push works from end to end. Give the orchestrator the result.

## Stage 4: Instructions and approvals

**Starts at checkpoint B** (phone-14).

- Every command, and every state of an approval that the fixture can make. Drop the connection and send the app to the background in the middle of each. Airplane mode is a real way to be offline.
- A long approval: can you reach the end, and does Allow come on only then, also with 200% text and with TalkBack?
- The Japanese keyboard: the Enter that picks a kanji doesn't send. What's typed is still there after coming back.
- Finish `docs/phone-android.md`, and go through it once from nothing with the emulator wiped (`-wipe-data`, on your own device only).
- Report anything wrong in the shared screens under "Asked of core", with the fixture commands that show it.

## Done when

- [ ] S2 is answered for the emulator, and its page is ready for a real phone
- [x] Stages 2 to 4 pass in the emulator, with pictures in both languages, and with real alerts
- [x] phone-11's open box: a real push from the fixture (`{"do":"alert"}`, without `--push-to`) reaches a subscription the app made, and a tap on it opens the page. Tell the orchestrator
- [x] The guide's page works from nothing
- [ ] Whatever only a real phone can show is in `real-phones.md`, not marked as passed here
- [x] Your emulator is shut down

## Asked of core

| Date | What and why | Answer |
| --- | --- | --- |
| 2026-12-26 | **Licence entry for the guide's pictures.** Add `docs/phone-android/*` to the first entry's `files` in `assets/LICENSES.json`; without it `check:licenses` and a test fail. The eight pictures and the guide that shows them are in `<git-common-dir>/orchestrator/reports/phone-android-pictures/`: copy `phone-android/` into `docs/`, and `phone-android.with-pictures.md` over `docs/phone-android.md` |Done, with an entry of their own (they show Android's and Chrome's screens). `setup-page.png` and `keep-file.png` retaken with the new text |
| 2026-12-26 | `native.phone.steps.android.download`, all languages: Chrome says "File can't be downloaded securely" (the setup page is plain HTTP) and waits for **Keep**, then may show "Install CA certificates in Settings" (Close). Suggested: "Tap \"Download the certificate\", then \"Keep\". If Android shows a message about Settings, close it." 「「証明書をダウンロード」を押して、「保存」（Keep）を選びます。「設定」でインストールするよう表示されたら、閉じます。」 The Japanese button label wasn't seen (the emulator's system is English) |Done, reworded (phone-09) |
| 2026-12-26 | `…steps.android.warning`: the install screen says "Your data won't be private"; "Network may be monitored" is the notice that stays afterwards. Say why it's limited. Suggested: "Android warns that your data won't be private, and later that the network may be monitored. This certificate can only be used for your computer's one address. Continue, then compare its fingerprint under Trusted credentials, User." 「Androidが「データは非公開になりません」と警告し、その後も「ネットワークが監視される可能性があります」と表示します。この証明書が使えるのはパソコンのアドレス1つだけです。インストール後、「信頼できる認証情報」の「ユーザー」で指紋を確かめてください。」 The fingerprint can't be seen before installing |Done; the fingerprint check is now in `android.install`, after installing (phone-09) |
| 2026-12-26 | `…steps.android.app`: Chrome 124 shows "Add to Home screen" at first and "Install app" later. Suggested: "In Chrome's menu, choose \"Install app\" or \"Add to Home screen\"." 「Chromeのメニューから「アプリをインストール」か「ホーム画面に追加」を選びます。」 Samsung Internet gets only `android.shortcut` |Done: `app` names only "Install app", `shortcut` only "Add to Home screen", and each reads alone (phone-09) |
| 2026-12-26 | Shared screens: with the system's text at 200%, Chrome 124 enlarges running text about 1.5 times and leaves headings, the header and links as they were. Nothing overflows. Making the whole page follow needs a change outside this track (for example `<meta name="text-scale" content="scale">` in `src/phone/index.html`, which Chrome 124 ignores; not tried) |Left for now |
| 2026-12-26 | `src/phone/index.html`: Chrome on an English phone offers to translate the app from Japanese, over the header, also when the office is English. `<meta name="google" content="notranslate">` should stop it (not tried) |Done (phone-09). Not tried on the emulator |
| 2026-12-26 | `src/phone/App.tsx`: "‹" in the back link and "●" in the status may be read aloud by TalkBack. `aria-hidden` on each (not heard here) |Left until heard: in `real-phones.md` |
| 2026-12-26 | **Alerts vanish unseen.** `src/phone/alerts.ts` calls `clear()` on every new connection, also when the app is in the background. On the emulator, with the app behind the Home screen: an alert arrives, `{"do":"drop"}`, and about 4 s later the app has reconnected and the alert is gone. Coming out of Android's deep sleep did the same, 1 s after the alert arrived. Clear only while `document.visibilityState` is `visible`, and when the app comes to the front | Done: only while on screen, and when it comes to the front |
| 2026-12-26 | `native.phone.steps.android.alerts`, all languages: it says "open the app's notification settings", and for a tab there is no app. Suggested: "When you turn alerts on, choose \"Allow\". If you chose not to, tap the icon beside the address, then Permissions, then Reset permissions. If that isn't enough, turn on notifications for Chrome in Android's Settings, under Apps." 「通知をオンにするときは「許可」を選びます。許可しなかった場合は、アドレスの横のアイコンから「権限」、「権限をリセット」の順に選びます。それでも届かないときは、Androidの「設定」の「アプリ」で、Chromeの通知をオンにします。」 The Japanese menu names weren't seen | Done, reworded in all languages |
| 2026-12-26 | **Notifications turned off in Android's Settings can't be detected** (Chrome 124: the permission, the subscription and `getNotifications` all answer as if on; the switches stay on; the push is dropped). So the alerts part of Settings needs a line of its own, on Android, such as "If nothing arrives, check Android's notification settings for Chrome." 「届かないときは、Androidの設定でChromeの通知を確かめてください。」 | Done: `phone.alerts.androidOff`, shown on Android while a kind is on |
| 2026-12-27 | `src/main/phone/commands.ts`: the `desk` outcome of an approval is `refused('answered', { by: 'desktop' })` with no `byAt`, so a request answered first in the terminal reads 「パソコンで回答済みです（）」, with empty brackets. Fixture: `{"do":"approval"}`, tap Allow, then `{"do":"settle","how":"desk"}` | Done: the time is when the office heard of it |
| 2026-12-27 | `tools/phone-fixture/serve.cjs`: `createAlertOutbox` isn't given `approvals`, so an approval has no time left and the fixture never sends an alert for one (`{"do":"approval"}` with alerts on: the outbox row is `done` with 0 tries). The app passes it (`src/main/phone/index.ts`). With `approvals: () => office.approvals.list()` added in a copy, the alert arrived and its tap opened the request | Done |
| 2026-12-27 | `src/phone/commands.ts`: drafts are kept in memory only. Typed text survives the background and going offline, and is lost when Android closes the page (type a note, Home, `adb -s emulator-5590 shell am kill com.android.chrome`, open again). The guide says so. For core to decide | Partly: kept in the tab's `sessionStorage`, which survives a reload and a crashed page process, but not `am kill` of Chrome (tried on the emulator, Chrome 124; `localStorage` survived there, `sessionStorage` didn't) |
| 2026-12-27 | Minor, the approval screen: while TalkBack's focus is on the time left, it reads it out again every few seconds as it counts down | Done: a screen reader gets the minutes only (`phone.approval.timeLeftMinutes`). Not tried with TalkBack |

## Execution record

| Stage | Check | Run ID | Result |
| --- | --- | --- | --- |
| 1 | `test/phone-android-s2.test.cjs`, red then green | #367, #369 | No module, then 8 pass |
| 1 | `forged-check.cjs` on the emulator, Chrome 124, our root installed | #414 | Ours and a forgery for 10.0.2.2 load. Forgeries for `bank.example` (alone, beside the right address, wildcard), `localhost` and 127.0.0.1 are refused with `ERR_CERT_INVALID` |
| 1 | All tests; types; licences | #436, #432, #441 | 1432 pass, 7 skipped; clean; clean |
| 1 | By hand on the emulator (below) | | Passed, apart from installing as an app |
| 1 | `phone-android-s2` after the review, red then green | #469, #471 | 1 failed, then 9 pass |

**Stage 1 on the emulator** (Android 15, Chrome 124, not signed in):

- The CA installs through Settings → search "certificate" → Install a certificate → CA certificate. Chrome then shows "Connection is secure", and the worker registers.
- Chrome's menu says "Add to Home screen", and then offers "Install app". Chrome asked Google's server for a package (`org.chromium.webapk…`), and the Play Store refused it with `unknown_account`. What's left is a shortcut: a Chrome mark on the icon, nothing in the app list, `pm list packages` shows no `webapk`. It still opens without an address bar and fires `appinstalled`, so neither shows that the app was installed.
- A key that can't be exported was still there, and signed, after a reboot. The certificate was still trusted.
- The camera streams. Reading a code wasn't tried: the virtual scene can't show one.
- Alerts need two yeses, Chrome's and then Android's for Chrome itself. Real pushes through `fcm.googleapis.com` arrived with the app open, on the locked screen and with the app swiped from recents; each tap opened the page, and the page told open from closed.
- `setAppBadge` exists and resolves, so it can't be used to tell whether a number shows.
- **Removing:** Settings → Trusted credentials → User → Uninstall works. "User credentials → Uninstall" empties that list and **leaves the CA trusted**. Stage 2's `removeTrust` text must name the right one.
- After the reboot the emulator's launcher had gone back to its first layout, without the shortcut.

| Stage | Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- | --- |
| 1 | 1 | A `/report` that can't be printed stops the server; clean-up misses the notification permission, several certificates and other makers' wording | All | |
| 2 | 1 | Clean, with small points: the guide stated real-app behavior as fact and said the phone, not Chrome, refuses the certificate; a stage 1 row sat outside its table | All | |

**Stage 2** (the same emulator; fixture at `10.0.2.2:47841`):

| Stage | Check | Run ID | Result |
| --- | --- | --- | --- |
| 2 | `test/phone-android-platform.test.cjs`, red then green | #811, #812 | 5 of the new tests failed, then all pass, with the protocol, app, screens, server and fixture tests |
| 2 | `forged-check.cjs` with the phone fixture's own root installed | #883 | Ours and a forgery for 10.0.2.2 load. `bank.example` (alone, beside the right address, wildcard), `localhost` and 127.0.0.1 are refused with `ERR_CERT_INVALID` |
| 2 | Types; build; smoke; locales | #888, #889, #903, #891 | Clean |
| 2 | Licences; all tests | #896, #897 | 416 assets; 1694 pass, 7 skipped |
| 2 | Licences with the pictures in `docs/` | #890, #892 | Fails: 8 pictures without an entry (see Asked of core) |

By hand on the emulator:

- **Trust:** setup page, download, Settings → search "CA certificate" → CA certificate → PIN → the file. Android names the download a CA certificate. The fingerprint under Trusted credentials → User matched the setup page. Afterwards "Network may be monitored" is in quick settings.
- **Pairing:** by address with the code, and by typing the code; the four digits matched. The Home screen shortcut opened paired, standalone, with no install steps, so nobody pairs twice. No WebAPK here (not signed in).
- **Connection:** `drop`, `silence`, `sleep`, `wake`, `quit`, `restart`, `permit`, `code`, `confirm`, `remove`, `question` and Forget all showed as they should.
- **Front:** `visibilitychange` alone fired after 55 s in the background, and after `am kill` the restored tab reconnected, still paired. `onFront` is the plain browser's.
- **Layout:** header back and system back both return home; system back from home leaves the app. The keyboard covers neither the code box nor its button. 320 px in both languages, and 320 px with the page's own text at 200%, have no sideways scroll. System text at 200%: see Asked of core. Japanese now breaks between phrases (`android.css`). Chrome 124 doesn't draw under the gesture bar.
- **TalkBack:** the accessibility tree is in the order on screen. TalkBack starts, but `adb` couldn't move its focus, so nobody has stepped through or heard it.
- **Firefox:** with Chrome sending Firefox's user agent, an unpaired page says it can't be used and to open it in Chrome. Real Firefox doesn't trust user certificates, so it may never get that far.
- **Removing:** after Trusted credentials → User → Uninstall and clearing the site, the address gives `ERR_CERT_AUTHORITY_INVALID`. Before clearing, the app's saved pages still open. Removing an installed app or a shortcut wasn't tried.

**Only a real phone can show** (not passed here): installed as an app or a shortcut, and whether that app shares the tab's pairing; Samsung Internet's menu and behaviour; other makers' Settings; the camera reading the QR code; system text size with a current Chrome; the gesture bar with a current Chrome, which may draw under it; TalkBack; a Japanese system's wording of the dialogs.

Deviations:

- The S2 server resizes `build/icon.png` into its state folder with `sips` instead of committing copies, which `assets/LICENSES.json` would have to list.
- Stage 2: `forged-check.cjs` also reads the phone fixture's state, waits longer for Chrome, and serves from port 47860 (47851 was taken).
- Stage 2: the guide is committed without its pictures, until `assets/LICENSES.json` has an entry for them.
- "Both" in the track's S2 list is read as six checks on one page, with buttons for what only a person can see. Answers are printed on the Mac and kept in `results.log`.

Hand-off:

**From phone-09 (P2 changed):** answer `unsupported` from `install()` for Firefox and any other browser that can't be used; core has the text (see the seam below), so there's none to ask for. Steps you return with `optional` appear on the first page after pairing.

**From phone-11 (stage 3 can start):** the phone app has the switches (Settings), shows pushes (`src/phone/sw.js`: `push` and `notificationclick`) and opens `#/open/<alert ID>`. `phone.alerts.*` is the text. `askForAlerts` and `currentSubscription` already have a 60 second limit in `src/phone/alerts.ts`, so a hang shows "couldn't be turned on". `node tools/phone-fixture/serve.cjs … ` then `{"do":"alert","kind":"decision"}` sends a real push to a phone that turned alerts on, unless its app is in front. **Please show that one arrives end to end**: phone-11 couldn't (it only pushed to a stand-in), and it is the last thing open on that step. Opening the app closes its notifications.

**From phone-04:** the placeholders are in place. The plain platform is `browser` in `src/phone/platform/browser.ts`; yours spreads it and replaces what differs. Tests load TypeScript with `test/load-ts.cjs`, which skips `.css` imports. `test/phone-protocol.test.cjs` (core's) checks only what has to survive your work: your platform's `kind`, that every one of your `StepId`s is in `steps` or `removeSteps`, and the plain browser's behavior. The placeholder's certificate file, `install()` and refusal steps are tested in `test/phone-android-platform.test.cjs`, which is yours to replace. `browser.askForAlerts` rejects if `pushManager.subscribe` throws (a bad key, or a push service that can't be reached): it has no `why` for that. Handle that where you use it.

- The real-phone steps are in [tools/phone-android/s2/README.md](../../../tools/phone-android/s2/README.md). Waiting on the user: installed as an app or a shortcut on a signed-in phone with a current Chrome, alerts there, and the camera.
- The emulator `office-species-android` is shut down and has no certificate of ours left. `tools/phone-android/emulator.sh start` boots it (PIN 1111).

**Stage 3** (the same emulator; fixture at `10.0.2.2:47841`; real pushes through `fcm.googleapis.com`):

| Stage | Check | Run ID | Result |
| --- | --- | --- | --- |
| 3 | Build | #1235 | Clean |
| 3 | Licences; types; all tests | #1299, #1300, #1301 | 434 assets; clean; 2262 pass, 7 skipped |

No code changed: nothing wrong was found in the files this track owns. No paid calls.

By hand on the emulator:

- **Arrives, and opens the right page:** app in the background (a question's page); screen locked, also with the app in front when it locked (the failed job's page); Chrome swiped from recents (a question's page); after a reboot and unlock, without opening Chrome (a question's page). Each kind arrived: one alert each, with the fixed sentence only, in English and Japanese. About 3 to 20 seconds.
- **In front:** nothing is sent, as designed. So nothing arrives with the app open on screen.
- **Asking:** from a tap, Chrome asks, then Android asks for Chrome. Refused once or twice (the second is for good): "Notifications aren't allowed" and `android.alerts`. Chrome's **Block**: the same. Resetting the site's permission drops the subscription, and the app says alerts have stopped.
- **Off in Android's settings:** not detectable. See Asked of core.
- **The channel:** Chrome makes one for each origin, under "Sites": default importance, the default notification sound, no vibration. The page can't choose. The alert has `ONLY_ALERT_ONCE`, so a copy with its tag doesn't sound again (read from the flag, not heard).
- **Doze** (`deviceidle force-idle`): a decision, sent as urgent, did **not** arrive in 60 s and 70 s; it arrived on `unforce`. A delivery waited too. `real-phones.md` rows 4 and 12 cover what a real phone does.
- **Badge:** `setAppBadge` exists; with no installed app there is no icon to show a number on.
- **One fault not explained.** In the first Chrome profile (used since stage 1), after swiping away, a push woke Chrome, showed nothing and dropped the subscription (three times out of three, Chrome counting "no service worker"). `chrome://serviceworker-internals` showed an older registration coming back after each swipe. After `pm clear com.android.chrome` it didn't happen: registration and subscription lasted, and 7 of 8 later pushes to a closed Chrome arrived in 5 or 6 s. The eighth, the first after the reset, showed nothing in 30 s; why isn't known.

Hand-off: the emulator now has a fixture root installed (the fixture's state was temporary); stage 4 wipes the device. `adb shell am start` opens a new tab each time, and `cdp.cjs` hangs on a frozen one, so close the others first.

**Stage 4** (the same emulator, wiped with `-wipe-data`; fixture at `10.0.2.2:47841`; no agent, no paid calls). The state checked before it is the merge `ebc6040`:

| Stage | Check | Run ID | Result |
| --- | --- | --- | --- |
| 4 | Types; all tests; locales | #1554, #1555, #1556 | Clean; 2592 pass, 7 skipped; clean |
| 4 | Licences; build; smoke; `tools/demo-phone.cjs` | #1557, #1558, #1559, #1560 | 434 assets; clean; pass; pass |
| 4 | Licences, with the two new pictures | #1561 | 436 assets |
| 4 | All tests and licences, at the end | #1563 | 0 failed, 7 skipped; 436 assets |

No code changed: nothing wrong was found in the files this track owns.

By hand on the emulator:

- **From nothing, by the guide:** certificate, fingerprint, pairing by the code's address, Home screen, permissions (the fixture's `permit`, not the desktop's Settings), then Remove it. Removing now includes the shortcut and Chrome's "Delete & reset"; afterwards the address is refused. The camera and the real desktop app weren't used.
- **Approvals:** a long command: Allow off until the end was on screen, then on; allow and deny each sent once. Change under the finger (no reply, off until read again), withdrawn, timed out, back at the desk, desk answered first, unconfirmed. Edit, apply_patch, MCP, a helper's, an unknown tool (not held), without permission.
- **Cut in the middle:** `drop`, airplane mode, background, before and after the tap, at each of the gate's stages. Buttons off while offline, nothing queued, at most one reply.
- **Commands:** asking the boss, answering, note, pause, resume, stop, go on: each with a drop, airplane mode or the background in the middle. Typed text and an open "stop them?" were still there on return.
- **Largest text** (font scale 2.0, also on a 320 px screen), a request arriving or leaving above, and a change to a shorter one: the buttons stayed where they were. Jumping past the end line leaves Allow off, with the hint.
- **Pinch zoom** 3x: Allow off while the end line is outside the visible part.
- **Stacked marks and long joined letters** (several scripts, emoji, U+FDFD): nothing painted over the action, nothing cut, no sideways scroll.
- **TalkBack** (swipes sent through the emulator's console; speech read from TalkBack's on-screen display, not heard): the page reads in order, Allow turns on as focus reaches the end, and a double tap sends it.
- **Japanese keyboard** (Gboard, typing on the hardware keyboard): the Enter that picks kanji sends nothing. The on-screen keyboard wasn't tried.
- **Languages:** Japanese throughout; the approval and agent pages also in English. Pictures: `<git-common-dir>/orchestrator/reports/phone-android-pictures/stage4/`, and two in the guide.

**Only a real phone can show** (stage 4, not passed here): TalkBack heard on an approval, the on-screen Japanese keyboard's Enter, the largest text and the gesture bar with a current Chrome. `real-phones.md` rows 21 and 22 cover the first two.

Hand-off: the emulator is shut down. Our certificate, site data and shortcut are removed; its PIN (1111), Japanese keyboard and TalkBack developer settings stay.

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
