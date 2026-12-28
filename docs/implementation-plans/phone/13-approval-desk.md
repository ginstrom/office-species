# phone-13: Holding approvals

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** when somebody's away, the office holds an engine's permission request so a phone can answer it. This is the riskiest step in the plan. It has no screens: phone-14 adds them.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SHARED-FILES`, `C-SAFE`, `C-BUDGET`, `C-GIT`. [contracts.md](contracts.md): P1 (`DeskReason`), P7, P10, P11 (`canReach`). [phone-spike-s3.md](../../architecture/phone-spike-s3.md), all of it. The [design](../../designs/phone.md), sections 4.5 and 5.7.

## Requirements

**What the spike found**

- Codex, and Claude Code's background sub agents, show **no prompt** while the hook waits. Keys typed into Codex then become chat messages.
- Claude's main agent shows its prompt at once. A "Yes" there doesn't end the hook, and a late answer from us is ignored without an error.
- Codex treats exit code 2 as a deny. Exit 0 with no output gives the normal prompt in both.
- Neither engine sends a call ID. `AskUserQuestion` does fire the hook.

**Away** means the screen is locked, or nobody has touched the computer for 2 minutes. If the computer can't tell, you're at the desk.

**Hold a request only if all of these are true:**

1. You're away.
2. A phone with `approve` is paired, and it's connected or can be reached by a decision alert.
3. The engine's `approvals` feature is `available`.
4. The phone could answer it: the tool is on the tested list, it isn't `AskUserQuestion` or `ExitPlanMode`, the action was not dropped by the script, is at most 16 KB, and `redactSecrets` wouldn't change it.

Otherwise the hook ends at once with no output, and the engine prompts as it does today. `setDesk` then says why, if phone access is on.

**A held request ends when** the phone answers; you come back (`back`); the desktop's button is pressed (`terminal`); 9 minutes pass (`timeout`); the connection closes (`closed`); the engine moved on (`over`): a matching `PostToolUse` or `PostToolUseFailure`, or `Stop`, `UserPromptSubmit`, `SessionStart`, `SessionEnd` or the terminal's exit for that agent; or phone access is turned off or the app quits (`off`). All but the first end the hook with no output. One exception, found by the live check: a Codex agent's own `Stop` leaves its requests held, and one that then ends unanswered leaves the reason `dropped` (design 5.7).

**What became of an answer**

| Answer | Then | `onSettled` |
|---|---|---|
| Allow | A matching `PostToolUse` or `PostToolUseFailure` | `applied` |
| Deny | The turn ends with no matching event | `applied` |
| Deny | A matching event | `desk` |
| Allow | The turn ends with no matching event | `unconfirmed` |
| Either, among identical requests with different answers | Anything | `unconfirmed` |

The command's outcome: `handed` keeps it `acknowledged` with `detail.handed`. Then `applied`, `refused` with `answered` and `by: 'desktop'`, or `unknown`.

**Identical requests** (same session, sub agent, tool and input) each have their own ID, and an answer reaches only its own connection. A matching `PostToolUse` while more than one of them is still waiting releases all that wait, because we can't tell which ran.

## Dependencies

phone-03's `setHeld` and `setDesk`, phone-07's `approvals`, phone-11's `canReach`, phone-12's gate.

| Existing | What |
|---|---|
| `HOOK_SHIM` and `readHookStdin` in `src/main/hive.ts` | The script. It stops after 5 seconds, drops `tool_input` over 200 KB, and exits 1 after an error in its handler |
| `hookSettings` in `hive.ts` | Claude's hooks. Nothing registers `PermissionRequest`, `PostToolUseFailure` or `SessionEnd` |
| `installCodexHooks` in `hive.ts` | Codex's hooks, `timeout = 30` |
| `serve` in `src/core/hookServer.ts` | One line in, one answer out, at once |
| `workerWake.holdsInput` | Stops the app typing into a prompt |
- **From phone-03:** call `setHeld` and `setDesk` on `attention` in `src/main/index.ts`. A held request replaces that agent's `terminal` need and counts it once.

## Guidance

**First, a second run of S3,** up to $1 at list price and on the cheapest models. Ask the orchestrator before starting it. Use the scripts in the spike's report if they're still there. Find out:

- whether Claude's `Write` and `Edit`, an MCP tool, `Monitor`, Codex's network and extra-permission requests, and a Codex sub agent honor an answer, and whether their input shows the whole action;
- whether the app's own way of starting both engines runs the hook, with its settings file, Codex home and Codex's hook trust;
- that Claude's `PostToolUse` and `PostToolUseFailure` carry the same `tool_name` and `tool_input` as the request.

Add the results to `phone-spike-s3.md` under a new heading. The tested list in the code holds only what worked. The rest is `not-proven`.

**Then**

- `src/core/approvals.ts` as in P10, and `src/core/away.ts`: `away(now)` from idle time and lock state, which are passed in. Coming back is an unlock if the screen was locked, or input if it was idle. Look once a second, only while something is held.
- **On Linux,** Electron doesn't report a locked screen. Find out what `getSystemIdleTime()` and `getSystemIdleState()` give under X11 and Wayland, in a container or CI if that's possible, or write the check into `real-phones.md` for the user's Omarchy machine. An answer that can't be right (always 0, or an error) means "at the desk", and `phone:state` says that approvals stay at the desk on this computer.
- **The script always,** for `PermissionRequest` in both engines (D5 in the index). The engine's timeout is 600 s for this event, the script's own is 595 s, and the desk's is 540 s. It adds the agent's own ID from `AGENT_ID` in a field of its own, because `agent_id` may be a sub agent's.
- **Every path in the script but an answer exits 0 with no output:** a bad payload, no socket, a socket that closes, a time limit, a signal, an exception. Catch `uncaughtException`. Check also what the shell wrapper around it returns if the script or Node is missing. It mustn't be 2.
- Register `PermissionRequest` for every Claude and Codex agent at start, whether or not phone access is on, if the engine's version is at least the one tested (2.1.358 and 0.180.0). Also `PostToolUseFailure` and `SessionEnd` for Claude. Check what each existing observer does with those two (`hookProof.ts`, `wakeFiling.ts`, `workerWake.ts`, `jobHistory.ts` know the names), since they've never arrived from Claude before.
- In `hookServer.ts`, one path for this event, before `handle()`. It must not be reached by the stop check, which would answer `continue: false`. No other event changes.
- While a request is held, `holdsInput` is true for that agent, so the app types nothing.
- `reply` for an allow is exactly `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`. A deny adds a short `message`. Never `updatedInput`, `updatedPermissions` or `interrupt`.
- `digest` is SHA-256 of engine, agent, session, folder, tool and input with sorted keys. The digest and ID are both checked. Take the entry out before writing the answer, so nobody answers twice.
- For Codex, compare only `command` when matching.
- With phone access off: no hold, no new needs, and the count is as before. With it on, a request that isn't held gives a `terminal` need with its reason, which is new for Codex.

## Verification

`test/phone-approvals.test.cjs` with a made-up clock, and `test/phone-hook-script.test.cjs` with the real script and a real `HookServer`:

- Every condition for holding, one false at a time. Each row of "when the phone can't answer" in the design, with its reason (**A15**).
- Every way a request ends, and that the script then printed nothing and exited 0. Among them the app killed, the socket gone, SIGTERM, and garbage from the server.
- **A14:** answered after each kind of end: `gone`, and nothing written. A changed digest: `changed`.
- **You come back** in the same second as a phone's answer. One wins, and the script prints one answer or none.
- Each row of "what became of an answer", with a terminal "Yes" first, and a tool that runs for 20 minutes.
- Two and three identical requests, with the same and different answers.
- A sub agent's request goes to its parent's name, and the parent's `Stop` doesn't settle a background sub agent's request too early. Check with the spike's logs how those events are marked.
- **Nothing is an allow** without `answer(…, 'allow', …)`. Try it with random sequences of events.
- Phone access off: the answer to every hook is byte for byte what it was, and `PermissionRequest` ends in milliseconds.
- The existing hook tests, `demo-jobs.cjs` and `demo-cast.cjs`, and the full `C-CHECKS`.

**For the reviewer:** try to get an allow without a tap, from the socket, from files, from a broken script and from a race. Then try to leave an agent stuck with no prompt anywhere.

## Done when

- [x] The second run is in the spike's report, its cost in `log.md`, and the tested list in code matches it
- [x] The tests above pass
- [x] What Linux can tell about being away is recorded
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Red: approvals; attention; registration; gate; the app's part; two small fixes | #1311, #1314, #1319, #1321, #1323, #1329 | failed as expected |
| Script: first run, which found that a request without a folder was held | #1316, #1317 | hung on that test, fixed |
| Approvals; script and real `HookServer`; registration; gate | #1330, #1318, #1320, #1322 | 91, 43, 4 and 69 pass |
| All tests, first run | #1326 | 46 fail: tests that run parts of `index.ts` alone had no `approvals`. Now told through `attention` |
| `typecheck`, `check:locales`, `check:licenses`, `build` | #1331 to #1334 | pass |
| `tools/smoke.cjs`, `demo-jobs.cjs`, `demo-cast.cjs`, `demo-phone.cjs` | #1335 to #1338 | pass |
| The real app, its own hook command and a stand-in phone: allow, deny, back, button, access off (a throwaway script) | #1340 | pass |
| `test:focused` | #1341 | 2498 pass, 0 fail, 7 skipped |
| Second S3 run, with the finished script too | none, [report](../../architecture/phone-spike-s3.md#second-run) | every tool on the list works |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 3 blocking: a tool's name was redacted on the phone; numbers changed on the way; two prompts refused at the desk held the app's typing for ever. 3 minor: an Enter could follow a prompt that came up during the last look, and the Enter for an earlier message; one key list for both engines; the design's Linux line | All six. Red #1369 and #1360 (the script's test hung, since the changed number was held), green #1374, #1377 and `test:focused` #1380 (2524 pass, 0 fail, 7 skipped); `typecheck`, locales, build, smoke, `demo-phone` #1389, #1383 to #1386 | None |
| 2 | 1 blocking: a key or one look at the screen ended the hold for good, so with an unreadable screen an automatic Enter could go into an open prompt | Fixed: a key only clears the reason, and each write then needs its own look (contract P10). Red #1404, green #1405, the reviewer's probe #1406, `typecheck` #1407, `test:focused` #1408 (2533 pass, 0 fail, 7 skipped), build and smoke | None |

Budget: $0.04 at list price of the $1 approved.

Deviations:

- The approvals also have `noteKeys`, `holdsInput` and `close`. Neither engine sends anything after a "No" in the terminal, so a key that answers a prompt clears its reason.
- `holdsInput` is also true while an engine's own prompt is open and phone access is on. An Enter typed by the app would answer that prompt, which is an allow without a tap.
- A `setDesk` reason alone makes a `terminal` need, or Codex would have none.
- The script gives up after 5 s if the office doesn't say that it holds the request.
- The hook's command line ends in `|| exit 0` on a POSIX shell, since a shell returns 2 for a launcher it can't read. The script ends when its parent process does.
- Claude's `SessionEnd` reaches only the approvals. To `jobHistory.ts` it would end a turn that was cut off, and it would take a waiting stop. `PostToolUseFailure` goes through `handle()`: each observer already treats it as part of a turn, or ignores it.
- After review: a request's whole input is dropped by the script when any number in the hook's JSON would change, since Node reads the text only once. Such a request at the desk isn't cleared by its `PostToolUse`, as with one too large to send.
- After review: `y` and `n` are no longer taken as answers in Claude Code. Its prompt lists only numbers, and nothing showed that the letters work. The screen check covers them.
- Requests are also let go when no phone with `approve` is left. At most 50 are held.
- Codex: a command with `sandbox_permissions` other than `require_escalated`, or a field the run didn't show, is `not-proven`. A request without a folder is `cannot-show`.
- A `PostToolUse` over 256 KB, which Claude's HTTP route refuses, can't confirm an answer: the outcome is then "not known".
- The first few seconds after phone access is turned on, the reason is `engine`, until the engines have been asked.

Hand-off: in [14-approval-screens.md](14-approval-screens.md).

**From phone-12:**

- `approve` is refused `not-available` in `src/main/phone/commands.ts` (`plan`). The gate already checks the `approve` permission for it, saves before sending `acknowledged`, and keys IDs by device (contract P9).
- Pass `awaitingApproval(agent)` in `GateOffice` (through `PhoneHost.act`, set in `src/main/index.ts`), so that `stop` is refused while a request is held.
- `RecordRow` (`src/shared/phoneDesk.ts`) has `tool`, `decision` and `digest`; `record()` and the list in `PhoneSection.tsx` don't fill or show them yet. `commandRecord.ts`'s `CommandRow` needs the same fields.

**From phone-04:** approval IDs must be 8 to 64 of `A-Za-z0-9_-`, and `digest` 1 to 128 of the same (hex or base64url), or `approve` is refused.
