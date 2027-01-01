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

Items 1, 2, 3, 5, 6 and 7 are built. Item 4, the device runs and the release builds are left, so the step is `in progress`.

| Check (head 9cf4502) | Run ID | Result |
|---|---|---|
| `mobile`: `npm run typecheck` | #3110 | pass |
| `mobile`: `npm test` | #3116 | 14 passed |
| `mobile`: `npm run check:package` | #3115 | pass |
| `mobile`: `npm run check:licenses` | #3107 | pass: 474 packages, 200 notices |
| Package check on a copy with `expo-updates` | #3109 | fails, as it should |
| Package check on a copy with `"expo": "~58.1.5"` | #3114 | fails, as it should |
| Root typecheck, `check:locales`, `check:licenses` | #3108, #3112, #3111 | pass |
| Root `test:focused` | #3113 | 3237 passed, 3 failed: process timeouts, load average over 60 |
| The three files with those failures, alone | #3122 | 85 passed |
| `expo export` for both systems (JavaScript only) | #3125 | both bundle |
| CI workflow on Linux | none | open: the branch isn't pushed |

**Item 3, storage** (head 360c460)

| Check | Run ID | Result |
|---|---|---|
| `mobile`: `npm test` | #3150 | 74 passed |
| `mobile`: `npm run typecheck` | #3151 | pass |
| `mobile`: `check:package`, `check:licenses` | #3153, #3154 | pass: 475 packages, 200 notices |
| Root typecheck | #3152 | pass |
| Root `test:focused` | none | open: left to the coordinator |
| 18 protections removed from `storage.ts`, one at a time | #3146, #3149 | each fails a test. In #3146 one survived (ID not listed before the record), so a test was added, and one was a bad mutant; #3149 reruns those two |
| `expo prebuild`, production, in a scratch copy | exit 0, in the copy's own runlog (#1) | source manifest: `allowBackup="false"`, the four permissions `tools:node="remove"`, secure store's backup rules; our Face ID text is kept. The merged manifest of a built app is still to be checked |

**Review fixes** (head f604d04)

| Check | Run ID | Result |
|---|---|---|
| `mobile`: `npm run typecheck`, `npm test` | #3210, #3214 | pass, 86 passed |
| `mobile`: `check:package`, `check:licenses` | #3206, #3208 | pass: 476 packages, 205 notices, 1 without (reviewed) |
| Root typecheck, `check:licenses` | #3211, #3209 | pass |
| `mobile-package` and `phone-texts` root tests | #3207 | 17 passed |
| `expo export` for both systems (JavaScript only) | #3215 | both bundle |
| `expo prebuild` staging in a scratch copy, then `getAppConfig.js` for each system and variant | exit 0, in the copy's own runlog (#1) | the other variant exits 1, its own exits 0; the referrer permission is removed in the manifest |

| Round | Found | Fixed | Disputed |
|---|---|---|---|
| Reviewer a, 1 | 1 blocking, 4 non-blocking | all 5 | none |
| Reviewer b, 1 (storage) | 3 non-blocking, and one for native-10 | all 4 | none. Probe P3a wants `load` to give null after the list is lost; it gives the pairing, since that still works |
| Reviewer, 2 | 1 blocking (this file), 2 non-blocking (storage) | all 3 | none |

**Storage after review b** (checks on the head before this record):

| Check | Run ID | Result |
|---|---|---|
| `mobile`: `npm test`, `npm run typecheck` | #3289, #3295 | 199 passed, pass. `storage.test.ts` runs twice, as iOS and as Android (`storage.android.test.ts`) |
| `mobile`: `check:package`, `check:licenses` | #3290, #3291 | pass: 476 packages, 205 notices, 1 without (reviewed) |
| Root typecheck | #3288 | pass |
| Root `test:focused` | none | not run for this round, as assigned |
| 24 protections removed from `storage.ts`, one at a time | #3277, #3278, #3286 | 20 fail a test in the first two runs; tests were added for three of the other four, which fail in #3286. The last, the order in which the two files of the second list are deleted, changes nothing that matters, and no longer claims to |
| The failing tests before each fix | #3225, #3233, #3242, #3257 | fail as the findings say |

**Storage after round 2** (checks on the head before this record):

| Check | Run ID | Result |
|---|---|---|
| `mobile`: `npm test`, `npm run typecheck` | #3342, #3341 | 254 passed, pass |
| `mobile`: `check:package` | #3344 | pass |
| Root typecheck | #3343 | pass |
| The failing tests before each fix | #3325 (rejected save), #3332 (late key) | 24 and 22 fail as the findings say |
| 12 changes that undo or weaken the two fixes, one at a time | #3336 | each fails a test |

**Native code read** (new packages). "Searched" means for network, storage, Keychain, dynamic loading and device identifiers; it is not a reading of every line.

- `expo-localization` 58.0.5 (4 files, 480 lines): skimmed the declarations of both modules and read iOS `getLocales`. Reads the system's locale and calendar; writes only its own right-to-left flags to `UserDefaults`/`SharedPreferences`. No network.
- `expo-constants` 58.0.16 (already inside `expo`; 425 lines): embeds `app.config` at build time by running Node from Gradle and from a pod script phase. Has a Keychain installation ID provider; `EXConstantsService.m` imports it and doesn't call it. No network.
- `react-native-safe-area-context` 5.11.1 (3,200 lines): searched, and listed the Android module's methods. Reads window insets. Nothing found.
- `react-native-screens` 4.31.0 (53,000 lines): **searched only**, not read line by line. Nothing found for the search. On iOS it swaps `UIViewController` methods for status bar and orientation (`UIViewController+RNScreens.mm`). Android adds AndroidX and Material libraries.
- `expo-application` 58.1.2: read `ApplicationModule.swift` and `ApplicationModule.kt`; searched `EXProvisioningProfile.m`. The source was read, not the prebuilt Android archive the package also ships. We read `applicationId` only. Android has `androidId` as a constant of the module (a device identifier, never read by us) and `getInstallReferrerAsync`, which needs Google's `installreferrer` 2.2 (not read); its permission is blocked in `app.config.ts`. No network in what was read.
- `spdx-expression-parse` 5.0.0 (root, development only, with `spdx-exceptions` and `spdx-license-ids`): plain JavaScript, not in the app.
- `intl-pluralrules` 2.0.1, `@react-navigation/*`, `i18next`, `react-i18next`: no native code.

- `expo-secure-store` 58.0.4: read `SecureStoreModule.swift`, `SecureStoreModule.kt`, `AESEncryptor.kt`, the backup rules and the config plugin. No network in those.
  - iOS: the accessibility class is set on every add, and on an update only when it is passed. So every call passes it. A missing entry reads as null; any other status, a locked phone too, rejects.
  - Android: AES-GCM with a Keystore key, in `SharedPreferences`. **A read whose Keystore key is gone or doesn't fit deletes that entry itself and returns null**; we can't prevent it, and the value can't be decrypted any more. A write ignores a failed `commit()`, so a full disk can lose a write without an error.
  - No way to list entries. No size limit in the code; the documentation says some old iOS versions refused more than about 2048 bytes. `os-open-<id>` can pass that (100 commands), from phase 4.
- `expo-file-system` 58.0.18 (was already inside `expo`): read `FileSystemFile.swift`, `FileSystemPath.swift` and the delete, move, write and list parts of the Kotlin. It can download and upload; we call neither.
  - iOS: a write isn't atomic, and a move over a file deletes that file first. `create` doesn't report a failure. `exists` is false when it can't tell; `list` throws.
  - No option to leave a file out of a backup.

**Deviations and hand-off:**

- **Storage** (`mobile/src/storage.ts`, `createStorage()`). `os-pairings` lists the current pairing ID and every ID that may have something left; writing it is the commit. What a crash leaves is deleted at the next start. The X4 types are a copy in `mobile/src/contract.ts`, to delete when native-10 is in.
- The last view is in the cache folder, since that is the only one iOS leaves out of backups that Expo offers. The system may empty it when space is short: the view is then gone until the next connection, and the pairing stays.
- `load` rejects on a locked phone. `connection.ts` `start()` and `connect()` turn that into "not paired" on the screen (with `storage: 'refused'`) when nothing was loaded before. native-10 or native-13 must show something else and try again, or a person pairs anew for nothing.
- `forget` ends the pairing first and then deletes, the entry with the session key and renewal token first. Every deletion and every ID is tried, whatever fails. If one failed it rejects, `load` gives null, and the next `forget` or start goes on with what is left.
- `forget(id)` also erases an ID that isn't listed, and still gives false when another pairing is saved. It leaves the keys of a pairing that is being made (the last `noteKeys` of this run) alone; `forget()` takes those too, as `connection.ts` ends the pairing in progress there. An ID noted in this run and not saved stays listed after it was erased, until the next start: a key of it that comes later is deleted then. `save` of one pairing still erases the keys noted for any other.
- **Android, failed writes.** After every write, `storage.ts` deletes `os-nothing`, a name that is never there: `setItemAsync` hides a failed `commit()` and `deleteItemAsync` reports it. A call that rejects this way leaves its change in memory: until the app is closed, `load` can give what wasn't saved, and a later successful write saves that too. `save` is the exception.
- **A rejected `save`** leaves the old pairing the current one, in memory and on the disk. If the list can't be put back at once, every later call tries that first and rejects until it is done. The alerts may be off by then. `connection.ts` goes on with the new pairing after such a `save`: until it is saved again, `keep`, `spendTicket` and `keepOpen` for it do nothing, and a restart gives the old one. native-10 or native-13 should try `save` again, or end the attempt.
- The Jest stand-in now takes a commit with nothing to write as a success, also on a full disk, as the reviewer read in `SharedPreferencesImpl`. So "it rejected" means "it isn't on the disk".
- **Android, a lost list.** The IDs are also in `files/pairings` (only IDs; no file when there are none), written before `os-pairings` and read only when that is lost. At a start the two are made equal. With both lost, `load` gives null and nothing is deleted until `forget(id)` names it. iOS has no second place: its Keychain gives null only for what isn't there, its documents are in backups, and its cache can be emptied.
- `package.json` has jest's `transformIgnorePatterns` from `jest-expo`, with `@noble` added: compare it when `jest-expo` changes.

- **Hermes `Intl`.** `libhermesvm.so` of `hermes-android` 260318099.0.5 (React Native 0.88.2) has `DateTimeFormat` and no `PluralRules`, and Hermes's `IntlAPIs.md` doesn't list `PluralRules` for either system. So `intl-pluralrules` is in. Open for the simulator and emulator runs: that `PluralRules` and `DateTimeFormat` behave, iOS above all, where no binary was looked at.
- `app.json` is replaced by `app.config.ts`. `APP_VARIANT=production` builds the real app; without it, staging. The two are listed in `mobile/variants.json`. The app reads its tag and relay with `appVariant()` (`mobile/src/variant.ts`), which takes the variant from the installed app ID (`expo-application`) and throws when the built-in configuration is another's or the ID is unknown. `index.ts` calls it before anything is mounted: keep connections and storage reads after it. A native build also stops in `app.config.ts` when the generated project has the other ID. A start that fails this way shows no text of ours: the app closes (a red screen in debug). iOS 16.4 is set with `ios.deploymentTarget`, since the `expo-build-properties` field is deprecated.
- Texts: `tools/phone-texts.cjs` writes `mobile/src/locales/` (not in git) from Metro's config and before `typecheck` and `test`. Its selection is a copy of `vite.phone.config.ts`'s; `test/phone-texts.test.cjs` fails if they differ.
- Language: the first of the phone's languages that is offered, by whole tag or language, else Japanese. The web app takes exact codes only. `speak(view.lang)` is for the office's language; nothing calls it yet. Right-to-left is not handled (Arabic is a draft).
- Licenses: `tools/mobile-licenses.cjs` writes `mobile/src/generated/licenses.json` (not in git). No screen shows it yet. Not in it: native libraries from CocoaPods and Gradle. A package without a notice file gets it from its README, from a copy of its repository's file in `tools/mobile-notices/`, or from another package of the same repository and license. Every lockfile package that isn't development only is listed and counts as shipped. One has none, `jimp-compact` (reviewed in the script, with the reason); any other without one fails the check. The copies in `tools/mobile-notices/` don't follow upgrades by themselves. `MPL-2.0` is allowed for `lightningcss` alone, a build tool.
- The Android manifest of a prebuild has no cleartext and no notification permission. `allowBackup` and the unneeded permissions are settled by item 3 and `blockedPermissions`.
- The phase 1 app can't run from this tree (`mobile/phase1/README.md`). `App.tsx` no longer uses `key-level` or the biometrics library; both are still installed and configured.

**Left to do**

- Item 4: hardware keys, with `mobile/modules/key-level` and the biometrics library. Its `faceIDPermission` text is in `app.config.ts`, in English only.
  - Fill in `removeHardwareKeys(pairingId)` in `mobile/src/hardwareKeys.ts`. Storage calls it for replaced, forgotten, half-made and reinstalled pairings. Resolve when there is no key, reject when one couldn't be deleted. `PhoneKeysPort.remove` can be the same function.
  - Call `storage.noteKeys(pairingId)` and wait for it **before** making the first key. The library's `getAllKeys` gives only the exact alias asked for, so a key whose ID wasn't noted is never found again. It also runs the clearing after a reinstall first.
  - Use one `createStorage()` for the whole app. A second one would delete the keys of a pairing in progress as leftovers.
  - iOS `deleteKeys` resolves when there is no key and checks that the key is gone.
  - `metro.config.js` and `random.ts` already serve `@noble`.
- The package check allows links and `file:` specs only for the names in its `LOCAL` list (`key-level`). A new module in `mobile/modules` goes there.
- Both: `ConnectionDeps.tag` and `relayOrigin` come from `appVariant()`. Jest tests go in `mobile/test/`. If `src/shared` code imports a root package that the list in `metro.config.js` doesn't name, add it there and to `mobile/package.json`.
- **Storage on the Android emulator** (the Jest stand-in assumes these; `SharedPreferences` itself was not read, its behaviour is from memory):
  - Fill the disk. `save`, `noteKeys`, `savePrefs` and `forget` reject, and again when repeated. After a restart the old pairing is whole.
  - Free the space without closing the app. The next call resolves, and after `am force-stop` everything it said is there. This is the assumption that a commit which changes nothing writes what an earlier one couldn't.
  - With room, deleting a name that isn't there resolves, also the first time in a new installation.
  - Make `os-pairings` undecryptable (debug build: change its ciphertext in `shared_prefs/SecureStore.xml` with the app closed). The next start has the pairing and its view, and the entry is back. Do the same with the Keystore key deleted: `load` gives null, and the next pairing erases the old hardware keys.
  - `files/pairings` has only IDs, and neither it nor its name is in `logcat`. A `bmgr` backup and a device transfer don't have it.
- The simulator and emulator runs, release builds of both variants, the manifest `grep` on a built app, and CI on Linux.
