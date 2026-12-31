# relay-04: Desktop Sealed Store, Relay Enrollment & Pairing

- **Step ID:** `relay-04` (Stage 2a)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** `src/main/phone/devices.ts` upgraded to store versioned relay credentials and Noise keys inside the existing `safeStorage` sealed store, generate single-use 2-minute QR invitations with high-entropy pairing secrets, enforce one pending candidate at a time, support explicit `replaceId` in `confirm()`, and rotate routing credentials on full reset.

## Requirements & Context

Covers `R4` (desktop Noise identity, single-use invitation with ≥256-bit secret, verification code, atomic consumption, one pending candidate), `R5` (5-device cap, View-only default, renameable label, explicit "Replace existing phone" revoking prior identity, immediate local revocation, full reset rotating routing credentials).

### Applicable Shared Constraints

- **`C-E2E` (End-to-end encryption & relay threat model):** Treat the relay as able to observe metadata, drop, reorder, duplicate, or inject frames. It must never read office content or impersonate a paired device. Only opaque routing fields belong outside the Noise channel. Never design a custom cipher or handshake.
- **`C-STORAGE` (Browser & desktop persistence boundaries):** Store desktop secrets in the existing `safeStorage`-backed sealed store (`<userData>/phone/secrets.json`, preserving Linux `ownSealOnly`). Store `{ routeId, desktopPublicKey, deviceId, ... }` and `SavedView` (without approval actions via `withoutActions()`) in a versioned IndexedDB record on the PWA (one paired desktop per phone in v1). Restrict Service Worker Cache Storage to static assets only. Keep terminals, transcripts, diffs, arbitrary files, and approval contents out of browser caches.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** `relay-01` (`src/shared/phone/noise.ts`, `src/shared/phone/relayProtocol.ts`).
- **Prerequisites:** Existing `src/main/phone/devices.ts`, `src/main/sealedStore.ts`, and `test/phone-devices.test.cjs`.

## Scope & Implementation Guidance

### Affected Paths
- **Update:** `src/main/phone/devices.ts`:
  - Extend `PhoneKeys` with `relay?: PhoneRelayConfig` (version 2) alongside existing `push` VAPID keys; keep `chain` optional until Stage 6 cleanup so existing tests/migration remain clean.
  - Extend `PhoneDevice` with `channelId: string` and `renewalTokenHash?: string`.
  - Preserve `safeStorage` sealing, shared save stamp across `phone:devices` and `phone:keys`, and Linux `ownSealOnly` protection.
  - Add invitation lifecycle for relay pairing:
    - `newInvitation(pairingTicket: string, lang: string): { url: string; secret: Uint8Array; until: number }` (2-minute TTL, ≥256-bit random secret, invalidates any prior invitation and pending candidate).
    - `beginCandidate(phone: { publicKey: string; kind: PhoneKind; verificationCode: string }): { request: string; check: string } | null` (only one pending candidate at a time; fails if expired or cancelled).
    - `confirm(request: string, name: string, options?: { replaceId?: string }): PhoneDevice | null`:
      - Consumes the invitation atomically.
      - Always grants `can: []` (View only) on new pairing; never silently duplicates permissions from a replaced phone unless explicitly preserved? **Design rule:** "Never silently duplicate permissions" — start replaced/new pairing as View only (`can: []`) and emit `'removed'` for the replaced device ID so its session & relay channel are immediately revoked.
      - Enforces the 5-device cap (allows confirmation when `list().length === 5` ONLY if `replaceId` or matching `publicKey` replaces an existing slot).
    - `decline(request: string)` / `endCode()`: invalidates the invitation immediately.
    - `rotateRelay()`: revokes all devices, clears pending invitations, and clears/rotates `PhoneRelayConfig` for full reset.
- **Update:** `test/phone-devices.test.cjs` — add unit tests for relay config persistence, 2-minute invitation expiry, single pending candidate, `confirm(..., { replaceId })` at 5-device limit, immediate revocation on mismatch/decline, keyring-unavailable (`no-sealing`) refusal, and `rotateRelay()`.

### Exclusions
- Do not delete `chain` or legacy migration logic yet (`relay-11` handles legacy removal).
- Do not perform network/HTTP calls inside `devices.ts` (keep it Electron-free and IO-free except the sealed file).

### Interfaces

#### Produced — `X4` — Desktop Sealed Store & Pairing API (`src/main/phone/devices.ts`)
- `PhoneRelayConfig`: `{ version: 2; routeId: string; desktopPublicKey: string; desktopSecretKey: string; desktopToken: string; relayOrigin: string; pwaOrigin: string }` stored inside sealed `PhoneKeys` (`phone:keys`).
- `PhoneDevice` (v2): preserves `id`, `name`, `kind`, `publicKey` (Noise static public key), `can`, `pairedAt`, `lastSeen`, `alerts`, and adds `channelId: string`, `renewalTokenHash?: string`.
- `DeviceStore.confirm(request: string, name: string, options?: { replaceId?: string }): PhoneDevice | null`:
  - Atomically consumes the single-use invitation and creates the new device (or replaces `replaceId` / matching `publicKey`, revoking the prior identity and emitting removal/replacement change events).
  - Enforces max 5 paired devices.
- `DeviceStore.rotateRelay(): void`: Clears all pending invitations, revokes all devices, and rotates routing/desktop relay identity on full reset.

#### Consumed — `X1` — Noise & QR Invitation Contract (`src/shared/phone/relayProtocol.ts`)
- QR URL format and verification-code derivation (see `index.md` `X1` unchanged).

## Verification

- Run `npm run typecheck` and `node --test test/phone-devices.test.cjs`.
- Verify:
  - Saving and reloading from disk restores `PhoneRelayConfig` and v2 `PhoneDevice` entries intact.
  - Confirming with `replaceId` removes the prior device ID, assigns a fresh `channelId`, sets `can: []` (View only), and works when 5 phones are already paired.
  - Declining a verification-code mismatch invalidates the invitation so no second attempt can reuse it.
  - Keyring unavailable (`cipher().available() === false`) leaves `state() === 'no-sealing'` and refuses pairing/saves.

## Completion Criteria

- [x] `src/main/phone/devices.ts` implements `X4` while remaining Electron-free.
- [x] All unit tests in `test/phone-devices.test.cjs` pass on macOS (51/51 pass; Linux `ownSealOnly`/`basic_text` behaviors covered in unit tests via backend mocks, full Linux host run pending Linux CI).
- [x] `npm run typecheck` passes cleanly.
- [x] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record

- **Implementation commits:** `1cd7dcd`, `914f8bb` (`src/main/phone/devices.ts`, `test/phone-devices.test.cjs`)
- **What was implemented:**
  - Extended `PhoneKeys` with `relay?: PhoneRelayConfig` (`version: 2`, `routeId`, `desktopPublicKey`, `desktopSecretKey`, `desktopToken`, `relayOrigin`, `pwaOrigin`) while preserving `push` and optional `chain`.
  - Extended `PhoneDevice` with `channelId: string` (generated on `confirm()`) and `renewalTokenHash?: string`, validating shapes on sealed `read()`.
  - Added `newInvitation(pairingTicket, lang)` (2-minute TTL, ≥256-bit random non-zero secret, `X1` URL fragment encoding via `encodeRelayInvitation`, invalidating any prior invitation/code/pending candidate), `beginCandidate(phone)` (single pending candidate at a time, 2-minute expiry check, exact base64url validation via `decodeBase64UrlExact`), `confirm(request, name, { replaceId })` (atomic invitation consumption, View-only `can: []`, explicit `replaceId` replacement at 5-device cap emitting `'removed'` before `'added'`), `decline(request)`/`endCode()` invalidating active invitations immediately, and `rotateRelay()` revoking all devices, clearing pending invitations, and clearing `keys.relay` (including deferred wipe when sealing is temporarily unavailable).
  - Removed stable device IDs (`device.id` / `id`) from all log lines in `src/main/phone/devices.ts` (`[phone] paired`, `[phone] removed`, `[phone] permitted: ...`, `[phone] renamed`, `[phone] rotated relay`) to satisfy `C-LOGGING`.
- **Verification commands & exit codes (run on macOS after final code edit `914f8bb`):**
  - `npm run typecheck && npm run check:locales && node --test test/phone-devices.test.cjs test/phone-wiring.test.cjs` → exit `0` (`typecheck:node` and `typecheck:web` passed; `check:locales` passed for `en` and `ja`; `101/101` tests passed across `test/phone-devices.test.cjs` and `test/phone-wiring.test.cjs`, including assertions that `device.id` never appears in logs and malformed `publicKey` values are rejected in `beginCandidate()`).
- **Prior verification commands & exit codes (from `1cd7dcd`):**
  - `npm run typecheck && npm run check:locales && node --test --test-timeout=180000 test/phone-*.test.cjs` → exit `1` (`typecheck` passed, `check:locales` passed for `en`/`ja`, 890/890 non-app `phone-*.test.cjs` tests passed; `test/phone-app.test.cjs` timed out at 180s under concurrent load as expected).
  - `node --test --test-timeout=180000 test/phone-app.test.cjs && npm run build` → exit `0` (`34/34` pass in `test/phone-app.test.cjs`; `electron-vite build`, `build:phone`, `copy:main-assets` all succeeded).
  - `node --test --test-timeout=180000 test/phone-alerts.test.cjs test/phone-commands.test.cjs test/phone-devices.test.cjs test/phone-protocol.test.cjs test/phone-relay-crypto.test.cjs test/phone-server.test.cjs test/phone-wiring.test.cjs` → exit `0` (`330/330` pass).
- **Deviations / notes for later steps (`relay-05`, `relay-07`):**
  - `newInvitation` passes `{ allowInsecureLocalhost: true }` to `encodeRelayInvitation` so local stand-in testing on `http://localhost` / `http://127.0.0.1` works in Phase 3 while still rejecting all non-HTTPS non-localhost origins.
  - `rotateRelay()` clears `keys.relay` (`undefined`) rather than inventing fake `routeId`/`desktopToken` values since `devices.ts` is IO-free; `relay-05`/`relay-07` should generate a fresh X25519 keypair and re-register via `POST /v1/register` when `keys().relay` is `undefined`.
