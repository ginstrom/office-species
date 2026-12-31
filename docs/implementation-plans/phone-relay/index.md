# Phone Relay: Implementation Plan

> **Changed on 31 December 2026:** native apps replace the hosted web app. See the [design](../../designs/phone-relay.md) and the [native phone plan](../native-phone/index.md).
>
> - **Still in use:** relay-01, 02, 04, 05, 07, 09 and 10b, and from relay-10 and relay-11 the command checks, the admission limits and the removal of the old phone access.
> - **Replaced:** relay-06 (web app), relay-08 (Web Push), the hosted-code sign-off in relay-10, and the web app's deployment in relay-11.
> - **Still open:** the relay's checks with real phones in relay-03. They move to phase 1 of the native plan.

Replaces NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.officespecies.com`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.officespecies.com`). Desktop and phone both connect outbound; the desktop remains the authority for every action.

- **Confirmed domains (`officespecies.com`):**
  - **Staging:** `relay-staging.officespecies.com` (Worker) · `phone-staging.officespecies.com` (Pages)
  - **Production:** `relay.officespecies.com` (Worker) · `phone.officespecies.com` (Pages)
- **Source design:** [phone-relay.md](../../designs/phone-relay.md) (31 December 2026)
- **Prior phone reference:** [docs/phone.md](../../phone.md)
- **Plan folder:** `docs/implementation-plans/phone-relay/`

## Changed on 31 December 2026: native apps replace the hosted web page

Ryan decided that native iOS and Android apps replace the hosted phone web page, so that a compromise of our hosting can't compromise a computer. **Where the rest of this plan says otherwise, this section wins.**

- **The relay stays:** the Worker and the desktop's side of it.
- **Stopped, because the hosted page is being replaced:** its deployment on Cloudflare Pages, the service worker rollback drill, the hosted docs and guides, and the sign-off of the hosted code. That sign-off was never given.
- **Waits for the native apps:** the user guides, the README and the changelog; the checks on real phones and the novice pilot; the old-version check; converting `tools/live-approval.cjs`; and approvals from a phone, which stay off (`REMOTE_APPROVALS` is `false`).
- **Still open for the relay itself:** the access-log and idle-cost checks on staging, a production deploy, and the Linux runs.
- 0.2.0 waits for the native apps. Their design isn't part of this plan.
- The relay runs on staging since 31 December 2026, deployed from the native apps' branch with this branch's Worker as of `4209590`. Production was never deployed. Later Worker changes read what staging has stored.

## Scope

1. **Stage 1 (Feasibility):** Security review and Noise selection, shared wire/multiplexing contracts, new `relay/` Cloudflare Worker + SQLite Durable Object package, hosted staging test PWA, and real-device cellular/hibernation/access-log/24-hour idle cost gate.
2. **Stage 2 (Read-only pilot):** Versioned desktop sealed device store and pairing flow, outbound multiplexed desktop relay client feeding `sessions.ts`, hosted PWA pairing + live read-only office view + stale offline view, Settings UI (EN/JA), and 5-user novice pilot gate.
3. **Stage 3 (Alerts):** Desktop-originated Web Push targeting the fixed hosted PWA origin, redirect/private-IP rejection, iOS Add-to-Home-Screen enrollment and desktop "Replace existing phone" flow, locked-screen verification on iPhone and Android.
4. **Stage 4 (Instructions):** Desktop-only instructions toggle, payload-hashed `CommandRow` receipts in `commands.jsonl`, execution-time grant/office recheck, and `ask` reconciliation across disconnect and restart without duplicate execution.
5. **Stage 5 (Approvals):** Separate desktop-only approvals toggle (requiring instructions + desktop-user warning), strict binding/replay/expiry/race rejection, and explicit hosted-code deployment security sign-off.
6. **Stage 6 (Cutover):** Public admission controls (per-IP rate limits, per-route caps, daily global registration circuit breaker, 50%/75%/90% budget warnings), versioned desktop upgrade migration, removal of legacy NetBird/LAN/cert modules and `@peculiar/*` dependencies, Cloudflare Pages deployment of `build:phone`, and documentation updates.

## Shared Constraints

Copy every applicable constraint word for word into each task file:

- **`C-E2E` (End-to-end encryption & relay threat model):** Treat the relay as able to observe metadata, drop, reorder, duplicate, or inject frames. It must never read office content or impersonate a paired device. Only opaque routing fields belong outside the Noise channel. Never design a custom cipher or handshake.
- **`C-HIBERNATION` (Hibernation-safe liveness & cost budget):** Use Cloudflare WebSocket Hibernation API with `setWebSocketAutoResponse` ping/pong (handled at the edge without waking the Durable Object). Remove the 15-second `beat`/`front` loop; send `front` only on actual visibility transitions. Avoid periodic DO timers and per-frame storage. Target ≤500 inbound frames/day/installation on Workers Free.
- **`C-ORIGINS` (Separate origins without cross-origin cookies):** Deploy PWA (Cloudflare Pages, `phone.<domain>`) and relay (Worker, `relay.<domain>`) on separate origins with independent staging and production domains, secrets, and namespaces. Do not use cross-origin `HttpOnly` cookies. Validate the exact `Origin` header at the Worker; pass short-lived phone admission tickets via `Sec-WebSocket-Protocol` and desktop tickets via `Authorization` header.
- **`C-STORAGE` (Browser & desktop persistence boundaries):** Store desktop secrets in the existing `safeStorage`-backed sealed store (`<userData>/phone/secrets.json`, preserving Linux `ownSealOnly`). Store `{ routeId, desktopPublicKey, deviceId, ... }` and `SavedView` (without approval actions via `withoutActions()`) in a versioned IndexedDB record on the PWA (one paired desktop per phone in v1). Restrict Service Worker Cache Storage to static assets only. Keep terminals, transcripts, diffs, arbitrary files, and approval contents out of browser caches.
- **`C-SAFETY` (Authority, grants & extra floors):** Phone access stays off until enabled. Desktop remains authority for every action and continues working independently during any relay outage. Start each session read-only until desktop authentication and a fresh snapshot complete. Keep extra floors disabled (`host.floor`). Never automatically resubmit an instruction whose confirmation was lost.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.
- **`C-GATES` (Stage gates & security sign-off):** Do not advance past Stage 1 until real-device cellular, hibernation wake, access-log check, and 24-hour idle cost are recorded. Keep approvals disabled until Stage 5 hosted-code deployment controls receive explicit sign-off.

## Cross-Step Contracts

Task files that produce or consume a contract MUST copy the relevant contract block unchanged.

### `X1` — Noise & QR Invitation Contract (`src/shared/phone/relayProtocol.ts`)
- **Library & Handshake:** Selected in `relay-01` security review (established Noise implementation running in both Electron Node 20 and browser, e.g., over `libsodium-wrappers`). No custom cipher or handshake.
- **QR URL format:** `https://phone.<domain>/#v=<protocolVersion>&r=<routeId>&t=<pairingTicket>&k=<desktopPubKeyB64u>&s=<pairingSecretB64u>&l=<lang>`
  - Entire payload lives in the URL fragment (`#...`), never in path or query string.
  - `s` (independent ≥256-bit high-entropy pairing secret) is NEVER sent to the Worker.
  - PWA strips the fragment immediately via `history.replaceState` before network activity.
- **Verification code:** Short code derived deterministically from the authenticated Noise handshake transcript binding both static public keys, protocol version, role, and pairing secret.
- **Key storage note:** Standard Noise X25519 keys in JS/WASM are stored as extractable bytes in versioned IndexedDB; accepted and documented in `relay-01` because the PWA origin is already in the TCB.

### `X2` — Outer Relay Wire Envelope & Multiplexing (`src/shared/phone/relayProtocol.ts`, `relay/`)
- **Desktop ↔ Worker WebSocket:** Multiplexed binary frames carrying an outer header `{ channelId: string /* 'pair' | channelId */, connection: number, kind: 'data' | 'open' | 'close' | 'error', payload?: Uint8Array }` (compact binary framing with strict max frame size ≤ `PHONE_LIMITS.relayFrameBytes`).
- **Phone ↔ Worker WebSocket:** Single-channel binary frames; the Worker/DO tags frames with the phone's `channelId` (or `'pair'`) from the WebSocket attachment when forwarding to the desktop, and strips/routes by `channelId` when forwarding desktop → phone. Never broadcasts between phones.
- **Connection number:** Envelope version `0x02` carries a 6-byte number after `channelId`, in both directions. The relay gives every socket it accepts a higher one and keeps it in the socket attachment. The relay and the desktop drop `data`, `close` and `error` frames whose number isn't the channel's current one. The desktop only echoes it.
- **Liveness:** Edge-handled `setWebSocketAutoResponse` ping/pong (`"ping"` → `"pong"` text or control frame) without waking the DO. Application-level `beat` frames are removed.

### `X3` — Relay HTTP & Upgrade Admission API (`relay/`)
- `POST /v1/register`: Registers a new installation, returning `{ routeId, desktopToken, expiresAt }`. Stage 1–5 gated by single-use beta invite header (`X-Invite-Code`); Stage 6 replaced by per-IP rate limits, per-route caps, and daily global registration circuit breaker.
- `POST /v1/tickets`: Authenticated by `Authorization: Bearer <desktopToken>` (or renewal credential hash match). Mints short-lived, role-scoped admission tickets bound to `{ routeId, role: 'desktop' | 'pair' | 'phone', channelId, exp }`.
- `POST /v1/channels/:channelId/revoke`: Authenticated by desktop; revokes channel renewal grant in DO and immediately closes any active socket on that channel.
- `POST /v1/reset`: Authenticated by desktop; closes all sockets, clears channel grants, and rotates desktop routing credentials.
- `GET /v1/ws/desktop?route=<routeId>`: Upgrade requires `Authorization: Bearer <desktopTicket>`.
- `GET /v1/ws/phone?route=<routeId>`: Upgrade validates exact `Origin` header (`https://phone.<domain>`) and short-lived phone/pairing admission ticket passed via `Sec-WebSocket-Protocol: officespecies-v1, ticket.<ticket>` (Worker echoes `officespecies-v1`).

### `X4` — Desktop Sealed Store & Pairing API (`src/main/phone/devices.ts`)
- `PhoneRelayConfig`: `{ version: 2; routeId: string; desktopPublicKey: string; desktopSecretKey: string; desktopToken: string; relayOrigin: string; pwaOrigin: string }` stored inside sealed `PhoneKeys` (`phone:keys`).
- `PhoneDevice` (v2): preserves `id`, `name`, `kind`, `publicKey` (Noise static public key), `can`, `pairedAt`, `lastSeen`, `alerts`, and adds `channelId: string`, `renewalTokenHash?: string`.
- `DeviceStore.confirm(request: string, name: string, options?: { replaceId?: string }): PhoneDevice | null`:
  - Atomically consumes the single-use invitation and creates the new device (or replaces `replaceId` / matching `publicKey`, revoking the prior identity and emitting removal/replacement change events).
  - Enforces max 5 paired devices.
- `DeviceStore.rotateRelay(): void`: Clears all pending invitations, revokes all devices, and rotates routing/desktop relay identity on full reset.

### `X5` — Desktop Relay Client ↔ Sessions Interface (`src/main/phone/relayClient.ts`, `src/main/phone/sessions.ts`)
- Preserves `sessions.ts` `Link` interface (`send(text)`, `end()`, `drop()`, `buffered()`) and `Connection` (`receive(text)`, `broke()`, `closed()`).
- `relayClient.ts` owns outbound WebSocket lifecycle, jittered exponential backoff (1s–60s), ticket refresh, outer frame multiplexing, and per-channel Noise encryption/decryption, exposing one virtual `Link` per active phone/pairing channel to `sessions.ts`.
- Inner protocol (`src/shared/phone/protocol.ts`) adds explicit `version` negotiation in `hello` / `welcome` (rejecting downgrades and incompatible versions) and drops `beat` liveness handling; `front` is sent only on visibility change.

### `X6` — PWA Versioned IndexedDB Record (`src/phone/storage.ts`)
- IndexedDB database `office-species-phone`, versioned schema `v2`:
  - `pairing` store (single record key `'current'` in v1): `{ schemaVersion: 2, routeId: string, desktopPublicKey: string, deviceId: string, channelId: string, devicePublicKey: string, deviceSecretKey: string, channelTicket?: string, renewalToken?: string, pairedAt: number, pwaOrigin: string }`.
  - `view` store (key `'last'`): `{ savedAt: number, view: PhoneSnapshot /* sanitized with withoutActions() */ }`.
  - `prefs` store: minimal UI preferences (language, alert opt-in state).
- Service Worker (`src/phone/sw.js`) caches static build assets ONLY; never caches API responses, WebSocket payloads, or office state.

### `X7` — Desktop Settings IPC Contract (`src/shared/phoneDesk.ts`)
- Replaces `address`, `own`, `vpn`, `fingerprint`, `setup` (LAN/cert setup) with relay-oriented fields on `PhoneState`:
  - `relayStatus: 'off' | 'connecting' | 'connected' | 'reconnecting' | 'unavailable' | 'quota-exceeded' | 'error'`
  - `pairing: { url: string; qr: string; until: number } | null` (2-minute QR with Cancel & Refresh)
  - `waiting: { request: string; check: string; kind: PhoneKind; suggestedName: string } | null`
  - `phones: PhoneRow[]` (with `can`, `connected`, `alerts`)
  - `floor: boolean` (kept disabled on extra floors), `sealing`, `always`, `approvalsAtDesk`
- IPC actions: `phone:enable` (with pilot invite code in Stage 2–5), `phone:disable`, `phone:newCode` / `phone:cancelCode`, `phone:confirm({ request, name, replaceId? })`, `phone:decline(request)`, `phone:permit(id, can)`, `phone:rename(id, name)`, `phone:remove(id)`, `phone:reset()`.
- For the title bar's button (from main, PR #90): `phone:glance` (asks nothing of the keychain while access is off). A problem is `error`, or `relayStatus` `unavailable`, `quota-exceeded` or `error`.
- Test alert (from main, PR #90): `phone:testAlert(id)`, with its result in `PhoneState.test: { phone; state: 'waiting' | 'sent' | 'opened' | 'failed' } | null`. It opens the registered `pwaOrigin`, as ordinary alerts do.

### `X8` — Command Receipt Payload Hash (`src/main/phone/commandRecord.ts`, `src/main/phone/commands.ts`)
- `CommandRow` adds `payloadHash?: string` (SHA-256 hex of canonical JSON of `{ a, on, text, tool, decision, digest, asked }` without storing raw message text).
- On duplicate `(device, id)`:
  - If `payloadHash` differs from stored `CommandRow.payloadHash`, reject immediately with `stage: 'refused', reason: 'invalid'` and never dispatch.
  - If `payloadHash` matches, return the stored receipt without re-dispatching.

## Tasks

| ID | Task File | Stage | Outcome | Depends on | Status |
|---|---|---|---|---|---|
| relay-01 | [01-crypto-and-wire-contract.md](01-crypto-and-wire-contract.md) | 1a | Noise library & handshake selected/reviewed; shared outer envelope, QR fragment format & protocol versioning defined | none | done (`1fe717d`) |
| relay-02 | [02-cloudflare-relay-package.md](02-cloudflare-relay-package.md) | 1b | Standalone `relay/` Cloudflare Worker + SQLite `InstallationDO` with hibernation, admission tickets, rate limits & local tests | relay-01 | done (`e5518f5`) |
| relay-03 | [03-stage1-feasibility-harness.md](03-stage1-feasibility-harness.md) | 1c | Staging hosted test PWA + real iPhone/Android cellular, hibernation wake, access-log & 24h idle cost exit gate | relay-01, relay-02 | in progress (`080bafe`) |
| relay-04 | [04-desktop-devices-and-pairing.md](04-desktop-devices-and-pairing.md) | 2a | Versioned desktop sealed store for relay credentials, QR invitations, verification codes, `replaceId` confirm & full reset | relay-01 | done (`914f8bb`) |
| relay-05 | [05-desktop-relay-client-and-sessions.md](05-desktop-relay-client-and-sessions.md) | 2b | Desktop outbound multiplexed Noise relay client feeding `sessions.ts`, hibernation-safe liveness & malicious-relay tests | relay-01, relay-02, relay-04 | done (`1090ed6`) |
| relay-06 | [06-pwa-read-only-and-pairing.md](06-pwa-read-only-and-pairing.md) | 2c | Hosted PWA pairing (tap Connect, fragment strip), versioned IndexedDB, read-only live/stale view, static-only SW & Pages deploy | relay-01, relay-03 | done (`e7874f9`) |
| relay-07 | [07-desktop-wiring-and-settings.md](07-desktop-wiring-and-settings.md) | 2d | Desktop lifecycle wiring (`index.ts`), `phoneDesk.ts`, EN/JA Settings UI & Stage 2 5-tester novice pilot exit gate | relay-05, relay-06 | done (`febc6ee`; novice pilot deferred to Phase 4) |
| relay-08 | [08-alerts-web-push.md](08-alerts-web-push.md) | 3 | Web Push targeting fixed hosted PWA origin, redirect rejection, iOS Home Screen + Replace flow & locked-screen verification | relay-07 | done (`5e0e883`; real-phone locked-screen check deferred to Phase 4) |
| relay-09 | [09-instructions-and-command-safety.md](09-instructions-and-command-safety.md) | 4 | Desktop-only instructions switch, `payloadHash` on `CommandRow`, execution-time rechecks & disconnect/restart recovery | relay-07 | done (`06726d8`; macOS verified, Linux CI pending) |
| relay-10 | [10-approvals-and-security-signoff.md](10-approvals-and-security-signoff.md) | 5 | Separate approvals switch, strict replay/expiry/race rejection & explicit hosted-code deployment security sign-off | relay-08, relay-09 | done (`d64cb70`, `fd27342`; approvals off until sign-off; Linux CI pending) |
| relay-10b | [10b-channel-connection-numbers.md](10b-channel-connection-numbers.md) | 5 | Connection number on relay channel frames, so a late frame can't close a new connection; re-arm test and one-shot ticket fix | relay-10 | done (`fdd18de`) |
| relay-11 | [11-cutover-admission-and-cleanup.md](11-cutover-admission-and-cleanup.md) | 6 | Public admission controls, upgrade migration, legacy NetBird/LAN/cert deletion, Pages build cutover & updated docs | relay-10b | done for the relay and the desktop; the rest is replaced by the native apps or waits for them ([record](11-cutover-admission-and-cleanup.md#where-this-step-stands)) |

## Execution Order & Checkpoints

### Approved 4-Phase Testing Progression

1. **Phase 1 — Local stand-in & automated integration tests:** Build and verify the local Node stand-in relay (`relay/local/standin.mjs`) + automated integration tests (`relay/test/standin.test.mjs`) alongside the local Miniflare Worker tests (`relay/test/relay.test.ts` and `relay/test/feasibility.test.mjs`).
2. **Phase 2 — Local stand-in + emulators (`office-species-ios` & `office-species-android`):** Verify the feasibility PWA and local stand-in end-to-end on the iOS Simulator (`office-species-ios`) and Android Emulator (`office-species-android`) via `cd relay && npm run dev:local`.
3. **Phase 3 — Build & verify Stages 2–5 (`relay-04`..`relay-10`) locally:** Implement desktop store, relay client, hosted PWA, desktop settings UI, Web Push alerts, instructions, and approvals against the local stand-in relay and emulators (`dev-local.mjs --pwa-dir dist/phone`) so Stage 2–5 engineering is not blocked on Cloudflare staging hardware.
4. **Phase 4 — Staging deploy & physical-device gates before Stage 6 cutover:** Deploy to `relay-staging.officespecies.com` and `phone-staging.officespecies.com`, complete physical iPhone & Android checks (Stage 1 cellular/hibernation/access-log/24h idle cost, Stage 2 novice pilot, Stage 3 locked-screen Web Push) and Stage 5 hosted-code deployment security sign-off before Stage 6 production cutover (`relay-11` on `relay.officespecies.com` / `phone.officespecies.com`).

### Step Dependency & Checkpoint Order

1. **Stage 1 (Feasibility):** `relay-01` → `relay-02` → `relay-03` (Phases 1 & 2 locally; Phase 4 staging/hardware gate before production rollout).
   - **Checkpoint 1 (Stage 1 Gate):** After `relay-03` Phase 4 staging run. Real iPhone & Android over cellular pass hibernate/wake, network handoff, Worker deploy reconnect, `Sec-WebSocket-Protocol` access-log exclusion, and 24-hour idle cost measurement. (Local development of Stages 2–5 proceeds in Phase 3 against `relay/local/standin.mjs` + emulators.)
2. **Stage 2 (Read-only pilot):**
   - Parallel group A: `relay-04` (desktop store) and `relay-06` (PWA) can run in parallel (`relay-04` depends on `relay-01`; `relay-06` builds on `relay-03` local/emulator harness).
   - Then `relay-05` (desktop relay client & sessions, including fault-injection tests against `standin.mjs`), then `relay-07` (desktop wiring & Settings UI).
   - **Checkpoint 2 (Stage 2 Gate):** After `relay-07` (emulator verification in Phase 3; 5-tester novice pilot over cellular on staging in Phase 4: ≥4 see live status within 60 seconds; expired QR, wrong code, and revoked phone fail safely).
3. **Stages 3 & 4 (Alerts & Instructions):**
   - Parallel group B: `relay-08` (Web Push alerts) and `relay-09` (instructions & command safety) can run in parallel after `relay-07`.
   - **Checkpoint 3 (Stage 3 & 4 Gates):** Locked-screen alerts verified on physical iPhone & Android (`relay-08`, Phase 4); disconnect-after-dispatch produces zero duplicate jobs across reconnect and desktop restart (`relay-09`).
4. **Stage 5 (Approvals):** `relay-10` after both `relay-08` and `relay-09`.
   - **Checkpoint 4 (Stage 5 Gate):** All replay/change/expiry/race/revocation tests pass AND hosted-code deployment security sign-off is recorded (Phase 4 before cutover).
5. **Stage 6 (Cutover):** `relay-10b`, then `relay-11` last (after all Phase 4 staging/device gates & Stage 5 sign-off pass).
   - **Checkpoint 5 (Release Gate):** Legacy ports 47820/47821 closed, legacy code & `@peculiar/*` removed, quotas/reconnect storm tested, desktop works during relay outage, macOS + Linux full test suites pass, production deployed on `relay.officespecies.com` / `phone.officespecies.com`.

## Requirement Mapping

| Req | Summary | Steps |
|---|---|---|
| R1 | Hosted PWA + Cloudflare relay, outbound-only, desktop authority, off by default, outage resilience | relay-02, relay-05, relay-06, relay-07, relay-11 |
| R2 | 1 SQLite DO per install, 1 desktop + 1 pair + 5 phones, Hibernation + `setWebSocketAutoResponse`, 1–60s backoff, bounds | relay-01, relay-02, relay-03, relay-05, relay-06 |
| R3 | Separate staging/prod & PWA/relay origins, exact `Origin`, `Sec-WebSocket-Protocol` tickets, pilot invite → public rate limits | relay-02, relay-03, relay-06, relay-11 |
| R4 | QR fragment secret (never sent to Worker, stripped), Noise E2E review/impl, verification code, replay/downgrade rejection, IndexedDB keys | relay-01, relay-04, relay-05, relay-06 |
| R5 | ≤60s Connect flow, 2-min QR, tap Connect, desktop confirm/rename/Replace, 1 desktop/phone, 5-phone cap, revoke & reset | relay-04, relay-06, relay-07 |
| R6 | Live read-only view, stale offline `SavedView` (no actions), static-only SW, drop `askLanguage()`, error states, EN/JA | relay-06, relay-07 |
| R7 | Desktop Web Push, fixed PWA origin, allowlist + no redirects, iOS Home Screen + Replace flow, locked-screen delivery | relay-08 |
| R8 | Instructions switch, 7-step gate, `CommandRow.payloadHash`, execution-time recheck, `ask` reconciliation, `host.floor` | relay-09 |
| R9 | Approvals switch + warning, exact binding/replay/expiry/race checks, hosted-code deployment security sign-off | relay-10 |
| R10 | Workers Free cost budget, 24h idle measurement, privacy-safe aggregate metrics, access-log audit, 50/75/90% warnings, kill switch | relay-02, relay-03, relay-11 |
| R11 | Upgrade migration, remove NetBird/LAN/cert modules & `@peculiar/*`, Pages deploy, updated docs/README/cert-removal guide | relay-06, relay-11 |
| R12 | macOS & Linux tests, EN/JA, keyring unavailable, sleep, extra floors, competing phones, 1-version-old PWA, malicious relay test double | relay-05, relay-07, relay-08, relay-09, relay-10, relay-11 |

## Completion Criteria

Not met as written: see [the change of 31 December 2026](#changed-on-31-december-2026-native-apps-replace-the-hosted-web-page).

- All steps (`relay-01` through `relay-11`, with `relay-10b`) are marked `done` with commit hashes in this index and verification evidence in each task file's `Execution record`.
- All 6 stage exit gates in [phone-relay.md](../../designs/phone-relay.md) have recorded evidence (including physical iPhone & Android checks and Stage 5 hosted-code security sign-off).
- Full checks (`npm run typecheck`, `npm run test:focused`, `npm run check:locales`, plus `relay/` tests and `npm run build`) pass on both macOS and Linux.

## Implementer Guidance

- Engineers and reviewers open `index.md` only to check or update their step's status and commit hash; each task file is self-contained and carries all contracts and constraints needed.
- Record verification outputs, deviations, and blockers in the task file's `## Execution record` section.
- Include the step ID (e.g. `relay-04`) in commit messages so `git log --grep "relay-"` tracks progress cleanly.
