# native-08: split large messages and state versions

**Time box.** 90 min

Send messages larger than Noise allows in parts, and let two ends with different versions say so instead of only failing to decrypt.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-HOSTILE-RELAY`, `C-SECRETS`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-07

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

## What to do

1. Write `channel.ts` as in X1. Change `noise.ts` to refuse a message over 65,535 bytes in both directions.
2. Use it at both ends: `connection.ts` on the phone, `relayClient.ts` on the desktop, for pairing and sessions. Drop the JSON `protocolVersion` fields that the opening and the prologue replace.
3. The desktop sends all parts of a message in one go. When one part can't be sent, it closes the channel: the rest would be useless.
4. `VIEW_BYTES` in `view.ts` follows `officeMessageBytes`. The trimming and `office.left` stay for offices that are larger still.
5. On an opening with no handshake, the phone sets `update` to `app` when the desktop's lowest version is above its own highest, and to `computer` when it's the other way round. It keeps trying every 60 seconds. An encrypted `bye: version` is handled the same way. Remove `reload` from `ConnectionDeps`.
6. The desktop remembers in memory that a phone with an old version tried, for native-11 to show.
7. Give the ticket request a 15-second limit with the injected clock and an `AbortController`. It has none now.

## Files

- **Change or add:** `src/shared/phone/{channel,noise,limits,protocol,relayProtocol}.ts`, `src/shared/phoneClient/connection.ts`, `src/main/phone/{relayClient,view}.ts`, `test/phone-channel.test.cjs` (new), `test/phone-relay-crypto.test.cjs`, `test/phone-relay-client.test.cjs`, `test/phone-view.test.cjs`
- **Leave alone:** the relay's own rules (native-09) and hardware keys (native-10)

## Checks

- `phone-channel`: sizes 0, 1, 65,518, 65,519, 1,048,576 and one more; a bad marker; a short part before the last; an endless row of parts stops at the limit without storing more than it; an unfinished message ends the connection after 30 seconds, and its parts don't reach the next one.
- A view of 700 KB from `tools/phone-fixture/office.cjs` arrives whole, with no `left`.
- **Forged openings:** the relay states any versions, drops the opening or cuts it short. The pairing record is unchanged, nothing is deleted, and the next honest connection works.
- **Forged parts:** repeated, missing, swapped or from the other channel. The session closes and nothing is delivered.
- A ticket request that never answers ends after 15 seconds.
- The published Noise vectors still pass. All of `C-CHECKS`, the relay's included.

## Done when

- An office of 1 MB reaches the phone in one welcome.
- Each of "app too old" and "computer too old" shows its own state in a test.

## Execution record

| Check | Run ID | Result |
|---|---|---|
| Related tests before any change (374) | 2949 | pass |
| Related tests with `channel.ts`, the limits and the view (389) | 2957 | pass |
| Types | 2958 | pass |
| Mutations of `channel.ts` and of Noise's length checks (10) | 2956 | each one makes a test fail |

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**

- **Done:** `channel.ts` with its tests, the X1 limits, `VIEW_BYTES`. `relayPendingBytes` is 2,097,152, moved forward from native-09. `PHONE_LIMITS.wholeMessageMs` (30,000) is new and isn't in X1's list.
- **Not done:** neither end uses the parts yet. Until they do, a view over one frame doesn't arrive, so this commit must not be released on its own.
- **Noise's length refusal waits for that wiring.** With it, the 64 KB + 1 test in `phone-relay-client` can't send its message in one piece, as it does now.
- `readOpening` takes any versions from 1 to 255, `min` above `max` included, as X1 is written.
- `phone-view` has larger offices, because more fits. The office keeps 100 finished jobs, and all of them now arrive.
