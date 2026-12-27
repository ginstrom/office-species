# phone-14: Approval screens

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** the page on the phone where you read a request and answer it, and the card on the desktop that shows it's being held.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SHARED-FILES`, `C-SAFE`, `C-UNTRUSTED`, `C-TEXT`, `C-LOOK`, `C-GIT`. [contracts.md](contracts.md): P1, P10, P12. The [design](../../designs/phone.md), section 4.5, for the order and wording.

## Requirements

**On the phone,** in this order:

1. Who's asking, with the engine and the workspace's full path. A sub agent is "a helper of" its parent.
2. **The exact action:** the full command, the file with old and new text, or the tool with all its input. Invisible and direction-changing characters are shown as codes.
3. What it means, in the app's sentence for that kind of tool. Never from a model.
4. The agent's own reason, marked as the agent's words. Claude's and Codex's `description` is one of these.
5. How long the phone can still answer.
6. 「一度だけ許可」 and 「拒否」.

- **Allow turns on once the end of the action has been on screen,** and never within a second of the page appearing or changing. There's no answer button in a list or an alert.
- After the tap: 「エンジンに渡しました」, then applied, answered at the desk first, or not known. The ハンコ is stamped at applied, not at the tap. It never says that the tool succeeded.
- If `same` is more than 1, the page says how many identical requests are waiting, and that this answers one of them.
- A request that can only be answered at the desk is listed with its reason and no buttons. When you come back to the desk, an open page says so and its buttons go.
- A phone without `approve` sees that somebody is waiting, and not what for.

**On the desktop,** a card shows a held request with the exact action and one button, 「ターミナルで答える」, which releases it and opens that agent's terminal. There's no Allow or Deny there (D6 in the [index](index.md)). If the orchestrator says the user wants them, add them through the same `answer`.

## Dependencies

phone-13's `ApprovalDesk`, `approval:list`, `approval:release` and `approval:changed`. phone-12's gate runs `approve`, and shows outcomes. phone-07 fills `approvals`.

## Guidance

- `src/phone/screens/Approval.tsx`, and *new* `src/shared/showAction.ts`, which turns a tool and its input into lines to show, for both screens. Bidirectional controls, zero-width characters, other control characters and lookalike spaces become codes such as `U+202E`. A field it doesn't know is still shown, with its name.
- An unknown tool gets the sentence 「何が起きるかは、アプリには分かりません」.
- The page belongs to one ID and digest. If the approval is replaced or changes, the wait starts again and nothing carries over.
- Use an `IntersectionObserver` for the end of the action, with a real element there. It has to work with a screen reader and at 200% text, so test both. A page that fits from the start still waits a second.
- An answer uses P1's `approve` with the digest that was shown.
- `src/renderer/src/components/ApprovalCard.tsx`. It has to be easy to see, since Codex shows nothing in the terminal meanwhile. Work out where the window shows things that need you now, and put it there.
- When the person comes back, the card goes, and a short line says that the terminal is asking now.
- Add the "from 14" commands to the fixture. `settle` gives each outcome.
- Text in one commit at the end. The stamp's joke goes in `flavor.json`, and the decision is written plainly.

## Verification

- `test/phone-show-action.test.cjs`: characters that change direction inside a command, a patch, an unknown tool, nested input. What's shown contains every character of the input, or its code.
- Phone app tests: Allow stays off until the end was seen and a second has passed. A change under the finger. A tap in the same moment as `withdraw`. Every row of the design's reasons.
- Extend `tools/demo-phone.cjs` with the real app, a stand-in hook that uses the real script, and an idle time the demo sets: **A13** (allow, deny, and the next one asks again), **A14** (changed, withdrawn, timed out, back at the desk), **A20** (the terminal answers first). Check what the script printed each time.
- Pictures of the page at 320 px with a long command, in both languages (**part of A1**).
- The full `C-CHECKS`.

**Checkpoint B.** Tell the orchestrator that both tracks can start stage 4.

## Done when

- [x] The tests and demo pass, and the pictures have been looked at
- [x] With phone access off, or at the desk, no card ever appears
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Starting tests, on 2667ce8 | #1432 | 311 pass |
| Review fixes: new tests before the fixes | #1498 | 8 fail as expected |
| Review fixes: the IDE check without its fix | #1511 | the IDE stays open |
| Round 2: new tests before the fixes | #1532 | 2 fail as expected |
| `npm run test:focused` | #1540 | 2573 pass, 0 fail, 7 skipped |
| `npm run typecheck` | #1541 | pass |
| `npm run check:locales`, `check:licenses` | #1542, #1543 | pass |
| `npm run build`, then `node tools/smoke.cjs` | #1538, #1544 | pass, the window opens |
| `node tools/demo-phone.cjs`, fixture in ja and en, and the real app | #1539 | pass, pictures looked at |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | "Allow" moved under a finger at large text; stacked marks painted over the action and buttons; under pinch zoom the end counted as seen off screen; the card's button left the IDE open; no "helper of" on the card; the returned line outlived a new request; four blank characters not coded; the tool's name sent without `approve` | all | none |
| 2 | Letters that aren't marks could join into one piece wider than the screen, cut off with "Allow" still on; at twice the size the end line never fit the view | all | none |

Deviations:

- The stamp uses the joke already in `flavor.json` (`signs.approved`), so no new one was added.
- Right-to-left letters reorder what's around them without any control character, so actions are shown left to right in the order they're written, with a line that says so.
- Every control character but a line break is a code, a tab and a CR too.
- Core has `onReturned`, sent to the window as `approval:returned`: the list alone can't tell a request that went back to the terminal from one a phone answered (contract P10).
- A mark that sits on no letter, an enclosing mark, and each mark past the third on a letter are codes, and no line of an action paints outside itself.
- A line wraps only between grapheme clusters, so a cluster's code points past the sixth are codes. Should a line still be cut off, there is no "Allow once", only the reason and "Deny".
- The end is seen by a small square after the end line's words, which a pinch zoom can show whole.
- "Allow once" waits a second again whenever the buttons move on the page, other than by scrolling. Its hint keeps its room when it turns on. The end counts as seen only inside what a pinch zoom shows.
- A phone without `approve` is sent an empty tool name (design 5.5, phone-07's record).
- The card's button also closes Settings and the IDE, which covered the terminal; unsaved files make the IDE ask first. It enters focus mode without changing how the app opens next time.
- From phone-13's notes, Settings now says when approvals stay at the desk, and lists an approval's tool, answer and digest.
- There's no DOM test library, so the Allow gate is tested as plain logic (`src/phone/approval.ts`), and the page in Electron by the demo, at 320 px, at twice the text size and through the accessibility tree. The demo times a request out by putting the app's clock ten minutes on.

Known limits:

- Letters that look like other letters aren't coded. Up to three marks on a letter are shown as they are.
- Once a request is gone, the reason shown is that of its agent's terminal, as a `terminal` need has no request ID.

Hand-off:

**For the tracks' stage 4 and phone-15:**

- The page is `#/approval/<id>` (`src/phone/screens/Approval.tsx`, styles at the end of `phone.css`). Its text is `phone.approval.*`, the desktop card's under `phone.approval.card`.
- The fixture's `approval`, `change`, `withdraw`, `time-out`, `back` and `settle` are built (`tools/phone-fixture/README.md`).
- "Allow once" needs `IntersectionObserver`, and without it stays off. Check on a real phone that it turns on with VoiceOver and TalkBack, and at the largest text size.
- The demo finds the hook's command line by looking for the pig's `settings.json` under the demo's home, and takes the socket's path from `demo-office.cjs`.

**From phone-13** (contract P10):

- The window's side is `window.cth.approvalList()`, `approvalRelease(id)` and `onApprovalsChanged(cb)`. A `Held` has `reason`, the agent's own words, which is also `input.description`: show it once.
- **An alert or a need for an approval has to open the approval's page.** `openTarget` in `src/phone/model.ts` sends a need with `approval` to the agent's page. `need.approval` is the request's ID. A `terminal` need has `why` and no `approval`.
- `outcome` for an approval: `acknowledged`, then `acknowledged` with `detail.handed`, then `applied`, `refused` with `answered` and `by: 'desktop'`, or `unknown`. `gone` and `changed` come instead of `handed`. `handed` stays in `detail` afterwards, so look at the stage first.
- `PhoneState.approvalsAtDesk` is for a line in Settings: on this computer approvals stay at the desk.
- `RecordRow` now has `tool`, `decision` and `digest`. `PhoneSection.tsx` doesn't show them yet.
- For the demo: the hook's command line is in the agent's `settings.json` under `hooks.PermissionRequest`. The stand-in Claude has to answer `--version` with 2.1.358 or later, and `--help` with the options `demo-phone.cjs` gives it. In main, stand in for `powerMonitor.getSystemIdleState` and `getSystemIdleTime`. Wait for `features` after turning access on: until the engines have been asked, the reason is `engine`.
- phone-13 let go of a request within about a second of coming back, and at once on an unlock, the button, or access turned off.
