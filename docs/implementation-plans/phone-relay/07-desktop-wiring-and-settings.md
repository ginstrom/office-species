# relay-07: Desktop Wiring, Settings UI & Stage 2 Novice Pilot Gate

- **Step ID:** `relay-07` (Stage 2d — **Stage 2 Gate**)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** Desktop main process (`src/main/phone/index.ts`), IPC contract (`src/shared/phoneDesk.ts`), and Settings UI (`PhoneSection.tsx`, EN & JA) wired end-to-end to the Cloudflare relay client and read-only phone flow, verified across macOS, Linux, and the Stage 2 5-tester novice pilot over cellular.

## Requirements & Context

Covers `R1` (off until enabled, outage independence), `R5` (Connect a phone UX, Cloudflare + awake disclosure, 2-min QR with Cancel/Refresh, confirmation with renameable label and **Replace existing phone** selector, View-only default, remove & full reset), `R6` (EN/JA UI, live status), `R12` (macOS & Linux, keyring unavailable, computer sleep, extra floors disabled `host.floor`, competing phones, 1-version-old PWA).

### Applicable Shared Constraints

- **`C-SAFETY` (Authority, grants & extra floors):** Phone access stays off until enabled. Desktop remains authority for every action and continues working independently during any relay outage. Start each session read-only until desktop authentication and a fresh snapshot complete. Keep extra floors disabled (`host.floor`). Never automatically resubmit an instruction whose confirmation was lost.
- **`C-STORAGE` (Browser & desktop persistence boundaries):** Store desktop secrets in the existing `safeStorage`-backed sealed store (`<userData>/phone/secrets.json`, preserving Linux `ownSealOnly`). Store `{ routeId, desktopPublicKey, deviceId, ... }` and `SavedView` (without approval actions via `withoutActions()`) in a versioned IndexedDB record on the PWA (one paired desktop per phone in v1). Restrict Service Worker Cache Storage to static assets only. Keep terminals, transcripts, diffs, arbitrary files, and approval contents out of browser caches.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** `relay-05` (`relayClient.ts` & hibernation-safe `sessions.ts`), `relay-06` (hosted PWA read-only & pairing).
- **Prerequisites:** Staging relay (`relay-staging.<domain>`) and staging PWA (`phone-staging.<domain>`) deployed and reachable over cellular.

## Scope & Implementation Guidance

### Affected Paths
- **Update:** `src/shared/phoneDesk.ts`:
  - Implement `X7` (`PhoneState` with `relayStatus`, `pairing`, `waiting` including `suggestedName`, `phones`, `floor`, `sealing`; updated `PhoneError` variants for relay/invite/quota errors).
- **Update:** `src/main/phone/index.ts` and preload/IPC handlers:
  - Replace address selection, certificate generation, and local HTTPS server startup with `relayClient` lifecycle (off by default until user enables).
  - Preserve `host.floor` guard (extra floors never connect to the relay or pair phones), `safeStorage` keyring-unavailable handling, window notifications, and `powerMonitor` `suspend`/`resume` hooks (disconnect cleanly on sleep, reconnect immediately on wake).
  - Generate QR SVG locally from `DeviceStore.newInvitation()` (2-minute expiry with Cancel and Refresh).
  - Wire `phone:confirm({ request, name, replaceId? })`, `phone:decline`, `phone:remove`, and `phone:reset` (calling `rotateRelay()` + relay reset).
  - Keep instructions and approvals switches hidden or disabled in Stage 2 (new phones are strictly **View only**).
- **Update:** Settings UI (`PhoneSection.tsx` and related components) + `src/locales/en/app.json` & `src/locales/ja/app.json`:
  - Settings → Phone → **Connect a phone / スマホを接続**: clear disclosure that encrypted traffic travels through Cloudflare and the computer must stay awake.
  - Pilot beta invite code input on first enable (Stages 2–5).
  - 2-minute QR code with Cancel and Refresh buttons.
  - Confirmation prompt: “Does this code match the one on your phone?” with verification code, editable device label, and an explicit **Replace existing phone** dropdown/selector whenever paired phones already exist.
  - Paired phone list showing View-only status, connection badge, Rename, Remove, and Full Reset.
- **Update:** `test/phone-wiring.test.cjs` and `test/phone-settings.test.cjs` — cover enable/disable, extra floor disabled, keyring unavailable, sleep/wake reconnect, QR cancel/refresh, replace-existing-phone confirmation, remove, and reset.

### Exclusions
- Do not enable alerts, instructions, or approvals yet (`relay-08`, `relay-09`, `relay-10`).
- Do not delete legacy files (`addresses.ts`, `cert.ts`, `setupPage.ts`, `server.ts`) yet (`relay-11`).

### Interfaces

#### Produced — `X7` — Desktop Settings IPC Contract (`src/shared/phoneDesk.ts`)
- Replaces `address`, `own`, `vpn`, `fingerprint`, `setup` (LAN/cert setup) with relay-oriented fields on `PhoneState`:
  - `relayStatus: 'off' | 'connecting' | 'connected' | 'reconnecting' | 'unavailable' | 'quota-exceeded' | 'error'`
  - `pairing: { url: string; qr: string; until: number } | null` (2-minute QR with Cancel & Refresh)
  - `waiting: { request: string; check: string; kind: PhoneKind; suggestedName: string } | null`
  - `phones: PhoneRow[]` (with `can`, `connected`, `alerts`)
  - `floor: boolean` (kept disabled on extra floors), `sealing`, `always`, `approvalsAtDesk`
- IPC actions: `phone:enable` (with pilot invite code in Stage 2–5), `phone:disable`, `phone:newCode` / `phone:cancelCode`, `phone:confirm({ request, name, replaceId? })`, `phone:decline(request)`, `phone:permit(id, can)`, `phone:rename(id, name)`, `phone:remove(id)`, `phone:reset()`.

#### Consumed — `X4`, `X5`, `X6`
- `X4` `DeviceStore`, `X5` `relayClient` & `sessions`, `X6` hosted PWA pairing.

## Verification

- Automated: `npm run typecheck`, `npm run check:locales`, `node --test test/phone-wiring.test.cjs test/phone-settings.test.cjs`, and full `npm run test:focused` on macOS and Linux.
- **Stage 2 Exit Test (Novice Pilot):**
  - 5 novice testers unfamiliar with Office Species attempt setup over cellular without help.
  - Record time-to-live-office for each tester (gate: ≥4 of 5 see live agent status within 60 seconds).
  - Verify expired QR, wrong verification code (rejected on desktop), and revoked phone all fail safely with expected messages.
  - Verify EN and JA flows, computer sleep/wake, extra floor disabled, and desktop usability during a simulated relay outage.

## Completion Criteria

- [x] Desktop Settings → Phone connects through the relay and displays live read-only office on paired phones (verified locally against stand-in relay & `PhoneConnection`).
- [x] macOS automated suites (`typecheck`, `check:locales`, phone test suites, `build`) pass; Linux automated run & Stage 2 real-phone novice pilot deferred to Phase 4.
- [ ] Stage 2 exit test recorded in `Execution record` (deferred to Phase 4 staging deployment on real phones).
- [x] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record

- **Commit:** `febc6ee` (`relay-07: desktop relay lifecycle wiring, IPC contract, and EN/JA Settings UI`)
- **Automated verification (macOS, after final edit):**
  - `npm run typecheck` (`tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json`) — exit `0`
  - `npm run check:locales` — exit `0` (`en`: 0 wrong, 0 missing; `ja`: 0 wrong, 0 missing; no text hardcoded)
  - `node --test --test-timeout=60000 test/phone-wiring.test.cjs test/phone-settings.test.cjs test/phone-relay-client.test.cjs test/phone-devices.test.cjs test/phone-protocol.test.cjs test/phone-relay-crypto.test.cjs test/phone-app.test.cjs test/phone-app-screens.test.cjs` — exit `0` (`170/170` passed, `0` failed)
  - `node --test --test-timeout=60000 test/phone-commands.test.cjs test/phone-guide.test.cjs test/phone-text.test.cjs` — exit `0` (`86/86` passed, `0` failed)
  - `npm run build` (`electron-vite build && npm run build:phone && npm run copy:main-assets`) — exit `0`
- **Deviations & integration notes:**
  - Updated `src/main/phone/relayClient.ts` `start()` guard so `running` is not set to `true` before checking `store.state() !== 'ready' || !store.keys().relay`.
  - Moved `OwnCertificateChoice` into `src/main/phone/officeFile.ts` temporarily so untouched legacy modules continue compiling until `relay-11` removes them.
  - Added `OFFICE_SPECIES_RELAY_ORIGIN` and `OFFICE_SPECIES_PWA_ORIGIN` environment overrides in `src/main/index.ts` and `src/main/phone/index.ts` (defaulting to staging in dev and `relay.officespecies.com` / `phone.officespecies.com` in packaged builds).
  - Updated `test/phone-commands.test.cjs` `app()` harness to connect via the stand-in relay + Noise `KK` and `test/phone-guide.test.cjs` to tolerate removal of the NetBird link from `PhoneSection.tsx`.
  - **Deferred to Phase 4:** 5-tester novice cellular pilot gate on staging (`relay-staging.officespecies.com` / `phone-staging.officespecies.com`) and Linux CI/test run.
