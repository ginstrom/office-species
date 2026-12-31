# relay-06: Hosted PWA Pairing, Noise Channel & Read-Only Office View

- **Step ID:** `relay-06` (Stage 2c)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** The phone PWA (`src/phone/`) connects outbound to `relay.<domain>` using Noise E2E encryption and `Sec-WebSocket-Protocol` tickets, strips QR fragments immediately, requires an explicit tap on **Connect**, supports one paired desktop per phone (with replace confirmation), stores credentials and sanitized `SavedView` in versioned IndexedDB, caches static assets only in `sw.js`, renders live/stale read-only office views and all required error states in EN & JA, and builds cleanly for Cloudflare Pages deployment.

## Requirements & Context

Covers `R1` (hosted PWA), `R2` (`front` only on visibility changes, 1–60s jittered reconnect on foreground/network change), `R3` (separate Pages origin, `Sec-WebSocket-Protocol`, no cross-origin cookies), `R4` (fragment strip, Noise handshake, verification code, extractable X25519 keys in versioned IndexedDB), `R5` (tap Connect, one desktop per phone with replace confirm), `R6` (live read-only view, stale `SavedView` without approval actions, static-only SW, remove unpaired `askLanguage()`, all error states, EN/JA), `R11` (Pages build/deploy config).

### Applicable Shared Constraints

- **`C-E2E` (End-to-end encryption & relay threat model):** Treat the relay as able to observe metadata, drop, reorder, duplicate, or inject frames. It must never read office content or impersonate a paired device. Only opaque routing fields belong outside the Noise channel. Never design a custom cipher or handshake.
- **`C-HIBERNATION` (Hibernation-safe liveness & cost budget):** Use Cloudflare WebSocket Hibernation API with `setWebSocketAutoResponse` ping/pong (handled at the edge without waking the Durable Object). Remove the 15-second `beat`/`front` loop; send `front` only on actual visibility transitions. Avoid periodic DO timers and per-frame storage. Target ≤500 inbound frames/day/installation on Workers Free.
- **`C-ORIGINS` (Separate origins without cross-origin cookies):** Deploy PWA (Cloudflare Pages, `phone.<domain>`) and relay (Worker, `relay.<domain>`) on separate origins with independent staging and production domains, secrets, and namespaces. Do not use cross-origin `HttpOnly` cookies. Validate the exact `Origin` header at the Worker; pass short-lived phone admission tickets via `Sec-WebSocket-Protocol` and desktop tickets via `Authorization` header.
- **`C-STORAGE` (Browser & desktop persistence boundaries):** Store desktop secrets in the existing `safeStorage`-backed sealed store (`<userData>/phone/secrets.json`, preserving Linux `ownSealOnly`). Store `{ routeId, desktopPublicKey, deviceId, ... }` and `SavedView` (without approval actions via `withoutActions()`) in a versioned IndexedDB record on the PWA (one paired desktop per phone in v1). Restrict Service Worker Cache Storage to static assets only. Keep terminals, transcripts, diffs, arbitrary files, and approval contents out of browser caches.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** `relay-01` (Noise & QR fragment format), `relay-03` (Stage 1 feasibility gate passed).
- **Prerequisites:** Existing `src/phone/connection.ts`, `storage.ts`, `sw.js`, `App.tsx`, `model.ts`, `vite.phone.config.ts`, and `src/locales/{en,ja}/app.json`.

## Scope & Implementation Guidance

### Affected Paths
- **Update:** `src/phone/storage.ts`:
  - Migrate to versioned IndexedDB schema `v2` (`office-species-phone`) storing `{ routeId, desktopPublicKey, deviceId, channelId, devicePublicKey, deviceSecretKey, channelTicket, renewalToken, pairedAt, pwaOrigin }` under key `'current'` (`X6`).
  - Keep `SavedView` sanitized via `withoutActions()` so approval contents are never persisted.
- **Update:** `src/phone/connection.ts`:
  - Remove the unpaired `askLanguage()` WebSocket probe; initialize language from QR fragment `l` or `navigator.language`.
  - On load with QR fragment: parse fragment in memory, immediately strip it with `history.replaceState(null, '', location.pathname)`, and wait for the user to tap **Connect** before opening any WebSocket (opening the link alone never consumes the invitation).
  - If already paired to a desktop and a new QR is opened, prompt to confirm replacing the stored desktop connection before connecting.
  - Connect outbound to `wss://relay.<domain>/v1/ws/phone?route=<routeId>` passing `['officespecies-v1', 'ticket.<ticket>']` in `Sec-WebSocket-Protocol`.
  - Run Noise pairing or reconnect handshake, display verification code during pairing, receive permanent channel credentials inside the encrypted channel, and persist to IndexedDB.
  - Remove `beat` reply handler; send `front` ONLY on `visibilitychange` transitions.
  - Reconnect on foreground (`visibilitychange`) or `online` event with jittered exponential backoff (1s–60s); request fresh snapshot before enabling any interactive controls.
  - Surface distinct UI states for: QR expired/used ("Show a new code on your computer."), desktop unavailable ("Can't reach your computer. Check that it's awake and Office Species is open."), phone offline (stale view with timestamp, controls disabled), relay unavailable/over quota (service message + auto-retry), and phone revoked/removed.
- **Update:** `src/phone/sw.js` and `vite.phone.config.ts`:
  - Restrict Service Worker Cache Storage strictly to hashed static build assets; never cache WebSocket/API responses or office views.
  - Support `VITE_RELAY_ORIGIN` build-time env var for staging vs. production Pages builds and emit `_headers` with strict CSP (`connect-src wss://relay.<domain> https://relay.<domain>`, `script-src 'self'`, no third-party origins, `Referrer-Policy: no-referrer`).
  - Document and test a clean Service Worker rollback path (new build immediately replaces cache & takes control).
- **Update:** `src/locales/en/app.json` and `src/locales/ja/app.json` — add/update pairing, Connect button, replace-desktop confirmation, and relay error strings in both languages.
- **Update:** `test/phone-app.test.cjs` and `test/phone-app-screens.test.cjs` — cover fragment stripping, tap-to-connect, replace-desktop prompt, visibility-only `front`, stale offline view without actions, and all error states.

### Exclusions
- Keep instructions and approvals UI disabled/read-only in this step (`relay-09` and `relay-10` enable them).
- Do not modify desktop main process files here.

### Interfaces

#### Produced — `X6` — PWA Versioned IndexedDB Record (`src/phone/storage.ts`)
- IndexedDB database `office-species-phone`, versioned schema `v2`:
  - `pairing` store (single record key `'current'` in v1): `{ schemaVersion: 2, routeId: string, desktopPublicKey: string, deviceId: string, channelId: string, devicePublicKey: string, deviceSecretKey: string, channelTicket?: string, renewalToken?: string, pairedAt: number, pwaOrigin: string }`.
  - `view` store (key `'last'`): `{ savedAt: number, view: PhoneSnapshot /* sanitized with withoutActions() */ }`.
  - `prefs` store: minimal UI preferences (language, alert opt-in state).
- Service Worker (`src/phone/sw.js`) caches static build assets ONLY; never caches API responses, WebSocket payloads, or office state.

#### Consumed — `X1`, `X2`, `X3`, `X5`
- `X1` QR fragment & Noise handshake, `X2` phone-side binary frame format, `X3` `GET /v1/ws/phone` with `Sec-WebSocket-Protocol`, `X5` inner protocol version negotiation.

## Verification

- Run `npm run build:phone`, `npm run typecheck`, `npm run check:locales`, and `node --test test/phone-app.test.cjs test/phone-app-screens.test.cjs`.
- Verify:
  - Opening a QR URL strips the `#...` fragment immediately and makes zero network requests until **Connect** is tapped.
  - Already-paired phone scanning a new QR prompts before replacing stored desktop credentials.
  - `SavedView` in IndexedDB never contains approval action payloads; SW cache contains only static assets.
  - `front` is never sent on a timer — only on visibility transitions.
  - EN and JA strings pass `npm run check:locales`.

## Completion Criteria

- [x] `src/phone/` builds cleanly via `npm run build:phone` with strict CSP `_headers` for Pages deployment.
- [x] All pairing, read-only view, stale offline view, and error state tests pass in EN & JA.
- [ ] Service Worker rollback verified in staging Pages. (Local SW rollback unit test verified; staging Cloudflare Pages deployment deferred to Phase 4.)
- [x] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record

- **Implementation commit:** `e7874f9` (`relay-06: hosted PWA pairing, Noise channel, v2 IndexedDB, and static SW`)
- **Verification commands:**
  - `npm run typecheck` (`tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json`) → exit `0`
  - `npm run check:locales` → exit `0` (`en` & `ja` supported: 0 wrong, 0 missing; no hardcoded UI text)
  - `VITE_RELAY_ORIGIN=https://relay-staging.officespecies.com npm run build:phone` → exit `0` (`out/phone/_headers` pinned `connect-src 'self' https://relay-staging.officespecies.com wss://relay-staging.officespecies.com`, `'wasm-unsafe-eval'`, `Referrer-Policy: no-referrer`)
  - `npm run build:phone` → exit `0` (`out/phone/_headers` pinned `connect-src 'self' https://relay.officespecies.com wss://relay.officespecies.com`; `out/phone/sw.js` static-only `FILES` excluding `_headers`)
  - `node --test test/phone-app.test.cjs test/phone-app-screens.test.cjs test/phone-app-commands.test.cjs test/phone-app-approval.test.cjs test/phone-ios-platform.test.cjs test/phone-android-platform.test.cjs test/phone-protocol.test.cjs test/phone-relay-crypto.test.cjs test/locales.test.cjs` → exit `0` (`167/167` pass: `test/phone-app.test.cjs` 15/15 against `relay/local/standin.mjs`, `test/phone-app-screens.test.cjs` 37/37, plus command/approval/platform/protocol/crypto/locales suites)
- **Deviations / Notes for downstream steps (`relay-07`, `relay-08`):**
  - Cloudflare Pages deployment (`wrangler pages deploy`) was deferred to Phase 4 per authorization; static build artifacts and `_headers` for both staging (`VITE_RELAY_ORIGIN=https://relay-staging.officespecies.com`) and production (`https://relay.officespecies.com`) were built and verified locally.
  - `PhoneConnection` now handles inner `hello`/`auth` over the Noise `KK` session by negotiating `PHONE_PROTOCOL` and proving possession via BLAKE2b-512 keyed by `session.handshakeHash` (`86`-char base64url `sig` in `FromPhone` `auth`), while `relay-05`/`relay-07` can pass or authenticate over Noise `KK` directly.
  - Legacy `test/phone-app-alerts.test.cjs` integration test (which uses the pre-relay `tools/phone-fixture/serve.cjs` and legacy 15s `beat` loop) was left untouched for `relay-08`.
