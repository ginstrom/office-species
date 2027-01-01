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

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
