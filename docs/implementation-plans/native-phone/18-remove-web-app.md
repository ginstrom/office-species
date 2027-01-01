# native-18: remove the old web app

**Time box.** 90 min

Delete what the native app replaces.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-17 with no open fault

## What to do

1. Write down the commit before this step in `index.md`: phases 4 to 6 port the command and approval screens from there.
2. Delete `src/phone/`, `vite.phone.config.ts`, `build:phone`, `relay/feasibility/`, the service worker and the tests of the page. First check that each assertion about logic exists in a test of `src/shared/phoneClient`.
3. Delete `tools/phone-ios` and `tools/phone-android` if they only drive a browser. Change `tools/phone-fixture` to serve the native app.
4. Leave `web-push` and `alerts.ts` for phase 3, which replaces the sending part.
5. Remove texts that nothing uses any more, and the web app's packages.
6. Mark the replaced parts in `docs/phone.md` and the earlier plan. User guides wait for phase 7.

## Files

- **Change or add:** the paths above, `package.json`, `.github/workflows/*`, `tsconfig.web.json`, `docs/phone.md`
- **Leave alone:** `src/main/phone/alerts.ts`, `src/shared/phoneClient/{commands,approval}.ts` and their tests

## Checks

- All of `C-CHECKS`, and `node tools/smoke.cjs` after a build.
- `git grep -n "src/phone/\|build:phone\|IndexedDB"` finds only history in `docs/`.

## Done when

- No test of shared logic was lost. The record lists each deleted test file and where its assertions are now.

## Execution record

| Check | Run ID | Result |
|---|---|---|

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
