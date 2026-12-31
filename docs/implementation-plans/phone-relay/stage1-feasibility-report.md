# Stage 1 Feasibility Report — Phone Relay

- **Plan step:** `relay-03` ([03-stage1-feasibility-harness.md](03-stage1-feasibility-harness.md))
- **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Status:** Pending real-device & Cloudflare staging execution

---

## 1. Test Environment & Deployment Metadata

| Field | Value |
|---|---|
| Date | _YYYY-MM-DD_ |
| Operator / Tester | _Name_ |
| Git commit SHA | _SHA_ |
| Relay staging URL | `https://relay-staging.officespecies.com` |
| PWA staging URL | `https://phone-staging.officespecies.com` |
| iPhone device / iOS Safari version | _e.g. iPhone 15 / iOS 18.x Safari_ |
| Android device / Chrome version | _e.g. Pixel 8 / Android 15 Chrome 13x_ |
| Relay Worker version ID | _From `wrangler deploy --env staging`_ |
| Pages deployment ID / URL | _From `wrangler pages deploy`_ |

---

## 2. Step-by-Step Staging Deploy & Runbook

> **Important:** Keep `PAIRING_KILL_SWITCH = "false"` only during controlled testing and use dedicated staging subdomains/secrets separate from production (`C-ORIGINS`). Do not enable paid Workers billing during Stage 1 (`C-GATES`).

### Step A — Configure and Deploy Staging Worker (`relay-staging.officespecies.com`)

1. Verify `relay/wrangler.toml` `[env.staging]` routes and `ALLOWED_PWA_ORIGIN`:
   ```toml
   [env.staging.vars]
   ALLOWED_PWA_ORIGIN = "https://phone-staging.officespecies.com"
   PAIRING_KILL_SWITCH = "false"
   ```
2. Provision staging secrets (never reuse production keys):
   ```bash
   cd relay
   openssl rand -base64 48 | npx wrangler secret put TICKET_SIGNING_KEY --env staging
   printf '%s' 'stage1-invite-ios,stage1-invite-android,stage1-invite-spare' | npx wrangler secret put BETA_INVITE_CODES --env staging
   ```
3. Deploy staging Worker:
   ```bash
   cd relay
   npm run typecheck
   npm test
   npm run deploy:staging
   curl -fsS https://relay-staging.officespecies.com/v1/health
   ```

### Step B — Build and Deploy Staging Feasibility PWA (`phone-staging.officespecies.com`)

1. Build the self-contained static PWA with `connect-src` pinned to the staging relay origin:
   ```bash
   cd relay
   RELAY_ORIGIN=https://relay-staging.officespecies.com npm run build:feasibility
   ```
2. Deploy `relay/feasibility/pwa/dist` to Cloudflare Pages staging:
   ```bash
   npx wrangler pages deploy feasibility/pwa/dist --project-name office-species-phone-staging
   ```
3. Verify strict CSP and `Referrer-Policy: no-referrer` headers on the live Pages origin:
   ```bash
   curl -sI https://phone-staging.officespecies.com/
   ```
   Confirm:
   - `Content-Security-Policy` includes `default-src 'none'`, `script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self' https://relay-staging.officespecies.com wss://relay-staging.officespecies.com`, and NO `'unsafe-inline'` or `'unsafe-eval'`.
   - `Referrer-Policy: no-referrer` is present.

### Step C — Start Synthetic Desktop Client (`desktop-sim.mjs`) and Log Tail

1. In terminal 1, start the staging log tail (used for Check 5):
   ```bash
   cd relay
   npx wrangler tail --env staging --format json | tee /tmp/relay-stage1-tail.jsonl
   ```
2. In terminal 2, start `desktop-sim.mjs` (persisting state with `0600` permissions outside the repo so reconnects survive restarts):
   ```bash
   node relay/feasibility/desktop-sim.mjs \
     --relay https://relay-staging.officespecies.com \
     --pwa https://phone-staging.officespecies.com \
     --invite stage1-invite-ios \
     --state /tmp/desktop-sim-stage1.json
   ```
   - `desktop-sim.mjs` prints the QR URL and terminal QR once with an explicit security warning.
   - To mint a second QR for Android on the same route, type `qr` at the `desktop-sim.mjs` prompt.

---

## 3. Stage 1 Exit Gate Checks & Measurements

### Check 1 — Cellular E2E (iPhone & Android, Wi-Fi Off)

**Procedure:**
1. Turn **Wi-Fi OFF** on both physical iPhone and Android devices (cellular data only).
2. Scan the QR code from `desktop-sim.mjs` using the device camera; open in iOS Safari / Android Chrome (`https://phone-staging.officespecies.com`).
3. Confirm the URL `#...` fragment disappears immediately from the address bar before tapping **Connect**.
4. Tap **Connect**; compare the 6-digit verification code on phone vs `desktop-sim.mjs`.
5. Wait for `Noise KK` session status `connected`, then click **Send Edge Ping** and **Send Encrypted Echo**, and type `send hello-from-desktop` in `desktop-sim.mjs`.

| Device | Carrier / Signal | Fragment Stripped? | `IKpsk1` Code Match? | `KK` Code Match? | Edge Ping RTT (ms) | Encrypted Echo RTT (ms) | Desktop Probe Received? | Pass / Fail |
|---|---|---|---|---|---|---|---|---|
| iPhone (iOS Safari) | _e.g. LTE/5G_ | _Y/N_ | _Y/N_ | _Y/N_ | _ms_ | _ms_ | _Y/N_ | _Pending_ |
| Android (Chrome) | _e.g. LTE/5G_ | _Y/N_ | _Y/N_ | _Y/N_ | _ms_ | _ms_ | _Y/N_ | _Pending_ |

Notes: _Record any mobile browser quirks or observed errors._

---

### Check 2 — Hibernate & Wake (`setWebSocketAutoResponse`)

**Procedure:**
1. Leave `desktop-sim.mjs` and at least one phone connected and idle past Cloudflare's Durable Object hibernation window (≥ 10–15 minutes with zero encrypted data frames).
2. Enable **Auto-ping every 30s** (or click **Send Edge Ping** periodically) so `"ping"` -> `"pong"` traffic flows at the edge.
3. Inspect Cloudflare Workers & Durable Objects analytics / `wrangler tail` for the idle window: confirm DO active duration and DO requests stay near zero during edge pings.
4. Send an encrypted echo frame from the phone (or `send wake-test` from `desktop-sim.mjs`) and verify the DO wakes cleanly, `rebuildChannelMap()` restores channels, and the frame is delivered.

| Metric / Observation | Measured Value | Expected / Target | Pass / Fail |
|---|---|---|---|
| Idle window duration | _minutes_ | ≥ 15 min | _Pending_ |
| Edge `ping` -> `pong` count during idle | _count_ | All succeeded | _Pending_ |
| DO wake requests during edge-only pings | _count_ | 0 DO invocations for pings | _Pending_ |
| DO active GB-seconds during idle window | _GB-s_ | ~0 | _Pending_ |
| Post-hibernation encrypted echo RTT (ms) | _ms_ | Clean wake & round-trip | _Pending_ |
| Post-hibernation desktop probe delivery | _Y/N_ | Delivered without re-pair | _Pending_ |

Notes: _Paste relevant `wrangler tail` or Cloudflare dashboard observations._

---

### Check 3 — Network Handoff (Wi-Fi ↔ Cellular)

**Procedure:**
1. With both phones in `connected` (`Noise KK`) state, toggle Wi-Fi **ON** (cellular -> Wi-Fi), wait for reconnect, and send an encrypted echo.
2. Toggle Wi-Fi **OFF** (Wi-Fi -> cellular), wait for jittered backoff / `online` / `visibilitychange` reconnect, and send another encrypted echo.

| Device | Transition | Reconnect Time (s) | Backoff Attempts | `KK` Re-auth OK? | Post-Handoff Echo RTT (ms) | Pass / Fail |
|---|---|---|---|---|---|---|
| iPhone (iOS Safari) | Cellular → Wi-Fi | _s_ | _count_ | _Y/N_ | _ms_ | _Pending_ |
| iPhone (iOS Safari) | Wi-Fi → Cellular | _s_ | _count_ | _Y/N_ | _ms_ | _Pending_ |
| Android (Chrome) | Cellular → Wi-Fi | _s_ | _count_ | _Y/N_ | _ms_ | _Pending_ |
| Android (Chrome) | Wi-Fi → Cellular | _s_ | _count_ | _Y/N_ | _ms_ | _Pending_ |

Notes: _Note Safari background suspension behavior if applicable._

---

### Check 4 — Worker Deploy Reconnect

**Procedure:**
1. Keep `desktop-sim.mjs` and both phones connected.
2. Deploy a new Worker revision mid-session:
   ```bash
   cd relay && npm run deploy:staging
   ```
3. Observe `desktop-sim.mjs` logs and both phone UIs; verify jittered backoff reconnect (`1s..60s`), ticket renewal via `POST /v1/tickets`, `Noise KK` re-authentication, and post-deploy encrypted echo.

| Client | Observed Disconnect Code | Reconnect Delay / Attempts | `KK` Re-auth OK? | Post-Deploy Echo / Probe OK? | Pass / Fail |
|---|---|---|---|---|---|
| `desktop-sim.mjs` | _code_ | _s / attempts_ | _Y/N_ | _Y/N_ | _Pending_ |
| iPhone (iOS Safari) | _code_ | _s / attempts_ | _Y/N_ | _Y/N_ | _Pending_ |
| Android (Chrome) | _code_ | _s / attempts_ | _Y/N_ | _Y/N_ | _Pending_ |

Notes: _Note whether `desktop-sim.mjs` and phones recovered automatically without manual intervention._

---

### Check 5 — Access-Log Audit (`Sec-WebSocket-Protocol` & Secret Exclusion)

**Procedure:**
1. Search `/tmp/relay-stage1-tail.jsonl` and Cloudflare dashboard/platform access logs (Workers Logs / HTTP Logpush / Zone analytics) captured during registration, pairing, and WebSocket upgrades:
   ```bash
   grep -E "ticket\.|Bearer|pairingSecret|renewalToken|desktopToken|Sec-WebSocket-Protocol|#v=" /tmp/relay-stage1-tail.jsonl || echo "CLEAN"
   ```
2. Verify that Cloudflare platform HTTP access logs / Worker logs do NOT record `Sec-WebSocket-Protocol` header values, admission tickets, URL `#...` fragments, `desktopToken`, `renewalToken`, `routeId`, `channelId`, or message payloads.

| Log Source Inspected | Upgrade Requests Checked | `Sec-WebSocket-Protocol` Ticket Absent? | URL Fragment Absent? | Tokens / Route / Payloads Absent? | Pass / Fail |
|---|---|---|---|---|---|
| `wrangler tail --env staging` | _count_ | _Y/N_ | _Y/N_ | _Y/N_ | _Pending_ |
| Cloudflare Worker / Zone Platform Logs | _count_ | _Y/N_ | _Y/N_ | _Y/N_ | _Pending_ |
| `desktop-sim.mjs` runtime logs (excl. QR notice) | _count_ | _Y/N_ | _Y/N_ | _Y/N_ | _Pending_ |
| Browser DevTools console (iOS/Android) | _count_ | _Y/N_ | _Y/N_ | _Y/N_ | _Pending_ |

Notes: _Record exact Cloudflare log fields observed for `/v1/ws/phone` and `/v1/ws/desktop`._

---

### Check 6 — 24-Hour Idle Cost Measurement

**Procedure:**
1. Leave one connected installation (`desktop-sim.mjs` + 1 paired phone, zero periodic probes, auto-ping disabled or edge-only as documented) running for 24 continuous hours.
2. Record Cloudflare Workers & Durable Objects 24-hour analytics before and after the run.

| Metric | 24h Measured (1 Install) | Projected 1,000 Installs/Day | Workers Free Daily Limit | Within Budget? |
|---|---|---|---|---|
| Worker HTTP + WS Upgrade requests | _count_ | _count_ | 100,000 / day | _Pending_ |
| Durable Object requests | _count_ | _count_ | 100,000 / day | _Pending_ |
| Durable Object duration (GB-seconds) | _GB-s_ | _GB-s_ | 13,000 GB-s / day | _Pending_ |
| Inbound frames / day (both directions) | _count_ | _count_ | ≤ 500 frames / day / install | _Pending_ |
| SQLite DO storage reads / writes | _reads / writes_ | _reads / writes_ | Free tier limits | _Pending_ |

Notes: _Detail any unexpected wakeups, reconnects, or browser background timer behavior._

---

## 4. Stage 1 Exit Gate Decision (`C-GATES`)

- [ ] Check 1 (Cellular E2E on iPhone & Android) passed
- [ ] Check 2 (Hibernate & wake via `setWebSocketAutoResponse`) passed
- [ ] Check 3 (Network handoff Wi-Fi ↔ cellular) passed
- [ ] Check 4 (Worker deploy reconnect) passed
- [ ] Check 5 (Access-log audit: `Sec-WebSocket-Protocol` and fragments absent) passed
- [ ] Check 6 (24-hour idle cost within Workers Free budget) passed

| Decision | Reviewer | Date | Notes |
|---|---|---|---|
| **PENDING** _(Update to GO / NO-GO after checks)_ | _Name_ | _YYYY-MM-DD_ | _Explicit go-ahead required before starting Stage 2 steps (`relay-04`..`relay-07` beyond local prep)._ |
