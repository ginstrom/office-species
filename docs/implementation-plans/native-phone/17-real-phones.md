# native-17: test on real phones

**Time box.** 90 min

Run the app on the iPhone and the Pixel over the staging relay, in the conditions where phones usually fail.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-SECRETS`, `C-VIEW-ONLY`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-09, native-11, native-13, native-14, native-15 and native-16. The maintainer's phones, and about an hour of their time

## What to do

1. Install the staging variant on both phones in release mode. The desktop runs from this branch and uses staging.
2. **Pair each phone with its camera.** Record the time from opening the app to seeing the office.
3. **Networks:** Wi-Fi to mobile data and back, airplane mode, a weak signal.
4. **The app:** in the background for 1 minute, 1 hour and overnight; closed by the system; the phone restarted; low power mode.
5. **The computer:** asleep, restarted, offline, its keyring locked.
6. **Two phones at once.** Remove one: it says so, and the other goes on. Remove a phone while it is offline, then bring it back.
7. **Keys:** both levels in hardware on both phones, and "Cancel" on the iPhone, which phase 1 skipped. Reinstall the app on both.
8. **Reduced modes:** on the emulator (software keys: view only), and on a phone or emulator with no biometrics (limited).
9. Write down battery use over a day with the app closed most of the time, and the frames and requests in Cloudflare for that day.

## Files

- **Change or add:** `docs/implementation-plans/native-phone/phase-2-phones.md` (new, the results)
- **Leave alone:** production, and any store

## Checks

- Each line above has a result for each phone, with the system version. What wasn't tested is listed as such.
- The maintainer sees the install, and every prompt, on their own phone.

## Done when

- No open fault in pairing, reconnecting or removal.
- Measured daily use is below half of each limit in `relay/wrangler.toml`, or the limit is discussed.

## Execution record

| Check | Run ID | Result |
|---|---|---|

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
