# phone-02: Answers and controls in main

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** main gets one path for a person's answer, with the notice to the agent, and announces every change to pause, steer and stop. The desktop uses both. There's no phone code here, and it ships first.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SHARED-FILES`, `C-GIT`. [contracts.md](contracts.md): P4, P5.

## Requirements

From the [design](../../designs/phone.md), 5.2. The phone has to answer a question exactly as the desktop does, and the window mustn't be needed for it. The desktop has to show what a phone did to an agent's controls.

## Dependencies

None. The cost plan's step cost-11 adds its check inside `answerHumanQuestions` later. If cost-11 is already there, keep its function and add only `answerAsPerson`.

## Guidance

**Existing code**

| Where | What |
|---|---|
| `src/renderer/src/components/askMeActions.ts` | `saveAnswer`, `sendAnswerNotice`, `answerNotice`, `askRef`: saving and the notice are three calls from the window |
| `src/renderer/src/components/humanQuestion.ts` | `chosenLine`, `rawChosen`, `composeAnswer`, `normalizeHumanQA`: what a card shows, and the answer's text |
| `src/main/hive.ts` | `answerQuestions`, and the types `HumanQARef`, `HumanQAChange` and `HumanQA` |
| `src/main/index.ts` | The handlers `hive:answerQuestion`, `hive:answerQuestions` and the `control:*` ones |
| `src/shared/askMeBadge.ts` | `answerRecipient` |
| `src/main/control.ts`, `src/core/hookServer.ts` | `ControlRegistry`, and `steerLanded`, `serve` and `onHttp`, which know when a reply was written |
| `src/renderer/src/components/AgentControlStrip.tsx` | Reads the state once |

**Work**

- *New* `src/shared/answerNotice.ts` with `answerNotice` and what it needs from `humanQuestion.ts`. Also move the pure helpers the phone app will need (`composeAnswer`, `normalizeHumanQA`, `rawChosen`, `togglePick`, `splitHeadline`) to `src/shared/`. Keep the old names exported, so no caller changes.
- Move the type `HumanQARef` to `src/shared/humanAsk.ts`, and export it from `hive.ts` as before.
- *New* `src/main/humanAnswers.ts` as in P4. Both existing handlers go through `answerHumanQuestions`. `answerAsPerson` reads the card and the recipient **before** saving, then saves, then sends the notice from `human`. A notice that fails is logged, and the answer still counts. The recipient is worked out from the card as it was before the answer.
- The window's answers go through one IPC, `human:answer`. Dismissing and declining stay as they are.
- `onChange` on `ControlRegistry`, for every change, including a steer that's taken by a hook. `onLanded` on `HookServer`. A stop that rides on Codex's `PreToolUse` doesn't count: Codex reports the hook as failed and runs the tool anyway. Take the engine from the registry.
- The control strip listens to `control:changed`.

**Don't** change what `handle()` answers to any hook.

## Verification

- `test/phone-answers.test.cjs`, with a real `HiveManager` on a temporary folder: the card and the notice match what the window produced before (write this against the old code first), for choices, text, both, and a renamed or missing asker. A second answer is `gone` and sends no notice. A failed notice still answers `ok`.
- `test/control.test.cjs` and a hook server test: `onChange` for each action; `onLanded` when the reply is written, not when the socket is closed, and not for a stop on Codex's `PreToolUse`.
- `test/hive-task-mutation.test.cjs` checks the source of the answer path. Update it to the new one, and keep what it protects.
- `node tools/demo-jobs.cjs` and `node tools/demo-jokes.cjs`, which answer questions, and the checks in `C-CHECKS` with build and smoke.

## Done when

- [x] The desktop answers through `human:answer`, and agents get the same notice as before
- [x] The control strip follows a change made in main
- [x] The existing tests and demos pass
- [x] Status updated in the index. Tell the orchestrator that `humanAnswers.ts` is ready for the cost branch

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline: all tests, types | #106, #109 | pass |
| Card and notice tests against the old window code | #116 | 5 pass |
| `phone-answers`, `phone-hooks`, `control` | #130 | 23 pass |
| Types | #136 | pass |
| All tests | #140 | 1378 pass, 0 fail, 7 skipped |
| Build, then smoke | #145, #148 | pass |
| Licences | #150 | pass |
| `demo-jobs`, `demo-jokes` (answers through the card's button) | #152, #156 | pass |
| Control strip in the built app: pause and steer set outside it, steer taken by a hook (scratch driver, not committed) | #169 | pass |
| Strings, after the wiring commit | #171 | pass |
| Review round 1: the new tests fail first | #200 | 4 fail, 10 pass |
| Review round 1: `phone-answers`, types, strings, all tests | #201, #202, #204, #205 | pass (all tests: 1382 pass, 0 fail, 7 skipped) |
| Review round 1: build, smoke | #212, #213 | pass |

No paid calls.

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 1 blocking (notice could go to the newest question's asker), 2 smaller (entry that is no question lost the notice; card with no title) | all 3 | none |

Deviations:

- `AskMeTab.tsx` had a save-then-notify path of its own. It goes through `human:answer` too, and `sendAnswerNotice` is gone.
- `humanAnswers.ts` also exports `bindHumanAnswers`, because K7's signature takes no host.
- The pure helpers are in `src/shared/humanQuestion.ts`, with `chosenLine`. `answerNotice.ts` has only the notice, and is exempt from the hardcoded text check like `askMeActions.ts`.
- `onChange` fires only when an agent's snapshot differs.

Hand-off:

- `src/main/humanAnswers.ts` is ready for the cost branch. cost-11 adds its check inside `answerHumanQuestions`, which both IPC handlers and `answerAsPerson` use.
