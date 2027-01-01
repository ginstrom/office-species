# native-12: lay the app's foundation

**Time box.** 90 min

Turn `mobile/` from a test app into the real one: storage, hardware keys, languages, navigation, tests and CI. Its only screen is a placeholder.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-SECRETS`, `C-LIBRARIES`, `C-TEXT`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-07. It can run beside native-08 to native-11 up to item 4, which needs native-10

## Contracts

**X3: the phone's hardware keys** (`src/shared/phone/phoneKeys.ts`, new; no I/O)

```ts
export type KeyLevel = 'strongbox' | 'secure-enclave' | 'trusted-environment' | 'software';
export interface PhoneKeySet { identity: string; level: KeyLevel; authorize?: { key: string; level: KeyLevel } } // keys: SPKI DER, base64url
/** The phone's first message after the pairing handshake. */
export type KeysMessage = { t: 'keys' } & PhoneKeySet & { sig: string }; // ECDSA P-256 with SHA-256, DER, base64url
export function readKeysMessage(v: unknown): KeysMessage | null;
/** `office-species-<purpose>-v1\n`, the 64-byte handshake hash, `\n`, the text. */
export function statement(purpose: 'pair' | 'identity', handshakeHash: Uint8Array, text: string): Uint8Array;
export function keysText(k: PhoneKeySet): string; // identity, level, authorize key or '-', authorize level or '-', joined by \n
export type PhoneMode = 'full' | 'limited' | 'view-only';
export function modeOf(k: PhoneKeySet): PhoneMode;
```

- **Pairing:** the identity key signs `statement('pair', hash, keysText(keys))`.
- **Every connection:** `auth.sig` is the identity key's signature of `statement('identity', hash, signedText({ office, run, nonce, device }))`. It replaces the BLAKE2b proof. `signedText` loses `origin`, and its first line becomes `office-species-phone-2`.
- **Mode:** `view-only` when the identity key is in software. `limited` (may pause and stop, from phase 4) when there is no authorization key in hardware. Otherwise `full`.
- The authorization key is pinned at pairing without a prompt. Its first signature, in phase 5, is its first proof.

**X4: the phone client's ports** (`src/shared/phoneClient/`)

```ts
export interface PhoneKeysPort {
  /** Makes the keys once for this pairing and never replaces any. */
  create(pairingId: string): Promise<PhoneKeySet>;
  signIdentity(pairingId: string, data: Uint8Array): Promise<Uint8Array>; // DER
  remove(pairingId: string): Promise<void>;
}
export interface SavedPairing {
  schemaVersion: 3; pairingId: string; routeId: string; relayOrigin: string; protocolVersion: number;
  desktopPublicKey: string; deviceId: string; channelId: string; devicePublicKey: string; deviceSecretKey: string;
  renewalToken: string; channelTicket?: string; channelTicketExpiresAt?: number; pairedAt: number; name: string; mode: PhoneMode;
}
export interface ConnectionDeps {
  socket(url: string, protocols: string[]): SocketLike; fetch: typeof fetch; clock: Clock;
  storage: PhoneStorage; keys: PhoneKeysPort; relayOrigin: string; tag: RelayTag; kind: PhoneKind;
  defaultLang?: string; random?: () => number; isOnline?: () => boolean;
}
```

- `pairingId` is 16 random bytes in base64url, made by the phone for each attempt. Every `PhoneStorage` method that took a `deviceId` takes the `pairingId`: a hostile second computer could repeat a device ID.
- `PhoneView` gains `mode: PhoneMode | null` and `update: 'app' | 'computer' | null`.

## What to do

1. **Keep the phase 1 test app** in `mobile/phase1/`, out of the build. Remove `expo-notifications`, `google-services.json` and cleartext traffic from the app's configuration. Phase 3 brings notifications back.
2. **Two variants** in `app.config.ts`: staging (`com.officespecies.phone.test`, "Office Species Test", tag `s`) and production (`com.officespecies.phone`, "Office Species", tag `p`). The relay address is fixed for each. iOS 16.4 and Android 11 are the oldest systems.
3. **Storage** (`PhoneStorage`). The pairing goes in `expo-secure-store` with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`. The last view is a file, encrypted with `@noble/ciphers` and a key in the secure store, written to a second file and then moved. Turn Android backup off and keep the file out of iCloud backup.
   - **A reinstalled iPhone app** still finds its old Keychain entries. Keep a marker file. Without it, clear the Keychain entries and keys before anything else.
4. **Hardware keys** (`PhoneKeysPort`) with `@sbaiahmed1/react-native-biometrics` 1.0.1 and our `key-level` module. Names: `os-identity-<pairingId>` and `os-authorize-<pairingId>`, made with `failIfExists`.
   - The authorization key: `strong` biometrics, no device credentials, a prompt for every use. Without enrolled biometrics, leave it out.
   - Sign with `sign`, never `signWithOptions`: on iOS that one asks for the passcode.
   - Take the level from `key-level`, never from the library.
5. **Languages.** A script writes the phone's part of each `src/locales/*/app.json` into `mobile/src/locales/`, with the same selection as `vite.phone.config.ts`. `i18next` and `react-i18next` as on the desktop. Check early whether Hermes has `Intl.PluralRules` and `Intl.DateTimeFormat` on both systems, and add `intl-pluralrules` only if it doesn't.
6. **Navigation** with `@react-navigation/native-stack`. Use `react-native-screens` and `react-native-safe-area-context` in the versions that Expo 58 names.
7. **Tests and CI.** `jest-expo` and `@testing-library/react-native`. Add `.github/workflows/mobile-ci.yml` like `relay-ci.yml`: types, tests, licenses, and a check that refuses `expo-updates` and any version range in `mobile/package.json`. The list of licenses the app must show is made from the lockfile.

## Files

- **Change or add:** `mobile/*`, `.github/workflows/mobile-ci.yml`, `tools/` (one script for texts, one for the package check), `src/shared/phoneClient/` only for a fault found on the way
- **Leave alone:** the desktop and the relay

## Checks

- `cd mobile && npm run typecheck && npm test`, and the CI workflow on Linux when the branch is pushed.
- Storage, run in Jest with the two Expo modules replaced: a crash between any two writes leaves the old or the new record; a wrong or missing view key gives no view and keeps the pairing; no saved bytes contain the fixture office's name.
- On the iPhone simulator and the Android emulator: pair a software stand-in, close the app, open it, sign. Delete the app and install it again: nothing of the old pairing is left.
- `grep` of the built Android manifest: `allowBackup="false"`, no cleartext, no notification permission.

## Done when

- Both variants build in release mode on this Mac, without an Expo account.
- The versions are exact, and each new native package has a line in the record saying what was read.

## Execution record

| Check | Run ID | Result |
|---|---|---|

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
