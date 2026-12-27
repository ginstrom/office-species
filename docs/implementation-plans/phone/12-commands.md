# phone-12: Instructions

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** everything a phone with permission can do, except approvals. Each command happens at most once, shows how far it got, and is recorded.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SHARED-FILES`, `C-SAFE`, `C-UNTRUSTED`, `C-TEXT`, `C-LOOK`, `C-GIT`. [contracts.md](contracts.md): P1, P4, P5, P6, P8, P9, P12, P13. The [design](../../designs/phone.md), sections 4.4, 4.6 and 5.6.

## Requirements

**The gate, in this order:**

1. A known ID returns its saved state. Nothing runs.
2. Is it valid, permitted now, and not expired? By the office's clock, and at most 30 seconds ahead.
3. Is the target still what the phone saw, and does the engine offer it?
4. **Save it as acknowledged, and flush to disk.** If that fails, refuse.
5. Send `acknowledged`.
6. Check permission again, then run it through the desktop's own function.
7. Save and send the outcome.

On start, whatever is still acknowledged becomes `unknown`, and never runs again. An `ask` for an ID the office never saw records it as `never-arrived`, so a late copy is refused. IDs are kept for at least 24 hours.

| Command | Runs | Applied when |
|---|---|---|
| Send to the bear | `hive.send` from `human`, `act: "request"` | The message is in the hive |
| Answer | `answerAsPerson` | The answer is on the card. `gone` says who was first, and when |
| Steer | `control.steer` | `onLanded` with `steer` and this text |
| Stop | `control.halt` | `onLanded` with `stop` |
| Pause, resume | `control.pause`, `control.resume` | The setting changed. Resume also clears a stop |
| Go on | `goOn.go(job, { fresh })` | It returned `ok`. Problems come back in the desktop's words |

`stop`, pause and steer are offered only when the engine's `stop` feature is `available`. Otherwise the phone shows the reason. Stop, and "start a new session", ask first on the phone.

The record has when, which phone, what, on whom and how it ended, and **never the text**. 30 days, up to 1,000.

## Dependencies

- **phone-02:** P4 and P5. **phone-10:** `createPhone`. **phone-07:** takes `sentBy`. **phone-11:** `dropDevice` on removal.
- `src/main/goOn.ts`, with the changes of the `fix-resume` branch. Check that they're merged first.
- `approve` is refused with `not-available` until phone-13.

## Guidance

- `src/main/phone/commands.ts` and `commandRecord.ts`. The record is `commands.jsonl`, appended and flushed, then rewritten at start without old rows.
- **`stop` and `steer` can wait for a long time**, also past a restart, which makes them `unknown`. Keep the ID with the waiting effect, and match a landed steer to the right one when two have the same text.
- `start` has to be the agent's current one (phone-07), so a stop meant for yesterday's session doesn't reach today's. For a job, compare `stoppedSeq`.
- `tell-bear`: the message's ID links to the job that opens (`JobBook.mail`), for `sentBy`.
- Stopping an agent that's waiting for an approval: refuse with `not-available` once phone-13 is in. Leave a function for it.
- The desktop's strip follows by itself through `control:changed`, and a question answered on the phone closes on the desktop through the task poll.
- **On the phone:** the controls on the agent's page, 「頼む」 on Home, the answer on the question, 「再開」 on a stopped job. A button turns off on the first tap until there's an answer. All are off whenever it isn't connected, and what was typed stays in the box. Each command's line shows its stage in the design's words. Open IDs are kept in IndexedDB, and asked about after a reconnect. The phone never sends a command again by itself. The Enter that picks a kanji doesn't send.
- The phone estimates the office's clock from `welcome` and `beat`, for `expires`.
- The record's list in `PhoneSection.tsx`.
- Add `delay` and `halt-at` to the fixture.

**From phone-02:** `answerAsPerson` is in `src/main/humanAnswers.ts` (contract P4). It validates its input's shape and trims the text, but sets no length limit, so check `answerChars` here. `onLanded` fires `stop` once for every honored hook while the agent stays halted: settle the command on the first. A stop on a Codex agent's `PreToolUse` never fires it.

## Verification

- `test/phone-commands.test.cjs`:
  - **A17 and A18:** cut the connection, and separately kill the gate, at each of the seven points. After a restart on the same files, the effect happened zero times or once, and `ask` tells which.
  - **A19:** the same ID twice, an expired command, one from a clock an hour ahead, one that arrives after `never-arrived`.
  - **A11:** a read-only phone sends every command over a real connection. All are refused, and nothing changed in the hive. The same for a permission taken away between steps 2 and 6.
  - **A12:** each command leaves the same traces as the desktop's button. A marker word in the text isn't in the record or a log.
  - **A20, questions:** both answers at once. One wins.
  - A disk that can't be written.
- Phone app tests: two quick taps, typing while offline, reconnecting with an open ID.
- Extend `tools/demo-phone.cjs`: each command in the real app with a stand-in engine, a stop that asks first (**A16**), and the record.
- The full `C-CHECKS`.

**For the reviewer:** try to make something happen twice, or without permission.

## Done when

- [x] The tests above pass
- [x] Every stage has its words in all languages
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Before the step, on d00d233 (merge of cost-15): types; all tests | #1234, #1236 | pass; 2262 pass, 7 skipped |
| Red: gate; wiring; phone commands; end to end; screens | #1237, #1242, #1246, #1249, #1252 | failed as expected |
| `check:locales`, `check:licenses`, `typecheck` | #1266, #1267, #1268 | pass |
| `test:focused` | #1269 | 2331 pass, 0 fail, 7 skipped |
| `build`, `tools/smoke.cjs` | #1270, #1271 | pass |
| `tools/demo-phone.cjs`, both languages and the real app | #1265 | pass |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | B1-B3, N1-N6 | all | none |

After round 1: `build` #1290, `tools/smoke.cjs` #1291, `tools/demo-phone.cjs` #1292, `test:focused` #1294. The reviewer's own: `typecheck` #1296, `check:locales` #1297, `test:focused` #1298 (2343 pass, 0 fail, 7 skipped), `build` #1302, smoke #1303, demo #1304, own probe #1306.

No paid model calls.

Deviations:

- The phone sends `chosen` as positions among the options it shows, not raw positions, which it doesn't have. The type is unchanged (P1).
- Added to `ControlRegistry`: `steersQueued`, to tell two notes with the same words apart as they land.
- One phone may send 2,000 commands a day.
- "Remove all" in Settings also deletes the record of commands. Removing one phone keeps it.
- "Never arrived" says to send it again, and has no button of its own: the text is still in the box and the button is on again.
- The stand-in Claude in `tools/demo-phone.cjs` answers `--help`, or stop and pause would not be offered.
- Answers and go-ons hold their button until the final stage. A stop or a note holds it only while sending.
- A note dropped from a full queue is refused with `not-available`, as there is no reason of its own.
- A note, unlike a stop, is not tied to a session: one still queued reaches the agent's next session, as the desktop's does.

Hand-off:

**To phone-13 and 14:** `canReach` (phone-11) is used by phone-13, through `Phone.approvals.reach()`: a phone out of reach of a connection counts if its decision alerts work. The `approve` command is in the gate since phone-13. An alert for an approval still opens the agent's page. phone-14 points `openTarget` at the approval.

**From phone-09:**

- **Send `ref` exactly as the question has it** (`PhoneQuestion.ref`, `labels` included, in the same order). Never rebuild it from what's on screen: for an "ask first" question about a costly temp, the answer comes back `gone` if `labels` differ. The connection keeps it untouched (`test/phone-app.test.cjs`).
- A question with `ref.q === ''` gets no answer controls (P14).
- The connection (`src/phone/connection.ts`) has no way to send a command yet. `view().offset` is the office's clock less the phone's, for `expires`.
- The question and agent pages say `phone.atComputer` where the controls go.
