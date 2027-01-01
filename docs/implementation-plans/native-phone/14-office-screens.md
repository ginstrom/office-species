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

First half done: items 1 to 4 and 6, and the colors of 7. Left: settings (5), the faces and images of 7, the screenshots, and the Pixel 8 measurement.

| Check | Run ID | Result |
|---|---|---|
| Mobile tests | 3568 | 340 passed |
| Mobile typecheck | 3569 | passed |
| Root typecheck | 3570 | passed |
| check:locales | 3575 | passed |
| Mobile check:package | 3576 | passed |

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**

- **Hidden characters.** `src/phone/text.tsx` doesn't mark any. The web page marks them with `src/shared/showAction.ts`, which needs `Intl.Segmenter`, and Hermes has none. `mobile/src/parts/marks.ts` marks direction-changing and invisible characters itself, and leaves full-width spaces, emoji and Japanese name variants alone. Phase 6 has to solve this for an approval's action.
- **Approval page.** A view-only phone isn't sent the tool or the action, so the page says who asks, the engine and when.
- **Left out.** The web page's banner about a held request on every page (it is on home and on the job's and agent's pages), and "Open here" for `replaced`, which needs `front` and so a `LiveOffice`.
- **Update in place.** `heldStill` keeps the view while a finger is on the page, for at most 10 seconds. `maintainVisibleContentPosition` keeps the scroll position. Jest can't lay out a list, so check the scroll position on a device. With no finger down and the page at the top, a new need still moves the rows below it.
- **Also changed:** `userInterfaceStyle: 'automatic'` in `mobile/app.config.ts`, for dark mode, and two more paths in `mobile-ci.yml`, because the tests read the old web page and the fixture.
- **For native-13:** put `<OfficePages source={connection} />` (`mobile/src/screens/OfficePages.tsx`) inside the `NavigationContainer` in `App.tsx` when the phone is paired. `App.tsx` still shows the placeholder. `OfficePages` needs `startI18n()` and a `SafeAreaProvider`, and changes to the office's language itself. Pairing, `storage` `kept` and `unreadable`, and `removed` without a snapshot are for the app around it.
- **For settings:** add `Settings` to `Pages` in `mobile/src/screens/routes.ts` and to the stack in `OfficePages.tsx`, with a button in home's header. `OfficeContext` holds only an `OfficeSource`, so pass `forget` in as a prop of `OfficePages`.
- **For the faces:** rows already get `character` on lines of kind `who` (`Lines` in `mobile/src/parts/Page.tsx`), which ignores it today. Home's empty line, and the agent and question pages, draw the name with `Words`.
- **Parts:** `Page`, `Row`, `Notice` in `parts/Page.tsx`; `Words`, `Tag`, `useWords`, `useTime` in `parts/words.tsx`; `palettes`, `sizes`, `useColors`, `DIM` in `parts/theme.ts`. Office text always goes through `Words` or `Row`.
