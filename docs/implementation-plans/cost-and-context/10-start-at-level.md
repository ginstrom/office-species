# cost-10: Start a temp at its level

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 4.2 and 5.2 · Tier: sonnet engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** a spawn request can name a level. The app turns it into `--model` and `--effort`, and saves the reason.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-FALLBACK`, `C-UNTRUSTED`, `C-MODULES`, `C-GIT`.

## Requirements

- R6 and R7: a level sets model and effort, a job can override them, and the choice and its reason are saved. Acceptance: A9 from a request file to the engine's arguments, and A12's pinned clone.
- A request with no level starts exactly as it does today.
- A request that needs an answer must not start. Until cost-11 adds the question, it's rejected with a reason, through the existing `fail`.

## Dependencies

**From cost-07, K5,** in `src/shared/levels.ts`:

```ts
export interface LevelsConfig {
  allowed: Level;                                                  // default 'normal'
  claude?: Partial<Record<Level, LevelChoice>>;
  codex?: Partial<Record<Level, LevelChoice>>;
}
export interface LevelRequest { level?: Level; why?: string; effort?: string; retryOf?: string; because?: string }
export interface ResolveInput {
  engine: string;                                                  // an AgentProvider
  request: LevelRequest & { model?: string };
  line: { model?: string; effort?: string; opaque?: boolean };     // read from the request's own `command`
  pinned?: { model: string; effort?: string; from: 'clone' | 'default-command' };
  config: LevelsConfig;
  normalModel?: string;                                            // what a temp with no level gets today
  catalog: CatalogAnswer | null;
  effortFlag: boolean;                                             // the engine's help lists --effort
}
export interface ResolvedLevel {
  verdict: 'start' | 'ask';
  reason: LevelReason; notes: LevelNote[];
  level?: Level; model?: string; effort?: string;                  // what to pass. Absent: the engine's own
  climbs: boolean;
}
export function normalizeLevels(v: unknown): LevelsConfig;
export function resolveLevel(i: ResolveInput): ResolvedLevel;
```

and `readModelLine(tokens, engine)`, which fills `line` and finds a pin in the default command.

**From cost-08, K6:** `createEngineCatalog(deps).read(engine, { fresh? }): Promise<CatalogAnswer>`, which never throws, and a way to ask whether the engine's help lists `--effort`.

It is `effortFlag(engine): Promise<boolean>` on the same object, false when not known. `index.ts` already makes one, `engineCatalog`: use it. A first `read` can take 10 s, and after an hour or an upgrade so can the next one. The engine's own choice is marked `isDefault`. Claude Code is asked with the user's settings and provider variables, hooks off, so a `model` there moves the mark. An older model has `overflow`, and `md-models` leaves it out of its words but lists it in `--json`.

Two limits of the catalog, from the cost-08 review:

- A slow re-ask shows the app's list. When the kept answer has expired, or the engine was upgraded, and the new question takes more than 5 s, `md-models` says it couldn't check, although an earlier live list was held. A `read` there can take up to 20 s (version check, then the question). Don't let a spawn wait on it without a limit.
- Codex's `model/list` is read one page deep: `nextCursor` is ignored. It was null with the 9 models of 0.180.0. A model on a later page would look unlisted, so `resolveLevel` would ask about it or call the level's model gone.

**From cost-09, K6:** the history row accepts `AttemptPlace`: `{ level?: Level; why?: string; chain?: string; attempt?: number; stuck?: boolean }`. This step fills `level` and `why`.

**From cost-09:** pass `level` and `why` from the temp's `WorkerRec` to `appendWorkerHistory` in `recordWorkerTeardown`. The history builder keeps them.

**Existing code:** `processSpawnRequest` and the `SpawnRequest` type in `src/main/index.ts`, `cloneEngine` and `buildWorkerLaunch` in `src/main/workerLaunch.ts`, the model order in `src/core/spawnAgent.ts` (around line 525), `HarnessConfig` in `src/main/config.ts` with its copies in `src/preload/index.ts` and `src/renderer/src/store/config.ts`, and `effortFromArgs` in `src/shared/spawnedCard.ts`.

## Guidance

- **Config.** Add `levels?: LevelsConfig`, passed through `normalizeLevels` when it's read and when it's written. Don't add it to the settings that voice can change.
- **`normalModel`** is `subAgentDefaultModel` for Claude, then what `spawnAgent.ts` would add (`defaultModel`, then the role's default). A new install has `defaultModel: 'opus'`. Work it out in one function that both the resolver's input and a test use, so it can't drift. For `normal` with no saved row, pass the flags that are passed today and no others.
- **Order.** Decide the engine and clone as now, then resolve, then build the launch. Resolve before any folder or worktree is made for the temp, so a rejected request leaves nothing behind. A clone of an agent outside git makes its folder early in the current code: move the check ahead of it.
- **Pins.** A clone's saved card may name a model in its `model` field or in its command line. A request that names `command` or `provider` isn't pinned by the clone, as `cloneEngine` already decides. A pin in the default command counts only when that command is the one being used.
- **Flags.** Put the resolved model and effort on the line once. An override in `command` stays where the agent wrote it, except that an effort that was lowered has to be replaced. `buildWorkerLaunch` checks for `--model` only as its own token, so `--model=x` and `-m x` get a second `--model` today. Fix that here.
- **From cost-07.** When `effort` is absent from the result, remove any effort flag or config key left on the line (no lower effort, or no `--effort` in the help). For reason `no-levels`, change nothing. For reason `pinned`, the line's own model and effort must give way to the result. `readModelLine` takes the last of `--model` and `-c model=` as the winner. Codex may prefer `--model` whatever the order, so don't leave both on a Codex line: keep only what the result names.
- **Codex effort** is passed as `-c model_reasoning_effort=<level>`, never `--effort`: interactive `codex` rejects it (`codex --effort high --help` exits 2). `effortFlag` is about Claude Code only, and a missing flag must not disable Codex effort.
- **Where the app's flags go.** Put them right after the program name, before all of the agent's own arguments, and so before any `--`. Appended flags are lost after a trailing `--`, and a line that ends in an option that takes a value (`claude --append-system-prompt`) swallows the appended `--model`. With the app's flags first, a model or effort left on the line wins over them, so remove any that the result replaces.
- **Card and history.** `WorkerRec` gains `level`, `why`, the reason and the notes. `workers:list` sends them for cost-13. `why` is the agent's text: one line, at most 200 characters.
- **`level` that isn't one of the three:** reject the request and say which values are allowed.
- **Speed.** The catalog may take 10 seconds the first time. Don't hold up other requests in the queue or the reaper for it: start asking when the app starts, and use the app's own list if the answer isn't ready within 2 seconds.
- **Catalog missing or app's own:** still start the temp.

Don't tell agents about levels yet. cost-11 does that, once the question works.

## Verification

- `test/worker-launch.test.cjs`: **A9**: flags for each level on each engine, a lowered effort, no `--effort` in the help, an override in the fields and in `command`, and one `--model` for each form.
- `test/temp-levels.test.cjs` (new): request file to arguments and saved row, using the approach in `test/worker-dispatch-failure.test.cjs`. Include **A12's** clone with a model, a damaged `levels` in the config, a level above `allowed` (rejected, no folder left behind), and an engine that has no levels.
- A table of requests with no level, run against the old and new code paths: the arguments are identical. Cover `subAgentDefaultModel` set and unset, a pinned default command, Codex, a clone and auto mode.

## Done when

- [x] The tests above and the full checks in `C-CHECKS` pass
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline: launch, dispatch, levels and catalog tests on `500a3fa` | #435 | 70 pass, 1 fail: the catalog's 1 s timeout test, on a loaded machine. It passed in #462 |
| `test/temp-levels.test.cjs` | #456 | 22 pass |
| `test/worker-launch.test.cjs` (A9) | #453 | 29 pass |
| Types | #458 | passed |
| All tests | #462 | 1645 pass, 0 fail, 7 skipped |
| Build | #470 | passed |
| The app starts | #472 | passed |
| After review round 1: types | #503 | passed |
| After review round 1: all tests | #504 | 1651 pass, 0 fail, 7 skipped |
| After review round 1: build, the app starts | #514, #515 | passed |

No paid model calls. The arguments in the table of no-level requests were also compared once with `workerLaunch.ts` at `500a3fa`: only the `--model=x` case differs (the second `--model` is gone).

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 7 | 6: a `provider` can't turn levels off for a real `claude` or `codex` line; an unread help or list leaves a line's effort as written; a non-text `subAgentDefaultModel` is ignored; restored cards noted in cost-11; `cloneEngine` comment; differences from "as today" listed below | 1: wrapper lines stay as the design says, recorded as an accepted limit |

Deviations:

- `src/main/levelGate.ts` is new in this step and holds the resolving (`resolveTempLevel`). cost-11 adds the questions to it.
- `withChoice` and `modelFlags` are in `src/shared/levels.ts`, so one parser reads and rewrites a command line.
- A clone's pin beats a `model` field in the request (design rule 3). Before, the request's model was used.
- A request with no level that names a model or effort no allowed level covers is now rejected (design rule 4).
- The engine's lists are not waited for when a request gets what it got before levels: no level (or `normal`), no model or effort, no pin and no saved `normal` row.
- `AgentSpawnOptions.engineModel` stops `spawnAgent.ts` adding `defaultModel` to a temp whose level names no model.
- `engineCatalog.appList(engine)` is new, for the 2 s limit. Past it, `--effort` counts as not listed.
- The floor harness moved from the dispatch test to `test/temp-floor.cjs`, which both tests use.

Accepted limit: a wrapper line such as `env claude --model fable` is not a line that runs `claude` itself. With no `provider` it has no levels, so it starts with no question, as the approved design says (rule 2).

Known differences from "as today" for a request with no level, besides the rejections of rule 4:

- `--model=x` or `-m x` on the line no longer gets a second `--model` from the field or `subAgentDefaultModel`.
- A Codex line naming its model with `-c model=` no longer gets the `model` field added as `--model`: the line wins, as with `--model`.
- A clone's pinned model beats the request's `model` field.
- A `provider` that contradicts a line which runs `claude` or `codex` itself is replaced by the line's engine (`ownEngine`).
- The app asks both engines for their models when it starts.
- A pinned effort the model doesn't list is lowered and moved to the front of the line, and one is removed where Claude Code's help lacks `--effort`.

Hand-off: notes are in cost-11 and cost-13. A restored temp card replays `command`, which holds the level's flags; a temp on the engine's own model can get `defaultModel` again when restored.
