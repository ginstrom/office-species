# phone-04: Protocol and seam

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** write down the messages, their checks and the limits, and the interface that the two platform tracks build on.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-TRACKS`, `C-UNTRUSTED`, `C-GIT`. [contracts.md](contracts.md): P1 and P2, which are this step's specification.

## Requirements

From the [design](../../designs/phone.md), 5.5, 5.6 and 5.9. The office trusts nothing from the phone, and the phone shows nothing that doesn't fit the protocol. Both ends share one definition. At checkpoint A these files are frozen, because two agents build on them at once.

## Dependencies

phone-02's `HumanQARef` in `src/shared/humanAsk.ts`, and `src/shared/attention.ts` from phone-03. If phone-03 isn't there yet, add that types file yourself exactly as in P7, and tell the orchestrator.

## Guidance

- `src/shared/phone/protocol.ts` and `limits.ts`, with no I/O and no imports but types and `src/shared`. It runs in a browser and in Node, so `signedText` returns text and nobody hashes in there.
- `readFromPhone` is strict: unknown types, extra-long text, numbers out of range, a `chosen` that isn't small whole numbers, and an `id` that isn't 8 to 64 characters of `A-Za-z0-9_-` give null. It builds a new object from known fields and never passes the input on.
- `readFromOffice` may be looser about text, but it has to refuse what would break a screen.
- `src/shared/phone/trust.ts`, `src/phone/platform/types.ts`, and working placeholders: `platform/browser.ts` (`kind: 'other'`), and `ios.ts`, `ios.css`, `android.ts`, `android.css`, `trust-ios.ts` and `trust-android.ts`. The iOS and Android ones behave as the browser one does, with the right `kind`, file name and type, and the steps from `StepId` in order. The tracks replace what's inside.
- iOS's `install()` placeholder already tells a Home Screen app from a Safari tab, since phone-09's pairing depends on it.
- Add `src/phone/**/*` to `tsconfig.web.json`.

## Verification

`test/phone-protocol.test.cjs`:

- Every message in both unions goes through and comes out equal. Each field, missing or wrong, gives null.
- `__proto__`, very deep objects, 64 KB of text, and an array where an object belongs.
- `signedText` for a fixed example, as a constant in the test, so a change can't go unnoticed.
- Every `StepId` appears in its platform's steps or remove steps.

Then types and all tests.

## Done when

- [x] P1 and P2 in code match `contracts.md` exactly
- [x] The placeholders compile for both `tsconfig`s
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Merge of origin/main (2474f62): types, all tests, strings | #382, #383, #386 | passed, 1452 passed and 7 skipped, passed |
| `phone-protocol` before the modules existed | #388, #392 | failed: modules missing |
| `phone-protocol` | #393 | 18 passed |
| Types, both `tsconfig`s | #394 | passed |
| All tests | #395 | 1470 passed, 7 skipped |
| Review round 1: a blank `askedAt` before the fix | #408 | failed |
| The three phone-04 test files | #407 | 25 passed |
| Review round 1: types, all tests | #409, #410 | passed, 1477 passed and 7 skipped |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 4: core's test locked in the tracks' placeholder behavior; a blank `askedAt` refused; an unused import; a misleading name | 4 | none |

Deviations:

- `src/shared/phone/read.ts` is new: small typed checks that both readers are built from. TypeScript then asks for every field and enum value of the types.
- Both readers return a new object, not only `readFromPhone`.
- `test/load-ts.cjs` skips `.css` imports, so tests can load a platform file.
- Limits the contract didn't give (lengths of names, lists, keys) are now in P1.

Hand-off:

- phone-05, 07, 11, 13 and both tracks have a note in their own files.
- phone-09: `<html data-platform>` is the app's to set; nothing sets it yet.
