# cost-07: The rules for levels

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 4.2, 4.4 and 5.2 · Tier: sonnet engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** one pure file that decides which model and effort a temp gets, whether to ask first, and what the next attempt is. Nothing calls it yet.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-UNTRUSTED`, `C-MODULES`, `C-GIT`.

## Requirements

- R6: model and effort by level, and a job can override them.
- R7: the choice has a reason. R8: pinned models and the job's engine are respected. R9: a fixed cap on attempts.
- Acceptance: the rules behind A9, A11, A12 and A13.

| Level | Claude Code default | Codex default |
|---|---|---|
| `routine` | `haiku`, engine's effort | engine's model, `low` |
| `normal` | what temps use today | what temps use today |
| `hard` | `opus`, `xhigh` | engine's model, `xhigh` |

`allowed` is `normal` unless the user changes it.

**Resolving a request.** The first match wins.

1. The engine is decided before this, exactly as now. Levels never change it.
2. The engine isn't Claude Code or Codex: start as now. Reason `no-levels`.
3. The model is pinned: a clone's source card names one, or the default command in Settings has a `--model`. Use it. It never climbs. Reason `pinned`.
4. The request names `model` or `effort`, in its fields or in `command`: that's the override. It starts when it's the same model as an allowed level's, at that level's effort or lower. Anything else is asked about. It doesn't climb by itself. Reason `override`.
5. Otherwise use the level (reason `level`), or `normal` when there's none (reason `default`). A level above `allowed` is asked about.

**Before a start**

- An effort the model doesn't list becomes the nearest lower one it does. Note `effort-lowered`. If there's no lower one, leave it to the engine.
- A level's model that the engine no longer lists is treated as a request for `normal`. Note `level-model-gone`.
- An override that isn't listed is still asked about, with the note `unlisted`, because Claude Code accepts IDs it doesn't list.
- When the engine's help has no `--effort`, leave effort out. Note `no-effort-flag`.

## Interfaces

**Produces, contract K5,** in `src/shared/levels.ts` (new):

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
  effortFlag: boolean;                                             // the engine's help lists --effort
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

cost-10 uses `readModelLine` to fill `line` and to look for a pin in the default command.

## Guidance

- **A saved row replaces the default row for that level.** An empty saved row `{}` means the engine's own model and effort. Only a missing row falls back to the default table. `normal` with a missing row gives `normalModel` and no effort.
- **`readModelLine`** has to see every way a command line can choose: `--model x`, `--model=x`, `-m x`, `-mx`, `--effort x`, `--effort=x`, and Codex's `-c`/`--config` with `model=` or `model_reasoning_effort=`. The last one wins, as it does in the engines. Set `opaque` for flags that can choose a model without naming it on the line: `--settings`, `--agent`, `--agents`, `--fallback-model`, `--profile`, `-p` on Codex, and any other `-c` or `--config` key that points at a profile or provider. `src/shared/spawnedCard.ts` has `modelFromArgs` and `effortFromArgs`, which cover less.
- **`opaque` is always asked about.** This isn't a wall: an agent can start an engine from its own shell. It only keeps a request file from going round the question.
- **Same model** means the same ID, or IDs that the catalog resolves to the same one, ignoring a suffix such as `[1m]`. An alias and a full ID match only through the catalog. Without a catalog, compare the text.
- **An override with a model and no effort** runs at the engine's own effort. Compare that model's `defaultEffort` when it's known. If it isn't known, it's allowed only when the level's own effort is absent too.
- **An override with an effort and no model** is compared with the model of the requested level, or `normal`.
- **Effort order:** low, medium, high, xhigh, max, then Codex's `ultra` and `persistent`. An effort that isn't in the order is never "lower", so it's asked about.
- **`level` together with `model` or `effort`** is still an override. Keep `level` in the result for the record.
- **`nextAttempt`** returns the level above the highest one used, or null at `hard`. It skips a level whose choice is the same as the last attempt's, because repeating it isn't an escalation. With every row set to the engine's default it returns null, which gives the old behavior.
- **`climbs`** is true only for reasons `level` and `default`.
- **`normalizeLevels`** reads a config file that may be damaged or edited by hand. Unknown levels, engines and types are dropped, text is trimmed and limited to 200 characters, and a model or effort that starts with `-` is dropped, because it would become a flag. A bad `allowed` becomes `normal`.

## Verification

`test/levels.test.cjs`, mostly tables:

- **A9:** each level on each engine, an effort the model lacks, and an override.
- **A11's rules:** `hard`; `fable` through each form in `readModelLine`; `opaque`; an override equal to an allowed level under an alias and under a full ID.
- **A12's rule:** a pin from a clone and from the default command, with and without a level in the request.
- **A13's cap:** routine, normal, hard, null. Skipping an equal level. Starting at `normal`.
- `allowed` at each of its three values against each level.
- An older config with no `levels`, with no level in the request: the result is `normalModel`, no effort, `start`.
- No catalog, an empty catalog, a level's model that's gone.
- `normalizeLevels` with damaged input.

## Done when

- [x] The tests above pass, with types and all tests (`C-CHECKS`)
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline, all tests on `8e0fbad` | #12 | 1359 pass, 0 fail, 7 skipped |
| `test/levels.test.cjs` | #20 | 17 pass |
| Types | #21 | passed |
| All tests | #22 | 1376 pass, 0 fail, 7 skipped |
| Build | #23 | passed |

No paid model calls.

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 4 | 4: a Claude option swallowing a model flag or `--` is opaque; no fallback above `allowed`; a dropped override effort is compared again; `nextAttempt` note in cost-11 and cost-12 | none |

After round 1 (the table above is from before it): `levels.test.cjs` #33 (21 pass), types #30, all tests #34 (1380 pass, 0 fail, 7 skipped), build #32. Also after round 1: `resolveLevel` ignores `effortFlag` for Codex, which takes effort as `-c model_reasoning_effort=`.

Deviations: none from the contract. Readings of points the text leaves open:

- `opaque` asks even when the model is pinned (reason `pinned`).
- `readModelLine` also marks Codex's `--oss` and `--local-provider` as opaque, since both choose a model without naming it. It stops at `--`.
- A model or effort in a request that starts with `-` is dropped, and each is cut to 200 characters, as in `normalizeLevels`.
- `unlisted` and `level-model-gone` apply only to a list from the engine (`source: 'engine'`) with entries. Effort lowering uses any list, so the app's own list, which has no efforts, leaves effort to the engine.
- With no model named, effort lowering uses the entry marked `isDefault`. The override comparison doesn't, so an override that depends on the engine's own effort is asked about.
- A saved `normal` row whose model is gone falls back to `normalModel` with no effort.

Hand-off: notes are in cost-08 and cost-10. For reason `no-levels` the result names no model or effort: start as today.
