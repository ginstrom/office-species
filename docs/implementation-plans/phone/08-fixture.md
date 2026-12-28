# phone-08: The fixture

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** a command that runs the real server and phone app with a made-up office, for phone-09 and both tracks. It uses no agent, no model and no money.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SAFE`, `C-GIT`. [contracts.md](contracts.md): P12, which is this step's specification, and P6 to P8.

## Requirements

From the [design](../../designs/phone.md), 5.10: it can drop connections, delay outcomes, change or withdraw a request, remove the phone, pretend to sleep, and restart with a new run ID.

## Dependencies

phone-05's `DeviceStore`, phone-06's `PhoneServer`, phone-07's view, and phone-01's `makeChain`. The app's files are in `out/phone`, which phone-09 builds. Until then, serve one plain page that says so.

## Guidance

- `tools/phone-fixture/serve.cjs`, `office.cjs` (the made-up office) and `README.md` (one page). It loads TypeScript with `test/load-ts.cjs` and needs no Electron.
- **Only the office is made up.** Server, pairing, view and protocol are the real ones. Feed the view a real `JobBook`, `Attention` and `ControlRegistry`, and make things happen through them, so its behavior can't drift from the app's.
- The office has everything the screens need: Japanese and English titles, one of 120 characters, a long path, a job in each stage, a job cut off by a restart, a question with choices, and an agent with an engine that has no hooks. `--lang` picks the language.
- In `--state`, sealing uses a random key kept beside the files. That's fine for a fixture and nowhere else. Say so in the file.
- It refuses a public address, and binds only where it's told.
- The control port is on 127.0.0.1. It refuses a request with an `Origin` header, so a web page can't drive it.
- `restart` makes a new run ID in the same process, and reads its files again.
- It stops cleanly on Ctrl+C and SIGTERM.
- Leave the commands marked "from 11", "from 12" and "from 14" out. Answer them with "not built yet".

**From phone-02:** call `bindHumanAnswers({ hive })` with the fixture's own `HiveManager` before anything answers, or every answer is `gone` (contract P4).

## Verification

- `test/phone-fixture.test.cjs`: start it, pair a small Node client, and try each command that this step builds. After each, `state` equals what the client has. It exits when told, and leaves no process.
- By hand: open its address in a desktop browser with a certificate exception.

Then all tests.

## Done when

- [x] Every command of this step works, and the README has an example for the simulator and the emulator
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline types, all tests (ce4122f) | #590, #591 | pass; 1633 of 1640, 7 skipped |
| New tests before the fixture | #598 | fail, all 16 (no fixture) |
| `test/phone-fixture.test.cjs` | #614 | 16 pass |
| Types | #615 | pass |
| All tests | #616 | 1649 of 1656 pass, 7 skipped |
| By hand on 127.0.0.1: the page, a command, an `Origin` refused, both ports on loopback only, Ctrl+C | `hand.sh` run | pass, with `curl -k` in place of a desktop browser |
| PEM rule, asked for with this step and committed apart: new test before, after; types; all tests | #619, #620, #621, #624 | fail (mirror 6.2 s for 1,000,000 characters, under load), pass; pass; 1649 of 1656 pass |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |

Deviations:

- The page was opened with `curl -k`, not a desktop browser.
- `state` also answers `url`, `setupUrl`, `server` (the server's status) and `waiting`.
- `restart` does what a start of the app does: work under way is cut off and controls are gone.
- `drop` and `silence` wrap `ws`'s `handleUpgrade`, as the server has no method for them.
- Neither the simulator nor the emulator was run; the README's `simctl` and `adb` lines are for the tracks to confirm.

Hand-off:

**From phone-06** (P8 in contracts.md): pass `interfaces` to stand for `--vpn` (the bind address on a `utun` name; without it, on any other name). `setup` returns a Promise. `confirm`, `remove` and `permit` on the store reach connected phones by themselves; after `decline`, call `check()` or wait a second. `silence` and `drop` have no method on the server.
