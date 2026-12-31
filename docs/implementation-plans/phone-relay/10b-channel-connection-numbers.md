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
