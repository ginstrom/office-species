# native-16, attacker, round 1

Head a77a65c. Scratch checkout: (on the Mac) (tests: test/zz-attacker.test.cjs, test/zz-control.test.cjs).
Runs, both made in that folder (runlog numbers are per folder): #1 attacks, 4 of 4 fail; log (on the Mac) #2 controls, 2 of 2 pass.

## Findings

**1. Blocking. An old office passes for the current one, with no limit on its age.** src/shared/phoneClient/connection.ts:1036-1056 (heard, watch).
- Attacker: the relay's operator. Likely only from a deliberate one, but then easy, and invisible to the person.
- Every message that arrives restarts the quiet minute and sets lastContact to now. The relay keeps the updates and lets the oldest through every 50 s. The counters stay in order and the phone never asks whether the desktop is there.
- Test A1, 50 busy minutes: link "connected", last contact 0 s ago, view 40 min old. Controls: an honest relay shows the newest; holding back everything is noticed within 80 s.
- View only today. When approvals and instructions are on, a person decides on this view.
- Smallest fix: while visible, ask once a minute whatever was heard, and let only the answer (the encrypted `open` for that question) count as the desktop being there. Its order in the stream proves that everything before it arrived. Use a new ID for each question. Costs up to one question and answer a minute per visible phone: check against the relay's daily frames.

**2. Non-blocking, medium. Invented channels make the desktop flood the relay after the attack.** src/main/phone/relayClient.ts:1099-1104 and 1428-1440.
- Attacker: the relay's operator, for a moment. Unlikely.
- Each `open` for an unknown channel queues one POST /revoke. UNKNOWN_REVOKES_MAX (20) limits what is saved, not the queue: a channel over the limit isn't in pendingRevokes, so it's queued too. The queue is in memory and has no limit.
- Test A2: 2,000 opens (about 20 bytes each), then an honest relay: it gets 1,999 revokes.
- Harm: these requests use the daily allowance that everyone shares (100,000), and new pairings wait behind them in channelOps. It ends when the queue is empty or the app restarts.
- Smallest fix: queue one only if oweRevoke saved it, and send through flushPendingRevokes.

**3. Non-blocking, medium (a decision). One false answer keeps the desktop off until a person acts.** src/main/phone/relayClient.ts:801-805 and 891-895.
- Attacker: the relay's operator, for a moment; or a fault in our own relay, which is more likely.
- One 401, 403 or 404 for the desktop's ticket, or one close code 4004, sets "error" and plans no retry.
- Test A3, both ways: a day after the relay is honest again the desktop is still in "error", and every phone is out. By reading, it recovers on opening phone settings, waking from sleep or a restart. Somebody away from the computer can do none of these.
- The phone already tries again every 60 s in the same case. The existing hostile test accepts the desktop's stop for 4004 by calling reconnectNow itself, so it hides this.
- Smallest fix: keep the "error" status, and also retry slowly (every few minutes or more, because of the daily limits).

## Attacks that failed
"Read" means by reading the code, without a test of my own.
- Hold back everything from the office: noticed within 80 s (run #2).
- Use a phone's stolen session key to pose as the desktop to it: the handshake also needs the desktop's static key (read).
- Photographed code plus relay, to sit between both ends: the phone can't be answered without the desktop's static key (read).
- A second phone in the pairing slot while one waits: the waiting one is declined, and nobody can be confirmed for it (read).
- Change the version openings: bound in the prologue, and repeated inside the encryption (read).
- Forge "removed", or use 4001, 4003 or 4004, to delete a pairing: only the encrypted bye deletes (read).
- Answer with endless or huge Retry-After: capped at one hour; the desktop can stay away that long after the attack (read).
- Fill the saved list of owed revokes: capped at 20 (read).
- Messages in parts that never end: size and time are limited both ways (read).
- Use up relay rows with revokes of unknown channels: nothing is written for them (read).

## Not covered
- view.ts, viewQuestions.ts, commands.ts, alerts.ts, approval.ts, protocol.ts, noise.ts, mobile/src/storage.ts, hardwareKeys.ts: not read. So nothing here on agent-written text, secrets in phone storage, or the library use.
- relay/src: worker.ts mostly read, admission.ts and installationDo.ts only in part. Limits that one client could use up for others were not attacked.
- A hostile paired phone and a second computer: no tests of their own.
- Lead, untested: the relay can swallow a phone's `front: false` and hold its line open. alerts.ts:539-545 then treats the person as looking, which may hold back alerts. It would also matter for the 10-minute end of an instruction unlock.

## Accident
My first export went into .../scratchpad/co, which already existed and belongs to another worker (an older copy of the phone screens work). Files there with the same paths as this branch's were overwritten. Nothing had it open. Not repaired, because I don't know what it held.

Verdict: **changes needed**, and the cover is **incomplete**.
