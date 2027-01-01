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

| Check | Run ID | Result |
|---|---|---|
| `phone-pairing-replace` (content of the commit "a load that works…") | 3654 | pass |
| `phone-wiring`, whole file (content of "a new code shows only…") | 3661 | 104 pass |
| `phone-settings` and `phone-button-main` (content of "phone settings for the native apps") | 3684 | 43 pass |
| `check:locales` (same content) | 3688 | pass |
| `build` (content of "the demo phone in English too") | 3692 | pass |
| `tools/demo-phone.cjs`, Japanese (same content) | 3705 | pass |
| `tools/demo-phone.cjs --lang en` (same content) | 3709 | pass |
| `typecheck` | | **not run** |
| `test:focused` | | **not run** |
| `cd mobile && npm run typecheck` | | **not run** |
| Other phone tests that reach the changed code (`phone-app`, `phone-openings`, `phone-pairing-keys`, `phone-parts-connection`, `phone-relay-client`) | | **not run** since the changes |
| Screenshots | 3710, 3718 | **not done**: none was looked at |

The runs were made just before each commit, with the same files. None is a run on the final head.

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**

Done: the three findings of native-10's last review round, each with a test. Items 1 to 4, 6, 7 and the desktop part of 5. The demo phone takes `--lang en`.

Left, in order:

1. Run `typecheck`, `test:focused` (must pass), `cd mobile && npm run typecheck` and `check:locales` on the head. `PhoneSection.tsx` lost `TestAlert` and two props of `Phone`, and no type check has seen it.
2. Screenshots in English and Japanese, and look at them: no phone, the pairing code, the six digits, a phone in each mode, a failed pairing, an old app. No script for this is in the repository. What worked for the first three: drive the built app with `office()` from `tools/demo-office.cjs` and `PhoneConnection` in Node, as `demo-phone.cjs` does. For the modes use `softwareKeys()`, `softwareKeys({ level: 'trusted-environment', authorize: null })` and `softwareKeys({ level: 'software' })`. For a failed pairing, let `signIdentity` sign other bytes. For an old app, replace the first five bytes of the binary frame sent with `4f 53 01 01 01`.
3. Review.

Deviations:

- **Item 5 is only done for the desktop.** No desktop text speaks of the Home Screen or a browser now. `src/phone/steps.ts` and `native.phone.steps` are still there: only the web page uses them, its screens and tests depend on them, and native-18 deletes `src/phone/`. native-18 should delete those texts too.
- **A test changed with the requirement.** In `phone-settings`, the older test of the switches now sets `remoteInstructions: true`, and its assertions that a test alert is offered now assert that none is (item 6).
- **`oldApp` needed no polling.** The tick already pushes a changed state to an open Settings. `phone-wiring` asserts it.
- **Alerts:** the desktop draws no test button and no "alerts stopped". The code that sends alerts is unchanged: a version 2 file loses its phones and subscriptions (X5), and the native app registers none. `canTest` and the `settings.phone.test` texts stay for phase 3.
- The switch "Also answer Codex…" and the note that the computer can't tell whether you're away are hidden while `remoteApprovals` isn't set.
- `cancelInvitation(asked = true)` in `relayClient.ts`: the tick passes `false` when a code runs out, so that a used one is reported.
- The languages other than English and Japanese are drafts and got no new texts.

Texts that still need a look:

- All new Japanese texts (`settings.phone`: `app`, `pair`, `confirm`, `mode`, `oldApp`, `pairingFailed`, `disclosure`, `resetAsk`).
- The three modes. "Full" sits above "every phone can only look"; check on the screen that it doesn't read as a contradiction.
- Older texts left as they were that use words of programmers: `settings.phone.relayStatus.*` ("relay", "Relay quota exceeded") and several of `settings.phone.error.*`.
