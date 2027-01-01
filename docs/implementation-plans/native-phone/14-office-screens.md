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

Done: items 1 to 7 in code, and a first look on both systems. Left: the fixes from that look haven't been seen on a device, the rest of the screenshots, the scroll on iOS, and the Pixel 8 measurement (native-17). See "Device check" below.

| Check (on the commit with the settings page) | Run ID | Result |
|---|---|---|
| Mobile tests | 3618 | 371 passed |
| Mobile typecheck, licenses, check:package | 3624, 3625, 3626 | passed |
| Root typecheck, check:locales, check:licenses | 3619, 3621, 3623 | passed |
| Root tests of the faces, the license list and the texts | 3627 | passed |
| Without the guard against a double press, its test fails | 3617 | failed, as it should |
| The tests for the status bar and the forget question, before the fixes | 3648 | failed; the status bar's for the wrong reason, so again without the fix: 3663 |

| Round | Found | Fixed | Disputed |
|---|---|---|---|
| 1 | B1 to B4, N1 to N6, three things from the screenshots | all but N6; see "Review round 1" | none |

**Deviations and hand-off:**

- **Hidden characters.** `src/phone/text.tsx` doesn't mark any. The web page marks them with `src/shared/showAction.ts`, which needs `Intl.Segmenter`, and Hermes has none. `mobile/src/parts/marks.ts` marks direction-changing and invisible characters itself, and leaves full-width spaces, emoji and Japanese name variants alone. Phase 6 has to solve this for an approval's action.
- **Approval page.** A view-only phone isn't sent the tool or the action, so the page says who asks, the engine and when.
- **Left out.** The web page's banner about a held request on every page (it is on home and on the job's and agent's pages), and "Open here" for `replaced`, which needs `front` and so a `LiveOffice`.
- **Update in place.** `heldStill` keeps the view while a finger is on the page, for at most 10 seconds. `maintainVisibleContentPosition` keeps the scroll position. Jest can't lay out a list, so check the scroll position on a device. With no finger down and the page at the top, a new need still moves the rows below it.
- **Also changed:** `userInterfaceStyle: 'automatic'` in `mobile/app.config.ts`, for dark mode, and two more paths in `mobile-ci.yml`, because the tests read the old web page and the fixture.
- **For native-13:** put `<OfficePages source={connection} forget={() => connection.forget()} />` (`mobile/src/screens/OfficePages.tsx`) inside the `NavigationContainer` in `App.tsx` when the phone is paired. `App.tsx` still shows the placeholder. `OfficePages` needs `startI18n()` and a `SafeAreaProvider`, and changes to the office's language itself. Pairing, `storage` `kept` and `unreadable`, and `removed` without a snapshot are for the app around it.
- **Settings** (`mobile/src/screens/Settings.tsx`, `Licenses.tsx`). `forget` is a required prop of `OfficePages`; null hides that part, for the demo office. When it works, `device` becomes null and the app around the pages has to take them away.
- **The computer's name.** The phone is never told one: `PhoneView.name` is the phone's own. The settings and the question before forgetting name the office instead, and the settings also show the phone's name, which the computer lists it by.
- **When forgetting fails**, `PhoneConnection.forget` doesn't reject: it sets `storage` to `kept`, and the page says so from that. These words show only while the phone is still paired, so they say that and to try again. **For native-13:** if the list of pairings was written and deleting the rest failed, `device` is null and these pages are gone. The app around them then has to show `kept` itself: something about the office is still saved, and the next start tries to delete it.
- **Licenses.** `npm test` writes the list first; `npx jest` alone uses an old one or none. It now has `own`: the app, the upstream code and the art from `assets/LICENSES.json`. Libraries from CocoaPods and Gradle are still not in it.
- **Device check.** `mobile/test/device/PagesCheck.tsx`, built as in native-12's record with `export { default } from './test/device/PagesCheck';` in the scratch copy's `App.tsx`. It needs `test/device/office.json` (not in git): run `node test/fakes/office.cjs <file>` and keep `{ en: en.snapshot, ja: ja.snapshot }` of it. Write commands, one a line, to `n14-do` in the app's cache folder, and read `n14-log` there; the commands are in the file.
- **It isn't in the app.** `test/app-only.test.ts` follows the imports from `index.ts` and finds nothing of `test/`; with an import of the check in `App.tsx` it fails (#3636, #3637). Release bundles of the real app for both systems have no source from `test/` and no `n14-do` (#3638, #3639). Without the ungitted `office.json` such a build would also stop.
- **Seen and fixed, not yet seen on a device again:** on Android in light mode the status bar was white on cream (now `statusBarStyle` in `OfficePages`; the stack of native-13 needs the same). The question before forgetting opened mostly below the screen on both systems (now `ShowPart` in `parts/Page.tsx` scrolls to it once it is laid out).
- **Seen and left:** on Android with three buttons, changing between light and dark while the app is open leaves the old bar behind the buttons until the next start. The title, the history's times and the Japanese job header are changed since (see "Review round 1").
- **Times on the Android 15 emulator, on a busy Mac** (text of the snapshot to the second frame after the commit): fixture 82 ms; 1,400 jobs, 1.26 million characters, English, 190 to 269 ms in four runs; Japanese, 1.02 million, 199 ms; empty 29 ms. The simulator: fixture 33 ms. Eight fast swipes: 260 frames, 16% late, median 27 ms, 99th percentile 150 ms, JavaScript busy for 169 ms at most. The check now makes 780 jobs, for about 700 KB.
- **Place kept, Android:** with 11 updates in 6 seconds, six of them new rows above, the first row moved by 0.4 points (153.9 to 153.5). After swipes during updates, two screenshots some seconds apart show the rows in the same place.
- **Faces.** `tools/phone-faces.cjs` makes `mobile/assets/faces` from `assets/sprites`, for densities 1 to 4. Run it after a sprite changes; `test/phone-faces.test.cjs` fails on old files. Lines of kind `who`, and `Who` in `parts/Page.tsx`, draw the face.
- **Parts:** `Page`, `Row`, `Notice` in `parts/Page.tsx`; `Words`, `Tag`, `useWords`, `useTime` in `parts/words.tsx`; `palettes`, `sizes`, `useColors`, `DIM` in `parts/theme.ts`. Office text always goes through `Words` or `Row`.

### Review round 1

| Finding | State | Commit |
|---|---|---|
| B1 a tag didn't mark hidden characters | Fixed. A test puts U+202E in every text field and goes through every page, home with more, and the settings. It doesn't open the question before forgetting | 9e965e2 |
| B2 the reason a request went | Fixed with `reasonFor`. The page keeps the asking agent, also through a moment without a snapshot | 8e6776f |
| B3 `forgetFailed` | Fixed, both languages. What native-13 has to show is above | a874ad9 |
| B4 cost of hidden characters | Fixed: neighbors are one mark (`U+200B ×2000`; past four runs `+N`). After 20 marks the codes go on in the text in brackets, so nothing is left out. Not measured on a phone | 5c4f5ab |
| N1 surrogates, accents, flags | Fixed: more than three accents on a letter are marked, and only the three real flags with hidden letters stay whole | deff0a7 |
| N2 ten seconds in all | Fixed: counted from the first touch | 8b28da7 |
| N3 `limited` | Fixed: names both causes | a874ad9 |
| N4 an agent's text | Fixed: `Said` in `parts/words.tsx`, or `said` on a line of a row: an edge, and "Written by an agent: …" to a screen reader. For results, links, replies, questions with their options, work and pieces' titles. Not for job and card titles, or a piece's title inside a sentence of the history | b31708c |
| N5 "sends nothing" can fail | Fixed: the pages get a source with `send` and `commands.send` that keeps what was sent, and a second test has a page that sends | 60a8bc9 |
| N6 desktop tests on a native-14 commit | Done on 6e1ffd2 and on e006d5a | |
| Header title | Fixed, not seen on a device: grows to 1.4 times, as the settings button does | 7870b7e |
| Times in a job's history | Fixed, not seen on a device | 7870b7e |
| 案件 in the Japanese job header | Fixed | 7870b7e |

| Check | Run ID | Result |
|---|---|---|
| New tests before the fixes: B1 to B4, N4, screenshot items | 3708 | failed, as they should |
| The same for N1, N2, B3, N3 | 3716 | failed, as they should |
| Marks, approval and office tests (content of 5c4f5ab) | 3715 | passed |
| Marks, office and settings tests (content of a874ad9) | 3719 | passed; 3717 before it failed, because Babel rewrites a regular expression and its `source` can't be used again |
| Tests of what is set apart (content of b31708c) | 3721 | 5 passed; 3720 before it ran on old generated texts |
| Header and screen tests, mobile typecheck (content of 7870b7e, but for two names in `screens.test.tsx`) | 3722, 3723 | passed |
| With an unmarked tag and a send put in, the tests for B1 and N5 | 3726 | both failed, as they should |

### Review round 2

Of `6e1ffd2`: one blocking finding. The fixes of round 1 hold.

| Finding | State |
|---|---|
| R2-1, blocking: a time of yesterday was shown without its date, as if it were today's | Fixed: whoever shows a time is drawn again at midnight and when the app comes back |
| 1, a request whose time had run out still looked live | Fixed: it says so, by the computer's clock |
| 2, "This answers only one of them" on a page that can't answer | Fixed: `phone.app.same` has the count only |
| 3, a question or card without words made an empty box | Fixed |
| 4, two quick presses opened a page twice | Fixed: `openPage` in `routes.ts` |
| 5, a forgotten office's bear was still named | Fixed |
| 6, an agent called `constructor`, and a stop without a name | Fixed |

Each has a test in `mobile/test/review-2.test.tsx`, which failed before, but for the stop without a name. New since: `office.leftQuestions` of native-16 has its words, on home and on the page of a question that wasn't sent.

### Final checks

On `e006d5a`, with native-11 and native-16 merged, on the Omarchy machine. It has no run log: the commit stands for the run.

| Check | Result |
|---|---|
| `test:focused`, in four shards | 3543 pass, 7 skipped, 0 fail |
| Root `typecheck`, `check:locales`, `build` | pass |
| `mobile/`: `typecheck`, `npm test`, `check:package`, `check:licenses` | pass, 407 tests |

**New screenshots,** on an Android 15 emulator with `PagesCheck`: home, three jobs, agent, question, approval and settings, in English and Japanese; the same in dark mode with the largest text, and without a connection. The bar can be read, the title and the times are as meant, and the question before forgetting is whole in view, also with the largest text. Not seen: mode `limited`, and iOS (issue #94).
