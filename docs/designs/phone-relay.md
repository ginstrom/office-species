# Office Species | Connect a phone

Design proposal · 31 December 2026 · Desktop, phone web app and Cloudflare

## Decision

Replace NetBird and the desktop-hosted phone website with one hosted HTTPS progressive web app (PWA) and an encrypted WebSocket relay. The desktop and phone both connect outbound. The desktop remains the authority for every action. Phone access stays off until enabled.

Assume a single supported connection method for this release. Retire direct LAN serving as well as VPN setup. This removes certificate installation and address selection, but even two devices on the same Wi-Fi will need internet access. The desktop office must continue working independently during an outage. No account, app store install, public desktop listener or Cloudflare setup for users.

**First milestone** — Someone unfamiliar with Office Species can see which agent is waiting over cellular within one minute of selecting Connect a phone. Start with read-only access. Ship instructions and approvals in separate stages.

## What the user sees

1. In Settings → Phone, choose **Connect a phone / スマホを接続**. Explain that encrypted traffic travels through Cloudflare and that the computer must stay awake. Show a QR code valid for two minutes, with Cancel and Refresh.
2. Scan with the phone camera. A browser opens the official phone site. The user taps **Connect**. Opening the link alone never consumes the invitation.
3. Both screens display the same short verification code derived by the pairing protocol. The desktop asks “Does this code match the one on your phone?” Show a proposed device label that the user can rename. Rejecting a mismatch invalidates the invitation.
4. On confirmation, show the current office and who needs an answer. The desktop lists the new phone as **View only**. Allow up to five paired phones. Keep instructions and approvals as separate desktop-only switches. Approvals require instructions and a warning about commands running as the desktop user.
5. Offer alerts after the user sees the office. On iPhone, explain Add to Home Screen before requesting permission. If the installed app lacks the browser identity, offer a fresh scan from inside the installed app. On desktop confirmation, provide an explicit **Replace existing phone** selector when paired phones already exist so the user can replace the browser pairing (or an old phone) and revoke the prior identity. Never silently duplicate permissions. Support one paired desktop per phone in v1: if an already-paired phone scans a new QR code, confirm before replacing the stored desktop connection.

| Situation | User experience |
|---|---|
| QR expired or already used | “Show a new code on your computer.” |
| Desktop unavailable | “Can’t reach your computer. Check that it’s awake and Office Species is open.” |
| Phone loses connectivity | Mark the last view stale with its timestamp. Disable actions immediately. |
| Relay unavailable or over quota | Show a service message when the failure is identifiable. Retry automatically. Desktop work continues. |
| Answer sent but confirmation lost | “Checking whether your answer arrived.” Reconcile by operation ID. Never automatically submit it again. |
| Phone lost or browser data cleared | Remove it from desktop settings. Pair again with a fresh code. |

## System boundaries

| Component | Responsibility | Persistent data |
|---|---|---|
| Electron main process | Initiate connections, authenticate phones, authorize requests, deliver alerts | Protected identity, device records, grants, push subscriptions and operation receipts |
| PWA on a dedicated HTTPS origin | Render office state, capture responses, authenticate desktop | Origin-scoped device credentials, route ID, pinned desktop public key, minimal preferences and the last view (without approval contents) in a versioned IndexedDB record. Cache static assets only in Service Worker Cache Storage in v1 |
| Worker on a separate origin | Validate upgrades, enforce admission limits, route to a Durable Object | Deployment secrets and aggregate counters |
| SQLite-backed Durable Object | Match live sockets and forward opaque binary frames | Bounded admission records only. No message history |
| Browser push service | Deliver generic alerts while the PWA is suspended | Existing push provider behavior |

Use independent production and staging domains, secrets and namespaces. Keep the PWA deployment separate from the marketing site and relay code. A stable PWA origin matters because changing origins strands browser keys and push subscriptions.

### Routing and connection lifecycle

- Use one Durable Object per installation, addressed by an opaque random routing ID. One desktop socket multiplexes a short-lived pairing slot and up to five active phone channels. Each phone has its own end-to-end session. Never broadcast frames between phones.
- On enable, the desktop obtains a relay registration and a scoped reconnect credential. For a pilot, gate registration with single-use beta invites issued outside the app or provisioned by the operator. Keep the ordinary phone flow account-free. Before public rollout, replace pilot admission with per-IP registration rate limits, strict per-route caps and a daily global new-registration circuit breaker (deferring interactive challenges unless automated abuse appears). A secret embedded in Electron cannot authenticate an official installation.
- Use short-lived, role-scoped admission tickets, separate from end-to-end credentials. Have the Worker validate tickets and the exact `Origin` header before routing to the Durable Object. Keep the PWA (Cloudflare Pages) and relay Worker on separate origins for independent deploys and atomic rollbacks, and avoid cross-origin `HttpOnly` cookies (which add Safari ITP / iOS Home Screen cookie-jar fragility and an extra HTTPS round-trip on reconnect). Instead, pass the short-lived phone admission ticket via `Sec-WebSocket-Protocol` on upgrade (verified in Stage 1 to be excluded from platform access logs). Desktop uses an authorization header.
- Bind tickets to route, role, channel and expiry. Keep a bounded registry of active channel grants and revocations in the object if needed for renewal. Store hashes of renewal credentials only. A stolen relay ticket must never confer office permissions. On removal, deny immediately at the desktop, then invalidate relay renewal and close the channel. Rotate routing credentials on full reset.
- Use the Hibernation API with accepted inbound sockets on both sides. Serialize only routing metadata in socket attachments. Rebuild the live map after wake. Replace the existing 15-second application-level `beat`/`front` loop with Cloudflare's `setWebSocketAutoResponse` ping/pong (handled at the edge without waking the Durable Object), and send `front` only on actual visibility transitions; otherwise idle heartbeats (~11,500 frames/day per phone) defeat hibernation and blow past the Free-tier frame budget. Avoid periodic object timers and per-frame storage. Drop frames if the destination is gone. Bound pending bytes, frame size and send rate. Disconnect slow consumers and resynchronize instead of building a queue.
- On reconnect use jittered exponential backoff from 1 to 60 seconds. Reauthenticate, negotiate compatible versions and request a fresh snapshot before enabling controls. Reconnect on foreground or network change. Never rely on background sockets for alerts.

## Pairing and trust

Treat the relay as able to observe metadata, drop, reorder, duplicate or inject frames. It must be unable to impersonate a paired device or read office content. TLS to Cloudflare alone cannot meet this requirement.

1. Desktop generates a single-use invitation locally. Encode the official PWA URL with a fragment containing protocol version, route, expiring pairing admission capability, desktop public-key fingerprint and independent high-entropy pairing secret. Never send the pairing secret to the Worker. Strip the fragment immediately with browser history replacement. No analytics, redirects, referrers or third-party scripts on this origin.
2. The phone creates a device identity and connects through the pairing slot. Use an established, reviewed authenticated secure-channel implementation available in both browser and Node. Evaluate Noise with QR-pinned desktop identity and authenticated enrollment. Select the exact library, handshake and verification-code mechanism in a security review before implementation. Do not design a custom cipher or handshake.
3. Require proof of the invitation secret and bind both device identities, protocol version and role to the authenticated exchange. Allow one pending candidate at a time. Confirm on desktop, consume the invitation atomically and issue permanent channel credentials inside the encrypted session. Expiry, cancellation, restart or rejection clears pending state.
4. On subsequent connections require mutual proof of the pinned identities and fresh session keys. Reject replayed frames, incorrect channels and protocol downgrades. Store desktop secrets through the existing protected store. Standard Noise implementations (X25519 in JS/WASM, e.g., over `libsodium-wrappers` already in the repository) require extractable key bytes in IndexedDB rather than non-exportable WebCrypto handles; accept and document this exposure in the security review rather than building custom WebCrypto glue, since the PWA origin is already in the trusted computing base. Store `{ routeId, desktopPublicKey, deviceId, ... }` in a versioned IndexedDB record (one desktop per phone in v1, extensible later).

**Important trust limit.** Whoever can deploy the PWA can change the code handling decrypted messages. A non-exportable key can still be used by malicious same-origin code. Require reviewed releases, protected deploy credentials, a restrictive Content Security Policy, no third-party code, text-only rendering of agent output and a tested service-worker rollback. Keep approvals disabled until this risk has explicit sign-off. For environments that cannot trust hosted code, leave phone access disabled.

## Application integration

Work from the current [Office Species repository](https://github.com/ginstrom/office-species). These are proposed edits.

| Existing module | Change |
|---|---|
| src/main/phone/index.ts | Replace address selection, trust setup and server lifecycle with relay enrollment, pairing and connection state. Preserve window notifications, keyring checks and keeping extra floors disabled (`host.floor`). |
| src/main/phone/server.ts and sessions.ts | Authenticated session handling is already decoupled in `sessions.ts` behind a minimal `Link` interface. Replace `server.ts` (HTTPS, static file serving, inbound `ws`) with an outbound multiplexed relay client feeding `sessions.ts`, and replace the 15-second `beat` loop with hibernation-safe liveness. |
| src/main/phone/devices.ts | Version records for pinned identities, revocation and scoped renewal. Add an explicit "replace existing phone" option in `confirm()` (currently only auto-replaces matching `publicKey`). Keep the five-device limit. |
| src/shared/phone/protocol.ts | Keep `readFromPhone` and `readFromOffice` validation inside the secure channel. Add version negotiation where missing. |
| src/main/phone/view.ts and commands.ts | Keep desktop-generated views and the existing 7-step command gate (`commands.jsonl` receipts and `ask` reconciliation). Add a payload hash to `CommandRow` so duplicate operation IDs with different contents are rejected. |
| src/main/phone/alerts.ts | Keep desktop-originated Web Push and existing `pushEndpointAllowed` allowlist (`fcm.googleapis.com`, `*.web.push.apple.com`). Point `origin` at the fixed hosted PWA URL, exchange subscriptions through the authenticated channel and verify `web-push` rejects HTTP redirects. |
| src/phone/connection.ts and storage.ts | Remove unpaired `askLanguage()` socket probe (default to `navigator.language` or QR fragment). Store route ID and pinned desktop key in versioned IndexedDB, keep `SavedView` (without approval actions) for stale offline display, and send `front` only on visibility changes. |
| src/shared/phoneDesk.ts and Settings | Replace network and certificate controls with pairing, connection state, replace-phone confirmation, permissions and removal. |
| New relay package | Separate Worker build, Wrangler config, Durable Object, local integration tests and deployment workflow. Deploy `build:phone` to Cloudflare Pages instead of bundling `out/phone` inside Electron. |

Audit the existing server for responsibilities beyond transport before deleting it. In particular, preserve input limits, session invalidation and permission checks that currently run during socket handling.

### Command safety

Only opaque routing fields belong outside the encrypted channel. Inside it, carry the existing typed messages plus operation ID, target office, request identity, state revision and expiry where applicable. Keep extra floors disabled in v1 (matching current `host.floor` behavior). Reject unknown fields or message types according to the existing validators. Cap decoded size before parsing. Use bounded snapshot chunks for large histories.

- Start each session read-only until desktop authentication and a fresh view complete. Recheck the stored grant and current office at execution time. Immediately invalidate pending actions on downgrade, revocation or office change.
- Bind an approval to the exact pending action shown, including its current version and deadline. Keep existing desktop-only cases, including requests that cannot be displayed in full. Never allow approval from a notification or stale view.
- Persist a bounded receipt keyed by device and operation ID before dispatch. Reject the same ID with different contents. Return the previous result on duplicates. After a crash between dispatch and completion, reconcile with the job engine or report unknown outcome. Require human review before resubmission. Never promise exactly-once execution.
- Keep terminals, transcripts, diffs, arbitrary files and approval contents out of local browser caches. No remote shell or general-purpose network tunnel.

### Notifications

Keep the existing alert outbox and VAPID handling on the desktop. The user explicitly enables notifications. Validate subscription destinations against supported push services before sending. Reject local or private destinations and redirects. Remove expired subscriptions and stop sending on revocation. Send generic text such as “Someone needs an answer.” Opening it fetches live state. Test locked-screen delivery on a physical iPhone and Android phone.

## Cost and operations

Target zero recurring hosting cost during the pilot. Use Workers Free and SQLite-backed Durable Objects with hibernation. Use an existing domain if available. Free quotas are shared across the account. Quota exhaustion can interrupt service.

| Daily planning input | Example for 1,000 active installations |
|---|---:|
| 500 inbound frames per installation, both directions combined | 500,000 frames |
| Request equivalent at 20 inbound messages per request | 25,000 |
| 10 socket establishments per installation | 10,000 |
| Estimated Durable Object request units before other calls | 35,000 |

Cloudflare lists 100,000 Durable Object requests and 13,000 GB-seconds per day on Free. Model Worker requests, registration, storage and duration separately. The 20-to-1 conversion applies only to request billing. Measure wake time and reconnect storms before extrapolating. A busy object that remains awake can dominate costs even with few messages.

Track aggregate connection attempts, successful handshakes, frame counts, bytes, active duration, disconnect reasons, rate limits and quota utilization. Exclude payloads, invitation URLs, tokens, push endpoints and stable device IDs from logs. Review platform access logs and retention. Disclose IP addresses, connection timing, routing identifiers and sizes visible to infrastructure providers.

Set budget warnings at 50%, 75% and 90% of daily allowances. Throttle new registrations first. Cap concurrent sockets and handshake attempts per route and source. Load-test reconnects after a deployment. Keep a kill switch for new pairings and separate desktop-side switches for remote writes and approvals. Do not automatically enable paid billing.

## Delivery sequence and acceptance gates

| Stage | Deliverable | Exit test |
|---|---|---|
| 1. Feasibility | Hosted test PWA, relay with synthetic traffic, secure-channel library evaluation | Real iPhone and Android over cellular, hibernate and wake with `setWebSocketAutoResponse`, network handoff, reconnect after Worker deployment, verify `Sec-WebSocket-Protocol` is excluded from access logs. Record 24-hour idle cost. |
| 2. Read-only pilot | QR enrollment, desktop confirmation, live office view, revoke and reset | Five novice testers attempt setup without help. At least four see live status within 60 seconds. Expired QR, wrong code and revoked phone fail safely. |
| 3. Alerts | Web Push and installed-app enrollment | Verify locked-screen delivery, permission denial, stale alerts and removal on both platforms. |
| 4. Instructions | Grant-controlled actions, receipts and recovery | Drop the connection immediately after dispatch. Verify no duplicate jobs across reconnect and desktop restart. |
| 5. Approvals | Separate opt-in and security review | Reject replay, changed commands, expired approvals, simultaneous desktop decisions and revoked grants. Review hosted-code deployment controls. |
| 6. Cutover | Public admission controls, migration, documentation and cleanup | Verify old ports closed, no legacy setup path, quotas under load and desktop usability during relay failure. |

For each stage run macOS and Linux desktop tests. Include Japanese and English flows, keyring unavailable, computer sleep, verifying extra floors stay safely disabled, competing phones and one-version-old PWA clients. A malicious relay test double must be unable to read office text or cause an accepted action by modifying or replaying frames.

## Cutover and recovery

- On upgrade, disable legacy phone access and explain the change. Require fresh pairing and fresh grants. Stop old alerts. Remove obsolete desktop credentials through a versioned migration that preserves unrelated settings. Provide instructions for removing old phone certificates, profiles and bookmarks. Never uninstall a user’s VPN.
- Remove NetBird guidance, address ranking, certificate generation and trust pages (`addresses.ts`, `cert.ts`, `setupPage.ts`, `trust*.ts`, `@peculiar/*` cert dependencies), local serving on ports 47820 and 47821, bundling `out/phone` inside Electron, firewall instructions and obsolete screenshots. Replace the “we host nothing” promise in the README, website and both phone guides.
- Roll out to opt-in testers first. Keep the previous compatible relay and PWA builds available for rollback. On security incidents disable affected operations, revoke affected credentials and require re-pairing if trust is uncertain. Recovery never silently reopens a listener.
- Publish a service status message and support instructions. Phone access is optional throughout. Existing desktop workflows remain available if the relay is withdrawn.

## Reference material

- [Current phone behavior, permissions and limits](https://github.com/ginstrom/office-species/blob/main/docs/phone.md)
- [Cloudflare Durable Objects pricing and WebSocket accounting](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [WebSocket hibernation and connection lifecycle](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [WebKit Home Screen web push requirements](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
- [Noise Protocol Framework](https://noiseprotocol.org/noise.html)
