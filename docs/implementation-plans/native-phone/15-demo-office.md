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

| Check | Run ID | Result |
|---|---|---|

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
