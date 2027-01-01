# Hosted-Code Deployment Security Review & Stage 5 Sign-Off

> **The hosted page is being replaced.** On 31 December 2026 Ryan decided that native iOS and Android apps replace it, so that a compromise of our hosting can't compromise a computer. This review is kept as a record, and its open items are stopped. The page was never deployed, the sign-off is still PENDING, and `REMOTE_APPROVALS` stays `false`.

- **Step ID:** `relay-10` (Stage 5 Security Gate — `C-GATES`, `R9`)
- **Hosted PWA Origins:**
  - **Production:** `https://phone.officespecies.com` (Cloudflare Pages, paired with `https://relay.officespecies.com`)
  - **Staging:** `https://phone-staging.officespecies.com` (Cloudflare Pages, paired with `https://relay-staging.officespecies.com`)
- **Scope:** Trusted Computing Base (TCB) controls for the hosted PWA (`src/phone/`, `vite.phone.config.ts`, `out/phone/`) before enabling remote approvals in production.

Because the hosted PWA origin (`phone.officespecies.com`) decrypts office snapshots inside the browser and holds extractable Noise X25519 keys in IndexedDB (`office-species-phone` v2, documented in [phone-relay-crypto.md](phone-relay-crypto.md)), compromising the hosted PWA bundle would compromise confidentiality and command integrity for connected users. The controls below must all be verified before production approvals are cleared. A ticked box was checked against the repository; an unticked one is required and still open.

---

## 1. Reviewed Releases & Branch Protection (`phone.<domain>`)

**State on 2026-12-31: NOT IN PLACE.** Checked with `gh api` and by reading `.github/`.

- [ ] **Branch protection on `main`: missing.** GitHub answers "Branch not protected", and the repository has no rulesets. A push to `main` needs no review and no passing check.
- [ ] **Deploy workflow: missing.** The repository has `ci.yml`, `packages.yml` and `relay-ci.yml`. None deploys to Cloudflare.
- [ ] **Staging before production: missing.** Required: each release candidate goes to `phone-staging.officespecies.com` (built with `VITE_RELAY_ORIGIN=https://relay-staging.officespecies.com`), with pairing, approvals and the service worker checked there first.
- [x] **Checks that exist:** `ci.yml` runs typecheck, locale check, build (with `build:phone`) and `test:focused` on Linux for pull requests and `main`. `relay-ci.yml` runs only when relay files change. Neither is a required check until `main` is protected.

Required before sign-off: protect `main` (review and the `App` check), and deploy production only from it.

## 2. Protected Cloudflare Deploy Credentials

**State on 2026-12-31: NOT IN PLACE, or not verifiable from the repository.**

- [ ] **GitHub environments: none exist.** Required: a `production` environment with a required reviewer that holds the production credentials.
- [ ] **Scoped tokens: not verified.** Required: separate least-privilege tokens for staging and production, for Pages and for the Workers `office-species-relay-staging` and `office-species-relay`. No Pages project is named in the repository. The Cloudflare account was not inspected.
- [ ] **No production deploys from a laptop: not enforced.** Nothing in the repository prevents one. `wrangler deploy` without `--env` only reaches a separate, harmless Worker name (`4f0e8e1`), but `--env production` still works from any laptop that is logged in.
- [x] **Secret isolation by design:** the PWA build reads only `VITE_RELAY_ORIGIN`. Confirm the Pages project's settings hold no secrets when it is created.

## 3. Restrictive Content Security Policy (`vite.phone.config.ts`)

`buildPhoneHeaders()` in [vite.phone.config.ts](../../vite.phone.config.ts) emits `out/phone/_headers` for Cloudflare Pages on `/*`:

- `Content-Security-Policy`:
  - `default-src 'none'`
  - `script-src 'self' 'wasm-unsafe-eval'` (`'wasm-unsafe-eval'` is required solely to instantiate `libsodium-wrappers` WASM for Noise; `'unsafe-inline'` and JS `'unsafe-eval'` are strictly absent)
  - `style-src 'self'`
  - `img-src 'self'`
  - `font-src 'self'` (`assetsInlineLimit: 0` avoids `data:` URIs)
  - `manifest-src 'self'`
  - `connect-src 'self' <relayOrigin> <wsOrigin>` (pinned exclusively to `https://relay.officespecies.com` / `wss://relay.officespecies.com` in production, or `relay-staging.officespecies.com` in staging)
  - `base-uri 'none'`
  - `form-action 'none'`
  - `frame-ancestors 'none'`
  - `object-src 'none'`
- **Additional headers:** `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(self), microphone=(), geolocation=(), interest-cohort=()`, `Cross-Origin-Opener-Policy: same-origin`.
- **Zero third-party scripts/analytics:** Verified zero external script tags in [src/phone/index.html](../../src/phone/index.html) and zero analytics/telemetry SDKs in `src/phone/`.
- **Automated check:** Verified in [test/phone-app-screens.test.cjs](../../test/phone-app-screens.test.cjs) (`Pages _headers enforces strict CSP, Referrer-Policy, wasm-unsafe-eval, and VITE_RELAY_ORIGIN`).

## 4. Text-Only Rendering Audit of Agent Output (`src/phone/`)

Audited all files under `src/phone/` and [src/shared/showAction.ts](../../src/shared/showAction.ts):

- **Zero raw HTML or unsafe Markdown rendering:** Code search across `src/phone/` and `src/shared/showAction.ts` confirms zero occurrences of `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `eval(`, `new Function`, `react-markdown`, or `marked`.
- **Plain-text rendering components:**
  - `<Said>` in [src/phone/text.tsx](../../src/phone/text.tsx) renders office/agent strings strictly as React JSX text children.
  - `<Code>` and `<Field>` in [src/phone/screens/Approval.tsx](../../src/phone/screens/Approval.tsx) render `showText()` / `showAction()` output line by line, replacing hidden/control/bidi characters (`U+202E`, `U+200B`, etc.) with explicit `U+XXXX` code-point badges and flagging RTL characters.
  - External links in [src/phone/screens/Pages.tsx](../../src/phone/screens/Pages.tsx) (`Link`) allow `https://` URLs only with `rel="noreferrer"`, rendering everything else as plain text.
  - Notification / stale / offline views strip all `approval.action` payloads via `withoutActions()` in [src/phone/storage.ts](../../src/phone/storage.ts) and [src/phone/connection.ts](../../src/phone/connection.ts), and `AllowGate` + `decide()` in [src/phone/approval.ts](../../src/phone/approval.ts) prevent approvals from notifications, disconnected states, or unreadable (`cannotShow`) actions.
- **Automated check:** Verified in [test/phone-app-approval.test.cjs](../../test/phone-app-approval.test.cjs) (`agent output on approval page renders strictly as text with zero HTML or markdown link injection`).

## 5. Tested Service Worker Rollback Drill (`src/phone/sw.js`)

- **Cache scope (`C-STORAGE`):** [src/phone/sw.js](../../src/phone/sw.js) caches only the hashed build asset allowlist (`FILES`) generated by `vite.phone.config.ts`. Non-GET requests, cross-origin requests, `/v1/*` relay requests, WebSocket traffic, and dynamic office views are never intercepted or stored in Cache Storage.
- **Rollback mechanism:** The cache is named `app-<hash>`, from the sorted list of asset file names. Scripts and styles have content hashes in their names, so a build with other code has another cache name. On `install` the worker calls `self.skipWaiting()`; on `activate` it deletes every other cache and calls `self.clients.claim()`.
- **Limit:** a build that differs only in `_headers`, `icon.png` or a file in `src/phone/public/` keeps the same cache name, so nothing is purged. The worker asks the network first and replaces its copy with the answer; the old copy is served only when the network fails or takes over three seconds.
- **Evidence so far is a simulation, not a drill.** `test/phone-app-screens.test.cjs` (`the worker caches only static files and supports clean rollback via skipWaiting + cache wipe`) runs the real `sw.js` against stand-in caches: other caches are deleted, open tabs are claimed, and relay and office URLs are not intercepted. No browser has rolled back a deployed build.
- [ ] **Phase 4 staging drill (required, not done):** Deploy N+1 to `phone-staging.officespecies.com`, open in mobile Safari/Chrome, roll back Pages deployment to N, reload PWA, and confirm the older SW activates and purges `app-(N+1)` caches cleanly.

---

## 6. Stage 5 Security Sign-Off Gate (`C-GATES`)

Each phone starts without approvals. The desktop user turns on `Can give instructions`, then the separate `Can answer approvals`, and confirms a warning that approved commands run as the desktop user. **That is only in a build with remote approvals on. They are off by default:** `REMOTE_APPROVALS` in [src/main/phone/remoteApprovals.ts](../../src/main/phone/remoteApprovals.ts) is `false`. The desktop's main process then refuses to give the grant, doesn't honour one saved earlier, refuses every approval from a phone and holds no request for one. Settings doesn't show the switch. No setting or environment variable turns it on.

- **Automated verification (macOS):** run IDs are in the Execution record of `10-approvals-and-security-signoff.md`.
- **Linux CI verification:** Pending CI run on `ubuntu-latest`.
- **Phase 4 staging Pages/Worker & live SW rollback drill:** Pending Phase 4 staging deployment.
- **Human Security Sign-Off:** **PENDING EXPLICIT USER SIGN-OFF (Phase 4)**
  - Reviewer: _Pending_
  - Date: _Pending_
  - Staging rollback deployment ID: _Pending_
  - Production Pages / CI protection verified: _Pending_ (sections 1 and 2 are open)

### Turning approvals on (only after the sign-off above is filled in)

1. Set `REMOTE_APPROVALS` to `true` in `src/main/phone/remoteApprovals.ts`, and change the assertion that it is `false` in `test/phone-devices.test.cjs`, in one reviewed pull request that links this sign-off. It also needs `REMOTE_INSTRUCTIONS` (`src/main/phone/remoteInstructions.ts`), because approving needs instructions.
2. Build and release the desktop app from that commit. The value is compiled in, so apps already installed stay off until they are updated.
3. On the desktop, turn on `Can answer approvals` for a phone. A grant saved by an earlier build with approvals on counts again without asking.

To turn approvals off again, set it back to `false` and release. For the staging checks that come before the sign-off, use an unreleased build with the value changed, and don't merge or publish it.
