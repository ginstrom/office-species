# cost-08: Ask the engines for their models

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 3 and 5.2 · Tier: sonnet engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** the app asks the installed Claude Code and Codex which models and efforts they offer, and `md-models` shows them.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-FALLBACK`, `C-UNTRUSTED`, `C-MODULES`, `C-GIT`.

## Requirements

- R7: the choices come from the installed engine. Acceptance: A10.
- No question may use a model turn, start an agent, run hooks or read project settings.
- Each has a 10 second limit. The answer is kept until the engine's version changes, an hour passes, or somebody presses Recheck.
- If an engine doesn't answer, use the app's own catalog, with no efforts, and say it couldn't check.

| | Claude Code 2.1.358 | Codex 0.180.0 |
|---|---|---|
| Question | `initialize` control request over `claude -p --input-format stream-json --output-format stream-json` | `model/list` in `codex app-server` |
| Answer | `models[]` with `value`, `resolvedModel`, `displayName`, `supportedEffortLevels` | `model`, `isDefault`, `hidden`, `defaultReasoningEffort`, `supportedReasoningEfforts` |

## Interfaces

**Uses, from cost-07 (K5),** in `src/shared/levels.ts`:

```ts
export type LevelEngine = 'claude' | 'codex';
export interface EngineModelInfo { id: string; resolved?: string; label: string; efforts: string[]; defaultEffort?: string; isDefault?: boolean; overflow?: boolean }
export interface CatalogAnswer { engine: LevelEngine; source: 'engine' | 'app'; models: EngineModelInfo[]; readAt: number }
```

**K5 note:** interactive `codex` rejects `--effort` (`codex --effort high --help` exits 2), so Codex effort is passed as `-c model_reasoning_effort=<level>`. `effortFlag` answers for Claude Code only. A missing `--effort` in Codex's help must not disable Codex effort, and `resolveLevel` ignores `effortFlag` for Codex.

**Produces, contract K6,** in `src/main/engineCatalog.ts` (new):

```ts
export function createEngineCatalog(deps: EngineCatalogDeps): {
  read(engine: LevelEngine, o?: { fresh?: boolean }): Promise<CatalogAnswer>;   // never throws
};
```

and an IPC call `engines:catalog` with `{ fresh?: boolean }`, answering both engines as `CatalogAnswer[]`, with its method in the preload. cost-13 uses it.

**Existing code it touches**

- `src/main/recommendedModel.ts` has `codexModels`, private to the file, which already speaks to `codex app-server`. Share it. Don't write a second one.
- `src/main/engineFeatures.ts` asks for version, help and flags. `helpHasOption` in `src/shared/engineFeatures.ts` tells whether `--effort` exists. Export what cost-10 needs to know that for each engine, from the same kept answer.
- `src/core/engineModels.ts` builds what `md-models` prints, and `EngineModel` has `id` and `label`. Add efforts there.
- `src/shared/modelCatalog.json` is the fallback. The `fix-model-prices` branch is editing it, so **don't change it here**, and don't write a test that depends on which models it lists.

## Guidance

- Run Claude Code in an empty temporary folder with settings sources and hooks off. Find the flags in its help, and prove with a test session folder that no session file, hook call or model turn results. End the process as soon as the answer is in.
- `initialize` isn't in the CLI's help. Treat anything unexpected as no answer.
- Limit the output read to 1 MB, 200 models, and a sensible length for each field. Drop entries with an ID that starts with `-` or holds a space or a control character. Leave out Codex's `hidden` models.
- Claude Code may list a "default" entry. Keep it as the engine's own choice, not as a model ID that could be passed to `--model`, unless `--model default` is documented.
- Two calls at once share one question. A failed answer is kept for one minute, so a broken engine isn't asked at every spawn. A signed-out engine that still lists its models is fine.
- `md-models` waits for the app's answer for 15 seconds. The live lists must not push it past that: use what's kept, and give a slow engine 5 seconds, as `features` does.
- In `md-models`, live models replace the app's list for that engine. Show efforts in brackets after the ID. Keep it short, since agents pay to read it. Say when a list is the app's own.

**From cost-07:** `resolveLevel` treats a model as listed only when an entry's `id` or `resolved` equals it, ignoring a suffix such as `[1m]`. The default rows name the aliases `haiku` and `opus`. So an engine's Claude list must carry those aliases as IDs, or `routine` and `hard` fall back to `normal` with `level-model-gone`. Check this against the real answer. Mark the engine's own choice with `isDefault`, which effort lowering uses when no model is named.

Save the raw answers from both installed engines in `test/fixtures/engine-features/`, beside the help files, named with the version. Remove anything about the account.

## Verification

`test/engine-catalog.test.cjs`, with fake engines that print the fixtures:

- **A10:** an engine that answers, one that times out, one that prints something unreadable, one that exits at once, and one that isn't installed. Live list, or the app's list with `source: 'app'`. Nothing throws.
- The answer is kept, asked again after an hour, after a version change and with `fresh`. Two calls make one process.
- Efforts differ by model: Haiku 4.5 lists none, and Opus 4.6 has no `xhigh`.
- No process is left after a timeout.
- `md-models` text and JSON, with and without live lists. Existing tests in `test/engine-features.test.cjs` and `test/recommended-model.test.cjs` still pass.

Then run it once against the real engines on this Mac and record the two lists. This uses no model turn. Say how you know.

## Done when

- [x] The tests above pass, with types and all tests (`C-CHECKS`)
- [x] The fixtures hold no account details
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline: engine-features, recommended-model | runlog #46 | 21 pass |
| Catalog tests before the code | runlog #47 | 15 fail, as expected |
| `md-models` tests before the code | runlog #50 | 3 new fail, as expected |
| The three test files | runlog #53 | 39 pass |
| Types | runlog #57 | pass |
| Build | runlog #58 | pass |
| Smoke test | runlog #62 | pass |
| All tests | runlog #64 | 1398 pass, 7 skipped |
| After review, tests before the fix | runlog #101 | 4 fail, as expected |
| After review: catalog, features, recommended-model, levels | runlog #102 | 62 pass |
| After review: types, build, smoke, all tests | runlog #103, #107, #112, #113 | pass |
| Fixtures searched for account words, `@` and home paths | not recorded | none. Only the model lists were kept |

**Real engines, 26 December 2026, through `createEngineCatalog`** (not recorded in runlog):

- Claude Code 2.1.358, 327 ms, `--effort` listed: `opus` (engine's choice, `claude-opus-5-6`), `fable` (`claude-fable-5-2`), `sonnet` (`claude-sonnet-5-6`), `haiku` (`claude-haiku-5-5`), each `low medium high xhigh max`. Also `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-fable-5-1`, `claude-sonnet-5`, `claude-opus-5`, `claude-fable-5`, `claude-opus-4-8` and `claude-opus-4-7` with the same five, `claude-haiku-4-5-20251001` with none, and `claude-opus-4-6` with no `xhigh`.
- Codex 0.180.0, 114 ms: `gpt-6.3-astra` (default, to `persistent`), `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol` (`low` to `ultra`), `gpt-6-luna` and `gpt-5.6-luna` (`low` to `max`).
- No model turn: the only input is the `initialize` control request or `model/list`, with no user message, and Claude's output was one `control_response` with no `assistant` or `result` message.
- No hook or session: in a throwaway `CLAUDE_CONFIG_DIR` and folder with `SessionStart` hooks in both, a run without the flags fired both hooks. With them it fired neither and wrote no session file. The real config gained no project folder or `.claude.json` entry.
- The `haiku` and `opus` aliases that the default rows name are IDs in the list.

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 4, none blocking: the question missed the temps' login and provider settings, long `md-models` text, a slow re-ask shows the app's list, Codex reads one page | the first 2. The other 2 are noted in cost-10 | none |

Deviations:

- `--setting-sources`, `--settings` and `--tools` are passed as `=` or as a file, so `cmd.exe` on Windows can't mangle an empty or JSON value.
- The `codex app-server` exchange in `recommendedModel.ts` became `askOverStdio`, used by both engines. Its 1 MB limit now counts all output, not only the unfinished line.
- `md-models` shows a label in a live list only for an alias, where it names the version.
- After review: Claude Code is asked with `--setting-sources=user`, not with settings off, so the user's `env` and `apiKeyHelper` apply. `--safe-mode` and `disableAllHooks` keep hooks off. Checked against 2.1.358 with hooks in a throwaway config: the user `env` applied, no hook ran and no session file was written.
- After review: `md-models` says each engine's usual efforts once, brackets only the exceptions, and leaves `overflow` models to `--json`. `EngineModelInfo` gained `overflow?`.

Hand-off: see the notes added to cost-10 and cost-13.
