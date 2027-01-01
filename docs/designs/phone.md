# Phone support: design

Covers [#15](https://github.com/ginstrom/office-species/issues/15) (check the office from a phone and get alerts) and [#16](https://github.com/ginstrom/office-species/issues/16) (give instructions and answer approvals), for 0.1.0. It builds on the [architecture brief](../architecture/phone.md), which has the alternatives and the evidence.

## 1. Purpose and status

On the train you want to know what's still running, whether anybody is waiting for you, and where the result is. If somebody is waiting, you want to answer and see that the answer got through.

The desktop app serves a web app to phones you've paired. The phone reaches it over a private network such as NetBird. A paired phone can read. With a separate permission, granted on the desktop, it can also act.

**Status:** built, for 0.1.0, by the [implementation plan](../implementation-plans/phone/index.md). Approved by the user on 26 December 2026, with all six recommendations in section 8, scan-to-pair, and the rule that a phone takes over approvals only while you're away. [The guide](../phone.md) describes what shipped. It has been tried on one Android phone with Claude Code; [the rest is still to try](https://github.com/ginstrom/office-species/issues/57).

**What turned out differently**

- **Hook scripts** and engine settings moved out of the hive, to `.office-species` in the home folder, because an agent could change them and approve itself (phone-16, not planned here).
- **The desktop card** has only "Answer in the terminal". The user hasn't confirmed this.
- **"Allow once"** turns on once the end of the action has stayed on screen for a moment, so a fling past it doesn't count. It also starts its second again when the buttons move.
- **The reason shown for a request that is gone** is that of the agent's terminal, which may be an earlier prompt's, except after an answer from the phone.
- **Tools named like a key** (with "sk-" and 16 more characters) stay at the desk.
- **The phone also answers with you at the desk,** since after 0.1.0. Claude Code's main agent asks in both places. Codex and helpers only by a setting that is off at first (4.5).
- **On Linux under Wayland** the idle time reads 0, so nobody counts as away: Codex's and helpers' approvals stay at the desk unless that setting is on, and alerts may never be sent.

- **S3** (what the terminal does while an approval waits) is [done](../architecture/phone-spike-s3.md). Sections 4.5 and 5.7 follow it.
- **S1** (alerts on an iPhone under our certificate) needs a real iPhone. It blocks iPhone alerts and nothing else.

**Settled by the user**

| Decision | Choice |
|---|---|
| How the phone trusts the computer | The app's own certificate authority (CA). Your own certificate is an option |
| What runs on the phone | A web app. No App Store or Play Store app |
| Engine permission requests | In 0.1.0, as "allow once" or "deny" only |
| When the phone takes over an approval | Claude Code's main agent: always, beside its terminal. Codex and helpers: while you're away (the screen is locked, or nobody has touched the computer for 2 minutes), or always if you turn that on. In 0.1.0, only while you're away |
| Phones | Both iPhone and Android are tested. Each is its own track, built in parallel on a shared core |
| Network | NetBird, which is open source, is the one we document. It hasn't been tried with the app yet |
| Paid model time | Up to $2, for S3 only |

## 2. Requirements and scope

| ID | Requirement | Issue | Accepted when |
|---|---|---|---|
| R1 | A portrait view shows decisions first, then active jobs with their owners, then recent results. A job opens to its history. Japanese is readable at phone width | #15.1 | A1, A2 |
| R2 | Phone access is off by default. Pairing starts on the desktop with a short-lived, single-use code. The connection is encrypted. You can revoke a phone | #15.2 | A3, A4, A5 |
| R3 | The guide explains connecting from away, and what leaves the computer | #15.2 | A6 |
| R4 | Each phone can turn on alerts for decisions, failures and final delivery. They keep private details off the lock screen, open the right job and don't repeat | #15.3 | A7, A8 |
| R5 | The phone shows the last contact, marks old data, and catches up when it reconnects | #15.4 | A9, A10 |
| R6 | A read-only phone can't issue a command | #15.4 | A11 |
| R7 | Control is a separate permission, granted and revoked on the desktop. With it you can send a job to the bear, answer a question, steer, pause, resume, stop, and go on with a stopped job | #16.1 | A12 |
| R8 | An approval shows the exact action, agent, workspace and consequences. The answer counts only for that request. If only the desk can answer, the phone says so and the request keeps waiting there | #16.2 | A13, A14, A15 |
| R9 | Actions go through the desktop's own functions and are recorded with device, action and outcome. Stopping someone asks first | #16.3 | A12, A16 |
| R10 | Sent, acknowledged and applied are different states. Expired commands and second taps do nothing. Nothing is queued while offline | #16.4 | A17, A18, A19 |
| R11 | Each action happens at most once, and both screens agree | #16.5 | A17 to A20 |
| R12 | What's offered follows the engine feature answers from [#8](https://github.com/ginstrom/office-species/issues/8), the same ones used for hiring | #16 comment | A15 |
| R13 | It works on a real iPhone and a real Android phone, over a network change, with the desktop window closed | #15.4 | A21 |

**Constraints**

- No hosting, relay or account of ours. No address reachable from the public internet.
- With phone access off, no port is open, and hiring, terminals and approvals look as they do now.
- A failure in phone support leaves the desktop and its agents working.
- New code goes in new files. [`index.ts`](../../src/main/index.ts) and [`hive.ts`](../../src/main/hive.ts) come from upstream and get only short calls.

**Not in 0.1.0**

- Store apps, or a native wrapper.
- Raw terminals, transcripts, diffs, or opening a result file. The phone shows a file's path.
- Hiring, deleting, killing a process, settings, schedules, and dismissing jobs or questions.
- "Always allow", editing a request before allowing it, or approving several at once.
- Extra floors. The phone shows the main office only.
- Engines other than Claude Code and Codex for approvals and stop. Their jobs and questions still appear.
- Tablet layouts, sound on the phone, and phones on Firefox or other browsers.

## 3. Current system

Read in the code at `8e0fbad`, whose source is the same as `5e15e1a`. The brief's section 2 has the overview. These are the facts the design turns on:

| Fact | Where | Consequence |
|---|---|---|
| Jobs and their events are kept in main with a rising `seq`, and at most 100 jobs are kept | [`jobs.ts`](../../src/shared/jobs.ts), [`jobHistory.ts`](../../src/main/jobHistory.ts) | The phone can read them as they are, minus file locations |
| The window sends the agent the notice about an answer, in three separate calls | [`askMeActions.ts`](../../src/renderer/src/components/askMeActions.ts) | Main has to be able to do this alone |
| The window works out who needs you, from hook events and its own store | [`glance.ts`](../../src/shared/glance.ts), [`useHive.ts`](../../src/renderer/src/hooks/useHive.ts) | This has to move to main, or the two screens will differ |
| A message from `human` to the bear with `act: "request"` opens a job, and the job keeps the message's ID | `JobBook.mail` in `jobs.ts` | The phone can link what you sent to its job. There's no event for "the bear read it" |
| The hook server answers every hook at once. Claude Code's hooks time out after 5 seconds. For Codex the script gives up after 5 and Codex after 30 | [`hookServer.ts`](../../src/core/hookServer.ts), [`hookTransport.ts`](../../src/main/hookTransport.ts), `HOOK_SHIM` in `hive.ts` | Approvals need a path that can wait |
| A hook payload can carry a sub agent's ID in `agent_id` | `onHttp` in `hookServer.ts` | An approval must take its agent from the URL or the environment, not from the payload |
| The hook script drops `tool_input` when a payload passes 200 KB | `HOOK_SHIM` | Those requests can only be answered at the desk |
| Pause, steer and stop are in memory. A stop stays set until somebody resumes. The desktop's buttons read the state once, when they're drawn | [`control.ts`](../../src/main/control.ts), [`AgentControlStrip.tsx`](../../src/renderer/src/components/AgentControlStrip.tsx) | Main must announce changes, or the desktop won't show what the phone did |
| Going on with a stopped job checks the process, folder and session, and returns problems | [`goOn.ts`](../../src/main/goOn.ts) | The phone can call it unchanged |
| Closing the window hides it. The window keeps running, and still delivers mail to agents | `hideWindow` and `backgroundThrottling` in `index.ts` | "Window closed" works for the phone too |
| Claude Code agents are denied the app's data folder. Codex's sandbox stops writes there, but I didn't find anything that stops it reading | `userDataDeny` and `sandboxWritableDirs` in `hive.ts` | Phone records go there, and anything secret or that grants access is sealed |

One more thing turned up. Codex doesn't support `continue: false` from `PreToolUse`: it reports the hook as failed and runs the tool anyway ([Codex hooks](https://developers.openai.com/codex/hooks)). So a stop can only be called applied when it was returned on an event the engine honors. That was thought to be `PostToolUse` for Codex. A real run showed it isn't ([#51](https://github.com/ginstrom/office-species/issues/51)): after a tool, Codex 0.180.0 only swaps the tool's result for the stop's words and goes on. So while a stop is set the app denies every tool, and for Codex a stop has landed only when the turn ends, or when a new one is refused. Codex also throws away a `PreToolUse` reply that has both `continue: false` and a deny, so it gets the deny alone. Claude Code 2.1.358 gets both: with `continue: false` alone, the tool it was about to run still ran.

## 4. Proposed behavior

### 4.1 Turning it on

Settings gets a section called 「スマホ」 (Phone). It has one switch, off by default. Turning it on opens a setup with four steps, each of which can be left and picked up again.

1. **Choose an address.** The app lists this computer's private addresses with the kind of network each is on. A VPN address comes first and is recommended, because it works at home and away. Public addresses aren't offered. If there's no VPN, the step links to the NetBird guide.
2. **Set up trust.** The app makes its certificates (section 5.3). A QR code opens a setup page on the phone with the steps for that phone. The desktop shows the certificate's fingerprint. "Use my own certificate" asks for a name, a certificate chain file and a key file instead, and skips this step on the phone.
3. **Install and pair.** A second QR code holds the office's address and the pairing code, so there's nothing to type. The code goes after `#` in the address, which the phone never sends to the server, and the page removes it once read.
   - **Android:** scanning opens the page, which pairs straight away and offers to install the app.
   - **iPhone:** an app on the Home Screen doesn't share storage with Safari, so pairing has to happen inside it. Scanning opens Safari, which shows how to add the app. In the app, press "Scan" and point it at the same QR code.
   - The desktop also shows the code as digits, for a phone whose camera can't be used.
4. **Confirm.** The desktop shows the kind of phone and four digits, which must match the digits on the phone. You name the phone and press 「ペアリングする」 (Pair).

The code is 8 digits. It works once, for two minutes and five tries, and only one exists at a time. A wrong or expired code gets the same answer either way.

If the computer can't seal secrets (section 5.4), setup stops at step 1 and says what to install.

**The phones list** in the same section shows each phone's name, kind, when it was last connected, its alerts, and its permissions:

| Permission | Gives | Default |
|---|---|---|
| Read | Everything in section 4.2 | On when paired |
| 「指示を出せる」 (Can give instructions) | The commands in 4.4 | Off |
| 「承認に答えられる」 (Can answer approvals) | Section 4.5. Needs the one above | Off |

Turning on either of the last two asks for confirmation and says plainly what the phone will be able to do. The phone can't ask for more. Changes reach a connected phone at once.

**Removing a phone** closes its connection, drops its alert subscription, cancels its waiting alerts, and refuses any command not yet acknowledged. The confirmation says that a phone that's offline keeps what it last saw until it connects again or you delete the app. When a removed phone does connect, it deletes its key and saved data and says it was removed.

The section also has the action record (4.6), and a 「すべて削除」 (Remove everything) that deletes phones, keys and certificates.

### 4.2 What the phone shows

The phone uses the office's language and changes with it.

**Home** is one scrolling page:

```text
┌────────────────────────────┐
│ 株式会社イヌテック   ● 接続中 │  name, connection
├────────────────────────────┤
│ 2人があなたの返事を待っています │  same words and number as the tray
│ [豚] 承認待ち  コマンドの実行   ›│
│ [鮫] 質問     DBはどちらに？   ›│
├────────────────────────────┤
│ 進行中の案件：3件             │
│ 電卓を作る          作業中   ›│
│   [豚] [鮫]                 │
├────────────────────────────┤
│ 終わった案件                 │
│ READMEを直す    納品済み 14:02›│
├────────────────────────────┤
│         [ 頼む ]            │  only with permission
└────────────────────────────┘
```

- **Waiting for you** lists, oldest first: approvals, questions on cards, agents stopped at a prompt only the desk can answer, and agents the Bobs have stopped. Jobs that were cut off when the app closed come after those, with 「再開」 (Go on).
- **A job the bear stopped on** says it waits for your reply, with the end of his last message, on the phone and on the computer (stage `reply`). It's set 6 s after his `Stop`, so a "done" routed just after the hook delivers the job first. It needs all of: the job was what that turn was about and is still open; it was asked of him, not of a worker; nobody has a piece assigned or working, and no card of it has an open question; it wasn't cut off; he has no sub agent, background task or scheduled wake (`background_tasks` and `session_crons` in Claude Code's `Stop` hook; Codex sends neither); no mail is about to wake him and his terminal asks nothing. It's a `question` need with `reply`, so it alerts once, and again if he stops on it again. A reply from the phone is mail to him naming the job. Whether it waits doesn't depend on what he said: a turn that finished the work without a "done", or only answered you, waits too. A temp of his still to start for the job (a request in `spawn-requests/` or `.asking/`, naming the job or none) holds it back, unless it is queued while temps are switched off. What's typed to him does: if the end of his message has a question mark, he asked within the last 30 minutes and no request has come since, it's taken as the answer, opens no new job, and he's told how to say it was a new request instead. Otherwise it's a new request as before, and his `joins` can put it back.
- **A message the bear hasn't taken.** A person's request or reply that is still unread after 30 s with the bear not at work is a `terminal` need of his with `why: 'not-taken'` and the job, unless he already has a prompt's need. It alerts once for the job. Closing a job answers nothing in a terminal.
- **The office not open.** While the computer shows the office picker, or no window is open (the app can run on without one), nobody is started for their mail: the window that draws them and types to them isn't there yet. Such a message is a need at once, with `why: 'office-closed'`, and the phone says to open the office. It's delivered once the office is open. The boss's start is then the window's for 15 s, after which a wake may start him.
- **A new job behind a cut off one** says so instead of its stage, on the phone and on the computer, and names the job in its way. Nobody is nudged for its mail until that job is gone on with, closed on the computer, or its agent is typed to. Then all of it is nudged for. Closing a job files its unread requests (what you asked, and hand-outs that name the job), so they aren't run afterwards. A hand-out that names no job stays.
- **Active jobs** show the title, the stage from [`stageOf`](../../src/shared/jobShow.ts), and the faces and names of whoever has work.
- **Recent results** lists the last 10 that were delivered or failed, with the bear's one-line result. "Show all" gives the rest of the history.
- **When nobody needs you,** the bear says so, in a line from `flavor.json`.

**Whoever waits for an answer is said wherever you are.** While a request is held, every page but that request's own has a banner that stays in sight, with the way to it. While an agent is stopped at a held request or at a prompt on the computer, each job in their hands says they wait, in its row and on its page. The stage gives way to it only for a job that is known to be the one held, and a new job says it comes after only when it is known which one the bear is on. Asked again in the middle of a turn, the bear may be on either, so neither is said.

**A job** shows its title, result, pieces with owner and state, and its history, in the words the desktop's Jobs tab uses. An `https` link opens in the browser. A file shows its path, with a note that it's on the computer.

**An agent** shows their name, face, job title, engine, state and current work, and the controls from 4.4. There's no terminal text.

**Settings** has alerts, this phone's name and permissions, setup help, and "Forget this office".

**Readable Japanese:** body text is at least 16 px with a line height of 1.7, in the phone's own Japanese font. The pixel font is for headings only. Text wraps and is never cut with "…" on a page about one thing. Paths and commands break anywhere. The Enter that picks a kanji never sends, as on the desktop. Buttons are at least 44 px high. Everything works with the phone's text size at 200%, with a screen reader, and with reduced motion.

**Personality:** faces, the pixel frame and the cast's names come along. An approval is a 稟議, and it gets its ハンコ stamp when the answer has been *applied*, not when you tap. What you're deciding is always written plainly, as the [main design](office-species.md#when-the-app-stops-joking) requires.

### 4.3 Connection and old data

| State | Shown | Commands |
|---|---|---|
| Connected | 接続中 | On |
| No heartbeat for 30 seconds, or the network is gone | 「最終接続 14:02」, and the page is marked as old | Off |
| The office said it's closing or the computer is going to sleep | 「14:02に終了しました」 or 「14:02にスリープしました」 | Off |
| Versions differ | The page reloads once. If they still differ, it asks you to update the app on the computer | Off |
| Removed | 「このスマホは登録を解除されました」 | Off |

The office sends a heartbeat every 15 seconds. The phone tries again after 1, 2, 4, 8 and then every 15 seconds, and at once when it comes back to the front or the network returns. After reconnecting, it takes a new snapshot, so a missed update can't leave it wrong.

The last view is saved on the phone and shown when it can't connect. That copy leaves out the contents of approvals.

### 4.4 Giving instructions

| Command | Where | Notes |
|---|---|---|
| Send a job to the bear | Home | Up to 4,000 characters. Opens a job, and the phone links to it when it appears |
| Answer a question | The question | Choices, or text, or both, as on the desktop. Shows the whole question and its earlier answers |
| Steer | The agent | Up to 2,000 characters. Arrives at their next step |
| Pause, resume | The agent | Holds for its sub agents too. A tool that's already running finishes. Resume also clears a stop |
| Stop | The agent | Asks first: 「今のステップが終わったら止まります。よろしいですか？」. The session stays |
| Go on | A stopped job | Problems come back in the desktop's words. "Start a new session" can be chosen on the phone and asks first. Choosing a folder is done at the desk |

`stop` is offered only when the engine's `stop` feature is `available`. Otherwise the phone shows the reason from the engine feature text. Pause and steer use the same hooks, so they follow the same answer.

**Each command shows how far it got:**

| Stage | Shown | Means |
|---|---|---|
| Sent | 「送信中…」 | It left the phone. That's all the phone knows |
| Acknowledged | 「オフィスが受け付けました」 | The office saved it and will do it at most once |
| Applied | 「反映されました」, with what happened | See the table below |
| Refused | The reason | Expired, already answered, changed, not permitted, not available, or, for an allow, paused or a blocked tool |
| Unknown | 「途中でアプリが終了したため、実行されたかどうか分かりません」 | The app stopped halfway. It isn't tried again |

| Command | Applied when |
|---|---|
| Send to the bear | The message is in the hive. The job's own stage says the rest. There's no "read" receipt |
| Answer | The answer is on the card. If the notice to the agent failed, that's logged, as it is today |
| Steer | The hook reply that carries it was written (`steerLanded`) |
| Stop | A reply with the stop was written on an event the engine honors (`haltLanded`, new). For Codex, that's the end of the turn or a refused new one |
| Pause, resume | The setting changed |
| Go on | `GoOn` returned `ok` |
| Approval | A later event from the engine fits the answer (section 5.7). Writing it to the hook isn't enough |

An approval has one more step between acknowledged and applied: 「エンジンに渡しました」 (Handed to the engine). An allowed command that takes ten minutes stays there for ten minutes, because the engine only reports a tool when it's finished.

A steer or a stop can stay acknowledged for a long time. The phone then adds 「次の区切りで反映されます」. For somebody idle, it says it will arrive with their next turn. If the app closes first, the result is unknown.

**Buttons** turn off on the first tap, until there's an answer. They're off whenever the phone isn't connected, and what you typed stays in the box. Nothing is kept to be sent later.

### 4.5 Approvals

When an ask-first agent wants to run something, the office gets the request from the engine's `PermissionRequest` hook. It holds the request while you decide on the phone.

**Away** means the screen is locked, or nobody has touched the keyboard or mouse for 2 minutes. The spike is why: while a hook waits, Codex and Claude Code's background subagents show no prompt at all, so holding theirs would leave somebody at the desk with nothing to answer.

- **Claude Code's main agent asks in both places,** whether or not you're there. It shows its prompt while its hook waits, and the first answer counts.
- **It leaves the phone** when you type what could be an answer in the terminal, when Claude Code ends the hook (a "No"), when the tool has run or the turn ends, or after 9 minutes. With you at the desk it also does when Claude Code hasn't said within 20 seconds that its prompt is on screen, since the hook might then be what keeps it away. Claude Code says so after about 6 seconds. A request that arrives within 2 seconds of a key that could answer it doesn't go to the phone while you're there, unless Claude Code has reported a new message or a new tool since that key: the prompt can be there before the hook gets here. The office never answers by itself: ending a hook is no decision.
- **Codex and helpers show nothing while a hook waits,** so the phone has theirs only while you're away. One that comes while you're at the desk ends its hook at once and stays there, even if you leave a moment later. When you come back, held ones go to the terminal within about a second, and the phone says to answer there. An answer already handed to the engine stands.
- **A setting, off at first, lets the phone have those too while you're at the desk.** Then every one of them needs "Answer in the terminal" on the desktop's card before you can answer it there. Turning it off lets go of what is held.
- **A request that came with no phone within reach** stays in the terminal with its hook open, if it's Claude Code's main agent's, and goes to a phone that connects within its 9 minutes.
- **If the computer can't tell whether you're away,** you're at the desk. Electron reports a locked screen only on a Mac and Windows, and on Linux under Wayland its idle time is always 0. Settings says so, and that the setting above is what lets the phone answer Codex and helpers there. Under X11 the idle time works.

**On the phone**, the page shows:

1. Who's asking, with the engine and the workspace's full path. A sub agent is shown as "a helper of" its parent.
2. **The exact action:** the full command, the file with the old and new text, or the tool with all its input. Invisible and direction-changing characters are shown as codes, so text can't look like something else.
3. **What it means,** in a sentence the app chooses by the kind of tool, never by asking a model:

   | Tool | Sentence |
   |---|---|
   | Command | 「このコマンドを、あなたのコンピューターで、あなたの権限で実行します」 |
   | File change | 「このファイルを書き換えます」 |
   | MCP | 「{{server}}の{{tool}}を使います。何が起きるかは、アプリには分かりません」 |
   | Anything else | 「何が起きるかは、アプリには分かりません」 |

4. The agent's own reason, if it gave one, marked as the agent's words.
5. How long the phone can still answer.
6. 「一度だけ許可」 (Allow once) and 「拒否」 (Deny). Allow turns on once the end of the action has been on screen, and never within a second of the page appearing or changing. There's no answer button in a list or an alert.

After an answer, the page says it was handed to the engine, and then that it was applied, or that it was answered at the desk first. It doesn't say the tool succeeded. If the turn ends and nothing shows what became of the answer, it says so.

If several requests are exactly the same, which parallel agents can produce, the page says how many are waiting. Each has its own answer, and an answer reaches only its own request. The engines give no ID to tell them apart afterwards, so the office doesn't claim to know which one ran.

**On the desktop**, a held request of Codex or a helper appears at once as a card with the exact action and one button, 「ターミナルで答える」 (Answer in the terminal). It lets go of the request, and the engine shows its own prompt. Claude Code's main agent has no card: it asks in its terminal already, and a card would lie over the question. The request counts in "who needs you".

The card has no "allow" button. The terminal is where you answer at the desk, and one place is enough. The first version of this design had both buttons there. This changed with the away rule.

**When the phone can't answer**, the request stays in the terminal. The phone lists it with the reason and no buttons:

| Reason | Example |
|---|---|
| It needs more than allow or deny | Claude's multiple choice questions and plan approvals |
| The whole action can't be shown | Longer than 16 KB, dropped by the hook script, it or the tool's name contains something `redactSecrets` hides, or a number in it has more digits than JavaScript keeps |
| The hook's answer has no effect, or we haven't shown that it does | Typing into a command that Codex is running, or a tool we haven't tried |
| The hook doesn't fire | Claude's sandbox network prompts. Main hears of these only from the notification, about 6 seconds later |
| The engine can't | `approvals` isn't `available` |
| You were at the desk, or came back | The terminal has it |
| Time ran out | The hold ended, and the terminal has it now |
| No phone could answer when it came | The phone was off, out of reach with alerts off, or didn't have the permission yet |

**When requests are held.** Only if all of these are true: you're away (or it's Claude Code's main agent, or the setting in 4.5 is on), a phone with the approval permission is paired, that phone is connected or has decision alerts on, the engine's `approvals` is `available`, and the phone could answer this request. Otherwise the hook gets an immediate "no decision" and the terminal prompts as it does today. One case differs: when Claude Code's main agent asks and only no phone being within reach stands in the way, the hook stays open and the request can be held later (4.5).

**How long: 9 minutes.** Both engines give the hook 10, and the spike saw a wait of nearly that long work in Claude Code and one of 6 minutes 41 in Codex. When it ends, the hook returns no decision.

**Codex may end its turn first** (seen with 0.180.0 and `gpt-6-luna`, after 2 to 3 minutes): its model stops polling the command while the hook waits, and `Stop` fires. An allow sent after that still runs the command, so the request stays held. Codex shows no prompt for it any more, and with no decision nothing runs. So if it then ends unanswered (you come back, the time is up, new work reaches the agent), the desk and the phone say it was dropped. They say so until the same thing is asked again or runs after all, or you deal with it (a key in its terminal, or closing the line on the computer), or the session ends. Other work doesn't end it, since the app may have sent it with nobody there. A helper's request is dropped when the helper ends, because an allow after that was never tried.

**A silent end is never an allow.** A timeout, an error, a closed connection, a restart, or turning phone access off all return no decision, and the engine asks in the terminal.

**The app types nothing into a terminal whose request is held,** or, while phone access is on, whose own prompt is still open. Codex would queue it as a chat message, and an Enter would answer the prompt.

Stopping an agent that's waiting for an approval doesn't answer the approval. The phone says to answer it first.

**A pause doesn't answer it either, and holds back an allow.** The hook that asks has already passed the check for a pause, so the office looks again when an answer comes. While the agent is paused, or was stopped at the computer, or the tool is blocked, it refuses an allow and says why ([#67](https://github.com/ginstrom/office-species/issues/67)). The same goes for its sub agents' requests. A deny still goes through. The request stays held, so after a resume it can be allowed until its time is up. An answer typed in the agent's own terminal doesn't pass through the office, so nothing holds that back.

### 4.6 The action record

Settings lists each command from a phone: when, which phone, what, on whom, and how it ended. It holds no message text and no command text. For an approval it has the agent, the tool's name, the answer and the digest. Entries are kept for 30 days, up to 1,000.

### 4.7 Alerts

Alerts are off until you turn them on, on the phone, by kind.

| Kind | Sent when | Title and text | Opens |
|---|---|---|---|
| Decision | Somebody new needs you | 「Office Species」「返事を待っている人がいます」 | That approval, question or agent |
| Failure | A job failed, or was cut off when the app closed | 「うまくいかなかった案件があります」 | The job |
| Final delivery | The bear delivered a job | 「案件が納品されました」 | The job |

The text never has a name, title, path or command, because it shows on the lock screen. English says "Someone needs an answer," "A job didn't work out," and "A job was delivered."

- **One event, one alert per phone.** It's saved before it's sent. A copy replaces the first on the phone and doesn't sound again.
- **Nothing from before.** Turning a kind on, or setting alerts up again after they stopped, sends nothing for what is there already.
- **None if you're looking.** Nothing is sent to a phone with the app open in front. A decision that's still waiting when the app is left is sent then. A finished job's alert is dropped: it was there to be seen.
- **Only when you're away**: the screen is locked, or nobody has touched the computer for 2 minutes. Until then an alert waits. A decision goes once you're away, if it's still needed. A finished job's alert is dropped if anybody has touched the computer since the job ended. If the computer can't tell whether you're away, you're at the desk. (The user chose this; it replaces an earlier 60-second wait.)
- **No old news.** Before each try, the office checks that it still matters. After a sleep, five finished jobs are one alert that opens Home.
- **Answered elsewhere:** the next time the app opens, it closes its alerts, since it shows what still needs you itself. A web app can't take back an alert without showing another.
- **If Apple or Google says the phone is gone**, the desktop shows that alerts stopped on it. Opening the app on the phone sets them up again.

Tapping an alert opens the app, connects, and then goes to the page. If the thing is over, the page says how it ended.

## 5. Technical design

Paths marked *new* are proposed.

### 5.1 Parts

| Part | File | Responsibility |
|---|---|---|
| Protocol | *new* `src/shared/phone/protocol.ts`, `limits.ts` | Message types, checks for each, version. No I/O |
| Answer as a person | `src/main/humanAnswers.ts` (contract K7), *new* `src/shared/answerNotice.ts` | Saves an answer and tells the agent |
| Attention | *new* `src/core/attention.ts` | Each agent's state, and who needs you |
| ApprovalDesk | *new* `src/core/approvals.ts` | Requests being held |
| PhoneServer | *new* `src/main/phone/server.ts` | HTTPS, WebSocket, files, sessions, rate limits |
| Setup page | *new* `src/main/phone/setupPage.ts` | The certificate download, only during setup |
| OfficeCert | *new* `src/main/phone/cert.ts` | Makes, loads and renews certificates |
| DeviceStore | *new* `src/main/phone/devices.ts` | Codes, phones, permissions, subscriptions |
| OfficeView | *new* `src/main/phone/view.ts` | The snapshot and its updates |
| CommandGate | *new* `src/main/phone/commands.ts` | Permission, expiry, duplicates, outcomes, record |
| AlertOutbox | *new* `src/main/phone/alerts.ts` | What to send, once |
| Wiring | *new* `src/main/phone/index.ts` | Builds the parts from functions `index.ts` hands it, and answers the settings page |
| Phone app | *new* `src/phone/` | Screens. `platform/browser.ts`, `ios.ts`, `android.ts` |
| Desktop screens | *new* `src/renderer/src/components/settings/PhoneSection.tsx`, `src/renderer/src/components/ApprovalCard.tsx` | Settings and the approval card |

None of `src/shared/phone`, `src/core` or `src/main/phone` imports Electron. The secret cipher, addresses, idle time and window state are passed in, so tests can run them under Node.

The phone app is a separate Vite build into `out/phone`, added to `npm run build` and to `files` in [`electron-builder.yml`](../../electron-builder.yml). It shares `src/shared`, the locales, the fonts and the sprites. It never imports from `src/renderer` or `src/preload`.

### 5.2 Moving two things to main

These ship first, with no phone code, because the desktop uses them too.

**Answering a question.** Contract K7 in the [cost and context plan](../implementation-plans/cost-and-context/index.md) makes `answerHumanQuestions` in `src/main/humanAnswers.ts` the only way to record a person's answer, and cost-11 checks costly starts there. The phone uses it. K7 says nothing about the notice to the agent, so this design adds a second function beside it and leaves K7 as it is:

```ts
// src/main/humanAnswers.ts
export function answerAsPerson(o: {
  taskId: string; ref: HumanQARef; change: { a: string; answeredAt: string; chosen?: number[] };
}): { ok: true; told: string } | { ok: false; error: 'gone' | 'invalid' };
```

It calls `answerHumanQuestions`, works out the recipient with `answerRecipient`, and sends the notice from `human`. `answerNotice` and its helpers move from the renderer to `src/shared/answerNotice.ts`, and the window calls `answerAsPerson` through one IPC. If the phone work lands before cost-11, it creates `humanAnswers.ts` with K7's signature and routes both existing handlers through it. cost-11 then adds its check inside.

When an answer is `gone`, the office says who got there first. The card has `answeredAt`, and the command record knows if it was a phone.

**Who needs you.** `attention.ts` gets the hook events, breaker states, cards, jobs and held approvals:

```ts
export type NeedKind = 'approval' | 'question' | 'terminal' | 'held';
export interface Need { id: string; kind: NeedKind; agent?: string; job?: string; since: number;
  approval?: string; question?: { taskId: string; ref: HumanQARef } }
export interface AttentionNow { agents: Record<string, 'working' | 'idle' | 'waiting' | 'asleep' | 'gone' | 'unknown'>; needs: Need[]; people: number }
```

- `people` counts agents, as [`glance`](../../src/shared/glance.ts) does now: one agent with two questions counts once. The window's tray line and count take it from main. The rules in `classifyHook` and `openQuestion` stay the only definitions.
- An approval replaces the `terminal` need for the same agent, so Claude's later notification doesn't count twice.
- A job stopped by a restart isn't a `Need`, so today's count doesn't change.
- An engine that sends no hooks has the state `unknown`, and the phone says so.

Main also announces `control:changed` with the snapshot when pause, steer or stop changes, and the desktop's control strip listens.

### 5.3 Certificates and addresses

**The app's own CA** has three levels:

| | Valid | Key |
|---|---|---|
| Root, installed on the phone | 5 years | Used once, then thrown away. Never written to disk |
| Intermediate | 5 years | Sealed |
| Server | 90 days, renewed at 30 | Sealed |

- The root and the intermediate each allow **one address and no names**: a critical name constraint that permits that IP address (`/32` or `/128`) and, as its only DNS name, `office-species.invalid`, which can never exist, and that excludes the empty DNS name. A constraint that lists only an address would leave names unlimited, and Apple's verifier ignores the empty exclusion, so the permitted name is what keeps an iPhone from trusting a forged certificate for another site. Both are also limited to server use, and the intermediate can't sign another CA.
- The limit has to be on the intermediate, because Android's Chrome ignored it on the root in our test.
- Because the root's key is gone, **a new address means new certificates, and every phone sets up trust and pairs again.** That's why setup recommends the VPN address, which stays the same. Changing the address warns about this first.
- S4 picks the library: `@peculiar/x509`, or `node-forge` if it doesn't work in Electron 32.

**Your own certificate:** a name, a chain file and a key file. The app checks that they match and cover the name, reads them again when they change, and warns 14 days before they expire. It never contacts a DNS provider. The key stays where you put it.

**Address.** The server binds to the chosen address only, on port 47820 or the next free one, which is then kept. If the address goes away, the server waits for it and says so in Settings. It never falls back to all addresses. TLS 1.3 only. The setup page is beside it on port 47821, so that one network rule names both; only if that is taken does it use the next free one, and Settings says which.

**The setup page** is the one thing served without HTTPS, because the phone doesn't trust the office yet. It has the certificate and the steps, and nothing else. It's open for 10 minutes and closes when pairing finishes. It's offered **only on a VPN address**, where the VPN already encrypts and identifies both ends. On ordinary Wi-Fi, the desktop saves the certificate to a file for AirDrop or a cable. An address counts as VPN if it's on a tunnel interface.

### 5.4 Storage

Everything is in `<userData>/phone/`, folder 0700 and files 0600, written to a temporary name and renamed.

| File | Holds | Sealed |
|---|---|---|
| `office.json` | On or off, address, port, office ID, which certificate source | No |
| `secrets.json` | Phones with public keys, permissions and push subscriptions; the intermediate and server keys; the push key | Yes |
| `commands.jsonl` | The action record and command states | No |
| `alerts.json` | The alert outbox | No |

- Sealing uses the envelope rules in [`sealedStore.ts`](../../src/main/sealedStore.ts), with a use of its own, so a value from another place can't be put here.
- An envelope that doesn't open is not a phone. If `secrets.json` is damaged, it's set aside, phone access turns off, and Settings says the phones must pair again.
- On Linux, Electron can fall back to a fixed password when there's no keyring. That isn't sealing. If `safeStorage.getSelectedStorageBackend()` is `basic_text`, phone access can't be turned on, and Settings says to install a keyring.
- The app's older versions ignore the folder.

### 5.5 Protocol

One HTTPS server. `GET` serves the phone app's files. The WebSocket is at `/office`. Everything else is 404. Messages are JSON, at most 64 KB from the phone.

```ts
export const PHONE_PROTOCOL = 5;

// The office speaks first
{ t: 'hello', v, office, run, nonce }

// The phone answers with one of these
{ t: 'auth', device, sig }                                  // ECDSA P-256
{ t: 'pair', code, publicKey, platform: 'ios'|'android'|'other' }

// Then the office sends
{ t: 'pairing', check: '4821' }                             // waiting for the desktop
{ t: 'paired', device, name }
{ t: 'welcome', time, can: Permission[], n, snapshot }
{ t: 'alerts', alerts: { key, kinds, stopped, n } }         // they changed, or the phone sent some: without the office
{ t: 'update', n, change }                                  // n rises by one
{ t: 'beat', time }
{ t: 'outcome', id, stage, reason?, detail? }
{ t: 'outcomes', outcomes: { id, stage, reason?, detail? }[] } // the answer to `ask`, or several that end at once: one frame
{ t: 'bye', why: 'quit'|'sleep'|'off'|'removed'|'replaced'|'version' }

// And the phone sends
{ t: 'command', id, expires, do: Command }
{ t: 'ask', ids: string[] }                                 // what happened to these?
{ t: 'alerts', n, kinds, subscription | null }              // `alerts.n` is the last n the office has taken, or 0
{ t: 'front', visible: boolean }
```

- **Signature.** The phone signs `office-species-phone-1`, the office ID, run ID, nonce, device ID and page origin. The nonce is 32 random bytes, used once, for 30 seconds. After that the connection itself is the identity. There are no cookies and no tokens.
- **The four digits** come from a hash of the phone's public key and the nonce.
- **`run`** is new each time the app starts.
- **Updates.** A change replaces a job by ID, or replaces the whole list of agents, needs, approvals, controls or features. If `n` skips, the phone asks for a new `welcome` by reconnecting.
- **Checks on every connection:** `Host` must be the office's own address and port, and `Origin` its own origin. The files carry a strict content policy: own scripts only, no framing, and connections only to the office.
- **Limits:** 5 phones, one connection each (the newest wins), 20 new connections a minute for each address, and 5 failed tries before that address waits a minute.

**The snapshot** is built field by field, so something new in the hive doesn't leak by default:

| Included | Left out |
|---|---|
| Jobs: ID, title, state, dates, result, link, names, whether it's stopped; pieces: title, owner, state, attempt, question; events | Folder, repo, branch, commit, last tool, message IDs, except that the phone that sent a job is told its ID |
| Agents: ID, name, character, role title, engine, state, whether they're the bear | Command line, folder, notes, memory, tokens, session |
| Questions: the text, choices, earlier answers, the card's title | Everything else on the card |
| Approvals: agent, engine, time. **With the approval permission only:** the tool's name, the folder and the whole action | Without the permission, the tool's name is sent empty |
| Pause, stop, steers waiting; engine feature answers | |

All free text goes through `redactSecrets`, except an approval's action, which is either shown whole or not at all.

### 5.6 Commands

```ts
export type Command =
  | { a: 'tell-bear'; text: string }
  | { a: 'answer'; taskId: string; ref: HumanQARef; text: string; chosen?: number[] }
  | { a: 'steer'; agent: string; start: string; text: string }
  | { a: 'pause' | 'resume' | 'stop'; agent: string; start: string }
  | { a: 'go-on'; job: string; stoppedSeq: number; fresh?: string[] }
  | { a: 'approve'; approval: string; digest: string; decision: 'allow' | 'deny' };
```

Each one names the exact thing the phone saw. `ref` is the question with its options. `start` identifies the agent's current terminal, so a stop meant for yesterday's session doesn't reach today's. `stoppedSeq` is the event that stopped the job. If any of these has changed, the answer is `changed`, and nothing happens. That is checked when a command arrives: a note already queued isn't tied to its session, and one still waiting when the session ends does reach the agent's next session, as the desktop's does.

**Steps in CommandGate, in this order:**

1. Is the ID known? Return the saved state. Nothing runs.
2. Is it valid, permitted now, and not expired? `expires` is by the office's clock, and may be at most 30 seconds ahead.
3. Is the target still what the phone saw, and does the engine offer it?
4. **Save it as acknowledged,** and flush to disk. If that fails, refuse.
5. Send `acknowledged`.
6. Run it through the desktop's own function: `hive.send`, `answerAsPerson`, the control functions, `goOn.go`, or `ApprovalDesk.answer`.
7. Save and send the outcome.

- On start, anything still acknowledged becomes `unknown`. It never runs again.
- **After a dropped connection** the phone sends `ask` with its open IDs, which it keeps in its own storage. If the office has never seen an ID, it records it as `never-arrived`, so a late copy is refused. The phone then offers to send again, with a new ID.
- IDs are kept for at least 24 hours, and an unknown ID past its expiry is refused, so forgetting an old one is safe.
- Permission is checked at step 2 and again just before step 6, in case the phone was removed in between.
- A message to the bear goes from `human`, so jobs, waking and the bear's instructions work as they do from the desktop.

### 5.7 Approvals

**The hook.** `PermissionRequest` is registered for every Claude Code and Codex agent at start, whether or not phone access is on. Then an agent that was already running can be answered from a phone paired later. When nothing is held, the reply is immediate and empty, and the engine prompts as usual.

| | Claude Code | Codex |
|---|---|---|
| Route | The script, always. It's the only route the spike tried, and when Claude ends the hook the office sees the connection close | The script |
| Hook timeout | 600 s for this event only | 600 s for this event only |
| The script's own limit | Raised from 5 s to 595 s for this event only | Same |
| Registered when | Version is at least the one S3 tested (2.1.358) | Same (0.180.0) |
| Also registered | `PostToolUseFailure` and `SessionEnd`, to know when a request is over | Nothing new |

- `hookServer.ts` gets one asynchronous path for this event. The request is kept with its connection. Every other event stays as it is, and Claude's `SessionEnd` goes to the approvals only, because to the jobs it would end a turn that a closing CLI cut off.
- The office writes one line break as soon as it holds a request. A script that hears nothing for 5 seconds gives up, so an app that hangs doesn't keep an agent without its prompt.
- **The script ends with exit code 0 and no output on every path** except an answer: an error, a signal, its own time limit, or a socket that isn't there. Codex reads exit code 2 as a deny.
- The agent is taken from `AGENT_ID` in the script's environment. The payload's `agent_id` only says that a sub agent asked.
- An agent could send a false request through the hook socket. Allowing it would answer only the sender, so nothing runs. The page still shows it as coming from an agent, which is true.

**ApprovalDesk**

```ts
export interface Held { id: string; digest: string; agent: string; helper?: string; engine: 'claude' | 'codex';
  cwd: string; tool: string; input: unknown; reason?: string; at: number; until: number }
export interface ApprovalDesk {
  /** Undefined: don't hold, let the engine ask. 'open': it asks in the terminal, but keep the hook. */
  request(r: HookRequest): Held | 'open' | undefined;
  /** 'handed': written to the engine. What became of it comes from onSettled. */
  answer(id: string, digest: string, decision: 'allow' | 'deny', device: string): Promise<'handed' | 'gone' | 'changed'>;
  release(id: string, why: 'terminal' | 'back' | 'timeout' | 'closed' | 'over' | 'off'): void;
  list(): Held[];
  dropped(): Held[];
  forget(id: string): void;
  onSettled(cb: (id: string, how: 'applied' | 'desk' | 'unconfirmed') => void): () => void;
}
```

- `id` is random. `digest` is a SHA-256 of the engine, agent, session, folder, tool and input in a fixed order.
- The decision goes only to the connection that asked. It's `handed` when that write finishes, and `gone` if the connection had closed. Claude's main agent shows its own prompt meanwhile, and if somebody answered there, it ignores ours without an error.
- An allow is exactly `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`. A deny adds a short `message`. `updatedInput`, `updatedPermissions` and `interrupt` are never sent.
- Held requests are in memory only.
- **A request is over** when its connection closes, when a matching `PostToolUse` or `PostToolUseFailure` arrives, or when the same agent's `Stop` (not Codex's: see above), `UserPromptSubmit` or `SessionStart` arrives, its session ends or its terminal exits. A closed connection alone isn't enough: after a "Yes" in Claude's terminal, the hook keeps waiting until the tool has finished.
- **Matching** is by session, sub agent, tool and input, because the engines send no call ID with the request. For Codex only `command` is compared. If more than one waiting request matches, all of them are released to the terminal. Codex requests whose turn has ended have no prompt there: they go on waiting when an allow explains the run, and are let go without a word when nothing does.
- **What became of an answer:**

| Answer | Then | Means |
|---|---|---|
| Allow | A matching `PostToolUse` or `PostToolUseFailure` | Applied |
| Deny | The turn ends with no matching event | Applied |
| Deny | A matching event | Answered at the desk first |
| Allow | The turn ends with no matching event | Unconfirmed |
| Either, among identical requests with different answers | Anything | Unconfirmed |

**What S3 found, and what we do**

| Found | So |
|---|---|
| Codex, and Claude Code's background subagents, show no prompt while the hook waits | Hold theirs only while you're away, and let go when you're back, unless the setting in 4.5 is on |
| Claude's main agent shows its prompt at once. A "Yes" there doesn't end the hook, and our late answer is ignored | The rules above for when a request is over and what became of an answer |
| Codex treats exit code 2 as a deny | The script never exits with 2 |
| Claude's `AskUserQuestion` does fire the hook | It's filtered by tool name, with `ExitPlanMode` |
| Neither engine sends a call ID | Matching by content, and saying so when it can't tell |
| Codex abandoned one waiting hook when another was denied | The connection closes, and the phone says the request is gone |

**Only what we've seen work can be answered from the phone.** A [second run](../architecture/phone-spike-s3.md#second-run) tried them through the app's own way of starting the engines. Claude's `Bash`, `Write`, `Edit`, `Monitor` and MCP tools work, and Codex's commands (also with network), patches and MCP tools, sub agents included. Everything else stays at the desk.

### 5.8 Alerts

- Standard web push through `web-push`, with a key pair made when phone access is first turned on. After "remove everything" or a lost file of phones the key is new, and the app drops a subscription made with the old one. "Forget this office" drops it too. The address a subscription gives must be Apple's or Google's push service, over HTTPS. Anything else is refused, or a phone could make the office send requests elsewhere.
- The message uses the [declarative format](https://webkit.org/blog/16535/meet-declarative-web-push/). It holds the text in the office's language, a tag, the count for the badge, and `https://<office>/#/open/<alert ID>`. The ID means nothing outside the office.
- An outbox entry is keyed by phone, kind and event: the job's event `seq`, a question's card and question, or else the need's ID. The key makes duplicates impossible even after a restart. An entry not yet tried is kept while its event is missing from a look (a card half written, the window loading again), and a need back within a minute of the window loading again keeps its ID.
- An alert goes only while you're away (4.7), and not to a phone whose app said it's in front within the last 30 seconds. The app says it again at each heartbeat. It counts as in front for 10 seconds more, so that a connection lost for a moment alerts nobody. A send that failed isn't tried again once the app has been open.
- Tries are at 0, 30 seconds and 5 minutes, or when the service says. `404` or `410` drops the subscription.
- Lifetime at the push service: an approval's remaining hold, one hour for other decisions, and a day for the rest. Decisions are marked urgent.
- The computer needs the internet to send. A phone needs the VPN only when you open the alert.

### 5.9 Phone app

React, with the same i18next setup. Text is in `app.json` under `phone`, and the few jokes in `flavor.json`, in the same locale folders and under the same checks. Agents' own words are shown as plain text, never as HTML or Markdown.

The service worker keeps the app's own files for when the office can't be reached, and always asks the office first. It never saves the office's data, holds commands or uses background sync. The device key and last snapshot are in IndexedDB, and the key can't be exported.

**The seam between core and the tracks:**

```ts
export interface PhonePlatform {
  kind: 'ios' | 'android' | 'other';
  /** Is it running the way it has to for pairing and alerts? */
  install(): { state: 'ready' | 'needs-install' | 'optional'; steps: StepId[] };
  /** Must be called from a tap. */
  askForAlerts(vapidKey: string): Promise<{ ok: true; subscription: PushSubscriptionJSON } | { ok: false; why: 'denied' | 'needs-install' | 'unsupported'; steps: StepId[] }>;
  currentSubscription(): Promise<PushSubscriptionJSON | null>;
  setBadge(count: number): void;
  onFront(cb: (visible: boolean) => void): () => void;
}
export interface TrustSteps { file: { name: string; type: string; body(root: Uint8Array): Uint8Array }; steps: StepId[]; removeSteps: StepId[] }
```

`TrustSteps` for each platform is in `src/shared/phone/trust-ios.ts` and `trust-android.ts`, because the setup page is served from main. Core ships `platform/browser.ts` and working placeholders for both.

### 5.10 Two tracks on one core

Core goes first and freezes `protocol.ts`, `PhonePlatform` and `TrustSteps`. Then two agents work in parallel, each in its own worktree.

| | Core | iPhone track | Android track |
|---|---|---|---|
| **Owns** | Everything in 5.1 except the two platforms' files, plus all locale files and `tools/phone-fixture` | `src/phone/platform/ios.ts`, `src/shared/phone/trust-ios.ts`, `tools/phone-ios/`, `docs/phone-iphone.md` | `src/phone/platform/android.ts`, `src/shared/phone/trust-android.ts`, `tools/phone-android/`, `docs/phone-android.md` |
| **Builds** | Sections 4 and 5 | See below | See below |

A track that needs a change in a core file, including new text, asks core for it. The change lands in core first.

**`tools/phone-fixture`** runs the real server and phone app with a scripted office. It needs no agent, model or cost. It can drop connections, delay outcomes, change or withdraw a request, remove the phone, pretend to sleep, and restart with a new run ID.

**iPhone track**

- **Builds:** the certificate profile and both trust steps (install, then turn it on in Certificate Trust Settings), adding to the Home Screen, asking for alerts from a tap, the badge, safe areas and the keyboard, coming back from the background, and how to remove it all.
- **The iOS simulator is available on this Mac,** with iOS 27.2 devices. Use `xcrun simctl`. Make a device of its own called `office-species-ios`. The "Kanji" and `ky-*` devices belong to another project: don't start, change or delete them.
- **The simulator can** check layout, Japanese, pairing, reconnecting, and Safari with a trusted CA. `simctl keychain … add-root-cert` skips the steps a person takes, so check those by hand once in the simulator.
- **The simulator can't settle alerts.** We found no documentation that it supports web push. A pass there is encouraging, and a failure proves nothing.
- **First job:** S1, on a real iPhone.

**Android track**

- **Builds:** installing the CA and the warnings that come with it, installing the app or making a shortcut, asking for alerts and their channel, the back button, coming back from the background, and how to remove it all.
- **The Android emulator is available on this Mac,** with an Android 15 image that has Play services. It's in `~/Library/Android/sdk`. `emulator` and `adb` work.
- **This Mac has no Java,** so `sdkmanager`, `avdmanager` and Gradle don't run. Nothing here needs them. Make a virtual device by writing its `.ini` and `config.ini` in `~/.android/avd`, pointing at the installed image. Don't install Java without asking.
- Call it `office-species-android` and give it its own port with `-port`. The `ky-*` devices belong to another project: don't start, change or delete them.
- **The emulator can** check nearly everything, including real alerts: one was delivered in our test. The image has Chrome 124. A newer Chrome needs somebody to sign in to the Play Store, or a real phone.
- **It can't** show a real change between Wi-Fi and mobile data through a VPN.
- **First job:** S2.

**Order**

1. S4, and moving the two things in 5.2 to main.
2. Core for #15: server, certificates, pairing, snapshot, screens, fixture. S1 and S2 can start beside this with a small page of their own.
3. Both tracks, for setup, install and layout, then alerts. Core builds the outbox, then #16's commands, then approvals.
4. Both tracks again, for commands and approvals on their platform.
5. NetBird and real phones (S5), the guides, and the release checks.

## 6. Consequences

**Security.** A phone with the approval permission can let an agent run any command it asks for, as you. That's the point of the feature, and also its risk.

| Risk | Answer | What's left |
|---|---|---|
| Someone else on the network | They see an empty app. Everything else needs a paired key | They can see that an office is there |
| Lost phone | The phone's lock, then removing it on the desktop | If it's unlocked, whoever has it has its permissions until you remove it |
| An agent tries to pair or grant itself permission | Records are sealed, and granting needs the desktop window | An agent that can operate the desktop's screen can press its buttons, as it can today |
| The certificate is swapped during setup | Setup page only over a VPN, and a fingerprint to compare | On other networks it depends on you using AirDrop or a cable |
| The computer's keys are stolen | The intermediate can only be used for that one address | Remove the root from the phone. The guide says how |
| A captured command | It's inside TLS, with a one-time challenge, an ID and 30 seconds | |

**No Face ID in 0.1.0.** The web's way to ask for Face ID or a fingerprint is WebAuthn, and it [doesn't work on a page whose address is a number](https://lists.w3.org/Archives/Public/public-webauthn/2020Jan/0033.html). The app's own CA uses a number, because NetBird's names don't resolve on every phone. It could work later with your own certificate and a name.

**What leaves the computer**

| Who | Learns |
|---|---|
| Apple or Google, only with alerts on | That this phone got a message, when, its size, and the computer's internet address. The text is encrypted |
| NetBird, or whichever VPN | Which devices connect and when. Not the contents. It can be self-hosted |
| Public certificate logs, only with your own certificate | The name in it |
| Us | Nothing |

**The desktop changes for everybody** in two ways: the count of who needs you is worked out in main, and every approval passes through a hook that answers at once. Both must be invisible when phone access is off.

**Battery and sleep.** A sleeping computer sends nothing. Setup says so, and links to the existing setting that keeps the Mac awake while agents work. It doesn't turn it on.

**New packages:** `web-push` 4 (MPL-2.0), one certificate library, `qrcode` 1.5 (MIT) to draw the codes, `jsqr` (Apache-2.0) for the in-app scanner on phones, checked against `check:licenses` and the credits. `ws` is already here.

**Rollout and going back.** Off by default, with nothing to migrate. Turning it off closes the port and keeps the phones. "Remove everything" deletes the lot. Going back to 0.0.2 leaves an unused folder.

**Other documents to change when this ships.** They're not edited here:

| Document | Change |
|---|---|
| [office-species.md](office-species.md), section 2 | "Remote office" is listed as out of scope. Say that upstream's paid, hosted remote office is still out, and a paired phone on your own network is in, with a link here |
| office-species.md, sections 6 and 7 | Add phone access under Security. Add Apple's and Google's push services to what R9's network check expects when alerts are on |
| README, changelog, [roadmap](../roadmap.md) | Phone support, a milestone for 0.1.0, and the new demo in the Upkeep list |
| [releasing.md](../releasing.md) | The real-phone checks in section 7, and approvals in the engine checks |
| [cost and context plan](../implementation-plans/cost-and-context/index.md) | Mention `answerAsPerson` beside K7 |
| *new* `docs/phone.md` | The guide: what it is, NetBird, what leaves the computer, removing it. Links to the page for each phone |

The NetBird part covers installing it on both ends, turning the connection on, allowing only the phone to reach only the office's port instead of NetBird's default of everything to everything, and why its reverse proxy in HTTP mode isn't supported: it could read and change approvals.

## 7. Verification

| ID | Scenario | How |
|---|---|---|
| A1 | Home, a job, a question, an approval and an agent at 320, 375 and 430 px, in Japanese and English, with long titles and paths, at 200% text | Demo with pictures, then a look by a person who reads Japanese |
| A2 | The desktop's Jobs tab and the phone show the same jobs, stages and history, including one stopped by a restart | Node test and demo |
| A3 | On a new install no port is open. Turning access off closes it. It never listens on an address that wasn't chosen | Node test |
| A4 | A code used twice, late, or guessed five times is refused. Nothing pairs without the desktop's confirmation | Node test |
| A5 | Removing a connected phone closes it at once. Its next try gets nothing but `removed`, a waiting command is refused, and no alert goes out. An offline phone finds out when it returns | Node test, then real phones |
| A6 | Someone new follows the guide and sees the office from mobile data in 10 minutes | A person, one for each platform |
| A7 | A question, a failure and a delivery each make one alert with general text, on a locked phone. Tapping opens the right page | Android emulator, then both real phones |
| A8 | A restart between saving and sending, a retry, and an answer given at the desk first don't cause a second or pointless alert | Node test with a stand-in push service |
| A9 | The computer sleeps, the app quits, and the network drops: the phone shows which, the time, and old data. No command can be sent | Fixture on both, then real phones |
| A10 | After a missed update and after an app restart, the phone matches the office | Node test comparing both views |
| A11 | A read-only phone sends every command directly over the connection. All are refused, and nothing changes | Node test. It also checks that approval contents aren't in its snapshot |
| A12 | Each command in 4.4 has the same effect as its desktop button, and is recorded without its text | Node test and demo |
| A13 | A real approval in each engine, allowed once and denied, from a phone. The next one asks again | Demo with a stand-in hook. Live check with both engines at release |
| A14 | The request changes, is withdrawn, or times out while the page is open, or you come back to the desk. A late answer does nothing, and the terminal still asks. At the desk, nothing is held | Node test, demo, live check |
| A15 | Every row in "when the phone can't answer" shows its reason and no buttons. Turning a feature off in the probe does the same | Node test |
| A16 | The record in Settings matches what was done, and stop asked first | Demo |
| A17 | The connection drops after sending, at each step in 5.6. The effect happens zero times or once, and the phone finds out which | Node test that cuts at every step |
| A18 | The app is killed between acknowledged and applied. After a restart it says unknown, and nothing runs | Node test |
| A19 | Two taps, the same ID twice, an expired command, a wrong clock on the phone, and a command typed offline | Node test and phone app test |
| A20 | The desktop and phone answer the same question at the same moment, and the terminal and phone the same approval. One wins, and the phone never says "applied" for an answer the engine ignored | Node test and demo |
| A21 | On each real phone with NetBird: Wi-Fi to mobile data and back, the desktop window closed, an hour in a pocket, then an alert, an answer and an approval. Then remove the phone | A person, about 45 minutes for each phone |

**Automated tests** are `node --test`, as elsewhere. They use loopback, temporary folders, stand-in engines and a stand-in push service, with no paid calls. New: a demo of the built app, `tools/demo-phone.cjs`, which opens the phone app in a phone-sized Electron window. It joins CI and the roadmap's list. `tools/walk-locale.cjs` also walks the phone's screens.

**Security checks worth writing first:** a wrong `Host` or `Origin`, a reused nonce, an envelope copied from another place in the sealed store, a push address that isn't Apple's or Google's, a server certificate for another address or any name under our intermediate, and direction-changing characters in a command. Review the approval steps with a reviewer who tries to get an allow without a tap.

**Real phones need the user:** S1 on an iPhone, then A6, A7, A9 and A21 on both. An emulator can't stand in for these.

**Release gate:** 0.1.0 can say "full phone support" when A1 to A21 pass, with A21 on both real phones.

## 8. Open questions and assumptions

### For the user

The user accepted every recommendation on 26 December 2026.

| # | Question | Recommendation |
|---|---|---|
| Q1 | Should answering approvals be its own switch, separate from giving instructions? | **Yes.** It's the riskiest permission. It's also the one that makes the desktop hold a request, so you can have the rest without that |
| Q2 | How long can a phone answer an approval before it goes back to the terminal? | **9 minutes for 0.1.0.** Settled. S3 showed that Codex and background subagents hide their prompt meanwhile, so it doesn't get longer |
| Q3 | Is it all right to leave out Face ID for approvals? The web doesn't allow it with our certificate | **Yes.** Rely on the phone's lock, the separate switch, and removing a lost phone |
| Q4 | On ordinary Wi-Fi, without a VPN, may setup need AirDrop or a cable for the certificate? | **Yes.** A swapped certificate there would let someone impersonate any site to your phone. With NetBird, setup is all on the phone |
| Q5 | On Linux without a keyring, should phone access refuse to turn on? | **Yes,** with the package to install. The keys would otherwise be readable by any program you run |
| Q6 | If S1 fails, so iPhone alerts don't work with our certificate, what then? | **Try your own certificate next.** If that works, release with iPhone alerts needing one, and say so plainly. If it doesn't, come back to you before calling it full support |

### Waiting on evidence

| Spike | Decides | Blocks |
|---|---|---|
| S1, real iPhone | Alerts, trust set up by hand, pairing after a relaunch, opening the right page from an alert | iPhone alerts |
| S2, emulator then a real phone | Whether Chrome installs the app or makes a shortcut, and alerts with a current Chrome | Wording of the Android steps. Not alerts |
| S3, [done](../architecture/phone-spike-s3.md), both runs | Section 5.7 | Nothing |
| S4, Mac and Linux | The certificate library | Certificates |
| S5, real phones | NetBird when the network changes | The guide, A21 |

### Assumptions and dependencies

- The user has a NetBird account or server, and an iPhone and an Android phone to test with. Nobody signs in for them.
- cost-11 and the phone work both touch `humanAnswers.ts`. Whichever lands second fits in with the first, as 5.2 says. The two shouldn't change `index.ts` or the locale files at the same time.
- The engines tested are Claude Code 2.1.358 and Codex 0.180.0. The release checklist repeats the approval check when either changes.
- S3 used about $0.04 of its $2 at list price. The second run, part of S3, used about $0.04 more. The live approval check at release isn't, so ask the user before running it.
- Electron doesn't report a locked screen on Linux. Its idle time works under X11 and is always 0 under Wayland, so Codex's and helpers' approvals stay at the desk there unless a setting is on (4.5). That was checked in a container, not yet on the user's own Linux computer.
- We measured nothing about battery or data use. A snapshot of 100 jobs should be small, and the first build should record its size.
