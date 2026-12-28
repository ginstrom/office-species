# Cost and context: design

Covers [#13](https://github.com/ginstrom/office-species/issues/13) (keep test logs and polling out of the agents' context) and [#14](https://github.com/ginstrom/office-species/issues/14) (choose a cheaper model for routine work and escalate when it gets hard), for 0.1.0.

## 1. Purpose and status

Agents pay for the same information more than once. A test log is read by each agent that needs the failure, a long command is polled turn after turn, and a job that only runs a suite goes to the same model as a hard bug.

This design adds two things:

- **`md-run`**, a command every agent has. It runs a test command, keeps the full log on disk and prints a short receipt. If the command takes long, the agent ends its turn and the app wakes it once.
- **Levels.** A temp's job is `routine`, `normal` or `hard`. Each level names a model and an effort for each engine. A temp that gets stuck is started again one level up with the evidence, and the app asks you before it goes above the level you allow.

**Status:** built, following [the plan](../implementation-plans/cost-and-context/index.md). The recommendations in section 8 stood. Results are in the [replay](../implementation-plans/cost-and-context/results-replay.md) (A8) and the [comparison of levels](../implementation-plans/cost-and-context/results-levels.md) (A15). The live check with signed-in engines on Linux is still open ([steps](../releasing.md)).

Build #13 first. #14 passes `md-run` receipts along as evidence.

## 2. Requirements and scope

| ID | Requirement | Issue | Accepted when |
|---|---|---|---|
| R1 | `md-run` records the real exit status, elapsed time, failing test IDs and a reference to the full local log, for `node --test` | #13.1 | A1, A2 |
| R2 | An agent can fetch one failure, a range of lines or matching lines | #13.1 | A2 |
| R3 | Code alone decides passed, failed, timed out, stopped or lost. The agent that started the run is woken once, and no model turn asks whether it finished | #13.2 | A3, A4, A5 |
| R4 | Logs are kept per workspace, pruned, and redacted in everything `md-run` prints. An unknown format still reports its exit status and lets the log be read | #13.3 | A6, A7 |
| R5 | A replay compares model calls and input tokens for a pass, a verbose failure and a timeout | #13.4 | A8 |
| R6 | You can set model and effort by task type (level), and a job can override them | #14.1 | A9 |
| R7 | The choices come from the installed engine. The choice and its reason are shown | #14.2 | A9, A10 |
| R8 | Pinned models, the job's engine and spending limits are respected. Going above the allowed level needs your answer | #14.2 | A11, A12 |
| R9 | Escalation has a fixed trigger and a cap, and carries the failure and evidence | #14.3 | A13 |
| R10 | Each attempt records actual model, effort, tokens and estimated cost. An unknown price says so | #14.3 | A14 |
| R11 | A comparison counts retries, total spend and successful outcomes against the current default | #14.4 | A15 |

**Constraints**

- The app doesn't use or mention `runlog`, `stage-watch` or anything else in a person's dotfiles. It needs no Python.
- A failure in either feature leaves ordinary terminal work and temps usable.
- `md-run` never gives a command more access than the agent already has.

**Not in 0.1.0** (deferred, in rough order of value)

- Parsers for other formats: vitest, jest, pytest, Playwright, type checkers. They work today as "unknown format".
- Waiting on GitHub Actions or other remote jobs. `stage-watch` does this; #13 asks for one test workflow first.
- Levels for lasting agents and the bear. They keep the model on their card, which counts as pinned. An effort flag can already be typed into an agent's command line.
- Levels on engines other than Claude Code and Codex. They run as they do now.
- Climbing to a different engine.
- Detecting "stuck" from repeated receipts, reusing a receipt because the files haven't changed, and a screen that browses logs.
- A size cap on a single log. The timeout is the bound.

## 3. Current system

Read in the code at 5e15e1a unless marked otherwise.

**Commands for agents.** [`hive.ts`](../../src/main/hive.ts) `writeBrokerTools` installs `md-limits` and `md-models` as scripts in `<hive>/bin` with launchers on every agent's PATH, run by the app's own Node. The launchers set `ELECTRON_RUN_AS_NODE=1`. They call the loopback [integration broker](../../src/main/integrationBroker.ts), whose token tells the app which agent is asking.

**Sandbox.** Claude Code and Codex agents run shell commands in an OS sandbox. `sandboxWritableDirs` lets both write the project, the agent's folder and the hive root.

**Waking.** Mail wakes an idle agent ([`workerWake.ts`](../../src/main/workerWake.ts), `hiveNudge.ts`), and the wake carries the message text. The app can already send mail as `system`.

**Temps.** An agent writes `spawn-requests/<id>.json`. `processSpawnRequest` in [`index.ts`](../../src/main/index.ts) starts it through [`workerLaunch.ts`](../../src/main/workerLaunch.ts). A 1.5 second tick releases a temp when it sends `"act":"done"`, and stops it when it passes its token cap or prints nothing for 20 minutes. Requests take `model` but not effort. The reaper would stop a temp that is quietly waiting on a long suite.

**Records.** [`workerHistory.ts`](../../src/shared/workerHistory.ts) saves requested `model` and `effort`, one token total and the result. It has no cost. Nothing in the renderer shows it.

**Models.** [`engineModels.ts`](../../src/core/engineModels.ts) lists a catalog shipped with the app. That catalog is already behind the installed engines: it lacks Opus 5.6, Sonnet 5.6 and GPT-6.3 Astra. #8's [feature probe](../../src/main/engineFeatures.ts) asks each engine for its version, help and flags without starting a session.

**Cost.** Claude Code reports its own cost estimate by telemetry. Codex, Antigravity and Qwen samples carry `usd: 0`, which means unknown. [`pricing.ts`](../../src/main/pricing.ts) prices any unknown model as Sonnet, and several of its rows are out of date (section 6).

### What the installed engines offer

Checked on 26 December 2026 on macOS. None of these used a model turn.

| | Claude Code 2.1.358 | Codex 0.180.0 |
|---|---|---|
| Model flag | `--model <alias or id>` | `-m, --model <MODEL>` |
| Effort flag | `--effort low\|medium\|high\|xhigh\|max` | `-c model_reasoning_effort=<level>`. Interactive `codex` rejects `--effort` (`codex --effort high --help` exits 2) |
| Ask for models | `initialize` control request over `claude -p --input-format stream-json --output-format stream-json`. Returns `models[]` with `value`, `resolvedModel`, `displayName` and `supportedEffortLevels` | `model/list` in `codex app-server`, already used by [`recommendedModel.ts`](../../src/main/recommendedModel.ts). Returns `model`, `isDefault`, `hidden`, `defaultReasoningEffort` and `supportedReasoningEfforts` |
| Effort varies by model | Yes. Haiku 4.5 lists none, Opus 4.6 has no `xhigh` | Yes. Some have `ultra`, and GPT-6.3 Astra also has `persistent` |
| Unsupported effort | Falls back to the highest supported level below it ([docs](https://code.claude.com/docs/en/model-config)) | Not documented where we looked |
| Actual model and effort | Telemetry attributes `model` and `effort` ([docs](https://code.claude.com/docs/en/monitoring-usage)) | `turn_context` rows in the session file carry `model` and `effort` |

Claude Code already limits one command's output: about 30,000 characters inline, then a preview and a file path ([docs](https://code.claude.com/docs/en/tools-reference)). So one Claude agent doesn't read all 20,000 lines today. The remaining waste is the excerpt, the follow-up reads, the polling, and each later agent repeating them. The replay has to measure that and not assume a big saving.

## 4. Proposed behavior

### 4.1 Running a test with `md-run`

```
md-run [--timeout 30m] [--label "unit tests"] -- npm run test:focused
md-run show 12 [--failure "group > adds" | --lines 200-260 | --grep "ECONN"]
md-run list
```

The command runs in the agent's own shell, sandbox and folder. `md-run` waits for a short time, then does one of two things.

**It finished in time.** `md-run` prints the receipt and exits with the command's own exit code:

```
run 12: FAILED, exit 1, 41 s, 20,113 lines
npm run test:focused
1 failing of 412:
  group > adds   test/a.test.cjs:2
    1 == 2
Full log: <hive>/runs/office-species-3f9a1c/12/output.log
More: md-run show 12 --failure "group > adds"
```

**It's still going.** `md-run` leaves it running, exits 75 and prints:

```
run 13: still running after 90 s. This is not a result.
You'll get one message when it ends. Don't check on it. Go on with other work or end your turn.
```

When it ends, the app sends the agent that receipt as one message, which wakes it if it's idle.

The outcomes are:

| Outcome | How it's decided | Exit code from `md-run` |
|---|---|---|
| passed, failed | the command's exit status, never the parsed text | the command's |
| timed out | `--timeout` passed (default 30 minutes, maximum 4 hours). The command and its children are ended | 124 |
| stopped | the agent was torn down, or the command was killed by a signal | 128 + signal |
| lost | the supervisor stopped reporting (the computer restarted, or the sandbox ended it) | none, message only |

Edge cases:

- **Exit 0 with failing tests in the text** is "passed, but the output lists failures". The exit status wins and the receipt says both.
- **Unknown format:** exit status, time, line count and the last 20 lines. `--failure` answers "no parsed failures; use --lines or --grep".
- **The app can't be reached, or the engine can't receive mail:** `md-run` doesn't hand off. It waits in the foreground until the command ends.
- **The app quits during a run:** the run goes on. The app sends the message after it starts again.
- **Two agents run at once:** each run has its own number and folder.

### 4.2 Choosing a level

A level is a task type. The bear, or any agent starting a temp, puts it in the request:

| Level | Meant for | Claude Code default | Codex default |
|---|---|---|---|
| `routine` | A mechanical job with a clear check: run this and report, rename, reformat, collect facts | `haiku`, engine's effort | engine's model, `low` |
| `normal` | Everything else, and any request with no level | what temps use today | what temps use today |
| `hard` | Diagnosis that `normal` couldn't finish, or a job you call hard | `opus`, `xhigh` | engine's model, `xhigh` |

The Codex defaults name no model, because those names go out of date. The Claude aliases follow its releases.

The brief tells the bear to use code first: if the job is only running a command, use `md-run` and start no temp.

In Settings, Autonomy & Budgets, a table shows the three levels for each of the two engines. Each row has a model picker and an effort picker, filled from what the installed engine lists. **Use without asking** is `routine`, `normal` (default) or `hard`.

The Temps tab shows each temp's level, model, effort and reason, such as "Routine · Haiku 5.5 · effort medium · only runs the suite". A new Finished list under it shows past temps, with attempts at the same job grouped together.

### 4.3 Asking before going higher

A request above the allowed level doesn't start. Neither does one that names a model, or a higher effort, that isn't in the allowed rows, even a cheaper model (rule 4 in 5.2). A question appears in Ask Me with the job, the agent asking, the model and effort, the reason, and the cost of earlier attempts. The choices are:

1. Use it for this job
2. Use `normal` instead (or the highest allowed level)
3. Don't start it

Other requests carry on meanwhile. A dismissed or declined question counts as 3, and the asker is told. The question waits as long as it needs to, with one exception. An inbound message (Slack, webhook or schedule) goes to the orchestrator after 2 minutes, as when no temp slot frees, and its question closes. The next attempt at a job that already had a temp isn't handed on.

### 4.4 Escalating

A temp below `hard` is told: stop if the same check still fails after two real attempts, or if you can't explain the failure. Then send your done message with `"stuck": true`, what you tried, and the run numbers.

The app then starts the job again one level up on the same engine. The new temp gets the original objective plus:

```
[EARLIER ATTEMPT] routine, Haiku 5.5, effort medium. It reported it was stuck.
What it tried: <its summary, up to 2,000 characters>
Its branch: <branch>, if it left work
Runs: 12, 14. Read them with `md-run show`. Don't rerun the suite just to see the failure.
```

The rules:

- **One attempt per level for each job.** That's the cap: at most three attempts, and by default the third needs your answer.
- **Only `stuck` climbs.** An idle temp, a crash, a sign-in failure or a spent token cap is reported to the asker as it is now. A better model doesn't fix those.
- **An answer that turns out wrong** can be sent up by the asker with `{"retryOf": "<id>", "because": "..."}`. It counts as the same job and the same cap.
- **At the top, or when a limit blocks the next attempt,** the asker gets the evidence and the total spent. The app stops there.

## 5. Technical design

### 5.1 `md-run`

**Proposed files**

| File | Holds |
|---|---|
| `resources/md-run.cjs` | The command and its supervisor. Plain Node, no packages. Bundled as `md-secret.cjs` is, with a launcher written by `writeBrokerTools` |
| `src/shared/runReceipt.ts` | The record type, states, message text and limits, used by main. The script carries its own parser, and a test runs both on the same fixtures |
| `src/main/runWatch.ts` | Watches registered runs, sends the one message, prunes. No Electron import |

**Store.** `<hive>/runs/<workspace>/<n>/` with `run.json`, `output.log` and `beat`. `<workspace>` is the folder's name plus 6 hex digits of a hash of the real path of its git common directory, so all worktrees of a repo share it. Outside git it's the folder's real path. `<n>` is claimed by creating the folder, trying the next number if it exists. Folders are mode 0700 and files 0600. Add `/runs/` to `HIVE_IGNORE_LINES`, so logs never enter hive history. They must also stay out of MemPalace.

It's outside the temp's own folder because that folder is deleted at teardown, and the next attempt needs the log.

**`run.json`**, written by rename:

```ts
interface RunRecord {
  v: 1; n: number; workspace: string; cwd: string;
  command: string;            // redacted
  label?: string;
  commit?: string; dirty?: boolean;
  startedAt: number; endedAt?: number; timeoutMs: number;
  state: 'running' | 'passed' | 'failed' | 'timed-out' | 'stopped';
  exitCode?: number; signal?: string;
  lines?: number; bytes?: number;
  format?: 'node-test';       // absent: unknown
  totals?: { tests: number; failed: number };
  failures?: { id: string; at?: string; detail: string; line: number }[];
}
```

**Process.** `md-run` always starts a detached supervisor, which starts the command in its own process group with no stdin and writes both streams to the log. The front process waits for the record. This way a short and a long run take the same path. The supervisor touches `beat` every 10 seconds, enforces the timeout (SIGTERM, 10 seconds, SIGKILL to the group), and stops the command if a `cancel` file appears. `md-run` removes `ELECTRON_RUN_AS_NODE` from the command's environment, since its own launcher added it.

I checked the hand-off under `codex sandbox` with workspace-write on this Mac: a detached child outlived the command and stayed inside the sandbox. Linux isn't checked (section 8).

**How long it waits.** The app sets `MD_RUN_WAIT_MS` when it starts an agent: 90 seconds for Claude Code, whose shell limit is two minutes by default, and 8 seconds for Codex, whose shell gives control back to the model sooner. Other engines get 60 seconds. The plan must confirm the Codex number in a live session.

**Handing off.** Before it returns early, `md-run` calls a new broker route, `POST /runs/watch` with `{workspace, n}`. The app takes the owner from the broker token, never from the file, and refuses a path that isn't a plain run folder under the store. A refusal or no answer means `md-run` keeps waiting. The front process and the app can't both report: if the run ends before the watch is accepted, `md-run` prints the receipt and registers nothing.

**Waking once.** The app keeps its watch list in `userData/run-watches.json`, and the existing 1.5 second tick reads each watched `run.json`. A watch goes `watching` to `sending` to `sent`. The app saves `sending` before it calls `hive.send`. After a crash, a watch in `sending` is looked up by run reference in the agent's inbox and `.done` before it's sent again. A run is lost when `beat` is over 60 seconds old at two checks 30 seconds apart, which allows for a laptop waking from sleep. If the timeout plus 60 seconds passes with no final state, it's also lost.

A temp with a run being watched isn't idle, so the reaper leaves it alone until that run's deadline. Teardown writes `cancel` for that agent's running runs and drops its watches.

**Parsing `node --test`.** Read both of its text formats: TAP, which Node 22 prints when output isn't a terminal, and the spec format. An ID is the subtest names joined with ` > `, then the file and line from `location`. A parent that failed only because a child did is left out. A parser error is treated as an unknown format and never changes the outcome.

**What's printed.** Everything `md-run` prints and every message the app sends goes through the rules in [`redactSecrets.ts`](../../src/shared/redactSecrets.ts). The script needs its own copy, held in step by a test, as `voice-messages.test.cjs` does now. The raw log isn't redacted. Limits: a receipt is at most 4 KB, 30 failing IDs and 12 lines of detail for each of the first three failures. `show` prints at most 200 lines or 16 KB, and says how to get the next part.

**Retention.** A new `runLogs` policy in [`retention.ts`](../../src/shared/retention.ts): the newest 50 runs per workspace, nothing over 14 days, and 500 MB in all, oldest first. A running or watched run is never removed. It uses the sweep's existing gates.

**What agents are told.** One line in every agent's brief, and a section in `PROTOCOL.md` and the capabilities skill: run tests with `md-run`; pass run numbers and not pasted logs; don't poll.

### 5.2 Levels

**Proposed files**

| File | Holds |
|---|---|
| `src/shared/levels.ts` | Types, defaults, `resolveLevel` and `nextAttempt`. Pure |
| `src/main/engineCatalog.ts` | Asks Claude Code and Codex for models and efforts |
| `src/main/levelGate.ts` | Questions waiting for an answer, approvals and attempt chains, in `userData/levels.json` |

Changed: `workerLaunch.ts`, `index.ts`, `workerHistory.ts`, `telemetry.ts`, `codexUsage.ts`, `engineModels.ts`, `pricing.ts`, `config.ts`, the hive brief, `WorkersTab.tsx`, `SettingsModal.tsx` and the locale files.

```ts
type Level = 'routine' | 'normal' | 'hard';
interface LevelChoice { model?: string; effort?: string }   // absent: the engine's own
interface LevelsConfig {
  allowed: Level;                                            // default 'normal'
  claude?: Partial<Record<Level, LevelChoice>>;
  codex?: Partial<Record<Level, LevelChoice>>;
}
// Added to SpawnRequest. All optional.
interface LevelRequest { level?: Level; why?: string; effort?: string; retryOf?: string; because?: string }
```

**Catalog.** `engineCatalog` runs the two questions in section 3 with a 10 second limit, no agent, no hooks and no project settings. It keeps an answer until the engine's version changes, an hour passes, or somebody presses Recheck. `md-models` gains the live models with their efforts. If an engine doesn't answer, the app's own catalog is used, effort is "engine default" only, and Settings says it couldn't check.

**Resolving a request**, in order. The first match wins, and each gives a reason that's shown and saved.

1. The engine is decided exactly as now. Levels never change it.
2. The engine isn't Claude Code or Codex: start as now. "This engine has no levels."
3. The model is pinned: a clone's source card names one, or the default command in Settings has a `--model`. Use it. It never climbs.
4. The request names `model` or `effort`, in its fields or in `command`: that's the per-job override. It's allowed when it's the same model as an allowed level's, at that level's effort or lower. Anything else is asked about. It doesn't climb by itself.
5. Otherwise use the level, or `normal` when there's none. A level above `allowed` is asked about.

An agent writing `--model` into `command` gets rule 4, so that isn't a way around the question.

Before a start, an effort the model doesn't list becomes the nearest lower one it does. A level's model that the engine no longer lists is treated as a request for `normal`. An override that isn't listed is still asked about, with a note saying so, because Claude Code accepts IDs it doesn't list.

`normal` for Claude keeps `subAgentDefaultModel` and today's order when its row is empty, so an upgrade changes nothing for requests with no level.

**Flags.** Claude Code gets `--effort` when its help lists it, using #8's `helpHasOption`. If it doesn't, start without effort and record "engine default". Codex gets `-c model_reasoning_effort=<level>`, since it has no `--effort` flag.

**Approvals.** The request moves to `spawn-requests/.asking/`, and the app adds a blocked card with the question and its three options. The answer counts only when it comes through main's `hive:answerQuestion(s)` handlers. Agents can write `tasks.json` and the request file, so neither is trusted: `levels.json` holds the app's own copy of the request, and the approved start uses that copy, once. Phone support should call the same function, which gives #16 this question for free.

**Limits.** Before any start above `routine`, and before every escalation, check:

- The office's token limit for the period isn't passed.
- The engine has no usage window at 100%.
- For a job with a `tokenCap`, the cap covers the whole chain. The next attempt gets what's left.

A blocked first start waits in the queue and the asker is told once. A blocked escalation ends the chain.

**Chain.** Attempts are `<id>`, `<id>-a2` and `<id>-a3`. `levels.json` keeps the original request, the levels used and each result, so a restart can't lose the count or start an attempt twice. The next attempt is written after the earlier temp is torn down, when its branch is known. While the app is escalating, the stuck temp's done reaches the asker as a note, so the bear doesn't start a second one. That needs `setQuietDone` to see the message as well as the sender.

**Records.** `WorkerHistoryEntry` gains optional fields, so old rows still load:

```ts
level?: Level; why?: string; chain?: string; attempt?: number; stuck?: boolean;
modelUsed?: string; effortUsed?: string;         // from the engine, not the request
calls?: number;
tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number };
usd?: number; usdFrom?: 'engine' | 'list-price'; // both absent: price unknown
```

- Claude Code: telemetry for model, effort, tokens and cost. `calls` counts `api_request` events, which the collector doesn't read yet.
- Codex: the session file for model, effort and tokens. `calls` counts new `token_count` rows.
- Cost: the engine's own figure if there is one. Else `knownPrice(model)`, a new exact-ID lookup in `pricing.ts` that returns null for anything it doesn't list. The Sonnet fallback isn't used here.
- A chain's total with any unknown part reads "at least $0.12, one attempt's price unknown".

Costs are labelled "estimated at list price". On a subscription they aren't what you pay.

## 6. Consequences

**Behavior change.** An agent that names a model for a temp now triggers a question, unless an allowed row has that model at that effort or higher. A cheaper model asks too, because the app compares names and not prices. That includes a model you asked the bear for in chat, because the app can't prove who chose it. Setting **Use without asking** to `hard` only covers the pairs in your table.

After an upgrade, a copy of an agent hired before it can ask, because the app has no record that a person chose that agent's model. Picking the model in Edit and saving ends that.

Every new temp except a `routine` one now waits while the office's token limit is spent or its engine's usage window is full. Before, those limits didn't hold a temp back. An inbound message that waits goes to the orchestrator after 2 minutes.

**Wrapper commands.** A request can't name one: only an engine the app knows is started, by its bare name (phone-17, [`tempRequest.ts`](../../src/main/tempRequest.ts)). A wrapper that a person set as the default command still runs. It has no levels unless the request says `"provider": "claude"`, since the app can't tell what a wrapper runs. Flags other than the model and effort are asked about too.

**Security.** The app never runs an agent's command itself, because that would skip the sandbox. In ask-first mode, `md-run -- npm test` asks every time. The app must not add an allow rule for `md-run`, since that would approve anything behind it. Both engines offer to save one (`md-run *` in Claude Code, a prefix the model proposes in Codex), so in ask-first mode the app gives each agent a rule that asks, which wins over a saved one ([`mdRunAsk.ts`](../../src/main/mdRunAsk.ts)). It covers `md-run` by name, and on Codex by its launcher's full path too. **Known limit:** only agents started with the app's own ask-first flags get the rule. One hired with flags typed by hand, such as `--permission-mode acceptEdits` or `-a untrusted`, doesn't, so an approval saved there can let any command through. On Codex an approved run can still start in the read-only sandbox and fail, and then a second prompt asks to run it outside. An agent in auto mode gets no such rule, because it would stop at a prompt nobody sees. Raw logs can hold secrets, as they do today in the engines' own files. They're readable only by your user account, though any agent on this computer can open them. The workspace folder is organization, not a wall between agents.

**Test output is untrusted text.** The receipt puts it in a message, so the message marks it as output from a command.

**Prices.** `pricing.ts` has Opus at $15 and $75 per million tokens. The [current list](https://platform.claude.com/docs/en/about-claude/pricing) has Opus 5.6 at $4 and $20. Haiku 5.5 has two prices by prompt length, so it can't be priced from totals and stays unknown unless Claude Code reports a cost. `knownPrice` starts with rows checked on the day it's written. We didn't verify Codex prices.

**A cheaper first try can cost more.** Every escalation pays for a new session's context. That's why only `stuck` climbs and why R11 compares whole jobs.

**Upgrade and rollback.** All new fields are optional. An older version ignores `runs/` and `levels.json`. Setting every row to the engine's default gives the old behavior.

**Text.** New screens need strings in all 11 locales, Japanese first. `check:locales` covers it. Briefs and messages to agents stay in English.

## 7. Verification

No model is needed for A1 to A7 or A9 to A14. Those are `node --test` files using fake engines and small scripts, as the existing temp tests do.

| | Scenario | Expect |
|---|---|---|
| A1 | A suite that passes | Exit 0, a receipt under 1 KB, log complete |
| A2 | 20,000 lines with a failure on line 12, in TAP and in spec format | Exit 1 and the right ID and line. `show --failure` and `--lines 1-30` give the failure. No second run |
| A3 | A run longer than the wait | Exit 75, then exactly one message to the agent that started it |
| A4 | A command that ignores SIGTERM and has a child | Timed out, both processes gone, one message |
| A5 | The app restarts in `watching` and in `sending`; the supervisor is killed; the agent is torn down | One message, one message, "lost" once, none with the command ended |
| A6 | A fake key and a bearer token in the output and the command | Absent from receipt, message, `show` and `run.json`. Present in the log, which is mode 0600 and not in hive git |
| A7 | An unknown format, a parser that throws, a 60th run, a 15-day-old run, a second workspace | Exit status still right. Pruned as stated. The other workspace is untouched |
| A9 | Each level on each engine, an effort the model lacks, an override | The expected flags and reason |
| A10 | An engine that answers, times out, or gives something unreadable. Fixtures from 2.1.358 and 0.180.0 | Live list, or the app's list with "couldn't check". Temps still start |
| A11 | `hard`; `--model fable` inside `command`; a forged answer in `tasks.json`; a request edited while waiting; an answer sent twice | Asked, asked, ignored, app's copy used, one start |
| A12 | A clone with a model; a spent token limit; a chain with a `tokenCap` | Model unchanged; not started; remainder passed on |
| A13 | Stuck at routine, then at normal; idle; crash; restart between attempts | One climb, then a question. No climb for idle or crash. No duplicate |
| A14 | Known price, unknown price, a mix, an old history row | Labelled as in 5.2. Old row still shown |

**Live check.** With both engines on macOS and Linux: one short run, one handed-off run that wakes the agent, and one escalation.

**A8, the replay (#13).** Use a small fixture repo with a pass, a verbose failure and a timeout. Give a temp the same job twice: with `md-run`, and with the brief line and command removed. Do each three times on Claude Code and once on Codex. Compare calls and input tokens (new, cache write and cache read, separately), and whether the temp named the failing test. Then have a second agent explain the failure from the run number, and check in its transcript that it didn't rerun the suite.

**A15, the comparison (#14).** Two jobs, each three times on Claude Code: a routine run, and a failure that only appears under one environment setting. Compare "all normal" with levels starting at `routine`. Report every attempt, success against a fixed answer, retries and total spend. Three runs show a direction, not a proof, so publish the numbers even if levels cost more.

Both live in a manual script in `test/`, like `usage-cache-benchmark.manual.cjs`, and never run in CI.

## 8. Open questions and assumptions

**For you**

| | Question | Recommendation |
|---|---|---|
| Q1 | May the bear use `routine` from the first day, or should levels start switched off? | On. Requests with no level don't change, and a stuck job climbs once by itself |
| Q2 | Which level needs no question? | Up to `normal`. `hard` asks each time |
| Q3 | Should `routine` on Claude be Haiku or Sonnet? | Haiku, as in your review skill. It costs far less, and A15 will show whether it holds up |
| Q4 | A model you ask the bear for in chat will still raise one question. Is that acceptable? | Yes. Otherwise any agent could claim you asked |
| Q5 | The two comparisons use paid model calls. May we run them, and with what cap? | Yes, stopping at $10 at list price across both |
| Q6 | Is `node --test` the right first format? | Yes. This repo uses it, so we can test on ourselves. Vitest or pytest would be next |

**To check in plan step 1**

- **Linux hand-off.** Linux sandboxes can end every process when the command ends, which would lose handed-off runs. Test a detached child under Claude Code and Codex on Linux. If it doesn't survive, `md-run` waits in the foreground there. Claude Code can then use its own background commands, which notify it when they end. Codex would still poll on Linux, and the release notes must say so because R3 wouldn't be met there.
- **Codex's shell wait,** for `MD_RUN_WAIT_MS`.

**Assumptions**

- "Role or task type" in #14 is met by task type. Roles in this app are free text, so there's nothing fixed to attach a model to.
- `initialize` in Claude Code's stream-json mode is what its Agent SDK uses, but it isn't in the CLI help. If it changes, the app falls back to its own catalog. Add it to the release checklist from #8.
- The app ships its own small runner and doesn't share code with the orchestrator skills.
