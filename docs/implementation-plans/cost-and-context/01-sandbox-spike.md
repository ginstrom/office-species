# cost-01: Does a handed-off run survive the sandbox?

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 5.1 and 8 · Tier: sonnet engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** find out where a detached process outlives the command that started it, and how long Codex's shell waits before it gives control back. No product code.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-SANDBOX`, `C-BUDGET`, `C-GIT`.

## Context

`md-run` will always start a detached supervisor, which runs the command. If the command takes long, `md-run` exits and the supervisor carries on. This only works if the engine's sandbox lets the supervisor live after the shell command ends. Linux sandboxes can end every process when the command ends.

Already checked by the designer: under `codex sandbox` with workspace-write on macOS, a detached child outlived the command and stayed inside the sandbox.

What depends on the answer:

- Where it doesn't survive, `md-run` waits in the foreground until the command ends.
- `MD_RUN_WAIT_MS` for Codex. The design guesses 8 seconds.

## Prerequisites

- Claude Code 2.1.358 and Codex 0.180.0 are installed and signed in on this Mac.
- Podman is installed (`/opt/homebrew/bin/podman`). Its machine was stopped when the plan was written. Start it if you need it, and stop it again if you started it.
- There's no signed-in engine on Linux. Don't copy a login into a container.

## Work

Write a small probe script outside the repository. It starts a detached child (`detached: true`, `stdio: 'ignore'`, `unref()`), prints its process ID and exits. The child writes the time to a file every second for 60 seconds, then tries to write a file outside the allowed folders and records whether that was refused.

Answer these:

1. **macOS, Claude Code.** Run the probe as a Bash command inside a session whose settings have the same `sandbox` block that `hookSettings` in `src/main/hive.ts` writes. Does the child run for the full 60 seconds, and is the write outside refused?
2. **macOS, Codex.** Repeat the designer's check with `codex sandbox`, then in a live session.
3. **Linux, Codex.** In a Linux container, run the probe under `codex sandbox`. This needs no login.
4. **Linux, Claude Code.** In the same container, use the sandbox that Claude Code uses on Linux (bubblewrap, through Anthropic's published sandbox runtime package). Confirm from the installed Claude Code or its documentation that it's the same mechanism and options, and say so if you can't.
5. **Loopback.** In each case, can the child and the front process still call a server on `127.0.0.1` on the host side, as `md-limits` does? The script in `src/shared/mdLimitsScript.ts` shows the proxy case on Linux.
6. **Codex's shell wait.** In a live session, ask Codex to run a script that prints a line and then sleeps for 40 seconds. From the session file, measure how long passed before the model got control back, whether it can ask for a longer wait, and whether it does so by itself. Try it three times.

Container sandboxes may fail for reasons that have nothing to do with the question, such as no user namespaces. Record what you had to allow. If you can't tell a container problem from a real answer, the answer is `unknown`.

Keep live sessions to the smallest prompt that works. This step's share is $1.

## Output

`spike-results.md` in this folder, with this table and the evidence under it:

| Platform and engine | Result (`survives`, `killed`, `unknown`) | Stays in the sandbox? | Loopback works? | How it was tested |
|---|---|---|---|---|
| `darwin/claude` | | | | |
| `darwin/codex` | | | | |
| `linux/claude` | | | | |
| `linux/codex` | | | | |

Then one line: `codexWaitMs: <number>`, set about 2 seconds under the shortest wait you measured, and the measurements.

`unknown` is treated as `killed` by later steps. Put the probe script in the same file, so cost-15 can run it on a real Linux machine.

## Verification

- Each result has the file of timestamps, or the lack of one, to show for it.
- Each `survives` was seen after the parent shell command had ended, and after the engine's turn had ended in the live cases.
- The reviewer reruns at least the `codex sandbox` case on macOS and one Linux case.

## Done when

- [ ] `spike-results.md` has all four rows and `codexWaitMs`
- [ ] Spending is in `log.md`
- [ ] No probe, container or session is left running
- [ ] Status updated in the index

If a child survives but leaves the sandbox, stop and report it. The hand-off would then give a command more access than the agent has, and the design forbids that.

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| `darwin/claude`: live `claude -p` with the app's sandbox block | not a runlog check | child ran 60 s after the turn ended; outside write refused |
| `darwin/codex`: `codex sandbox` (network off and on), live `codex exec` | not a runlog check | child ran 60 s; outside write refused; loopback only with network on |
| `linux/codex`: `codex sandbox` in a container, plus an unsandboxed control | not a runlog check | child killed with the command; control ran 60 s |
| `linux/claude`: real Claude Code with a stand-in API, and `srt` | not a runlog check | child killed with the command |
| Codex shell wait: 7 live trials | not a runlog check | 1.22 s shortest (`gpt-6.1-sol`), 10.21 s (`gpt-6.3-astra`); 15 s when an instruction asks |
| `npm run typecheck` | runlog #39 | exit 0 |
| `npm run test:focused` | runlog #40 | 1359 passed, 0 failed, 7 skipped |

Spent $0.73 of $1 at list price (`log.md`). Evidence for every row is in [spike-results.md](spike-results.md).

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |

Deviations:

- `codexWaitMs` is 8000, not 2 s under the shortest measured wait (1.22 s), which would leave no time to finish a run. It relies on cost-05 telling Codex to pass `yield_time_ms` of 10000 or more.
- `linux/claude` was also run with the installed Claude Code against a stand-in API, which needs no login.
- The Linux container needed `--privileged` for Codex's sandbox to start.
- "Live" Codex runs used `codex exec` with `--ignore-user-config`, not the interactive screen the app starts.

Hand-off: notes are in cost-02, 04, 05 and 15.
