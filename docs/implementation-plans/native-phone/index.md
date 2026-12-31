# Native phone apps: implementation plan

- **Design:** [phone-relay.md](../../designs/phone-relay.md). Its section 17 has all seven phases. Only phase 1 is planned here, because its results can change the rest.
- **Branch:** `native-phone`, from `phone-relay-main`. Neither is merged to `main` before a native client exists: the relay branch has already removed the old phone access.
- **Earlier plan:** [phone-relay](../phone-relay/index.md), whose relay and desktop steps are still in use.

## Phase 1: feasibility

| ID | Question | Status |
| --- | --- | --- |
| native-01 | Can existing libraries replace our Noise code? | done on the desktop |
| native-02 | Does the same code run in React Native, fast enough on a real phone? | done |
| native-03 | Can the phone's hardware sign the session and each approval, and can the desktop check it? | done, apart from the checks listed as not tested |
| native-04 | Can a Cloudflare Worker send through Apple and Google within the free plan? | done. Cold starts come close to the CPU limit |
| native-05 | Does the relay sleep and stay in the free quota with real phones? | in progress |
| native-06 | Will Apple accept an app with a demo mode? | the question to Apple is to be sent |

**Gate:** the maintainer accepts the results, or the design changes.

### native-01: Noise on existing libraries

- `src/shared/phone/noise.ts` keeps its interface. The handshake is `salty-crypto` 1.0.0-rc.4, and the primitives are `@noble`.
- **Published vectors:** `IKpsk1` and `KK` match byte for byte, and a change to any handshake byte is refused (5 tests).
- **Old and new code together:** 240 pairings and reconnects, each side in turn, with messages up to 200 KB. Run once from a scratch script. A kept test covers messages up to the relay's 262,144 bytes.
- **The rest:** the 20 other test files that touch the phone's pairing, relay or sessions pass (750 tests), as do the typecheck, both builds and the license check. 
- **What the wrapper adds,** because `salty-crypto` leaves it to the caller: key lengths, whose turn it is, one kind of error, wiping of keys, and a limit of 2^31 - 1 messages. Its counter leaves the standard's sequence after that.
- **Open:** Noise limits a message to 65,535 bytes, and the relay allows 262,144. The code before this did too. Split larger messages in phase 2, while the wire format can still change.
  - **Why it can't wait longer:** ordinary offices already exceed one relay frame. The relay session measured 10 agents with 100 finished jobs: 182 KB at one piece per job, 330 KB at three and 699 KB at eight.
  - **Until then,** the desktop leaves out the oldest finished jobs and sends how many as `office.left`. The apps should show it. Approvals are never left out, so about 16 of the largest would still not fit.
  - **Cost:** each part counts toward the relay's daily frame limits.

### native-02 and native-03: the test app

`mobile/` holds a test app and `mobile/phase1/desk.cjs`, a stand-in for the desktop that uses the desktop's own `noise.ts` and Node's crypto.

1. `cd mobile && npm install --ignore-scripts && npm run prebuild`
2. `cd android && ./gradlew :app:assembleRelease`, then install the APK. It needs JDK 17.
3. `npm run desk`, and `adb reverse tcp:8799 tcp:8799`.
4. Open the app. It pairs, reconnects and signs by itself. "Sign with biometrics" needs a person, every time.

**Found while building:** on Android `@sbaiahmed1/react-native-biometrics` 1.0.1 says "hardware" for every key without asking the system. `mobile/modules/key-level` reads the real answer.

**Results on an Android 15 emulator, release build.** Its keys are in software and the Mac was heavily loaded, so this shows behavior, not hardware protection or speed.

| Check | Result |
| --- | --- |
| Pair, reconnect, send 200 KB both ways | works |
| Identity key signs the session without a prompt, and Node accepts it | yes |
| Two approvals in a row | a prompt for each, and nothing signed before the touch |
| Approval signature checked against another command or session | refused |
| Cancel, or a finger that isn't enrolled | nothing signed |
| Approval key after a new fingerprint is enrolled | no prompt, "Key permanently invalidated"; `isKeyValid` says false |

- **For the app:** call `isKeyValid` before an approval. When it says false, the phone has to be paired again before it can approve.
- **For the app:** sign with the identity key through `sign`, never `signWithOptions`. In the iPhone simulator the second one asks for the passcode even for a key that needs no prompt.

**Results on a Pixel 8, Android 17, release build**

| Check | Result |
| --- | --- |
| Where the keys are | both in StrongBox |
| Approval prompt | enforced by the hardware, biometrics only, ends when a fingerprint is added |
| Pairing, both ends on the phone | 163 ms, the first 170 ms |
| Reconnecting, both ends on the phone | 159 ms |
| Encrypt and decrypt 200 KB | 66 ms |
| Two approvals with a real fingerprint, in separate sessions | both signed, and Node accepts them |
| Cancel | nothing signed, `USER_CANCELLED` |

**Results on an iPhone 16e, iOS 27.2.1, release build**

| Check | Result |
| --- | --- |
| Where the keys are | both in the Secure Enclave |
| Session signed without a prompt | yes, and Node accepts it |
| Pairing, both ends on the phone | 96 ms, the first 91 ms |
| Reconnecting, both ends on the phone | 93 ms |
| Encrypt and decrypt 200 KB | 72 ms |
| Two approvals with Face ID | a Face ID check for each, both signed, and Node accepts them |

**iPhone 17 simulator, iOS 27.2:** pairs, reconnects and signs the session without a prompt. Its keys are in software.

- **For the app:** create the keys once, with `failIfExists`. The test app makes new ones at each start. When it started twice at the same moment, each copy replaced the other's keys and one session was rightly refused.
- **Not tested on real hardware:** Cancel on the iPhone, and a new face or fingerprint on either phone. Both work on the Android emulator.

### native-04: push gateway

- Signing and sealing with `jose`, measured in Node on a Mac: 0.2 ms to seal a push handle, 0.1 ms to open one, 0.1 ms for Apple's token and 1.4 ms for Google's. The free plan allows 10 ms.
- **A deployed Worker reaches both services.** With throwaway keys, Apple answered 403 `InvalidProviderToken` and Google 400 `invalid_grant`. The test is in `mobile/phase1/push`.
- **CPU on the deployed Worker,** 10 requests each, Cloudflare's own numbers: Apple 1 to 13 ms, Google 2 to 10 ms, all successful. Cold starts are the slow ones, and are close to the free plan's 10 ms.
- **For the gateway:** keep Apple's and Google's tokens in memory until they run out. Don't sign one for each notification.
- **Real notifications** from the deployed Worker reached the iPhone (Apple's sandbox) and the Pixel, each unlocked and locked. No Expo push service.

### native-05: relay on staging

- `office-species-relay-staging` is deployed at `relay-staging.officespecies.com`.
- **Reconnect test:** 5 desktops with 2 phones each, all dropped at once. All 15 came back, the last after 5.2 s, and the limits held.
- **Idle cost: next to nothing.** `mobile/phase1/idle.cjs` kept one desktop and two phones connected for 5 h 36 min, with one message an hour. Cloudflare's totals for that whole UTC day, with the reconnect test included, were 0.545 GB-s, 273 Durable Object requests and 172 rows written. An object awake all that time would have used about 2,600 GB-s, so the relay does sleep. The free plan allows 13,000 GB-s a day.
- **It wakes quickly.** After an hour's quiet, a message went to the desktop and back in 63 to 93 ms (six times).
- **Connections do drop.** Four times in those hours one or more sockets closed without warning (1006). All came back in about 5 s, which is the script's own wait. The cause is unknown: it could be the Wi-Fi, the provider or Cloudflare. The app has to treat this as normal and reconnect quietly.
- **Errors in the dashboard** are all disconnected clients. No exceptions, no CPU or memory limits reached.
- **Strangers' requests:** 390 of the Worker's 541 requests got a 404. They are probably scanners, which wasn't checked. They count towards the free plan's 100,000 requests a day.
- **Open:** what a phone in use costs, whether `bufferedAmount` exists on Cloudflare, and whether a socket whose client never answers Close is dropped.

## What the relay branch hands to phase 2

From the relay's final reviews (`phone-relay-main` at 7d20c8b). The phone app has to:

- **Tie what it stores to the pairing's own key,** not only to the device ID. A hostile second computer could reuse an ID.
- **Put a deadline on ticket requests.** The web app's code has none.
- **Never delete a pairing on the relay's word** (401, 403, 404, 4003 or 4004). Say "refused" and try again every 60 seconds. Only the desktop's encrypted `bye: removed` deletes one.
- **Stay within the limits:** 30 messages at once, then 2 a second, with stops counted separately, and 3,500 frames a day. Over the first the desktop sends `bye: quit`. Over the second the relay closes with 4029.
- **Show `office.left`,** the number of finished jobs left out of a large view.
- **Give the person about 2 minutes** to confirm the pairing code.
