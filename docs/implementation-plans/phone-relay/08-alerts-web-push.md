# relay-08: Web Push Alerts & Installed-App Enrollment

- **Step ID:** `relay-08` (Stage 3)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** Desktop-originated Web Push alerts working reliably over the hosted PWA origin (`phone.<domain>`) with strict endpoint allowlisting and redirect rejection, post-pairing alert opt-in with iOS Add-to-Home-Screen guidance + desktop "Replace existing phone" migration, and locked-screen delivery verified on physical iPhone and Android.

## Requirements & Context

Covers `R7` (desktop-originated Web Push, fixed hosted PWA `origin`, authenticated subscription exchange, `pushEndpointAllowed` allowlist + reject redirects/private destinations, generic alert text, iOS Add-to-Home-Screen + fresh-scan replace flow, locked-screen delivery on real iPhone & Android).

### Applicable Shared Constraints

- **`C-E2E` (End-to-end encryption & relay threat model):** Treat the relay as able to observe metadata, drop, reorder, duplicate, or inject frames. It must never read office content or impersonate a paired device. Only opaque routing fields belong outside the Noise channel. Never design a custom cipher or handshake.
- **`C-STORAGE` (Browser & desktop persistence boundaries):** Store desktop secrets in the existing `safeStorage`-backed sealed store (`<userData>/phone/secrets.json`, preserving Linux `ownSealOnly`). Store `{ routeId, desktopPublicKey, deviceId, ... }` and `SavedView` (without approval actions via `withoutActions()`) in a versioned IndexedDB record on the PWA (one paired desktop per phone in v1). Restrict Service Worker Cache Storage to static assets only. Keep terminals, transcripts, diffs, arbitrary files, and approval contents out of browser caches.
- **`C-LOGGING` (No secrets or payloads in logs):** Exclude payloads, invitation URLs, pairing secrets, admission tokens, push endpoints, and stable device IDs from all Worker, desktop, and browser logs. Verify `Sec-WebSocket-Protocol` is absent from Cloudflare platform access logs.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** `relay-07` (Stage 2 read-only pilot wired end-to-end).
- **Prerequisites:** Existing `src/main/phone/alerts.ts`, `src/phone/alerts.ts`, `src/phone/sw.js`, physical iPhone (iOS with Add to Home Screen) and Android phone.

## Scope & Implementation Guidance

### Affected Paths
- **Update:** `src/main/phone/alerts.ts`:
  - Point `origin` to the fixed hosted PWA HTTPS origin (`https://phone.<domain>`) rather than a dynamic LAN/VPN host.
  - Keep existing VAPID key management in sealed `PhoneKeys.push` and `pushEndpointAllowed` allowlist (`fcm.googleapis.com`, `*.web.push.apple.com`).
  - Explicitly verify and enforce that `web-push` rejects HTTP 3xx redirects and private/local IP destinations (add unit test proving redirect responses are not followed).
  - Exchange push subscriptions strictly inside the authenticated Noise channel (`alerts` message in `sessions.ts`).
  - Keep generic notification copy only (e.g., “Someone needs an answer.” / localized equivalent) — never include terminal text, diffs, or approval details.
  - Stop sending immediately on device removal/revocation and prune expired (`404`/`410`) subscriptions.
- **Update:** `src/phone/alerts.ts`, `src/phone/sw.js`, and alert UI screens (`src/locales/{en,ja}/app.json`):
  - Offer alerts only *after* the user has seen the live office.
  - On iOS Safari (non-standalone), explain **Add to Home Screen** before requesting notification permission.
  - When opened from the installed Home Screen app without the Safari browser identity, offer a fresh QR scan from inside the installed app (which pairs via desktop's **Replace existing phone** selector so the prior Safari identity is revoked and permissions are never duplicated).
  - Tapping a notification opens/focuses the PWA and fetches live state (never renders stale approval actions from the notification).
- **Update:** `test/phone-alerts.test.cjs` and `test/phone-app-alerts.test.cjs` — cover fixed hosted origin, redirect rejection, private-IP rejection, expired subscription cleanup, revocation stop, and iOS standalone/non-standalone UX.

### Exclusions
- Do not enable instructions or approvals in this step.
- Do not allow approvals or actions directly from push notification buttons.

### Interfaces

#### Consumed — `X4`, `X5`, `X6`, `X7`
- `X4` `DeviceStore.setAlerts` & `confirm(..., { replaceId })`, `X5` authenticated `alerts` message over Noise `sessions.ts`, `X6` IndexedDB `prefs` & static-only `sw.js`, `X7` desktop Settings replace-phone UI.

#### Existing Interfaces Modified
- `src/main/phone/alerts.ts`: `pushEndpointAllowed`, alert outbox sender.
- `src/phone/alerts.ts`: push subscription registration & permission UX.

## Verification

- Automated: `npm run typecheck`, `npm run check:locales`, `node --test test/phone-alerts.test.cjs test/phone-app-alerts.test.cjs`.
- **Stage 3 Exit Test (Physical iPhone & Android):**
  - Locked-screen alert delivery on both iPhone (installed Home Screen PWA) and Android (Chrome/PWA) over cellular.
  - Permission denial handled gracefully without breaking office view.
  - Stale alert tapped after desktop already answered opens live state showing no pending question.
  - Removing phone on desktop stops all further push alerts immediately.
  - iPhone Safari → Add to Home Screen → fresh scan → desktop **Replace existing phone** revokes the Safari pairing cleanly.

## Completion Criteria

- [ ] `web-push` redirect & private-destination rejection verified by automated test.
- [ ] Locked-screen delivery, permission denial, stale alerts, and removal verified on physical iPhone & Android and recorded below.
- [ ] `npm run typecheck`, `npm run check:locales`, and `npm run test:focused` pass on macOS and Linux.
- [ ] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record
