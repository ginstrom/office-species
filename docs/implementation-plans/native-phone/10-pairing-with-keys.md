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
| Part 2 (item 2, and the desktop's store), on 1487fcd: all desktop tests | 3367 | 3301 pass, 1 fails: text in the code of `src/phone/main.tsx`, fixed in the next commit |
| Types, licenses, web page build, phone app types, relay tests and types | 3368, 3372-3375, 3380 | pass |
| Each new check removed in turn (`test/phone-pairing-keys.test.cjs`, `phone-devices`) | 3361-3366 | a test fails each time |
| Part 3 (item 3), on 4fbf2e2: all desktop tests, three runs on a machine with a load of 200 to 370 | 3427, 3441, 3455 | **no clean run**: 1, 4 and 2 failures, see below |
| The files that failed, alone | 3439, 3453, 3458 | pass |
| Types, text, licenses, web page build | 3429, 3432, 3433, 3434 | pass |
| Phone app types, relay types and tests | 3435, 3436, 3437 | pass |
| Each part of the check removed in turn, on both ends and at pairing | 3404-3405, 3407-3414, 3416-3424 | a test fails each time. 3415 found none for a changed office, so one was added (3424) |
| Part 4 (item 4), on 2d98118: the ten phone client test files | 3488 | 344 pass |
| Types, text, web page build, phone app types | 3489, 3492, 3493, 3494 | pass |
| Each protection of item 4 removed in turn (`test/phone-pairing-replace.test.cjs`) | 3474-3487 | a test fails each time |
| Part 5 (item 5 and the demo phone), on 72d0924: build, web page build, the demo phone | 3550, 3560, 3561 | pass |
| Types, text, licenses, phone app types, relay types and tests | 3551, 3553, 3554, 3555, 3558, 3559 | pass |
| The demo phone with the stand-in for the keyring that Linux uses, on a Mac | 3534 | pass |
| Each part of item 5 removed in turn (`phone-devices`, `phone-commands`, `phone-wiring`) | 3512-3514, 3516-3519, 3521 | a test fails each time |
| `signedBy` always true, then always false, in the built app | 3537, 3544 | the demo phone fails each time |
| All desktop tests, on 72d0924 | 3565 | 3384 pass, none fails, 7 skipped |
| Review round 1, on 5215f72: all desktop tests | 3645 | 3407 pass, none fails, 7 skipped |
| The same on 6f81fdc, on a machine with a load of up to 270 | 3630, 3635 | 1 and 2 failures and a time-out: a race in a new test (fixed, 3640), and `phone-app-screens` and `phone-app-approval`, which pass alone (3643, 3644) |
| Types, build, web page build, phone app types, the demo phone, on 6f81fdc | 3620, 3622, 3628, 3629, 3631 | pass |
| Each fix of round 1 removed in turn | 3595-3603, 3605-3609, 3612, 3613, 3615, 3616, 3641, 3642 | a test fails each time. 3604 found none for an opening that can't be read, so one was added (3616) |

| Round | Found | Fixed | Disputed |
|---|---|---|---|
| 1 | A used-up code stays on the screen; a code scanned before the first read is done; useless credentials are saved; a save wipes the question about the next code; `tag` in X4 | All five | None |

**Deviations and hand-off:**

Part 1 is done: the QR code, the shared key code, the desktop's signature check (`signedBy` in `src/main/phone/signatures.ts`), the software `PhoneKeysPort`, and the web page that can't pair. Item 5 is in part 5.

- `signedText` has already lost `origin` and starts with `office-species-phone-2`, because the desktop no longer has an origin to sign.
- `PhoneRelayConfig` and `SavedPairing` have no `pwaOrigin`, but are still version 2. An old file's extra field is ignored. Version 3 belongs with the device records' keys.
- `relayTag(relayOrigin)` in `origins.ts` gives the tag of the relay the desktop is registered with, so it stays right when a development run changes relay. `ConnectionDeps` has no `tag`: the scanner gives it to `readInvitation`.
- `pairing.url` and `newInvitation().url` keep their name and hold the QR code's text.
- Web Push opens the fixed address `https://phone.officespecies.com`, until phase 3 replaces the sending.
- The feasibility page keeps its own link form in `relay/feasibility/invitation.ts`. native-18 deletes it.
- `tools/demo-phone.cjs` pairs the web page, so it couldn't run. Part 5 rewrote it.

Part 2 is done: the desktop's store (version 3, pinned `keys`) and pairing with the keys.

Part 3 is done: every connection needs the identity key's signature, so a copied pairing record can't connect. `computeHandshakeProof` and `verifyHandshakeProof` are gone. libsodium stays, for the public keys of the Noise vectors.

- Desktop: `auth` in `sessions.ts`. Every wrong signature gets `no: auth`, also one that is no DER, because the message's reader only limits its length (96 characters). A message that is no `auth` still gets no answer, a removed phone hears `bye: removed` and a wrong version `bye: version`, all before a signature is checked.
- Phone: `signIn` in `connection.ts`, outside the inbox. A chip that refuses gives `refused`, and is asked again after 60 seconds. Signing shares the handshake's 15 seconds. A chip that takes longer never connects, and the retries each ask it again: native-13 and native-14 should measure it on a real StrongBox.
- Tests: `test/phone-connecting-keys.test.cjs`. `pairingKeys(hardware)` in `test/phone-keys.cjs` gives a pairing written by hand its `pairingId`, `mode` and keys, and `signIn` makes an `auth.sig`.
- The failures of the full runs were other ones each time, except one that came twice: `phone-wiring` ended by an error inside Node's own fetch (`onParserTimeout`, `parser.deref(...)` is undefined). No earlier log has it. The cause isn't proved. All desktop tests need one clean run on a quiet machine.

Part 4 is done: the phone's record (X4, `schemaVersion: 3`), storage by `pairingId`, replacing a pairing, and storage or a chip that can't be used for now.

- `PhoneStorage.save` makes the new pairing the current one and then deletes the old record. The client removes the old keys after it. A save that is rejected must leave the old pairing whole, its `alertsOptIn` included: the attempt ends with `storage`, its keys go, and the old pairing connects again. Saving isn't in the inbox, so a write that stalls holds nothing up. Cancelling during it ends with whichever was saved.
- `PhoneView.mode` is new. `PhoneView.storage` can be `unreadable`: then `ready` is false, `device` is null, an invitation fails with `storage`, and `forget` does nothing. It is read again after 10 seconds, and when the app comes to the front (`front(true)`).
- A signature rejected with the code `KEY_REQUIRES_AUTHENTICATION` (`isLocked` in `phoneClient/keys.ts`) leaves `link` at `connecting`, and is asked again after 60 seconds or at the front. Every other refusal is still `refused`.
- The keys of a removed or forgotten phone go once its record is deleted, not before: without them it couldn't sign in and hear `removed` again.
- Keys left when the app is killed while it pairs, or before the old ones are removed, are the storage's to find: native-12 lists the IDs, the old web page doesn't.
- The old web page shows `phone.storageRefused` for `unreadable`. Its version 2 records are no longer read.

Part 5 is done: item 5, and a demo phone without the web page. Nothing of the step is left but its review.

- `grantable(id)` in `devices.ts` is the most a phone can be given, by the build and by `modeOf` its pinned keys. `permit` and `phone:permit` refuse more than that (`failed`), and a grant on file beyond it isn't shown to anything that asks.
- `REMOTE_INSTRUCTIONS` is `false`. Approving needs instructing, so with it off a phone has no permission at all, and the gate refuses every command. Tests and the fixture turn it on with `remoteInstructions: true`.
- For native-11: `PhoneRow.mode`, `PhoneState.remoteInstructions` and `PhoneState.oldApp` are there. Until it hides the instructions switch, that switch is still shown and answers with `failed`. `oldApp` sends no new state by itself (`test/phone-openings.test.cjs` wants nothing else to come of such a phone), so Settings sees it with the next state. It is forgotten when the relay client is made again.
- `tools/demo-phone.cjs` is now only the real app with the phone client in Node, in Japanese, in about 40 seconds. It doesn't need `build:phone`, which CI still runs for the fixture test. native-11 asks for English too, and pictures of its new screens: the script needs a language for that.
- Before, CI's Linux had no keyring, so the real app was skipped there and the run passed. Now Linux uses a stand-in for `safeStorage`, and nothing is skipped. It hasn't run on Linux yet.
- Gone from the demo, because it tested the web page: every page at three widths, two languages and twice the text size, the camera, alerts and opening from one, the approval page, and what the page said while the connection changed. native-12 and later need their own for the apps.
- Gone because this build takes no instructions: each command from the phone, answering the bear's question, and "go on" after a crash. Phase 4 should bring them back here. The crash itself stays, and the phone connects again after it.
- A phone whose signature is refused shows `desktop-unavailable`, the same as when the computer is away, and tries again.
- The storages in `phone-wiring`, `phone-relay-client`, `phone-commands` and `phone-fixture` tests still went by the device ID, so 13 tests of the first two failed (3501; the two tried on 9c2d000 failed there as well). They go by `pairingId` now.

Review round 1:

- `pairingFailed.codeUsed` says that the code was used up and no phone was shown for it. It goes off the screen then. That is also so for a handshake that fails on a wrong secret or can't be read, because those use the code up too. A connection that ends before it used the code changes nothing, and neither does the person asking for a new code, closing it or turning phone access off.
- If the old code is lost while the relay is still being asked for a new one, the new code is shown with `codeUsed` still set.
- A code scanned before the storage has been read fails with `storage`, as when it can't be read. It has to be scanned again.
- `readPaired` in `protocol.ts` checks the credentials. `deviceId` and `deviceName` have to be there now: the phone no longer makes do with the channel's ID or `name`. Bad ones end the attempt with `lost`.

Deviations: the store and pairing are one commit, because `beginCandidate` needs the keys. The phone shows the digits once its keys are signed and sent, since no message says that the desktop has checked them; the desktop shows them only after the check. A chip that can't make keys gives the failure `storage`, and one that won't sign gives `lost`: native-13 may want its own text. The desktop also refuses an authorization key that is no point on P-256. A phone on file without valid keys is dropped, and the relay is owed its channel.
