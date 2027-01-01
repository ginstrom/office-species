# native-09: let native apps through the relay

**Time box.** 90 min

Remove the relay's rules that protected a web page and would block a native app, and fit its limits to split messages.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-HOSTILE-RELAY`, `C-SECRETS`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-08

## What to do

1. Remove the Origin rule for phones and for tickets, the CORS answers, `ALLOWED_PWA_ORIGIN` and `fromOrigin`. React Native sends an Origin by itself, and any native client can claim one. The ticket decides.
2. Stop refusing a phone's request because it has a `Cookie`, and never read or log one. React Native keeps cookies by itself, and Cloudflare can set some. The app can't prevent that for a WebSocket.
3. Keep every ticket check: signature, role, route, channel, expiry and epoch. Nothing on a phone's way in may read Origin or Cookie as proof of anything.
4. Raise `relayPendingBytes` to 2 MiB and `DESKTOP_MAX_FRAMES_PER_SEC` to 240. A 1 MiB view is 17 frames, and five phones can come back in the same second. Frames are now a quarter of their old size, so the relay carries fewer bytes a second than before.
5. Do the same in `relay/local/standin.mjs`. Both must decide alike.
6. Measure on staging, with a small script in `relay/test/`: does `bufferedAmount` exist, and is a socket dropped when its client never answers Close? Record both in `relay/README.md`.
7. Count what one phone uses: a script that opens the app 50 times a day against a 700 KB office, with 200 updates. Compare with 3,500 frames a day for each phone.

## Files

- **Change or add:** `relay/src/*`, `relay/local/standin.mjs`, `relay/test/*`, `relay/wrangler.toml`, `relay/README.md`, `src/shared/phone/limits.ts`, `.github/workflows/relay-ci.yml` (add `channel.ts` to its paths)
- **Leave alone:** the admission limits, apart from the two above. Production

## Checks

- `cd relay && npm run typecheck && npm test`: a phone connects with no Origin, with a strange one and with a cookie. A bad, expired, reused-role or other-route ticket is still refused, also with the old page's Origin.
- `npm run load:reconnect`: passes against the stand-in.
- **On staging** (the maintainer has agreed), `npx wrangler deploy --env staging`, then `npm run load:reconnect -- --origin https://relay-staging.officespecies.com`: passes. It can run about once an hour.

## Done when

- The relay and the stand-in give the same answers in the shared tests.
- Steps 6 and 7 have numbers, not guesses.

## Execution record

| Check | Run ID | Result |
|---|---|---|
| `way-in` tests before the change | 3158 | the Worker's fails |
| Relay `npm run typecheck`, `npm test`, after items 1 to 3 and 5 | 3165, 3166 | pass |
| Each ticket check removed, Worker | 3176, 3178, 3181, 3183 to 3186 | `way-in.test.ts` fails each time |
| Each ticket check removed, stand-in | 3187 to 3190, 3192, 3194, 3196 | `way-in.test.mjs` fails each time |
| Frame limit, before: Worker, stand-in | 3217, 3218 | both fail |
| Pacing tests before the change | 3227 | 4 of 9 fail |
| No pacing | 3252 | 3 pacing tests fail |
| No limit for each phone; only the queue counted | 3254, 3255 | 2 fail; 1 fails |
| `BUFFER_LIMIT` at 8 MiB | 3269 | 1 fails |
| No clean-up when the socket ends; when a phone closes | 3272, 3260 | 1 fails each |
| `bye` dropped; nothing sent at stop; revoke doesn't wait | 3261, 3262, 3266 | 3, 2 and 1 fail |
| `measure:sockets` and `measure:day`, stand-in | 3263, 3273 | pass |
| Root types; relay types, `npm test`, `load:reconnect` | 3276; 3281, 3282, 3283 | pass |
| All desktop tests | 3284 | pass |
| Deploy to staging, relay of 40b3746 | 3310 | version `9d9dc4b0-b536-474e-be16-603a15dc6712`; the one before, for a rollback, is `60ede9fd-1e6c-4160-92b6-4f7a9baf19c6` |
| `measure:sockets -- --wait 300`, staging | 3313 | pass, 301 s |
| `load:reconnect`, staging | 3532 | pass: 15 of 15 clients back in 5.1 s, no refusals, all caps held |
| Full reset sent at once, as before the fix | 3395 | fails: 330 frames in a second |
| Full reset: relay told before the goodbyes; quit and sleep don't end them; turning off cuts them short | 3396, 3397, 3398 | 4, 2 and 4 fail |
| Full reset: no look at whether the relay is gone; closes whatever socket is there | 3399, 3401 | 1 fails each |
| After review round 1: root types; phone relay and wiring tests; all desktop tests | 3403, 3426, 3402 | pass |
| Quit and sleep during a full reset or a removal, before the fix | 3443 | 4 fail: the socket is terminated |
| Only the queue counted at stop; sent frames not trimmed first | 3447, 3446 | 5 fail; 1 fails |
| After review round 2: root types; phone relay and wiring tests | 3451, 3449 | pass |
| After review round 2: all desktop tests, with app builds running | 3448 | 1 of 3290 fails: in `phone-fixture.test.cjs`, a push didn't come within 10 s. Nothing stops the relay client before that |
| `phone-fixture.test.cjs` alone | 3457 | pass |

| Round | Found | Fixed | Disputed |
|---|---|---|---|
| 1 | 2, neither blocking: a revocation could overtake the removed phone's `bye`; a full reset could pass 240 frames a second, so that no phone heard `removed` | both | none |
| 2 | 1, not blocking: quitting or sleeping during a full reset or a removal lost the goodbyes that only the socket still had | yes. A socket whose close is never answered is ended by `ws` after 30 s, and `stop()` doesn't wait for it | none |

**Deviations and hand-off:**

- **Done:** items 1, 2, 3 and 5, and `channel.ts` in `relay-ci.yml`. `relay/test/way-in.ts` is one list of 24 ways in, each with 6 kinds of `Origin` and `Cookie`. The Worker and the stand-in are both asked all of it.
- Mutations, in run order for both: signature, role, route, channel for the role, channel known and not revoked, expiry, epoch.
- The stand-in judged the epoch before role and route, the Worker after. The stand-in now does as the Worker.
- The desktop's own way in still refuses `Origin` and `Cookie`. Registering, revoking and resetting still refuse `Cookie`. No phone uses those.
- Without CORS, a web page in a browser can't renew a ticket: the old phone page, the page of `npm run dev:local` and `tools/phone-fixture`. Their tests run in Node and don't show it.
- Root tests and `tools/phone-fixture/serve.cjs` still pass `allowedPwaOrigin` to the stand-in, which ignores it. native-10 can remove that.
- **Item 4:** 240 in the Worker and the stand-in. `relay/test/frame-rate.ts` is asked of both: 240 and 241 from the desktop, 30 and 31 from a phone.
- **Pacing:** `relayClient.ts` has one queue for the whole socket, after encryption: 32 frames in 200 ms. Heartbeats don't wait, and the relay doesn't count them.
  - A closed connection's waiting frames are dropped. After a `bye` they are sent, because Noise can't read the `bye` without what came before it.
  - At sleep, quit or off, all that waits is sent at once, the phones with the least first. The socket then closes normally instead of being cut, so that it can finish sending.
  - At a full reset, what waits leaves at the pace, for up to 5 s. The most that five phones may have waiting is two offices each, which takes under 2 s. The reset holds here at once. The person waits 1 s at most for the goodbyes, and can then turn phone access on again. The relay is told of the reset after the goodbyes. Quit and sleep send the rest at once, and a reset not told yet is told at the next start.
  - **Not covered:** on a network that needs more than 5 s for what waits, the relay's reset can still overtake a `bye: removed`. A phone with more than its limit waiting is closed without one, as before.
  - The relay hears of a removed phone only when what waited at that moment is gone. Otherwise it could cut the phone off before its `bye: removed`.
- **Limits:** 2.5 MiB for each phone (`CHANNEL_LIMIT`), counting the queue and what the socket still holds. 16 MiB for the whole socket (`BUFFER_LIMIT`). `Link.buffered()` now answers for its own phone.
- Changed tests: the slow phone in `phone-relay-client.test.cjs` needs 17 MiB instead of 9 for the new `BUFFER_LIMIT`. Two tests let 200 ms pass between phones, because their clock stands still.
- **Item 6:** `npm run measure:sockets`. Stand-in: `bufferedAmount` works, and a client that never answers Close is dropped after 30 s. Staging: `bufferedAmount` does nothing. A phone that read nothing was sent 48.0 MB and stayed connected, and one that read got all of it. A client that never answers Close was still connected after 300 s, as was a silent one that got no Close. The one that answers was closed with 4003.
  - So `relayPendingBytes` protects nothing in production. What limits a phone that doesn't read is the desktop's own limits, the frame rates and the 3,500 frames a day. Where Cloudflare keeps the unread bytes wasn't measured.
- **Item 7:** `npm run measure:day`: 1,050 frames and 36.65 MB a day, 30% of 3,500.
- **Before this desktop is released, deploy the production relay.** Production accepts 120 frames a second, and the desktop sends up to 192.
- **Left for whoever owns `sessions.ts`:** its own `BUFFER_LIMIT` of 8 MiB can't be reached through the relay any more.
