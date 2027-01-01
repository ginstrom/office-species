# Native phone apps: implementation plan

- **Design:** [phone-relay.md](../../designs/phone-relay.md). Its section 17 has all seven phases.
- **Branch:** `native-phone`, from `phone-relay-main`. Neither is merged to `main` before a native client exists: the relay branch has already removed the old phone access.
- **Earlier plan:** [phone-relay](../phone-relay/index.md), whose relay and desktop steps are still in use.

| Phase | Status |
|---|---|
| 1. Feasibility | done, accepted on 1 January 2027: [results](phase-1.md) |
| **2. Pairing and read-only view** | **in progress: read [handoff.md](handoff.md) first** |
| 3 to 7 | planned one at a time, after the gate before them |

## Phase 2: pairing and the read-only view

**Result:** someone opens the app, scans the code on their computer, compares six digits and sees their office. The app can't change anything yet.

**Gate:** four of five new users see their office over mobile data within a minute of opening the installed app. A hostile relay reads and changes nothing.

| Step | Outcome | Needs | Status |
|---|---|---|---|
| [native-07](07-shared-client.md) | One copy of the phone's logic, used by both apps | none | done |
| [native-08](08-parts-and-versions.md) | Offices up to 1 MB arrive whole, and old versions say so | 07 | done |
| [native-09](09-relay-for-native.md) | The relay accepts native apps | 08 | done |
| [native-10](10-pairing-with-keys.md) | Hardware keys are pinned at pairing and checked on every connection | 08 | done |
| [native-11](11-desktop-settings.md) | The desktop shows native phones and hides what isn't ready | 10 | in progress |
| [native-12](12-app-foundation.md) | A real app with storage, keys, languages, tests and CI | 07 (item 4 needs 10) | done |
| [native-13](13-pairing-screens.md) | Scan, compare digits, connected | 10, 12 | in progress |
| [native-14](14-office-screens.md) | The office on the phone, read-only | 12 | in progress |
| [native-15](15-demo-office.md) | A demo without a computer | 14 | planned |
| [native-16](16-hostile-relay.md) | Attacks by the relay, as tests | 09, 10 | in progress |
| [native-17](17-real-phones.md) | Results from the iPhone and the Pixel | 09, 11, 13 to 16 | planned |
| [native-18](18-remove-web-app.md) | The web app is gone | 17 | planned |
| [native-19](19-gate.md) | Five new users and a decision | 17, 18 | planned |

**Order**

1. native-07, then native-08.
2. **At the same time:** native-09 and native-10 on the connection, native-12 on the app.
3. **At the same time:** native-11, native-13, native-14 and native-16. Then native-15.
4. native-17, native-18, native-19.

native-09 and native-10 both touch `limits.ts` and the stand-in relay's tests, so merge native-09 first.

## What the maintainer decided

Agreed on 1 January 2027, for phase 2 only:

1. **Start phase 2.**
2. **Staging:** deploy the changed relay to staging in native-09, and again in native-17 if it changes. Apps and desktops from before the change may not connect afterwards. Only test registrations are there. Production isn't included.
3. **The phones:** install the staging app on the iPhone and the Pixel in native-17. The maintainer has to be there for about an hour, because Face ID and the camera need a person.
4. **The ID of the app:** `com.officespecies.phone`, on both systems. It can't change after the first upload to a store, which is in phase 3.
5. **GitHub:** push the branch, with a draft pull request onto `phone-relay`. Merging isn't included.

**Still needed from the maintainer:** five new users for native-19. They can use the maintainer's phones and computer, so no store is needed yet.

## Decisions made in this plan

| Decision | Why | To undo it |
|---|---|---|
| Messages are split and not compressed | The relay sees sizes, and agents write part of the content. Compression could then leak some of it | Add compression before splitting, with a new version |
| At most 1 MiB for one view | The largest office measured was 699 KB. More would strain the relay's limits | One number in `limits.ts` |
| A phone states its version openly, and never changes it on the relay's word | Otherwise the relay could force an old version | The design requires this |
| New hardware keys for every pairing | A failed or hostile pairing can't harm the one that works | Names of the keys in native-12 |
| The authorization key is made at pairing, although it is first used in phase 5 | Otherwise every tester would have to pair again | Leave it out of `keys` |
| Instructions are hidden until phase 5, as approvals are | The design wants the desktop's fixes first | `REMOTE_INSTRUCTIONS` |
| The web page stays in the repository until the native app works, but can't pair after native-10 | It would need its own keys to pair. Its screens are the model for the new ones | Git history |
| One computer for each phone, as now | It keeps the first version simple | The pairing ID already allows more |
| No notifications in phase 2 | The app shouldn't ask for a permission it doesn't use | Phase 3 |

## Contracts between steps

Each task file repeats the contracts it needs, word for word. Change them here and there together.

**X1: opening and parts** (`src/shared/phone/channel.ts`, new; no I/O)

```ts
export interface VersionStatement { use: number; min: number; max: number } // each 1 to 255
/** 'O', 'S', use, min, max: in the clear, before the handshake message. */
export const OPENING_BYTES = 5;
export function writeOpening(v: VersionStatement, handshake?: Uint8Array): Uint8Array;
export function readOpening(bytes: Uint8Array): { versions: VersionStatement; handshake: Uint8Array } | null;
/** Noise's 65,535 bytes, less its tag and the marker. */
export const PART_BYTES = 65_518;
/** Each part is a marker byte (1: more follow, 0: the last) and up to PART_BYTES. */
export function splitMessage(plaintext: Uint8Array): Uint8Array[];
/** push returns the whole message after its last part, else null. It throws on a bad marker, a part before the last that isn't full, or more than maxBytes in all. */
export function createJoiner(maxBytes: number): { push(part: Uint8Array): Uint8Array | null };
```

- Both handshake messages have an opening. Every later message, pairing's included, is split. Each part is encrypted on its own and is one relay frame. The parts of one message are never mixed with another's.
- Full parts limit their number: 17 from the office and 2 from a phone. A message has to be whole within 30 seconds of its first part, or the connection ends. Each connection has its own joiner, so nothing is left over from the one before.
- The desktop's message allowance (30 at once, then 2 a second) counts a whole message once. The relay counts every part as a frame.
- `use` is the version in the Noise prologue. A phone takes it from the QR code, and later from its pairing record. Only an authenticated message may change the record.
- The phone's whole opening is in the prologue, so a changed one makes the handshake fail. The desktop's opening comes too late for that: it repeats `min` and `max` in the encrypted payload of its handshake message. The phone compares them, ends the connection if they differ, and learns a newer version only from there.
- A desktop that can't speak `use` answers with an opening alone and closes. Neither end does anything else on the strength of an opening: it only picks which "update" text is shown.
- Versions from now on: `RELAY_PROTOCOL_VERSION` 2 (lowest 2), `PHONE_PROTOCOL` 6 (lowest 6).
- Limits: `relayFrameBytes` 65,608, `officeMessageBytes` 1,048,576 (office to phone, whole), `fromPhoneBytes` 65,536 (phone to office, whole).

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
  storage: PhoneStorage; keys: PhoneKeysPort; relayOrigin: string; kind: PhoneKind;
  defaultLang?: string; random?: () => number; isOnline?: () => boolean;
}
```

- `pairingId` is 16 random bytes in base64url, made by the phone for each attempt. Every `PhoneStorage` method that took a `deviceId` takes the `pairingId`: a hostile second computer could repeat a device ID.
- `PhoneView` gains `mode: PhoneMode | null` and `update: 'app' | 'computer' | null`.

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

**X6: what the app's screens read** (`mobile/src/office.ts`)

```ts
export interface OfficeSource { view(): PhoneView; subscribe(cb: () => void): () => void }
export interface LiveOffice extends OfficeSource {
  stageInvitation(i: RelayInvitation | null, error?: string | null): void;
  confirmConnect(): void; cancelPairing(): void; front(visible: boolean): void; forget(): Promise<void>;
}
```

`PhoneConnection` is a `LiveOffice`. The demo office is an `OfficeSource`. Screens take an `OfficeSource` and don't know which one it is.

## Where the design's requirements are

| Requirement | Step |
|---|---|
| Plain QR code, two minutes, single use (7) | 10, 13 |
| Both public keys pinned and covered by the code (6, 7) | 10 |
| Identity signature on every connection (6) | 10, 12 |
| Session key and last view protected on the phone (6, 10) | 12 |
| Versions stated outside the encryption (7) | 08, 11, 13 |
| No Origin rule (7) | 09 |
| Removal, and the other phones go on (7) | 10, 17 |
| Reduced modes (6) | 10, 11, 17 |
| Demo mode (3, 17) | 15 |
| Untrusted text (12) | 14 |
| No `expo-updates`, no Expo services (10, 13) | 12 |
| Hostile relay (18) | 08, 16 |
| Real phones, sleep, networks, reinstalled app (18) | 17 |
| macOS and Linux, English and Japanese (17) | 12, 19 |

Left for later: alerts (3), pause and stop (4), instructions and the desktop fixes of section 9 (5), approvals (6), stores, guides and the previous app version with a new desktop (7).

## Done when

- Every step is done, its record is filled in and the gate is passed.
- The list of what wasn't tested is in this file.
- The maintainer accepts the results. Then phase 3 is planned.

## What the relay branch handed over

From the relay's final reviews (`phone-relay-main` at 7d20c8b). The phone app has to:

- **Tie what it stores to the pairing's own key,** not only to the device ID. A hostile second computer could reuse an ID.
- **Put a deadline on ticket requests.** The web app's code has none.
- **Never delete a pairing on the relay's word** (401, 403, 404, 4003 or 4004). Say "refused" and try again every 60 seconds. Only the desktop's encrypted `bye: removed` deletes one.
- **Stay within the limits:** 30 messages at once, then 2 a second, with stops counted separately, and 3,500 frames a day. Over the first the desktop sends `bye: quit`. Over the second the relay closes with 4029.
- **Show `office.left`,** the number of finished jobs left out of a large view.
- **Give the person about 2 minutes** to confirm the pairing code.

**Where each one is:** the pairing's own key in 10 and 12, the ticket deadline in 08, "refused" in `C-HOSTILE-RELAY`, `office.left` in 14, two minutes in 13. The message limits matter from phase 4, when the app starts to send.
