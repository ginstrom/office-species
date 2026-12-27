# cost-15: Check it with real engines, and write it up

[Index](index.md) · [Design](../../designs/cost-and-context.md), sections 7 and 8 · Tier: sonnet engineer, covered by the overall review

**Goal of the plan:** agents stop paying to read the same logs, poll for results and use a costly model for simple work. `md-run` runs a test and prints a short receipt, and temps start at a level that fits the job.

**This step:** try the finished work with real engines and a packaged app, then update the docs and the release checklist.

**Read first:** [constraints.md](constraints.md): `C-CHECKS`, `C-SANDBOX`, `C-TEXT`, `C-BUDGET`, `C-GIT`. This step's share is **$1**. Also `spike-results.md`, `results-replay.md` and `results-levels.md` in this folder.

## Requirements

The design's live check, with both engines on macOS and Linux: one short run, one handed-off run that wakes the agent, and one escalation. The release notes must say where a hand-off doesn't work.

## Dependencies

All earlier steps. From cost-01, `spike-results.md` has `survives`, `killed` or `unknown` for each platform and engine, `codexWaitMs`, and the probe script. Where a run doesn't survive, `md-run` waits in the foreground, and the agent's brief says so.

**What cost-01 found:** `survives` on both macOS engines, `killed` on both Linux engines. Also say in the release notes that Codex can't hand off outside a git work tree. The probe scripts and commands are at the end of `spike-results.md`. The person's Linux check should include a signed-in, interactive Claude Code session, which the spike didn't have.

## Work

**On this Mac,** with each engine, in an office of its own (`MD_USER_DATA` and a temporary `harnessHome`, as in `test/agent-cost-comparison.manual.cjs`):

1. A short run: the agent uses `md-run` and reads the receipt.
2. A run longer than the wait: exit 75, the turn ends, one message arrives, and the agent answers it. Check the transcript: no polling in between.
3. An escalation from `routine` to `normal`. The second temp gets the block about the earlier attempt.
4. In ask-first mode, `md-run -- npm test` asks once, like any new command.

5. **Owed from cost-06:** a Codex agent finds `md-run` on its `PATH`, and so does one that was restarted. The fix (40606fb and d530f4e) gives its daemon the agent's environment, and has only been tested with stand-ins.

Use the smallest jobs that show it. If cost-06 or cost-14 already showed one of these, cite it instead of paying again.

**A packaged app.** Build it (`npm run dist:mac`) and start it with `tools/check-package.cjs`, never from a script in any other way: a packaged app opens the user's real office. Check that `md-run` is in the package and its launcher runs. Extend `check-package.cjs` if that's the simplest way, so CI checks the Linux packages too.

**The AppImage.** It runs from a mount that goes away when the app quits, and `md-run` uses the app's own Node. So a run that's still going when the app quits may end there. Find out in CI or a container. If it does, the agent gets "lost" after the next launch, and the release notes say so.

**On Linux, a person is needed.** No signed-in engine on Linux is available here. Write the steps for the person in `docs/releasing.md`, under the tests on Omarchy: the probe from the spike, then 1 to 3 above. If they don't match `spike-results.md`, the table of platforms in `src/` has to change. Report this as open until somebody has done it.

**Docs**

- `CHANGELOG.md`, under 0.1.0: what users will notice. The first is that a job can start on a cheaper model and move up when it's stuck. Then that naming a costlier model asks first, the Finished list with costs, and that long tests no longer keep an agent busy. Include any platform where Codex still has to poll. Follow the tone of the entries already there.
- `docs/releasing.md`, step 3: update both engines and check that they still answer `initialize` and `model/list`, save new fixtures, and recheck the rows in `knownPrice`.
- `docs/roadmap.md`: tick or add #13 and #14, and check that the new demos are in the Upkeep list.
- `README.md` only if it describes temps or models already.
- Link the two results files from the design, and set its status to built.

Don't change a version number, tag, or comment on the issues. Put a draft comment for #13 and #14 in the execution record, with the numbers.

## Verification

- Each live check has the date, engine version, what happened, and its cost in `log.md`.
- The full checks in `C-CHECKS`, and every demo in the roadmap's list, on the final commit on this Mac.
- Every row of the design's section 7, A1 to A15, has a test or a result to point to. Put that list in the execution record.
- Links in the changed docs work.

## Done when

- [x] The macOS checks pass for both engines
- [x] The packaged app has a working `md-run`
- [x] The Linux steps are written, and the open check is reported
- [x] Total spending is $10 or less
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Build the package (`npm run dist:mac`, signing off) | #1030 | exit 0 |
| `check-package.cjs` with `md-run.cjs` removed from a copy | #1035 | fails, on `md-run` |
| `check-package.cjs` on the package | #1036 | passes |
| Live: Claude Code short and handed-off run | #1037 | passes |
| Live: Codex short and handed-off run | #1044 | passes |
| Live: Claude Code escalation | #1048 | passes |
| Live: Codex escalation | #1053 | passes |
| Live: Claude Code ask-first | #1061 | `md-run` asked once |
| Live: Codex agent restarted, fresh then resumed | #1064, #1065 | finds `md-run` both times |
| Live: Codex ask-first | #1067 | `md-run` asked once |
| AppImage: a run across the app's quit (arm64, Podman) | #1080 | the run ends `passed` |
| `npm run typecheck`, `check:locales`, `check:voices`, `build` | #1083, #1085, #1086, #1087 | exit 0 |
| `npm run test:focused` | #1089, then #1135 | first: one failure (`hook-user-status-line.test.cjs`, passes alone, #1105); again: 2134 pass, 7 skipped |
| `smoke.cjs`; `walk-locale.cjs`, `ja`, `en` | #1095; #1097, #1101, #1103 | pass |
| `demo-jobs`, `-sound`, `-corner`, `-cast`, `-jokes`, `-endings`, `-souvenirs`, `-closing`, `-stopped`, `-stopped --refused`, `-phone`, `-runs`, `-levels` | #1107 to #1129 (`demo-runs` #1126, `demo-levels` #1129) | pass |

Spent: $0.930 of $1. The plan's total is $8.624 of $10. What each live check showed is in [log.md](log.md).

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| Overall review | 8: a cheaper model called "costlier"; an inbound message for a clone could wait for an answer forever; waiting on limits not in the notes; a saved approval for `md-run` let any command through; M6 stated a result; CI on Linux not listed as open; Linux check's cost; no run IDs for A1 to A15 | all 8. Behaviour red then green: #1174, #1175. Full tests #1185 (2143 pass, 7 skipped), types #1178, locales #1179, build #1186, smoke #1190, `demo-levels` #1191, `walk-locale` `ja` and `en` #1193, #1194. The stand-in check of saved approvals is in [log.md](log.md), without a run ID | none |
| Follow-ups to a clean re-review | 3: the Codex rule missed `md-run`'s full path; agents hired with hand-written ask flags get no rule; the rules file was written in place, through links | the path and the write, red then green: #1206, #1207. The flags are a known limit in the changelog and design. After merging `codex-temp-start` and `ci-souvenirs`: tests #1208 (2147 pass, 7 skipped), types #1209, locales #1210, build #1211, smoke #1212, `demo-souvenirs` #1213 | none |

Deviations:

- Levels for the live checks were set in Settings to cheaper models than the default `normal` (Sonnet 5.6 low on Claude Code, gpt-6.1-sol on Codex), to fit $1. The default `normal` was tried by cost-14, which never climbed.
- The live checks were driven by a script outside the repository, built on `tools/agent-cost.cjs`.
- The package was built with `CSC_IDENTITY_AUTO_DISCOVERY=false`, so it is signed ad hoc. Signing wasn't checked.
- The AppImage was arm64 and the run was started by the script through the agent's launcher, not by an agent.
- Real engines record trust for the temporary repositories in their own state, as in cost-06 and cost-14. `~/.claude/settings.json` and `~/.codex/config.toml` are unchanged.
- Open: the Linux check with signed-in engines, in [releasing.md](../../releasing.md).
- Open: CI on Linux. The branch hasn't been pushed, so it hasn't run (D7 in the [index](index.md)).

Found outside this step:

1. A new Codex temp starts its first turn on its brief before the task mail arrives, finds no work and mails god a `query` asking for it. The Codex temps in B, D and H did this. It costs a few cents each and puts a false question in front of the asker. Fixed after this step: its launch turn is now told the job comes as the next message (`temp-first-turn.test.cjs`). Not yet checked live.
2. One Claude Code history row was $0.0088 below the engine's total, from a request with no transcript message (see `log.md`).
3. In ask-first mode Claude Code offers "don't ask again for: md-run *", which would let any command run through it unasked. The app adds no such rule (`C-SANDBOX`), but a person can. Fixed in the overall review: see the review table.
4. A packaged app logs `[hive] writeNodeLauncher failed: ENOENT` once on a new office, before `hive/bin` exists. The office works.

The design's section 7. The tests all passed in the full run of the overall review's fixes, #1185. Paid and live runs have their own IDs:

| | Where it's shown | Run ID |
|---|---|---|
| A1 | `md-run.test.cjs` ("A1: a passing command...") | #1185 |
| A2 | `md-run.test.cjs` ("20,000 lines..."), `md-run-node-test.test.cjs`, `md-run-lines.test.cjs` | #1185 |
| A3 | `run-watch.test.cjs` ("A3: ..."), live checks A and B | #1185; #1037, #1044 |
| A4 | `md-run.test.cjs` and `run-watch.test.cjs` ("A4: ...") | #1185 |
| A5 | `run-watch.test.cjs` ("A5: ...") | #1185 |
| A6 | `md-run.test.cjs` and `run-watch.test.cjs` ("A6: ...") | #1185 |
| A7 | `run-retention.test.cjs` ("A7: ..."), `md-run-node-test.test.cjs` (a parser that throws) | #1185 |
| A8 | [results-replay.md](results-replay.md): one attempt each, no saving shown | #567, #589, #605, #610, #617, #622 |
| A9 | `levels.test.cjs`, `temp-levels.test.cjs` | #1185 |
| A10 | `engine-catalog.test.cjs` | #1185 |
| A11 | `level-gate.test.cjs` ("A11: ..."), `temp-levels.test.cjs` (an override in `command`) | #1185 |
| A12 | `temp-levels.test.cjs`, `level-gate.test.cjs`, `level-chain.test.cjs` ("A12: ...") | #1185 |
| A13 | `level-chain.test.cjs` ("A13: ..."), live checks C and D | #1185; #1048, #1053 |
| A14 | `temp-screens.test.cjs`, `attempt-usage.test.cjs`, `worker-history.test.cjs` | #1185 |
| A15 | [results-levels.md](results-levels.md) | #869, #876, #880, #884, #893 |

Draft comment for #13 (not posted):

> `md-run` is in for 0.1.0. It keeps a command's whole log on disk and prints a short receipt, and a long run ends the agent's turn and wakes it once. Checked on a Mac with Claude Code 2.1.358 and Codex 0.180.0: one message, no polling. The replay (one attempt each) showed no saving in tokens: noisy failure $0.500 with it and $0.531 without on Claude Code, $0.320 and $0.347 on Codex; a hanging suite cost more with it on Claude Code, $0.557 and $0.490. On Linux there is no hand-off: it waits, and Codex may poll. The Linux check with signed-in engines is still to do.

Draft comment for #14 (not posted):

> Temp levels are in for 0.1.0. On two small jobs, `routine` (Haiku 5.5) was right 6 of 6 at about $0.02 a job, against 4 of 4 for `normal` (Opus 5.6) at about $0.54. Nothing got stuck there, so the cost of a climb on a real job isn't measured. A forced climb works on both engines ($0.35 on Claude Code to Sonnet 5.6 low, $0.19 on Codex). Anything above the allowed level asks first, and so does any model not in the allowed rows, even a cheaper one.

Hand-off: nothing for a later step. The Linux check is the open item.
