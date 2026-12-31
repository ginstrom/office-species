# Native phone apps: implementation plan

- **Design:** [phone-relay.md](../../designs/phone-relay.md). Its section 17 has all seven phases. Only phase 1 is planned here, because its results can change the rest.
- **Branch:** `native-phone`, from `phone-relay-main`. Neither is merged to `main` before a native client exists: the relay branch has already removed the old phone access.
- **Earlier plan:** [phone-relay](../phone-relay/index.md), whose relay and desktop steps are still in use.

## Phase 1: feasibility

| ID | Question | Status |
| --- | --- | --- |
| native-01 | Can existing libraries replace our Noise code? | done on the desktop |
| native-02 | Does the same code run in React Native, fast enough on a real phone? | in progress |
| native-03 | Can the phone's hardware sign the session and each approval, and can the desktop check it? | in progress |
| native-04 | Can a Cloudflare Worker send through Apple and Google within the free plan? | needs accounts and a deployment |
| native-05 | Does the relay sleep and stay in the free quota with real phones? | needs a staging deployment |
| native-06 | Will Apple accept an app with a demo mode? | needs the Apple account |

**Gate:** the maintainer accepts the results, or the design changes.

### native-01: Noise on existing libraries

- `src/shared/phone/noise.ts` keeps its interface. The handshake is `salty-crypto` 1.0.0-rc.4, and the primitives are `@noble`.
- **Published vectors:** `IKpsk1` and `KK` match byte for byte, and a change to any handshake byte is refused (5 tests).
- **Old and new code together:** 240 pairings and reconnects, each side in turn, with messages up to 200 KB. Run once from a scratch script. A kept test covers messages up to the relay's 262,144 bytes.
- **The rest:** the 20 other test files that touch the phone's pairing, relay or sessions pass (750 tests), as do the typecheck, both builds and the license check. 
- **What the wrapper adds,** because `salty-crypto` leaves it to the caller: key lengths, whose turn it is, one kind of error, wiping of keys, and a limit of 2^31 - 1 messages. Its counter leaves the standard's sequence after that.
- **Open:** Noise limits a message to 65,535 bytes, and the relay allows 262,144. The code before this did too. Split larger messages in phase 2, while the wire format can still change.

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
- **Open:** all of this on a real Android phone and a real iPhone, with timings and key levels.

### native-04: push gateway

- Signing and sealing with `jose`, measured in Node on a Mac: 0.2 ms to seal a push handle, 0.1 ms to open one, 0.1 ms for Apple's token and 1.4 ms for Google's. The free plan allows 10 ms.
- **Open:** all of it on a deployed Worker, and whether Apple answers one.
