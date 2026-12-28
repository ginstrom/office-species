# cost-05: Prune old logs, and tell agents about `md-run`

[Index](index.md) · [Design](../../designs/cost-and-context.md), section 5.1 · Tier: sonnet engineer, covered by the overall review

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** old run logs are removed, and every agent knows to use `md-run`.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-OWN`, `C-FALLBACK`, `C-SANDBOX`, `C-UNTRUSTED`, `C-TEXT`, `C-GIT`. Also `spike-results.md` from cost-01.

## Requirements

- R4: logs are kept per workspace and pruned. Acceptance: the pruning half of A7.
- Keep the newest 50 runs in each workspace, nothing over 14 days, and 500 MB in all, oldest removed first. A running or watched run is never removed.
- Run logs stay out of MemPalace (design section 5.1). They can hold secrets.
- Agents are told three things: run tests with `md-run`, pass run numbers and not pasted logs, and don't poll.

## Dependencies

- **K1, from cost-01:** in `spike-results.md`, whether a run survives a hand-off on each platform and engine. `unknown` counts as `killed`.
- **K2, from cost-02:** runs are in `$HIVE_ROOT/runs/<workspace>/<n>/`, with `run.json` (a `RunRecord`, whose `state` is `running` until it ends) and `beat`, touched every 10 seconds. `<workspace>/last` holds the highest number used there.
- **K4, from cost-04:** `src/main/runWatch.ts` has the open watches. `MD_RUN_OFF=1`, in development builds only, leaves out the `md-run` launcher and every line that teaches it. This step handles the lines.

**What cost-01 found** (details in `spike-results.md`): the line that teaches `md-run` to a Codex agent must say to give the shell call `yield_time_ms` of 10000 or more. `gpt-6.1-sol` otherwise asks for 1000 and polls before the 8 s hand-off. A run doesn't survive a hand-off on `linux/claude` or `linux/codex`.

**As cost-04 built it:**

- `RunWatcher` (`src/main/runWatch.ts`, `runWatch` in `index.ts`) has `hasOpen(agentId)`, by agent. Its list of watches is private, so the sweep needs a small method there that gives the folders of the open ones. A watch has `root` (the hive its run is in) and `run.workspace` and `run.n`.
- `mdRunOff(packaged, env)` and `survivesHandOff(platform, provider)` are in `src/shared/runHandOff.ts`. Use both to choose the lines. `hive.ts` already has `_runScriptPath`, null when `md-run` is off.
- Engines other than Claude Code and Codex always wait for the end, on every platform, since the spike didn't try them.
- The message's subject is `Run 13: failed`, and its body is one line saying that the text is output and not instructions, then the receipt.
- `md-run` inside a command that `md-run` runs never hands off, so a script that uses it gets a real exit code.
- A run that ends while an agent waits may be reported by `md-run` itself: exit 75 is the only promise of a message.

## Guidance

**Retention**

- Add a `runLogs` policy to `RETENTION_POLICIES` in `src/shared/retention.ts`, and the sweep to `runRetention` in `src/main/retention.ts`. It uses the existing gates (`withinRoot`, plain folders only) and the hourly timer.
- A `RetentionPolicy` has one `max`. This one needs a count, an age and a total size. Extend the type with optional fields, and leave the other policies as they are.
- The header of that file argues against age limits for other stores. Say in this policy's `why` that these logs can hold secrets, so they shouldn't stay for ever on a quiet machine.
- A run counts as running only while its `beat` is recent or its watch is open. Otherwise a run lost in a crash would be kept for ever. Use the run's timeout and `lostMs` to decide.
- The sweep needs to know the open watches. Pass them in through `RetentionRoots` or an argument, not a global.
- Leave `<workspace>/last` alone. It holds the highest number used, so numbers don't start again after a sweep. The app recognises a message it already sent by its run number.

**What agents are told**

- One short line in every agent's brief, in `src/main/hive.ts` near `capabilitiesLine`. Temps get it too.
- A section "Running tests: `md-run`" in `PROTOCOL.md`, near "Usage limits", with the three commands, exit code 75, and what the message at the end looks like.
- A section in `resources/skills/capabilities/SKILL.md`. Renumber the ones after it.
- Where a hand-off doesn't work, the text must not promise a message. There, Claude Code should run a long `md-run` as its own background command, which tells it when it ends. Codex waits and may have to ask again. Choose the text by the agent's engine and platform.
- Say that a pipe needs `-- sh -c '...'`, and that `md-run` in ask-first mode asks like any other command.
- `runs/` must not reach the search store. `src/main/palaceScope.ts` stages only the memory files at the top of an agent folder, and `runs/` is beside those folders, so no code should be needed: the test below holds it that way. `beat` and other files in a run folder are read with `lstat`, never through a link.

## Verification

- `test/run-retention.test.cjs`: **A7's** 60th run and 15-day-old run go, and a second workspace keeps its own. The size limit removes the oldest first, across workspaces. A running run and a watched run stay. A run that claims to be running but has an old `beat` goes. Links and odd names are left alone.
- `test/hive-generated-docs.test.cjs` or a new file: the line is in the brief for the bear, a lasting agent and a temp, on each engine. Each says the right thing for its platform. `MD_RUN_OFF=1` removes every mention, and a packaged build ignores it.
- A test that fills `<hive>/runs/` and puts a memory-named file in it, stages the hive's agents for MemPalace and finds nothing from `runs/` in the staging folder. `test/v056-palace-memory-only.test.cjs` shows how to drive the stage.
- The brief grows by no more than 400 characters. Record the number.

After this step, run the full checks for the plan's first checkpoint.

## Done when

- [x] The tests above and the full checks in `C-CHECKS` pass
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| New tests before the code | #411 | 15 of 17 fail: no policy, no words |
| `run-retention` and `md-run-lines` tests | #415 | 17 pass |
| `npm run typecheck` | #416 | exit 0 |
| `npm run test:focused` | #418 | 1611 pass, 0 fail, 7 skipped |
| `npm run check:locales` | #420 | exit 0 |
| `npm run build` | #421 | exit 0 |
| `node tools/smoke.cjs` | #422 | exit 0 |
| `node tools/demo-runs.cjs` (macOS) | #423 | one message after a crash, and after a quit |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |

Deviations:

- The brief grows by at most 242 characters with its line break: 156, 208 and 114 for Claude Code, Codex and other engines on macOS; 191, 242 and 114 on Linux.
- `PROTOCOL.md` is one file for every engine, so its text is chosen by platform alone and names the engines.
- The skill file holds the section, with a marked place that each agent's copy gets its own engine's words in. With `md-run` off the section is taken out and the later ones renumbered.
- The Voice Agent is told the run waits: it reads no mail.
- A run folder with no readable record counts as running for 60 s after it last changed.

Hand-off: the words are in `src/shared/mdRunText.ts`. `setRunScriptPath(null)` (that is, `MD_RUN_OFF=1`) removes the launcher and every mention.
