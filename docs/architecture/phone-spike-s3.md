# Spike S3: what happens while a `PermissionRequest` hook waits

**Run:** 26 December 2026, Claude Code 2.1.358 (`claude-haiku-5-5`) and Codex 0.180.0 (`gpt-6-luna`), interactive sessions on macOS in tmux, with project-level hooks in throwaway folders.

## Answer

Holding the hook works in both engines. Allow and deny are obeyed, and a timeout or a broken hook normally leaves the engine's own prompt. **It does not work the way the [brief](phone.md) assumes at the desk:**

- **Codex shows no prompt while the hook waits.** The screen says `Running hook (23s)`. Keys typed there are queued as chat messages. The only way out is Esc, which cancels the turn.
- **Claude Code's background subagents behave the same way.** No prompt appears, in the main view or the subagent's view, until the hook ends. Claude ran subagents in the background even when asked for the foreground.
- **Claude Code's main agent shows the prompt at once** and accepts an answer. But answering "Yes" there does not stop the hook, and a later reply from it is silently ignored.

So the phone design can go ahead, with these changes:

1. **The desktop needs a release button** ("Answer in the terminal") that ends the hook with no output. It is the only way a person at the desk can answer a Codex or subagent request. Releasing made the native prompt appear.
2. **Retire requests from other events too.** A closed hook connection is not enough for Claude. Use `PostToolUse`, `PostToolUseFailure`, `Stop` and session end as well.
3. **Do not report "applied" just because the reply was written.** On Claude's main agent, a phone "deny" sent after a terminal "Yes" does nothing, and the hook gets no error.
4. **The hook helper must never exit 2.** Codex treats exit 2 as a deny.

## Results

| Question | Claude Code 2.1.358 | Codex 0.180.0 |
|---|---|---|
| Terminal while waiting, main agent | Native prompt, with no sign that a hook is waiting | `Running hook`, no prompt |
| Same, background subagent | No prompt until the hook ends. No `permission_prompt` notification either | Not tested |
| Answer in terminal meanwhile | Main agent: yes. Background subagent: no | No |
| Terminal "Yes" while hook waits | Tool runs. **Hook keeps running**, until it replies, times out or the session ends. Its late reply is ignored | Not possible |
| Terminal "No" or Esc while waiting | Hook gets `SIGTERM`. A later reply changes nothing | Esc: turn interrupted, hook process gone, nothing ran |
| Hook allows | Prompt closes, `Allowed by PermissionRequest hook` | Tool runs. No line says a hook allowed it |
| Hook denies | Not run, shows the hook's message | `Blocked by hook` with the message |
| Timeout | Set to 15 s: prompt remains, nothing shown. Unset: `SIGTERM` at 599.9 s, prompt remains | `Hook failed: hook timed out after 15s` (or `600s` when unset), then the native prompt |
| Exit 1 | Prompt remains | `Hook failed`, native prompt |
| Exit 2 | Prompt remains | **Denied**, with stderr as the reason |
| Output that isn't valid JSON | Prompt remains | `Hook failed: … invalid permission-request JSON output`, native prompt |
| Exit 0, no output | Prompt remains | Native prompt |
| Long wait | Allow obeyed after about 57 s. Prompt and hook still live just before the 600 s default | Allow obeyed after 6 min 41 s, with `timeout: 900` |

Claude "prompt remains" means the dialog that was already on screen. These rows were tested on the main agent only.

Session end (tmux session killed) sent `SIGTERM` to Claude's waiting hooks. Codex's timed-out and interrupted hooks logged no signal, so they were probably killed outright. The helper cannot rely on reporting its own death.

## What the hook receives

| Field | Claude Code | Codex |
|---|---|---|
| `session_id`, `cwd`, `transcript_path`, `permission_mode`, `model` | Yes | Yes |
| Per-turn ID | `prompt_id` | `turn_id` |
| Per-call ID (`tool_use_id`) | **No** | **No** |
| Subagent | `agent_id`, `agent_type` | Not tested |
| `tool_name`, `tool_input` | Full input. For Bash, `command` and the model's `description` | `Bash`: `command`, `description`, `sandbox_permissions`. `apply_patch`: the whole patch in `command` |
| Extra | `permission_suggestions` | — |

- **Exact action:** enough for the shell commands and the one patch tried. `description` is written by the model, so show it as the agent's claim, below the real command. Patch paths are relative to `cwd`.
- **Binding a reply:** the reply goes back through the waiting hook process, so it can only reach that request. With two identical `touch same` requests from two Claude subagents, denying one blocked only that agent. The payloads differed only in `agent_id`.
- **Matching to `PreToolUse` or `PostToolUse`** (which have `tool_use_id`): must be done by session, agent, turn, tool and input. Identical parallel calls can't be told apart. In Codex the inputs also differ: `PreToolUse` had only `command`.
- **Parallel calls:** Claude's main agent asked one at a time; the second call's hooks fired only after the first was answered. Codex ran two hooks at once. Denying one rejected both calls and abandoned the other hook, which never read the allow sent to it (seen once).
- **Claude's `AskUserQuestion` does fire `PermissionRequest`.** The desk must filter it by tool name, along with plan approvals (`ExitPlanMode`, not tested). The brief's wording suggests these don't reach the hook.

## Consequences for the brief

- **ApprovalDesk:** one entry per open hook connection, with its own ID. Drop it on disconnect, on release, or on a matching `PostToolUse`, `Stop` or session end. After a terminal "Yes", the matching `PostToolUse` arrives only when the tool finishes, so a long command leaves a stale request on the phone meanwhile.
- **Approval outcome:** for Claude's main agent, call it "sent" until something confirms it. A `PostToolUse` after a deny means the desk answered first.
- **Hold rules:** hold only while a control phone is paired, set the hook `timeout` explicitly, and give up before it by exiting 0 with no output. The current Codex hook program's 5-second limit still needs a longer path.
- **Holding costs the desk user something** in Codex and subagents: nothing on screen says where to answer. The desktop's card and release button must be easy to see. A shorter hold for these cases is worth considering. A custom hook status message might help; not tested.
- **Failure safety:** end every error path with exit 0 and no output. Python exits 2 when its script file is missing, which Codex would read as a deny. Never set Claude's `onFailure: "block"`.

## Not verified in the first run

The [second run](#second-run) answers most of these.

- Approvals for MCP tools, Claude's `Write`/`Edit` and Codex network or extra-permission requests; `ExitPlanMode`; very long inputs and whether they are ever truncated.
- Claude in `auto`, `acceptEdits` or bypass modes, and Codex with automatic approval review. Only Claude's default mode and Codex `-a on-request -s read-only` were run.
- A true foreground Claude subagent, and Codex subagents.
- Codex through its shared background daemon (run here with `--no-daemon`) and in the desktop app.
- The app's own launch path: its injected settings and Codex hook trust. Here Codex ran with `--dangerously-bypass-hook-trust`.
- Other versions. Deferred subagent prompts and Codex's hidden prompt are behaviour, not documented contract, so the release checklist should recheck them.

## Method and spend

A logging hook recorded each event and, for `PermissionRequest`, waited for a reply file or misbehaved on request. Claude ran with `--setting-sources project`; Codex with trust passed by `-c` for that run only. API keys were left out of the environment.

`~/.claude/settings.json`, `~/.codex/config.toml` and `~/.codex/hooks.json` are byte-for-byte unchanged. The runs did leave the engines' usual records: trust entries in `~/.claude.json` for three scratch folders, and session transcripts under `~/.claude/projects` and `~/.codex/sessions`. The user's Codex `SessionStart` hook still loaded. Only the spike's own tmux server (`-L s3spike`) was stopped.

| Engine | Tokens | At list price |
|---|---|---|
| Claude Haiku 5.5 ([price](https://platform.claude.com/docs/en/about-claude/pricing)) | 76 input, 64k cache write, 734k cache read, 3k output | $0.020 |
| GPT-6 Luna ([price](https://developers.openai.com/api/docs/pricing)) | 80k input, 884k cached, 2k output | $0.018 |
| **Total** | | **about $0.04** of the $2 approved |

Both ran on subscription sign-ins, so these are equivalents, not charges. Calls the engines make without recording them in a transcript are not counted.

Scripts and raw logs: `/private/tmp/claude-501/s/076765851610/scratchpad/s3` (temporary).

## Second run

**Run:** 26 December 2026, same versions and models, for phone-13. This time the app's own code made the agents' files (`HiveManager.ensureAgent`), and the engines were started with them: Claude with its `--settings` file, Codex with its own Codex home and the app's hook trust flag. The hook command was replaced by the logging one. Then a second pass used the finished script, hook server and approvals, with nothing replaced.

**The app's way of starting both engines runs the hook.**

### Which tools honor an answer

Allow and deny were both tried unless the table says otherwise. After a deny nothing ran.

| Engine | Tool | Honored | The input shows the whole action |
|---|---|---|---|
| Claude | `Bash`, also with the sandbox turned off | Yes | `command`, `description`, `dangerouslyDisableSandbox` |
| Claude | `Write` | Yes | `file_path`, `content` |
| Claude | `Edit` | Yes | `file_path`, `old_string`, `new_string`, `replace_all` |
| Claude | `Monitor` | Yes | `command`, `description`, `timeout_ms` |
| Claude | An MCP tool (stdio) | Yes | The tool's own input |
| Codex | A command outside the sandbox, or with network. Both come as `Bash` with `sandbox_permissions: require_escalated` | Yes | `command`, `description` |
| Codex | `apply_patch` | Yes | The whole patch, in `command` |
| Codex | An MCP tool | Yes | The tool's own input |
| Codex | A sub agent's command and patch | Allow only tried | As above |
| Codex | `write_stdin`, typing into a running command | Allow only tried | **No.** It doesn't say which program, and no event follows |
| Codex | Extra permissions (`request_permissions`) | Off in 0.180.0 | |

The code's list (`TESTED` in `src/core/approvals.ts`) has the rows that say yes, except `write_stdin`. Claude writing to its own `.claude` folder wasn't reached: the model wouldn't try.

### What the events say

- Claude's `PostToolUse` and `PostToolUseFailure` carry the same `tool_name` and `tool_input` as the request. Codex's carry only `command`, and a failed command still gives `PostToolUse`. MCP inputs are the same in both.
- No event follows a deny, until the turn ends.
- **A "No" in the terminal gives no event at all,** in either engine, until the next prompt.
- Claude's `permission_prompt` notification comes about 6 seconds after the request, on the main agent only, even if a hook allowed it meanwhile.
- Sub agents' events carry `agent_id` and `agent_type`, in both engines. A sub agent ends with `SubagentStop`. In Claude the parent's `Stop` came **before** its background sub agent's request, and each notice about a sub agent gives the parent another `UserPromptSubmit`. Neither ends the sub agent's request.
- `cwd` in Codex's request follows the command's own folder.

### The finished script

| What was done | Result |
|---|---|
| Allow, in both engines | It ran, and `PostToolUse` settled the answer as applied within 0.1 s |
| Deny, in both | Nothing ran. `Stop` settled it as applied |
| Esc in the terminal while the request was held | The connection closed at once, and the request was gone |
| Let go, then "Yes" in Codex's terminal | The native prompt appeared, and `PostToolUse` cleared the reason |
| The office's process killed while both were held | Both engines had their own prompt within 3 s. Nothing ran |

### Found later: Codex ends its turn while the hook waits

Seen with Codex 0.180.0 and `gpt-6-luna`: the model polls the waiting command, gives up after 2 to 3 minutes and ends the turn, with the hook still running and `Stop` already sent.

| Then | Result |
|---|---|
| The hook allows | The command runs, and `PostToolUse` follows |
| Esc at the idle prompt | Nothing: the hook goes on waiting, and a later allow still runs it |
| A new prompt, the hook still waiting | The new turn runs, and a later allow still runs the old command |
| The hook ends with no output, at any point after | No prompt appears and nothing runs. The screen may still list the command as run |

### Not tried

Claude in `auto` or `acceptEdits` mode, Codex with automatic approval review or through its daemon, `ExitPlanMode`, an MCP server over HTTP, Windows.

### Spend

| Engine | Tokens | At list price |
|---|---|---|
| Claude Haiku 5.5 | 52 input, 119k cache write, 813k cache read, 5k output | $0.032 |
| GPT-6 Luna | 24k input, 532k cached, 2k output | $0.009 |
| **Total** | | **about $0.04** of the $1 approved |

The user's `~/.claude/settings.json`, `~/.codex/config.toml`, `hooks.json` and `auth.json` are byte for byte what they were (SHA-256, before and after). Claude ran in a folder that was already trusted from the first run. The engines kept their usual records, as in the first run.

## Idle time on Linux

Electron 32.3.3 in a container (Debian 13), asked once a second. Electron never reports a locked screen on Linux.

| Session | Idle time |
|---|---|
| X11 (Xvfb) | Right: it rises, and drops when the mouse moves |
| Wayland (sway 1.10), native | Always 0 |
| Wayland, through XWayland, as Electron 32 starts by default | Always 0, whether the pointer moved or not |

So under Wayland approvals stay at the desk, and `phone:state` says so. Under X11 the idle time is used. A computer whose idle time never leaves 0 for ten minutes counts as one that can't tell. Hyprland on the user's own machine wasn't tried ([real-phones.md](../implementation-plans/phone/real-phones.md)).
