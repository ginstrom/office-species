# relay-11: Public Admission Controls, Migration, Legacy Cleanup & Docs

- **Step ID:** `relay-11` (Stage 6 — **Release Cutover Gate**)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** Pilot beta-invite gating replaced with public admission controls and budget warnings, versioned desktop upgrade migration disabling legacy phone access, complete removal of NetBird/LAN/certificate modules and `@peculiar/*` dependencies, `out/phone` removed from Electron packaging (deployed via Cloudflare Pages), updated EN/JA docs & README, and Stage 6 cutover verification complete.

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

- [ ] Public admission controls, circuit breaker, and 50/75/90% budget warnings active and load-tested.
- [ ] Versioned upgrade migration verified; legacy modules, ports 47820/47821, `out/phone` Electron bundling, and `@peculiar/*` deps removed.
- [ ] README, phone guides (EN/JA), and old-certificate removal instructions updated.
- [ ] All macOS, Linux, and `relay/` checks pass.
- [ ] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record

### Desktop half (in progress)

**Done: the invite code is gone** from Settings, the title bar's list, IPC and `register()`.
- Any 429 or 503 from `/v1/register` is the error `try-later`, whatever its code. Other failures are still `unavailable`.
- A 429 or 503 on `/v1/tickets` or the desktop's socket goes through the usual backoff, and waits at least the relay's `Retry-After` (in seconds, an hour at most).
- Tests start the stand-in without `inviteCodes`, which lets everyone register.
- Checks: typecheck #2318, check:locales #2319, affected tests #2320 (218 pass), `phone-app` in #2315 (that run's one failure was the title bar test, since changed to the new behavior and passing in #2320).

**Deviation, decided by the user:** no upgrade migration. 0.2.0 starts afresh, and since #86 the app doesn't read 0.1.x's files. An old-format phone file in the current data folder only has to leave phone access off, without a crash or a leak.

**Left, desktop half:**
- The test for that old-format file. By reading, not yet tested: `start()` turns access off with `not-registered` when `keys.relay` is missing, but `keys.chain` (old certificate keys) stays in the sealed file.
- Delete `addresses.ts`, `cert.ts`, `setupPage.ts`, `server.ts`, `src/shared/phone/trust*.ts`, `PhoneKeys.chain`, `newCode`/`tryCode` if nothing else uses them, both ports and `setupMs`, and the old locale keys.
- `trust*.ts` also hold the steps `src/phone` shows (`alerts.ts`, `platform/*`, `screens/Settings.tsx`): keep the steps that aren't about certificates.
- `cert.ts` is also used by `tools/phone-fixture/push.cjs` (which `phone-alerts` and `phone-app-alerts` tests need), `tools/phone-ios`, `tools/phone-android`, and the tests of S1, S2, the platforms and the alerts.
- The first part of `phone-server.test.cjs` (up to line 475) tests sessions and pairing, not the server: keep what the relay path still has.
- `@peculiar/*` and `reflect-metadata`: `package.json`, the lock file, `BUNDLED` in `electron.vite.config.ts`, `credits.ts`, `CreditsPage.tsx`, `phone-credits.test.cjs`.
- `out/phone` out of `electron-builder.yml` and `package-contents.test.cjs`, `build:phone` out of `build` and into CI as its own step.
- `demo-phone.cjs`, `check-package.cjs` and `live-approval.cjs` through the relay stand-in, and a test that no local port is opened.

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

**Notes for deleting the rest** (from reading; nothing below is done or tested):
- `phone-server.test.cjs` up to line 475 drives `sessions.ts` without a server: move it to a file of its own. It signs in without an `authContext` (the old way); the relay always gives one, so the refused-signature and nonce tests need that way too.
- `newCode`/`tryCode` are still used by the `pair` message in `sessions.ts` and `protocol.ts`, and by many tests (36 lines in `phone-devices.test.cjs` alone). The IPC call `phone:newCode` isn't one of them: it makes a relay invitation, and stays.
- Steps to keep, by what `src/phone` returns: `ios.home`, `ios.open`, `ios.scan`, `ios.alerts`, `ios.alertsOff`, `ios.removeApp`, and `android.open`, `android.app`, `android.shortcut`, `android.alerts`, `android.alertsOff`, `android.removeApp`. The certificate ones are `download`, `install`, `trust`, `warning` and `removeTrust`. `App.tsx` also shows `native.phone.setup.title`, so that key stays; `setup.download`, `setup.fingerprint` and `setup.other` go, in all 11 languages.
- Tests that go with `cert.ts`: `phone-cert`, `phone-ios-s1`, `phone-android-s2`, and the certificate parts of `phone-ios-platform`, `phone-android-platform`, `phone-protocol` and `phone-text`. The tools `phone-ios/s1`, `phone-android/s2` and both `forged-check.cjs` exist only for the certificates.
- `check-package.cjs` loads `addresses.ts` and connects to a local port, and `packages.yml` and `release.cjs` run it. It breaks when `addresses.ts` goes, so change it in the same commit.
- Drop `keys.chain` where `devices.ts` reads the file, and only once `server.ts` is gone, because that still keeps its certificate there.
- `ci.yml` runs `demo-phone.cjs`, which needs `out/phone`: put the `build:phone` step before it when `build` stops making it.
