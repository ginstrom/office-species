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

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
