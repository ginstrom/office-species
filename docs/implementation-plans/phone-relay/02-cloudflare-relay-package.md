# relay-02: Cloudflare Worker & SQLite Durable Object Relay Package

- **Step ID:** `relay-02` (Stage 1b)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** A standalone `relay/` package containing the Cloudflare Worker, SQLite-backed `InstallationDO` Durable Object using the WebSocket Hibernation API, staging/production Wrangler configs, pilot beta-invite registration, admission ticket minting/validation, rate/size bounds, privacy-safe aggregate metrics, pairing kill switch, and local integration tests.

## Requirements & Context

Covers `R1` (outbound relay), `R2` (1 SQLite DO per install, 1 desktop + 1 pairing slot + ≤5 phones, Hibernation + `setWebSocketAutoResponse`, bounds, zero message history), `R3` (separate staging/prod & PWA/relay origins, exact `Origin`, `Sec-WebSocket-Protocol` tickets, pilot beta-invite registration), `R10` (cost/telemetry/kill switch).

### Applicable Shared Constraints

- **`C-E2E` (End-to-end encryption & relay threat model):** Treat the relay as able to observe metadata, drop, reorder, duplicate, or inject frames. It must never read office content or impersonate a paired device. Only opaque routing fields belong outside the Noise channel. Never design a custom cipher or handshake.
- **`C-HIBERNATION` (Hibernation-safe liveness & cost budget):** Use Cloudflare WebSocket Hibernation API with `setWebSocketAutoResponse` ping/pong (handled at the edge without waking the Durable Object). Remove the 15-second `beat`/`front` loop; send `front` only on actual visibility transitions. Avoid periodic DO timers and per-frame storage. Target ≤500 inbound frames/day/installation on Workers Free.
- **`C-ORIGINS` (Separate origins without cross-origin cookies):** Deploy PWA (Cloudflare Pages, `phone.<domain>`) and relay (Worker, `relay.<domain>`) on separate origins with independent staging and production domains, secrets, and namespaces. Do not use cross-origin `HttpOnly` cookies. Validate the exact `Origin` header at the Worker; pass short-lived phone admission tickets via `Sec-WebSocket-Protocol` and desktop tickets via `Authorization` header.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** `relay-01` (outer binary envelope & frame limits in `src/shared/phone/relayProtocol.ts`).
- **Prerequisites:** Node 20+, Wrangler / Miniflare dev dependencies isolated inside `relay/package.json` so Electron packaging is unaffected.

## Scope & Implementation Guidance

### Affected Paths
- **Create:** `relay/package.json`, `relay/tsconfig.json`, `relay/wrangler.toml` (with independent `[env.staging]` and `[env.production]` routes, DO bindings, SQLite migrations, and `ALLOWED_PWA_ORIGIN` / `PAIRING_KILL_SWITCH` vars).
- **Create:** `relay/src/worker.ts` — edge entrypoint:
  - Validates `Origin` strictly on phone upgrades (`ALLOWED_PWA_ORIGIN`), rejects cross-origin cookies, extracts ticket from `Sec-WebSocket-Protocol` (phone) or `Authorization: Bearer` (desktop).
  - Enforces pilot single-use beta invite codes (`X-Invite-Code`) on `POST /v1/register`.
  - Routes valid requests to the `InstallationDO` addressed by opaque random `routeId`.
  - Enforces `PAIRING_KILL_SWITCH` (rejecting new pairing tickets/connections when enabled).
- **Create:** `relay/src/installationDo.ts` — SQLite-backed Durable Object (`InstallationDO`):
  - Uses `this.ctx.acceptWebSocket(ws, [tag])` and `ws.serializeAttachment({ role, channelId, issuedAt })`; rebuilds the live channel map from `this.ctx.getWebSockets()` on wake.
  - Configures `this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))` in constructor so liveness never wakes the DO.
  - Stores only bounded admission records in SQLite (hashed desktop token, hashed channel renewal tokens, revoked channel IDs). Zero message history, zero per-frame storage, zero periodic alarms/timers.
  - Multiplexes 1 desktop socket ↔ 1 pairing slot (`channelId = 'pair'`) + up to 5 active phone channels (`channelId`). Never broadcasts frames between phones.
  - Drops frames if destination socket is absent; bounds max frame size, per-second frame rate, and pending buffer (disconnecting slow consumers instead of queueing).
  - Emits structured aggregate metrics (connection attempts, handshakes, frame counts, bytes, disconnect reasons, rate limits) with zero payloads, URLs, tokens, or stable device IDs.
- **Create:** `relay/src/tickets.ts` — HMAC/Ed25519 short-lived ticket signing & verification bound to `{ routeId, role, channelId, exp }`, plus SHA-256 hashing of renewal credentials.
- **Create:** `relay/test/relay.test.ts` — local Miniflare/Vitest integration tests covering registration, ticket validation, origin rejection, multiplexing, channel isolation (no cross-phone broadcast), revocation, reset, frame-size/rate bounds, kill switch, and hibernation wake state rebuild.
- **Create:** `.github/workflows/relay-ci.yml` — runs `relay/` typecheck and tests on PRs touching `relay/`.

### Exclusions
- Do not add public unauthenticated registration rate-limiters yet (Stage 6 replaces pilot beta invites in `relay-11`).
- Do not touch Electron desktop code or `src/phone/`.

### Interfaces

#### Consumed — `X2` — Outer Relay Wire Envelope & Multiplexing (`src/shared/phone/relayProtocol.ts`, `relay/`)
- **Desktop ↔ Worker WebSocket:** Multiplexed binary frames carrying an outer header `{ channelId: string /* 'pair' | channelId */, kind: 'data' | 'open' | 'close' | 'error', payload?: Uint8Array }` (compact binary framing with strict max frame size ≤ `PHONE_LIMITS.relayFrameBytes`).
- **Phone ↔ Worker WebSocket:** Single-channel binary frames; the Worker/DO tags frames with the phone's `channelId` (or `'pair'`) from the WebSocket attachment when forwarding to the desktop, and strips/routes by `channelId` when forwarding desktop → phone. Never broadcasts between phones.
- **Liveness:** Edge-handled `setWebSocketAutoResponse` ping/pong (`"ping"` → `"pong"` text or control frame) without waking the DO. Application-level `beat` frames are removed.

#### Produced — `X3` — Relay HTTP & Upgrade Admission API (`relay/`)
- `POST /v1/register`: Registers a new installation, returning `{ routeId, desktopToken, expiresAt }`. Stage 1–5 gated by single-use beta invite header (`X-Invite-Code`); Stage 6 replaced by per-IP rate limits, per-route caps, and daily global registration circuit breaker.
- `POST /v1/tickets`: Authenticated by `Authorization: Bearer <desktopToken>` (or renewal credential hash match). Mints short-lived, role-scoped admission tickets bound to `{ routeId, role: 'desktop' | 'pair' | 'phone', channelId, exp }`.
- `POST /v1/channels/:channelId/revoke`: Authenticated by desktop; revokes channel renewal grant in DO and immediately closes any active socket on that channel.
- `POST /v1/reset`: Authenticated by desktop; closes all sockets, clears channel grants, and rotates desktop routing credentials.
- `GET /v1/ws/desktop?route=<routeId>`: Upgrade requires `Authorization: Bearer <desktopTicket>`.
- `GET /v1/ws/phone?route=<routeId>`: Upgrade validates exact `Origin` header (`https://phone.<domain>`) and short-lived phone/pairing admission ticket passed via `Sec-WebSocket-Protocol: officespecies-v1, ticket.<ticket>` (Worker echoes `officespecies-v1`).

## Verification

- Run `cd relay && npm test && npm run typecheck`.
- Verify integration tests prove:
  - Missing/wrong `Origin`, expired ticket, wrong role, or wrong routeId are rejected at Worker upgrade before reaching DO.
  - Phone A frames reach only desktop with `channelId = A` and never reach Phone B.
  - Desktop channel revocation immediately closes that phone's socket and prevents renewal.
  - Oversized frames and excessive send rates disconnect the offending socket cleanly.
  - `PAIRING_KILL_SWITCH=true` blocks new pairing tickets/sockets while keeping existing paired channels working.
  - Log output inspection confirms zero tokens, URLs, or binary payloads are logged.
- Run root `npm run typecheck` to ensure no workspace conflict.

## Completion Criteria

- [x] `relay/` builds, typechecks, and passes all local integration tests in Miniflare/Vitest.
- [x] `wrangler.toml` defines separate staging and production environments with SQLite DO migration and `ALLOWED_PWA_ORIGIN`.
- [x] No message history or per-frame storage exists in `InstallationDO`; `setWebSocketAutoResponse` is configured.
- [x] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record

- **Implementation commit:** `e5518f5`
- **Artifacts created:**
  - `relay/package.json`, `relay/package-lock.json`, `relay/.gitignore`, `relay/tsconfig.json`, `relay/vitest.config.ts`, `relay/wrangler.toml`
  - `relay/src/env.ts`, `relay/src/metrics.ts`, `relay/src/tickets.ts`, `relay/src/installationDo.ts`, `relay/src/worker.ts`
  - `relay/test/relay.test.ts`
  - `.github/workflows/relay-ci.yml`
- **Verification commands & exit codes:**
  - `cd relay && npm test && npm run typecheck`: exit `0` (`9` tests passed in `relay/test/relay.test.ts`, `tsc --noEmit` clean).
  - `cd relay && CI=true npx wrangler deploy --dry-run --env staging --outdir /tmp/relay-staging-build && CI=true npx wrangler deploy --dry-run --env production --outdir /tmp/relay-prod-build`: exit `0` (`49.33 KiB / gzip: 10.05 KiB` bundle for both staging and production, `INSTALLATION` DO binding, `ALLOWED_PWA_ORIGIN`, and `PAIRING_KILL_SWITCH` verified; no remote deploy performed).
  - `npm run typecheck && npm run check:locales`: exit `0` (`typecheck:node`, `typecheck:web`, and `check:locales` clean).
  - `npm run test:focused`: exit `1` (`2911` passed, `0` failed, `7` skipped, `test/phone-app.test.cjs` timed out at `180000ms` under full parallel CPU contention); re-running `node --test --test-timeout=180000 test/phone-app.test.cjs` individually: exit `0` (`34/34` passed in `105.2s`).
  - `npm run build`: exit `0` (`electron-vite build`, `build:phone`, `copy:main-assets` succeeded).
- **Notes & assumptions:**
  - `relay/package-lock.json` was generated with `npm install --legacy-peer-deps` in `relay/` to avoid an npm v10 Arborist peer cycle in `vitest@4.1.x`'s optional `@vitejs/devtools-vitest` dependency; `npm ci --dry-run` verified clean deterministic installs for CI.
  - `wrangler.toml` uses placeholder custom domains `relay-staging.officespecies.app` / `phone-staging.officespecies.app` and `relay.officespecies.app` / `phone.officespecies.app`; update domains and provision `TICKET_SIGNING_KEY` and `BETA_INVITE_CODES` secrets via `wrangler secret put --env <staging|production>` before deploying in `relay-03`.
  - Single-use `X-Invite-Code` tracking uses an internal SQLite ledger inside `InstallationDO` (`idFromName('sys:invites')`) while installation routes use `idFromName('route:' + routeId)`.
  - `BETA_INVITE_CODES` supports comma-separated plaintext codes or `sha256:<hex>` digests.
  - `InstallationDO` rate bounds default to `30` frames/s (`PHONE_MAX_FRAMES_PER_SEC`) for phone/pair sockets and `120` frames/s (`DESKTOP_MAX_FRAMES_PER_SEC`) for desktop sockets, with max frame size `PHONE_LIMITS.relayFrameBytes` (`262_144` bytes) and pending buffer cap `PHONE_LIMITS.relayPendingBytes` (`1_048_576` bytes).
