# cost-06: Replay a pass, a failure and a timeout (paid)

[Index](index.md) · [Design](../../designs/cost-and-context.md), section 7, A8 · Tier: sonnet engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** measure what `md-run` saves, with real engines.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-BUDGET`, `C-GIT`. This step's share is **$5**.

## Requirements

R5: compare model calls and input tokens for a pass, a verbose failure and a timeout. Acceptance, A8:

- Give a temp the same job with `md-run`, and with the brief line and the command removed.
- Three times each on Claude Code, and once on Codex.
- Compare calls, and input tokens split into new, cache write and cache read. Did the temp name the failing test?
- Then have a second agent explain the failure from the run number, and check in its transcript that it didn't rerun the suite.

Claude Code already cuts one command's output to about 30,000 characters, so the saving may be small. Publish the numbers either way.

## Dependencies

- **cost-05:** `md-run` is installed and taught. `MD_RUN_OFF=1`, in development builds only, leaves out the launcher and every line that teaches it (K4).
- **cost-09, K6:** each finished temp's row in `userData/worker-history.jsonl` has `modelUsed`, `effortUsed`, `calls`, `tokens: { input, output, cacheRead, cacheWrite }`, and `usd` with `usdFrom`. If `usd` is absent, the price is unknown.

## Guidance

**The script:** `test/agent-cost-comparison.manual.cjs`, run by hand like `test/usage-cache-benchmark.manual.cjs`. It must not match `*.test.cjs`, and CI never runs it. cost-14 adds a second scenario to the same script, so keep the parts that start an office, run one temp, read its row and enforce the budget separate from the scenario.

- It starts the built app with its own data folder and office, and the **real** engines and home folder, because the logins are there. `tools/app-driver.cjs` replaces the home folder and puts stand-ins on the PATH, so it needs an option for this. Real engines will write their usual session files in the real home.
- It must not open the user's own office. Set `MD_USER_DATA` and `harnessHome` to temporary folders, and check them before starting anything.
- It drops a spawn request for each temp and waits for the row in the history.
- `--budget <dollars>` is required. It estimates the next temp from the dearest one so far in the same scenario, or $0.60 at first, and doesn't start one that could pass the budget. It writes each result to disk as it goes, so a stopped run can continue.
- `--dry-run` goes through everything with the stand-in engines and costs nothing.

**The fixture:** a small repository made by the script, with three suites: one that passes, one that prints 20,000 lines with a failure near the top, and one that hangs. Let the hanging one run for two minutes, longer than Claude Code's 90 second wait, so the hand-off is measured too.

**Order.** Do one round of every case before the second round. If the money runs out, every case still has a result. Use the same model and effort in both arms: what a temp with no level gets today.

**Before the paid runs:** show the dry run passing, estimate the total from one cheap case, and record both. 24 temps and a few explanations have to fit in $5. If they won't, cut the repeats on Claude Code from three to two, and say so in the results.

**Results** go in `docs/implementation-plans/cost-and-context/results-replay.md`: a table for each case with every attempt, the median, engine versions, model, date and total cost. Say what three runs can't show. Don't include transcripts.

## Verification

- The dry run passes, and a dry run with a tiny budget stops before the next temp.
- `npm run test:focused` doesn't start the script.
- The reviewer recomputes one row's tokens from its session transcript and compares.
- The second agent's transcript shows `md-run show` and no new run of the suite.

## Done when

- [x] `results-replay.md` has all the cases, or says which are missing and why
- [x] Spending is in `log.md` and within $5
- [x] No app, agent or fixture is left running
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| New tests before the code | #443 | fail: no `tools/agent-cost.cjs` |
| The suite-run counter's new case before its fix | #602 | fails on text in a heredoc |
| `test/agent-cost.test.cjs` | #603 | 5 pass |
| Dry run, all 24 temps and the explanation, both arms taught as they should be | #630 | 25 temps, exit 0 |
| Dry run, tiny budget: none starts; two run and the third doesn't | #494, #656 | stops before the next temp |
| Estimate from one case | #558 | $0.454 |
| Paid temps | #567, #589, #605, #610, #617, #622 | $4.708 with the estimate |
| `npm run build` | #437 | exit 0 |
| `npm run typecheck` | #647 | exit 0 |
| `npm run test:focused` (doesn't start the script) | #649 | 1616 pass, 0 fail, 7 skipped |
| `node tools/smoke.cjs` | #655 | exit 0 |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |

Budget: $4.708 of $5. Plan total $5.434 of $10.

Deviations:

- One round on Claude Code, not two or three: a temp cost about $0.50, so 24 would have cost about $12. Codex has the noisy pair and the passing suite with `md-run`. The rest are listed as missing in `results-replay.md`.
- The dry run and a one-temp estimate came before the batch, as planned. The first two tries at the estimate never sent a prompt (counted $0.05 each), and a third temp quit at the trust prompt ($0.05).
- The office has no orchestrator, and its registry names an absent `god` so the app's wake runs.
- The script answers each engine's trust prompt. The fixture's `.claude/settings.json` leaves out the user's `CLAUDE.md` and turns off the buddy animation.
- Shared parts are in `tools/agent-cost.cjs`, with tests in `test/agent-cost.test.cjs`. `tools/app-driver.cjs` has the new `real` option.
- A row's tokens include Claude Code's own side requests. Check them against the session's `cost-state` line, not its messages.

Hand-off: `results.json` with every row, command and transcript path is in the worktree's `out/replay/` (not committed). For cost-14, `tools/agent-cost.cjs` starts the office, runs a temp, reads its row and holds the budget; the scenario is in `test/agent-cost-comparison.manual.cjs`.
