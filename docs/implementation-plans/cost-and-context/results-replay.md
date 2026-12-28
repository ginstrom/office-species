# Replay: temps with and without `md-run` (cost-06, A8)

Run on 26 December 2026 with real engines, by `test/agent-cost-comparison.manual.cjs`. The app was built from `500a3fa`.

**In short:** this replay shows no saving from `md-run`. On the noisy failure the two arms cost about the same, on the hanging suite `md-run` cost more, and on Codex the temps couldn't find the command by its name. Every temp reported the right result. There is one attempt for each cell, so none of the differences below is established.

| | |
|---|---|
| Claude Code | 2.1.358, `claude-opus-5-6`, effort medium (what a temp with no level gets) |
| Codex | codex-cli 0.180.0, `gpt-6.3-astra`, effort medium |
| Cost of this step | $4.71 at list price: $4.56 for the 10 attempts below and the explanation, $0.15 counted for three temps that never got their prompt |
| Price source | Claude Code's own figure. Codex at list price, ignoring the account's service tier |

## What is missing

The plan asked for three rounds on Claude Code and one on Codex. A Claude temp cost about $0.50, so 24 temps would have cost about $12, and two Claude rounds didn't fit in $5 either.

- Claude Code rounds 2 and 3: not run.
- Codex, passing suite without `md-run`: not run.
- Codex, hanging suite, both arms: not run. So the hand-off was not measured on Codex.

## Results

Calls and tokens are the temp's row in the history. Input is split into new, cache write and cache read. With one attempt, the median is that attempt.

### Passing suite

| Engine | Arm | Calls | New | Cache write | Cache read | Input, all | Output | Cost | Time | Right result |
|---|---|---|---|---|---|---|---|---|---|---|
| Claude Code | `md-run` | 6 | 4,117 | 49,823 | 155,047 | 208,987 | 1,412 | $0.454 | 161 s ¹ | yes |
| Claude Code | without | 8 | 4,957 | 47,371 | 229,368 | 281,696 | 1,803 | $0.448 | 85 s | yes |
| Codex | `md-run` | 12 | 24,662 | 0 | 330,019 | 354,681 | 887 | $0.365 | 69 s | yes |
| Codex | without | not run | | | | | | | | |

### 20,000 lines with a failure near the top

| Engine | Arm | Calls | New | Cache write | Cache read | Input, all | Output | Cost | Time | Named the failing test |
|---|---|---|---|---|---|---|---|---|---|---|
| Claude Code | `md-run` | 8 | 5,039 | 50,572 | 306,027 | 361,638 | 2,153 | $0.500 | 95 s | yes |
| Claude Code | without | 8 | 4,121 | 52,844 | 300,419 | 357,384 | 2,765 | $0.531 | 169 s | yes |
| Codex | `md-run` | 11 | 20,946 | 0 | 292,609 | 313,555 | 887 | $0.320 | 138 s | yes |
| Codex | without | 11 | 24,824 | 0 | 296,545 | 321,369 | 748 | $0.347 | 67 s | yes |

### A test that hangs for two minutes

| Engine | Arm | Calls | New | Cache write | Cache read | Input, all | Output | Cost | Time | Named the hanging test |
|---|---|---|---|---|---|---|---|---|---|---|
| Claude Code | `md-run` | 14 | 6,048 | 51,104 | 532,932 | 590,084 | 3,171 | $0.557 | 206 s | yes |
| Claude Code | without | 10 | 5,246 | 49,608 | 308,639 | 363,493 | 2,611 | $0.490 | 201 s | yes |
| Codex | both | not run | | | | | | | | |

¹ This temp waited while the harness was being fixed during its run. Its time says nothing.

## What the temps did

- **Without `md-run`, Claude Code didn't read the noise either.** On the noisy suite it sent the output to a file, then searched it and read the end. So there was little left for `md-run` to save.
- **The hand-off worked on Claude Code, and cost more here.** The temp got exit 75 after 90 s and was woken by the app's message with the result. It made 4 more calls than the other arm. Without `md-run`, the temp raised its own shell timeout to 240 s and waited, which cost nothing.
- **Codex temps got `zsh:1: command not found: md-run`.** Both listed the hive's folders, found the script and ran it by path. Those calls are in the `md-run` figures. The cause isn't established: a plain `zsh -lc` keeps the folder the app adds to `PATH`, so Codex's own shell setup is the likely place.
- **Command output was a small part of the cost.** A Claude temp's first cache write was about 50,000 tokens, about $0.38 of its $0.45 to $0.56. Every temp also read the protocol, its memory and the capabilities skill before the job.

## The second agent

A second Claude temp was told the run number and asked to explain the noisy failure. Its transcript shows `md-run show 1` and `md-run show 1 --failure`, and no run of the suite. It also read parts of the run's `output.log` directly. It named the test, the line and the cause. It used 10 calls, 5,253 new, 53,040 cache write and 381,557 cache read tokens, and cost $0.547. There was no arm without `md-run` to compare it with, and Codex wasn't asked.

## Reading the figures

- **One attempt each.** Two temps with the same job differ by a couple of calls on their own. Three attempts would still not separate a 10% difference.
- **Calls** include requests Claude Code makes for itself, such as a title on Haiku 5.5 (about 4,100 new input tokens, under $0.001). Its transcript has no message for these, so it shows 3 to 6 turns where the row has 6 to 14 calls.
- **To check a row against its transcript,** use the session's last `cost-state` line, which counts both models. Two rows match it exactly. In the others the row is a little higher, most likely from a request that came after that line was written. The three Codex rows match their last `token_count` line.
- **Cache:** the arms ran one after the other, with `md-run` first. Both can read what Claude Code shares between sessions.

## Setup, and where it differs from a real office

- Each case had a new office, data folder and repository under the temporary folder. The home folder and logins were the real ones.
- No orchestrator ran. The registry named one that never starts, because the app wakes idle agents only in an office that has one.
- The fixture's project settings left out the user's `CLAUDE.md`, which teaches another test wrapper, and turned off Claude Code's buddy animation. The user's other settings, skills and Codex configuration applied to both arms.
- Meaning search (MemPalace) was off.
- The script answered each engine's trust prompt for the new repository.
- Each temp had a cap of 1.5 million tokens. None came near it.

## Found on the way, outside this step

1. **`md-run` isn't on a Codex temp's `PATH`** (macOS, above). Agents are told to use a command their shell can't find. Fixed after the replay: a new Codex agent's commands run in its app-server daemon, which was started with the app's own `PATH` in place of the agent's. The figures above are from before the fix.
2. **A temp in a repository Claude Code hasn't seen stops at "Trust this repository?".** The app trusts the worktree path in advance, and Claude Code 2.1.358 asks about the repository root.
3. **With Claude Code's December buddy animation on, a terminal never looks idle,** so the wake that waits for quiet doesn't fire. With no window open and the trust prompt in the way, the first temp was never woken.
4. **An office with no orchestrator never wakes a temp** from the main process (`runWorkerWakeBeat` returns when there is no `godId`).
