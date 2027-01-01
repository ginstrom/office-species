# native-13 review, round 1 (88695c7)

Verdict: changes needed.

Scratch runs 1 to 4 are not in the project's ledger. Their logs and the probe test are beside this file, in native-13-reviewer-1-runs/. The scratch checkout is deleted.

## Blocking
1. mobile/src/screens/Pairing.tsx:41-49. A pairing that fails because one end is too old never says so. connection.ts:625-629 sets `failed/code` and then `update`; PairingPage doesn't read `update`. The person is told that the code was used, ran out of time or the phone is offline, and to show a new code, which fails again each time. Task item 7 wants words for every `update` value; the web page has them here (src/phone/App.tsx:110). Scratch run 3 fails for it. Fix: say `oldApp`/`outdated` in place of the `code` text when `update` is set, and test both values with a failed pairing.
2. mobile/App.tsx:126. The development entry is only on the unpaired first page. A paired phone's settings, the code-error page, and the camera-broken page have no entry, so "replace" can't be done on a simulator without a camera, though the task's checks require it there. Scratch run 3 confirms the settings path. Fix: in a development build, offer the entry wherever a scan starts (for example on the scanner and camera pages), passing it as now.

## Non-blocking
3. src/locales/{en,ja}/app.json `pairing.check`. "You have about two minutes" is not true: the limit starts when the computer makes the code (src/main/phone/devices.ts:468, 488), not at the digits. After 100 seconds of scanning, 20 are left. Fix: "before the code on your computer runs out".
4. src/shared/phoneClient/connection.ts:1299-1311, 1289 (older code, now shown by App.tsx:117). `kept` outlives a later successful delete: forget fails, then the computer removes the phone and everything is deleted, and the page still says that something about the office is on this phone. Scratch run 3 confirms it. Fix: set `storage: 'ok'` when `removed()` has deleted it.
5. `phone.app.settings.forgetFailed`, used at App.tsx:119 and Settings.tsx:88. It promises a clean-up at the next start. That holds only if the list was written (mobile/src/storage.ts, `forget`). If `writeBeforeErasing` fails, nothing was deleted, the phone stays paired, and the next start connects again. Fix: other words while `device` is still set.
6. `phone.app.mode.limited`, shown at App.tsx:96. "No fingerprint or face was set up" is false where only weak biometrics exist, such as many Android face unlocks: hardwareKeys.ts `hasStrongBiometrics` makes those `limited` too. "Forget this computer here" also points at nothing on that page; it is in the settings. Fix: say that no fingerprint or face that is strong enough was found, and name the settings.
7. `pairing.failed.lost` and `.storage`. If the connection or the save fails after the computer's yes (connection.ts:645-661, 700, 721), "before the phone was accepted" is false and the computer lists a phone that isn't connected. Fix: add "If your computer already lists this phone, remove it there".
8. mobile/src/screens/Scanner.tsx:19-27. Nothing scrolls, and the camera gets only the height left over. Estimated, not measured: at iOS's largest size on a 667-point screen the sentence and Cancel take about 560-640 points, leaving too little picture to aim. The largest-text test (App.test.tsx) leaves the scanner out. Fix: a minimum height for the camera and a scrolling text; add it to the test and the device run.

## Checked, nothing found
- One connection, storage and key port, made at module level after appVariant(). `credentials: 'omit'` on the ticket request. Staging a code sends nothing.
- Fast front/back switches, a start behind, a retry behind, and a pairing that ends behind: read through, the socket is closed and the return connects.
- Entry and relay: Metro's replacement, the tag check and appVariant() each hold by themselves. The loopback address is in every bundle as part of variants.json, but can't be chosen there.
- "Not paired" isn't shown for unreadable storage. `refused` isn't called removed.
- No yes on the phone; the digits go when the pairing fails; the text says that the computer accepts.
- Scanner: first code only, unmounted on success, cancel, back and error. Long and binary texts end as `not-ours` or `broken`.

## Runs
- Engineer's, read: 3696, 3697, 3699, 3700, 3702, 3703, 3704 all exit 0, at b534abc (88695c7 adds only the record). 3698 and 3701 belong to native-16, not to this step.
- Scratch run 1: failed at once, the checkout had no root packages (my setup).
- Scratch run 2, all mobile tests: 464 passed, 2 failed, both on the 5-second limit under a load above 100 (office.test.tsx "a page draws again only when...", settings.test.tsx "a button on home opens the settings", en).
- Scratch run 4, those tests with a 60-second limit: 3 passed.
- Scratch run 3, three probes of mine for findings 1, 2 and 4: all fail as described.

## Not verified
- Anything on a device: fetch and cookies, camera release, VoiceOver and TalkBack, largest text, loopback HTTP on iOS, merged manifest.
- Finding 8 is an estimate. Findings 3, 5, 6 and 7 come from reading the code, without a run.
- Front/back switching was read, not run against the real connection.
- No clean full mobile run by me: run 2 had two timeouts, which passed alone in run 4.

## Not looked at
- mobile/test/start.test.ts (most of it), variants.test.ts and the fakes: my output was cut off, and I did not go back.
- docs/designs/phone-relay.md, the index.md change, the package-lock.json change.
- expo-camera's native code, beyond a search for how it hands over a code's text; its iOS barcode library.
- The desktop's pairing screen, beyond its texts and the time limit in devices.ts.
