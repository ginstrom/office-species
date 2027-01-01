# native-16: attack the connection

**Time box.** 90 min

Show with tests that a relay under an attacker's control reads and changes nothing. This is half of the phase's gate.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-HOSTILE-RELAY`, `C-SECRETS`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-09 and native-10

## Contracts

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

## What to do

1. Write `test/phone-hostile-relay.test.cjs`: the real desktop client and the real phone client with a relay between them that the test controls. Start from `relay/local/standin.mjs`.
2. **The relay:** drops, delays, repeats and reorders frames; swaps two phones; replays a whole earlier session, pairing included; cuts a split message in the middle; forges openings, connection numbers, close codes and ticket answers; keeps a removed phone's socket open.
3. **It pretends to be** the desktop toward a phone, and a phone toward the desktop, with everything it has ever seen.
4. **A stolen copy** of the phone's record, without its hardware keys, tries to connect.
5. **Nothing readable:** record every byte the relay sees while a fixture office with marked words goes through pairing, a full view and updates. None of the marked words, keys or device names appear, in plain, base64 or JSON form.
6. **Close code 4001** ("replaced") is the relay's word too. Alone it means: try again every 60 seconds. Only the desktop's encrypted `bye: replaced` stops the retries. Today 4001 stops them (`onclose` in `src/shared/phoneClient/connection.ts`).
7. Give a fresh reviewer the code, the design and section 5's threat model, but not these conclusions, and ask for attacks that the tests miss. Every finding needs a failing test or a concrete path.

## Files

- **Change or add:** `test/phone-hostile-relay.test.cjs`, and the files where a fault is found
- **Leave alone:** the full LLM security review, which is phase 5's gate

## Checks

- `node --test --test-timeout=180000 test/phone-hostile-relay.test.cjs`
- For each attack the test says what each end shows afterwards. The next honest connection works.
- 4001 without `bye: replaced`, before and after the handshake: the phone tries again after 60 seconds, and connects. After the encrypted `bye: replaced` it doesn't try again by itself.
- All of `C-CHECKS`.

## Done when

- Every attack in items 2 to 6 has a test, and every finding from item 7 is fixed or answered with a reason.

## Execution record

Items 1 to 6 are done. Item 7, the fresh reviewer, is still to come, so the step stays `in progress`.

| Check | Run ID | Result |
|---|---|---|
| `test/phone-hostile-relay.test.cjs`, before the fix of 4001 | 3671 | 6 of 72 fail: 5 for 4001, and one because the test desktop didn't answer a quiet phone (fixed in the helper) |
| The same, after it | 3713 | 72 pass |
| `npm run typecheck` | 3707 | pass |
| `cd mobile && npm run typecheck` | 3711 | pass |
| `npm run test:focused` | 3706 | pass, 3496 tests |
| Seven faults put into the code on purpose, one at a time | 3679, 3683, 3685, 3689, 3695, 3698, 3701 | each fails at least one test |

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**

- The relay is `test/phone-hostile.cjs`, on the ends in `test/phone-parts.cjs`. It doesn't start from `standin.mjs`, which has real sockets and a real clock. `phone()` there now takes `clock`, `fetch` and `onSocket`.
- **4001** alone shows "Open somewhere else" and tries again after 60 seconds. Coming back to the front still connects at once, as before; the network coming back doesn't.
- **The desktop never says `bye: replaced` in ordinary use.** The newer connection closes the older one when it opens, before it signs in. So two apps with one pairing take turns, once a minute, without end. The test sends that `bye` by hand.
- **A stolen record** shows nothing of the office and never gets in, but it keeps the real phone out: 60 seconds for one try, 157 for five tries 14 seconds apart, and in ten minutes 10 tries leave the phone 10 seconds. Removing the phone and pairing again cures it.
  - The failed sign-ins matter little: one connection is enough, because the relay lets the newest one take the place of the one before. Not counting them would leave the 60 seconds.
  - Proposal, not built: the desktop tells the owner when a sign-in on a phone's channel passes the handshake and fails the signature, and advises removing that phone and pairing it again.
- **4004 from the relay** stops the desktop until its owner asks it to connect again. It costs service only, and no phone is forgotten. Not changed.
- A last pairing message that is lost leaves a phone in the desktop's list that never connects. Its owner can remove it. Not changed.
