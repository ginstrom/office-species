# relay-10b: Connection numbers on relay channels

- **Step ID:** `relay-10b` · **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Depends on:** `relay-10`. Must land before `relay-11`, while nothing is deployed to production.

## Problem

Relay frames between the Worker and the desktop name a channel, not a connection. After a reconnect, a late `close` or `data` for the old socket is applied to the new one. `2e5293a` makes the phone retry once at once, but a second late frame still costs a backoff (see the execution record of step 05).

## Outcome

- Each phone or pairing socket on a channel has a connection number, carried in the `X2` outer envelope in both directions.
- The Worker, `relay/local/standin.mjs` and the desktop drop `close` and `data` frames whose number isn't the channel's current one.
- The number is opaque routing data outside the Noise channel (`C-E2E`). It weakens no replay, revocation or isolation check: a relay that lies about it can only drop frames, which it can already do.
- Liveness and hibernation behave as before: no new storage write per frame, no timers (`C-HIBERNATION`). The number survives Durable Object hibernation.
- No secrets or payloads in logs (`C-LOGGING`).

## Also in this step

- Test that the immediate retry is re-armed after `welcome`: run the late-close sequence twice on one phone (`src/phone/connection.ts`; deleting `retriedAtOnce = false` must fail it).
- The phone's one-shot cached admission ticket is cleared only on a copy of the stored record, so it's reused until it expires. Clear it in storage, with a test.

## Verification

`npm run typecheck`, `node --test test/phone-relay-client.test.cjs test/phone-relay-crypto.test.cjs test/phone-app.test.cjs`, `cd relay && npm run typecheck && npm test`, then `npm run test:focused` and `npm run build`.

## Execution record

Implemented in one commit; every check below ran on it.

| Check | Run | Result |
|---|---|---|
| `npm run typecheck` | #2267 | pass |
| `node --test` on phone-relay-client, phone-relay-crypto, phone-app | #2265 | pass |
| `node --test` on phone-app-screens, phone-app-alerts, phone-wiring, phone-commands (fake storages changed) | #2266 | pass |
| `cd relay && npm run typecheck` | #2269 | pass |
| `cd relay && npm test` | #2270 | pass |
| `npm run build` | #2268 | pass |
| `npm run test:focused` | open | left to the coordinator |

**Seen failing.** The root tests failed before the change (#2253, 8 failures), except the old-`Link` and re-arm tests. Those two and the Worker tests were checked by mutation: closing by channel instead of connection (#2260), deleting `retriedAtOnce = false` (#2261), accepting a superseded socket's frames (#2262), accepting any number (#2263), and keeping the oldest socket on wake (#2264) each fail.

**What was built**
- Envelope version `0x02`: a 6-byte `connection` after `channelId`, required on every frame.
- The relay numbers a socket `max(Date.now(), last + 1)` when it accepts it, in the existing socket attachment. There is no storage write and no timer. On wake, `last` comes back from the attachments and the newest socket of each channel wins.
- The relay ignores a socket that is no longer its channel's current one. Before, a superseded socket's frames were forwarded and its faults announced a `close` for the new connection.
- On the desktop, a phone channel and the pairing slot keep their number. A pending pairing keeps its own across the ticket mint, so its credentials can't reach a later pairing connection.
- `storage.spendTicket(deviceId)` clears the admission ticket in one transaction before it is used. The phone also remembers the tickets it has used, for when storage refuses.

**Deviations.** `relay/feasibility/desktop-sim.mjs`, the test peers and the malicious proxy speak `0x02` as well. A frame the stand-in relay holds for `reorder-pair` now keeps the number it was sent with.

**For `relay-11`**
- Deploy the Worker and the desktop together. An old and a new one reject each other's frames, and the desktop then reconnects about every second while a phone is attached. The phone's wire format is unchanged.
- The Worker logs `frame_dropped` with reason `connection_replaced` for a frame dropped by its number.

### After review

| Finding | Outcome | Runs |
|---|---|---|
| A used admission ticket came back when storage refused writes but not reads | Fixed: `PhoneConnection` remembers used tickets and skips them after a load. Tested with storage that refuses only the write | failing #2293, passing #2296 |
| The `cutOff` comment said the relay addresses phones by channel | Fixed | |
| "tampered ciphertext frame" test was unreliable (#2271) | Test only. The phone says `front` right after its welcome, and the fault sometimes hit that frame, which the test's own desktop didn't handle. Setting the fault at that moment fails every time, before `fdd18de` too. The test now waits for `front` and covers both directions. The real desktop client drops the session cleanly (`phone-relay-client`, `phone-commands`) | #2296, #2300 |
| "jittered backoff" test was unreliable (#2288 to #2290) | Test only. It ran the handshake timer out before the socket had opened, which is rightly `relay-unavailable`. A relay that answers 60 ms late fails the old test every time. The test now waits for the socket | #2296 |
| `test/phone-fixture.test.cjs` took 148 s (#2281) | Each of its fixture processes compiled 120 TypeScript modules again. `test/load-ts.cjs` can keep compiled files in the folder `LOAD_TS_CACHE`, and only this test sets it. 33 s at a similar load, with every assertion kept | #2295 |

#2296 is `phone-app` 25 times in a row. Also run: `npm run typecheck` (#2299), the other phone tests (#2300) and `cd relay && npm test` (#2301), all passing. `npm run test:focused` is still left to the coordinator.
