# Office Species phone access: native apps over an untrusted relay

Approved on 31 December 2026. It replaces the earlier design with a hosted web app, which is in this file's history. The steps and their results are in the [implementation plan](../implementation-plans/native-phone/index.md).

## 1. Summary

- **Replace the hosted web app with one React Native app for iPhone and Android**, built with Expo's open source tools but none of Expo's hosted services.
- **Keep the relay, the desktop client, the pairing flow, the command checks and the protocol.** Most of what is already on the relay branches survives. The hosted page, service worker and Web Push do not.
- **Keep the Noise protocol, but run it on existing libraries** instead of our own implementation. Add two hardware-backed keys on the phone that sign. They don't take part in the encryption itself. Section 6 explains this, the main technical decision.
- **Use existing libraries wherever a sound one exists.** We write only what is specific to Office Species. Section 13 lists the choices.
- **Add a small push gateway**, separate from the relay, to hold the Apple and Google credentials.
- **Build and test read-only first,** then instructions, then approvals after an LLM security review. 0.2.0 launches with all of it.
- **The weakest point becomes the desktop, not the cloud.** Agents run as the same OS user as the app. Section 9 says what can be fixed now and what can't.

What native apps gain: someone who takes over our hosting can no longer change the code that reads messages and sends approvals.

What they cost: store accounts, review delays, a new signing chain to protect, and a later 0.2.0.

## 2. Decisions made (31 December 2026)

1. **0.2.0 waits for full phone support:** viewing, alerts, instructions and approvals, in the stores on both platforms. It is the main reason to choose Office Species over Munder Difflin. So phases 1 to 7 all come before launch.
2. **Personal developer accounts.** The Google closed test (12 testers, 14 days in a row) doubles as our own test run.
3. **Instructions ask for a face or fingerprint once per session,** not each time. Section 8 defines a session.
4. **Biometrics only,** with no passcode fallback.
5. **An LLM does the security review.** Section 18 says how, and what that doesn't cover.
6. **iOS 16.4 and Android 11** are the oldest supported systems.

## 3. Highest-risk assumptions to test first

Test these in phase 1, before building screens. Each can change the design.

1. **`salty-crypto` with the `@noble` primitives can replace our own Noise code**, on the desktop and in React Native.
   - It must support `IKpsk1` and `KK`, pass the published test vectors now in the repository, and work with our current code in both directions. It has an option for fixed ephemeral keys, which those tests need. BLAKE2b has to come from `@noble`.
   - Measure handshake time on an old Android phone, because it is plain JavaScript.
   - `react-native-libsodium` 1.7.0 won't do: X25519 `crypto_scalarmult` and IETF ChaCha20-Poly1305 exist only in its web build.
   - Fallback: keep `noise.ts`, still on `@noble`. Nothing is deployed, so the Noise suite can also change.
2. **`@sbaiahmed1/react-native-biometrics` can hold both hardware keys on both platforms**, and Node's crypto on the desktop accepts the signature.
3. **The authorization key really asks every time**, can't be reused after one prompt, and stops working after a new face or finger is enrolled. Simulators don't enforce this, so it needs real phones.
4. **A Cloudflare Worker can send to Apple's push service.** Reports say it works when deployed and fails locally, but no Cloudflare documentation was found that says so. Also check that signing Google's token fits in the free plan's 10 ms of CPU.
5. **Apple accepts the app.** The reviewer has no paired computer, so the app needs a built-in demo mode, which needs Apple's prior approval. Guideline 4.2.7 on remote desktop apps could be raised. We mirror no screen, so it should not apply.
6. **The relay hibernates and stays within the free quota with real phones.** This was already an open gate and still is.

## 4. Architecture

```
  COMPUTER                        CLOUD (untrusted)              PHONE
 +-------------------+         +--------------------+      +-------------------+
 | Office Species    |  wss    | Relay              | wss  | Native app        |
 | desktop           |-------->| Worker + Durable   |<-----|                   |
 |                   |         | Object             |      | session key       |
 | decides, checks,  |<=======  end-to-end encrypted  =====>| identity key (HW) |
 | runs              |         +--------------------+      | authorize key (HW)|
 |  ^                |         +--------------------+      +-------------------+
 |  | same OS user   | https   | Push gateway       |               ^
 |  v                |-------->| separate Worker    |--> APNs/FCM --+
 | AI agents         |         +--------------------+   fixed, generic text
 +-------------------+
```

**Who holds what**

- **Desktop:** the paired phones, permissions, pending requests and receipts. It alone decides and runs.
- **Relay:** routing IDs, hashed renewal credentials and counters. No messages, no office content.
- **Push gateway:** Apple and Google credentials. No list of phones, no office content.
- **Phone:** its keys, the pairing record and the last view without approval contents.

**Trust boundaries**

- Phone to relay to desktop: the relay is treated as hostile.
- Desktop to agents: agents are treated as hostile. This boundary is only partly enforced today.
- Agent text to phone screen: always untrusted.
- Four release paths, each with its own credentials: phone app, desktop app, relay, push gateway.

## 5. Threat model

**We defend against**

- Someone who fully controls the relay, our domain or our Cloudflare account.
- Someone on the network.
- Someone who finds or steals a locked phone, or photographs an old QR code.
- An agent that writes misleading text, or tries to approve its own request.
- Someone who takes over the push gateway.

**We don't fully defend against**

- Malware with full control of an unlocked phone. It can show one thing and sign another.
- Any program running as the desktop user with no sandbox.
- Someone who controls our store accounts or the desktop release. Staged releases limit the damage.
- Someone who can force the owner to authenticate.
- Loss of availability. A hostile relay can always refuse service.

## 6. Keys and encryption

**The constraint.** The iPhone's Secure Enclave works with P-256 keys and has no Curve25519. Android's StrongBox lists P-256 only. Our Noise encryption uses X25519. So the encryption key can't live in hardware on both platforms.

**The recommendation: encrypt in software, authenticate in hardware.** The protocol already has a slot for this. After the Noise handshake, the phone sends an `auth` message bound to that handshake.

- **Session key (X25519, software).** Used by Noise as now. Stored in the iOS Keychain for this device only, or wrapped by an Android Keystore key.
- **Device identity key (P-256, hardware, no prompt).** Signs the handshake hash on every connection. A copied session key alone can't connect.
- **Authorization key (P-256, hardware, biometric prompt on every use).** Signs one exact approval, or one unlock for a session of instructions. Never used to connect.

Signing the handshake hash is the channel binding that the Noise specification describes. It needs no new cipher or handshake. The desktop pins both public keys at pairing.

**Rejected alternatives**

- Noise over P-256: not in the Noise specification, and no reviewed library was found for it.
- HPKE or another protocol: replaces working code and gives no session on its own.
- Mutual TLS through the relay: needs certificates and gives no simple verification code.
- `expo-local-authentication` for approvals: it only answers yes or no to JavaScript, and that answer proves nothing to the desktop.
- `expo-secure-store` for the hardware keys: it hands the secret to JavaScript. It is fine for the session key.

**Our own Noise code is replaced.** It was 741 lines in `src/shared/phone/noise.ts`, which now joins these libraries. The libraries compared:

- **`salty-crypto` (chosen).** Implements Noise itself, takes pre-shared keys, exposes the handshake hash and lets us plug in other primitives. Its README says it passes the `snow` and `noise-c` test vectors. Against it: one maintainer, a release candidate, few users, and no known audit.
- **`noise-handshake`.** Far more used, but it supports the pre-shared key only in position 0, and our pairing needs position 1.
- **`@chainsafe/libp2p-noise`.** Fixed to another handshake pattern.

For the primitives, use `@noble/curves`, `@noble/ciphers` and `@noble/hashes`. Cure53 and Trail of Bits have audited parts of them. No JavaScript Noise library found has been audited as a whole, so our review still starts here. It has much less of our own code to read.

**Platform behavior to rely on, and to test**

- iOS: create the authorization key with `biometryCurrentSet`. In the chosen library that means asking for `strong`, because its default is the looser `biometryAny`. Leave device credentials off.
- Android: strong biometrics only, timeout 0, so every use needs a prompt. New enrollment then invalidates the key by default.
- Android: accept only keys reported as in a trusted environment or StrongBox. Prefer StrongBox and fall back when it's missing.
- An invalidated key drops the phone to viewing. Restoring it needs confirmation on the desktop.

**Reduced mode.** With no hardware key, the phone can view and get alerts only. With hardware but no strong biometrics, it can also pause and stop. The desktop shows which mode each phone has. It has to take the phone's word for this on iOS. Android key attestation can prove more, and is an optional later step.

## 7. Pairing and connection

```
 Desktop                      Relay                       Phone app
    | creates one-time invite   |                             |
    | shows QR ---------------- (camera, never the relay) --->|
    |                           |<---- connect, pair slot ----|
    |<================ Noise IKpsk1 handshake ===============>|
    |<======= both P-256 public keys, signed over hash =======|
    | shows 6-digit code        |        shows the same code  |
    | user presses "They match" |                             |
    |======== channel, device ID, "view only" ===============>|
    |                           |                             |
    |<======= later: Noise KK + identity signature ==========>|
    |======== fresh snapshot, then controls ================>|
```

- **Invitation:** two minutes, single use, one phone at a time. Restart, cancel or mismatch ends it.
- **The QR code is plain data, not a web link.** Only the app's own scanner reads it. A link could pass the secret to a web page or to another app that claims the same address.
- The desktop shows a separate "Get the app" QR code first, for people who don't have it.
- **Replay and reordering:** already refused by the Noise counters. Any failure closes the connection.
- **Downgrade:** the version is bound into the handshake. The desktop refuses versions below its minimum.
- **Update needed:** because the version is bound in, two ends with different versions only see a failed decryption. So each end also states its supported versions outside the encrypted part, before the handshake.
  - The relay can forge or drop that statement. It may therefore only show "Update the app" or "Update Office Species on your computer". It never changes the version used, deletes a pairing or opens a link.
- **After a disconnection** the app never resends. It asks what happened to each operation ID.
- **Removal:** the desktop cuts the session first, then tells the relay and drops the push handle. The other phones keep working.
- **Origin check:** the relay's exact-Origin rule protected a web page. Native clients can claim any Origin, and React Native may send one by itself. Drop the rule and rely on tickets.

## 8. Permissions, instructions and approvals

Today there are two permissions: `command` covers everything except approvals, and `approve` needs `command` too. Store separate capabilities but show only four choices, because seven switches is too many for nontechnical users.

- **View (default).** Office status. Alerts are the phone's own choice.
- **Pause and pick answers.** Pause, stop, and choose from offered options. Agents write those options, so an option can still have consequences.
- **Give instructions.** Free text, typed answers, notes to agents, resume and go-on. Unlocked once per session with the authorization key.
- **Approve.** Allow or deny a held operation. Always signed with the authorization key.

Pairing, permissions and security settings exist only on the desktop. The protocol has no message for them, and must never get one.

**What "once per session" means**

- The first instruction asks for a face or fingerprint. The phone signs a one-time challenge from the desktop, and the desktop unlocks instructions for that phone.
- The desktop keeps the unlock in memory and enforces its end: after 10 minutes without the app in front, after 8 hours, when a permission changes, or when either app restarts.
- A short network change doesn't end it. The phone reconnects with its identity key as usual.
- Approvals never use this unlock. Each one asks again.
- The remaining risk: someone who takes the phone while it is unlocked can send instructions until the session ends.

**What an approval signs**

- A fixed purpose label and version, so it can't be mistaken for another signature.
- The desktop, phone and current session (handshake hash).
- The request ID, its revision and its deadline.
- Engine, agent, agent session, folder, tool and full input. The existing digest covers these.
- The office or project, which today's digest doesn't include.
- The decision, the operation ID and a one-time challenge from the desktop.

**The phone computes the digest from what it displays.** It doesn't sign a digest sent to it. This ties the signature to the screen's content.

```
 Desktop                                         Phone
   | request held, full contents + challenge ----->| shows the real action
   |                                               | user reads, presses Allow
   |                                               | Face ID / fingerprint
   |<---- operation ID, decision, signature -------|
   | check grant, signature, challenge, deadline,  |
   | digest, still pending                         |
   | save the receipt, check again, then hand over |
   |---- applied / refused / unknown ------------->|
```

**Rules kept from the current code**

- A receipt is saved before anything runs. The same ID with other contents is refused.
- The first decision wins, on the desktop or any phone.
- Permission and office are checked again immediately before running.
- After a crash in the middle, the result is "unknown" and a person decides. We never promise exactly-once.
- Requests that can't be shown in full stay on the desktop.
- A notification only opens the app. It has no approve button.
- `REMOTE_APPROVALS` stays `false` until the review is signed off.

**Limit to state plainly:** a biometric prompt proves that an enrolled person touched the phone. It doesn't prove they read the command.

## 9. The desktop boundary

This comes from reading the code, not from trying to attack it.

**What agents can reach today**

- **Phone records and permissions** (`phone/secrets.json`): encrypted, and writes are denied to Claude Code's tools, its sandboxed shell and Codex's sandbox. The deny rules I found cover writing, not reading.
- **An older copy of that file** can be put back, restoring a removed phone at the next start. This is already documented.
- **Phone on/off** (`phone/office.json`): not encrypted.
- **Credentials:** on Linux, other programs of the same user can often read an unlocked keyring.
- **Unsandboxed agents:** only Claude Code and Codex get a sandbox. If Claude Code's sandbox is unavailable, the agent still starts.
- **The app's buttons:** an agent that can operate the screen can press them, including pairing.
- **The app itself:** there are no Electron fuse settings. Mac builds are signed only if a certificate is present. The updater downloads nothing, which helps.

**Fix within the current app (before phase 5)**

- Deny agents reading, as well as writing, the phone folder.
- Refuse remote instructions and approvals for any agent without a working sandbox.
- Ask for Touch ID or the system password on the desktop to pair a phone or raise a permission. This stops an agent that only clicks. Linux needs a polkit equivalent.
- Tell every paired phone, and show on the desktop, when a phone or permission is added.
- Move the on/off setting into the sealed file, with a counter kept separately to detect an old copy.
- Sign and notarize the Mac app. The Apple membership needed for the phone app covers this too.
- Turn off Electron's debugging and `NODE_OPTIONS` entry points. `ELECTRON_RUN_AS_NODE` must stay until the hook launcher stops using it.

**Needs stronger separation (not now)**

- A small separate service, under its own OS user, that holds keys and permissions.
- Running agents as another OS user or in a container.

Until one of those exists, invariant 10 holds only for sandboxed agents. The app and the docs should say so.

## 10. Security invariants, assumptions and residual risks

1. **The desktop is the only authority.** Assumes the desktop is not compromised. Residual: programs running as the user.
2. **The relay is untrusted.** Assumes the Noise code is correct. Residual: the Noise library has no known audit, and an LLM review doesn't replace one.
3. **Relay takeover exposes nothing and authorizes nothing.** Assumes the QR code isn't seen by an attacker who also controls the relay. Residual: it sees IP addresses, timing, sizes and routing IDs, and can block service.
4. **App distribution is separate from the relay.** Assumes separate accounts and credentials. Residual: one person's email or computer may unlock all of them.
5. **Code arrives only in signed releases.** Assumes `expo-updates` is never installed; a CI check enforces it. Residual: a stolen store account or a bad dependency.
6. **No stored messages in the cloud.** Assumes no payload logging. Residual: Cloudflare, Apple and Google keep their own metadata.
7. **Fails closed.** Assumes every error path denies. Residual: bugs, so tests remove each check and expect a failure.
8. **An outage doesn't touch local work.** Assumes nothing local waits on the network. Residual: a held request waits for its timeout, then returns to the terminal.
9. **Each phone can be revoked.** Assumes you can reach the computer. Residual: a thief with an unlocked phone acts until then, and an offline phone keeps its last view.
10. **Agents can't grant themselves permissions.** Assumes the sandbox works. Residual: section 9.

## 11. Push notifications

**Credentials live only in the push gateway**, a separate Worker with its own deploy token. A separate Cloudflare account is better still, if their terms allow it, because the free quota is shared across an account. Putting this in the relay would end its role as pure transport.

**It needs no database:**

1. The phone gets its Apple or Google token and sends it to the gateway.
2. The gateway returns the token encrypted under its own key, with an expiry. This is the push handle.
3. The phone gives the handle to the desktop through the encrypted channel.
4. To alert, the desktop sends the handle and an alert type. The gateway decrypts it and sends fixed text.

- The text is one of a few phrases built into the app, such as "Someone needs an answer". The request can't carry free text.
- Only someone holding a handle can alert that phone, with a rate limit per handle and address.
- A stolen gateway can send false generic alerts and learn tokens. It can't read the office or approve anything.
- To revoke, the desktop deletes the handle, and the app renews its token when it is unpaired.
- Don't use Expo's push service. It would be one more party holding credentials and tokens.
- Keep the desktop's alert outbox in `alerts.ts`. Replace only the sending part.

## 12. Untrusted content

- Agent text is always plain text. No WebView, no HTML, no Markdown links.
- Keep the current rule that marks hidden and direction-changing characters.
- Approval screens are built from validated fields, in a distinct look: no characters, no voices, a fixed layout.
- Show the actual command and folder first. The agent's explanation comes below, labeled as the agent's words.
- Long content must be scrolled to the end before Allow works. If it can't be shown in full, there is no Allow.
- Block screenshots and app-switcher previews on approval screens where the platform allows it.

## 13. Technology choices

- **Expo SDK 58 with React Native 0.88**, using generated native projects. Expo gives us camera, notifications and native modules without hand-maintaining two projects. Bare React Native gives slightly more control and much more upkeep.
- **Build without Expo's servers.** Expo documents local release builds with Xcode and Gradle. No Expo account.
- **Don't install `expo-updates`.**
- **Where a key is kept: our own `key-level` module.** On Android the library below reports every key as hardware without asking the system, so its answer can't decide what a phone may do. The module only reads what the system says, in about 20 lines for each platform.
- **Hardware keys: `@sbaiahmed1/react-native-biometrics`.** From its source, it makes several named P-256 keys, with or without a prompt, in the Secure Enclave or Android Keystore, and asks on every use. It is actively maintained and had about 159,000 downloads last month. The alternatives I checked have almost no users. Pin the exact version and review its native code, since it is a small project. Write our own module only if it fails phase 1.
- **Session key:** `expo-secure-store`. **Random numbers:** `expo-crypto`.
- **QR scanning:** `expo-camera`. **Alerts on the phone:** `expo-notifications`, with Apple's and Google's own tokens.
- **Push gateway:** `jose` for signing and for encrypting the push handles, and plain `fetch` to Apple and Google. The Workers package for Apple push was last published in January 2025, so use it as a reference only.
- **Rule for new libraries:** maintained, permissive license, exact version, and native code read before it goes in. If the only choice for a security job is obscure, say so in the review.
- **App Attest and Play Integrity: not at first.** They could reduce abuse of registration, but desktops register too and can't use either. Play Integrity doesn't treat sideloaded apps as licensed. Rate limits do more. Reconsider if abuse appears.

## 14. Repository changes

**Structure**

- `mobile/`: the new app, a separate package like `relay/`, with its own lockfile. It needs React 19 while the desktop uses React 18, so don't merge them into one workspace.
- `push/`: the gateway Worker.
- `src/shared/phone/`: protocol, limits, Noise and envelope, as now.
- `src/shared/phoneClient/`: the logic moved out of `src/phone/`. Metro reads it from the parent folder.

**Keep**

- `relay/`, `relayClient.ts`, `sessions.ts`, `commands.ts`, `commandRecord.ts`, `view.ts`, `protocol.ts` and the relay stand-in for tests.
- The removal of NetBird, certificates and local ports, already done on the relay branch.

**Refactor**

- `noise.ts`: becomes a thin wrapper that keeps its current interface, with `salty-crypto` and `@noble` underneath. `relayClient.ts` barely changes.
- `connection.ts`: use that wrapper instead of importing libsodium. It already receives its socket, fetch, clock and storage from outside.
- `commands.ts`, `model.ts`, `routes.ts`, `steps.ts` and most of `approval.ts` from `src/phone/`: move to shared.
- `devices.ts`: add the two public keys, hardware level and capabilities.
- `relayProtocol.ts`: replace the web link with the plain QR payload.
- `alerts.ts`: send to the gateway. Remove Web Push.
- `protocol.ts`: identity signature, capabilities, signed approvals, push handle in place of the subscription.
- Locales: the phone strings stay in `src/locales`, English and Japanese first.

**Replace:** the screens in `src/phone/screens`, `storage.ts` and the platform files.

**Remove once the native app works:** the rest of `src/phone`, `sw.js`, `vite.phone.config.ts`, `web-push`, Pages deployment, the feasibility web app and the hosted-code review document.

**The relay work in progress**

- Finish: admission limits, budget warnings, silent-desktop detection and the desktop side.
- Stop: web page polish, the web demo, service worker checks and hosted docs.
- **Don't merge the relay branch to `main` yet.** It has already removed the old phone access, so users would have none.
- Nothing is deployed, so there is nobody to migrate and the wire format can change freely.

## 15. Releases and operations

- **Relay, push gateway, desktop and phone app:** separate deploy credentials, each in a protected GitHub environment that needs the maintainer's approval. `main` currently has no branch protection; add it first.
- **Accounts:** hardware security keys for GitHub, Cloudflare, Apple, Google and the domain registrar.
- **Signing keys:** Google Play App Signing, with our upload key kept offline. Apple certificates stay out of the repository.
- **Dependencies:** exact versions, committed lockfiles, install scripts off by default, review of every new native package.
- **Rollout:** TestFlight and Play closed testing, then staged release. Stores can't roll an app back, so a fix is a new version. Keep the relay compatible with the previous app version.
- **Telemetry:** totals only. No payloads, tokens, routing IDs or addresses.
- **Quota:** warnings at 50, 75 and 90%. New registrations are throttled first. Paid billing is never switched on automatically.
- **Emergency:** the relay can stop pairing or all traffic. The desktop has local switches for instructions and approvals. The relay can never turn a feature on.
- **Incident:** stop the affected path, revoke credentials, publish a notice, require new pairing if keys may be exposed.

## 16. Cost

- **Relay and push gateway:** zero on Cloudflare's free plan during the pilot. The limit is 100,000 Worker requests a day per account, shared by all users. Going past it stops phones for everyone until 00:00 UTC.
- **Apple:** a yearly membership, about 99 US dollars. Confirm at sign-up.
- **Google Play:** 25 US dollars once.
- **Builds:** no fee on your Mac.
- **Test phones:** not estimated. **Security review:** LLM usage only.

## 17. Phases and gates

Each phase ends with macOS and Linux checks, English and Japanese, and a recorded result.

1. **Feasibility.** The six tests in section 3, on one real iPhone and one real Android phone, plus the published Noise vectors. *Gate: the maintainer accepts the results, or this design changes.*
2. **Pairing and read-only view.** Includes demo mode, removal and reduced mode. *Gate: four of five new users see their office over mobile data within a minute of opening the installed app. A hostile relay reads and changes nothing.*
3. **Alerts.** Push gateway and both platforms. *Gate: they arrive on locked real phones, contain nothing private, and stop after removal. Start the Google closed test here, so its 14 days run alongside phases 4 to 6.*
4. **Pause, stop and pick answers.** *Gate: the connection is cut right after sending, and nothing runs twice, also across a desktop restart.*
5. **Instructions.** Needs the desktop fixes in section 9. *Gate: LLM review of the encryption, keys and pairing; unsandboxed agents are refused; an ended session asks again.*
6. **Approvals.** *Gate: LLM review of approvals and the desktop boundary; every item in section 18 passes; the maintainer signs off.*
7. **Hardening and cleanup.** Staged store release, load test, incident drill, legacy removal and docs. *Gate: a rehearsed key loss and a rehearsed relay takeover; both stores have approved the app. Then 0.2.0 launches.*

## 18. Tests and release criteria

- **Real iPhone and Android:** Wi-Fi to mobile data and back, airplane mode, app in the background, phone restart, low power mode.
- **Desktop:** sleep, restart, locked keyring, more than one office, two phones deciding at once.
- **Hostile relay:** drop, delay, repeat, reorder, swap phones, replay an old session, force an old version.
- **Approvals:** changed command, folder or project; expired; already answered; revoked during the prompt; signature reused in another session.
- **Keys:** new fingerprint, removed screen lock, restored backup, reinstalled app, copied session key.
- **Interruption:** kill the desktop before saving, after saving, and during the hand-over.
- **Desktop boundary:** a sandboxed agent tries to read and change the phone files, start the app with other options, and approve its own request.
- **Versions:** the previous app with the new desktop, and the reverse.
- **LLM security review:**
  - Use a model from another vendor than the one that wrote the code, plus a fresh Claude session. Neither sees our conclusions, only the code, this design and the threat model.
  - Each reviews one area at a time: encryption and pairing, hardware keys, approvals, desktop boundary, relay and push.
  - Every finding needs a failing test or a concrete attack path. Every serious one is fixed and reviewed again.
  - The maintainer signs off on the results. The models only advise.
  - **What it doesn't cover:** models can share blind spots, and it isn't an audit. Don't describe the app as "independently audited". A human review of the encryption and approvals can still be added later.
- **Release blockers:** any plain text at the relay, any action without a valid grant, any double run, any approval without a fresh prompt.

## Sources

- [Noise specification](https://noiseprotocol.org/noise.html)
- [salty-crypto](https://www.npmjs.com/package/salty-crypto), [noble audits](https://paulmillr.com/noble/) and [react-native-biometrics](https://github.com/sbaiahmed1/react-native-biometrics)
- [Apple: Secure Enclave](https://developer.apple.com/documentation/cryptokit/secureenclave) and [access control flags](https://developer.apple.com/documentation/security/secaccesscontrolcreateflags)
- [Android Keystore](https://developer.android.com/privacy-and-security/keystore) and [key settings](https://developer.android.com/reference/android/security/keystore/KeyGenParameterSpec.Builder)
- [Expo SDK versions](https://docs.expo.dev/versions/latest/), [local builds](https://docs.expo.dev/guides/local-app-production/) and [direct push](https://docs.expo.dev/push-notifications/sending-notifications-custom/)
- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Workers client for Apple push](https://github.com/themintchoco/cloudflare-apns2) (community project)
- [Firebase sending](https://firebase.google.com/docs/cloud-messaging/send/v1-api)
- [Google Play testing rule](https://support.google.com/googleplay/android-developer/answer/14151465) and [registration fee](https://support.google.com/googleplay/android-developer/answer/6112435)
- [Play Integrity](https://developer.android.com/google/play/integrity/overview)
- [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
