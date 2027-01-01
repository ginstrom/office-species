# native-07: move the phone client into shared code

**Time box.** 90 min

Move the phone's logic out of the web app, so that both the old page and the new app use one copy. Nothing changes in how it behaves.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** nothing

## What to do

1. Move to `src/shared/phoneClient/` with `git mv`: `connection.ts`, `commands.ts`, `model.ts`, `routes.ts`, and the parts of `approval.ts` and `text.tsx` that don't touch React or the page.
2. Put `SavedPairing`, `SavedView`, `SavedPhone`, `PhonePrefs`, `PhoneStorage` and `withoutActions` in `src/shared/phoneClient/storage.ts`. The IndexedDB code stays in `src/phone/storage.ts`.
3. Replace `libsodium-wrappers` in `connection.ts` with `computeHandshakeProof` from `src/shared/phone/noise.ts`. Remove the package if nothing else uses it.
4. `model.ts` imports a type from `src/phone/platform`. Leave `mayPair` in the web app, so that shared code imports nothing from `src/phone`.
5. Shared code may not use `window`, `document`, `indexedDB`, `Blob` or `import.meta`. Add a test that reads the folder and refuses them, and imports from `src/phone`, `src/main` or `node:`.

## Files

- **Change or add:** `src/shared/phoneClient/*`, `src/phone/*` (imports), `test/phone-app*.test.cjs`, `relay/test/load-reconnect.mjs`, `tsconfig.*.json` if needed
- **Leave alone:** the wire format, the relay and the desktop

## Checks

- `node --test --test-timeout=180000 test/phone-app.test.cjs test/phone-app-commands.test.cjs test/phone-app-approval.test.cjs test/phone-app-screens.test.cjs test/phone-app-alerts.test.cjs`: same number of tests as before the step, all passing.
- `npm run typecheck`, `npm run build:phone`, `npm run test:focused`, `cd relay && npm test`: pass.
- `cd mobile && npm run typecheck` with a scratch import of `PhoneConnection`: passes. Don't commit the import.

## Done when

- The moved files show as renames, and no test lost an assertion.
- The boundary test fails when someone adds `window` to a shared file.

## Execution record

| Check | Run ID | Result |
|---|---|---|
| Five phone-app test files, before | 2924 | 170 tests, 170 pass |
| Boundary test, before the move | 2925 | fails: no shared folder |
| Boundary test, after | 2926 | 2 pass |
| `window` added to `routes.ts` (then removed) | 2934 | boundary test fails |
| Five phone-app test files, after | 2932 | 170 tests, 170 pass |
| `npm run typecheck` | 2927 | pass |
| `npm run build:phone` | 2928 | pass |
| `npm run check:locales` | 2929 | pass |
| `npm run check:licenses` | 2930 | pass |
| `mobile` typecheck with a scratch import | 2931 | pass; import not committed |
| `relay` typecheck and tests | 2933 | 99 pass |
| `npm run test:focused` | 2935 | 3076 pass, 7 skipped, 0 fail |

| Round | Found | Fixed | Disputed |
|---|---|---|---|
| 1 | Nothing independent pinned the auth proof; the boundary test missed three forms; the text check skipped the shared client (coordinator's decision to fix) | All three: libsodium comparison (mutation run 2938 fails, 2939 passes), boundary cases (2940 fails, 2941 passes), `check-locales.cjs` (2942 fails, 2943 passes) | None |

**Deviations and hand-off:**

- `approval.ts` moved whole: none of it touched React or the page. From `text.tsx`, `engineName` and the time
  formatting (now `timeText(at, language)`) are in `phoneClient/text.ts`; `useTime` and `Said` stay.
- `mayPair` is in the new `src/phone/mayPair.ts`, so that `model.ts` moves as a rename.
- `connection.ts` can't name `Blob`, so it takes anything with `arrayBuffer()`. No test feeds it one.
- `libsodium-wrappers` is still a development dependency: `test/phone-noise-vectors.test.cjs` uses it as the
  independent implementation. `@types/libsodium-wrappers` is gone.
- Tests outside `phone-app*` (`phone-commands`, `phone-fixture`, `phone-relay-client`, `phone-sessions`,
  `phone-wiring`) changed too: paths only. The boundary test is the new `test/phone-app-shared.test.cjs`.
- After review, `tools/check-locales.cjs` reads `src/shared/phoneClient/` as it does `src/phone/`. Nothing there was flagged.
- For native-12: import from `src/shared/phoneClient/`. The app supplies `PhoneStorage` (`storage.ts`),
  `ConnectionDeps` (`socket`, `fetch`, `clock`, `reload` and so on) and `newId` for `PhoneCommands`. The shared
  code uses `TextEncoder`, `TextDecoder` with `fatal`, `URL`, `Intl.DateTimeFormat` and
  `crypto.getRandomValues`. Only types were checked in `mobile/`: nothing was bundled with Metro or run on a phone.
