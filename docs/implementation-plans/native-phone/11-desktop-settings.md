# native-11: show native phones in the desktop's settings

**Time box.** 90 min

Change Settings → Phone for a native app: how to get it, what each phone can do, and what to do when a version is too old.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-VIEW-ONLY`, `C-TEXT`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-10

## Contracts

**X5: what the desktop keeps and shows** (`src/main/phone/devices.ts`, `src/shared/phoneDesk.ts`)

```ts
interface PhoneDevice { /* as now, and */ keys: PhoneKeySet }
interface PhoneRelayConfig { version: 3; /* as now, without pwaOrigin */ }
beginCandidate(phone: { publicKey: string; kind: PhoneKind; verificationCode: string; keys: PhoneKeySet }): { request: string; check: string } | null;
interface PhoneRow { /* as now, and */ mode: PhoneMode }
interface PhoneState { /* as now, and */ remoteInstructions?: true; oldApp?: true; pairingFailed?: { replaced: string[]; codeUsed?: true } }
```

- A file with a version 2 registration is treated like one from 0.1.x: its phones and keys are dropped, and a reset is owed to the relay.
- `REMOTE_INSTRUCTIONS` (`src/main/phone/remoteInstructions.ts`) is `false` and works like `REMOTE_APPROVALS`: nothing can be granted, and a grant on file isn't shown to anything that asks.

## What to do

1. Pairing has two parts. First "Get the app" with a QR code for the app's download page, then the pairing code. Someone who has the app can skip the first. Until the app is in the stores, show the text without a QR code.
2. Show what each phone can do in words: full, limited ("no fingerprint or face set up"), or view only ("this phone can't protect keys in hardware"). Say for iPhones that this is what the phone reports.
3. Hide the switches for instructions and approvals while `remoteInstructions` and `remoteApprovals` aren't set.
4. Show "Update the app on your phone" when a phone with an old version tried (`oldApp`).
   Also when `pairingFailed.codeUsed` is set, say that the pairing didn't work and that someone else may have used the code, and offer a new one. The code is off the screen by then. Without a text of its own it reads "The new phone could not be paired. Try again." If `replaced` has names too, both have to be said.
5. Remove the steps for Add to Home Screen and the browser from `steps.ts` and the texts.
6. Keep alerts hidden: they come in phase 3. An existing subscription isn't shown or used.
7. English and Japanese texts. The other languages follow the repository's usual rule.

## Files

- **Change or add:** `src/renderer/src/components/settings/{PhoneSection.tsx,phoneSteps.ts}`, `src/renderer/src/components/phone/PhoneButton.tsx`, `src/locales/*/app.json`, `src/main/phone/index.ts`, `test/phone-settings.test.cjs`, `test/phone-button-main.test.cjs`, `tools/demo-phone.cjs`
- **Leave alone:** `mobile/`

## Checks

- `node --test --test-timeout=180000 test/phone-settings.test.cjs test/phone-button-main.test.cjs`
- `npm run check:locales`, `npm run build`, then `node tools/demo-phone.cjs` in English and Japanese, with screenshots of: no phone, the pairing code, the six digits, and a phone in each mode.
- All of `C-CHECKS`.

## Done when

- Somebody can pair from this screen without reading documentation.
- No screen offers something that phase 2 can't do.

## Execution record

Done. Checks on the Omarchy machine, which has no run log: the commit stands for the run.

| Check | Commit | Result |
|---|---|---|
| `test:focused`, in four shards | 1daa831 | 3436 pass, 7 skipped, 0 fail |
| `mobile/`: `typecheck`, `npm test`, `check:package`, `check:licenses` | bd1b5c2 | pass, 320 tests |
| `tools/demo-phone.cjs`, Japanese and English | the demo's own commits (runs 3705, 3709) | pass |
| `typecheck`, `check:locales`, `build` and the whole suite after the review | see below | see below |
| Screenshots, English and Japanese | bd1b5c2 | looked at, see below |

| Round | Found | Fixed | Answered |
|---|---|---|---|
| 1 | 7, none blocking | 1, 2 and 3, each with a test or a text | 4 to 7, see below |

**Screenshots.** `tools/phone-settings-pictures.cjs <en|ja>` takes them. Seen: no phone, the code, the six digits for three phones, a phone in each of the three modes, a failed pairing and an old app. Nothing is cut off, and "Full" below "every phone can only look" doesn't read as a contradiction. Run it again after a change of these texts.

**Review round 1**

- **1, the text about an old app stayed after the update.** It goes when a phone is paired, or when the phone that was old signs in.
- **2, "Limited" could be false.** It now says that the phone had no secure enough fingerprint or face when it was paired, and to pair again. This is what the phone says too. Item 2 of this task gave the older words.
- **3, a used code was still spoken of after turning phone access off.** Closing Settings keeps it: the person may not have read it.
- **4, asking for a new code while a phone holds the old one says nothing.** Left: the person gave that code up, and the phone can't get in.
- **5, only iPhones get "this is what the iPhone reports".** Left, as the task says. Android's level isn't proven either until phase 6.
- **6, six digits that run out go without a word.** It was so before this step. Left.
- **7, the Japanese texts use both パソコン and コンピューター.** Left: the older texts of the app do.

**Hand-off**

Deviations:

- **Item 5 is only done for the desktop.** No desktop text speaks of the Home Screen or a browser now. `src/phone/steps.ts` and `native.phone.steps` are still there: only the web page uses them, its screens and tests depend on them, and native-18 deletes `src/phone/`. native-18 should delete those texts too.
- **A test changed with the requirement.** In `phone-settings`, the older test of the switches now sets `remoteInstructions: true`, and its assertions that a test alert is offered now assert that none is (item 6).
- **`oldApp` needed no polling.** The tick already pushes a changed state to an open Settings. `phone-wiring` asserts it.
- **Alerts:** the desktop draws no test button and no "alerts stopped". The code that sends alerts is unchanged: a version 2 file loses its phones and subscriptions (X5), and the native app registers none. `canTest` and the `settings.phone.test` texts stay for phase 3.
- The switch "Also answer Codex…" and the note that the computer can't tell whether you're away are hidden while `remoteApprovals` isn't set.
- `cancelInvitation(asked = true)` in `relayClient.ts`: the tick passes `false` when a code runs out, so that a used one is reported.
- The languages other than English and Japanese are drafts and got no new texts.
- Older texts that use words of programmers are as they were: `settings.phone.relayStatus.*` ("relay") and several of `settings.phone.error.*`.
