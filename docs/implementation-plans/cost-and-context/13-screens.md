# cost-13: Settings, the Temps tab and the Finished list

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 4.2, 5.2 and 6 · Tier: sonnet engineer, sonnet reviewer

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** people can set the levels, see what each temp runs on and why, and see what finished temps cost.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-TESTS`, `C-FALLBACK`, `C-UNTRUSTED`, `C-TEXT`, `C-GIT`.

## Requirements

- R6: set model and effort by level. R7: the choices come from the engine, and the choice and reason are shown. R10: actual model, effort, tokens and estimated cost, and an unknown price says so.
- Acceptance: the visible half of A10 ("couldn't check") and A14.

**Settings, Autonomy & Budgets.** A table shows the three levels for each of the two engines. Each row has a model picker and an effort picker, filled from what the installed engine lists. **Use without asking** is `routine`, `normal` (default) or `hard`. There's a Recheck button.

**Temps tab.** Each temp shows its level, model, effort and reason, such as "Routine · Haiku 5.5 · effort medium · only runs the suite". A **Finished** list under it shows past temps, with attempts at the same job grouped together.

## Dependencies

- **cost-07, K5,** in `src/shared/levels.ts`: `Level`, `LevelsConfig` (`allowed`, and a `LevelChoice` for each level under `claude` and `codex`), `choiceFor(engine, level, config, normalModel?)`, `normalizeLevels`, `CatalogAnswer` (`source: 'engine' | 'app'`, `models` with `id`, `label`, `efforts`, `defaultEffort?`), `LevelReason` (`no-levels`, `pinned`, `override`, `level`, `default`) and `LevelNote` (`unlisted`, `effort-lowered`, `level-model-gone`, `no-effort-flag`).
- **cost-08, K6:** IPC `engines:catalog` with `{ fresh?: boolean }`, answering both engines as `CatalogAnswer[]`, and its preload method, `window.cth.engineCatalog({ fresh })`. `source: 'app'` means the engine couldn't be checked, and then no model lists efforts. The Claude list has no "default" entry: the model it stands for has `isDefault`.
- **cost-09, K6:** history rows with `modelUsed?`, `effortUsed?`, `calls?`, `tokens?`, `usd?`, `usdFrom?`, and `chainCost(rows): { usd: number; unknown: number }`. When `usd` is absent, the price is unknown.

**From cost-09:** `calls`, `tokens` and `modelUsed` can be present while `usd` is absent. For example, Haiku 5.5 is priced by prompt length, so its totals can't be priced.
- **cost-10:** `HarnessConfig.levels`, and `workers:list` with each temp's level, reason, notes and `why`.
- **From cost-10:** `workers:list` sends `level`, `why`, `levelReason` and `levelNotes`, typed on `WorkerSnapshot` in `src/preload/index.ts`. `level` is absent for an override or pin that asked for none. The history row has only `level` and `why`. `levels` is in the renderer's config type.
- **From cost-11:** a clone of an agent whose model a person hasn't confirmed is asked about each time (task 11, "Clones"). The question doesn't say how to stop that. A line about pressing the model in Edit would help.
- **From cost-11:** a request that waits is only in Ask Me and `userData/levels.json`. The Temps tab doesn't show it.
- **cost-12, K8:** rows with `level`, `why`, `chain`, `attempt` and `stuck`. `chain` is the first attempt's ID.
- **From cost-12:** `workers:list` doesn't send `chain` or `attempt` yet, though `WorkerRec` has them. A pinned or overridden temp's row has no `chain`, so group it alone. A chain's rows can have other rows between them. A question about the next attempt has two choices, not three.
- **Existing:** `workers:history` and `workers:historyUpdated` are in the preload and nothing uses them. `WorkersTab.tsx`, `SettingsModal.tsx` (the section `Autonomy & Budgets`), and `components/settings/` for parts of the settings.

## Guidance

**Settings**

- Put the table in its own file under `components/settings/`. `SettingsModal.tsx` is already very long.
- The first choice in each model picker is the engine's own, and in each effort picker too. For Claude's `normal`, show what that is today, for example "Same as now (Opus)".
- The effort picker offers what the chosen model lists. If the model changes and the saved effort isn't offered, show the one that will be used.
- A saved model that the engine doesn't list stays visible, marked as not listed. Don't change a saved choice without being asked.
- When `source` is `app`, say the engine couldn't be checked, and offer only its own effort. An engine that isn't installed shows a line, not a broken table.
- A row can go back to its default, which removes the saved row. That's different from choosing the engine's own model.
- **Use without asking** has a line on what `hard` means: it covers only what's in the table, so a model named by an agent can still ask.
- Follow how the other settings save, including the unsaved changes guard. `test/settings-one-save.test.cjs` covers the rule.

**Temps**

- Say the reason in the person's language, from `LevelReason`. Show the agent's `why` as its own words, as plain text.
- A running temp shows what was asked for. A finished one shows what it actually used, and says so if they differ.

**Finished**

- Newest first, 50 at a time from the 500 kept. Group by `chain`, with the attempts in order. A group with one attempt looks like a plain row.
- Each row has the name, the job, the result, when, how long, model, effort, tokens, and cost. Name each `result` in words: done, stuck, over its token cap, idle, stopped, ended by itself.
- Cost has the label "estimated at list price", once for the list. An unknown price says "price unknown". A mixed group reads "at least $0.12, one attempt's price unknown". Use plurals properly in each language.
- Under a cent reads "less than $0.01". Keep US dollars in every language, formatted for the locale.
- Older rows have none of the new fields. Show what they have.
- Don't poll for the list. Load it when the tab opens and on `workers:historyUpdated`.

**Text.** 11 languages, Japanese first. Take the Japanese words for the levels and for "temp" from the existing file, so they match the rest. `tools/walk-locale.cjs` looks for untranslated text on the screens it visits, so make sure it visits these.

## Verification

- Pure parts in tests: grouping, the cost line, choosing the effort that will be used, and old rows. Put them in `src/shared/` or a renderer helper that `load-ts.cjs` can load.
- `npm run check:locales`, and `tools/walk-locale.cjs` alone and with `ja` and `en`.
- Extend `tools/demo-levels.cjs`: change a level in Settings and see it saved, open the Temps tab with a running temp, and open the Finished list with a chain of attempts, an unknown price and an old row. Take pictures in Japanese and English, and **look at them**: no cut-off text, and readable in the light and dark themes.
- The settings table works with the keyboard, and each picker has a label for a screen reader.
- Also look at German and Arabic once: one is long, and the other is right to left.

## Done when

- [x] The tests, the demo, the locale walks and the full checks in `C-CHECKS` pass
- [x] The pictures' paths are in the execution record
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| cost-12 leftovers: red, green, types | #851, #855, #856 | 1 failure for the reason, then 53 pass |
| Clone question: red, green | #858, #859 | 1 failure for the reason, then 65 pass |
| `test/temp-screens.test.cjs` | #863, #865 | 1 failure, then 13 pass |
| Locales | #904 | passed |
| Types, build | #905, #907 | passed |
| `tools/walk-locale.cjs` alone, `ja`, `en` | #917, #918, #908 | 39 screens each, nothing in another language |
| `tools/demo-levels.cjs` on the built app | #898 | passed |
| The app starts | #914 | passed |
| All tests | #920 | 1861 pass, 0 fail, 7 skipped |
| Review 1: an app left by its script, red and green | #937, #939 | 2 failures, then 2 pass |
| Review 1: the floor's stand-in shell, red and green | #940, #941 | 1 failure, then 119 pass |
| Review 1: an effort change saves the model as it was, in the demo | #943, #947 | failed on `opus` for `opus[1m]`, then passed |
| Review 1: `test/temp-screens.test.cjs` | #942 | 16 pass |
| Review 1: locales, types, build | #944, #945, #946 | passed |
| Review 1: the three walks, the app starts, all tests | #948, #951, #953, #955, #961 | passed; 1867 pass, 0 fail, 7 skipped |
| Review 2: a script's own signal handler runs, red and green | #978, #979 | 1 failure (143, not 7), then 3 pass |
| Review 2: the demo waits for the boot overlay; 06 and 07 retaken and looked at | #980 | passed |

Pictures, looked at: `out/levels/06` to `23` (settings, Temps and Finished in `en`, `ja`, `de` and `ar`, light and dark), and `out/walk/{qps,ja,en}/`. `out/` isn't committed.

No paid model calls.

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 6 (1 blocking), and the login shell in tests and apps left by demos | All | none |
| 2 | 2 (1 blocking) | 2 | none |

Deviations:

- `test/temp-screens.test.cjs` was written together with `src/shared/tempScreens.ts`, so only one of its tests was seen to fail first. The components have no unit tests. The demo and the walk cover them.
- Claude's `normal` picker has two first choices: the engine's own model (an empty saved row) and "Same as now", which is no saved row.
- Effort names (`low`, `xhigh`) are the engine's own and aren't translated.
- `workers:list` still doesn't send `chain` or `attempt`. A running temp doesn't show its attempt number.
- The line about how to stop being asked is in English, like the rest of the card. It's there only when the agent's saved card is what's asked about: not for a model or effort the request names, a hidden flag, or a level. A question asked again after an approval doesn't carry it.

Known limits:

- When the app starts a job again itself, the history's `why` is the app's English sentence, shown as "Reason it gave".
- An attempt that was running when the app was killed leaves no history row.
- In a draft language, the parts of the app the draft lacks show their keys, as before.

Hand-off: nothing new for cost-15.
