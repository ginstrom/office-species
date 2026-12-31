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

- [ ] `src/main/phone/relayClient.ts` implements `X5` and passes all unit and malicious-relay tests.
- [ ] `src/main/phone/sessions.ts` no longer sends 15-second `beat` frames and enforces protocol version negotiation.
- [ ] Audit note of preserved `server.ts` responsibilities recorded in `Execution record`.
- [ ] `npm run typecheck` and `npm run test:focused` pass.
- [ ] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record
