# phone-03: Who needs you, in main

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** main works out each agent's state and who's waiting for the person. The desktop's tray line and count come from there. No phone code.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SHARED-FILES`, `C-GIT`. [contracts.md](contracts.md): P7, and `DeskReason` in P1.

## Requirements

From the [design](../../designs/phone.md), 5.2:

- `people` counts agents as `glance` does now: an agent with two questions counts once. The number mustn't change for any situation that exists today.
- An approval replaces the `terminal` need of the same agent, so a later notification doesn't count twice.
- A job cut off by a restart isn't a `Need`.
- An engine that sends no hooks has the state `unknown`.

## Dependencies

- **phone-02:** `HumanQARef` in `src/shared/humanAsk.ts`.
- `DeskReason` is defined in phone-04, which may be running beside this. Define it in `src/shared/attention.ts`, and phone-04 imports it from there.

## Guidance

**Existing rules, which stay the only definitions:** `classifyHook` (`src/shared/hookClassify.ts`), `questionEffect` and `OpenQuestionTracker` (`src/shared/openQuestion.ts`), `glance` (`src/shared/glance.ts`), and `askClosed`, `isDoneCard` and `openQuestion` (`src/shared/humanAsk.ts`).

**What the window does today** is in `src/renderer/src/hooks/useHive.ts`: about lines 650 to 770 for hooks and the breaker, 925 for a turn that ended without a hook, and 1033 for a prompt while starting. `useGlance.ts` sends the count to main with `office:glance`. Read all of it before writing. The breaker holds an agent at `looping`, which is `held` here.

**Work**

- *New* `src/shared/attention.ts` (types) and `src/core/attention.ts`. Feed it from the `onEvent` observer that `index.ts` gives `HookServer`, the breaker's announcement, a terminal starting and exiting, `jobs`' `announce`, and the task poll.
- `setHeld` and `setDesk` work now, though nothing calls them yet.
- The tray takes `people` from main. `working` and `jobs` come from there too, if they match. Then remove `useGlance` and `office:glance`. If a number can't be made equal, keep the old source for that one and record why.
- IPC `attention:changed` and `attention:now`. The window doesn't have to redraw its agents from it.

**The hard part** is that the window's status has years of small corrections. If main's answer differs from it in a case you can't settle, follow the window and record the case.

## Verification

- `test/phone-attention.test.cjs`: recorded sequences of hook events, run through main's rules and compared with what the window's rules give. Cover a permission prompt answered, a question menu opened and dismissed, a card's question that outlasts its turn, a sub agent finishing beside its parent, the breaker arming and clearing, a crash, sleep, and an engine without hooks.
- Need IDs: stable while the thing lasts, new for the next one.
- `test/glance.test.cjs` still passes, or its cases move with the function.
- `node tools/demo-closing.cjs`, which checks the tray, and `demo-cast.cjs` for the Bobs. Then `C-CHECKS` with build and smoke.

## Done when

- [x] The tray shows the same words and numbers as before, from main
- [x] Every case above is covered, and differences are recorded
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline after merging phone-02 (5293f04), all tests | #246 | 1402 passed, 7 skipped |
| `phone-attention` against an empty stub | #272 | 17 failed |
| `phone-attention` and `glance` | #280 | 19 passed |
| Types | #284 | passed |
| Build | #289 | passed |
| `demo-closing.cjs` en and ja: the tray from real hooks | #293, #294 | passed |
| `demo-cast.cjs` | #296 | passed |
| Smoke | #300 | passed |
| All tests, first run | #304 | 11 failed: two tests that cut functions out of `index.ts` lacked `attention` |
| All tests | #309 | 1418 passed, 7 skipped |
| Review round 1: the new cases before the fix | #339 | 5 failed |
| Attention, wiring, glance and the two harness tests | #342 | 48 passed |
| Types | #343 | passed |
| All tests | #346 | 1424 passed, 7 skipped |
| Build, `demo-closing.cjs` en, smoke | #352, #355, #357 | passed |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 3: a guardrail stop lost its need; main could stay idle under an unchanged screen reading; wiring untested | 3 | none |

Deviations:

- The tray's three numbers all come from main, so `useGlance` and `office:glance` are gone, and `readGlance` with its test.
- Two inputs P7 didn't have, because the window knows things main can't see: `attention:screen` (the terminal parser, `usePtyParser.ts`) and `delivered` (a queued message typed, from `pty:submit`).
- `statusAfterDelivery` and `statusWhenBreakerClears` moved to `src/shared/agentStatus.ts`, and `askRef` to `src/shared/askOptions.ts`, so main and the window share them.
- There is no task poll of its own: a 4 s tick in `src/main/attention.ts` reads cards and the roster again.
- `JobHistory.all()` is new, to read jobs without copying them on every hook.
- The window's hook listener stays as it was. Main repeats its rules, and `phone-attention.test.cjs` runs both on the same events. A change to one needs the other.
- `noteExit` is a third input P7 didn't have: a process's own end clears a need, and a teardown doesn't clear a guardrail stop.
- A screen reading is sent when it changes the window's row, and again after 3 s.
- `demo-closing.cjs` now sends hooks, since the window can't set the tray. The two test harnesses got an `attention` stand-in.

Where main and the window can differ:

| Case | What main does |
| --- | --- |
| The window reloads | Follows the window: every agent idle, breaker pins and open menus forgotten, though an agent may still be waiting |
| First 35 s of the bear's boot, or a typed seed | No boot grace: a silent `working` agent can read idle sooner. It never adds or removes a person |
| Sleep, or a card answered with no job event | Seen at the next hook or tick, up to 4 s late |
| The app takes a terminal down itself (restart, close) | A guardrail stop keeps its `held` need, as the window's row does. Any other status reads idle at once, while the window keeps the old one until the row is restarted or archived |

Hand-off:

- phone-07: take `attention` from `src/main/index.ts` (`now`, `onChange`). Read the questions for the phone from the cards, since a `question` need exists only for work in a job.
- phone-13: call `setHeld` and `setDesk`. Both work and are tested.
