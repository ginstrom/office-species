# native-10: pair with the QR code and hardware keys

**Time box.** 90 min

Pair from a plain QR code, pin the phone's two hardware keys on the computer, and ask for the identity key's signature on every connection.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-HOSTILE-RELAY`, `C-SECRETS`, `C-VIEW-ONLY`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-08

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

**X5: what the desktop keeps and shows** (`src/main/phone/devices.ts`, `src/shared/phoneDesk.ts`)

```ts
interface PhoneDevice { /* as now, and */ keys: PhoneKeySet }
interface PhoneRelayConfig { version: 3; /* as now, without pwaOrigin */ }
beginCandidate(phone: { publicKey: string; kind: PhoneKind; verificationCode: string; keys: PhoneKeySet }): { request: string; check: string } | null;
interface PhoneRow { /* as now, and */ mode: PhoneMode }
interface PhoneState { /* as now, and */ remoteInstructions?: true; oldApp?: true }
```

- A file with a version 2 registration is treated like one from 0.1.x: its phones and keys are dropped, and a reset is owed to the relay.
- `REMOTE_INSTRUCTIONS` (`src/main/phone/remoteInstructions.ts`) is `false` and works like `REMOTE_APPROVALS`: nothing can be granted, and a grant on file isn't shown to anything that asks.

## What to do

1. **QR code.** Write X2 and remove the link form, `captureAndStripInvitation`, `deriveRelayOrigin` and every `pwaOrigin`. `origins.ts` gives the relay's address and its tag. A packaged app still takes neither from its environment.
2. **Pairing order.** The phone makes its keys before it opens the socket, because StrongBox can be slow. After the handshake it sends `keys`. The desktop checks the signature and the curve (P-256 only) and calls `beginCandidate` only then. So the code a person confirms covers the keys too. No valid `keys` within 15 seconds ends the pairing.
3. **Connecting.** `sessions.ts` checks the identity signature with Node's `crypto`. Remove `computeHandshakeProof` and `verifyHandshakeProof`.
4. **The phone's record.** Save the new pairing before the old one is deleted, then remove the old keys. A failed attempt removes only its own.
5. **Permissions.** `permit` refuses `command` for a phone that isn't `full` or `limited`, and `approve` for one that isn't `full`. Both stay off in this phase anyway (`REMOTE_INSTRUCTIONS`, `REMOTE_APPROVALS`).
6. **Tests need a phone.** Put a software `PhoneKeysPort` in `test/phone-keys.cjs`, on Node's `crypto`. It can claim any level.
7. **The old web page** still has to compile, and its screen tests have to pass. It can no longer pair. Say so at the top of `src/phone/main.tsx`. native-18 deletes it.

## Files

- **Change or add:** `src/shared/phone/{phoneKeys,protocol,relayProtocol,noise}.ts`, `src/shared/phoneClient/{connection,storage}.ts`, `src/shared/phoneDesk.ts`, `src/main/phone/{devices,relayClient,sessions,origins,index,remoteInstructions}.ts`, `src/phone/*` (only to compile), `test/phone-*.test.cjs`, `test/phone-pairing.cjs`, `tools/phone-fixture/*`
- **Leave alone:** `src/renderer` (native-11) and `mobile/` (native-12)

## Checks

- **Refused at pairing:** a signature by another key, over another session, over changed levels, on another curve; two `keys` messages; none in time.
- **Refused at connecting:** a copied session key without the identity key; another phone's signature; yesterday's signature; a signature for another office.
- Removing each check in turn makes a test fail (`C-TESTS`).
- A version 2 file is dropped once and owes the relay a reset. A second computer that repeats a device ID can't overwrite or delete the first pairing's data.
- Killing the phone client at each point of a replacement leaves one working pairing.
- All of `C-CHECKS`.

## Done when

- A copied pairing record without the phone's hardware can't connect.
- No `pwaOrigin` and no `/#v=` link are left in `src/main`, `src/shared` or `tools`.

## Execution record

| Check | Run ID | Result |
|---|---|---|
| Part 1 (items 1, 6, 7; X2, X3, the keys port), on b8b1e3b: all desktop tests | 3331 | 3281 pass |
| Types, text, phone app types | 3321, 3323, 3324 | pass |
| Build, web page build | 3320, 3326 | pass |
| Relay types and tests | 3328 | pass |
| Each check removed in turn | 3296-3301, 3315-3319 | a test fails each time |

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**

Part 1 is done: the QR code, the shared key code, the desktop's signature check (`signedBy` in `src/main/phone/signatures.ts`, which nothing uses yet), the software `PhoneKeysPort`, and the web page that can't pair. Items 2 to 5 are open.

- `signedText` has already lost `origin` and starts with `office-species-phone-2`, because the desktop no longer has an origin to sign. It is still proved with BLAKE2b.
- `PhoneRelayConfig` and `SavedPairing` have no `pwaOrigin`, but are still version 2. An old file's extra field is ignored. Version 3 belongs with the device records' keys.
- `relayTag(relayOrigin)` in `origins.ts` gives the tag of the relay the desktop is registered with, so it stays right when a development run changes relay. `ConnectionDeps` has no `tag` yet: only the scanner needs it.
- `pairing.url` and `newInvitation().url` keep their name and hold the QR code's text.
- Web Push opens the fixed address `https://phone.officespecies.com`, until phase 3 replaces the sending.
- The feasibility page keeps its own link form in `relay/feasibility/invitation.ts`. native-18 deletes it.
- `tools/demo-phone.cjs` pairs the web page, so it can't run, and `.github/workflows/ci.yml` still calls it. native-11 lists it as a check.

