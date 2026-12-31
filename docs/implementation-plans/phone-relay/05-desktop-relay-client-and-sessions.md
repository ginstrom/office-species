# relay-05: Desktop Outbound Relay Client & Hibernation-Safe Sessions

- **Step ID:** `relay-05` (Stage 2b)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** A new outbound multiplexed desktop relay client (`src/main/phone/relayClient.ts`) that authenticates to the Cloudflare Worker, runs per-channel Noise sessions, and feeds `src/main/phone/sessions.ts` via its existing `Link` interface; hibernation-safe liveness in `sessions.ts` (no 15s `beat` loop); and a malicious-relay test suite proving tamper/replay/inject/reorder/MITM cannot read office text or forge actions.

## Requirements & Context

Covers `R1` (desktop outbound connection & outage independence), `R2` (multiplexed desktop socket, jittered 1–60s backoff, hibernation-safe liveness without 15s `beat`, bounded pending bytes/rate), `R4` (Noise mutual auth, replay/downgrade rejection, issuing permanent channel credentials inside encrypted session), `R12` (malicious relay test double, competing phones, computer sleep reconnect).

### Applicable Shared Constraints

- **`C-E2E` (End-to-end encryption & relay threat model):** Treat the relay as able to observe metadata, drop, reorder, duplicate, or inject frames. It must never read office content or impersonate a paired device. Only opaque routing fields belong outside the Noise channel. Never design a custom cipher or handshake.
- **`C-HIBERNATION` (Hibernation-safe liveness & cost budget):** Use Cloudflare WebSocket Hibernation API with `setWebSocketAutoResponse` ping/pong (handled at the edge without waking the Durable Object). Remove the 15-second `beat`/`front` loop; send `front` only on actual visibility transitions. Avoid periodic DO timers and per-frame storage. Target ≤500 inbound frames/day/installation on Workers Free.
- **`C-SAFETY` (Authority, grants & extra floors):** Phone access stays off until enabled. Desktop remains authority for every action and continues working independently during any relay outage. Start each session read-only until desktop authentication and a fresh snapshot complete. Keep extra floors disabled (`host.floor`). Never automatically resubmit an instruction whose confirmation was lost.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** `relay-01` (Noise & outer wire envelope), `relay-02` (`relay/` API & DO), `relay-04` (`DeviceStore` v2).
- **Prerequisites:** Audit `src/main/phone/server.ts` for all non-transport responsibilities (frame size limits, connection/failure rate limits, session invalidation, permission checks) before replacing its transport role.

## Scope & Implementation Guidance

### Affected Paths
- **Create:** `src/main/phone/relayClient.ts`:
  - Implements HTTP registration (`POST /v1/register` with pilot beta invite), ticket minting (`POST /v1/tickets`), channel revocation (`POST /v1/channels/:id/revoke`), and full reset (`POST /v1/reset`).
  - Maintains a single outbound `ws` connection to `GET /v1/ws/desktop?route=<routeId>` with `Authorization: Bearer <desktopTicket>`.
  - Reconnects with jittered exponential backoff from 1s to 60s (`reconnectNow()` hook for OS sleep/wake and network-change events).
  - Multiplexes outer binary frames (`X2`) across `'pair'` and up to 5 active phone channels; runs an independent Noise session per channel (`src/shared/phone/noise.ts`).
  - During pairing confirmation, sends permanent channel credentials (`channelId`, `renewalToken`, `deviceId`) strictly inside the encrypted Noise channel.
  - Exposes a virtual `Link` per channel to `sessions.ts`, enforcing `BUFFER_LIMIT` and per-channel decoded payload size caps before JSON parsing.
  - On device removal (`store.onChange` `'removed'`), immediately closes the local Noise session/Link AND calls `POST /v1/channels/:channelId/revoke` (fire-and-retry without blocking desktop revocation).
  - Emits relay connection status transitions (`connecting`, `connected`, `reconnecting`, `unavailable`, `quota-exceeded`, `error`) without disrupting desktop office operation.
- **Update:** `src/main/phone/sessions.ts`:
  - Remove the 15-second `beat` timer loop (`beatAt` / `beatMs`) so idle sessions never wake the Durable Object.
  - Preserve `Link` and `Connection` interfaces, `front` visibility tracking (updated only when the phone sends `front` on visibility change), `BUFFER_LIMIT` slow-consumer drop, and protocol version negotiation in `hello`/`welcome` (rejecting downgrades and incompatible versions).
  - Preserve every input limit, rate limit, and permission check audited from `src/main/phone/server.ts`.
- **Create:** `test/phone-relay-client.test.cjs` — integration tests against both a local in-process relay double and a **malicious relay test double** that inspects, modifies, duplicates, reorders, injects, and cross-routes frames.

### Exclusions
- Do not delete `src/main/phone/server.ts` yet (it is removed at Stage 6 cutover in `relay-11`).
- Do not wire Electron IPC or Settings UI yet (`relay-07`).

### Interfaces

#### Produced & Consumed — `X5` — Desktop Relay Client ↔ Sessions Interface (`src/main/phone/relayClient.ts`, `src/main/phone/sessions.ts`)
- Preserves `sessions.ts` `Link` interface (`send(text)`, `end()`, `drop()`, `buffered()`) and `Connection` (`receive(text)`, `broke()`, `closed()`).
- `relayClient.ts` owns outbound WebSocket lifecycle, jittered exponential backoff (1s–60s), ticket refresh, outer frame multiplexing, and per-channel Noise encryption/decryption, exposing one virtual `Link` per active phone/pairing channel to `sessions.ts`.
- Inner protocol (`src/shared/phone/protocol.ts`) adds explicit `version` negotiation in `hello` / `welcome` (rejecting downgrades and incompatible versions) and drops `beat` liveness handling; `front` is sent only on visibility change.

#### Consumed — `X2`, `X3`, `X4`
- `X2` outer binary framing (`src/shared/phone/relayProtocol.ts`), `X3` Relay HTTP/WS API (`relay/`), `X4` `DeviceStore` (`src/main/phone/devices.ts`).

#### Existing Interfaces Modified
- `src/main/phone/sessions.ts`: `createSessions(deps: SessionsDeps): Sessions`, `Link`, `Connection`.

## Verification

- Run `npm run typecheck` and `node --test test/phone-relay-client.test.cjs test/phone-server.test.cjs`.
- Verify tests prove:
  - **Malicious relay test double:** inspecting every frame on the wire reveals zero plaintext office text; modifying, replaying, reordering, or injecting any frame causes the session to drop and zero actions to be accepted.
  - **Hibernation safety:** idle connected session sends zero application `beat` frames over a 60-second simulated clock window.
  - **Immediate revocation:** removing a phone denies any in-flight message immediately at the desktop even if the relay revoke HTTP call is offline.
  - **Competing phones & sleep:** 5 concurrent phones stay isolated; simulated disconnect/sleep reconnects with 1–60s jittered backoff and fresh Noise session keys.

## Completion Criteria

- [x] `src/main/phone/relayClient.ts` implements `X5` and passes all unit and malicious-relay tests.
- [x] `src/main/phone/sessions.ts` no longer sends 15-second `beat` frames and enforces protocol version negotiation.
- [x] Audit note of preserved `server.ts` responsibilities recorded in `Execution record`.
- [x] `npm run typecheck`, `npm run check:locales`, `npm run build`, and all 7 phone test suites pass (see Execution record; full `npm run test:focused` across non-phone tests not run).
- [x] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record

- **Commit:** `1090ed6` (`relay-05: desktop outbound multiplexed Noise relay client and hibernation-safe sessions`)
- **Files created/modified:**
  - `src/main/phone/relayClient.ts` (new): outbound multiplexed WebSocket client (`GET /v1/ws/desktop?route=<routeId>` with `Authorization: Bearer <desktopTicket>`, no `Origin`/`Cookie`), `POST /v1/register`, `POST /v1/tickets`, `POST /v1/channels/:id/revoke` (serialized + offline retry queue), `POST /v1/reset`, jittered `1s..60s` backoff (`computeJitteredBackoffMs`) + `reconnectNow()`, edge `'ping'`/`'pong'` liveness, `IKpsk1` pairing (`'pair'` channel) sending encrypted `{ type: 'paired', channelId, phoneTicket, expiresAt, renewalToken, deviceId, deviceName, protocolVersion }`, and up to 5 concurrent `KK` phone channels feeding `sessions.ts` via virtual `Link`.
  - `src/main/phone/sessions.ts`: removed 15s `beat` timer loop (`beatAt` / `beatMs`) and 30s `staleMs` expiry on `front()`, added `minV: MIN_PHONE_PROTOCOL` to `hello` and `v` (`negotiatePhoneVersion`) to `welcome`, rejected downgraded/disjoint/missing-in-relay-mode protocol versions with `{ t: 'bye', why: 'version' }`, and added optional `ConnectAuthContext` (`{ handshakeHash, expectedDeviceId }`) on `connect()`.
  - `src/shared/phone/noise.ts`: added `computeHandshakeProof` and `verifyHandshakeProof` (64-byte keyed BLAKE2b-512 bound to Noise `handshakeHash`) to match `PhoneConnection` (`src/phone/connection.ts`) `KK` inner `auth` proof.
  - `test/phone-relay-client.test.cjs` (new): end-to-end integration tests with `PhoneConnection` + `relay/local/standin.mjs` and a wire-inspecting malicious relay proxy.
  - `test/phone-server.test.cjs`: updated 15s `beat` and `front` staleness assertions for `C-HIBERNATION` and added protocol version negotiation tests.
- **`server.ts` Audit (Preserved Non-Transport Responsibilities):**
  - **Frame & payload bounds:** `relayClient.ts` enforces `PHONE_LIMITS.relayFrameBytes` (262,144 B) on outer `X2` frames and enforces `PHONE_LIMITS.fromPhoneBytes` (65,536 B) on decrypted inner plaintext BEFORE UTF-8 decoding or JSON parsing (`conn.broke()` + close on violation).
  - **Slow-consumer drop (`BUFFER_LIMIT`):** `relayClient.ts` virtual `Link` checks `socket.bufferedAmount > 8 MiB` in `Link.send()` and exposes `Link.buffered()` to `sessions.ts`.
  - **Rate & failure limits:** `relayClient.ts` calls `sessions.admit(channelId)` on channel open, preserving `PHONE_LIMITS.connectsPerMinute` (20/min) and `PHONE_LIMITS.failedTries` (5 -> 60s block) per channel, plus `PHONE_LIMITS.nonceMs` (30s) unauthenticated `hello` timeout in `sessions.tick()`.
  - **Auth, device binding & permissions:** `sessions.ts` enforces `expectedDeviceId` against the channel's Noise `KK` static key, checks `store.get(device)?.can` at runtime, starts paired/replaced devices read-only (`can: []`), and isolates listener exceptions without logging sensitive fields (`C-LOGGING`).
  - **Immediate revocation:** `store.onChange('removed')` synchronously marks the channel revoked in `relayClient.ts` (denying any in-flight message at the desktop even if `POST /v1/channels/:id/revoke` is offline) and queues HTTP revocation serialized ahead of any replacement `phone` ticket mint.
- **Deviations:**
  - Updated `test/phone-server.test.cjs` (`front` persistence and zero `beat` frames over 60s) to align with the `C-HIBERNATION` requirement removing the 15s `beat` loop and 30s `front` expiry in `sessions.ts`.
- **Verification commands:**
  - `npm run typecheck && npm run check:locales` -> **exit 0** (`tsc --noEmit` on node + web passed; `en` & `ja` locales 0 wrong, 0 missing).
  - `node --test --test-timeout=60000 test/phone-relay-client.test.cjs test/phone-server.test.cjs test/phone-devices.test.cjs test/phone-protocol.test.cjs test/phone-relay-crypto.test.cjs test/phone-wiring.test.cjs test/phone-app.test.cjs` -> **exit 0** (223/223 tests passed across all 7 suites: 9 `phone-relay-client`, 69 `phone-server`, plus `phone-devices`, `phone-protocol`, `phone-relay-crypto`, `phone-wiring`, `phone-app`).
  - `npm run build` -> **exit 0** (`electron-vite build && npm run build:phone && npm run copy:main-assets` succeeded).
- **Later fix, reconnect race (intermittent `reconnectNow` test failure):**
  - **Cause:** `X2` frames name a channel, not a connection. A `close` or `data` frame the desktop sent to a phone's old socket could reach the socket that had just replaced it. The phone then showed `desktop-unavailable` and waited out a backoff. Trace #2212 stuck 8 of 8 times.
  - **Fix:** `src/phone/connection.ts` retries once at once when a new connection is closed with 1000, or gets an unreadable frame, before its Noise handshake is done. It does not do so again until a `welcome`; after that the 1s..60s backoff applies. Trace #2222 connected 12 of 12 times.
  - **Tests:** three added (late close, late data, one retry only), red in #2213. The malicious-relay test now waits for each phone's `front` and for the phone to hear a drop; its ordering faults also occur with the unfixed product (#2225, #2231). The file passed 8 of 8 (#2232-#2235, #2237-#2240); typecheck #2221.
  - **Left open:** the relay still delivers late frames. Closing that fully needs a connection number in `X2` control and data frames, in the Worker, the stand-in and the desktop.
