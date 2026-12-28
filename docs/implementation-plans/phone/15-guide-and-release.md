# phone-15: Guide and release checks

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** the guide, the other documents, a packaged app, and everything ready for 0.1.0 and the user's own tests.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-SHARED-FILES`, `C-TEXT`, `C-BUDGET`, `C-GIT`. [real-phones.md](real-phones.md). The [design](../../designs/phone.md), section 6.

## Dependencies

phone-14, both tracks at stage 4, and the cost plan's cost-15, all merged into one branch.

## Work

**`docs/phone.md`,** the guide: what the phone can do, NetBird, what leaves the computer, lost phones, and removing it all. It links to `docs/phone-iphone.md` and `docs/phone-android.md`, which the tracks wrote.

- **NetBird:** installing it at both ends, turning it on, allowing only the phone to reach only the office's port in place of its default of everything to everything, and why its reverse proxy in HTTP mode isn't supported: it could read and change approvals. Read NetBird's current documentation for the names of its settings, and link to it.
- **Approvals:** the phone takes over only when you're away. **Lock the screen when you leave,** and it takes over at once. Otherwise it's 2 minutes, and a request that comes before that waits at the desk. What Linux can do is in phone-13's record.
- What phone-05 found about old copies of the phone list (D4 in the [index](index.md)).

**Other documents**

| Document | Change |
|---|---|
| `docs/designs/office-species.md`, sections 2, 6 and 7 | Upstream's hosted remote office is still out, and a paired phone on your own network is in. Phone access under Security. Apple's and Google's push services in what R9's network check expects, when alerts are on |
| `README.md`, `CHANGELOG.md` under 0.1.0, `docs/roadmap.md` | Phone support, a milestone for 0.1.0, the new demo in Upkeep |
| `docs/releasing.md` | Approvals in the engine checks of step 3: whether both engines still show or hide their prompt while the hook waits, and exit code 2. The real-phone tests, with a link to `real-phones.md` |
| `docs/designs/phone.md` | Status: built, with what turned out differently |
| `docs/implementation-plans/cost-and-context/index.md` | `answerAsPerson` beside K7 |

**The packaged app:** `npm run dist:mac` and `tools/check-package.cjs`. Extend it to turn phone access on in its temporary home, connect, and check that access off opens no port. CI does the same for Linux.

**The live approval check (paid).** Write what it will cost, and **stop until the orchestrator says the user agreed**. Then, with each engine and the real app: a request held while away, allowed once, denied once, the next one asking again, a timeout, and coming back to the desk. Use the fixture's client as the phone. Put the engine versions in the record.

**Version.** Set `package.json` to 0.1.0 once both plans are merged. The release itself (draft, tag, publishing, Homebrew) follows `docs/releasing.md`, and the user says go.

**From phone-05 (D4):** the guide has to say that somebody who can write the app's data folder, which includes an agent, can put back an older copy of `phone/secrets.json`. At the next start that brings back a removed phone, or an old permission or key, as the copy had them. While the app runs, it has no effect. After removing a lost or stolen phone, check the list again after a restart. It also has to say that where a program of the same user can read an unlocked keyring, which is usual on Linux, that program can add a phone.

## Verification

- A1 to A21, each with a test, a demo or a row in `real-phones.md`, listed in the execution record. A person who reads Japanese looks at the pictures for A1.
- Full `C-CHECKS` and every demo in the roadmap's list, on this Mac, on the merged branch. The same in CI.
- Links work. Read the guide as somebody who has never heard of NetBird.
- Drafts of the comments for #15 and #16 in the execution record. Don't post them.

## Done when

- [x] The list of A1 to A21 is complete, except for what only the user can do
- [x] The packaged app passes with phone access on and off
- [x] The live check is done, or waiting for a stated reason
- [x] `real-phones.md` is ready to hand to the user, with the build to use
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| All tests on the merge of `phone-ios` (c3663b7) | #1608 | 2604 pass, 7 skipped |
| Fling past the end of an approval, on the old code, in the phone demo | #1611 | fails: "Allow once" turned on |
| Approval tests, red then green | #1609, #1610 | 3 failed, then 24 pass |
| Guide links, red then green | #1615, #1617 | 2 failed, then 2 pass |
| `npm run dist:mac -- --publish never` | #1618 | universal `.dmg`, signed, not notarized |
| `check-package.cjs`, first tries | #1619 to #1621 | the check's own faults: it counted loopback ports, then picked the VPN address |
| `check-package.cjs` on the package, Apple silicon and Intel (Rosetta) | #1622, #1623 | pass, phone access off and on |
| Types, locales, voices, licences, build, all tests, smoke (d06b804) | #1624 | pass, 2609 tests, 7 skipped |
| `walk-locale` alone, `ja`, `en`; `demo-jobs`, `sound`, `corner`, `cast` | #1625 | pass |
| `demo-jokes`, `endings`, `souvenirs`, `closing`, `stopped` (also `--refused`), `phone`, `runs`, `levels` | #1626 | pass |
| `npm run dist:mac -- --publish never`, again after the overall review's fixes (3b5c3f4) | #1646 | the `.dmg` that replaces #1618's, same name; signed, not notarized |
| `check-package.cjs` on it, Apple silicon and Intel (Rosetta) | #1647, #1648 | pass, phone access off and on |
| The same in CI, and `check-package.cjs` on Linux | none | **not run**: nothing was pushed |
| The live approval check | `tools/live-approval.cjs` | run: see below |

### A1 to A21

| ID | Evidence | Left for the user |
| --- | --- | --- |
| A1 | `demo-phone` at 320, 375 and 430 px, both languages, large text; pictures in `out/phone-demo` | A person who reads Japanese looks. Row 3 |
| A2 | `phone-view` tests; `demo-phone` (the same job on both screens) | |
| A3 | `phone-server` and `phone-wiring` tests; `check-package` | |
| A4 | `phone-devices` and `phone-server` tests | |
| A5 | `phone-server`, `phone-commands`, `phone-alerts` tests; `demo-phone` | Row 13 |
| A6 | The two guides, followed on the simulator and the emulator | Row 1, not timed |
| A7 | `phone-alerts` tests; real pushes on the emulator (Android stage 3) | Row 4, S1, rows 24 to 28. No iPhone alert has arrived |
| A8 | `phone-alerts` tests | |
| A9 | `phone-app` tests; `demo-phone`; both simulators | Row 10 |
| A10 | `phone-view` tests | |
| A11 | `phone-commands` and `phone-view` tests | |
| A12 | `phone-commands` tests; `demo-phone` on the real app | Rows 5 and 6 |
| A13 | `demo-phone` with the engine's own hook script | Live check above. Rows 7 and 8 |
| A14 | `phone-approvals` tests; `demo-phone` | Live check above. Row 9 |
| A15 | `phone-approvals`, `phone-show-action`, `phone-app-approval` tests | |
| A16 | `demo-phone` (the record, and stop asks first) | |
| A17 to A19 | `phone-commands` and `phone-app-commands` tests | |
| A20 | `phone-commands` and `phone-approvals` tests; `demo-phone` | |
| A21 | none | Rows 11, 12 and 17, on both phones |

### The live approval check

Run on a Mac with Claude Code 2.1.358 (Haiku 5.5) and Codex 0.180.0 (GPT-6 Luna), the real app, and the script's client as the phone. About $0.10 at list price in all.

| Case, each engine | With a person really away | With a pretended "away" |
| --- | --- | --- |
| Held, allowed once; asks again, denied | pass | not needed |
| Runs out of time | interrupted by somebody at the desk | pass, the whole 9 minutes, after the fix below |
| Coming back to the desk | **not run** | dry run only |

- **Found:** Codex ends its turn after a few minutes while the request still waits, and the app dropped it without a word. A later allow still runs the command (probed), so it's now held, and a request dropped after that is said so. Fixed and reviewed.
- **Still to try live:** allowing after Codex's `Stop` on the fixed build, and coming back to the desk before that `Stop`.

### Drafts of the issue comments (not posted)

**#15:** Phone access is built and in the 0.1.0 branch. It's off by default. You turn it on in Settings → Phone, trust the computer's certificate on the phone, pair with a QR code, and see who's waiting, the jobs and the agents, with alerts if you want them. It runs over your own network (we document NetBird) with nothing hosted. Guide: `docs/phone.md`. Tried on an iPhone simulator and an Android emulator. Not yet on real phones, and no alert has been seen to arrive on an iPhone.

**#16:** With permissions you grant on the computer, a paired phone can give the bear work, answer questions, send notes, pause, resume, stop and go on, and allow or deny what an agent asks to run while you're away. Each command says how far it got. Only a tap on "Allow once" is ever an allow. Under Wayland approvals stay at the desk. Tested with stand-in engines, and allow, deny and timeout with real Claude Code and Codex.

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| Overall | 8 (B1 to B3, N1 to N5) | 8. Checks: #1642 (types, locales, licences, build, 2616 tests with 7 skipped, smoke), #1643 (`demo-phone`). The `.dmg` was rebuilt afterwards (#1646) | none |

Deviations:

- Fixed on the way (phone-14): "Allow once" turned on after a fling past the end, and an older prompt's reason showed over "answered at the computer".
- The packaged check looks for ports another computer could reach. With phone access off the app still listens on loopback, for its broker and telemetry.
- On Linux the packaged check can only show that no port opens where nothing can be sealed, since its temporary home has no keyring. That branch hasn't run.
- Seen in the packaged app's log on a new office, before the hive exists, and not from phone support: `[hive] writeNodeLauncher failed: ENOENT` (`.office-species/<id>/bin/hive-node`). The check passes.
- `real-phones.md`, `designs/phone.md` and the guides say what's untried. The version is 0.1.0; nothing was tagged, drafted or published.

Hand-off:

**Known limits of 0.1.0,** and where each is written down:

| Limit | Where |
| --- | --- |
| Changing `office.json` can switch phone access on, or move it | the guide |
| A restored `secrets.json` brings back removed phones (D4) | the guide |
| Wrapper commands, such as `env claude`, have no level | changelog, [cost-10](../cost-and-context/10-start-at-level.md) |
| A redacted question can't be answered from the phone | the guide |
| Tools named like a key, such as those of `task-manager`, stay at the desk | the guide, the design |
| Doze delays Android alerts; alerts turned off in Android's Settings look on | the guide, changelog |
| Android: maybe only a shortcut, large text partly followed, TalkBack not heard | the guide |
| iPhone: no alert seen to arrive (S1 has no result), VoiceOver not tried | the guide, changelog |
| Draft languages' phone text is unreviewed | the guide, changelog |
| The Linux seal check depends on Chromium sealing the same text to the same bytes | [releasing.md](../../releasing.md) |

**From the phone-10 review:** say beside D4 that `phone/office.json` isn't sealed. Whoever can write the app's data folder can switch phone access on, or move it to another private address of this computer, from the next start. That can't pair a phone or give one a permission.

**From phone-10:** Settings links to `docs/phone.md#netbird` on GitHub's `main` (`PhoneSection.tsx`). The guide needs that heading, or the link changed.
