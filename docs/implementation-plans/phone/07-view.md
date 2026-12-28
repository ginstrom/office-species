# phone-07: What the phone sees

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** the snapshot of the office for a phone, and the numbered updates after it.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SAFE`, `C-UNTRUSTED`, `C-GIT`. [contracts.md](contracts.md): P1, P5, P7, P9 (`sentBy`), P10 (`Held`).

## Requirements

From the [design](../../designs/phone.md), 5.5. **Built field by field**, so something new in the hive doesn't leak by default:

| Included | Left out |
|---|---|
| Jobs: ID, title, state, dates, result, link, names, whether it's stopped; pieces: title, owner, state, attempt, question; events | Folder, repo, branch, commit, last tool, message IDs. A phone that sent a job sees its own command ID instead |
| Agents: ID, name, character, role title, engine, state, whether they're the bear | Command line, folder, notes, memory, tokens, session |
| Questions: the text, choices, earlier answers, the card's title | Everything else on the card |
| Approvals: agent, engine, time. **With `approve` only:** the tool's name, the folder and the whole action | Without `approve`, `tool` is empty (changed by phone-14's review) |
| Pause, stop, steers waiting; engine feature answers | |

All free text goes through `redactSecrets`, except an approval's action.

## Dependencies

- **phone-03:** `Attention`. **phone-02:** `ControlRegistry.onChange`. **phone-04:** the types.
- phone-12's `sentBy` and phone-13's `ApprovalDesk` don't exist yet. Take them as optional parameters. Without them, `sent` is absent and `approvals` is empty.
- **Existing:** `JobHistory.since(seq)` and its `announce`, `stageOf` in `src/shared/jobShow.ts`, `probeEngineFeatures` in `src/main/engineFeatures.ts`, `hive.registry()`, `hive.tasksSince()`, and `ptyManager.info(id).startedAt`.
- **From phone-03:** take `attention` from `src/main/index.ts` (`now`, `onChange`). A `question` need exists only for work in a job, so read the phone's questions from the cards. `now().agents` lists the registry's agents that aren't archived.

## Guidance

- `src/main/phone/view.ts`: `createOfficeView(deps)` with `snapshotFor(device, can)`, returning `{ n, snapshot }`, and `onChange` with a function that gives a session its own version of each change. A phone without `approve` must never be sent an action, in an update either.
- `n` is per connection and rises by one with every update that's sent. An unchanged list sends nothing: compare what would be sent.
- `start` is a short hash of the agent's terminal ID and start time. Null when they aren't running.
- `PhoneQuestion.ref` is made as `askRef` makes it in `askMeActions.ts`, and `chosen` positions on the phone are those of the options shown. Use the shared helpers phone-02 moved.
- Extra floors have other processes. Only this one's office is here.
- Engine features cost a few commands to find out. Ask once at start and when a phone connects, at most every 10 minutes.
- Bursts: gather changes for 100 ms. Pass the timer in.
- A job's `link` goes along only if it's `https` or an absolute path.

## Verification

`test/phone-view.test.cjs`:

- **A2 and A10:** a real `JobBook` with jobs in every stage, one of them cut off by a restart. The view after a string of updates equals a fresh snapshot, after a missed update and after a restart too.
- A hive with a marker word in every field that's left out: the marker isn't anywhere in the JSON.
- Secrets in a title, question and result are redacted.
- **Part of A11:** without `approve`, nothing of an action appears in the snapshot or in any update, also right after the permission is taken away.
- A snapshot of 100 full jobs: record its size in `log.md` under Sizes. If it's over 1 MB, tell the orchestrator.

Then types and all tests.

## Done when

- [x] The tests above pass, and the size is in `log.md`
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline: attention and protocol tests | #497 | 38 pass |
| `test/phone-view.test.cjs` | #521 | 24 pass |
| `npm run typecheck` | #522 | exit 0 |
| `npm run test:focused` | #523 | 1562 pass, 0 fail, 7 skipped |
| Size of 100 jobs | #519 | 776,475 bytes |
| Review fixes: new tests before the fixes | #544, #549 | fail as expected |
| Review fixes: redaction, attention and view tests | #550 | 50 pass |
| Old and new redaction on 1,000,000 random strings | #551 | no difference |
| `npm run typecheck` after the fixes | #554 | exit 0 |
| `npm run test:focused` after the fixes | #555 | 1568 pass, 0 fail, 7 skipped |
| Token rule follow-up: the `eyJ-` test before the fix | #560 | fails, 60 s |
| Token rule follow-up: redaction and view tests | #561 | 29 pass |
| Old and new redaction on 1,000,000 random strings, 1,321 with a token | #562 | no difference |
| `npm run typecheck` and `npm run test:focused` | #563, #564 | exit 0; 1568 pass, 0 fail, 7 skipped |
| Build and smoke test | not run | Nothing in the app imports the view yet. phone-10 wires it |

Budgets: no paid calls.

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | `need.agent` and a card ID unredacted; earlier answers and text unbounded; slow redaction on `a-a-…`; blank and too long refs; no every-stage test; a null on the board stops attention | all | none |
| 1, follow-up | The token rule in `redactSecrets` was slow on `eyJ-eyJ-…` too | yes | none. Repeated PEM headers (about 0.13 s at 128,000 characters) and the number of open questions on a card are left as they are |

Deviations:

- Changed by phone-14's review: a phone without `approve` gets an empty `tool`, in the snapshot and in updates. `test/phone-view.test.cjs` covers both, also after the permission is taken away.
- The questions are in a second file, `src/main/phone/viewQuestions.ts`.
- A question that can't be sent back unaltered has a blank `ref` (contract P14), following the phone-04 note below.
- `deps` takes `jobs()` (`JobHistory.all()`), not `since(seq)`: each burst is compared with what the phone has, so event numbers aren't needed.
- Text agents can write where an ID belongs (owner, assignee, `from`) is redacted too.
- A full job in the size test is 8 pieces. The design gives no number.

Hand-off: contract P14 has the interface and what phone-08, 09, 10, 12 and 13 need to know.

**From phone-04:** an `answer` command sends `ref` back, and `answerHumanQuestions` matches it against the card's own `q` and option labels. If `redactSecrets` changes either, the phone's answer would never land. Decide how to show such a question (for instance without answer controls) and don't put altered text in `ref`. `readFromPhone` refuses a `ref.q` over 16,384 units or a label over 200.
