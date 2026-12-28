# phone-11: Alerts

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** one alert for each thing that needs you or ended, sent to the phones that asked for it, and the phone's alert settings.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SHARED-FILES`, `C-SAFE`, `C-UNTRUSTED`, `C-TEXT`, `C-GIT`. [contracts.md](contracts.md): P1 (`alerts`, `opened`, `open`), P2, P6, P7, P11, P12. The [design](../../designs/phone.md), sections 4.7 and 5.8, for the exact text.

## Requirements

- Off until turned on, on the phone, by kind: decision, failure, final delivery. The text never has a name, title, path or command.
- One event, one alert per phone, even after a restart. It's saved before it's sent. The key is phone, kind and event: the need's ID, or the job event's `seq`.
- Not sent to a phone that has the app in front. If the office window is in front and was used in the last minute, a decision waits 60 seconds and goes only if it's still needed.
- Before each try, check that it still matters. After a sleep, five finished jobs are one alert that opens Home.
- Tries at 0, 30 seconds and 5 minutes, or when the service says. `404` and `410` drop the subscription, and the desktop shows that alerts stopped on that phone.
- The subscription's address must be Apple's or Google's push service, over HTTPS. Anything else is refused.
- Lifetime at the service: an approval's remaining hold, an hour for other decisions, a day for the rest. Decisions are urgent.
- Tapping opens the app, connects, and goes to the page. If the thing is over, the page says how it ended.

## Dependencies

- **phone-10:** `createPhone`, `phone:state`. **phone-07 and 03:** needs and jobs. **phone-06:** `front()`. **phone-01** added `web-push`, and its record says how it's bundled.
- `src/phone/platform/*.ts` belong to the tracks. Use only `PhonePlatform`.

## Guidance

- `src/main/phone/alerts.ts` as in P11, with `alerts.json` in the phone folder. `sendNotification` is passed in. The push keys are made when access is first turned on, and kept in `PhoneKeys.push`.
- Which hosts count: `web.push.apple.com` and its subdomains, `fcm.googleapis.com`, and nothing else unless Chrome turns out to use another. Compare whole host names, so `fcm.googleapis.com.example.com` fails.
- A `stopped` job after a restart counts as a failure alert. Don't send alerts for jobs that ended before the phone turned alerts on.
- The `sw.ts` of phone-09 gets `push` and `notificationclick`, reading the declarative message. On iPhone the system may show it without our script. A copy has the same `tag` and doesn't sound again.
- The phone checks `currentSubscription()` each time it opens, and sends it again if it changed. It clears alerts that no longer apply, and sets the badge to `people`.
- Settings on the phone: a switch for each kind, and what to do when permission was refused, from the `StepId`s that `askForAlerts` returns. The permission question comes from a tap.
- Add `alert` to the fixture, and `--push-to <url>` for a stand-in service.
- Text in one commit at the end, in `phone` and `native.phone`.

**From phone-01:** `import * as webpush from 'web-push'` (no default export). It's bundled into main through `BUNDLED` in `electron.vite.config.ts`; add any other ES module main needs there, or the app won't start.

## Verification

- `test/phone-alerts.test.cjs`, with a stand-in push service over loopback that can decrypt: **A8:** a restart between saving and sending, a retry, a delay the service asks for, an answer at the desk before the try. One alert each, or none. **Part of A5:** a removed phone gets nothing.
- A wrong host, a lookalike, plain HTTP and an address with a user name are refused.
- No message contains any text from a job, agent or question. Use marker words.
- In front, in front on the desktop, asleep for an hour, five jobs at once, a clock that jumps.
- Extend `tools/demo-phone.cjs`: turn alerts on (with a stand-in `askForAlerts`), and open the app from an alert's address for a need that's open and one that's over.
- The full `C-CHECKS`.

## Done when

- [x] The tests above pass
- [x] The fixture sends a real push when a real subscription is there. The Android track proves it
- [x] The tracks have been told that stage 3 can start
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Phone tests before the change | #1150 | 360 pass |
| Outbox tests against a stub (red) | #1157 | 28 of 35 fail |
| Wiring and session tests before the wiring (red) | #1163 | 6 fail, 1 timed out |
| Types | #1181 | pass |
| Strings, licences | #1188, #1187 | pass |
| Build | #1183 | pass |
| Demo, both languages and the real app | #1184 | pass |
| All tests | #1189 | 2239 pass, 7 skipped, 0 fail |
| The app starts | #1192 | pass |

No paid calls. No push left this computer: every test and demo sends to the stand-in on loopback.

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 9 | 9 | none |

Round 1 checks: #1214 red (10 fail), #1215 the touched files pass, #1218 and #1220 the port test fails when checks aren't serialized, #1221 it passes with them. Then types #1222, all tests #1223 (2249 pass, 7 skipped), build #1224, demo #1225, the app starts #1226.

**A real push to a real subscription** (second box above) was shown by the Android track on its emulator: `track-android.md`, stage 3.

Deviations:

- **Alerts only when away** (the user's choice) replaces the design's 60 second wait with the office window in front. Away is P10's rule: locked, or 2 minutes untouched. A decision waits and goes once you're away, if still needed. A finished job's alert is dropped if anybody touched the computer since it ended. Can't tell: at the desk. Design 4.7 is updated.
- A question's alert is keyed by its card and question, not the need's ID, which is new after each restart. A `question` need with no open question (just answered) is not alerted.
- A kind that's turned on records what is there already as seen, so nothing from before is sent. The same after alerts were stopped.
- Opening the app, or bringing it to the front, closes all its notifications (not while it's out of sight: found by the Android track), not only the ones that no longer apply: the protocol, frozen at checkpoint A, can't ask which do.
- `front()` now counts only for 30 seconds after it was last said, and the app says it at each `beat`.
- A change to a phone's alerts sends a new `welcome`. A subscription for another host turns that phone's alerts off.
- `src/main/index.ts`, which comes from upstream and which the index didn't list for this step (it says text only): one import of `web-push`, and `send` and `desk` passed to `createPhone`.
- `src/core/attention.ts` keeps a need's ID for a minute over a window reload.
- `dropSubscription` is beside `PhonePlatform` in `platform/browser.ts`, not in the frozen interface.
- `tools/phone-fixture/push.cjs` (new) is the stand-in push service; it uses `http_ece`, which `web-push` depends on.

Hand-off:

- **phone-13:** an approval that needs the desk is alerted only once you're away (design 4.6 says the phone gets the alert). `canReach(device)` and `approvals[].until` are used as P10 and P11 give them. The outbox is made inside `createPhone`; expose `canReach` from there. `openTarget` (`src/phone/model.ts`) sends an approval need to its agent's page: point it at the approval's.
- **phone-12:** nothing to do for alerts.
- On Linux, Electron reports no locked screen, and idle time is unchecked under Wayland. If it reads 0, nobody is ever away and no alert goes.
- The VAPID subject is the project's GitHub address.

**From the iPhone track:** `askForAlerts` and `currentSubscription` can reject, or never answer (`pushManager.subscribe` hangs on the simulator). Whoever calls them needs a time limit, and says that alerts couldn't be turned on. P2 has no `why` for it.

**From phone-09:**

- The service worker is `src/phone/sw.js`, not `sw.ts`: `vite.phone.config.ts` fills in its cache name and file list. Add `push` and `notificationclick` there.
- `#/open/<alert ID>` shows Home for now. The connection ignores `open` and never sends `opened`.
- Settings (`src/phone/screens/Settings.tsx`) has no alerts part. `platform` comes from `src/phone/platform.ts`, which already feeds `setBadge` with `people`.
- The phone build keeps only `common`, `phone`, `jobs`, `askMe`, `native.phone` and `native.tray` of `app.json` (`phoneText()` in the Vite config). Add any other block you use; `tools/demo-phone.cjs` fails on a key with no text.

**From phone-04:** alert IDs must be 8 to 64 of `A-Za-z0-9_-`, or `opened` is refused. A subscription needs an `https` endpoint and both keys; checking the host is Apple's or Google's is still this step's job. `browser.askForAlerts` rejects if `pushManager.subscribe` throws (a bad key, or a push service that can't be reached): it has no `why` for that. Catch it and say that alerts couldn't be turned on.

**From phone-06:** `front()` is what the phone last said, and false until it says. The server sends no ping, so a phone that lost the network without closing keeps its last value until TCP gives up or it connects again: don't hold an alert back on `front()` alone unless this is dealt with.
