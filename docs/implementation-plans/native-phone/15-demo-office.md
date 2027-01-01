# native-15: add a demo office

**Time box.** 90 min

Give people without a computer at hand, and Apple's reviewers, a made-up office to look at.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-VIEW-ONLY`, `C-TEXT`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-14

## Contracts

**X6: what the app's screens read** (`mobile/src/office.ts`)

```ts
export interface OfficeSource { view(): PhoneView; subscribe(cb: () => void): () => void }
export interface LiveOffice extends OfficeSource {
  stageInvitation(i: RelayInvitation | null, error?: string | null): void;
  confirmConnect(): void; cancelPairing(): void; front(visible: boolean): void; forget(): Promise<void>;
}
```

`PhoneConnection` is a `LiveOffice`. The demo office is an `OfficeSource`. Screens take an `OfficeSource` and don't know which one it is.

## What to do

1. A script writes the fixture office (`tools/phone-fixture/office.cjs`) into `mobile/src/demo/{en,ja}.json`. A test fails when the files are out of date or don't pass `readFromOffice`.
2. `DemoOffice` is an `OfficeSource`. It plays a few prepared changes, such as a job being finished, so that the office looks alive.
3. Every page shows "Demo: this office is made up", with a way out. Nothing in the demo touches the network, the keys or the saved pairing.
4. The demo is offered on the first screen, and in settings when a computer is paired.
5. Leave room for phases 4 to 6: reviewers must be able to try answering and approving there.

## Files

- **Change or add:** `mobile/src/demo/*`, the first screen, `tools/` (one script)
- **Leave alone:** the live connection

## Checks

- Screen tests: into the demo and out again, with and without a pairing. The saved pairing is byte for byte the same.
- A test replaces `fetch`, `WebSocket` and the keys with ones that throw, and the whole demo still works.

## Done when

- The demo works in airplane mode on a phone that has never been paired.

## Execution record

Checks on `3ebd7f8`, which has every other finished step merged, on the Omarchy machine. It has no run log: the commit stands for the run.

| Check | Result |
|---|---|
| `test:focused`, in four shards | 3,548 passed, 0 failed, 7 skipped |
| Root `typecheck`, `check:locales`, `build` | pass |
| `mobile/`: `typecheck`, `npm test`, `check:package`, `check:licenses` | pass, 520 tests |
| Android 15 emulator, airplane mode, app just installed and never paired (`355d332`) | the demo opens, its jobs end at their times, and it can be left. In English, and in Japanese with the text at twice the size. No errors in the log |

| Round | Found | Fixed | Answered |
|---|---|---|---|
| 1, of `a37ab4f` | 7, one blocking | 1 to 5 and 7 | 6, below |

**Review**

1. **Blocking:** a job was delivered while its only piece was dropped, another ended with a reason written for a different job, and every result linked the fixture's very long test path. Whoever has the work now says it's done before the bear hands it over, and each job has its own words. A test fails if a delivered job has an unfinished piece.
2. The demo said "Connected" and "The office on your computer". There is no computer, so it says neither (`MadeUp` in `mobile/src/office.ts`).
3. A screen reader is told that it is a demo when it opens.
4. With the largest text the bar took most of a small screen. It is one line now, or two, and its text grows by up to 1.4 times, as in the system's bar.
5. The script made folders in the real `~/.codex`. It now has a home folder of its own.
6. Room for phases 4 to 6: see below.
7. The tests now open every kind of page while the story plays.

**Deviations and hand-off:**

- **The script.** `tools/phone-demo-office.cjs` writes the two files, and `--check` says whether they are current. IDs and times are fixed in the files; `openDemo` moves the times to now. The story is in `STORY`: jobs end 15, 50 and 90 seconds after the demo opens, and then nothing more happens.
- **Left out:** the fixture's job with very long text, which is there to test the layout.
- **The demo's language** is the app's when it opens. Settings there don't offer to forget the computer, scan a code or open the demo.
- **Phases 4 to 6.** Changes go through `show` in `mobile/src/demo/office.ts`, so an answer can go the same way. Two things are missing: each step of the story replaces the whole office, so a later step would undo an answer, and the approval was recorded for a phone that can't approve, so what it asks for isn't in it. Record it again with that permission, and make the steps changes rather than whole offices.
- **Not seen:** TalkBack and VoiceOver, an iPhone, and the largest text on a small iPhone.
