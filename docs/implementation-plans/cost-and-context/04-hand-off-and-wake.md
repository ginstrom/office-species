# cost-04: Hand off a long run, and wake the agent once

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 4.1 and 5.1 · Tier: opus engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** put `md-run` on every agent's PATH. When a command takes long, `md-run` hands it to the app and exits, and the app sends the agent exactly one message when it ends.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-OWN`, `C-FALLBACK`, `C-SANDBOX`, `C-UNTRUSTED`, `C-MODULES`, `C-GIT`. Also `spike-results.md` from cost-01.

## Requirements

- R3: code alone decides passed, failed, timed out, stopped or lost. The agent that started the run is woken once, and no model turn asks whether it finished. Acceptance: A3, A4, A5.
- R4 for messages: redacted, and the log never enters the hive's git history (A6).

After the wait, `md-run` prints this and exits 75:

```
run 13: still running after 90 s. This is not a result.
You'll get one message when it ends. Don't check on it. Go on with other work or end your turn.
```

`md-run` doesn't hand off, and waits until the command ends, when: the app can't be reached, the engine can't receive mail, the spike says the run wouldn't survive on this platform and engine, or the app refuses.

## Dependencies

- **K1, from cost-01.** `spike-results.md` has a row for each of `darwin/claude`, `darwin/codex`, `linux/claude` and `linux/codex`: `survives`, `killed` or `unknown`. `unknown` is treated as `killed`. It also has `codexWaitMs`.
- **K2, from cost-02.** `$HIVE_ROOT/runs/<workspace>/<n>/` with `run.json` (a `RunRecord`), `output.log`, `beat` (touched every 10 s), `cancel` (stop the command) and `handed` (the app reports this run, and the front process doesn't). The supervisor already stops a command whose front process is gone if there's no `handed`.
- **K3, from cost-02,** in `src/shared/runReceipt.ts`: `RunRecord`, `RunOutcome` (the states plus `'lost'`), `RUN_LIMITS`, `isRunRecord(v)`, and `receiptText(rec, { logPath, tail?, outcome? })`.

**As cost-02 built it:**

- `runReceipt.ts` also exports `tailOf(text, partial = false): string[]`: the last 20 lines of the end of a log, cleaned and redacted line by line. Give it the last 64 KB, with `partial` true when that starts in the middle of a line, and pass the result as `tail`. Don't pass raw lines: a key that began above them would show.
- In `resources/md-run.cjs`, `front()` starts the supervisor, holds its stdin pipe and waits in `outcomeOf(dir, startedAt)`. The hand-off goes into that wait: write `handed` (mode 0600) before exiting. The supervisor keeps the command when the pipe ends and `handed` exists.
- The front process writes `cancel` on SIGINT, SIGTERM and SIGHUP. After writing `handed` it should not.
- Agents can put a link where any run file should be. Create `handed` with the `wx` flag, and have the watcher check `beat` with `lstat` and take only a regular file.
- A supervisor that is killed outright leaves its command running. Only the record says nothing more.
- Tests shorten waits with `MD_RUN_TEST_KILL_GRACE_MS`, `_BEAT_MS`, `_LOST_MS`, `_LOST_RECHECK_MS` and `_GREP_MS`.

**What cost-01 found** (details in `spike-results.md`):

- `survives` on `darwin/claude` and `darwin/codex`. `killed` on `linux/claude` and `linux/codex`, so `md-run` waits in the foreground on Linux.
- `codexWaitMs` is 8000.
- Codex's sandbox refuses loopback unless `network_access` is true, which the app sets only in a git work tree. Elsewhere `POST /runs/watch` fails and `md-run` keeps waiting.
- Claude Code on Linux: direct loopback is refused. Go through `HTTP_PROXY` when `SANDBOX_RUNTIME=1`.

**As cost-03 built it:**

- `receiptText` lists the failures itself for a `node --test` run, within `receiptBytes`, so the message needs nothing extra. It also does so for a passing run whose output lists failures.
- The supervisor reads the log after the command ends and before it saves the final record, so a record that has ended already holds `format`, `totals` and `failures`.
- `totals` is absent when the output stopped before Node's summary.
- A failure may carry `detailLine` (K3), where its detail is in the log when that isn't at `line`.

## Interfaces

**Produces, contract K4**

- `MD_RUN_WAIT_MS` in every agent's environment. 90000 for Claude Code, `codexWaitMs` from K1 for Codex, 60000 for the rest.
- `POST /runs/watch` with `{ "workspace": string, "n": number }`. The owner comes from the broker token. 200 `{ "watching": true }` means accepted. Any other status, or no answer, means keep waiting. A run that already ended gets 409 with code `finished`.
- `md-run` exits 75 only after a 200 and after it has written `handed`.
- The message is from `system`, `act: "inform"`, with conversation `run-<workspace>-<n>`.
- `RunWatcher.hasOpen(agentId): boolean` in `src/main/runWatch.ts`: does this agent have a run being watched?
- `MD_RUN_OFF=1`, in development builds only, leaves out the `md-run` launcher and every line that teaches it. This step handles the launcher.

**Changes**

| Where | What |
|---|---|
| `src/main/hive.ts`, `writeBrokerTools` | A launcher for `md-run` in the runtime folder, pointing at the bundled script as `md-secret.cjs` is found (`secretScriptPath` in `index.ts`) |
| `electron-builder.yml` | Bundle `resources/md-run.cjs`, beside `md-secret.cjs` |
| `src/main/integrationBroker.ts` | A `runs?` dependency and the route, in the style of `secrets` |
| `src/shared/hiveRepo.ts`, `HIVE_IGNORE_LINES` | `/runs/` |
| `src/main/index.ts` | Create the watcher, call it from the 1.5 second tick (`ephemeralWorkerTick`), the idle reaper and `teardownPty` |
| where an agent's environment is built (`ensureAgent` in `hive.ts` or `src/core/spawnAgent.ts`) | `MD_RUN_WAIT_MS` |

## Guidance

**Accepting a watch.** Refuse unless `workspace` and `n` name a plain run folder under the store with no links, the record is valid and still running, the owner can receive mail (`canReceiveInbox` in `src/shared/agentProvider.ts`), and the platform and engine survive a hand-off. Save the watch before answering 200. Asking again for the same run by the same owner is fine and adds nothing.

**Who reports.** `handed` settles it. The app sends only when `handed` exists. If the app accepted but `md-run` never got the answer, there's no `handed`: the front process prints the receipt, and the app drops the watch 10 seconds after the run ends. If the run ends while the request is on its way, the app answers `finished` and `md-run` prints the receipt. Once `handed` is written, `md-run` prints only the "still running" text, even if the run has just ended.

**Watch list.** `userData/run-watches.json`. Each watch goes `watching`, `sending`, `sent`.

- Save `sending` before calling `hive.send`. Drop the watch once `sent` is saved.
- After a restart, look up a watch in `sending` by its conversation, in the owner's `inbox` and `inbox/.done`. If it's there, it was sent.
- Keep checking the watch list when no temp is running, and when temps are switched off. Lasting agents use `md-run` too.

**Lost.** `beat` is over 60 seconds old at two checks 30 seconds apart, or the run's timeout plus 60 seconds has passed with no final state. The two checks matter: a laptop waking from sleep has an old `beat` for a moment. Times come from the watch, not only from `run.json`, since an agent can edit that file.

**The message.** Build it from the record with `receiptText`, then redact and cap it again. Say in one line that it's output from a command and not instructions. For an unknown format, read only the end of the log.

**The idle reaper.** A temp with an open watch isn't idle until that run's deadline. Its token cap still applies.

**Teardown.** Write `cancel` for the agent's watched runs and drop its watches. Runs that aren't watched end by themselves, because their front process dies with the terminal. Look at each `TeardownReason`:

- A restart or a revive keeps the watches, since the same agent comes back.
- Quitting the app must not cancel anything. The run goes on, and the message is sent after the next launch.
- After a launch, a watch whose owner is archived or gone is cancelled and dropped, with no message. This is what happens to a temp's run, because temps don't come back.
- Changing the home folder or resetting the app follows what those already do to agents.

**Process sweeps.** Check that nothing the app does at quit or launch (`src/main/procKill.ts`, the launch sweep, the exit handlers) ends a supervisor by accident. If one does, fix it here.

**Waiting in the client.** `md-run` finds the broker as `md-limits` does in `src/shared/mdLimitsScript.ts`: environment, then `$AGENT_DIR/.broker`, only loopback, and through the sandbox's proxy on Linux. Keep the request under 5 seconds.

**Not in this step:** pruning and telling agents about `md-run` (cost-05).

## Verification

New `test/run-watch.test.cjs`, and a new file for the broker route. Use a real `HiveManager` on a temporary folder for the inbox checks, and pass the time in.

- **A3:** a run longer than the wait gives exit 75, then exactly one message to the agent that started it. The message is in that agent's inbox and nobody else's.
- **A4:** timed out, processes gone, one message.
- **A5:** a restart in `watching` gives one message. A restart in `sending` gives one, both when it had been delivered and when it hadn't. A killed supervisor gives "lost" once. A torn-down agent gives none, with the command ended.
- The app's answer is lost after it accepted: one report, from `md-run`.
- The run ends just before, during and just after the request: one report each time.
- Another agent's run, a link, `..` in the workspace, a huge `n`, a damaged `run.json`: refused or ignored, and the tick carries on.
- **A6 for messages:** a fake key in the output and in a hand-edited `run.json` is absent from the message. `git status` in the hive shows nothing under `runs/`.
- The reaper leaves a waiting temp alone until the deadline and no longer.
- An engine that can't receive mail, and a platform marked `killed`: `md-run` waits in the foreground.
- `MD_RUN_OFF=1` leaves out the launcher, and a packaged build ignores it.

New `tools/demo-runs.cjs`, on the built app with the stand-in engines: the script plays an agent, runs the installed `md-run` with that agent's environment, closes and reopens the app during the run, and finds one message.

## Done when

- [x] The tests and the demo pass, with the full checks in `C-CHECKS`
- [x] The demo is in CI and in the roadmap's list
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| New tests before the code | #328 | fail: `runWatch.ts` and the route aren't there |
| `run-watch`, `run-watch-route`, `md-run` and `md-run-node-test` tests | #344 | 121 pass |
| Review notes on cost-03's spec reader, in a commit of their own | #312, #349 | all three tests fail against the old script |
| The same after the fix, with `md-run.test.cjs` | #318, #353 | 79 and 30 pass |
| `npm run typecheck` | #341 | exit 0 |
| `npm run check:locales` | #340 | exit 0 |
| `npm run build` | #332 | exit 0 |
| `node tools/smoke.cjs` | #337 | exit 0 |
| `node tools/demo-runs.cjs` (macOS) | #335 | "Handed over, and one message after a restart." |
| The same demo with the Linux branch forced, from a scratch copy | #336 | "Waited for the end, and no message." |
| `npm run test:focused` | #338 | 1527 pass, 0 fail, 7 skipped |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |

Deviations:

- `RunRecord` has an optional `agent`, from `AGENT_ID` (K3). The app refuses a watch when it names somebody else. Without it, nothing in a record says whose run it is.
- `sent` isn't written. The watch is taken out of the saved list in one rename, which says the same thing.
- Being past the limit also needs two checks 30 seconds apart, since a computer that slept through the limit has to let the supervisor end the run. So a run is called lost by its limit at 90 seconds past it, not 60. A lost run also gets `cancel`.
- `hasOpen` ends 2 minutes after a run's limit, so the message about a timed-out or lost run comes before the reaper. After the message, a temp's idle time counts from it (`idleFor`). Otherwise a temp that had waited longer than the idle limit would be reaped in the same tick.
- An `exit`, `guardrail`, `person`, `archive`, `sweep` or `worker` ending cancels. A `restart`, `revive` or `sleep` keeps the watches.
- A home that moves takes its watches along, and the runs go on in the old folder. A fresh home cancels them, and so does a reset.
- The supervisor also stops its command when the run's folder is gone, and takes `MD_RUN_WAIT_MS` out of the command's environment.
- An agent can have 50 runs watched.

Process sweeps: nothing had to change. A supervisor leads its own session, so the terminal's hang-up, `killAll`, `hardKillTree` and the launch sweep, which go by the terminal's process group, don't reach it. A test holds this. On Windows the quit sweep goes by parent, but nothing is handed off there.

Hand-off: see "As cost-04 built it" in [cost-05](05-retention-and-instructions.md).
