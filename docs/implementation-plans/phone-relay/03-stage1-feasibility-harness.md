# relay-03: Hosted Test PWA & Stage 1 Real-Device Feasibility Gate

- **Step ID:** `relay-03` (Stage 1c — **Stage 1 Gate**)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.officespecies.com`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.officespecies.com`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** A minimal hosted feasibility test PWA deployed to Cloudflare Pages staging (`phone-staging.officespecies.com`) talking to the staging Worker (`relay-staging.officespecies.com`) with synthetic desktop traffic, plus a local Node stand-in relay (`relay/local/standin.mjs`) + one-command emulator dev launcher (`relay/local/dev-local.mjs`) for automated & simulator/emulator testing (Phases 1–2), followed by recorded real-device evidence on physical iPhone & Android over cellular, hibernation wake, Worker-deploy reconnect, `Sec-WebSocket-Protocol` access-log audit, and 24-hour idle cost (Phase 4).

## Requirements & Context

Covers `R2` (hibernation & reconnect), `R3` (separate origins, `Sec-WebSocket-Protocol` upgrade), `R10` (24-hour idle cost & access-log audit), and the **Stage 1 exit gate** in `phone-relay.md`.

### Applicable Shared Constraints

- **`C-HIBERNATION` (Hibernation-safe liveness & cost budget):** Use Cloudflare WebSocket Hibernation API with `setWebSocketAutoResponse` ping/pong (handled at the edge without waking the Durable Object). Remove the 15-second `beat`/`front` loop; send `front` only on actual visibility transitions. Avoid periodic DO timers and per-frame storage. Target ≤500 inbound frames/day/installation on Workers Free.
- **`C-ORIGINS` (Separate origins without cross-origin cookies):** Deploy PWA (Cloudflare Pages, `phone.<domain>`) and relay (Worker, `relay.<domain>`) on separate origins with independent staging and production domains, secrets, and namespaces. Do not use cross-origin `HttpOnly` cookies. Validate the exact `Origin` header at the Worker; pass short-lived phone admission tickets via `Sec-WebSocket-Protocol` and desktop tickets via `Authorization` header.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-GATES` (Stage gates & security sign-off):** Do not advance past Stage 1 until real-device cellular, hibernation wake, access-log check, and 24-hour idle cost are recorded. Keep approvals disabled until Stage 5 hosted-code deployment controls receive explicit sign-off.

## Dependencies & Prerequisites

- **Depends on:** `relay-01` (Noise wrapper & wire envelope), `relay-02` (`relay/` Worker & DO).
- **Prerequisites:** Local stand-in & emulator tooling (`office-species-ios` Xcode Simulator, `office-species-android` Android Emulator) for Phases 1–2; Cloudflare account with staging subdomains (`phone-staging.officespecies.com` on Pages, `relay-staging.officespecies.com` on Workers) and physical iPhone (iOS Safari) + Android (Chrome) on cellular networks for Phase 4.

## Scope & Implementation Guidance

### Affected Paths
- **Create:** `relay/feasibility/desktop-sim.mjs` — Node script acting as a synthetic desktop client: registers with staging/local relay via beta invite, mints pairing/phone tickets, prints QR URL, completes Noise handshake, and exchanges periodic synthetic encrypted frames on demand.
- **Create:** `relay/feasibility/pwa/` — minimal static test page + `_headers` (strict CSP, `Referrer-Policy: no-referrer`, no third-party scripts) deployed to Cloudflare Pages staging (`phone-staging.officespecies.com`) or served locally via `dev-local.mjs`. Strips URL fragment on load, connects via `Sec-WebSocket-Protocol`, completes Noise handshake, sends edge `ping` and verifies `pong`, displays latency/reconnect status.
- **Create:** `relay/local/standin.mjs` — lightweight Node HTTP + WebSocket local stand-in relay implementing `X2` & `X3` with deterministic fault injection (`none`, `drop-next`, `duplicate-next`, `tamper-next`, `reorder-pair`) and `forceClose` for automated tests and emulator/Stage 2–5 local verification.
- **Create:** `relay/local/dev-local.mjs` — one-command local emulator dev launcher (`cd relay && npm run dev:local`) building/serving the PWA with `_headers` CSP, starting `standin.mjs` + `desktop-sim.mjs`, and printing ready-to-run `xcrun simctl openurl` (`office-species-ios`) and `adb reverse` / `adb shell am start` (`office-species-android`) commands (also supporting `--pwa-dir` for Stage 2+).
- **Create:** `relay/test/standin.test.mjs` — automated integration tests covering full `X3` lifecycle, Noise `IKpsk1`/`KK` over `standin.mjs`, fault injection, and `dev-local.mjs` static serving.
- **Create:** `docs/implementation-plans/phone-relay/stage1-feasibility-report.md` — structured log template capturing all Stage 1 exit-test measurements.

### Exclusions
- Do not modify the production Electron app or `src/phone/` UI in this step.
- Do not enable paid Workers billing during feasibility.

### Interfaces

#### Consumed — `X1` — Noise & QR Invitation Contract (`src/shared/phone/relayProtocol.ts`)
- **Library & Handshake:** Selected in `relay-01` security review (established Noise implementation running in both Electron Node 20 and browser, e.g., over `libsodium-wrappers`). No custom cipher or handshake.
- **QR URL format:** `https://phone.<domain>/#v=<protocolVersion>&r=<routeId>&t=<pairingTicket>&k=<desktopPubKeyB64u>&s=<pairingSecretB64u>&l=<lang>`
  - Entire payload lives in the URL fragment (`#...`), never in path or query string.
  - `s` (independent ≥256-bit high-entropy pairing secret) is NEVER sent to the Worker.
  - PWA strips the fragment immediately via `history.replaceState` before network activity.
- **Verification code:** Short code derived deterministically from the authenticated Noise handshake transcript binding both static public keys, protocol version, role, and pairing secret.
- **Key storage note:** Standard Noise X25519 keys in JS/WASM are stored as extractable bytes in versioned IndexedDB; accepted and documented in `relay-01` because the PWA origin is already in the TCB.

#### Consumed — `X3` — Relay HTTP & Upgrade Admission API (`relay/`)
- `POST /v1/register`, `POST /v1/tickets`, `GET /v1/ws/desktop?route=<routeId>`, `GET /v1/ws/phone?route=<routeId>` (see `index.md` `X3` unchanged).

## Verification

Execute and record every Stage 1 exit check in `stage1-feasibility-report.md`:
1. **Cellular E2E:** Connect real iPhone and Android over cellular (Wi-Fi off) to `phone-staging.officespecies.com`; complete Noise handshake and synthetic frame round-trip.
2. **Hibernate & wake:** Leave idle past Cloudflare hibernation threshold while sending `ping` → `pong` via `setWebSocketAutoResponse`; confirm DO stays hibernated (zero DO wake duration/requests for pings) and wakes cleanly on the next encrypted data frame.
3. **Network handoff:** Switch Wi-Fi ↔ cellular mid-session on both phones; verify clean reconnect and Noise re-authentication.
4. **Worker deploy reconnect:** Deploy a new revision of `relay-staging` while connected; verify both desktop simulator and phones reconnect automatically with jittered backoff.
5. **Access-log audit:** Inspect Cloudflare Worker/zone logs (tail & platform logs) during upgrade; confirm `Sec-WebSocket-Protocol` ticket values and URL fragments are NOT recorded.
6. **24-hour idle cost:** Run an idle connected pair for 24 hours; record DO requests, DO GB-seconds, and Worker requests from Cloudflare analytics.

## Completion Criteria

- [ ] Staging Pages (`phone-staging.officespecies.com`) and staging Worker (`relay-staging.officespecies.com`) deployed with strict CSP and separate secrets.
- [ ] All 6 verification items above passed on real iPhone & Android and documented in `stage1-feasibility-report.md`.
- [ ] 24-hour idle cost fits comfortably within Workers Free projections (≤500 frames/day/install budget).
- [ ] Explicit go-ahead recorded before starting Stage 2 steps.
- [ ] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record

### Local Harness & Automated Verification (`1d737e2`)

- **Delivered:**
  - `relay/feasibility/desktop-sim.mjs`: Synthetic desktop client registering via `X-Invite-Code`, minting `desktop`/`pair`/`phone` tickets, outputting QR URL with explicit manual-scan warning (and excluding secrets/tokens/payloads from normal logs), completing `IKpsk1` pairing + `KK` reconnect handshakes, exchanging encrypted echo/probe frames, sending edge `ping`/`pong`, and reconnecting with jittered exponential backoff (`1s..60s`).
  - `relay/feasibility/pwa/`: Minimal static feasibility PWA (`index.html`, `styles.css`, `app.ts`, `client.ts`, `_headers`, `tsconfig.json`, `build.mjs`) with strict CSP (`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'`, `Referrer-Policy: no-referrer`, zero third-party scripts), immediate fragment stripping via `history.replaceState` before network/crypto work, `Sec-WebSocket-Protocol: officespecies-v1, ticket.<ticket>` upgrade, `IKpsk1` pairing + `KK` reconnect with IndexedDB persistence, edge `ping` -> `pong`, encrypted echo RTT display, and jittered backoff reconnect.
  - `relay/package.json` & `relay/vitest.config.ts`: Added `build:feasibility`, included `feasibility/pwa/tsconfig.json` in `typecheck`, scoped `vitest` to `test/relay.test.ts`, and added `node --test test/feasibility.test.mjs` to `npm test`.
  - `docs/implementation-plans/phone-relay/stage1-feasibility-report.md`: Structured Stage 1 deploy runbook and blank measurement tables for all 6 exit checks.
- **Verification commands & exit codes:**
  - `cd relay && npm run typecheck && npm run build:feasibility && npm test` — exited `0`:
    - `tsc --noEmit` & `tsc --noEmit -p feasibility/pwa/tsconfig.json`: passed.
    - `node feasibility/pwa/build.mjs`: built self-contained `relay/feasibility/pwa/dist/` (`index.html`, `styles.css`, `app.js`, `_headers`).
    - `vitest run` (`test/relay.test.ts`): `9/9` passed.
    - `node --test test/feasibility.test.mjs`: `5/5` passed (fragment stripping + URL validation, jittered backoff bounds, static PWA build & strict CSP check, end-to-end local Worker `unstable_dev` test covering registration, `IKpsk1` pairing + verification code match, `KK` session, `ping` -> `pong`, encrypted echo & probe, auto-reconnect after socket drop, `0600` state file persistence, and zero secret leaks in logs, plus `desktop-sim.mjs --help`).
  - `npm run typecheck && npm run check:locales && node --test test/phone-relay-crypto.test.cjs` — exited `0` (`typecheck:node`, `typecheck:web`, `check:locales` EN/JA complete, `9/9` crypto/wire contract tests passed).
- **Pending (manual Cloudflare staging & physical device execution):**
  - Staging Worker (`relay-staging.<domain>`) and Pages (`phone-staging.<domain>`) deployment and all 6 real-device checks on physical iPhone & Android in `stage1-feasibility-report.md` remain unchecked pending Cloudflare credentials and hardware testing.

### Review Fix Round (`5b1ad4c`)

- **Fixes applied:**
  - `.github/workflows/relay-ci.yml`: Added `src/shared/phone/noise.ts` to `paths:` triggers, cached root `package-lock.json` alongside `relay/package-lock.json`, installed root shared dependencies (`npm ci --ignore-scripts` at `.`), and added `npm run build:feasibility`.
  - `relay/feasibility/pwa/client.ts` & `relay/feasibility/pwa/app.ts`: Added in-flight `connecting` guard and `readyState === 0 || readyState === 1` check in `triggerImmediateReconnectIfNeeded()`, added `startAutoConnect()` so initial/triggered renewal failures set `phase: 'error'` and schedule jittered backoff retry, and updated `app.ts` to call `client.startAutoConnect()`.
  - `relay/feasibility/desktop-sim.mjs`: Consumed `this.pairingSecret = null` before `await this.mintTicket('phone')` so concurrent `IKpsk1` `msg1` frames cannot mint duplicate phone channels.
  - `relay/test/feasibility.test.mjs`: Added unit tests covering in-flight reconnect/renewal guards + retry scheduling and single-use `pairingSecret` consumption.
- **Verification commands & exit codes after `5b1ad4c` edits:**
  - `cd relay && npm run typecheck && npm run build:feasibility && npm test` — exited `0` (`vitest run`: `9/9` passed; `node --test test/feasibility.test.mjs`: `7/7` passed).
  - `npm run typecheck && npm run check:locales` — exited `0`.

### Local Stand-In Relay, `officespecies.com` Domain Cutover & Emulator Dev Launcher (`080bafe`)

- **Delivered:**
  - **Domain switch (`officespecies.app` → `officespecies.com`):** Updated `relay/wrangler.toml`, `relay/feasibility/desktop-sim.mjs`, `relay/feasibility/pwa/client.ts`, `relay/test/feasibility.test.mjs`, `docs/implementation-plans/phone-relay/index.md`, `03-stage1-feasibility-harness.md`, and `stage1-feasibility-report.md` to use `relay-staging.officespecies.com`, `phone-staging.officespecies.com`, `relay.officespecies.com`, and `phone.officespecies.com` (verified zero code/config `officespecies.app` references remain via `git grep`).
  - **4-phase testing progression:** Documented confirmed `officespecies.com` domains and the 4-phase progression (local stand-in + tests → local stand-in + iOS/Android emulators → Stages 2–5 local/emulator verification → Cloudflare staging & physical device gates before Stage 6 production cutover) in `index.md`.
  - **`relay/local/standin.mjs`:** Local Node HTTP + WebSocket stand-in relay implementing `X2` & `X3` (`/v1/health`, `/v1/register` with optional single-use `X-Invite-Code`, `/v1/tickets` CORS + desktop/renewal auth + 5-phone cap + kill switch, `/v1/channels/:channelId/revoke`, `/v1/reset` rotating `desktopToken` and invalidating prior unexpired tickets via epoch, `/v1/ws/desktop`, `/v1/ws/phone` with exact `Origin` + `Sec-WebSocket-Protocol` echo, edge `'ping'` → `'pong'`, outer framing & size/rate caps, zero secret logging) plus `injectFault('none' | 'drop-next' | 'duplicate-next' | 'tamper-next' | 'reorder-pair')`, `forceClose(role, channelId?)`, and `stats()`.
  - **`relay/local/dev-local.mjs` + `relay/package.json` (`dev:local`):** One-command local emulator dev launcher starting `standin.mjs`, static PWA server with `_headers` CSP (`--pwa-dir` supported for Stage 2+), and `DesktopSim` (`--allow-insecure-localhost`), printing the `http://127.0.0.1:8788/#...` invitation URL and ready-to-run `xcrun simctl openurl` (`office-species-ios`) and `adb reverse ... && adb shell am start` (`office-species-android`) commands.
  - **Localhost support & test fixes:** Enabled `--allow-insecure-localhost` / `allowInsecureLocalhost` in `desktop-sim.mjs` and `app.ts` (when page itself is `http://127.0.0.1`/`localhost`), embedded `RELAY_ORIGIN` into built feasibility PWA (`build.mjs` + `client.ts`), fixed `client.ts` handshake timer leak on `disconnect()` during `connectPaired()`, and fixed `relay.test.ts` rate-bound test to send `62` frames across potential 1-second boundaries.
  - **`relay/test/standin.test.mjs`:** Wired into `relay/package.json` `npm test` covering `X3` HTTP/WS, channel isolation, revocation, reset ticket invalidation, Noise `IKpsk1`/`KK` over `standin.mjs`, all 5 fault-injection / `forceClose` modes, and `dev-local.mjs` static/CSP/pairing verification.
- **Verification commands & exit codes:**
  - `cd relay && npm run typecheck && npm run build:feasibility && npm test` — exited `0` (`vitest run`: `9/9` passed; `node --test test/feasibility.test.mjs test/standin.test.mjs`: `12/12` passed in `11.16s`).
  - `cd relay && CI=true npx wrangler deploy --dry-run --env staging --outdir /tmp/relay-staging-dryrun && CI=true npx wrangler deploy --dry-run --env production --outdir /tmp/relay-prod-dryrun` — exited `0` (confirmed `https://phone-staging.officespecies.com` and `https://phone.officespecies.com`, `49.33 KiB / gzip: 10.05 KiB`).
  - `npm run typecheck && npm run check:locales && node --test test/phone-relay-crypto.test.cjs` — exited `0` (`typecheck:node`, `typecheck:web`, `check:locales` EN/JA complete, `9/9` crypto/wire contract tests passed).

