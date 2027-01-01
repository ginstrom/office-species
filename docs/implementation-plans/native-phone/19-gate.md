# native-19: hold the gate

**Time box.** 90 min

Find out whether new users get to their office within a minute, and bring the phase's results to the maintainer.

**Goal of the phase.** Someone pairs the iPhone or Android app with their computer and sees their office in it, read-only, through a relay that can read and change nothing.

- **Design:** [phone-relay.md](../../designs/phone-relay.md)
- **Constraints:** `C-SECRETS`, `C-VIEW-ONLY`, `C-NO-MERGE` in [constraints.md](constraints.md)
- **Needs first:** native-17 and native-18. Five people who haven't seen the phone app, found by the maintainer

## What to do

1. **The test.** Each person gets a phone with the app installed, on mobile data, and a computer with Office Species open. They are asked to "see the office on the phone". Nobody helps them. Time runs from opening the app to seeing the office.
2. At least two people use each system, and at least one uses Japanese. Between people, forget the computer on the phone and remove the phone on the computer.
3. Note where each person stopped, pressed something wrong or asked. Don't record names, and don't film without asking.
4. Fix what stopped two or more people, and test that part again with someone new.
5. Run the full checks on macOS, and on Linux through CI.
6. Write the results into `index.md`: the gate, what wasn't tested, and what phase 3 needs.

## Files

- **Change or add:** `docs/implementation-plans/native-phone/index.md`
- **Leave alone:** merging, stores and production

## Checks

- Four of five people see the office within 60 seconds.
- native-16 passes on the same commit.

## Done when

- The maintainer accepts the results, or the plan changes.

## Execution record

| Check | Run ID | Result |
|---|---|---|

| Round | Found | Fixed | Disputed |
|---|---|---|---|

**Deviations and hand-off:**
