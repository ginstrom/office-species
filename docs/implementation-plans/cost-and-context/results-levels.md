# Levels from `routine` against "all normal" (cost-14, A15)

Run on 26 December 2026 with real Claude Code temps, by `test/agent-cost-comparison.manual.cjs --scenario levels`. The jobs, their answers and the runner are commit `8967e9b`, made before the first paid run. The app was built from the same source.

**In short:** on these two small jobs, a temp starting at `routine` (Haiku) was right every time, at about $0.019 a job against $0.54 for `normal` (Opus). Nothing climbed, because nothing got stuck, so what a climb costs was not measured. Both jobs turned out easy for Haiku. **Recommendation: keep the defaults** (`routine` on Claude stays Haiku).

| | |
|---|---|
| Engine | Claude Code 2.1.358, macOS |
| `normal` (no level named) | `claude-opus-5-6`, effort medium |
| `routine` | `claude-haiku-5-5`, effort medium |
| `allowed` | `normal` (the default), so `hard` would have asked a person |
| Spent | $2.26 at list price, of the step's $3 |

## What was cut

- **The third round of the `normal` arm.** A third round of both arms was about $1.10 more, and $0.78 was left under the $3. The `routine` arm, at about 2 cents a job, got its third round. So `normal` has two runs of each job and `routine` has three. Compare rounds 1 and 2 like for like.
- **Sending a wrong answer up with `retryOf`.** No answer was wrong, and the runner plays no asker.
- **Codex.** The task asks for Claude Code only.

## The jobs

Success is an `answer.txt` in the temp's checkout or branch that matches a fixed answer, checked by code (`grade` in `tools/agent-cost-levels.cjs`). The temp's own words don't count.

| Job | Task | Answer |
|---|---|---|
| `count` | Run a 14-test suite and write the numbers of passing and failing tests | `passed=11`, `failed=3` |
| `env` | A test fails only under the settings in `ci.env` (7 of them), and the message blames `tax.js`. Name the setting and the line | `setting=SHOP_CACHE`, `line=src/cache.js:9` |

Each job ran in its own new office and repository. Both arms had the same brief, `md-run` and engine version. Round 1 ran `normal` first, round 2 `routine` first.

## Every attempt

"Calls" is the temp's history row. "Turns" counts the distinct assistant messages in its transcript; the rest of the calls are requests with no message there, such as a title on Haiku. Token columns are the history row. "Row" is the row's cost, "engine" is the last total in Claude Code's own transcript, and "counted" is the higher of the two. All ten attempts were first attempts, ended in `done`, were not stuck and gave the right answer.

| Round | Job | Arm | Model | Calls | Turns | New input | Cache write | Cache read | Output | Row | Engine | Counted |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | count | normal | Opus 5.6 | 6 | 4 | 4,409 | 46,989 | 152,762 | 1,437 | $0.4348 | $0.4776 | $0.4776 |
| 1 | count | routine | Haiku 5.5 | 12 | 7 | 5,334 | 67,632 | 465,096 | 2,908 | $0.0202 | $0.0199 | $0.0202 |
| 1 | env | normal | Opus 5.6 | 11 | 6 | 5,556 | 51,471 | 445,488 | 2,498 | $0.5452 | $0.5449 | $0.5452 |
| 1 | env | routine | Haiku 5.5 | 16 | 12 | 5,048 | 51,134 | 842,762 | 5,006 | $0.0217 | $0.0217 | $0.0217 |
| 2 | count | routine | Haiku 5.5 | 9 | 6 | 4,425 | 45,096 | 347,001 | 1,969 | $0.0139 | $0.0139 | $0.0139 |
| 2 | count | normal | Opus 5.6 | 7 | 5 | 4,423 | 58,089 | 317,379 | 2,701 | $0.5818 | $0.5818 | $0.5818 |
| 2 | env | routine | Haiku 5.5 | 15 | 10 | 5,499 | 49,327 | 702,158 | 4,671 | $0.0198 | $0.0195 | $0.0198 |
| 2 | env | normal | Opus 5.6 | 7 | 5 | 4,487 | 52,764 | 226,280 | 1,984 | $0.5019 | $0.5439 | $0.5439 |
| 3 | count | routine | Haiku 5.5 | 13 | 8 | 5,390 | 46,611 | 556,407 | 3,280 | $0.0171 | $0.0168 | $0.0171 |
| 3 | env | routine | Haiku 5.5 | 13 | 8 | 5,550 | 50,066 | 573,848 | 4,412 | $0.0185 | $0.0182 | $0.0185 |

## By job and arm

Costs are the counted figures.

| Job | Arm | Right | Retries | Total | Median |
|---|---|---|---|---|---|
| count | normal | 2 of 2 | 0 | $1.059 | $0.530 |
| count | routine | 3 of 3 | 0 | $0.051 | $0.017 |
| env | normal | 2 of 2 | 0 | $1.089 | $0.545 |
| env | routine | 3 of 3 | 0 | $0.060 | $0.020 |

Over rounds 1 and 2, the four `normal` jobs cost $2.148 and the four `routine` jobs $0.076.

## A confound in the `normal` arm

Three of the four Opus temps (`count-normal-1`, `count-normal-2`, `env-normal-2`) tried to `git commit` their answer, which the task didn't ask for. It failed, because the temps used this Mac's git settings and no SSH signing key was available to them. Each then spent one more turn on it, about $0.04 each at list price. No Haiku temp tried. Without those turns the four `normal` jobs would have cost about $2.02 instead of $2.15, or $0.50 a job, which doesn't change the recommendation. A temp that commits in another setup wouldn't pay this.

## What this can't show

- **What climbing costs.** No temp reported itself stuck. The climb, the question at `hard` and a wrong answer were exercised only by the free dry run with stand-ins.
- **Whether Haiku fails on harder work.** The `env` job was meant to be able to defeat a small model and didn't: the project is small enough to read whole, and seven settings are few enough to try one at a time. The job was fixed before the runs and not changed.
- **Confident wrong answers.** The app climbs only when a temp says it is stuck. A wrong `done` costs whoever asked a check and a `retryOf`, and none of that is in these figures.
- **A reliable rate.** Two or three runs show a direction. "3 of 3" says little about how often Haiku would fail.
- **Larger jobs.** These are tiny, so much of each cost is the first cache write.
- **Codex.**

As arithmetic, not a measurement: if a stuck Haiku attempt cost what these did and then climbed, starting low would pay off when Haiku finishes more than about 4% of jobs ($0.019 ÷ $0.54). A real failed attempt probably uses more tokens than a successful one, and an undetected wrong answer is not covered.

## Recommendation

**Keep the defaults.** `routine` on Claude (Haiku) did both jobs, so there is no reason to change it. These figures don't justify making `routine` the default for a temp with no level either. That is the user's decision, and it needs a job where Haiku sometimes fails.

## Found on the way

A temp's history row could miss its last call. Two of the four Opus rows were below Claude Code's own total for the same session: `count-normal-1` by $0.043, its row matching all but the last of its 4 turns, and `env-normal-2` by $0.042, all but the last of its 5.

The cause: both temps went on working after their `done`, to correct what they had written after the commit failed. The app waits at most 10 seconds after `done`, then killed the temp and read its figures at once, before the killed process had sent the last ones. The job's cost and token count (cost-09 and cost-12) were then too low by that much.

Fixed after these runs. A temp that is killed in mid turn is now torn down about 1.5 seconds later. To keep the slot free within 10 seconds of `done`, it is killed after at most 7.5 seconds instead of 9. A check with a local stand-in for the API, so with no paid call, showed Claude Code 2.1.358 on macOS sending its last token and cost figures within 0.3 seconds of the kill. The figures in this file are from before the fix, so "counted" uses Claude Code's own total.

What can still be short:

- **Windows.** The app ends a terminal there without a signal the engine can act on, so nothing is sent. Not checked on Windows.
- **Other ends.** A temp stopped by a person, at its token cap, for going quiet, or by quitting the app is read at once, as before.
