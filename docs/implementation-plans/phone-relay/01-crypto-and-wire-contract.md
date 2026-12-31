# relay-01: Security Review, Noise Selection & Shared Wire Contracts

- **Step ID:** `relay-01` (Stage 1a)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** A written Noise security review selecting the exact reviewed library, handshake pattern, and verification-code derivation for both Electron (Node 20) and browser, plus shared TypeScript modules defining the QR invitation fragment format, outer relay multiplexing envelope, and inner protocol version negotiation.

## Requirements & Context

Covers `R2` (wire bounds/liveness), `R4` (Noise selection, QR fragment format, verification code, replay/downgrade rejection, IndexedDB key-storage review).

### Applicable Shared Constraints

- **`C-E2E` (End-to-end encryption & relay threat model):** Treat the relay as able to observe metadata, drop, reorder, duplicate, or inject frames. It must never read office content or impersonate a paired device. Only opaque routing fields belong outside the Noise channel. Never design a custom cipher or handshake.
- **`C-HIBERNATION` (Hibernation-safe liveness & cost budget):** Use Cloudflare WebSocket Hibernation API with `setWebSocketAutoResponse` ping/pong (handled at the edge without waking the Durable Object). Remove the 15-second `beat`/`front` loop; send `front` only on actual visibility transitions. Avoid periodic DO timers and per-frame storage. Target ≤500 inbound frames/day/installation on Workers Free.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** none.
- **Prerequisites:** Node 20 (`>=20 <25` per `package.json`), existing `libsodium-wrappers` (`^0.8.4`) and `src/shared/phone/protocol.ts` + `src/shared/phone/limits.ts`.

## Scope & Implementation Guidance

### Affected Paths
- **Create:** `docs/architecture/phone-relay-crypto.md` — concise security review documenting:
  - Library evaluation (comparing established Noise implementations usable in both Node 20 Electron main and browser, including Noise over `libsodium-wrappers` already in `package.json`).
  - Selected Noise handshake patterns for (a) initial QR-pinned pairing (binding desktop static key, phone static key, protocol version, role, and ≥256-bit QR pairing secret PSK) and (b) subsequent reconnects (mutual static-key authentication with fresh ephemeral session keys).
  - Deterministic short verification-code derivation from the authenticated handshake hash (`h`).
  - Explicit acceptance and threat-model documentation of extractable X25519 key bytes in IndexedDB (because standard Noise JS/WASM cannot use non-exportable WebCrypto handles and the PWA origin is already in the TCB).
- **Create:** `src/shared/phone/noise.ts` — thin wrapper around the selected Noise library exposing a symmetric Node/browser API for pairing and session handshakes, transport encrypt/decrypt with strict nonce/counter progression, and verification-code extraction.
- **Create:** `src/shared/phone/relayProtocol.ts` — QR fragment encoder/decoder, outer relay binary multiplexing encoder/decoder, frame-size limits, and protocol version constants.
- **Update:** `src/shared/phone/limits.ts` — add relay frame size cap (`relayFrameBytes`), jittered reconnect backoff bounds (`1_000`–`60_000` ms), and max pending outbound bytes; keep existing limits intact until Stage 6 cutover.
- **Update:** `src/shared/phone/protocol.ts` — add explicit `version` negotiation fields on `hello` / `welcome` (and downgrade rejection in validators) while keeping existing `readFromPhone` / `readFromOffice` validators intact inside the secure channel.
- **Create:** `test/phone-relay-crypto.test.cjs` — unit tests for handshake, pairing PSK verification, wrong-secret rejection, replay/tamper/reorder rejection, outer envelope framing/bounds, QR fragment round-trip, and version negotiation.

### Exclusions
- Do not modify `src/main/phone/server.ts`, `src/main/phone/index.ts`, or `src/phone/` runtime connection code in this step.
- Do not invent a custom cipher, KDF, or handshake; use an established Noise construction.

### Interfaces

#### Produced — `X1` — Noise & QR Invitation Contract (`src/shared/phone/relayProtocol.ts`)
- **Library & Handshake:** Selected in `relay-01` security review (established Noise implementation running in both Electron Node 20 and browser, e.g., over `libsodium-wrappers`). No custom cipher or handshake.
- **QR URL format:** `https://phone.<domain>/#v=<protocolVersion>&r=<routeId>&t=<pairingTicket>&k=<desktopPubKeyB64u>&s=<pairingSecretB64u>&l=<lang>`
  - Entire payload lives in the URL fragment (`#...`), never in path or query string.
  - `s` (independent ≥256-bit high-entropy pairing secret) is NEVER sent to the Worker.
  - PWA strips the fragment immediately via `history.replaceState` before network activity.
- **Verification code:** Short code derived deterministically from the authenticated Noise handshake transcript binding both static public keys, protocol version, role, and pairing secret.
- **Key storage note:** Standard Noise X25519 keys in JS/WASM are stored as extractable bytes in versioned IndexedDB; accepted and documented in `relay-01` because the PWA origin is already in the TCB.

#### Produced — `X2` — Outer Relay Wire Envelope & Multiplexing (`src/shared/phone/relayProtocol.ts`, `relay/`)
- **Desktop ↔ Worker WebSocket:** Multiplexed binary frames carrying an outer header `{ channelId: string /* 'pair' | channelId */, kind: 'data' | 'open' | 'close' | 'error', payload?: Uint8Array }` (compact binary framing with strict max frame size ≤ `PHONE_LIMITS.relayFrameBytes`).
- **Phone ↔ Worker WebSocket:** Single-channel binary frames; the Worker/DO tags frames with the phone's `channelId` (or `'pair'`) from the WebSocket attachment when forwarding to the desktop, and strips/routes by `channelId` when forwarding desktop → phone. Never broadcasts between phones.
- **Liveness:** Edge-handled `setWebSocketAutoResponse` ping/pong (`"ping"` → `"pong"` text or control frame) without waking the DO. Application-level `beat` frames are removed.

#### Existing Interfaces Modified
- `src/shared/phone/protocol.ts`: `PHONE_PROTOCOL`, `readFromPhone`, `readFromOffice`.
- `src/shared/phone/limits.ts`: `PHONE_LIMITS`.

## Verification

- Run `npm run typecheck` and `node --test test/phone-relay-crypto.test.cjs test/phone-protocol.test.cjs`.
- Verify tests cover:
  - Pairing succeeds with matching desktop public key and QR secret, and yields identical verification codes on both sides.
  - Pairing fails when desktop public key, QR secret, or role mismatches.
  - Transport decrypt fails on bit-flipped ciphertext, replayed frame, reordered frame, or wrong channel binding.
  - Outer envelope rejects oversized frames (`> relayFrameBytes`) and unknown frame kinds.
  - QR parser rejects missing/malformed fragment parameters or query-string credentials.
  - Protocol version negotiation rejects downgraded or unsupported versions.
- Run `npm run test:focused` to confirm no regressions in existing phone tests.

## Completion Criteria

- [x] `docs/architecture/phone-relay-crypto.md` records the Noise library choice, handshake patterns, verification-code derivation, and IndexedDB key-storage review.
- [x] `src/shared/phone/noise.ts` and `src/shared/phone/relayProtocol.ts` compile cleanly under both `tsconfig.node.json` and `tsconfig.web.json`.
- [x] All unit tests in `test/phone-relay-crypto.test.cjs` and existing `npm run test:focused` pass.
- [x] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record

- **Implementation commit:** `1fe717de932833ce898724e39b7d8688c2acc083` (`1fe717d`)
- **Decisions & notes for downstream steps:**
  - Selected `libsodium-wrappers` (`^0.8.4`, already installed) with spec-exact Noise Rev. 34 `25519_ChaChaPoly_BLAKE2b` in `src/shared/phone/noise.ts` (no new dependencies added). Callers must `await readyNoise()` before synchronous Noise calls.
  - Selected `Noise_IKpsk1_25519_ChaChaPoly_BLAKE2b` for initial QR pairing (so desktop rejects wrong QR secret `psk` on `msg1` before sending `msg2` or displaying a verification code) and `Noise_KK_25519_ChaChaPoly_BLAKE2b` for reconnects (binding `channelId`, `routeId`, `protocolVersion`, and mode `'pair' | 'session'` in the length-prefixed prologue).
  - Verification code is a 6-digit uniform code (`000000`–`999999`) derived locally on both sides from the 64-byte Noise handshake hash `h` via rejection sampling over domain-separated `BLAKE2b-256("office-species-verify-v1" || h)`.
  - `PHONE_LIMITS` adds `relayFrameBytes: 262_144`, `relayBackoffMinMs: 1_000`, `relayFirstWaitMaxMs: 5_000` (added in relay-11), `relayBackoffMaxMs: 60_000`, `relayPendingBytes: 1_048_576`; `test/phone-protocol.test.cjs` contract assertion updated to include those 4 fields.
  - Inner protocol version negotiation adds optional `v` / `minV` fields on `hello`, `welcome`, `auth`, and `pair`, plus `negotiatePhoneVersion()` and `verifyNegotiatedWelcome()` in `src/shared/phone/protocol.ts`, keeping existing `readFromPhone` / `readFromOffice` callers compatible.
- **Verification commands:**
  - `node --test test/phone-relay-crypto.test.cjs` (Red phase, before implementation): `exit 1` (failed as expected on missing `src/shared/phone/noise.ts`).
  - `npm run typecheck` (`tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json`): `exit 0`.
  - `node --test test/phone-relay-crypto.test.cjs test/phone-protocol.test.cjs`: `exit 0` (`28/28` passed, `0` failed).
  - `npm run check:locales`: `exit 0` (`en` and `ja` supported: `0` wrong, `0` missing).
  - `npm run build` (`electron-vite build && npm run build:phone && npm run copy:main-assets`): `exit 0`.
  - `npm run test:focused > /tmp/relay-01-final-test.log 2>&1; echo "exit $?"`: `exit 0` (`tests 2920`, `pass 2913`, `fail 0`, `skipped 7`, `cancelled 0`, after running `node tools/ensure-pty-perms.cjs` in worktree `node_modules`).
