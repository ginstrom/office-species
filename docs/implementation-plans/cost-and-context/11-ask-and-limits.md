# cost-11: Ask before going higher, and respect limits

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 4.3 and 5.2 · Tier: opus engineer, opus reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** a request above the allowed level waits for a person's answer in Ask Me. No agent can answer for them. A spent limit holds a start back.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-FALLBACK`, `C-UNTRUSTED`, `C-MODULES`, `C-TEXT`, `C-GIT`.

## Requirements

R8: spending limits are respected, and going above the allowed level needs the user's answer. Acceptance: A11, and A12's spent token limit.

**The question** shows the job, the agent asking, the model and effort, the reason, and the cost of earlier attempts if there are any. The choices are:

1. Use it for this job
2. Use `normal` instead (or the highest allowed level)
3. Don't start it

- Other requests carry on meanwhile. The question waits as long as it needs to.
- Dismissed or declined counts as 3, and the asker is told.
- An override that isn't in the engine's list says so in the question.

**Approvals.** The request moves to `spawn-requests/.asking/`, and the app adds a blocked card with the question. The answer counts only when it comes through main's own answer handlers. Agents can write `tasks.json` and the request file, so neither is trusted. The approved start uses the app's own copy, once.

**Limits,** checked before any start above `routine`:

- The office's token limit for the period isn't passed.
- The engine has no usage window at 100%.

A blocked first start waits in the queue and the asker is told once.

## Dependencies

- **cost-10:** `processSpawnRequest` resolves each request to a `ResolvedLevel` before it makes any folder. `verdict: 'ask'` is currently rejected. `notes` can hold `unlisted`. `climbs` says whether it may escalate.
- **From cost-10:** the resolving is `resolveTempLevel` in `src/main/levelGate.ts`. For `verdict: 'ask'` it returns only `{ ok: false, reason }`, so this step has it return the `ResolvedLevel` too. `processSpawnRequest` calls it after the clone is chosen and before any folder is made. It takes `engine.command`, `cloneCard` and the request, so an approved start can pass its own copy. Tests of the intake use `test/temp-floor.cjs`.
- **Left by cost-10:** the brief already offers `"model"` in a temp's request (`src/main/hive.ts`, the "STARTING A TEMP" line, the protocol's request example and the line about picking a `"model"`). With the default levels a model such as `sonnet` matches no allowed level, so it is refused today and will be asked about once this step lands. The new wording on levels has to cover this, so agents don't name a model out of habit.
- **Left by cost-10:** a restored temp card replays its `command`, which holds the level's flags. A temp whose level names no model has no `--model` there, and can get `defaultModel` from `spawnAgent.ts` when restored. An approved model is kept only if it is on the command.
- **cost-09:** `chainCost(rows): { usd: number; unknown: number }` for earlier attempts, in `src/shared/workerHistory.ts`.
- **Existing:** `hive.addTask`, `hive.answerQuestions` and the types `HumanQARef` and `HumanQAChange` in `src/main/hive.ts`; the handlers `hive:answerQuestion` and `hive:answerQuestions` in `src/main/index.ts`; `overLimits` and `periodStart` in `src/shared/tokenLimits.ts`; `usageLimits.read()`; `sendWaitingInboundToOrchestrator`.

## Interfaces

**Produces, contract K7**

```ts
// src/main/humanAnswers.ts: the only door for a person's answer
export function answerHumanQuestions(items: ReadonlyArray<{ taskId: string; ref: HumanQARef; change: HumanQAChange }>): Array<{ taskId: string; ok: boolean; error?: 'gone' | 'invalid' }>;
```

Both IPC handlers call it. Phone support (#16) will call it too, so it must not need an Electron event. How it gets its dependencies is up to you. If another path to `hive.answerQuestions` exists by the time you start, route it through this function.

`src/main/levelGate.ts` owns `userData/levels.json`: `{ v: 1, asking: PendingAsk[], chains: LevelChain[] }`. This step writes `asking` and keeps `chains` as it finds it. cost-12 fills `chains`, and asks through the same gate for an escalation.

## Guidance

**What a pending question holds:** the app's own copy of the request, who asked, the resolved choice, the card's ID, the exact question and option labels, when it was asked, and a state: `waiting`, `approved`, `starting`, `done`.

**Matching an answer.** Compare the answered card, its question and its labels with the app's own copy. An agent can edit the card in `tasks.json`, for example by swapping the labels, so a click on "Don't start it" would approve. If the entry on the card isn't what the app wrote, the answer doesn't count: put the question back as it was, and return `gone`. Take the choice from the position in the app's own list. A typed answer with no choice picked approves nothing. Ask again.

**Reading a decision.** Nothing in `tasks.json` starts a temp, ever. That includes an answer that appears there without passing through `answerHumanQuestions`.

**If the card disappears** while the question waits, or an agent marks it done, add it again. Do this at most once a minute, and log it.

**Starting once.** Save `approved` before answering the window. The tick picks up approved requests when there's a free slot, saves `starting`, and starts from the app's copy. It doesn't write the request back to the queue, where an agent could edit it. After a crash in `starting`, look in the registry for the temp's ID: if it's there, it started, so report it as ended; if not, start it.

- An approval is for the model and effort in the question. If the level table or the engine's list changes before the start, use what was approved. If the engine no longer has that model, ask again.
- Choice 2 starts at the highest allowed level, with the request's own `model`, `effort` and model flags in `command` left out.
- When the user raises `allowed` in Settings, waiting questions stay. They'll be answered or dismissed.

**The rest of the request's life.** Its ID counts as used while it's in `.asking`, so extend `tempIdFiled`. When it's answered, the file moves to `.done` or `.failed` as usual. `.asking` isn't pruned. A request with a Slack thread keeps the card and thread handling that `fail` has today when it's declined. The checks of slots, of temps per agent, and of the switch for temps still apply at the approved start.

**Limits**

- `src/main/index.ts` works out the office's limit in the breaker's beat, through `overLimits`, which names the top agent. Take out a small function that says whether the office is over its limit, and use it in both places.
- Ignore a usage window whose reset time has passed, and an engine with no reading. A window that belongs to one model group blocks only that group.
- A blocked request stays where it is and must not stop the ones behind it. Keep "told once" in `levels.json`, so a restart doesn't repeat it. Say what the limit is, and when it resets if that's known.
- A message from Slack, a webhook or a mission must not wait for ever. After `INBOUND_TEMP_WAIT_MS` it goes to the orchestrator, as it does when there's no free slot.
- Check limits before asking, and again at the approved start.

**Telling agents.** Now that the question works, add levels to the "Starting a temp" lines in the brief for the bear and for lasting agents, to `PROTOCOL.md` and to the capabilities skill: the three levels and what they're for, `"level"` and `"why"`, that `hard` or a costlier model asks the human, and that the bear shouldn't ask in chat as well. Say to use code first: if the job is only running a command, use `md-run` and start no temp. Skip that sentence when `MD_RUN_OFF=1`.

The question's text is in the person's language, like other questions the app itself writes. If they're all in English today, follow that and say so. The agent's `why` is quoted as its own words.

**From cost-07, for the chain (cost-12 fills it):** record in `used` the level that was requested from `nextAttempt`, not `ResolvedLevel.level`. A level whose model is gone resolves to `normal`, so recording the resolved one makes `nextAttempt` return the same level again, without end (R9's cap).

## Verification

`test/level-gate.test.cjs`, with a real `HiveManager` on a temporary folder:

- **A11:** `hard`: asked. `--model fable` inside `command`: asked. A forged answer in `tasks.json`: ignored, and the question is still there. A request edited while waiting: the app's copy is used. An answer sent twice: one start.
- Swapped labels, a rewritten question, a deleted card and a card marked done.
- Each choice, and a dismissal. The asker is told once.
- A restart in each state. A damaged `levels.json`.
- Other requests start while one waits.
- **A12:** a spent office limit and a full window: not started, told once, started after the reset. A `routine` request isn't held. An inbound message goes on to the orchestrator.
- `unlisted` appears in the question.

Add a case to a demo on the built app (`tools/demo-levels.cjs`, new): a `hard` request appears in Ask Me, and pressing the first choice starts the stand-in engine with the right arguments. The stand-in in `tools/app-driver.cjs` doesn't record its arguments yet.

**For the reviewer:** try to start a costly temp by writing files only, without the answer handlers.

## Done when

- [x] The tests, the demo and the full checks in `C-CHECKS` pass
- [x] The demo is in CI and in the roadmap's list
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Merge of phone steps 1 to 3 (`0f13476`): types | #542 | passed |
| Merge: all tests | #543, #548 | 4 failures in test harnesses that lacked `attention`, then 1716 pass, 0 fail, 7 skipped |
| All tests | #600, #606 | 6 failures in two harnesses that lacked `startAnswered`, then 1762 pass, 0 fail, 7 skipped |
| Types | #608 | passed |
| Locales | #599 | passed. No locale file changed |
| Build, the app starts | #609, #611 | passed |
| `tools/demo-levels.cjs` on the built app | #593, #595, #612 | failed twice because the stand-in listed no models, then passed |
| `tools/demo-jobs.cjs`, as `app-driver.cjs` changed | #613 | passed |
| Six safety checks in `levelGate.ts` broken one at a time | not logged | each broke at least one test |
| Review round 1: new tests before the fixes | not logged | 13 of the new tests failed, and 5 limit tests whose harness had changed |
| Review round 1: types | #659, #665 | one error in the Edit form, then passed |
| Review round 1: all tests | #682 | 1779 pass, 0 fail, 7 skipped |
| Review round 1: locales, build, the app starts | #661, #669, #675 | passed |
| Review round 1: `tools/demo-levels.cjs`, now with the Edit form and a rewritten `roster.json` | #646, #678 | failed once because the script looked for the wrong button, then passed |
| Review round 2: two new tests before the fix | not logged | both failed |
| Review round 2: types | #716 | passed |
| Review round 2: all tests | #721, #733, #734 | `hook-user-status-line.test.cjs` failed once with three suites running at the same time. It passed alone, then 1781 pass, 0 fail, 7 skipped |
| Review round 2: build, the app starts, `tools/demo-levels.cjs` | #725, #727, #730 | passed |
| Review round 3: types, all tests | #746, #747 | passed; 1781 pass, 0 fail, 7 skipped |
| Review round 3: build, the app starts, `tools/demo-levels.cjs` | #749, #750, #751 | passed |

No paid model calls.

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 5 (2 blocking) | 5: a rebuilt line reads back as the same words or is refused, and an approved line is read again; a clone's model skips the question only when it matches `agent-launches.json`; the office limit and usage are read apart; an end that can't be saved is kept in memory; an approved request of an archived agent ends as failed | none |
| 2 | 2 (1 blocking) | 2: a line edited in the monitor tab confirms a model only when the program, engine, model or effort was changed, and the model comes from the typed line; `/model` is in the known limits | none |
| 3 | 2 (1 blocking) | 2: a line that runs `claude` or `codex` is read as that engine whatever provider the card names (`ownBinary`, now used by `ownEngine` too); the other direction of `/model` is in the known limits | none |

Deviations:

- The gate was drafted before its tests. The broken-check runs above are there to make up for that.
- `test/temp-levels.test.cjs` expected a request above `allowed` to be rejected. It's now asked about.
- The gate tells the asker about its own questions, once, in place of phone-02's `HUMAN ANSWER` message.
- `levels.json` also has `held`: requests whose asker was told of a limit.
- `src/shared/levelQuestion.ts` is new and holds the question and the agents' texts.
- The question is in English, like the other cards the app writes.

**Clones (review finding 2).** `userData/agent-launches.json` (`src/main/agentLaunches.ts`) keeps what a person set each lasting agent to run on. A clone starts unasked on its source's model only while the source's card has the same program, engine, model and effort. Otherwise its line is treated like one in the request. The window writes the copy in three places: hiring an agent, pressing a provider or model in the Edit form, and restarting in the monitor tab on a model just picked, or on a line whose program, engine, model or effort was just changed (`typedLaunch`, which takes the model from the typed line). `roster.json`, a restore, a reopen, a plain restart, a voice hire, `/model` inside the CLI and `registry.json` never write it.

What existing users see: the copy starts empty. Clones of agents they already have start as before while the model and effort are within the allowed level. Any other clone is asked about in Ask Me each time, until they open Edit, press the agent's model (the one it has will do) and save. The same goes for agents hired by voice or changed with `/model`. The Edit form rebuilds the line without an effort. An agent with an effort on its line is confirmed only by a restart in the monitor tab on a line where the program, model or effort was changed.

Known limits:

- `/model` inside the CLI changes the agent's card and not the copy. From then on the agent's clones are asked about, when the new model is above the allowed level, until a person picks it in Edit or the monitor tab. The other way round, an agent confirmed on a costly model and moved down with `/model` is still confirmed on the costly one: a `roster.json` rewritten to it starts clones on it unasked, until a person picks another model in Edit or the monitor tab.
- Changing only the effort or program on a line also confirms the model written on that line, since the person has it in front of them.
- "Use <level> instead" uses the allowed level, which may be `hard`. A command line the app can't read keeps only what is before its first flag.
- After a lost or damaged `levels.json`, waiting requests go back to the queue and are asked about again.
- A limit that can't be read holds nothing. A request over 256 KB is refused.
- A wrapper such as `env claude` still has no levels (cost-10).
- An agent can raise any number of questions.

Hand-off: notes are in cost-12, cost-13 and K7. An answer without `ref.labels` is `gone`, so the phone app must send them.
