# Cost and context: implementation plan

Builds `md-run` ([#13](https://github.com/ginstrom/office-species/issues/13)) and levels for temps ([#14](https://github.com/ginstrom/office-species/issues/14)) for 0.1.0.

- **Design:** [cost-and-context.md](../../designs/cost-and-context.md), at `176002b`, on source `5e15e1a`. The user approved it on 26 December 2026 with the recommendations for Q1 to Q6, including up to $10 at list price for the paid comparisons.
- **Shared rules:** [constraints.md](constraints.md)
- **Running record:** [log.md](log.md) holds spending, measurements and run histories.

**For implementers:** update only your step's status here. Put evidence, deviations and blockers in the task file's execution record, and anything the whole plan accumulates in `log.md`. Commits carry the step ID, so `git log --grep "cost-"` finds them.

## Steps

Tier is the suggested model for the engineer, then the reviewer.

| ID | Step | Outcome | Depends on | Tier | Status |
|---|---|---|---|---|---|
| cost-01 | [Sandbox spike](01-sandbox-spike.md) | We know where a handed-off run survives, and how long Codex's shell waits | none | sonnet / sonnet | done |
| cost-02 | [`md-run` runner](02-md-run-runner.md) | Runs a command, keeps the log, prints a safe receipt. Any format | cost-01 | sonnet / sonnet | done |
| cost-03 | [`node --test` failures](03-node-test-parser.md) | Failing test IDs, and `show --failure` | cost-02 | sonnet / sonnet | done |
| cost-04 | [Hand off and wake once](04-hand-off-and-wake.md) | Every agent has `md-run`. A long run ends in exactly one message | cost-01, cost-03 | opus / sonnet | done |
| cost-05 | [Retention and instructions](05-retention-and-instructions.md) | Old logs go. Agents are told to use `md-run` | cost-04 | sonnet / overall review | done |
| cost-06 | [Replay (paid)](06-replay.md) | Calls and input tokens, with and without `md-run` | cost-05, cost-09 | sonnet / sonnet | done |
| cost-07 | [Level rules](07-level-rules.md) | Pure rules for choosing a level and the next attempt | none | sonnet / sonnet | done |
| cost-08 | [Live model lists](08-engine-catalog.md) | Models and efforts from the installed engines | cost-07 | sonnet / sonnet | done |
| cost-09 | [Attempt records and cost](09-attempt-records.md) | Actual model, effort, tokens, calls and cost for each temp | cost-07, `fix-model-prices` merged | sonnet / sonnet | done |
| cost-10 | [Start a temp at its level](10-start-at-level.md) | Requests resolve to flags and a saved reason | cost-05, cost-07, cost-08, cost-09 | sonnet / sonnet | done |
| cost-11 | [Ask first, and limits](11-ask-and-limits.md) | Nothing above the allowed level starts without a person's answer | cost-10 | opus / opus | done |
| cost-12 | [Escalation](12-escalation.md) | A stuck temp climbs once per level, with its evidence | cost-11 | opus / sonnet | done |
| cost-13 | [Screens](13-screens.md) | Settings table, level on each temp, Finished list, 11 languages | cost-12 | sonnet / sonnet | done |
| cost-14 | [Comparison (paid)](14-comparison.md) | "All normal" against levels, on whole jobs | cost-06, cost-12 | sonnet / sonnet | done |
| cost-15 | [Live check and release notes](15-live-check-and-docs.md) | Both engines checked for real, docs and release checklist done | cost-13, cost-14 | sonnet / overall review | done |

## Order

1. cost-01 comes first: it decides one branch of `md-run`. cost-07 may run beside it, since they share no files.
2. cost-02, 03, 04, 05 in order. cost-08 and cost-09 may run beside cost-02 and cost-03, in their own worktrees. Merge both before cost-04 starts, or leave them until after cost-05, because they change `index.ts` too. Between those two, cost-08's edits there are small, so the second one to finish merges the first.
3. cost-06 after cost-05 and cost-09.
4. cost-10, 11, 12, 13 in order. They all change `src/main/index.ts` or the locale files, so don't run two at once.
5. cost-14 may run beside cost-13. cost-15 is last.

**Checkpoints**

- After cost-05: #13 works from end to end without a model. Run the full checks in `C-CHECKS`.
- After cost-12: #14 works from end to end without a model or the new screens. Run the full checks.

**Other branches**

- `fix-model-prices` is changing `src/main/pricing.ts` and `src/shared/modelCatalog.json`. This plan doesn't repeat that work. cost-09 adds to `pricing.ts`, so it starts from a branch that already has the fix. cost-08 reads the catalog but doesn't edit it, and its tests must not depend on which models it lists.
- Phone support (#16) should answer questions through `answerHumanQuestions` (contract K7). If its branch lands first, cost-11 routes its answer path through that function.

## Contracts between steps

Task files copy the ones they need. If one has to change, change it here and in each file named.

**K1. Spike results.** cost-01 writes `spike-results.md` in this folder: one row for each of `darwin/claude`, `darwin/codex`, `linux/claude`, `linux/codex`, with `survives`, `killed` or `unknown`, and a value for `codexWaitMs`. `unknown` is treated as `killed`. *Used by 02, 04, 05, 15.*

**K2. Run store.** `$HIVE_ROOT/runs/<workspace>/<n>/`, folders 0700 and files 0600. *Made by 02, used by 03, 04, 05, 06, 12.*

| File | Written by | Meaning |
|---|---|---|
| `run.json` | supervisor, by rename | `RunRecord` |
| `output.log` | supervisor | raw output, both streams |
| `beat` | supervisor, every 10 s | its modified time shows the supervisor is alive |
| `cancel` | front process or app | stop the command |
| `handed` | front process, after the app accepts the watch | the app reports this run, and the front process doesn't |

`<workspace>/last` holds the highest number used there, so a number is never used again after its run is pruned.

`<workspace>` is the folder's name, a dash, and 6 hex digits of a SHA-256 of the real path of the git common directory. Outside git, it uses the folder's own real path. The name part keeps only `A-Za-z0-9._-`.

**K3. `src/shared/runReceipt.ts`.** *Made by 02, used by 03, 04, 05.*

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
  failures?: { id: string; at?: string; detail: string; line: number; detailLine?: number }[];
}
export type RunOutcome = RunRecord['state'] | 'lost';
export const RUN_LIMITS: {
  receiptBytes: 4096; failures: 30; detailed: 3; detailLines: 12; tailLines: 20;
  showLines: 200; showBytes: 16384; beatMs: 10_000; killGraceMs: 10_000;
  lostMs: 60_000; lostRecheckMs: 30_000; defaultTimeoutMs: 1_800_000; maxTimeoutMs: 14_400_000;
};
export function isRunRecord(v: unknown): v is RunRecord;
export function receiptText(rec: RunRecord, o: { logPath: string; tail?: string[]; outcome?: RunOutcome }): string;
export function tailOf(text: string, partial?: boolean): string[];   // the redacted last lines, for `tail`
```

**K4. Hand-off.** *Made by 04, used by 05, 06, 12.*

- Environment set by the app for every agent: `MD_RUN_WAIT_MS`. 90000 for Claude Code, `codexWaitMs` from K1 for Codex, 60000 for the rest.
- `POST /runs/watch` with `{ "workspace": string, "n": number }`. The owner comes from the broker token. 200 `{ "watching": true }` means accepted. Any other status, or no answer, means keep waiting. A run that already ended gets 409 with code `finished`.
- `md-run` exits 75 only after a 200 and after it has written `handed`.
- The message is from `system`, `act: "inform"`, with conversation `run-<workspace>-<n>`.
- `RunWatcher.hasOpen(agentId): boolean` in `src/main/runWatch.ts`: does this agent have a run being watched?
- `MD_RUN_OFF=1`, in development builds only, leaves out the `md-run` launcher and every line that teaches it. The replay uses it.

**K5. `src/shared/levels.ts`.** *Made by 07, used by 08 to 14.*

```ts
export type Level = 'routine' | 'normal' | 'hard';
export type LevelEngine = 'claude' | 'codex';
export interface LevelChoice { model?: string; effort?: string }   // absent: the engine's own
export interface LevelsConfig {
  allowed: Level;                                                  // default 'normal'
  claude?: Partial<Record<Level, LevelChoice>>;
  codex?: Partial<Record<Level, LevelChoice>>;
}
export interface LevelRequest { level?: Level; why?: string; effort?: string; retryOf?: string; because?: string }

export interface EngineModelInfo { id: string; resolved?: string; label: string; efforts: string[]; defaultEffort?: string; isDefault?: boolean; overflow?: boolean }
export interface CatalogAnswer { engine: LevelEngine; source: 'engine' | 'app'; models: EngineModelInfo[]; readAt: number }

export type LevelReason = 'no-levels' | 'pinned' | 'override' | 'level' | 'default';
export type LevelNote = 'unlisted' | 'effort-lowered' | 'level-model-gone' | 'no-effort-flag';
export interface ResolveInput {
  engine: string;                                                  // an AgentProvider
  request: LevelRequest & { model?: string };
  line: { model?: string; effort?: string; opaque?: boolean };     // read from the request's own `command`
  pinned?: { model: string; effort?: string; from: 'clone' | 'default-command' };
  config: LevelsConfig;
  normalModel?: string;                                            // what a temp with no level gets today
  catalog: CatalogAnswer | null;
  effortFlag?: boolean;                                            // the engine's help lists --effort. Absent: not read
}
export interface ResolvedLevel {
  verdict: 'start' | 'ask';
  reason: LevelReason; notes: LevelNote[];
  level?: Level; model?: string; effort?: string;                  // what to pass. Absent: the engine's own
  climbs: boolean;
}
export function normalizeLevels(v: unknown): LevelsConfig;
export function choiceFor(engine: LevelEngine, level: Level, config: LevelsConfig, normalModel?: string): LevelChoice;
export function resolveLevel(i: ResolveInput): ResolvedLevel;
export function nextAttempt(o: { engine: LevelEngine; used: Level[]; config: LevelsConfig; normalModel?: string }): Level | null;
export function readModelLine(tokens: readonly string[], engine: LevelEngine): ResolveInput['line'];
```

K5 note: interactive `codex` rejects `--effort`, so Codex effort is passed as `-c model_reasoning_effort=<level>`. `effortFlag` is about Claude Code's `--effort` only, and `resolveLevel` ignores it for Codex. `engineCatalog.effortFlag` returns `undefined` when the help wasn't read, and an effort already written on a line then stays.

**K6. Catalog and records.** *Catalog made by 08, used by 10 to 13. Records made by 09, used by 06 and 10 to 14.*

```ts
// src/main/engineCatalog.ts
export function createEngineCatalog(deps: EngineCatalogDeps): {
  read(engine: LevelEngine, o?: { fresh?: boolean }): Promise<CatalogAnswer>;   // never throws
};
// IPC `engines:catalog` with { fresh?: boolean } answers both engines: CatalogAnswer[]
// src/main/pricing.ts, added to
export function knownPrice(model: string | null | undefined): ModelPrice | null;
// src/shared/workerHistory.ts: added to WorkerHistoryEntry, all optional
export interface AttemptUsage {
  modelUsed?: string; effortUsed?: string;        // from the engine, not the request
  calls?: number;
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  usd?: number; usdFrom?: 'engine' | 'list-price'; // both absent: price unknown
}
export interface AttemptPlace { level?: Level; why?: string; chain?: string; attempt?: number; stuck?: boolean }
export function chainCost(rows: ReadonlyArray<Pick<AttemptUsage, 'usd'>>): { usd: number; unknown: number };
```

**K7. Asking.** *Made by 11, used by 12, 13 and phone support.*

```ts
// src/main/humanAnswers.ts: the only door for a person's answer
export function answerHumanQuestions(items: ReadonlyArray<{ taskId: string; ref: HumanQARef; change: HumanQAChange }>): Array<{ taskId: string; ok: boolean; error?: 'gone' | 'invalid' }>;
```

Phone support added `answerAsPerson` beside it. It calls `answerHumanQuestions` for one question and then sends the agent the notice about the answer, for the phone and the window alike.

`src/main/levelGate.ts` owns `userData/levels.json`: `{ v: 1, asking: PendingAsk[], chains: LevelChain[] }`. cost-11 writes `asking`, and `held` for the requests whose asker was told of a limit. cost-12 writes `chains`, and `LevelChain` is in `src/shared/levelChain.ts`.

A question about the next attempt at a job has two choices, "Use it for this job" and "Don't start it". It has no "instead", since the allowed level has had its attempt. Read the choices from the question, and don't expect three.

An answer to one of the app's own questions counts only with `ref.askedAt`, `ref.q` and `ref.labels` as shown, and `change.chosen` with one position. Anything else is `gone` or `invalid`, and words alone approve nothing.

`src/main/agentLaunches.ts` owns `userData/agent-launches.json`: what a person set each lasting agent to run on. Only `agentSetLaunch` writes it, and only from a person's own hire or engine change. Never fill it from `roster.json`.

**K8. Stuck.** *Made by 12, used by 13 and 14.* `HiveMessage` gains `stuck?: true` and `runs?: number[]`. Attempt IDs are `<id>`, `<id>-a2`, `<id>-a3`, and `chain` in the history is `<id>`. Only temps whose choice climbs have `chain` and `attempt`; any temp's row can have `stuck`. A request `{"retryOf": "<id>", "because": "..."}` sends a finished job up a level. `setQuietDone((msg, toGod) => boolean | string)` is asked about every `done`: `true` makes it a note, and a string is a note with that subject.

## Requirements

| Design | Accepted when | Steps |
|---|---|---|
| R1 | A1, A2 | 02, 03 |
| R2 | A2 | 02, 03 |
| R3 | A3, A4, A5 | 01, 02 (A4's process half), 04 |
| R4 | A6, A7 | 02, 04 (messages, hive git), 05 (pruning) |
| R5 | A8 | 06 |
| R6 | A9 | 07, 10, 13 |
| R7 | A9, A10 | 07, 08, 10, 13 |
| R8 | A11, A12 | 07, 10, 11, 12 |
| R9 | A13 | 07, 12 |
| R10 | A14 | 09, 13 |
| R11 | A15 | 14 |
| Constraints: no dotfiles or Python, ordinary work survives a failure, no extra access | | all, through `C-OWN`, `C-FALLBACK` and `C-SANDBOX` |
| Section 7, live check | | 15 |

## Done when

- Every row in the design's section 7 has evidence in a task file, cited by run ID.
- The full checks in `C-CHECKS` pass on macOS and in CI on Linux.
- `log.md` shows no more than $10 at list price across every paid run.
- Both comparisons are published with their numbers, even if they're unfavourable.
- The release notes say where a handed-off run doesn't work.

## Decisions and open points

| | Point | What this plan does |
|---|---|---|
| D1 | The $10 was approved for the two comparisons. cost-01 and cost-15 also need a few live model turns | Counts all of them against the same $10: $1 for cost-01, $5 for cost-06, $3 for cost-14, $1 for cost-15 |
| D2 | No signed-in engine is available on Linux here, and the plan doesn't copy anyone's login into a container | cost-01 tests the sandboxes themselves, which needs no login. **The live check on Linux in cost-15 needs a person** with a signed-in Linux machine |
| D3 | A new install's `defaultModel` is `opus`, so `normal` on Claude is already Opus, and `hard` differs only in effort | Follows the approved design. cost-14's numbers will show whether `hard` earns its question |
| D4 | The design has the app and `md-run` never both report, but a lost reply to `POST /runs/watch` could make both do it | Adds the `handed` file (K2). It also lets the supervisor stop a command whose front process was interrupted |
| D5 | A temp is stopped within 1.5 s of `done`, but Claude Code sends usage every 2 to 5 s | cost-09 waits up to 10 s for the last figures before stopping it, so a slot frees slightly later |
| D6 | If two levels resolve to the same model and effort, climbing repeats the same attempt | `nextAttempt` skips it. This is also what makes "set every row to the engine's default" give the old behavior |
| D7 | "Done when" asks for the full checks in CI on Linux. Nothing here has been pushed, so CI hasn't run | **Open.** Read the result after the push, before the merge |

Nothing blocks cost-01.
