# native-14: show the office, read-only

**Time box.** 90 min

Build the office's pages in the app from what the connection already receives.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-SECRETS`, `C-VIEW-ONLY`, `C-TEXT`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-12. It can run beside native-13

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

1. **Pages:** home (what needs you, cut off, in progress, finished), job, agent, question and settings. Take the lists from `homeLists`, `jobHeld`, `nameOf` and `questionOf` in `src/shared/phoneClient/model.ts`. Don't write that logic again.
2. **Nothing can be sent.** A question or an approval says what it is about and "Answer this on your computer".
3. **Old content.** When the app isn't connected, show when it last was and dim the page. Show `office.left` as the web page does.
4. **Update in place.** A change must not move the page under a finger or lose the scroll position. Long lists use `FlatList`.
5. **Settings:** the computer's name, what this phone can do (`mode`), languages follow the office, forget this computer, licenses, version. Forgetting deletes the record, the view and the keys.
6. **Text** is plain and can be selected where copying helps. Mark hidden characters. Links aren't made from office text. A job's `link` is shown as text.
7. **Look:** the office's colors and the characters' faces, light and dark. Screens for approvals come in phase 6 and look different on purpose.

## Files

- **Change or add:** `mobile/src/screens/*`, `mobile/src/parts/*`, `mobile/assets/*` with its entries in `assets/LICENSES.json`, `src/locales/{en,ja}/app.json`
- **Leave alone:** `src/shared/phoneClient/model.ts`, unless a test there proves a fault

## Checks

- Screen tests with the fixture office in English and Japanese: every page, an empty office, a job that is gone, 700 KB of jobs, text with direction-changing characters.
- No pressable control on any page calls `send`. A test goes through all of them.
- On the emulator and the simulator, screenshots of each page in light, dark and the largest text.
- A 700 KB office scrolls without a visible stall on the Pixel 8. Record the time from welcome to first paint.

## Done when

- The pages show the same facts as the old web page for the same snapshot.
- After "Forget", the phone holds nothing about the office.

## Execution record

| Check | Run ID | Result |
|---|---|---|

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
