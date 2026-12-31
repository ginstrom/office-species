# relay-09: Instructions, Payload-Hashed Receipts & Recovery

- **Step ID:** `relay-09` (Stage 4)
- **Plan:** [index.md](index.md) · **Source design:** [phone-relay.md](../../designs/phone-relay.md)
- **Plan goal:** Replace NetBird and the desktop-hosted phone website with a hosted HTTPS PWA (`phone.<domain>`) and an encrypted Cloudflare Worker + SQLite Durable Object WebSocket relay (`relay.<domain>`) where desktop and phone connect outbound and the desktop remains the authority for every action.
- **Intended result:** Grant-controlled instructions enabled over the encrypted relay with a separate desktop-only Instructions switch, `payloadHash` added to `CommandRow` in `commands.jsonl` to reject duplicate operation IDs with different contents, execution-time grant/office rechecks, and safe `ask` reconciliation across disconnect and desktop restart with zero duplicate jobs.

## Requirements & Context

Covers `R8` (separate desktop-only Instructions switch, 7-step command gate, `commands.jsonl` receipt before dispatch, `payloadHash` duplicate-content rejection, `ask` reconciliation without automatic resubmission, execution-time grant & office recheck, `host.floor` disabled), `R12` (malicious relay cannot forge/replay instructions; disconnect & desktop restart recovery).

### Applicable Shared Constraints

- **`C-E2E` (End-to-end encryption & relay threat model):** Treat the relay as able to observe metadata, drop, reorder, duplicate, or inject frames. It must never read office content or impersonate a paired device. Only opaque routing fields belong outside the Noise channel. Never design a custom cipher or handshake.
- **`C-SAFETY` (Authority, grants & extra floors):** Phone access stays off until enabled. Desktop remains authority for every action and continues working independently during any relay outage. Start each session read-only until desktop authentication and a fresh snapshot complete. Keep extra floors disabled (`host.floor`). Never automatically resubmit an instruction whose confirmation was lost.
- **`C-STORAGE` (Browser & desktop persistence boundaries):** Store desktop secrets in the existing `safeStorage`-backed sealed store (`<userData>/phone/secrets.json`, preserving Linux `ownSealOnly`). Store `{ routeId, desktopPublicKey, deviceId, ... }` and `SavedView` (without approval actions via `withoutActions()`) in a versioned IndexedDB record on the PWA (one paired desktop per phone in v1). Restrict Service Worker Cache Storage to static assets only. Keep terminals, transcripts, diffs, arbitrary files, and approval contents out of browser caches.
- **`C-PLATFORMS` (Cross-platform & i18n checks):** Every stage must pass `npm run typecheck`, `npm run test:focused`, and `npm run check:locales`, cover English and Japanese flows, keyring unavailable, computer sleep, extra floors disabled, competing phones, and one-version-old PWA compatibility where applicable, on macOS and Linux.

## Dependencies & Prerequisites

- **Depends on:** `relay-07` (Stage 2 desktop wiring & Settings UI).
- **Prerequisites:** Existing `src/main/phone/commandRecord.ts`, `src/main/phone/commands.ts`, `src/phone/commands.ts`, and `test/phone-commands.test.cjs` + `test/phone-app-commands.test.cjs`.

## Scope & Implementation Guidance

### Affected Paths
- **Update:** `src/main/phone/commandRecord.ts`:
  - Add optional `payloadHash?: string` field to `CommandRow` and its `FIELDS` validator (`X8`).
  - Keep `commands.jsonl` free of raw message text; store only the SHA-256 hex digest of canonical command fields.
- **Update:** `src/main/phone/commands.ts`:
  - Compute `payloadHash` for every incoming command before checking/persisting the receipt.
  - On duplicate `(device, id)`: if `stored.payloadHash && stored.payloadHash !== payloadHash`, immediately return `stage: 'refused', reason: 'invalid'` without dispatching; if matching, return the stored receipt without re-dispatching.
  - Ensure every session starts read-only until desktop authentication AND initial fresh snapshot have completed.
  - Recheck stored device grant (`can`) and active office ID at execution time; immediately invalidate pending commands on grant downgrade, revocation, or office change.
- **Update:** `src/phone/commands.ts` and PWA instruction screens:
  - Disable all instruction controls immediately when offline or view is stale.
  - When an answer is sent and confirmation is lost on disconnect, show “Checking whether your answer arrived.” (EN/JA), reconcile via `ask` on reconnect, and **never** automatically resubmit the command; require human review if outcome is `unknown`.
- **Update:** Desktop Settings UI (`PhoneSection.tsx`) — expose the desktop-only **Instructions** permission switch per paired phone (still keeping **Approvals** disabled until `relay-10`).
- **Update:** `test/phone-commands.test.cjs`, `test/phone-app-commands.test.cjs`, and `test/phone-relay-client.test.cjs` — add tests for `payloadHash` mismatch rejection, identical-duplicate idempotency, drop-after-dispatch + reconnect + desktop restart recovery, grant downgrade mid-flight, and malicious-relay replay rejection.

### Exclusions
- Do not enable the Approvals switch in this step (`relay-10` gates approvals on security sign-off).

### Interfaces

#### Produced — `X8` — Command Receipt Payload Hash (`src/main/phone/commandRecord.ts`, `src/main/phone/commands.ts`)
- `CommandRow` adds `payloadHash?: string` (SHA-256 hex of canonical JSON of `{ a, on, text, tool, decision, digest, asked }` without storing raw message text).
- On duplicate `(device, id)`:
  - If `payloadHash` differs from stored `CommandRow.payloadHash`, reject immediately with `stage: 'refused', reason: 'invalid'` and never dispatch.
  - If `payloadHash` matches, return the stored receipt without re-dispatching.

#### Consumed — `X5`, `X7`
- `X5` authenticated Noise `sessions.ts` channel, `X7` desktop `phone:permit(id, can)` IPC.

#### Existing Interfaces Modified
- `src/main/phone/commandRecord.ts`: `CommandRow`, `createCommandRecord`.
- `src/main/phone/commands.ts`: 7-step command gate & `ask` handler.

## Verification

- Automated: `npm run typecheck`, `npm run check:locales`, `node --test test/phone-commands.test.cjs test/phone-app-commands.test.cjs test/phone-relay-client.test.cjs`.
- **Stage 4 Exit Test:**
  - Drop the phone/relay connection immediately after command dispatch; reconnect and verify `ask` reconciles cleanly with zero duplicate jobs.
  - Repeat with a desktop restart between dispatch and reconnect; verify `commands.jsonl` transitions acknowledged rows to `unknown`, UI prompts human review, and no automatic resubmission occurs.
  - Send duplicate `(device, id)` with altered command text; verify desktop refuses with `invalid`.
  - Verify malicious relay test double replaying an instruction frame is rejected by Noise + command gate.

## Completion Criteria

- [ ] `CommandRow.payloadHash` implemented and tested against duplicate-ID content tampering.
- [ ] Stage 4 disconnect and desktop-restart recovery tests pass with zero duplicate jobs.
- [ ] `npm run typecheck`, `npm run check:locales`, and `npm run test:focused` pass on macOS and Linux.
- [ ] Status and commit hash updated in `index.md`; evidence recorded below.

## Execution record
