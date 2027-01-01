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
| On staging | open | the maintainer deploys |

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**

- **Done:** items 1, 2, 3 and 5, and `channel.ts` in `relay-ci.yml`. `relay/test/way-in.ts` is one list of 24 ways in, each with 6 kinds of `Origin` and `Cookie`. The Worker and the stand-in are both asked all of it.
- Mutations, in run order for both: signature, role, route, channel for the role, channel known and not revoked, expiry, epoch.
- The stand-in judged the epoch before role and route, the Worker after. The stand-in now does as the Worker.
- The desktop's own way in still refuses `Origin` and `Cookie`. Registering, revoking and resetting still refuse `Cookie`. No phone uses those.
- Without CORS, a web page in a browser can't renew a ticket: the old phone page, the page of `npm run dev:local` and `tools/phone-fixture`. Their tests run in Node and don't show it.
- Root tests and `tools/phone-fixture/serve.cjs` still pass `allowedPwaOrigin` to the stand-in, which ignores it. native-10 can remove that.
- **Open, item 4:** `DESKTOP_MAX_FRAMES_PER_SEC` is still 120, in `installationDo.ts` and `standin.mjs`, and no test covers it. The README still says 256 KiB and 120 a second.
- **Open, items 6 and 7:** neither script exists yet, so there are no numbers.
- **Open, pacing on the desktop. Design, not built:** one queue for the whole socket in `sendOuterFrame` of `relayClient.ts`, first in, first out, after encryption. So no order changes and no parts mix. At most 32 frames in each 200 ms: that is at most 192 in any second, and 224 if the network squeezes 1.2 seconds into one. One 1 MiB view is 17 frames and never waits. 144 frames take about 0.8 seconds.
  - Each waiting frame keeps the socket it was meant for, and is dropped if that isn't the current one.
  - `buffered()` and the check against `BUFFER_LIMIT` have to add the bytes that wait. 144 full frames are 9.4 MB, over the 8 MiB limit, so that burst may drop a phone with or without pacing. Decide on that limit too.
  - Before the desktop closes its socket itself, it sends what waits, or a `bye` is lost.
