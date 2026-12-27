# cost-14: Compare levels with the current default (paid)

[Index](index.md) · [Design](../../designs/cost-and-context.md), section 7, A15 · Tier: sonnet engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** find out whether starting low and climbing costs less than using the current default for everything.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-BUDGET`, `C-GIT`. This step's share is **$3**.

## Requirements

R11: count retries, total spend and successful outcomes against the current default. Acceptance, A15:

- Two jobs, each three times on Claude Code: a routine run, and a failure that only appears under one environment setting.
- Compare "all normal" with levels starting at `routine`.
- Report every attempt, success against a fixed answer, retries and total spend.
- Three runs show a direction, not a proof. Publish the numbers even if levels cost more.

## Dependencies

- **cost-06:** `test/agent-cost-comparison.manual.cjs` starts a separate office with the real engines, runs a temp, reads its row, and keeps to `--budget`. It has a `--dry-run`. Add this comparison as a second scenario.
- **cost-12, K8:** a stuck temp climbs by itself. Attempt IDs are `<id>`, `<id>-a2`, `<id>-a3`, and every row has `chain`, `attempt`, `stuck`, `level`, with `modelUsed`, `effortUsed`, `calls`, `tokens` and `usd` from cost-09. A temp whose model is pinned has no `chain` or `attempt`, and doesn't climb. The third attempt waits for a person unless `allowed` is `hard`.
- **What `normal` is:** on a new install, Opus at the engine's own effort. `routine` is Haiku. `hard` is Opus at `xhigh`, which asks first by default.

## Guidance

- **Success is checked by code.** Each job ends in a small file with a fixed answer: for the first, the numbers of passing and failing tests; for the second, the name of the setting and the line at fault. The script compares it. A temp's own claim doesn't count.
- **The second job** must be hard enough that it could defeat a small model, and still have one clear answer. The failure shows only with the setting on, and the message points to the wrong place. Don't tune it until a level wins. Fix the job before the first paid run, and record its commit.
- **The third level.** Keep `allowed` at `normal`. A question at `hard` counts as "needs a person", ends the job as not successful, and is reported as such.
- Both arms use `md-run`, the same brief and the same engine version. Alternate between the arms, and finish one round of everything before the next.
- **A price that's unknown.** Claude Code normally reports its own cost. If a row has none, report "at least" and count it at the dearest price for the budget.
- Count the whole job, with every attempt. A cheap first try that climbs pays for both.
- Do the dry run first, then one cheap pair to estimate the total. If six pairs don't fit in $3, do two rounds and say so.

Write `docs/implementation-plans/cost-and-context/results-levels.md`: every attempt in a table, then for each job and arm the successes, retries, total and median cost. Add the engine version, models, date, and what the comparison can't show. End with one of: keep the defaults, change `routine` on Claude, or not enough evidence. Changing a default is the user's decision, so only recommend it.

## Verification

- The dry run covers a climb, a wrong answer, a question at `hard`, an unknown price and a stop at the budget.
- The reviewer checks one job's success file and one chain's total against the history rows.
- `log.md` shows this step within $3, and the plan within $10.

## Done when

- [x] `results-levels.md` is written
- [x] Spending is in `log.md`
- [x] No app, agent or fixture is left running
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| New tests before the module, then after | #857, #860 | failed (no module), then 11 pass |
| Test for the counted cost, before and after | #910, #911 | 1 failed, then 12 pass |
| Dry run: climb, wrong answer, `hard` question, unknown price, budget stop | #866, and again with the counted cost | passed |
| Build | #861 | passed |
| Paid runs | #869, #876, #880, #884, #893 | 10 jobs, 10 right |
| Types | #921 | passed |
| All tests | #923 | 1853 pass, 0 fail, 7 skipped |
| Review fixes: new tests before the code | #952, #963 | failed for the missing functions and the early teardown |
| Review fixes: types, build, the app starts, `tools/demo-levels.cjs` | #990, #991, #994, #997 | passed |
| Review fixes: all tests | #1000 | 1858 pass, 0 fail, 7 skipped |

Spent $2.260 of $3 (`log.md`).

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 3: both low rows and their cause, with the `git commit` confound; a row with no price wasn't marked guessed; a temp killed while working was read before its last figures | 3 | none |

Deviations:

- The `normal` arm has two rounds and the `routine` arm three: a third round of both didn't fit.
- The jobs are in `tools/agent-cost-levels.cjs` and the scenario in `test/agent-cost-levels.manual.cjs`, started by the replay's script with `--scenario levels`.
- The paid runs counted each temp at its history row. The counted cost, with Claude Code's own total, was added after them, and the figures were recomputed from the transcripts.
- The review round changed `src/main/attemptUsage.ts` and a few lines of `index.ts`: a temp killed after `done` is torn down once its last figures are in. It is now killed at most 7.5 s after `done`, not 9 s, so the slot is still free within 10 s (K6). One expectation in `test/attempt-usage.test.cjs` changed with it.

Hand-off: raw rows are in `<git-common-dir>/orchestrator/reports/cost-14-results-raw.json`. cost-15: check on a live temp that its row matches Claude Code's own total (`results-levels.md`, last section).
