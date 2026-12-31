# relay-10: Approvals & Hosted-Code Security Sign-Off

- **Step ID:** `relay-10` (Stage 5 — **Stage 5 Security Gate**)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** Remote approvals enabled behind a separate desktop-only switch (requiring Instructions + explicit desktop-user command warning), strictly bound to exact pending action/version/deadline, with every replay/tamper/expiry/race/revocation case rejected and a completed, explicitly signed-off hosted-code deployment security review.

## Requirements & Context

Covers `R9` (separate desktop-only Approvals switch requiring Instructions + warning, exact binding to pending action/version/deadline, desktop-only cases preserved, no approval from notification or stale view, zero approval contents in browser caches, hosted-code deployment security sign-off), `R12` (adversarial approval & malicious relay tests).

### Applicable Shared Constraints

- **`C-E2E` (End-to-end encryption & relay threat model):** Treat the relay as able to observe metadata, drop, reorder, duplicate, or inject frames. It must never read office content or impersonate a paired device. Only opaque routing fields belong outside the Noise channel. Never design a custom cipher or handshake.
- **`C-STORAGE` (Browser & desktop persistence boundaries):** Store desktop secrets in the existing `safeStorage`-backed sealed store (`<userData>/phone/secrets.json`, preserving Linux `ownSealOnly`). Store `{ routeId, desktopPublicKey, deviceId, ... }` and `SavedView` (without approval actions via `withoutActions()`) in a versioned IndexedDB record on the PWA (one paired desktop per phone in v1). Restrict Service Worker Cache Storage to static assets only. Keep terminals, transcripts, diffs, arbitrary files, and approval contents out of browser caches.
- **`C-SAFETY` (Authority, grants & extra floors):** Phone access stays off until enabled. Desktop remains authority for every action and continues working independently during any relay outage. Start each session read-only until desktop authentication and a fresh snapshot complete. Keep extra floors disabled (`host.floor`). Never automatically resubmit an instruction whose confirmation was lost.
- **`C-GATES` (Stage gates & security sign-off):** Do not advance past Stage 1 until real-device cellular, hibernation wake, access-log check, and 24-hour idle cost are recorded. Keep approvals disabled until Stage 5 hosted-code deployment controls receive explicit sign-off.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** `relay-08` (Web Push alerts), `relay-09` (Instructions & `payloadHash` command safety).
- **Prerequisites:** Existing `src/phone/approval.ts`, `src/main/phone/commands.ts`, `test/phone-approvals.test.cjs`, `test/phone-app-approval.test.cjs`, and Cloudflare Pages production deployment settings.

## Scope & Implementation Guidance

### Affected Paths
- **Update:** Desktop Settings UI (`PhoneSection.tsx`, `src/locales/{en,ja}/app.json`):
  - Expose the separate desktop-only **Approvals** switch per paired phone.
  - Enforce that Approvals requires Instructions (turning off Instructions automatically disables Approvals) and displays a clear warning that approved commands run as the desktop user.
- **Update:** `src/main/phone/commands.ts` & `src/phone/approval.ts`:
  - Verify approval commands bind to the exact pending action digest, state revision/version, and deadline; preserve all existing desktop-only cases (including requests that cannot be displayed in full).
  - Verify `SavedView` (`withoutActions()`) and Service Worker caches never persist approval contents, diffs, terminals, or transcripts.
  - Ensure notifications and stale views can never submit an approval; user must view a live, authenticated snapshot first.
  - Enforce text-only rendering of agent output in the PWA (no raw HTML injection / unsafe markdown rendering of agent output).
- **Create:** `docs/architecture/phone-relay-hosted-code-review.md` — Stage 5 hosted-code security review & sign-off checklist covering:
  1. Reviewed releases & branch protection on `phone.<domain>` deploys.
  2. Protected Cloudflare deploy credentials (least-privilege scoped tokens, no local unreviewed deploys to production).
  3. Restrictive CSP (`script-src 'self'`, `object-src 'none'`, zero third-party scripts/analytics).
  4. Text-only rendering audit of agent output in `src/phone/`.
  5. Tested Service Worker rollback drill (evidence recorded).
  6. Explicit sign-off block before enabling Approvals in production.
- **Update:** `test/phone-approvals.test.cjs` and `test/phone-app-approval.test.cjs` — add end-to-end relay tests for replay, changed command digest, expired approval, simultaneous desktop decision race, revoked grant, stale-view refusal, and malicious-relay tampering.

### Exclusions
- Do not remove legacy NetBird/LAN files or enable public registration yet (`relay-11`).

### Interfaces

#### Consumed — `X5`, `X6`, `X7`, `X8`
- `X5` Noise `sessions.ts`, `X6` sanitized `SavedView` (`withoutActions()`), `X7` desktop Settings `phone:permit`, `X8` `CommandRow.payloadHash`.

## Verification

- Automated: `npm run typecheck`, `npm run check:locales`, `node --test test/phone-approvals.test.cjs test/phone-app-approval.test.cjs test/phone-desktop-approval.test.cjs`.
- **Stage 5 Exit Test:**
  - Reject replayed approval frames (both Noise-level and command-gate-level).
  - Reject approval whose command text/digest changed since display.
  - Reject expired approval past deadline.
  - Reject phone approval when desktop simultaneously answers/decides first.
  - Reject approval immediately when grant is revoked or downgraded.
  - Verify IndexedDB and Service Worker Cache Storage contain zero approval contents after viewing and deciding an approval.
  - Complete and sign off `docs/architecture/phone-relay-hosted-code-review.md`.

## Completion Criteria

- [ ] All Stage 5 negative security tests pass on macOS and Linux.
- [ ] `docs/architecture/phone-relay-hosted-code-review.md` is completed with tested SW rollback evidence and explicit sign-off.
- [ ] `npm run typecheck`, `npm run check:locales`, and `npm run test:focused` pass.
- [x] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record

- **Implementation commit:** `d64cb70`
- **Checks (macOS, by runlog ID):**
  - `npm run typecheck` #2167, `npm run check:locales` #2171, `npm run build` #2173: exit 0.
  - Eight phone test files (commands, approvals, app-approval, app-screens, settings, desktop-approval, protocol, app-commands): #2172, 368 pass.
  - `npm run test:focused`: #2175, **exit 1**, with two failures. `hive-cleanup` objected to a bare `rmSync` left in `phone-commands.test.cjs` by relay-09; fixed, #2178 passes. `phone-fixture` hit its 180 s limit while the machine's load average was over 500; alone it passes, #2177. **The whole suite has not been run again since the fix.**
  - An earlier run, #2158, had two failures on a slow machine: one countdown test in `phone-app-approval`, and the whole `phone-app-screens` file, which hit the run's 90 s limit. The countdown test passed in #2159 and #2172, and `phone-app-screens` in #2172.
- **Guards removed one at a time, each caught by a relay-10 test:** #2160 (expiry, digest in both gate and desk, deadline, grant, stale view, `withoutActions`) and #2164 (command-gate replay, Noise replay, Noise tamper).
- **Contract change:** `approve` has an optional `until`, the deadline the phone showed. The phone app sends it, the gate refuses another one as `changed`, and `payloadHash` covers it when present. An app that leaves it out still works.
- **Still open:**
  - Human security sign-off: PENDING.
  - `main` is unprotected, and there is no GitHub environment or Cloudflare deploy workflow. The Cloudflare account was not inspected.
  - The service worker rollback was simulated with stand-in caches only. No browser drill was done.
  - Linux was not run.
- **For relay-11:** remote approvals are off in every build until `REMOTE_APPROVALS` is changed after the sign-off (section 6 of the checklist). `docs/phone.md` still describes "Can answer approvals" as if it were there. `tools/live-approval.cjs` gives the grant in the built app, so it needs a build with approvals on. Running `wrangler deploy` without `--env` targets the production Worker's name with the staging PWA origin.

### Review

| Round | Findings | Result | Checks |
| --- | --- | --- | --- |
| 1 | 1. Approvals weren't off before the sign-off. 2. `test:focused` unmet, but the step was `done`. 3. Nine draft languages lacked the desktop-user warning. 4. No test for a resent ID with another `until`. 5. #2158 was reported incompletely. | 1. `REMOTE_APPROVALS`, off by default, enforced in the device store, the command gate and `phone:permit`; Settings hides the switch. 2. The step is `in progress` until the coordinator's full run. 3. The warning was added to the nine drafts. The key wasn't dropped, because a missing key shows its name, never English (`docs/languages.md`). Nobody fluent has read them. 4. Added; #2194 shows it fail with `until` out of `payloadHash`. 5. Corrected above. | New tests before the change: #2192, failing. Ten phone test files: #2193, 517 pass and one failure, a wrong cipher in the new test itself; fixed, and `phone-commands` passes in #2198. Typecheck #2195, `check:locales` #2196, build #2197: exit 0, before that test-only fix. `test:focused` was not run. |

### Closing run

- Review of `d64cb70`/`abf145f` found two blockers (no approvals gate, no passing full suite); `fd27342` fixed them and the re-review was clean.
- A full run at `fd27342` (#2199) failed one relay reconnect test: a race from step 05, fixed in `2e5293a` and reviewed clean.
- `npm run test:focused` at `f92d6c6` (macOS): #2243, 2920 pass, 0 fail.
- Still open: Linux CI, the staging rollback drill, deploy protections and the human sign-off.
