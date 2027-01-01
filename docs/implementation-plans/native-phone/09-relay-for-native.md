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

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
