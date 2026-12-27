# cost-09: Record what each temp really used

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 5.2 and 6 · Tier: sonnet engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** each finished temp's row says which model and effort it actually ran on, its calls and tokens, and its cost, or that the price is unknown.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-FALLBACK`, `C-UNTRUSTED`, `C-MODULES`, `C-TEXT`, `C-GIT`.

## Requirements

- R10: actual model, effort, tokens and estimated cost. An unknown price says so. Acceptance: A14.
- Cost is the engine's own figure if there is one. Otherwise it's `knownPrice(model)`, an exact lookup that returns null for anything it doesn't list. The Sonnet fallback in `priceFor` isn't used here.
- A chain's total with an unknown part reads "at least $0.12, one attempt's price unknown".

## Dependencies

- **`fix-model-prices` is merged into your branch.** It corrects the prices in `src/main/pricing.ts` and the catalog in `src/shared/modelCatalog.json`. Don't start before that. Read what it added: if it already has an exact lookup, use it for `knownPrice`, and keep the name below. Don't change its prices without a source.
- **cost-07, K5:** `Level` from `src/shared/levels.ts`.

## Interfaces

**Produces, contract K6**

```ts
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

This step fills `AttemptUsage`. It adds `AttemptPlace` to the row's type, guard and builder, and cost-10 and cost-12 fill it.

**Existing code it changes**

- `src/shared/workerHistory.ts`: `WorkerHistoryEntry`, `isWorkerHistoryEntry`, and `withWorkerHistoryEntry`, which builds a row field by field, so a new field is lost unless it's added there.
- `src/main/telemetry.ts`: `ingestLogs` doesn't read `api_request` events, and nothing reads `effort`.
- `src/main/codexUsage.ts`: `readCodexUsage` reads the newest totals from the last 1 MiB. `CodexUsageSample` has `usd: 0`, which means unknown.
- `src/main/index.ts`: `recordWorkerTeardown` writes the row, at the start of `teardownPty`. `ephemeralWorkerTick` ends a temp when it sends `done`.

## Guidance

**Claude Code**

- Count `api_request` events for `calls`. Take `model` and `effort` from telemetry attributes, by adding those keys to the short list the collector reads. Read the [documentation](https://code.claude.com/docs/en/monitoring-usage) and check the names against a real event if you can without a paid call.
- A session can use several models, for example for a sub-agent. `modelUsed` is the one with the most calls, and `usd` covers them all.
- `usd` of 0 with tokens used means unknown, not free. The transcript fallback in `telemetry.ts` prices with `priceFor`, which guesses Sonnet. Don't record its figure as the engine's own: use its tokens with `knownPrice`.

**Codex**

- `turn_context` rows carry `model` and `effort`. `calls` is the number of `token_count` rows that raised the total. A long session's file is over 1 MiB, so counting needs a read that continues from where the last one stopped, with the same guards as `readCodexTail`.
- The price comes from `knownPrice`, on the tokens in the row.

**The last figures.** Claude Code sends logs every 2 seconds and metrics every 5, and a temp is stopped within 1.5 seconds of its `done`. Codex's file is read 2 seconds after a hook. So a row written at once misses the last call or two. After `done`, wait until the engine's turn has ended and new figures have arrived, and at most 10 seconds, then stop the temp. During that wait it isn't idle, its `done` isn't handled twice, and Stop still works at once. Other endings, such as a crash or a person's Stop, take what's there.

**`knownPrice`**

- Exact IDs only, after `normalizeModel` removes a suffix such as `[1m]`. A dated ID matches only if it's listed. Each row has a comment with its source and the date it was checked.
- Haiku 5.5 has two prices by prompt length, so totals can't price it. It returns null. Any model priced that way does.
- Cache writes have two prices, for 5 minutes and 1 hour. If the tokens don't say which, use the 5 minute price, as the file does now, and say so in the comment.
- Codex prices weren't verified in the design. Add a Codex row only with a source from OpenAI's own pages.

**Old rows** still load and show. A new field with the wrong type is dropped, and the row is kept.

**`ok`** stays true only for `result: 'done'`, and is false when `stuck` is true.

## Verification

- `test/worker-history.test.cjs` (new): **A14**: a known price, an unknown price, a mix, an old row, a damaged field, and `chainCost` for each. A row survives being written and read.
- `test/pricing.test.cjs`: exact match, a suffix, an unknown model, a model that looks like a known one, Haiku 5.5.
- Telemetry: feed sample `api_request` logs and metrics to the collector. Calls, model, effort, two models in one session, and a reused agent ID that must not carry over the last run's figures.
- Codex: a sample session file with `turn_context` and repeated `token_count` rows, one over 1 MiB, one cut off in the middle of a line, and a path outside the agent's sessions.
- The wait after `done`: figures that arrive late are in the row, and none arriving ends the wait at 10 seconds. The slot is freed either way.

## Done when

- [x] The tests above pass, with types, all tests, the build and the smoke test (`C-CHECKS`)
- [x] The branch contains `fix-model-prices`, with the commit named in the execution record
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline: pricing, dispatch failure, forget agent | #247 | 21 pass |
| Types | #274 | pass |
| All tests | #281 | 1506 pass, 0 fail, 7 skipped |
| Strings | #286 | pass |
| Build | #287 | pass |
| The app starts (`tools/smoke.cjs`) | #291 | pass |
| Real Claude Code 2.1.358 `api_request` against a local fake API (no paid call) | #270 | 1 call, model, effort `low`, cost and tokens read |
| Review fixes: types | #350 | pass |
| Review fixes: all tests | #351, #354 | 1517 pass, 7 skipped, 1 fail: `recommended-model.test.cjs` timed out under load, and passed 10/10 alone |
| Review fixes: build, app starts | #356, #361 | pass |
| The row test without `attempts.usage` in `recordWorkerTeardown` | #348 | fails, as it should |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 5: figures to row untested; mail to a finished temp lost; mixed-model transcript priced; rows lost on quit; boxes unticked. Also Codex per-call pricing and cache writes | all | none |

Deviations:

- `fix-model-prices` is in the branch: `ae2b857`, merged by `bdba445`.
- `knownPrice` returns null for every model with a long-prompt rate, as asked.
- The wait after `done` applies to Claude and Codex only. No other engine reports figures that would end it.
- Claude's list price is computed only when exactly one model is known to have used the tokens, as totals can't be split.
- Codex is priced call by call from `last_token_usage` (`knownCallCost`), so a model with a long-prompt rate has a figure. A call whose figures don't account for the rise in the total leaves the cost unknown. `knownPrice` is unchanged.
- OpenAI's `input_tokens` includes cache writes, so they are now taken out of `input`, also in the ledger's Codex figures.
- Mail to a temp that has sent `done` is answered as to one that is gone (`hive.noteFinished`).
- Quit, restart and a change of folder end finished temps first (`endFinishedTemps`). A reset doesn't: it wipes the data.
- Limit: at quit or relaunch, `endFinishedTemps` writes a finished temp's row at once, but doesn't wait for the rest of its teardown. Its worktree may be left in place, and a clone's source may not get its note.
- While waiting, a temp shows as stopping with Stop still usable, is not woken for mail, and no longer takes Slack follow-ups.

Hand-off:

- `src/main/attemptUsage.ts` (`AttemptTracker`) reads the figures and decides the release; `rec.doneAt` in `index.ts` marks a temp that sent `done` and is still alive.
- `AttemptPlace` fields are kept by `withWorkerHistoryEntry`. Pass them to `appendWorkerHistory` in `recordWorkerTeardown`.
