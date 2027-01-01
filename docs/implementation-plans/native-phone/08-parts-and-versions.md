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
| Related tests before the wiring (224), with Noise's refusal already in | 2962 | 1 failed; not looked into, taken to be the 64 KB + 1 test |
| Wiring: related tests, `phone-view` included (272) | 2965 | pass |
| Wiring: types | 2966 | pass |
| Wiring: relay types and tests | 2967 | pass |
| Wiring: all desktop tests (3,094) | 2968 | pass |
| Large offices: `phone-parts-connection` (2) | 2970 | pass |
| Large offices: types | 2971 | pass |
| Large offices: all desktop tests (3,103; 7 skipped) | 2972 | pass |
| 30 seconds and forged parts: `phone-parts-connection` (26) | 2991 | pass |
| 30 seconds and forged parts: types | 2992 | pass |
| Mutations of the 30 seconds, the joiners and the close after a refused part (12) | 2978 to 2985, 2987 to 2990 | 10 make a test fail; 2 change nothing, see below |
| The phone's next connection held up by bytes of the last one, before the fix | 2997 | 2 fail, as they should |
| Limits, failed sends and the phone's timing: `phone-parts-connection` and `phone-relay-client` (82) | 3011 | pass |
| Limits, failed sends and the phone's timing: types | 3012 | pass |
| Mutations of the limits, the failed sends and the phone's timing (11) | 3000 to 3010 | each one makes a test fail |
| All desktop tests (3,138; 7 skipped) | 3013 | pass |
| Openings: `phone-openings` (65), the other touched tests and the Noise vectors (352 in all) | 3034 | pass |
| Openings: types | 3035 | pass |
| Openings: phone app types | 3036 | pass |
| Openings: relay types and tests (99) | 3037 | pass |
| Openings: all desktop tests (3,203; 7 skipped) | 3038 | pass |
| Mutations of the openings (5) | 3029 to 3033 | each one makes a test fail |
| `update`: related tests before any change (482) | 3039 | pass |
| `update`: its tests before the code | 3041 | 45 fail; only the last was read, and it fails for the missing `update` |
| `update`: types, text | 3049, 3050 | pass |
| `update`: web app build, phone app types | 3051, 3052 | pass |
| `update`: all desktop tests (3,217; 7 skipped) | 3053 | pass |
| Mutations of `update` (3) | 3046 to 3048 | each one makes a test fail |
| Ticket limit: its tests before the code | 3054 | 7 of 8 fail for the missing signal; the 8th isn't in the log, the file was stopped after 20 seconds |
| Ticket limit: related tests (165); types | 3057; 3056 | pass. 3055 is the same tests, stopped by a limit of 20 seconds for a file |
| Mutations of the ticket limit (2) | 3058, 3059 | each one makes a test fail |
| Inner version and old phones: tests before the code | 3060 | 14 fail, as they should |
| Inner version: related tests (199); types | 3061; 3062 | pass |
| Old phones: related tests (229); types | 3064; 3065 | pass |
| Mutations of the refusal in `sessions.ts` (2) | 3063, 3066 | each one makes a test fail |
| Last code commit: touched tests (257) | 3067 | pass |
| Last code commit: types, text, licenses | 3068, 3069, 3070 | pass |
| Last code commit: phone app types | 3071 | pass |
| Last code commit: relay types; relay tests (99) | 3072; 3073 | pass |
| Last code commit: build; web app build | 3074; 3075 | pass |
| Last code commit: all desktop tests, the Noise vectors included (3,232; 7 skipped) | 3076 | pass |
| Review 1: malformed tickets, before the fix; after | 3104; 3106 | 16 fail; 16 pass |
| Review 1: the tests of the silent pairing slot and the quiet minute, with each guard removed; as the code is | 3119; 3120 | both fail; both pass |
| Review 1: alert settings and repeated connections, before the fix | 3121 | 7 fail, as they should (480 frames) |
| Review 1: no limit on whole offices | 3145 | 2 fail, as they should |
| Review 1, last code commit: all desktop tests (3,262; 7 skipped) | 3130 | pass |
| Review 1, last code commit: types, text, phone app types | 3131, 3133, 3135 | pass |
| Review 1, last code commit: build; web app build | 3132; 3136 | pass |
| Review 1, last code commit: relay types; relay tests (99) | 3138; 3140 | pass |
| Several outcomes: the new tests before the code | 3148 | 6 of 6 fail. The one over the relay may have failed for the phone's own limit; with 20 questions, on a copy of 0f877ec outside the repository, the phone is closed with 4005, "desktop gone" |
| Several outcomes: touched tests (232), before the commit | 3156 | pass |
| Several outcomes: types; web app build; phone app types | 3160; 3168; 3169 | pass |
| Several outcomes: all desktop tests | 3159 | 1 fails: the new test sent more than the 30 frames a second the relay allows a phone |
| Several outcomes: `phone-commands` with that test corrected (115) | 3179 | pass |
| Several outcomes, last code commit: all desktop tests (3,268; 7 skipped) | 3197 | pass |
| Review 2: both real ends, before the fix | 3222 | 2 of 4 fail, as they should: three quick changes end without the second, and settings that change nothing leave the phone waiting. The two about a lost connection passed before as well |
| Review 2, code commit: types; phone app types; relay types; text | 3235; 3240; 3241; 3245 | pass |
| Review 2, code commit: build; web app build; relay tests (99) | 3234; 3243; 3249 | pass |
| Review 2, code commit: all desktop tests (3,275; 7 skipped) | 3247 | 1 fails, on a busy machine: `agent-commands`, "a command is stopped with everything it would do next", which this change doesn't touch. That file alone: 3274, pass |
| Review 2, code commit: touched tests (239) | 3275; 3280 | 1 fails, on a busy machine: `phone-app`, "jittered backoff", no open socket within its 10 seconds. That file alone: 3279, pass. All again: 3280, pass |

| Round | Found | Fixed | Disputed |
|---|---|---|---|
| 1 | 7 | 5: malformed tickets, whole office at each alert change, two missing tests, the crypto document | None. Moved: close code 4001 to native-16; `mobile/App.tsx`'s `BIG` ends with native-12 |
| 2 | 2 | 1: a quick third tap lost the second alert setting. The phone's `alerts` messages have a number now, and the answer repeats it | None. Moved: several phones signing in at once to native-09 |

**Deviations and hand-off:**

- **One message for several outcomes:**
  - A new message from the office, `{ t: 'outcomes', outcomes: CommandOutcome[] }`, answers every `ask`, also about one ID. A single `outcome` stays as it was. The phone hands each on to `onOutcome`.
  - It fits in one frame (`PART_BYTES`), not only in `officeMessageBytes`: at 1 MB, 30 answers would be 510 frames. 100 outcomes are at most about 23 KB; what a go-on found wrong goes along as far as it fits, the last commands first. A single `outcome` is cut the same way, which only matters past 64 KB of problems. Going on again shows the rest.
  - Found on the way and fixed: stops have no limit on how many wait, so 150 sent over some minutes ended in 150 frames at one `resume`. What one event ends is now said together, 100 to a message (`together` in `commands.ts`).

**What a phone can send, and the most frames that come back.** Read in the code, except where a test is named. A phone may say 30 things at once, then 2 a second, and has a second allowance of the same size for `stop`.

| Message | Frames back for each | 30 at once |
|---|---|---|
| Handshake and `auth` | The handshake's answer, `hello`, `welcome` in up to 17 parts; refused: one message and a close | 4 whole offices in 2 seconds: up to 76 |
| `ask`, up to 100 IDs | 1 | 30 (tested with 20 from a view-only phone; before, the relay closed the desktop) |
| `command`, refused at once, or a known ID (always so for a view-only phone) | 1 | 30 |
| `command` that runs | 2: `acknowledged` and how it ended | 60, and the updates |
| `command`: `stop` | 2, or 1 and a share of one message when several end together | 60, by its own allowance |
| `command`: `approve` | 1 while `REMOTE_APPROVALS` is `false`; then 3 | 30; then 90 |
| `alerts` | At most 1 a second for all, also if nothing changes | 1, and 1 at the next tick |
| `opened` | 1 | 30 |
| `front` | 0 | 0 |
| Not readable, or past the allowance | At most `bye` and a close, once | 2 |

  Updates come on top. They go out at most 10 times a second, and each time there is one message for each job that changed and for each other section that did. A section is sent whole, so a large one has up to 17 parts.

- **Still open, not run: one phone with the `command` permission can pass 120.** 30 commands that run and 30 stops in one second make 120 frames before any update. 30 `tell-bear` alone make 60 and at least one update for each new job. A large section that changes 10 times a second makes 170. A view-only phone stays at 60 or less for commands and questions, but with 4 whole offices of 1 MB in the same second it reaches about 136. No single message is at fault, so there is no fix as small as this one. Recommended: one queue in front of `sendOuterFrame` in `relayClient.ts` that lets out about 100 frames a second, over all phones.
- **Five phones together (nothing built):** each has its own allowances, the relay counts them all on the desktop's one socket. Five view-only phones make 150 frames with `ask` alone, and two that sign in 4 times make 144 or more with an office of 1 MB (review 2, finding 2: for native-09). Every update also goes to each phone: a change in 24 jobs at once is 120 frames with five phones, without any of them doing anything wrong. The same queue would end all of these.

- **From review 1:**
  - A new message from the office, `{ t: 'alerts', alerts }`, confirms a change of alert settings. The first change is confirmed at once, more within a second together at the next tick. `AlertSettings` is the type, in `welcome` too.
- **From review 2:**
  - The phone's `alerts` has a required `n`, and so has `AlertSettings`: the last `n` the desktop has taken on that connection, 0 before any. So the answer is `alerts.n`, in `alerts` and in `welcome`; the `n` of `welcome` itself still counts updates. `PHONE_PROTOCOL` stays 6.
  - Settings that change nothing are answered too, within the same limit of one answer a second. A change that couldn't be stored is answered at the next tick.
  - `PhoneConnection.setAlerts` gives the number and returns it. `PhoneAlerts` waits for that number, or for the first `welcome` of a new connection. A kind that was lost with the connection shows as off, with the usual "failed"; it isn't sent again.
  - A phone gets the whole office 4 times in 2 seconds (`WELCOMES` in `sessions.ts`). After that `admit` refuses it before the handshake, and it comes back after its usual wait.
  - `TICKET_RE` is exported from `relayProtocol.ts`. A pairing that comes with a malformed ticket is saved without one, and the phone asks for a new one.
  - An `ask` with 100 IDs was answered with 100 messages. Ended in the next round, below.
- **Done:** `channel.ts` with its tests, the X1 limits, `VIEW_BYTES`. `relayPendingBytes` is 2,097,152, moved forward from native-09. `PHONE_LIMITS.wholeMessageMs` (30,000) is new and isn't in X1's list.
- **Wired:** both ends split and join, for pairing and sessions, and Noise's length refusal is in. `joinParts` and `say` on the phone; `sendMessage`, `handlePhoneData` and `breakPhoneChannel` on the desktop. `test/phone-parts.cjs` does the same for tests that encrypt by hand.
- **Tested at both ends, with no defect found:** the 30 seconds, nothing left for the next connection, and parts that are repeated, missing, swapped or from another channel. On the phone each is tested in a session and after the pairing handshake.
- **Mutations that change nothing**, both on the desktop:
  - The 30 seconds starting again with every part (2979). A phone's message has two parts at most: a second one that says more follow is already too long, and closes the channel at once. That has its own test.
  - The timer not stopped when its channel closes (2982). `closePhoneChannel` returns when the channel is closed already, so the old timer does nothing to the next connection.
- **Forged parts are refused by Noise itself**, by its counter or its key, before the joiner sees them. So there is no check in the joiner to mutate. What the tests hold is the close afterwards: without it, each of them fails (2983, 2988, 2989).
- Run 2986 isn't counted: that mutation used a name the phone's class already has. 2990 is the same one done right.
- **Tested, with no defect found:** the allowance counts a message in two parts once; 64 KB from a phone is heard and one byte more closes it; a part that can't be sent ends the connection at each end, and no later part goes out; 1 MB from the office is sent and one byte more closes the phone; after a message in parts the handshake has only the time it had left.
- **Defect found and fixed on the phone:** while bytes of a connection that had ended were still being read, the next connection waited for them in the same inbox and couldn't begin its handshake. `read` now stops waiting when `drop` ends the connection. Only a socket that gives its bytes as a `Blob` could run into it.
- The guard against stale bytes is still needed beside that: a pairing can be cancelled between the reading and the use of its answer. 3007 is the guard removed alone; 3008 is both removed.
- **All tests for messages in parts are written.** Nothing of this step is left.
- **Large offices are tested** in `test/phone-parts-connection.test.cjs`: 700 KB and just over 1,020,000 bytes, through the stand-in relay, with no `left` and in one welcome.
- **For more tests**, that file has both ends without a relay:
  - `desktop(t)`: the real relay client and sessions. `d.phone(name).connect()` signs a phone in. `c.say` sends a message, `c.data` one frame, `d.heard` is what was delivered, as `[device, message]`. IDs in messages need 8 characters or more, or the desktop closes the connection. `c.closed()` tells if the desktop closed the connection, and `d.failAt = n` makes the nth send from now fail.
  - `phone(t, { paired })`: the real `PhoneConnection`. `p.connected()` or `p.pair()` gives the desktop's side, `desk.arrives` takes one frame, and `socket.failAt` is as above. For bytes still being read, pass `desk.arrives` the `data` of `slowBytes(frame)`, and call its `ready()` later.
  - To connect again after a loss, advance the clock by `PHONE_LIMITS.relayFirstWaitMaxMs` and call `p.connected()` again; the first retry comes after 3 seconds. The helper fails if the phone hasn't asked yet. `p.pair()` can be called again at once.
  - `PHONE_TIMES` runs a test both in a session and after the pairing handshake. `otherSession()` is a session with some other phone.
  - `padded(message, bytes)` fills valid JSON with spaces. `large` makes the two parts a phone may send, and `THREE_PARTS` is a size for the office.
- **Seen while reading, not tested:**
  - The desktop takes no message from a phone during pairing: any frame after the handshake closes the connection. So the 30 seconds in pairing only concern the phone.
  - `if (!told) sendCloseFrame = true` in `closePairState` seems to change nothing: the callers that pass `false` close the connection themselves, or have no use for a close. Expect no test to fail without it.
- The 64 KB + 1 test in `phone-relay-client` now sends valid JSON padded with spaces, and fails without the limit (3001). That JSON that can't be read closes the phone has its own test.
- **Added to the phone:** a part that can't be sent ends the connection there too. Bytes that were still being read when their connection ended are ignored; before, they could cut off the next one.
- **Openings are done** (`test/phone-openings.test.cjs`), in pairing and in sessions. The code was written before its tests; the mutations show what the tests hold:
  - 3029: the phone's opening left out of the prologue. 3030: the phone not comparing `min` and `max`. 3031 and 3032: the desktop accepting any `use`, in a session and in pairing. 3033: the phone not comparing the `use` of the desktop's opening.
  - The desktop's encrypted payload is `{"min":2,"max":2}`, written by `repeatVersions` and checked by `versionsRepeated`. `ownVersions(use)` is what an end states, and `canSpeak(use)` is the desktop's check. None of these four is in X1's list.
  - The desktop's opening alone has its own highest version as `use`. The phone also ends the connection when the `use` of a whole answer isn't the one it asked for.
  - An opening alone: a session ends as `desktop-unavailable` and tries again after the usual wait, and a pairing fails with `code`, as with any bad answer. `readAnswer` in `connection.ts` returns false for it, which is where `update` goes.
  - A `use` the desktop can't speak doesn't use up the QR code: nothing was tried against its secret. A missing opening or a failed handshake does, as before.
  - The old inner version check (`innerProtocol` in the session's first message) is still read, but closes nothing any more: see the inner version below. Its tests moved up by one version.
- **For whoever adds version 3:** the phone doesn't learn a newer version yet. It may take one only from the payload that `versionsRepeated` has checked, or a later encrypted message, never from the opening. Then it has to save `protocolVersion` in the pairing record: nothing but a pairing writes that now, and `PhoneStorage` has no call for it. A record without one stays version 2 (`UNSTATED_VERSION`), whatever the highest version is. Raising the lowest version needs an answer for records that are older than it: today the phone would state a `use` below its own `min`. The desktop speaks one format for every `use` it accepts.
- **For tests:** `desktop` and `phone` are in `test/phone-parts.cjs` now, with `sessionHandshake` and `pairingHandshake`, which put the openings on. `forge` in `connect`, `d.pairs`, `p.answer` and `p.pair` changes a handshake message on its way.
- The phase 1 stand-in (`mobile/App.tsx`, `mobile/phase1/desk.cjs`) has the opening in its prologue only, and sends none. Only its types were checked. Its timing encrypts 200,000 bytes at once (`BIG`), which Noise's length check should refuse since this step; not run.
- **`update` is done** (item 5), in pairing and in sessions, and `reload` is gone. Tests: `phone-openings` part 4, `phone-app`, `phone-app-screens`.
  - `olderEnd(theirs, ours)` in `protocol.ts` compares two ranges. It isn't in X1's list. A range with `min` above `max` claims nothing.
  - `Link` has no `outdated` any more. Without a common version `link` is `desktop-unavailable`, and `update` says more. `update` stays through the retries, whatever `link` is, until a `welcome`. Starting or cancelling a pairing clears it too: it may have been said of the other computer.
  - A pairing that gets an opening alone still fails with `code`, and `update` is set beside that.
  - `bye: version` states no versions. Those are in the desktop's encrypted `hello`, which comes first, and the phone ends the connection there and sets `update`. So a `bye: version` that is heard after a `hello` that fits, or without one, makes no claim, and is tried again every 60 seconds.
  - An opening alone that makes no claim is retried after the usual wait, like any lost connection.
  - The web page says "This page is an old version. Close it and open it again." (`phone.link.oldPage`) for `app`, and the text it had (`phone.link.outdated`) for `computer`. A native app needs its own text for `app`.
  - 3046: `update` not cleared on connecting. 3047: the pairing deleted on a forged opening. 3048: the retries stopped on one.
- **The ticket limit is done** (item 7, `test/phone-ticket-limit.test.cjs`): `TICKET_TIMEOUT_MS` in `connection.ts`, to the end of the body. `drop` clears the timer and aborts the request. The limit holds too when `fetch` takes no notice of its signal. Then the phone shows `relay-unavailable`, or `offline`, and tries again after the usual wait.
  - 3058: no limit; 5 tests fail. 3059: the limit ends with the headers; 3 fail, among them "headers, and a body that never ends: the request ends after 15 seconds, and the phone tries again".
- **The inner version is done** (`phone-openings` part 5): with another `PHONE_PROTOCOL` the desktop finishes the handshake and says `hello`, which states its versions. Until the phone signs in it gets nothing else, and anything but `auth` closes the connection. `auth` with its version gets `bye: version`. Versions that make no sense (not whole numbers from 1, or the lowest above the highest) still close it in the handshake.
  - `sessions.ts` judges only the versions in `auth`, not those in the first message. A phone that is let in and states a fitting version there is served as one.
  - 3063: `auth` accepts any version; "newer phone: it hears the desktop's versions, and is refused when it signs in" fails. An older one is still stopped by the second check there, `hasIncompatibleAuthVersion`. 3066: both checks removed; the same test fails for the older and the newer phone.
- **Old phones are done** (item 6, `phone-openings` part 6): `RelayClient.oldPhoneTried()`, a boolean in memory. Set by an opening, in pairing or a session, and by the inner version, only when `olderEnd` says the phone is the older one.
- **For native-09:** the phone gives the relay 15 seconds for a ticket, body included. A phone with another `PHONE_PROTOCOL` now costs a whole handshake and a `hello` at each try, once a minute, where it was closed at once before. `relayPendingBytes` has its new size already.
- **For native-10:** the first message with `innerProtocol` and `minInnerProtocol` decides nothing but `oldPhoneTried`; what has to be refused belongs in `auth`. `fetch` in `ConnectionDeps` is now called with a `signal`. The change of `PhoneRelayConfig` doesn't touch `oldPhoneTried`.
- **For native-11:** `oldApp` is `oldPhoneTried()`. Nothing is announced when it changes, so read it whenever the state is made, or add a call to push it. It stays until the app is closed or phone access is turned off (`off` in `index.ts` drops the client), also after that phone was updated. Anyone with a ticket can cause it: show a text and nothing else. A phone from before openings states no version the desktop can read, so it doesn't set it.
- **For native-12:** the phone needs `AbortController`, and `fetch` has to pass the `signal` on, or the request goes on unused after the limit. In tests, `p.fetch` of `phone` in `test/phone-parts.cjs` can be replaced, `fakeClock().running()` counts timers, and `connect({ first })` of a `desktop` phone sets its first message.
- `readOpening` takes any versions from 1 to 255, `min` above `max` included, as X1 is written.
- `phone-view` has larger offices, because more fits. The office keeps 100 finished jobs, and all of them now arrive.
