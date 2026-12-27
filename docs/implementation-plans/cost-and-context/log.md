# Running record

## Spending

At list price. The limit is $10 for the whole plan (`C-BUDGET`).

| Date | Step | Run | Expected | Actual | Total so far |
|---|---|---|---|---|---|
| 2026-12-26 | cost-01 | A: Claude Code, Haiku, one `claude -p` probe run (macOS) | $0.05 | $0.002 | $0.002 |
| 2026-12-26 | cost-01 | B: Codex, gpt-6.1-sol, one `codex exec` probe run (macOS) | $0.08 | $0.047 | $0.049 |
| 2026-12-26 | cost-01 | C: Codex, gpt-6.1-sol, three 40 s shell-wait trials | $0.20 | $0.182 | $0.231 |
| 2026-12-26 | cost-01 | D: Codex, gpt-6.3-astra, two 40 s shell-wait trials (one with an instruction line) | $0.50 | $0.393 | $0.624 |
| 2026-12-26 | cost-01 | E: Codex, gpt-6.1-sol, two 40 s trials with an instruction line naming yield_time_ms | $0.15 | $0.102 | $0.726 |
| 2026-12-26 | cost-06 | Estimate, first try: the temp never started (trust prompt and an animation). One Haiku side call, price not reported; counted as $0.05 | $0.60 | $0.050 | $0.776 |
| 2026-12-26 | cost-06 | Estimate, second try: trusted, but not woken before my 175 s limit. No prompt sent; counted as $0.05 | $0.60 | $0.050 | $0.826 |
| 2026-12-26 | cost-06 | Estimate, third try: the same temp (Claude Code, Opus 5.6, medium) | $0.60 | $0.454 | $1.280 |
| 2026-12-26 | cost-06 | Replay. A full plan is about $12 (17 more Claude temps and an explanation at $0.45, 6 Codex at a guessed $0.50), so: one round of every case on both engines and one explanation, about $5.60, stopped by the script at $5 for the step | up to $4.45 | | |
| 2026-12-26 | cost-06 | Claude Code round 1 so far: 6 temps and the explanation (engine's figures), plus one temp that quit at the trust prompt (counted as $0.05) | | $2.591 | $3.871 |
| 2026-12-26 | cost-06 | Claude Code, no-`md-run` noisy case | $0.557 | $0.531 | $4.402 |
| 2026-12-26 | cost-06 | Codex, noisy pair (list price) | $1.11 | $0.667 | $5.069 |
| 2026-12-26 | cost-06 | Codex, passing suite with `md-run` (list price) | $0.557 | $0.365 | $5.434 |
| 2026-12-26 | cost-14 | Levels, first pair: the counting job, all normal and from `routine` (Claude Code). Script budget $2.85 for the step | $0.55, up to $1.10 if `routine` climbs | $0.498 | $5.932 |
| 2026-12-26 | cost-14 | The rest of round 1 (the setting job), then a second round while the script's $2.85 allows | round 1 about $0.65, up to $1.20; round 2 about $1.10, up to $2.00; the script stops at $2.40 more | $1.726 | $7.658 |
| 2026-12-26 | cost-14 | Round 3, `routine` arm only: a third round of both arms (about $1.10 more) doesn't fit | $0.04, up to $0.65 if one climbs; the script stops at $0.71 more | $0.036 | $7.694 |
| 2026-12-26 | cost-15 | A: Claude Code temp at `routine` (Haiku), one short and one handed-off run | $0.05, up to $0.15 | $0.017 | $7.711 |
| 2026-12-26 | cost-15 | B: Codex temp at `routine` (gpt-6.1-sol, low, set in Settings), the same two runs (list price) | $0.10, up to $0.30 | $0.106 | $7.817 |
| 2026-12-26 | cost-15 | C: Claude Code escalation, `routine` (Haiku) stuck, then `normal` (set to Sonnet 5.6, low, in Settings) | $0.20, up to $0.40 | $0.351 | $8.168 |
| 2026-12-26 | cost-15 | D: Codex escalation, `routine` (gpt-6.1-sol, low) stuck, then `normal` (gpt-6.1-sol, medium) (list price) | $0.18, up to $0.30 | $0.188 | $8.356 |
| 2026-12-26 | cost-15 | E: Claude Code temp at `routine` (Haiku) in ask-first mode, `md-run -- npm test` | $0.02, up to $0.05 | $0.014 | $8.370 |
| 2026-12-26 | cost-15 | F: a hired Codex agent (gpt-6.1-sol, low), one turn after a fresh restart and one after a resumed one (list price) | $0.15, up to $0.30 | $0.090 (the session's $0.056, and $0.034 counted for a turn that was cut short) | $8.460 |
| 2026-12-26 | cost-15 | G: the resumed restart again: one turn, a resumed restart, one turn (list price) | $0.08, up to $0.14 | $0.085 | $8.545 |
| 2026-12-26 | cost-15 | H: Codex temp at `routine` in ask-first mode, `md-run -- npm test`, capped at 400,000 tokens (list price) | $0.08, up to $0.14 | $0.079 | $8.624 |

Claude's figure is its own `total_cost_usd`. Codex figures are the session's tokens at the rows of `fix-model-prices`, with uncached input counted at the cache-write rate.

cost-14's actual figures are the higher of the history row and Claude Code's own total for each temp ([results-levels.md](results-levels.md)).

cost-06 spent $4.708 of its $5, cost-14 $2.260 of its $3 and cost-15 $0.930 of its $1. The total for the plan is $8.624, of $10.

## Live checks (cost-15)

26 December 2026, macOS (Darwin 25.6.0, arm64), Claude Code 2.1.358 and Codex 0.180.0, app built from this branch. Each temp had an office of its own with stand-ins for nothing: real engines and logins. Levels were set in Settings to keep costs down: Claude Code `routine` Haiku 5.5 and `normal` Sonnet 5.6 at low; Codex `routine` gpt-6.1-sol at low and `normal` the same at medium. Letters are the rows in the Spending table.

| | Check | What happened | Cost |
|---|---|---|---|
| A | Claude Code: short and handed-off run | `md-run` by name. Passing run: receipt. 110 s run: exit 75 at 90 s, turn ended, one message 110 s after the start, temp answered it. No polling in between | $0.017 |
| B | Codex: short and handed-off run | `md-run` by name, `yield_time_ms` 10000. 30 s run: exit 75 at 8 s, turn ended, one message, no polling | $0.106 |
| C | Claude Code: escalation | Haiku reported stuck. The Sonnet temp got the block about that attempt, ran `md-run`, quoted the note | $0.351 |
| D | Codex: escalation | Same, gpt-6.1-sol low then medium. The second temp got the block | $0.188 |
| E | Claude Code: ask-first | `md-run -- npm test` asked once. The temp's other shell commands asked separately, as they would without `md-run`. The prompt offers "don't ask again for: md-run *" | $0.014 |
| F, G | Codex: a hired agent, restarted | After a fresh restart (new daemon, `md-run`'s folder on its `PATH`) and after a resumed one (`--no-daemon`), `command -v md-run` found it and it ran. This closes what cost-06 owed | $0.175 |
| H | Codex: ask-first | `md-run -- npm test` first failed in the read-only sandbox (`EPERM` making the run folder), then asked once to run outside it, and passed | $0.079 |

**History rows against the engine.** Haiku rows were $0.0003 above Claude Code's own total. The Sonnet row in C was $0.0088 below it ($0.3296 and $0.3384). Its tokens are exactly the sum of the five messages in its transcript, so the temp's last call is in it. Claude Code's total also has a sixth request (the whole context read, almost no output) with no message and no logged request. It was probably still in flight when the app ended the temp. Not proved. Codex rows' tokens match each session's totals.

**Packaged app (free).** `npm run dist:mac` with signing off. `tools/check-package.cjs` now runs the packaged `md-run` launcher: it passes on the package and fails with `md-run.cjs` removed. `packages.yml` runs the same check on the Linux packages.

**AppImage (free).** An arm64 AppImage built in a `node:22-bookworm` Podman container, run with FUSE under Xvfb. A run started by the launcher, detached, outlived the app's quit (SIGTERM): the AppImage runtime stayed and kept the mount, the run ended `passed` 30 s later, and the app's `node` started from the mount after the quit. So no "lost" after the next launch. Not tried on x64 or with a release file.

**A saved approval for `md-run` (free, 26 December 2026).** Claude Code 2.1.358 and Codex 0.180.0, each in a home of its own, against a stand-in API on loopback with a made-up key. The approval was asked for over the engines' own host protocol (`--permission-prompt-tool stdio`, `codex app-server`), not in the terminal.

| | Without the app's rule | With it |
|---|---|---|
| Claude Code, `Bash(md-run *)` saved, settings file as the app writes it | `md-run -- npm test`, `--timeout 5m -- ls` and `cd . && md-run -- ls` ran unasked | all three asked. `show` and `list` didn't |
| Codex, asked once with the prefix `md-run` proposed by the model | offered the lasting answer, saved `prefix_rule(pattern=["md-run"], decision="allow")`, then ran every other command unasked, outside the sandbox | asked each time, with no lasting answer offered, also with that rule already saved |

On Codex, a run approved without asking to leave the sandbox ran read-only, so a real `md-run` fails there and the agent has to ask again.

**Not done:** anything with signed-in engines on Linux ([steps](../../releasing.md)).

## Measurements

cost-01, 26 December 2026: time until Codex 0.180.0 gave the model control back from a script that sleeps 40 s. Details are in [spike-results.md](spike-results.md).

| Model | Instruction | First `yield_time_ms` | Control back after | Later waits asked |
|---|---|---|---|---|
| gpt-6.1-sol | none | 1000 | 1.22 s | 1000 (each poll took 5 s) |
| gpt-6.1-sol | none | 1000 | 1.23 s | 1000, then 10000 |
| gpt-6.1-sol | none | 1000 | 1.23 s | 1000, then 30000 |
| gpt-6.3-astra | none | 10000 | 10.21 s | 30000 |
| gpt-6.3-astra | 15000 | 15000 | 15.21 s | 15000 |
| gpt-6.1-sol | 15000 | 15000 | 15.27 s | 15000 |
| gpt-6.1-sol | 15000 | 15000 | 15.27 s | 15000 |

## Notes

- cost-01: `codexWaitMs` is 8000 and assumes cost-05's instruction about `yield_time_ms`. See [spike-results.md](spike-results.md).
- cost-07: engineer sonnet, reviewer sonnet, clean after 2 review rounds (finding 5, non-blocking, is in cost-10's task file).
- cost-08: engineer sonnet, reviewer sonnet, clean after 1 review round (findings 1 and 2 fixed; 3 and 4, non-blocking, are in cost-10's task file).
- cost-02: engineer sonnet, reviewer sonnet, clean after 2 review rounds.
- cost-03: engineer sonnet, reviewer sonnet, clean after 2 review rounds (three non-blocking notes on the spec reader fixed at the start of cost-04).
- cost-04: engineer opus, reviewer sonnet, clean. Its non-blocking notes were fixed at the start of cost-05.
- cost-09: engineer sonnet, reviewer sonnet, clean (round 1: all findings fixed). The quit-time teardown limit is in its deviations.
- cost-10: engineer sonnet, reviewer sonnet, clean after 1 review round (2 blocking and 5 minor, fixed in 5ef9119; 1651 pass, 7 skipped, #525).
- cost-06: a temp with no level costs about $0.50 on Claude Code (Opus 5.6, medium) and $0.35 on Codex (gpt-6.3-astra) for a very small job, mostly the first cache write. cost-14's $3 is about six Claude temps, so it may not be enough for whole jobs. Its script can reuse `tools/agent-cost.cjs`.
- cost-06 found four problems outside its step, listed at the end of [results-replay.md](results-replay.md). The first, `md-run` not on a Codex temp's `PATH`, affects cost-04's "every agent has `md-run`" and cost-15's live check.
- cost-06: engineer sonnet, reviewer sonnet, clean after its fixes (4 blocking and 5 minor, fixed in bc129f1). $4.708 spent.
- Codex daemon environment fix (cost-06, on `codex-md-run-path`): reviewed clean at d530f4e. A live check that a Codex agent finds `md-run` is owed in cost-15.
- cost-11: engineer opus, reviewer opus, clean at 22c5e3f after 4 review rounds (hidden flags, forged clone pins and gaps in the monitor tab's confirmation; 1781 pass, 7 skipped).
- cost-12: engineer opus, reviewer sonnet, clean after its fixes (4 blocking and 5 minor, fixed in aed5d6b; 1846 pass, 7 skipped).
- cost-14: starting at `routine` (Haiku 5.5) was right 6 of 6 at about $0.02 a job, against 4 of 4 for `normal` (Opus 5.6) at about $0.54. Nothing climbed. Recommendation: keep the defaults. A temp's history row could miss its last call (about $0.04 on Opus, 2 of 4 rows): killed after `done` and read at once. Fixed in cost-14's review round, except on Windows and for the other ways a temp is ended.
- cost-14: engineer sonnet, reviewer sonnet, clean after 1 review round (3 notes fixed, among them a temp's last figures being lost when it is killed after `done`).
- cost-15: engineer sonnet, covered by the overall review. $0.930 spent. The Linux live check is open.
- cost-13: engineer sonnet, reviewer sonnet, clean after 2 review rounds (an effort change rewrote the saved model; the demo driver's signal handler skipped a script's own cleanup).
- Overall review: reviewer opus, clean after 1 round of fixes (8 findings, all fixed). Three small follow-ups are in cost-15's review table.
