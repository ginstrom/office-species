# 0.1.0: phone support and cost/context

## State

**Request (2026-12-26):** "Please clean up the open issues, do your recommended next thing, then complete the phone and cost/context issues. Aim for a 0.1.0 release with full phone support."

**Phase:** cost steps 01 and 07 done, 02 and 08 running (branch `cost-and-context`); phone design approved, planning; resume fixes on `fix-resume`; price fix in PR #49.
**Next:** merge #49, then cost-09; review cost steps; start phone core from the plan.
**Worktrees:** `../office-species-wt/designs` (branch `phone-and-cost-designs`), `../office-species-wt/resume-qa` (detached at 5e15e1a). The main checkout belongs to another session.
**Documents:** `docs/architecture/phone.md`, `docs/designs/cost-and-context.md`, `docs/implementation-plans/cost-and-context/index.md`, `docs/designs/phone.md` (being written)
**Open:** close #9 after the real-CLI test. `fix-model-prices` (90f306e) awaits a PR; cost-09 depends on it. cost-15's live Linux check needs a signed-in Linux machine (the user's). Phone spike S1 needs a real iPhone.
**Verification:** none yet.

## Decisions

| Decision | By | Reason |
| --- | --- | --- |
| Approve both designs before building | user | |
| iPhone and Android are separate tracks that two more agents work on in parallel; both emulators are available | user | |
| Both iPhone and Android get tested for 0.1.0 | user | |
| The connection should work with NetBird (open source), not require Tailscale | user asked | NetBird issues no certificate to the Mac itself, so HTTPS needs its own answer |
| #7 and #8 closed; #8's phone requirement moved to #16 | orchestrator | shipped in 0.0.2 |
| #3, #10, #11, #12 stay open and out of 0.1.0 | orchestrator | not in the request |
| Cost/context design approved with all six recommendations, including up to $10 (list price) of paid comparisons | user | |
| Fix the out-of-date prices in `src/main/pricing.ts` as a separate change | user | |
| Phone trusts the computer through the app's own CA; own certificate stays an option | user | |
| Phone client is a web app, no store apps in 0.1.0 | user | store alerts need a relay |
| Phone approvals of engine permission requests are in 0.1.0 | user | #16 |
| Spike S3 may use up to $2 of paid model time | user | |
| The $10 cost/context budget also covers the live turns in cost-01 and cost-15 | orchestrator | stays within the approved cap |
| Phone design approved with its six recommendations and scan-to-pair; push, PR and merge of the price fix approved | user | |
| `codexWaitMs` stays 8000 and cost-05 tells Codex to wait 10 s or more | orchestrator | one Codex model yields after 1 s, so the task's rule leaves no time |
| Stage-watch launchd jobs are not armed; agent completion notices are the wake | orchestrator | the session stays open |
