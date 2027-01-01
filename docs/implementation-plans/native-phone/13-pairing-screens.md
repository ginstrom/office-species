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
  storage: PhoneStorage; keys: PhoneKeysPort; relayOrigin: string; tag: RelayTag; kind: PhoneKind;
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

| Check | Run ID | Result |
|---|---|---|

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
