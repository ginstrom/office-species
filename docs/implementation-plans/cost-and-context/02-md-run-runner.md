# cost-02: Run a command and print a receipt

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 4.1 and 5.1 · Tier: sonnet engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** `md-run` as a script that works by itself, for any output format. It isn't installed for agents yet and it always waits for the command to end.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-OWN`, `C-SANDBOX`, `C-UNTRUSTED`, `C-MODULES`, `C-GIT`. Also `spike-results.md` from cost-01.

## Requirements

- R1: record the real exit status, the elapsed time and a reference to the full log.
- R2: fetch a range of lines or matching lines.
- R4: redact everything that's printed. An unknown format still reports its exit status and lets the log be read.
- Acceptance: A1, the process half of A4, `md-run`'s half of A6, the unknown-format half of A7.

```
md-run [--timeout 30m] [--label "unit tests"] -- npm run test:focused
md-run show 12 [--lines 200-260 | --grep "ECONN"]
md-run list
```

| Outcome | How it's decided | Exit code |
|---|---|---|
| passed, failed | the command's exit status, never the text | the command's |
| timed out | `--timeout` passed. Default 30 minutes, maximum 4 hours | 124 |
| stopped | `cancel` appeared, or the command was killed by a signal | 128 + signal |

A receipt for a format it doesn't know:

```
run 12: FAILED, exit 1, 41 s, 20,113 lines
npm run test:focused
Last 20 lines:
  ...
Full log: <hive>/runs/office-species-3f9a1c/12/output.log
More: md-run show 12 --lines 1-200
```

## From cost-01

A detached child survives the command on `darwin/claude` and `darwin/codex`, inside the sandbox. It dies with the command on `linux/claude` and `linux/codex`, so there the command must finish while the front process waits. Details: `spike-results.md`.

## Interfaces

**Produces**

`resources/md-run.cjs` (new): plain Node, no packages. It has both the front process and the supervisor.

`src/shared/runReceipt.ts` (new), contract K3:

```ts
export interface RunRecord {
  v: 1; n: number; workspace: string; cwd: string;
  command: string;            // redacted
  agent?: string;             // whose shell it ran in
  label?: string;
  commit?: string; dirty?: boolean;
  startedAt: number; endedAt?: number; timeoutMs: number;
  state: 'running' | 'passed' | 'failed' | 'timed-out' | 'stopped';
  exitCode?: number; signal?: string;
  lines?: number; bytes?: number;
  format?: 'node-test';       // absent: unknown
  totals?: { tests: number; failed: number };
  failures?: { id: string; at?: string; detail: string; line: number }[];
}
export type RunOutcome = RunRecord['state'] | 'lost';
export const RUN_LIMITS: {
  receiptBytes: 4096; failures: 30; detailed: 3; detailLines: 12; tailLines: 20;
  showLines: 200; showBytes: 16384; beatMs: 10_000; killGraceMs: 10_000;
  lostMs: 60_000; lostRecheckMs: 30_000; defaultTimeoutMs: 1_800_000; maxTimeoutMs: 14_400_000;
};
export function isRunRecord(v: unknown): v is RunRecord;
export function receiptText(rec: RunRecord, o: { logPath: string; tail?: string[]; outcome?: RunOutcome }): string;
```

The run store, contract K2: `$HIVE_ROOT/runs/<workspace>/<n>/`, folders 0700 and files 0600.

| File | Written by | Meaning |
|---|---|---|
| `run.json` | supervisor, by rename | `RunRecord` |
| `output.log` | supervisor | raw output, both streams |
| `beat` | supervisor, every 10 s | its modified time shows the supervisor is alive |
| `cancel` | front process or app | stop the command |
| `handed` | front process, after the app accepts the watch | the app reports this run, and the front process doesn't |

`<workspace>/last` holds the highest number used there, so a number is never used again after its run is pruned.

`<workspace>` is the folder's name, a dash, and 6 hex digits of a SHA-256 of the real path of the git common directory. Outside git, it uses the folder's own real path. The name part keeps only `A-Za-z0-9._-`.

**Uses:** `HIVE_ROOT`, which every agent has. The rules in `src/shared/redactSecrets.ts` (`redactSecrets(text: unknown): string`). `resources/md-secret.cjs` is the pattern for a bundled script.

## Guidance

- **One path for short and long runs.** The front process always starts a detached supervisor and waits for `run.json` to reach a final state. The supervisor starts the command in its own process group, with no stdin.
- **Environment.** Remove `ELECTRON_RUN_AS_NODE` from the command's environment, because `md-run`'s launcher will add it. The supervisor itself still needs it.
- **Claiming a number.** Start one above `last` or the highest folder, whichever is higher. Create the folder, and if it exists, try the next number. Two runs at once must not share one. A message to an agent is identified by its run number, so an old number must not come back.
- **Ending the command.** SIGTERM to the group, 10 seconds, then SIGKILL to the group. Check that the group is gone, not only the first process.
- **An interrupted front process.** If the front process disappears and there's no `handed` file, nobody will read the result, so the supervisor stops the command. The outcome is `stopped`. When the front process gets SIGINT or SIGTERM, it writes `cancel` and leaves.
- **A supervisor that dies.** If `beat` is over 60 seconds old and stays so for another 30, the front process says the run was lost and exits 1. It must not wait for ever.
- **The log.** Stream it to disk. Don't hold 20,000 lines in memory, and don't load a whole log to print its tail.
- **Outside an agent.** Without `HIVE_ROOT`, print one line saying it needs an agent started by the app, and exit 2. An unreadable option or a missing `--` also exits 2, before any run is made.
- **The command itself.** Keep the arguments as given and run them without a shell. An agent that wants a pipe writes `-- sh -c '...'`. A command that can't be found is `failed` with exit 127.
- **`commit` and `dirty`** come from git when it answers within 2 seconds, else they're absent.
- **`show` and `list`** work in the current workspace. `show` prints at most 200 lines or 16 KB and says how to get the next part. `list` prints the newest 20, one line each. `--grep` takes a regular expression, prints line numbers, and must not hang on a slow pattern or a very long line.
- **Redaction** covers the receipt, `show`, `list`, `label` and `command`. The raw log isn't redacted. Redact before cutting, so half a key can't slip through. A key split over two lines of a `show` range is one case to test.
- **Keeping the two copies equal.** The script can't import TypeScript, so it has its own copy of the redaction rules, the limits and the receipt text. Test both against the same inputs, loading the real TypeScript with `test/load-ts.cjs`. Don't copy the approach in `test/voice-messages.test.cjs`: it only tests its own copy, which has already fallen behind the source.
- **Windows.** The app isn't released there. Keep the script from crashing, and end processes with `taskkill /T`, but don't test it.

**Not in this step:** test IDs and `--failure` (cost-03), hand-off, installing it, telling agents (cost-04 and 05).

## Verification

New `test/md-run.test.cjs`, with small scripts as commands:

- **A1:** a passing command gives exit 0, a receipt under 1 KB and a complete log.
- 20,000 lines and exit 1: the receipt stays under 4 KB, the exit code is 1, and `show --lines` and `--grep` give the right lines.
- **A4, process half:** a command that ignores SIGTERM and has a child that does too, with a short timeout. Exit 124, both processes gone.
- **A6, `md-run`'s half:** a fake key and a bearer token in the output, the command and the label are absent from the receipt, `show`, `list` and `run.json`. They're present in `output.log`, which is mode 0600.
- **A7, format half:** an unknown format gives the exit status, time, line count and last 20 lines.
- Killed by a signal, `cancel` written, front process killed, supervisor killed, two runs at once, two worktrees of one repository sharing a workspace, a folder outside git, `ELECTRON_RUN_AS_NODE` absent from the command's environment.
- The script and the TypeScript give the same receipt and the same redaction for a shared table of inputs.

Shorten waits with environment variables that only the tests set, and name them so that's obvious.

## Done when

- [x] The tests above pass, with types and all tests (`C-CHECKS`)
- [x] No process or temporary folder is left after the tests
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline, all tests and types on `5b4ba8d` | 45, 48 | 1380 pass, 0 fail, 7 skipped; types pass |
| `test/md-run.test.cjs` | 92 | 40 pass |
| Types | 94 | pass |
| All tests | 96 | 1420 pass, 0 fail, 7 skipped |
| No process or new temporary folder left after run 96 | 96 | `pgrep` empty, folder count unchanged |
| Round 1: new tests before the fixes | 157, 162 | 8 fail, as expected |
| Round 1: the rule equality test with a rule added to the app only | 161 | fails, as expected |
| Round 1: `test/md-run.test.cjs` | 163 | 49 pass |
| Round 1: types | 167 | pass |
| Round 1: all tests, nothing left behind | 173 | 1429 pass, 0 fail, 7 skipped |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | F1 to F6, and MemPalace not covered by a later step | All. cost-05 already had a bullet for MemPalace: now a requirement and a test too | none |

Deviations:

- A passing run's receipt is held to 1 KB (a private constant), so A1 holds with long output lines. Others have 4 KB.
- `tailOf` is a new export of K3, so the app redacts a tail the way the script does.
- The supervisor writes by rename and only while its folder is where it was. A swap between that check and the write is still possible.
- An unbroken word over 4096 characters is cut before redaction. The key=value rule took 42 s on a 64 KB one.
- `show` looks at the first 64 KB of each line and prints at most 2000 characters of it.
- `--grep` may be combined with `--lines`, which is how its "More:" line continues. `--lines` also takes `200-`.
- `--timeout` takes `s`, `m` or `h`. Over 4 h is refused with exit 2, not lowered.
- For worktrees to share a workspace, its name comes from the repository's folder, not the folder the run started in.
- The first runner tests (run 59) were written with their code and weren't seen failing.

Hand-off: notes are in the task files of cost-03 and cost-04. `md-run` isn't installed or bundled yet. Not run under Windows.
