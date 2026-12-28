# cost-12: Escalate a stuck temp

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 4.4 and 5.2 · Tier: opus engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** a temp that says it's stuck is started again one level up, once per level, with what the first one learned.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-FALLBACK`, `C-UNTRUSTED`, `C-MODULES`, `C-TEXT`, `C-GIT`.

## Requirements

R9: escalation has a fixed trigger and a cap, and carries the failure and evidence. Acceptance: A13, and A12's chain with a `tokenCap`.

A temp below `hard` is told: stop if the same check still fails after two real attempts, or if you can't explain the failure. Then send your done message with `"stuck": true`, what you tried, and the run numbers.

The next temp, on the same engine, gets the original objective plus:

```
[EARLIER ATTEMPT] routine, Haiku 5.5, effort medium. It reported it was stuck.
What it tried: <its summary, up to 2,000 characters>
Its branch: <branch>, if it left work
Runs: 12, 14. Read them with `md-run show`. Don't rerun the suite just to see the failure.
```

- **One attempt per level for each job.** At most three, and by default the third needs the user's answer.
- **Only `stuck` climbs.** An idle temp, a crash, a sign-in failure or a spent token cap is reported as it is now.
- **An answer that turns out wrong** can be sent up by the asker with `{"retryOf": "<id>", "because": "..."}`. It counts as the same job and the same cap.
- **At the top, or when a limit blocks the next attempt,** the asker gets the evidence and the total spent. The app stops there.
- For a job with a `tokenCap`, the cap covers the whole chain. The next attempt gets what's left.
- A restart can't lose the count or start an attempt twice.

## Dependencies

- **cost-07, K5:** `nextAttempt({ engine, used, config, normalModel? }): Level | null`. It skips a level that would repeat the last attempt's model and effort. `ResolvedLevel.climbs` is true only when the level, or no level, decided the choice. A chain's `used` records the level requested from `nextAttempt`, not `ResolvedLevel.level`, which is `normal` when that level's model is gone. Otherwise the same level comes back without end.
- **cost-09, K6:** the history row has `AttemptUsage` (`modelUsed`, `effortUsed`, `tokens`, `usd`), and takes `AttemptPlace`: `{ level?: Level; why?: string; chain?: string; attempt?: number; stuck?: boolean }`. This step fills `chain`, `attempt` and `stuck`. `chainCost(rows)` gives `{ usd, unknown }`. After `done`, a temp is kept for up to 10 seconds for its last figures.

**From cost-09:** `done` is seen once, at `rec.doneAt`, and the temp is stopped up to 10 seconds later (`AttemptTracker.releaseDue`). Pass `chain`, `attempt` and `stuck` to `appendWorkerHistory` in `recordWorkerTeardown`; `ok` is already false when `stuck`.
- **cost-11, K7:** `src/main/levelGate.ts` owns `userData/levels.json`: `{ v: 1, asking: PendingAsk[], chains: LevelChain[] }`. The gate asks, checks limits, and starts an approved request once, from the app's own copy.
- **From cost-11:** `resolveTempLevel` returns `ask` (an `AskDraft`) with `ok: true` when a person has to answer. `LevelGate.ask` files the request and writes the card, `blocked` says which limit stops a start, `answered` returns what to act on each tick, and `finish` closes it. Put the earlier rows in `AskDraft.earlier`, and the question shows their number and cost. `askAgain` gets a new draft from `resolveTempLevel`, so add them there too. `ask` moves a request's file from the queue, so write the next attempt's request there first. `LevelChain` is a plain record until this step gives it a type. `load` keeps `chains` as found, so check each one's shape. `LevelGate.finish` with `.failed` is where a refused chain ends. Tests: `test/temp-floor.cjs` has `restart()`, and `test/level-gate.test.cjs` runs the real tick.
- **cost-04 and 05:** run numbers are per workspace, and all worktrees of a repository share one, so the next temp can read them with `md-run show <n>`.

## Interfaces

**Produces, contract K8.** `HiveMessage` gains `stuck?: true` and `runs?: number[]`. Attempt IDs are `<id>`, `<id>-a2`, `<id>-a3`, and `chain` in the history is `<id>`.

**Changes in existing code**

- `src/main/hive.ts`: `normalize` copies known fields only, so `stuck` and `runs` are dropped today. `setQuietDone((from) => boolean)` has to see the message too, and it only applies to mail for the bear.
- `src/main/index.ts`: `workerSignaledDone` returns the body and the time. Add `stuck` and `runs`. `finalizeWorkerWorktree` knows the branch, after teardown.

## Guidance

**`LevelChain`** keeps the original request (the app's copy), who asked, the engine, each attempt's ID, level, model, effort, result, tokens, cost, branch, summary and runs, and a state such as `running`, `climbing`, `asking`, `ended`. A chain starts with any request whose choice `climbs`, and is saved before the temp starts. Drop ended chains after 14 days, or beyond the newest 200.

**Order of an escalation**

1. The stuck `done` arrives. Decide at once whether it climbs: `stuck` is true, the temp is in a chain that climbs, there's a next level, and the token cap has something left. Save `climbing`.
2. The router delivers that `done` to the asker as a note, so nobody starts a second temp. The router and the worker tick both run every 1.5 seconds, in either order, so both must reach the same decision from the saved chain. The rule has to work for a lasting agent that asked, not only the bear.
3. The temp is torn down as usual. Reports about its branch are folded into the note for the next attempt. Don't wake the asker for them.
4. Once the branch is known, check limits and the allowed level. Then start the next attempt, or ask through the gate, or end the chain.
5. After a restart in any of these states, carry on from what's saved. If the branch can't be found any more, leave that line out.

If the next level is above `allowed`, the question from cost-11 also shows the earlier attempts and their cost. Declined or dismissed ends the chain, and the asker gets the evidence.

**The next attempt**

- It's the original request with the new level and the new ID. It keeps the job, the folder, the Slack thread, the look and the name. It doesn't start from the earlier branch, only names it.
- It takes a slot like any request. It isn't counted as a new request against the asker's own limit while the earlier one is still ending.
- An agent may already have used the ID `<id>-a2`. Then the chain ends with a clear message. Don't overwrite anything.
- The Slack or webhook card stays open while the chain climbs, and the last attempt closes it. `onTempFinished` in `src/main/slackInbound.ts` finds the card from the temp's ID, so an `-a2` has to lead back to the first one.
- The summary and runs come from an agent. Redact and cut the summary, and keep at most 20 run numbers that are positive whole numbers.

**`retryOf`**

- It's a request file with `retryOf` and `because`, and it needs no `objective` or `cwd`. Take those from the chain.
- Only the agent that asked for the first one may send it, and only for a finished chain's latest attempt that ended in `done`. Anything else is rejected with a reason.
- `because` goes in the brief in place of "It reported it was stuck".
- It uses the same levels, cap, limits and question. A pinned model or an override can't be retried this way, and the message says to send a new request.

**`stuck` from a temp that can't climb** (pinned, overridden, `hard`, or an engine with no levels) reaches the asker as a normal `done` that says it was stuck. Its row has `stuck: true`.

**What agents are told.** Only a temp that can climb gets the stuck instruction, in its dispatch. The brief for whoever starts temps, `PROTOCOL.md` and the skill say that the app escalates by itself, that the asker shouldn't start a second temp, and how to use `retryOf`.

**Final report:** the attempts, their model and effort, the summary of the last one, branches, runs, and the total. With an unknown part it reads "at least $0.12, one attempt's price unknown". Say it's estimated at list price.

## Verification

`test/level-chain.test.cjs`, with a real `HiveManager` and fake engines:

- **A13:** stuck at `routine`: one climb to `normal`. Stuck again: a question. No climb for idle, a crash, a token cap, a person's Stop or a plain `done`.
- A restart at each of the five points: no duplicate, and nothing lost.
- The router first and the tick first: the asker gets one note and isn't woken. The same with a lasting agent as the asker.
- **A12:** a `tokenCap` passes on the remainder. Nothing left ends the chain with a report.
- A spent limit before the second attempt ends the chain.
- `retryOf`: accepted, a stranger's, after three attempts, on a pinned temp, while one is running, sent twice.
- The brief block, with and without a branch and runs, a 10,000-character summary, and a fake key in it.
- Every level set to the engine's default: a stuck temp is reported and nothing climbs.
- A Slack card stays open through a climb and closes once.

Extend `tools/demo-levels.cjs`: a stand-in temp reports `stuck` twice, the app restarts between the attempts, and the third waits in Ask Me.

After this step, run the full checks for the plan's second checkpoint.

## Done when

- [x] The tests, the demo and the full checks in `C-CHECKS` pass
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Merge of `codex-md-run-path` (`488312a`): types, all tests | #759, #761 | passed; 1794 pass, 0 fail, 7 skipped |
| Nearby tests after the wiring | #768, #771, #772 | 7 failures: two harnesses lacked `levelChains`, and one test had a chain that isn't valid now |
| `test/level-chain.test.cjs` | #782, #783, #784, #810 | 5 failures, 2 failures, then passed; 39 pass at the end |
| 17 safety checks broken one at a time | #788, #813 | 15 broke a test. Two didn't, and each has a test now that fails without it |
| Types | #797 | passed |
| Locales | #798 | passed. No locale file changed |
| Build, the app starts | #799, #803 | passed |
| `tools/demo-levels.cjs` on the built app: stuck twice, killed in between, the third asks | #801 | passed |
| `tools/demo-jobs.cjs`, as `app-driver.cjs` changed in the merge | #804 | passed |
| All tests | #806 | 1832 pass, 0 fail, 7 skipped. One test was added after it, and passes in #810 |
| Review round 1: new tests before the fixes | #834 | 12 failed, each for the reason in its finding |
| Review round 1: `test/level-chain.test.cjs` with the reviewer's probe | #839 | all of ours pass. The probe's E7 fails on purpose (see the round's row) |
| Review round 1: types, all tests | #835, #837, #840 | one missing export, then passed; 1846 pass, 0 fail, 7 skipped |
| Review round 1: locales, build, the app starts | #841, #842, #843 | passed |
| Review round 1: `tools/demo-levels.cjs`, `tools/demo-jobs.cjs` | #844, #845 | passed |

No paid model calls.

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 9 (4 blocking) | 9: a level that falls back to one already had ends the job; a Stop is saved as `stopped` and refuses `retryOf`; tokens are saved with the `done`, and a cap with an unknown use ends the job; a card no temp closed is closed from why the job ended; a Stop that can't be saved holds in memory; a stuck `done` leaves the ledger's piece open, and the next attempt takes it over; a stopped or archived asker gets the note too; the router uses the tick's time test; an attempt that started and wasn't briefed is filed in `.failed` | none. A `done` dated before its temp started doesn't climb, though the probe's E7 expects it to. The tick has never counted one, because it can be an older temp's |

Deviations:

- The modules were written before their tests. The broken-check runs above are there to make up for that. The tests found a missing model name in the report. Reading found that Stop on a temp's card did not end its job, and the broken checks found that a refused request under a kept ID used that ID up.
- The next attempt isn't written to the queue first, as cost-11 suggested. The app starts it from its own copy, and the gate writes the `.asking` file, so no agent can edit it.
- A question about the next attempt has no "Use normal instead". That level has had its attempt.
- A person's Stop while a stuck temp is finishing also ends the job.
- A limit found after a person approved the attempt ends the job too.
- The report is sent for a job with two or more attempts, or one that ended stuck on its way up. It's a note when the last attempt finished and nothing left a branch.
- After a declined question or a person's Stop, `retryOf` is refused.
- `JobMail.after` is new in `src/shared/jobs.ts`: the next attempt goes on with the ledger piece of the one before it. Without it, the first piece would stay open for good.
- An agent without hooks gets the stuck note through its terminal, which can't be silent.

Known limits:

- After a restart, the folder a stuck temp left is named to the next temp, and not removed.
- A Slack follow-up that arrives between two attempts starts a new temp, as it did before.
- When a job ends unfinished, its ledger piece stays open, as for any temp that ends without a `done`.
- A temp that writes a wrong, early `created_at` on its `done` is kept until it goes idle, as before.
- A request over 256 KB starts, but its temp can't climb.

Hand-off: notes are in cost-13, cost-14, K7 and K8. cost-15 still owes a live check that a Codex agent finds `md-run`.
