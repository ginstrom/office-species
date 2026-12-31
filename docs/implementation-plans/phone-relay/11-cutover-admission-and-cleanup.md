# relay-11: Public Admission Controls, Migration, Legacy Cleanup & Docs

- **Step ID:** `relay-11` (Stage 6 — **Release Cutover Gate**)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** Pilot beta-invite gating replaced with public admission controls and budget warnings, versioned desktop upgrade migration disabling legacy phone access, complete removal of NetBird/LAN/certificate modules and `@peculiar/*` dependencies, `out/phone` removed from Electron packaging (deployed via Cloudflare Pages), updated EN/JA docs & README, and Stage 6 cutover verification complete.

> **Changed on 31 December 2026:** native iOS and Android apps replace the hosted phone web page. What that stops, and what is done, is in [Where this step stands](#where-this-step-stands). It wins over the text below.

## Requirements & Context

Covers `R3` (public admission controls: per-IP registration rate limits, strict per-route caps, daily global registration circuit breaker), `R10` (50%/75%/90% budget warnings, reconnect-storm load test, kill switch, disclosure of infrastructure metadata), `R11` (versioned upgrade migration, legacy code & `@peculiar/*` deletion, ports 47820/47821 closed, `out/phone` unbundled from Electron, updated README/website/EN+JA guides + old cert/profile removal instructions without uninstalling user VPN), `R12` (macOS & Linux full verification, 1-version-old PWA compatibility, desktop usability during relay outage).

### Applicable Shared Constraints

- **`C-ORIGINS` (Separate origins without cross-origin cookies):** Deploy PWA (Cloudflare Pages, `phone.<domain>`) and relay (Worker, `relay.<domain>`) on separate origins with independent staging and production domains, secrets, and namespaces. Do not use cross-origin `HttpOnly` cookies. Validate the exact `Origin` header at the Worker; pass short-lived phone admission tickets via `Sec-WebSocket-Protocol` and desktop tickets via `Authorization` header.
- **`C-SAFETY` (Authority, grants & extra floors):** Phone access stays off until enabled. Desktop remains authority for every action and continues working independently during any relay outage. Start each session read-only until desktop authentication and a fresh snapshot complete. Keep extra floors disabled (`host.floor`). Never automatically resubmit an instruction whose confirmation was lost.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** `relay-10` (Stage 5 approvals & hosted-code security sign-off).
- **Prerequisites:** Production Cloudflare Pages (`phone.<domain>`) and Worker (`relay.<domain>`) domains/secrets provisioned separately from staging.

## Scope & Implementation Guidance

### Affected Paths
- **Update:** `relay/src/worker.ts`, `relay/src/installationDo.ts`, `relay/wrangler.toml`:
  - Replace pilot `X-Invite-Code` gate on `POST /v1/register` with per-IP registration rate limits, strict per-route concurrent socket & handshake caps, and a daily global new-registration circuit breaker (deferring interactive challenges/CAPTCHAs unless abuse appears).
  - Add 50%, 75%, and 90% daily quota utilization warning alerts/telemetry (throttling new registrations first; never auto-enabling paid billing).
  - Add a reconnect-storm load test script (`relay/test/load-reconnect.mjs`) simulating post-deployment reconnects.
- **Update:** `src/main/phone/devices.ts` & `src/main/phone/index.ts`:
  - Add versioned upgrade migration on startup: detect legacy v1 phone config (`chain` / legacy LAN devices), disable legacy phone access, stop old alerts, clear obsolete legacy credentials while preserving unrelated desktop settings, and surface a one-time explanation notice prompting fresh pairing.
  - Remove pilot invite code input from Settings UI.
- **Delete legacy modules & dependencies:**
  - Delete `src/main/phone/addresses.ts`, `src/main/phone/cert.ts`, `src/main/phone/setupPage.ts`, `src/main/phone/server.ts`, `src/shared/phone/trust.ts`, `src/shared/phone/trust-ios.ts`, `src/shared/phone/trust-android.ts`, and obsolete legacy tests (`test/phone-cert.test.cjs`, etc.).
  - Remove `@peculiar/asn1-schema`, `@peculiar/asn1-x509`, `@peculiar/x509` (and unused `reflect-metadata` if nothing else uses it) from `package.json` & `package-lock.json`.
  - Remove `port: 47820` and `setupPort: 47821` from `src/shared/phone/limits.ts`.
  - Remove `out/phone/**` from `electron-builder.yml` `files` and detach `npm run build:phone` from Electron's local bundle (deploy `build:phone` via Cloudflare Pages CI workflow instead).
- **Update documentation:**
  - Update `README.md`, `docs/phone.md`, `docs/phone-iphone.md`, `docs/phone-android.md`, and website copy:
    - Replace the “we host nothing” promise with clear disclosure of Cloudflare relay metadata visibility (IP addresses, connection timing, routing IDs, frame sizes) and E2E encryption.
    - Remove NetBird guidance, address ranking, certificate/trust profile installation, firewall port instructions, and obsolete screenshots.
    - Add clear instructions for removing old phone certificates, profiles, and bookmarks (explicitly noting: never uninstall a user's VPN).
    - Publish service status message and support/recovery instructions.
- **Create:** `test/phone-migration.test.cjs` — verifies v1 → v2 upgrade migration disables legacy phone access, clears old credentials, stops old alerts, and preserves unrelated settings.

- **Added after the reviews of relay-10 and the merge of `main` (`a4ec84a`):**
  - `tools/demo-phone.cjs` (run in CI) still clicks the old address step (`data-phone-address`, `data-phone-use`), and `tools/check-package.cjs` waits for a phone on a local port. Both go through the relay stand-in instead.
  - `tools/live-approval.cjs` needs a build with remote approvals on: say so where it's documented and when it's run.
  - `docs/phone.md` and the launch plan say that approvals from a phone are off in the relay version until the sign-off, although 0.1.x has them, and that 0.2.0 waits for the relay (user, 31 December 2026).
  - `relay/wrangler.toml`: a deploy without `--env` uses the production Worker's name with the staging origin. Make that impossible.
  - The Worker and the desktop have to be released together (envelope version `0x02`, relay-10b). Say so in the deploy instructions.
  - `REMOTE_APPROVALS` stays `false`. Nothing in this step deploys, signs off or changes GitHub or Cloudflare settings: the checks that need staging or real phones are recorded as open.

### Exclusions
- Never automatically uninstall or modify a user's NetBird/VPN client.
- Never silently reopen local listening ports on error or recovery.

### Interfaces

#### Modified — `X3` (Stage 6 Public Admission), `X7` (Remove Pilot Invite UI)
- `POST /v1/register` enforces per-IP rate limits, per-route caps, and daily global registration circuit breaker instead of `X-Invite-Code`.
- `PhoneState` / `phone:enable` no longer requires an invite code.

## Verification

- Automated:
  - `npm run typecheck`
  - `npm run check:locales`
  - `npm run check:licenses`
  - `npm run test:focused` (including `test/phone-migration.test.cjs`)
  - `cd relay && npm test && npm run typecheck`
  - `npm run build` and `npm run build:phone`
- **Stage 6 Exit Test:**
  - Verify ports 47820 and 47821 are never opened by the running desktop app (`lsof -i :47820 -i :47821`).
  - Verify no legacy setup path or `@peculiar/*` dependency remains.
  - Run `relay/test/load-reconnect.mjs` against staging; verify quotas, 50/75/90% warnings, and graceful degradation under reconnect storm.
  - Disconnect/block `relay.<domain>` and verify full desktop office usability continues uninterrupted.
  - Verify a one-version-old PWA client negotiates or prompts cleanly against the current desktop/relay.
  - Full checks pass on both macOS and Linux.

## Completion Criteria

- [ ] Public admission controls, circuit breaker, and 50/75/90% budget warnings active and load-tested. *Open: built and load-tested, also on staging (Worker as of `4209590`, run from the native apps' branch). Not in production.*
- [x] Versioned upgrade migration verified; legacy modules, ports 47820/47821, `out/phone` Electron bundling, and `@peculiar/*` deps removed. *Agreed deviation: there is no migration, because 0.2.0 starts afresh. The removals are done.*
- [ ] README, phone guides (EN/JA), and old-certificate removal instructions updated. *Waits for the native apps.*
- [ ] All macOS, Linux, and `relay/` checks pass. *Open: Linux was not run, nor the whole `test:focused` on this step's code.*
- [ ] Status and commit hash updated in `index.md`; evidence recorded below. *Status and evidence are there. The hash is left out until the final review.*

## Execution record

### Where this step stands

31 December 2026. Done for the relay and the desktop. This is newer than the lists of what is left further down.

**Ryan's decision:** native iOS and Android apps replace the hosted phone web page, so that a compromise of our hosting can't compromise a computer. The relay stays. 0.2.0 waits for the native apps. The Worker as of `4209590` runs on staging; nothing is in production.

**Done:**
- The Worker's admission controls: see [Worker half](#worker-half).
- The desktop goes through the relay only. The local server, its certificates, setup page and ports, the pairing code, the invite code and the `@peculiar/*` packages are gone. `out/phone` is no longer in the package.
- `demo-phone.cjs` runs over the stand-in relay (#2539).
- `check-package.cjs` passed on a packaged macOS app for Apple silicon (#2598, at `adba3ec`).
- The stand-in relay no longer has invite codes. No test or tool outside its own test used them.

**Stopped, because the hosted page is being replaced:**
- Deploying the page on Cloudflare Pages.
- The service worker rollback drill.
- The hosted docs and guides.
- The sign-off of the hosted code. It was never given, and still says PENDING.

**Waits for the native apps:**
- `docs/phone.md`, `docs/phone-iphone.md`, `docs/phone-android.md`, the README and the changelog. **They still describe the old phone access over your own network, which this branch has removed.** How to remove the old certificates and profiles goes in with them.
- `tools/live-approval.cjs`. It still uses the deleted pairing messages, so it now stops at once with a message (#2615, exit 1 as intended), before an engine starts or money is spent.
- Approvals from a phone. `REMOTE_APPROVALS` stays `false`. So the check of approvals from a phone in `docs/releasing.md` can't be done yet.
- The checks on real phones, and the check of an app one version old.

**Still open for the relay and the desktop:**
- The newer Worker on staging. Until then, 50 pairings and channel changes in a day can block a reset there.
- Linux: the tests, and `check-package.cjs` on the packages.
- The desktop with the real relay blocked.

### Final reviews and their fixes

A CRISP check and four security reviews of the whole branch at `4209590` found seven blocking problems. All are fixed:

| Problem | Fix |
| --- | --- |
| The phone gave up 15 s after showing the pairing code | `75cdc94`: about 2 minutes |
| An office update erased the name typed, and the phone to replace | `3408e2b` |
| A phone removed while access was off kept its place at the relay | `856e4ed`: owed revokes are kept and sent |
| A packaged app took its relay and page addresses from the environment | `e6078bd`, `e0f6ac2` |
| Full reset did nothing without the relay | `cd0957e`, `fd67071`, `eee0d31`: local first, the relay told later |
| A note from a phone was delivered after its permission was revoked | `d9b98fe` |
| The relay refused a reset after 50 other changes in a day | `b5da88e` |

Rechecks found two more: a big office with many unfinished jobs didn't load (`8b73253`), and an owed reset was forgotten when the app quit (`fd67071`).

Also fixed: views over one relay frame are shortened, and say so (`f765da1`, `2ba4e19`, `63f9a97`); only the desktop's encrypted `bye` deletes a phone's pairing (`fbb4d17`); a command goes only to the computer it was made for (`292c89f`); a pairing that fails late leaves no phone behind (`4a093a5`, `31e9ec1`); relay calls end after 15 s (`a982a29`); Turn off and Remove hold at once (`8ae69dc`); limits on a phone's messages and refused rows (`5811d7f`, `35e50ea`); notes and stops lost or uncertain on a hang-up (`8183885`, `950903c`, `7cd0109`).

**Accepted, not fixed:**
- What waits for the person can be over one frame by itself, for example about 16 approvals of 16 KB. Such a view doesn't load. Splitting messages comes with the native apps.
- A cancelled pairing code still opens the pairing socket for up to 2 minutes. Nobody can pair with it.
- After Turn off during Turn on, turning it on again can wait up to 15 s.
- A note can be lost but recorded as applied if the engine closes normally just before an HTTP hook's reply, or if the app fails after taking the note. Both are older than this plan.
- The phone's own ticket request has no deadline, and its storage checks only the device ID. Both are for the native client.
- An older phone against a newer desktop fails to decrypt, with no message to update.

### Worker half

Commits `fd95294` to `3f35410`. [relay/README.md](../../../relay/README.md) has every limit, the deploy steps and the kill switch.

**Built:**
- Anyone can register. There are no invite codes.
- A deploy without `--env` uses a name of its own, so it can't reach the production Worker.
- The stand-in decides by the same policy (`relay/src/admission.ts`).
- `npm run load:reconnect` drops every desktop and phone at once and checks their return, the caps, the warnings and the throttling.

**Limits set by vars in `relay/wrangler.toml`,** each per UTC day unless it says otherwise:

| Var | Default |
| --- | --- |
| `REGISTRATION_DAILY_LIMIT` | 200 for everyone |
| `REGISTRATION_HOURLY_LIMIT_PER_ADDRESS` | 5 an hour |
| `REGISTRATION_DAILY_LIMIT_PER_ADDRESS` | 20 |
| `REGISTRATION_DAILY_LIMIT_PER_IPV6_48` | 40 |
| `ROUTE_DAILY_FRAME_LIMIT` | 20,000 for a desktop and its phones |
| `PHONE_DAILY_FRAME_LIMIT` | 3,500 for each phone |
| `PAIRING_DAILY_FRAME_LIMIT` | 500 |
| `ROUTE_DAILY_RESET_LIMIT` | 50 |
| `DAILY_REQUEST_ALLOWANCE` | 100,000, for the warnings only |
| `DAILY_ROWS_WRITTEN_ALLOWANCE` | 100,000, for the warnings only |

`PAIRING_KILL_SWITCH` stops new registrations and pairing. `ALLOWED_PWA_ORIGIN` is the one web origin phones may connect from.

**Limits in code:** handshakes per minute and day, 6 sockets for each phone and for pairing, and 50 changes a day per route. Warnings are logged at 50, 75 and 90% of the day's allowance. Registration is cut to a quarter at 75% and closes at 90%.

**Two security reviews, and the fixes that followed them:**

| Fix | Commit |
| --- | --- |
| Handshakes and sockets are capped per channel, and the rows one route can write in a day are capped | `3f3a11a` |
| Rows written count toward the warnings and the throttle | `7b5f63f` |
| A desktop's token is extended while it's in use, and a registration is deleted a day after it expires | `fd333a8`, `23609f3` |
| Registrations are capped per IPv6 `/48` | `bdb6c02` |
| A route's frames are capped per day, and a closed socket forwards nothing after a sleep | `a215dd5` |
| A desktop's phones are closed when its socket goes | `16c3ec4` |
| Each phone's and pairing's frames are capped, so that one can't lock out the others | `ea69b99` |
| A reset voids tickets and requests made before it | `bf1e651` |
| The desktop hears of a phone that closed while the object slept | `207ee51` |
| A ticket request without a valid token gets the same answer, whatever exists | `ce1e9ac` |
| The README says that `bufferedAmount` is only an extra, and that the frame and socket caps limit memory | `3f35410` |

**Accepted limits:**
- **Requests can't be capped in code,** because a refused request counts too. On the Free plan, one address can use up the day's 100,000 requests and stop phones for everyone until 00:00 UTC. Cloudflare's rate-limiting rule slows that down but doesn't prevent it. **A paid Workers plan is recommended before launch:** it has no daily stop, but bills the extra use.
- The warnings are estimates from samples, only for this Worker, and only in its logs. Nobody is told.
- Anyone with a valid pairing invitation can use up that desktop's pairing for the day. Paired phones keep working.

**Checks at `3f35410`:** relay typecheck #2610, relay tests #2608, `load:reconnect` #2609, root typecheck #2606. The root phone tests failed there with one failure (#2607), in a late-frame test in `phone-relay-client.test.cjs`. `a0a9106` changes those tests to lose the desktop's connection as a network does. The runs on this step's last commit are in the worker's report.

### Desktop half

**Done: the invite code is gone** from Settings, the title bar's list, IPC and `register()`.
- Any 429 or 503 from `/v1/register` is the error `try-later`, whatever its code. Other failures are still `unavailable`.
- A 429 or 503 on `/v1/tickets` or the desktop's socket goes through the usual backoff, and waits at least the relay's `Retry-After` (in seconds, an hour at most).
- Tests start the stand-in without `inviteCodes`, which lets everyone register.
- Checks: typecheck #2318, check:locales #2319, affected tests #2320 (218 pass), `phone-app` in #2315 (that run's one failure was the title bar test, since changed to the new behavior and passing in #2320).

**Deviation, decided by the user:** no upgrade migration. 0.2.0 starts afresh, and since #86 the app doesn't read 0.1.x's files. An old-format phone file in the current data folder only has to leave phone access off, without a crash or a leak.

**Left, desktop half:**
- `out/phone` out of `electron-builder.yml` and `package-contents.test.cjs`, `build:phone` out of `build` and into CI as its own step.
- `demo-phone.cjs` and `live-approval.cjs` through the relay stand-in.
- **Run `check-package.cjs` on a packaged app** (macOS and Linux). It was changed but only parsed, not run.
- Docs still name the deleted files, tools and ports: `docs/phone.md`, `docs/phone-iphone.md`, `docs/architecture/phone.md` and the designs.

**Done since: the push stand-in** (`tools/phone-fixture/push.cjs`) and `phone-alerts.test.cjs` use the fixed certificate in `tools/phone-fixture/loopback-cert.cjs`, not `cert.ts`. Checks: `phone-alerts`, `phone-app-alerts` and `phone-fixture` tests #2329 (102 pass). No legacy module is deleted yet.

**Done since: the phone fixture** runs over the stand-in relay, and `phone-fixture.test.cjs` uses `PhoneConnection` as its phone. `serve.cjs` no longer loads `server.ts`, `cert.ts`, `addresses.ts` or `setupPage.ts`.
- Checks: the test three times, #2344, #2345 and #2347 (17 pass, 19 s each); typecheck #2350. The built `out/phone` paired and showed the office in a real Chromium window, #2343 (a scratch script, not in the repository).
- It prints `{"pairingUrl","until","appOrigin","relayOrigin","control","stop":{"pid","signal"}}`. Options: `--relay-port` (8787), `--app-port` (8788), `--control`, `--lang`, `--auto-pair`, `--push-to`. It always listens on 127.0.0.1.
- The built app looks for its relay at port 8787 when its page is on loopback, so a browser needs the default `--relay-port`. The fixture serves the app with its own `_headers`, with this relay in `connect-src`.
- **`--state` is gone too:** the stand-in keeps registrations in memory only, so a kept phone's route is unknown to the next run. To bring it back, the stand-in has to save them.
- Test assertions dropped: the refused addresses, `--vpn` and `--bind` (options gone); `--state` (above); that the app's port closes on `sleep` and `quit` (the relay's side stays up, so it checks that the desktop is off the relay). The checks of each raw message and update number are now that the phone never had to connect again, which is what it does about a bad one.

**`tools/demo-phone.cjs` is broken until it's converted** (`ci.yml` runs it). It has to:
- Start `serve.cjs` with `--app-port 0 --control 0 --lang --push-to`, without `--address` and `--port`, and leave the relay's port at 8787.
- Use `appOrigin` for `url`, and `pairingUrl` as it is for the camera's QR code. It is longer than the old one, so check that the fake camera still reads it.
- Call `invite` instead of `code`, and open its `pairingUrl`, not `#/pair/<code>`. The address then has no hash left, where it expected `#/`.
- Press Connect (`phone.pair.connect`) after a scan or an opened address, before the four digits.
- Expect no "last contact" during `silence`: a relay phone has no beat to miss, so it stays connected.
- Drop `ignore-certificate-errors` for the fixture's page. The push stand-in still has a certificate of its own.
- Its part with the real app still uses the old address and code steps.

**Done since: the LAN and certificate code is gone.** The four modules in `src/main/phone`, `trust*.ts`, both ports and `setupMs`, `tools/phone-ios/s1`, `tools/phone-android/s2`, both `forged-check.cjs`, `@peculiar/*`, `reflect-metadata` and their credits, and the certificate and address words in all 11 languages.
- The steps the phone still shows are in `src/phone/steps.ts`.
- `check-package.cjs` checks that the app opens no port others can reach, with phone access off and with an old settings file that says on. It no longer looks at the phone app's files.
- An old-format phone file leaves access off (`not-registered`). `devices.ts` drops every key but `push` and `relay` the first time it opens the sealed file, and `office.json` loses `address`, `port` and `own`. With access off in the old file, the sealed file isn't opened at start, so its old keys stay until something opens it.
- An old paired phone no longer stays in the list: see the old-format file below.
- Tests moved: the session and pairing rules are now `phone-sessions.test.cjs`. The limit on connections was proved over the local socket, and is now also proved over the relay in `phone-relay-client.test.cjs` (it fails without the check, #2362).
- Tests dropped, with what they tested: certificates, TLS, addresses, ports, the setup page, serving the app's files, HTTP Host and Origin, raw sockets and pings, the iPhone profile, and the S1 and S2 trial tools. The relay tests already cover a removed phone, the 64 KB limit and the goodbye on stop.
- Checks: typecheck #2367, check:locales #2360, check:licenses #2369, affected tests #2361 (311 pass) and #2368 (490 pass), build #2370.

**Notes for the rest:**
- `ci.yml` runs `demo-phone.cjs`, which needs `out/phone`: put the `build:phone` step before it when `build` stops making it.

**Done since: an old-format phone file starts afresh.** It has a `chain` key or a phone without a `channelId`, and no relay registration. Its phones and keys (push too) are removed the first time the sealed file is opened, and no copy is kept.
- With a relay registration, only phones without a channel and `chain` go. A current-format file isn't rewritten.
- With access off in the old settings, the sealed file isn't opened at start, so its contents stay until phone settings are opened.
- A file the system won't let be read now, or a keyring that locks between the check and the read, is `no-sealing`: nothing is set aside, and it's read once it can be. Before, both were set aside as damaged.
- An old file with only a push key and no phones looks the same as a current one, so it's left as it is.
- Fixed: `removeOfficeFile`, deleted by mistake in `fd0355b`, is back. Without it typecheck failed and "Full reset" answered `failed`.
- Checks: red #2377, typecheck #2383, affected tests #2389, check:locales #2391, check:licenses #2392, build #2393.

**Done since: the pairing code is gone.** That is `pair`, `pairing`, `paired` and `no: code` in the protocol, `newCode`/`tryCode`, `codeDigits`, `codeTries`, `onPairing` in `sessions.ts` (the relay client keeps its own), ten unused locale keys, `PhoneHost.files` and the NetBird test.
- `connect()` in `sessions.ts` requires an `authContext`. The P-256 signature is gone, and a sign-in without a version always gets `bye: version`.
- Tests get a paired phone from `test/phone-pairing.cjs` (invitation, candidate, confirm). The session tests sign with `computeHandshakeProof`.
- Tests dropped with what they tested: a code's digits, expiry, tries and replacement; the four digits made from the key and nonce; the wrong-code answer; the P-256 check of the key; `no: full` before the code is spent; and `front` while pairing. Invitations have their own tests for expiry, replacement and use.
- Tests kept in another form: a phone that goes away while it waits takes its request with it (now over the relay, in `phone-relay-client.test.cjs`); a sixth phone isn't let in; a key written another base64url way is now refused, not matched.
- `noCamera` says to allow the camera in EN and JA. The nine draft languages keep only their first sentence.
- Checks: typecheck #2414, sessions #2419, devices #2410, commands, app alerts and relay client in #2417 (its one failure was a syntax error in the sessions test, fixed in #2419), check:locales after the locale edits passed. The step's final runs on the committed head are in the worker's report.

**Left from the search:** `tools/live-approval.cjs` still sends `pair`; it's in the list of tools to convert above.

**Done since: phone files the system won't open.** When `secrets.json` or its key file has the wrong mode or owner, the state and the error are `unreadable`, with their own message (EN, JA) and "Full reset" offered.
- "Full reset" renames the file to `<name>.set-aside-<time>`, and no later reset deletes it. An unreadable key takes `secrets.json` with it. The relay isn't told, since its token can't be read.
- A locked keyring is still `no-sealing`: nothing is renamed, and the reset isn't offered for it. `phone.forget` still deletes the whole phone folder.
- Checks: red #2473 (4 failures), typecheck #2474, tests #2477 (100 pass).

**Done since: three small review fixes.**
- `phone-sessions.test.cjs` tests that a sign-in without a version gets `bye: version`. It fails without the check (#2493).
- `phone-relay-client.test.cjs` tests that nobody gets in once `relayClient.stop()` has begun: connecting, in either handshake, about to sign in, or with a ticket still on its way. No gap was found, so `relayClient.ts` is unchanged. The tests fail when the goodbye comes before the client counts as stopped (#2498), and when a late ticket is used (#2499).
- The comment above `createPhone({` names the relay, and `phone.pair.installTitle` and `phone.pair.install` are gone from all 11 languages.
- Checks before the commit: check:locales #2500, typecheck #2501, affected tests #2506 (147 pass).

**Left from this round of review fixes, not started:**
- `tools/live-approval.cjs`. It already has a free `--dry-run` with stand-in engines.

**Done since: a phone notices a desktop that vanished without closing.** With the page visible and 60 s of silence, `connection.ts` sends `opened` with the alert ID `still-there`. The desktop says any unknown ID back (`open`) and records nothing. No message at all within 10 s is a lost connection.
- `ask` wouldn't do: the desktop writes a row for an ID it doesn't know, and `front` has no answer.
- Nothing is sent while hidden. On return the phone already made a new connection at once, and still does.
- Cost: at most one check and one answer a minute, so 30 minutes of viewing a day is at most 30 of each, 60 relay messages per phone.
- `demo-phone.cjs`: a phone loses a silent computer after 70 s; a shorter `silence` leaves it connected.
- Checks: red #2464, green #2470, typecheck #2472.

**Done since: the first reconnect wait is spread** over 1-5 s on both ends (`relayFirstWaitMaxMs`), where it was always 1 s. The second is 1-5 s and the third 2-5 s; from the fourth on nothing changed. Checks: red #2467, green #2476.

**Done since: `noise.ts` is tested against published vectors** for both protocols the app uses, `IKpsk1` and `KK` with `25519_ChaChaPoly_BLAKE2b`, and matches byte for byte: both handshake messages, the handshake hash, and two transport messages each way.
- The vectors are cacophony's. Source, commit and licence: `test/fixtures/noise-vectors/README.md`. The test is `test/phone-noise-vectors.test.cjs`.
- No production change: the test loader gives `noise.ts` a libsodium whose random bytes are the vector's ephemeral keys.
- Also new: a handshake message with any one byte changed is refused.
- `IK` and `IKpsk2` are in `noise.ts` but the app doesn't use them, so they have no vectors here. The same source has them.
- Checks: new test #2508. The runs on the committed head are in the worker's report.

**Done since: two of four review findings.**
- `phone.forget()` always deletes the whole phone folder, so files that "Full reset" set aside go too. This replaces "no later reset deletes it" above: another "Full reset" still keeps them, the app's own reset doesn't. Checks: red #2550, green #2552.
- "Full reset" of files the system won't open asks its own question (`resetAskUnreadable`, EN and JA). Checks: red #2553, green #2555, check:locales #2556.

**Done since: the other two review findings.**
- `index.ts`: `phone:state` (phone settings opened, or the phone button pressed) opens the store and starts the relay when `unreadable` or `no-sealing` no longer holds. The answer doesn't wait for it, one runs at a time, and none with access off. Turning access off and on already did this, and now has a test. The retry asks the keychain only after `phone:state` itself found it open, never on a timer.
- Also there: `resume` sets the error when the store can't be opened on waking. Before, it said nothing, so nothing could be retried.
- `connection.ts`: when more than 15 s really passed at the end of the 10 s wait, the phone asks once more. A second silence is a lost connection.
- `connection.ts`: `receive` no longer waits for the view to be saved. One write runs at a time, only the latest view waits, and a forgotten or removed phone's is dropped. For a write already running, `PhoneStorage.keep` saves only for the phone still paired; its end no longer changes `storage` for a phone that is gone.
- Checks: `index.ts` red #2561, green #2568; `connection.ts` red #2579, green #2578; typecheck of `index.ts` #2564. The runs on the committed head are in the worker's report.

**Done since: nothing on its way brings the phone folder back after `phone.forget()`.** With the relay unreachable the reset stops early, so the phones stayed in memory and a push answered with 404 or 410 later wrote `secrets.json` and `alerts.json` again.
- Before the folder is deleted, whatever the reset returned, the device store and the alert outbox are closed (new `close()` on both): they drop what they hold and refuse every later read or write of their files. The old settings in memory go too, so a later quit can't write `office.json`.
- Also fixed: a phone's command still being checked wrote `commands.jsonl` again in the same way. The command gate is now closed there too, and the command isn't run.
- Phone access can be used again in the same run: the next use makes a new store, outbox and gate. Tested with a new pairing, whose phone and alerts are saved and which a late 410 for the old phone leaves alone.
- Checks before the commit: red #2613 (6 failures), green #2614 (99 pass). The runs on the committed head are in the worker's report.

**Done since: "Full reset" holds here at once, whatever the relay says.** Before, it stopped when the relay was offline or answered 429 or 500, and left every phone in.
- Sessions end (the phones are told they were removed), then phones, keys and files go, and only then is the relay told, for 10 s at most. `RelayClient.reset()` is gone: `index.ts` does the local part, and `postReset` in `relayClient.ts` tells the relay.
- A reset the relay hasn't had is kept in the sealed store beside the keys (`pendingResets`: origin, route, token). It is sent again a minute later, or when `Retry-After` says, and at the next start. An empty file `phone/reset-owed` makes that start open the keychain although access is off. It is dropped on success, 401 or 404.
- `PhoneState.reset` is `done` or `untold`, each with its text in Settings (EN, JA). `forget()` deletes the folder first, then tries once from memory.
- Checks: red #2688, green #2703. The runs on the committed head are in the worker's report.
