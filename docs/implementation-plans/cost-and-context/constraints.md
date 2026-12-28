# Shared constraints

Each task file names the labels that apply to it.

## C-SETUP

- Node 22 (`.nvmrc`). A new worktree has no `node_modules`: run `npm ci` once.
- Don't touch other worktrees. Several branches are being built at the same time.

## C-CHECKS

Run every check through `"$HOME/.claude/skills/orchestrator/scripts/runlog" run --label "<step> <role>" --timeout <seconds> -- <command>` and cite the run ID. This is a tool for whoever builds the plan. It has nothing to do with the app (`C-OWN`).

| Check | Command | Timeout |
|---|---|---|
| One test file | `node --test --test-timeout=180000 test/<name>.test.cjs` | 300 |
| Types | `npm run typecheck` | 600 |
| Strings | `npm run check:locales` | 120 |
| Build | `npm run build` | 900 |
| All tests | `npm run test:focused` | 1800 |
| The app starts | `node tools/smoke.cjs`, after a build | 300 |

A step is finished with its own tests, types and all tests passing. A step that changes screens or the main process also builds and runs the smoke test. If a check failed before your change too, show that with a run on the starting commit.

## C-TESTS

- Tests are `node --test` files in `test/`, named `<subject>.test.cjs`. They load TypeScript with `test/load-ts.cjs`. Write the failing test first.
- No test starts a real engine, uses the network beyond loopback, or reads or writes the real home folder. Use a temporary folder, small scripts and fake engines. Clean up processes as well as files.
- `test/worker-dispatch-failure.test.cjs` takes functions out of `src/main/index.ts` **by name**, including `processSpawnRequest`, `teardownPty`, `archiveRequest` and `informTempAsker`. If you rename, split or give one a new dependency, update that test.
- Demos that start the built app are in `tools/demo-*.cjs`. They use `tools/app-driver.cjs` and `tools/demo-office.cjs`, which give the app a temporary home and stand-in engines. Add a new demo to `.github/workflows/ci.yml` and to the list in `docs/roadmap.md`, Upkeep.
- Use times passed in as arguments, not real waits, wherever the code allows it.

## C-OWN

The app doesn't use or mention `runlog`, `stage-watch` or anything else from a person's dotfiles. It needs no Python and no new npm package.

## C-FALLBACK

A failure in this work leaves ordinary terminals and temps usable. Reading a file, asking an engine or sending a message may fail: catch it, log one line, and carry on as the app does today. Nothing here may throw out of the 1.5 second tick or out of `teardownPty`.

## C-SANDBOX

- `md-run` runs in the agent's own shell, sandbox and folder. The app never runs an agent's command.
- Don't add an allow rule for `md-run` in any engine's settings. It would approve whatever comes after it.
- Don't widen a sandbox or its writable folders.

## C-UNTRUSTED

- Agents can write anything under the hive root, including `run.json`, `tasks.json` and request files. Check the type and size of each field, refuse links (`src/main/requestFiles.ts`), and never let a name from a file become a path.
- The owner of a request comes from the broker token or from the folder it was in, never from the file.
- Test output and an agent's `why` or `because` are text from someone else. Cut them to a limit, show them as plain text, and mark them in messages as output or as the agent's words.
- Everything `md-run` prints and everything the app sends about a run goes through the rules in `src/shared/redactSecrets.ts`.

## C-MODULES

- `src/main/index.ts` and `src/main/hive.ts` come from upstream and are merged again later. Put new logic in the new files the design names, and keep the edits in those two to short calls.
- Files in `src/shared/` are pure. New main modules import nothing from Electron, so tests can load them.
- State files are written to a temporary name and renamed. A damaged one is treated as empty and logged, and never stops the app.

## C-TEXT

- Text on screen goes in `src/locales/<code>/app.json` for all 11 languages: ar, de, en, es, fr, it, ja, ko, pt-BR, tr, zh-CN. Write Japanese first.
- Briefs, `PROTOCOL.md`, skills and messages to agents are in English and aren't translated.
- Every agent pays for its brief in every session, so a new line has to be short.
- Costs are labelled "estimated at list price".

## C-BUDGET

- Paid model calls are allowed only in cost-01, 06, 14 and 15. The total for all of them is **$10 at list price**. The shares are $1, $5, $3 and $1.
- Before each paid run, write its expected cost in the Spending table in `log.md`. After it, write the actual cost and the new total.
- Don't start a run that could pass the step's share or the total. If a share is too small, stop and report. Only the orchestrator moves money between steps, and nobody raises the $10.
- When a price is unknown, count it at the dearest row in `src/main/pricing.ts`.
- Use only the logins already on this Mac. Don't copy a login or a key anywhere, and don't buy credit.

## C-GIT

- One or more commits per step, with a plain sentence for a subject that ends in the step ID, such as `Keep a test run's log and print a receipt (cost-02)`.
- Don't push, tag, open a pull request or comment on an issue.
- Don't commit logs, transcripts or anything that holds a login. `test/fixtures/` output must be made from sample projects, not from real work.
