# Phone support: implementation plan

Builds the phone app, pairing and alerts ([#15](https://github.com/ginstrom/office-species/issues/15)), then instructions and approvals from the phone ([#16](https://github.com/ginstrom/office-species/issues/16)), for 0.1.0.

- **Design:** [phone.md](../../designs/phone.md), approved on 26 December 2026 and updated for S3 and the away rule. **Architecture:** [phone.md](../../architecture/phone.md). **Spike S3:** [phone-spike-s3.md](../../architecture/phone-spike-s3.md). Where the brief and the design differ, the design is right.
- **Shared rules:** [constraints.md](constraints.md). **Contracts between steps:** [contracts.md](contracts.md).
- **Real phones:** [real-phones.md](real-phones.md) is the one list of checks for the user.
- **Running record:** [log.md](log.md).

**For implementers:** update only your step's status here. Put evidence, deviations and blockers in the task file's execution record, and what the whole plan accumulates in `log.md`. Commits carry the step ID, so `git log --grep "phone-"` finds them.

## Steps

Tier is the suggested model for the engineer, then the reviewer. "Shared files" says whether the step edits files that the cost plan edits too (`C-SHARED-FILES`).

### Core

| ID | Step | Outcome | Depends on | Shared files | Tier | Status |
|---|---|---|---|---|---|---|
| phone-01 | [Certificates (S4)](01-certificates.md) | The app makes a limited chain for one address, in Electron too | none | no | sonnet / opus | done |
| phone-02 | [Answers and controls in main](02-answers-in-main.md) | One path for a person's answer. The desktop hears about every pause and stop | none | yes | sonnet / sonnet | done |
| phone-03 | [Who needs you, in main](03-attention.md) | Main knows each agent's state and who's waiting | 02 | yes | sonnet / sonnet | done |
| phone-04 | [Protocol and seam](04-protocol.md) | The messages, limits, and the interface the tracks build on | 02's types | no | sonnet / sonnet | done |
| phone-05 | [Phones and pairing](05-pairing.md) | Sealed list of phones, codes and permissions | 01, 04 | no | sonnet / opus | done |
| phone-06 | [The server](06-server.md) | HTTPS, WebSocket, sessions, limits and the setup page | 01, 04, 05 | no | sonnet / opus | done |
| phone-07 | [What the phone sees](07-view.md) | Snapshot and updates, field by field | 03, 04 | no | sonnet / sonnet | done |
| phone-08 | [The fixture](08-fixture.md) | The real server with a scripted office | 06, 07 | no | sonnet / sonnet | done |
| phone-09 | [The phone app](09-phone-app.md) | Reading, pairing, scanning, connection states | 04, 08 | yes | sonnet / sonnet | done |
| phone-10 | [In the desktop app](10-desktop.md) | Settings, wiring, sleep and quit | 03, 06, 07, 09 | yes | sonnet / sonnet | done |
| phone-11 | [Alerts](11-alerts.md) | One alert for each event, and the phone's alert settings | 10 | yes, text only | sonnet / sonnet | done |
| phone-12 | [Instructions](12-commands.md) | Everything in 4.4, at most once, with a record | 10 | yes | sonnet / opus | done |
| phone-13 | [Holding approvals](13-approval-desk.md) | Requests are held while you're away, and never turn into an allow | 11, 12 | yes | opus / opus | done |
| phone-14 | [Approval screens](14-approval-screens.md) | The phone's page and the desktop's card | 13 | yes | sonnet / opus | done |
| phone-16 | [Hook scripts out of reach](16-private-files.md) | What the engines run and trust is where no sandboxed agent can write | 13 | yes | opus / opus | done |
| phone-17 | [What a temp may run](16-private-files.md#requests-for-a-temp-phone-17) | A request for a temp names an engine, and other flags need a yes | 16 | yes | opus / opus | done, reviewed |
| phone-18 | [What a lasting agent may run](16-private-files.md#what-a-lasting-agent-may-run-phone-18) | A command line, a folder and a project's own hooks run only when they're plain or a person allowed them | 17 | yes | opus / opus | done, review round 2 fixed |
| phone-15 | [Guide and release checks](15-guide-and-release.md) | Docs, packaged app, live check, 0.1.0 ready | 14, both tracks, cost-15 | yes | sonnet / overall review | done |

### Tracks

Two agents, in parallel. Each works from its own file, in its own worktree.

| ID | Track | Stages | Can start | Tier | Status |
|---|---|---|---|---|---|
| phone-ios | [iPhone](track-iphone.md) | 1 the S1 test page, 2 setup and layout, 3 alerts, 4 instructions and approvals | Stage 1 after phone-01. Stage 2 at checkpoint A | sonnet / sonnet | done, but not tried on a [real phone](real-phones.md) |
| phone-android | [Android](track-android.md) | The same, with S2 | The same | sonnet / sonnet | done, but not tried on a [real phone](real-phones.md) |

## Order

1. phone-01 and phone-02 side by side. Then phone-03, and phone-04 beside it.
2. **phone-02 and phone-03 go to the cost branch early.** They have no phone code and change how the desktop works. cost-11 needs `answerHumanQuestions`, and it's better to have it made once. Merge them into `cost-and-context` between two of its steps, before cost-11 starts.
3. phone-05, then 06. phone-07 can run beside either. phone-08, then 09. None of these touch shared files, except 09's text, so they never wait for the cost plan.
4. **Checkpoint A** after phone-09: the fixture and the phone app work, and the seam is frozen. Both tracks start stage 2.
5. phone-10, 11, 12, 13, 14 in order. Each edits shared files, so each takes its turn with the cost steps. The tracks start stage 3 after phone-11, and stage 4 at **checkpoint B**, after phone-14.
6. phone-15 last, once both tracks and the cost plan are merged.

**Why the tracks have an early stage 1:** S1 is the biggest unknown, and it needs the user and a real iPhone. A small test page needs only phone-01, so the user can try it while core is being built. If there aren't enough agents, it can wait for checkpoint A, but then a bad answer comes late.

**Branches.** Core works on `phone`, from `main` with this plan merged in. The tracks work on `phone-ios` and `phone-android`, from `phone`. At each checkpoint `phone` goes into both, and a finished stage goes back into `phone`. `fix-resume` changes going on with a stopped job, so it has to be in `phone` before phone-12.

**Taking turns with the cost plan**

| Cost step | Shared files it edits | Meets |
|---|---|---|
| cost-04, 05 | `hive.ts`, `index.ts` | phone-13, in `hive.ts` |
| cost-08, 09, 10, 12 | `index.ts`, the preload, `hive.ts` | phone-02, 03, 10, 12, 13 |
| cost-11 | `index.ts`, the two answer handlers, `humanAnswers.ts` | phone-02. It adds its check inside `answerHumanQuestions` |
| cost-13 | `SettingsModal.tsx`, locale files | phone-09, 10, 11, 12, 14 |
| cost-15 | changelog, roadmap, `releasing.md` | phone-15 |

phone-01, 04, 05, 06, 07 and 08, and stages 1 and 2 of the tracks, can run whatever the cost plan is doing.

## Checkpoints

| | After | What has to work |
|---|---|---|
| A | phone-09 | A browser at phone width pairs with the fixture, shows the office, and comes through every connection command in P12. Full checks pass |
| B | phone-14 | Every command and approval works on the fixture and in the demo. Full checks pass on this Mac, and a reviewer has tried to get an allow without a tap |
| C | both tracks | Stage 4 is done on the simulator and the emulator, and [real-phones.md](real-phones.md) is ready to hand over |

## Requirements

| Design | Accepted when | Steps |
|---|---|---|
| R1 | A1, A2 | 07, 09, 10, tracks (layout) |
| R2 | A3, A4, A5 | 01, 05, 06, 10, tracks (trust) |
| R3 | A6 | 15, tracks (guides), real phones |
| R4 | A7, A8 | 11, tracks, real phones |
| R5 | A9, A10 | 07, 08, 09, 10, tracks, real phones |
| R6 | A11 | 07, 12 |
| R7 | A12 | 02, 12 |
| R8 | A13, A14, A15 | 13, 14, 15 (live check) |
| R9 | A12, A16 | 12, 14 |
| R10, R11 | A17, A18, A19, A20 | 02, 12, 13, 14 |
| R12 | A15 | 07, 12, 14 |
| R13 | A21 | real phones |
| Constraints | | all, through `C-SAFE`, `C-MODULES` and `C-UNTRUSTED` |

## Done when

- A1 to A21 have evidence in a task file or in `real-phones.md`, with A21 on both real phones. That's the design's gate for saying "full phone support".
- The full checks pass on this Mac and in CI on Linux, with both plans merged.
- No paid run passed its limit in `C-BUDGET`.

## Decisions made in this plan

| | Point | What this plan does |
|---|---|---|
| D1 | A code lasts two minutes, but adding an iPhone app to the Home Screen can take longer | The desktop makes a new code and QR by itself while step 3 is open. There's still only one at a time |
| D2 | On an iPhone, the same QR first opens Safari, where pairing would be wasted | The page doesn't use the code unless `install()` allows pairing |
| D3 | The setup page is served by main, which loads only `native` text | Step text is in `native.phone.steps`. The phone app reads it from there too |
| D4 | An agent can put back an older copy of the sealed file, and with it a removed phone or an old permission | All phones are in one sealed value, so entries can't be mixed. A whole old `secrets.json`, put back, is taken at the next start. phone-05 found no cheap fix: `safeStorage` only seals and opens, so there's nowhere to keep a counter an agent can't write without a new native dependency. Also, where the system lets a program of the same user read an unlocked keyring (usual on Linux), that program can seal what the app can, and plant a phone. phone-15's guide says both |
| D5 | The app sends Claude's hooks over HTTP, but S3 tried only the script | `PermissionRequest` always uses the script |
| D6 | With automatic release, nobody at the desk gets to press "Allow" on the desktop card | The card has only "Answer in the terminal". This changes what the user approved, so **it needs their yes**. Adding the buttons back is small |
| D7 | S3 didn't try file edits, MCP, sub agents in Codex, or the app's own way of starting engines | The [second run](../../architecture/phone-spike-s3.md#second-run) tried them. What isn't shown to work stays at the desk |
| D8 | The two new packages `web-push` and `@peculiar/x509` are ES modules, and main is built as CommonJS on Electron 32's Node 20 | phone-01 settles how both are bundled |

## Open

| | Who | Blocks |
|---|---|---|
| S1 on a real iPhone | user | iPhone alerts (iPhone stage 3). If it fails, Q6 in the design says what to try |
| Is a desktop card without Allow and Deny all right (D6)? | user | nothing. phone-14 builds it that way unless told otherwise |
| Can the app tell on Linux whether anybody is at the desk? Under X11 yes, under Wayland no ([tried](../../architecture/phone-spike-s3.md#idle-time-on-linux)) | the user's Omarchy machine, to check Hyprland | approvals from the phone on Linux |
| Cost of the live approval check | user | part of phone-15 |
| A NetBird account, with both phones and the Mac on it | user | the second sitting in `real-phones.md` |
