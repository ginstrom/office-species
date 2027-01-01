# native-13: pair from the app

**Time box.** 90 min

Let someone open the app, scan the code on their computer, compare six digits and be connected.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-HOSTILE-RELAY`, `C-SECRETS`, `C-VIEW-ONLY`, `C-LIBRARIES`, `C-TEXT`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-10 and native-12

## Contracts

**X2: the QR code** (`src/shared/phone/relayProtocol.ts`)

`OS2|<tag>|<routeId>|<pairingTicket>|<desktopPublicKey>|<pairingSecret>|<lang>`

```ts
export type RelayTag = 'p' | 's' | 'd'; // production, staging, a development relay
export function writeInvitation(i: { tag: RelayTag; routeId: string; pairingTicket: string; desktopPublicKey: string; pairingSecret: Uint8Array; lang: string }): string;
export function readInvitation(text: string, tag: RelayTag):
  | { ok: true; value: RelayInvitation }
  | { ok: false; why: 'not-ours' | 'newer' | 'older' | 'other-relay' | 'broken' };
```

- It is plain text with no scheme, so a phone's camera app offers nothing to open. The number after `OS` is the relay protocol version.
- The relay's address is never in the code. Each app build has its own, and the tag only explains a mismatch.
- The field checks (`ROUTE_ID_RE`, `TICKET_RE`, 32-byte keys, a secret that isn't all zeros, `LANG_RE`) stay as they are.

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
  storage: PhoneStorage; keys: PhoneKeysPort; relayOrigin: string; kind: PhoneKind;
  defaultLang?: string; random?: () => number; isOnline?: () => boolean;
}
```

- `pairingId` is 16 random bytes in base64url, made by the phone for each attempt. Every `PhoneStorage` method that took a `deviceId` takes the `pairingId`: a hostile second computer could repeat a device ID.
- `PhoneView` gains `mode: PhoneMode | null` and `update: 'app' | 'computer' | null`.

**X6: what the app's screens read** (`mobile/src/office.ts`)

```ts
export interface OfficeSource { view(): PhoneView; subscribe(cb: () => void): () => void }
export interface LiveOffice extends OfficeSource {
  stageInvitation(i: RelayInvitation | null, error?: string | null): void;
  confirmConnect(): void; cancelPairing(): void; front(visible: boolean): void; forget(): Promise<void>;
}
```

`PhoneConnection` is a `LiveOffice`. The demo office is an `OfficeSource`. Screens take an `OfficeSource` and don't know which one it is.

## What to do

1. **First screen:** what the app is, "Scan the code on your computer", "Try a demo" (native-15), and where to get the desktop app.
2. **Scanner** with `expo-camera`, QR codes only. Ask for the camera when "Scan" is pressed. After a refusal, explain and offer the system's settings. Use only the first code read, and leave the camera at once.
3. **Each result of `readInvitation` has its own words.** `newer`: update the app. `older`: update Office Species on your computer. `not-ours`: this isn't an Office Species code. `other-relay`: this code is for a test version.
4. **Connect or replace.** Nothing goes over the network before the person agrees. Replacing names the computer that goes.
5. **The code:** six large digits in two groups, "Check that your computer shows the same", and no "yes" on the phone, because the computer decides. Give the person the full two minutes. A cancel ends it on both sides.
6. **The app in front and behind.** Send `front` when that changes, and close the socket when the app goes to the background. Coming back reconnects at once. Use `AppState` and `@react-native-community/netinfo` if its native code passes review, otherwise only `AppState`.
7. **Connection states:** every `Link` and `update` value has its words. Short drops happen a few times a day (phase 1), so show "reconnecting" only after 3 seconds.
8. Fetch tickets with `credentials: 'omit'`.

## Files

- **Change or add:** `mobile/src/**`, `src/locales/{en,ja}/app.json`
- **Leave alone:** the office's pages (native-14)

## Checks

- Screen tests for every pairing step, every failure and every connection state, in English and Japanese.
- **On the emulator and the simulator,** with the desktop's development build and the stand-in relay (tag `d`): pair, cancel on each side, let the two minutes run out, replace, scan a wrong code. Paste the code text through a development-only entry, since neither has a real camera.
- Text at the largest system size still fits or scrolls. VoiceOver and TalkBack read the digits one at a time.

## Done when

- A new phone is paired with no typing.
- No failure shows an error code or a blank screen.

## Execution record

Checks on `56da0d6`, with native-11, native-14 and native-16 merged, on the Omarchy machine. It has no run log: the commit stands for the run. Run numbers further down are from the Mac's log.

| Check | Result |
|---|---|
| `test:focused`, in four shards | 3,545 passed, 0 failed, 7 skipped |
| Root `typecheck`, `check:locales`, `build` | pass |
| `mobile/`: `typecheck`, `npm test`, `check:package`, `check:licenses` | pass, 513 tests |
| Android device run | done, see below. What round 2 changed hasn't been seen on a device |

| Round | Found | Fixed | Answered |
|---|---|---|---|
| 1 ([review](reviews/native-13-round-1.md)) | 8, two blocking | all | |
| 2, of `33d592b` | 7, none blocking | all, see below | |

**Review round 2**

1. The reason of a failed pairing changed while its page was open, when the phone went back to its old computer. It now belongs to the failed try (`Pairing.update` in `connection.ts`).
2. A phone that was `limited`, removed, and paired again as `full` was told once more that it is limited.
3. The scanner said nothing to a screen reader.
4. A page could open scrolled down to where the page before it was.
5. Two reasons for a failure left out a cause: that the computer may already list the phone, and that it couldn't finish.
6. "This phone couldn't save anything" stayed after a removal had deleted everything.
7. Without an office the app stayed in the last office's language until a restart.

Each has a test that failed before, but for 4 and the words of 5.

**Deviations and hand-off:**

The app's code is written, and the Android device run is done.

- **Parts.** `mobile/src/live.ts` makes the one connection. `mobile/src/follow.ts` closes it behind other apps (`followApp`) and keeps `connected` on the screen for 3 seconds after a drop (`steady`). `mobile/App.tsx` chooses the page; the pages are in `mobile/src/screens` (`Sheet`, `Scanner`, `Pairing`, `PairAgain`).
- **For native-15:** the first screen has no demo button. `OfficePages` needs a `ScanContext` only for the settings' row about another code; without one the row is hidden.
- **Office pages:** only `Settings.tsx` changed, by one row (`PairAgain`) and its import. Without it a connected phone had no way to replace its computer.
- **A pairing under way isn't cut off in the background.** `front` and `offline` do nothing then, so the person can look at a message while comparing. The connection that follows is closed if the app is still behind.
- **"Reconnecting"** is the existing word "Connecting", after 3 seconds. `refused`, `replaced`, `closed`, `removed` and an old version are said at once.
- **Replacing names the office**, not the computer: `currentName` is the phone's own name on the computer, and the phone is never told the computer's.
- **`storage` and `lost`** have words for the app. A phone whose chip won't sign still gets `lost`, so its words don't name that cause. A phone that is offline while pairing gets `code`, so that text asks about the connection too.
- **fetch.** Expo replaces the global `fetch` by its own. The app takes React Native's from `react-native/Libraries/Network/fetch`. That the module holds the original, and not Expo's, follows from the sources and hasn't been seen on a device.
- **Development app.** `APP_VARIANT=development` is a third app, `com.officespecies.phone.dev`, tag `d`, fixed to `http://127.0.0.1:8787`, and the only one that may use plain HTTP.
- **The entry for a code's text** (`mobile/src/dev/entry.tsx`) is left out in two ways: `metro.config.js` puts `none.ts` in its place for every other variant and for none, and `index.ts` passes it on only for tag `d`. `test/entry.test.ts` checks the first, `test/start.test.ts` the second for production, and run 3703 searched the bundles. Only Android's were searched; the rule doesn't look at the system.
- **netinfo is not in.** Version 12.0.1 asks Google (`clients3.google.com/generate_204`) whether there is a connection unless told otherwise, wants two more Android permissions, and has code to read the Wi-Fi's name. Without it, a phone that gets its network back in front waits for the next try, up to 60 seconds.
- **expo-camera 58.0.15.** Read: its config plugin, build file, manifest and the imports and network use of its Android and iOS code, not every line. It makes no network calls itself. On Android it brings Google's ML Kit, which is under Google's terms and not an open license, and reports usage to Google. `app.config.ts` removes the service that does the sending, and the microphone. It is meant to leave out the document scanner too, but doesn't: see "Device run so far". The iOS barcode library (`ExpoCameraBarcodeScanning.podspec`) wasn't read.
- The camera's text in iOS's question is in English only, like Face ID's.

**Device run**

1. Start the stand-in relay on port 8787 (`tools/phone-fixture/README.md`), and a desktop development build with `OFFICE_SPECIES_RELAY_ORIGIN=http://127.0.0.1:8787`.
2. In a scratch copy, as in native-12's record: `cd mobile && APP_VARIANT=development npm run prebuild`, and build with the same `APP_VARIANT`. On Android also `adb reverse tcp:8787 tcp:8787`.
3. Copy the QR code's text from the desktop, paste it in "Development: the code's text", and press "Use this text".
4. Pair; cancel on each side at the digits; let two minutes run out; replace from the settings; paste a wrong code, and one with `OS3`, `OS1` and tag `s`.
5. Put the app behind for 10 seconds: the relay sees the socket close, and a new one at the return. Stop the relay for 2 seconds, then for 10.
6. Without a fingerprint or face: the page after pairing says that this phone can't approve later. Lock the phone and open the app again.
7. Remove the phone on the computer. Refuse the camera, then press for the settings.
8. Largest text, in English and Japanese. VoiceOver and TalkBack on the digits.
9. Android's merged manifest (`android/app/build/intermediates/merged_manifests`) has no `TransportBackendDiscovery`, `RECORD_AUDIO` or cleartext in a staging build, and the scanner still reads a code. That last one needs a real phone.

**Android device run**

Done on 2027-01-01, on an emulator: Android 15, x86_64, a Pixel 7's screen, without secure hardware. The app was the development build of `bfaf494`, then of `41406d7` for what was fixed. The computer was the real built desktop over the stand-in relay, in English and then in Japanese.

| Step | Seen |
|---|---|
| 3, 4 Pairing | Both ends show the same six digits, and a screen reader gets them one by one. Cancel on the phone and decline on the computer end it. `OS3`, `OS1`, tag `s` and a web address each give their own reason, and half a code says it is incomplete |
| 4 Time runs out at the digits | The phone is told, and keeps its earlier pairing. Its words left out the time: fixed |
| 4 Replacing | Asks first and names the office. Cancel keeps the old one; going on replaces it, and the old keys are gone |
| 5 Behind another app | The relay sees the socket close at once, and a new one at the return |
| 5 Relay gone | 2 seconds: still "Connected". 10 seconds: dim, with the time of the last contact; connected again 8 seconds after the relay was back |
| 6 Lock with a PIN and unlock | Disconnected, and connected again |
| 7 Removed on the computer | The phone says so. Its hardware key, the saved office and the list of pairings are gone: looked up in the phone's keystore and storage as root. This is also native-12's check that a deleted key is gone |
| 7 Camera refused | The page says why, opens the phone's settings, and "Try again" gives the camera |
| 8 Largest text, in Japanese | Everything fits or scrolls |
| 9 Merged manifests | Development and staging: no document scanner, `TransportBackendDiscovery` or `RECORD_AUDIO`. Plain HTTP is not allowed in staging |
| 9 Bundles | Staging and production, Android and iOS: no code entry and nothing from `test/` |
| ML Kit | Its store for reports stayed empty, and the app had no connection but the one to the relay |

Fixed after it: the clock in the system's bar was white on cream on every page around the office; "cancel" had no capital in English; the document scanner (expo-camera is now built from source).

Not seen: TalkBack itself, which this Android image doesn't have (the labels were read from the accessibility tree); mode `limited`, since the emulator has no secure hardware; a code read by a real camera; everything on iOS, which is issue #94.

**Building and driving, for the next engineer**

- Scratch copy: `git ls-files` into an empty folder, root `node_modules` linked, `mobile/node_modules` copied, and `git init` there. Run `node ../tools/phone-texts.cjs`, `node ../tools/mobile-licenses.cjs`, then `APP_VARIANT=development npm run prebuild` in `mobile`.
- Android, JDK 17: `APP_VARIANT=development ./gradlew :app:assembleRelease -PreactNativeArchitectures=<arm64-v8a or x86_64> --max-workers=4`. An emulator on an Intel or AMD computer needs `x86_64`. A first build took native-14 about 11 minutes.
- iOS: CocoaPods 1.17.0 on Homebrew's Ruby worked for native-14. Pods took 2 minutes, the simulator build 5.
- `tools/phone-device-run/` has the desktop, the relay that can be shut, and a way to press and read the app on both systems. Its README says what has been tried: the desktop and relay, on a Mac. The phone side hasn't.
- The stand-in forgets its registrations when it stops. To lose the connection, shut the door in front of it (`cut`, `down`) instead.
