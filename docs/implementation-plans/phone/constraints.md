# Shared constraints

Each task file names the labels that apply to it.

## C-SETUP

- Node 22 (`.nvmrc`). A new worktree has no `node_modules`: run `npm ci` once.
- Don't touch other worktrees or branches. The [cost and context plan](../cost-and-context/index.md) is being built at the same time.

## C-CHECKS

Run every check through `"$HOME/.claude/skills/orchestrator/scripts/runlog" run --label "<step> <role>" --timeout <seconds> -- <command>` and cite the run ID. It's a tool for whoever builds the plan, and the app never mentions it.

| Check | Command | Timeout |
|---|---|---|
| One test file | `node --test --test-timeout=180000 test/<name>.test.cjs` | 300 |
| Types | `npm run typecheck` | 600 |
| Strings | `npm run check:locales` | 120 |
| Licences | `npm run check:licenses` | 300 |
| Build | `npm run build` | 900 |
| All tests | `npm run test:focused` | 1800 |
| The app starts | `node tools/smoke.cjs`, after a build | 300 |

A step is finished with its own tests, types and all tests passing. A step that changes screens, the main process or the build also builds and runs the smoke test. If a check failed before your change too, show that with a run on the starting commit.

## C-TESTS

- Tests are `node --test` files in `test/`, named `phone-<subject>.test.cjs`, and load TypeScript with `test/load-ts.cjs`. Write the failing test first.
- No test starts a real engine, uses the network beyond loopback, or reads or writes the real home folder. Use temporary folders, stand-in engines and a stand-in push service. Clean up processes and files.
- Pass times in. Don't wait for real ones.
- Demos of the built app are `tools/demo-*.cjs`, on `tools/app-driver.cjs` and `tools/demo-office.cjs`. A new one goes in `.github/workflows/ci.yml` and the Upkeep list in `docs/roadmap.md`.

## C-MODULES

- `src/main/index.ts`, `src/main/hive.ts`, `src/core/hookServer.ts` and `src/renderer/src/hooks/useHive.ts` come from upstream and are merged again later. New logic goes in the new files. Edits in those four are short calls.
- `src/shared/phone`, `src/core` and `src/main/phone` import nothing from Electron and don't use `import.meta`, so tests and the fixture can load them. Electron things (cipher, window state, idle time, paths) are passed in.
- `src/phone` imports `src/shared`, `src/locales`, `assets` and font files. It never imports code from `src/renderer` or `src/preload`.
- State files are written to a temporary name, flushed and renamed. A damaged one is set aside and logged, and never stops the app.

## C-SHARED-FILES

Both plans change these: `src/main/index.ts`, `src/main/hive.ts`, `src/preload/index.ts` and `index.d.ts`, `src/renderer/src/hooks/useHive.ts`, `SettingsModal.tsx`, `src/locales/`, `.github/workflows/ci.yml`, `docs/roadmap.md`, `docs/releasing.md`, `CHANGELOG.md`.

- Only a step with "yes" under "Shared files" in the index may edit them. The orchestrator runs one such step at a time **across both plans**.
- Before one starts, the orchestrator merges the newest finished `cost-and-context` into `phone`. After it's reviewed, `phone` goes into `cost-and-context` before the next cost step that edits them.
- Edit them last, in a commit of their own, after the new files work.
- Text for the phone app goes in one top-level block, `phone`, directly after `common` in `app.json`. Text that main shows goes in `native.phone`, as the first key of `native`. Cost work stays out of those two places, so Git can merge both.

## C-TRACKS

- Core owns everything that isn't listed in a track's file. The two tracks own different files, and neither edits the other's or core's.
- After checkpoint A, `src/shared/phone/protocol.ts`, `src/shared/phone/trust.ts` and `src/phone/platform/types.ts` are frozen. A change needs the orchestrator, lands in core first, and is announced to both tracks. New fixture commands and new text aren't changes to the contract.
- A track that needs a core change, including new text, writes it under "Asked of core" in its file and carries on with something else.

## C-SAFE

- With phone access off: no port is open, nothing is held, and the desktop looks and counts as it does now.
- A failure in phone code is caught and logged in one line. It never throws into a hook, a timer or the app's start, and agents keep working.
- **Nothing but a person's tap on "Allow once" is an allow.** An error, timeout, closed connection, restart or missing answer is no decision.
- Never log codes, keys, subscriptions, message text or command text.
- Agents run as the same user and can write any plain file. A file that isn't sealed can't grant anything.

## C-UNTRUSTED

- Check every field from the phone for type, size and range before using it. Never turn one into a path.
- Text from agents is plain text, never HTML or Markdown. A link opens only if it's `https`.
- Free text to the phone goes through `redactSecrets`, except an approval's action, which is shown whole or not at all.

## C-TEXT

- All 11 languages in `src/locales/`, Japanese first. Follow the tone that's there. Wording quoted in the [design](../../designs/phone.md) is the wording to use.
- Jokes go in `flavor.json`. What somebody is deciding is always written plainly.

## C-LOOK

Body text at least 16 px with a line height of 1.7. Buttons at least 44 px. No "…" on a page about one thing. Works at 320 px, at 200% text, with a screen reader and with reduced motion. The Enter that picks a kanji never sends (`src/shared/imeGuard.ts`).

## C-DEVICES

- Leave every device whose name starts with `ky-` or contains "Kanji" alone: don't start, change, erase or delete it. They belong to another project. Never run `simctl shutdown all`, `simctl erase all`, `simctl delete unavailable`, `adb kill-server`, or an `adb` command without `-s`.
- This Mac has no Java (`/usr/bin/java` is only Apple's stub), so `sdkmanager`, `avdmanager` and Gradle don't run. Don't install it.
- Shut down what you start.

## C-BUDGET

No step makes a paid model call, with two exceptions:

- phone-13's second run of S3, up to $1 of the $2 the user approved for that spike. S3 has used $0.04.
- The live approval check in phone-15, only after the user has agreed to its cost.

Write each expected and actual cost at list price in the Spending table in `log.md`. Use only the logins already on this Mac.

## C-GIT

- One or more commits a step, with a plain sentence for a subject that ends in the step ID, such as `Pair a phone with a code (phone-05)`.
- Don't push, tag, open a pull request or comment on an issue.
- Don't commit keys, certificates, codes or pictures of a real office. Tests make their own.
