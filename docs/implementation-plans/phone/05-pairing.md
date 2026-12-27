# phone-05: Phones and pairing

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** the sealed record of phones, their permissions and keys, and the codes that let one in.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SAFE`, `C-UNTRUSTED`, `C-GIT`. [contracts.md](contracts.md): P6, and P1 for the limits and the four digits.

## Requirements

From the [design](../../designs/phone.md), 4.1 and 5.4:

- A code is 8 digits, works once, for two minutes and five tries, and only one exists at a time. Wrong and expired get the same answer.
- Nothing pairs without the desktop's confirmation. The desktop and the phone show the same four digits.
- A new phone can read. `command` and `approve` start off. `approve` needs `command`, and taking `command` away takes both.
- At most 5 phones.
- `<userData>/phone/`, folder 0700 and files 0600. `office.json` (on or off, address, port, office ID, certificate source) isn't sealed. `secrets.json` is.
- An envelope that doesn't open is not a phone. A damaged file is set aside, and the state becomes `damaged`, which turns phone access off.
- If the system can't really encrypt, the state is `no-sealing` and nothing is saved. On Linux, that includes `safeStorage.getSelectedStorageBackend()` being `basic_text`.

## Dependencies

- **phone-01:** `makeChain` gives the values in `PhoneKeys.chain`.
- **phone-04:** types and limits.
- **Existing:** `createSealedStore` in `src/main/sealedStore.ts`, and `SecretUse` in `src/core/sealedSecrets.ts`.

## Guidance

- `src/main/phone/devices.ts`. Use `createSealedStore` with files of its own in the phone folder.
- Add a use, `{ kind: 'phone' }`, to `SecretUse` and `cleanUse`, so a value from the integrations' store can't be put here, or one from here there. `sealedSecrets.ts` has an upstream origin, so keep that edit to those lines.
- Keep **all phones in one sealed value** (`phone:devices`) and the keys in another (`phone:keys`). With one value for each phone, an agent could delete or bring back a single one. Values may be 64 KB.
- While the app runs, memory is the truth and the file follows it. A changed file isn't read again.
- **Putting back a whole old file** could bring back a removed phone after a restart. Look for a cheap way to notice, such as a counter in something the agent can't write. If there isn't one, write down what remains, for phone-15's guide (D4 in the [index](index.md)).
- Compare codes in constant time. The request ID is random. `tryCode` counts a try before it checks. Five wrong tries end the code.
- `lastSeen` is saved at most once a minute.
- Log that a phone was paired, renamed, permitted or removed, with its ID only.

**From phone-04:** device IDs must fit `readFromPhone` (8 to 64 of `A-Za-z0-9_-`), and a public key is exactly 122 base64url characters (P1 in contracts.md).

**Not here:** the settings screen (phone-10), and closing connections (phone-06, from `onChange`).

## Verification

`test/phone-devices.test.cjs`, with a test cipher:

- **A4:** a code used twice, late, replaced, or guessed five times. Confirming a request that was declined or replaced. A sixth phone.
- Permission rules. A removed phone isn't in the file.
- An envelope copied from an integrations' store, and the other way round, opens nothing. So does one with its name or use changed.
- A cut, empty and non-JSON file. File modes. No private value in any log line.
- `no-sealing` saves nothing, in any function.

Then types and all tests. The existing sealed store tests have to pass unchanged.

## Done when

- [x] The tests above pass
- [x] What's left of D4 is recorded
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| `test/phone-devices.test.cjs` before `devices.ts` | #425 | fails, no module |
| the same, two tests for loading before `setKeys` and `removeAll` | #428 | 2 fail, 29 pass |
| `test/phone-devices.test.cjs` | #429 | 31 pass |
| review round 1, new tests before the fixes for B2, B3, N1, N4, N5 | #475 | 10 fail |
| the same before the B1 fix | #476 | the 2 forged key files open, 42 pass |
| after review round 1: phone tests, sealed store tests, typecheck | #477, #478, #479 | 44 pass, 13 pass, pass |
| `npm run test:focused` after review round 1 | #481 | 1521 pass, 7 skipped |
| `test/app-key-guard.test.cjs`, the sealed store's existing tests, unchanged | #430 | 13 pass |
| `npm run typecheck` | #431 | pass |
| `npm run test:focused` at 84a8c36 (reviewer) | #461 | 1508 pass, 7 skipped |
| `npm run build` | #438 | pass |
| `node tools/smoke.cjs` | #440 | pass |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 4 blocking (forged key file on Linux, older devices value, unsaved removals, `office.json` unowned), 5 minor | all 9 | none |

Deviations:

- The tests were written together and seen failing on the missing module, not one behavior at a time.
- A file with only one of the two values, or `{}`, counts as damaged: the app always writes both.
- `createDeviceStore` takes `backend`, so the store stays Electron free.
- `office.json`, named in the requirements, isn't written here. phone-10 owns it, and its task file and P6 say so.
- `removeAll` returns a boolean and `endCode` is new, both in P6.

Hand-off:

- Signatures and behaviors added to P6 are in [contracts.md](contracts.md). Notes are in phone-06, 10 and 15.
- D4, what remains: a whole older `secrets.json`, put back, is taken at the next start. And a same-user program that can read an unlocked keyring can seal its own file.
- The Linux check relies on Chromium sealing the same text to the same bytes. If an Electron upgrade changes that, every start reads `damaged`.
