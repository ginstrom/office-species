# native-16, attacker 2 (everyone but the relay's operator), commit a77a65c

Verdict: **incomplete**. Stopped early on the coordinator's word (move to another machine).
**No test was written or run, so there are no run IDs and no test source to hand on. Every item below comes from reading only.**
Phone screens were read on branch native-13, `src/phone/text.tsx` on native-14.

## Findings (all non-blocking until a test confirms them)

1. **Medium. A phone that vanishes while in front holds back its alerts.** (The `front: false` lead.)
   - Where: `src/main/phone/sessions.ts` (`begin`: `front: () => c.front`, changed only in `receive`), `src/main/phone/index.ts:451`, `src/main/phone/alerts.ts:539-573`.
   - Path: the phone says `front: true`, then loses its network or battery, or is killed. No `front: false` arrives. The desktop has no expiry for `front`, and its ping checks only its own socket to the relay. Until the relay closes the dead phone socket, alerts.ts:573 skips every decision alert and alerts.ts:560 drops finished-job alerts.
   - Also: `PhoneConnection.front` (`src/shared/phoneClient/connection.ts:1331`) ignores the result of `say`.
   - Likely: fairly, no attacker needed. Unknown: how long the relay keeps such a socket. Not measured.
   - Fix: let `front` expire unless the phone was heard from recently. The phone's quiet check (`watch`, connection.ts:1052) restarts with every message it HEARS, so a busy office can keep a live phone silent. It must then ask every minute while visible, whatever it hears.
   - Test to write: in `test/phone-sessions.test.cjs`, sign in, send `front: true`, move the clock an hour with ticks and no close, expect `front()` false. By reading, it fails today.

2. **(Accepted by the maintainer on 1 January 2027: no fix needed.)** **Medium harm, low likelihood. A hostile computer replaces the first pairing before anyone compares the digits.**
   - Where: `src/shared/phoneClient/connection.ts`, `pairWithInvitation` (step `await-paired`) and `replaceWith`.
   - Path: the person scans the hostile code and taps "Replace and connect". The hostile desktop sends `paired` as soon as it has the keys. The phone accepts it, saves it, and deletes the old record and keys. A Cancel during the save is too late by design ("Cancelled too late, it's paired all the same").
   - Result: the first pairing is lost on the phone, which shows the hostile office. The first computer's keys and content are not exposed. The digits protect the computer, not the phone.
   - Limit: needs the person to scan and confirm the replacement.
   - Fix: when a pairing exists, ask on the phone too whether the digits match before `replaceWith`. This is a design decision: section 7 puts the yes on the computer only.

3. **Medium. An agent can make the office too large for any phone.**
   - Where: `src/main/phone/view.ts`, `toFit` (`tooLarge`, log at :393); `src/main/phone/viewQuestions.ts` (`Q_MAX` 4000, no limit on the number of questions); `src/main/phone/relayClient.ts`, `sendMessage` and `link.send`.
   - Path: `toFit` shortens jobs and earlier answers, but keeps open questions whole. Each carries its text twice (`q` and `ref.q`), so about 130 open ASCII questions of 4000 characters, or about 45 Japanese ones, pass 1 MiB (estimate). The relay client then closes the connection instead of sending, for every phone, at every reconnection.
   - Result: no phone can see the office, so an agent can hide what it does. The computer only logs it.
   - Not checked: the last lines of `toFit`, and whether the computer's screen or an earlier layer limits cards.
   - Fix: limit the questions sent, and say how many more are on the computer.

4. **Low.** About the relay's registration limits. Kept out of this public copy; the maintainer has it.

5. **Low. A tapped alert's ID goes to the next computer.**
   - Where: `connection.ts`, `replaceWith` clears `opened` but not `this.tapped`; the `welcome` case then sends it (after :1202).
   - Result: a second computer gets one alert ID of the first. No content.
   - Fix: `this.tapped = null` in `replaceWith`.

## Attacks that failed (by reading)
- View-only phone sends commands: `commands.ts:345` refuses all while `REMOTE_INSTRUCTIONS` is false.
- View-only phone reads approval actions: `view.ts:379` removes them.
- Phone names an internal push address: whole-host allowlist, and a lookup that rejects private addresses.
- Flooding: allowance kept by device across reconnections; 20 connections a minute; 4 welcomes in 2 s.
- Endless or broken message parts: 64 KiB limit and 30 s deadline.
- Not reading, to fill the desktop's memory: that phone alone is closed at 2.5 MiB.
- Using up other phones' frames: per-phone limits add up to less than the route's.
- Staying after removal: session cut, channel revoked at the relay, failed revokes retried.
- Signing in as another phone: device is tied to the channel, and the signature to the handshake.
- A second computer's `bye: removed` deleting the first pairing: deletion is by pairing ID.
- A second computer sending the phone to another relay: the origin is the app's own.
- Guessed or garbage routes at the relay: no tables are made, wrong tokens get 401 before any count.
- Agent text as link or HTML, or with hidden or direction characters: plain `Text`, no link detection, characters marked.
- Noise: turn order, all-zero shared secrets, nonce limit, failed decryption keeping its counter, length-prefixed prologue, and wiping after failure or split all looked right.

## Coverage by role
| Role | State |
|---|---|
| 1. Hostile phone | Mostly read. Not read: most of `commands.ts`, `devices.ts`, `takeAlertMessage` |
| 2. Second computer | Mostly read. Not read: QR parsing, Scanner |
| 3. Agent | Partly. Not read: Home, Agent, Job, Question pages; lookalike names, stacked accents, fake line breaks, very long names, effect of a 1 MiB view on the phone |
| 4. Phone's storage, locked phone | **Barely covered.** Seen only: keychain items are `WHEN_UNLOCKED_THIS_DEVICE_ONLY`; the view is encrypted in the cache folder; the identity key needs no prompt. Not read: most of `mobile/src/storage.ts`, `hardwareKeys.ts`, app switcher picture, backups, leftovers after removal |
| 5. Internet | Admission and worker read; `installationDo.ts` in part. Not read: reset, revoke, alarm, `tickets.ts`, `admissionDo.ts` |
| 6. Noise | `noise.ts` and `channel.ts` read whole. Not read: salty-crypto itself. Test vectors not run |

No role is finished, since nothing was tested. Carry on with role 4, then tests for findings 1 and 3.
