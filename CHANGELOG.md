# Changelog

## 0.2.0 (unreleased)

- **A phone button at the top of the window** lists your paired phones, or opens Settings → Phone. For a phone with alerts on, Settings can send a test alert and shows when you've opened it
- **This version starts afresh.** The app now keeps its own files in a `data` folder, apart from the browser engine's, so your settings, saved keys, paired phones and history from 0.1.1 and earlier don't carry over, and you go through setup again. Your office folder isn't touched: choose the same one in setup. [How to bring the rest over by hand, and what you can delete](https://github.com/ginstrom/office-species/blob/main/README.md#where-your-files-are) ([#54](https://github.com/ginstrom/office-species/issues/54))
- On a Mac, the app's logs are now in `~/Library/Logs/office-species`
- An agent that works inside the app's own folder can no longer change the paired phones or what you've allowed to start
- Fixed: while the app was in Japanese, agents described the commands they ran in English. They're now asked to write everything you see in the terminal in the app's language, not only their answers

## 0.1.1

- Fixed: on Linux, `md-run` could report LOST for a command that worked, when a Codex agent had no network access, and could fail when two agents used it at the same moment ([#59](https://github.com/ginstrom/office-species/issues/59))
- Fixed: stop didn't stop a Codex agent. It went on running commands, and the phone said the stop had been applied. A stop also undid a pause. Now neither the agent nor its sub agents start a new command once you press stop, though one that's already running finishes. For Codex, the phone says it's applied when the turn has ended ([#51](https://github.com/ginstrom/office-species/issues/51))
- Fixed: a Claude Code agent ran one more tool after you pressed stop
- Fixed: a paused agent's sub agents went on using tools. Pause now holds for them too ([#63](https://github.com/ginstrom/office-species/issues/63))
- Fixed: if an agent was already waiting for your permission when you paused or stopped it, the phone could still allow the request, and the tool ran. Now the phone asks you to resume first. You can still deny it ([#67](https://github.com/ginstrom/office-species/issues/67))
- Fixed: after a stop and a resume, a Claude Code agent could turn down the next thing you asked, because it still went by the stop. Now it's told the stop is over
- Fixed: if you archived an agent while it was asleep, the bear still saw it as available. Agents you archived that way before are put right when the office opens ([#69](https://github.com/ginstrom/office-species/issues/69))
- Fixed: the app could stay open after you quit it, or not come back after a restart, if an agent's process didn't stop when asked. It's now given 4 seconds, then ended ([#52](https://github.com/ginstrom/office-species/issues/52))
- Fixed: if you quit or closed the window while it was reloading after a crash, nothing happened. Now it asks about your agents once the window is back, on the office picker too, and quits if it isn't back within 15 seconds. Quitting from the error screen asks as well ([#72](https://github.com/ginstrom/office-species/issues/72))
- Fixed: a Claude Code agent asked your permission to write its own job report when the result was a file. A report with a web address in it still asks
- You can now answer a Claude Code agent's permission question on the phone at any time, also while you're at the computer. It shows in the terminal too, and the first answer counts. Before, the phone could answer only while you were away, and only what was asked after you left ([#56](https://github.com/ginstrom/office-species/issues/56)). This works under Wayland too
- Codex and an agent's helpers still ask on the phone only while you're away, because their terminal shows nothing meanwhile. A new setting in Settings → Phone lets the phone answer them at any time. It's off until you turn it on
- Alerts still come only while you're away

## 0.1.0

- See your office from your phone: who's waiting, the jobs and the agents, over your own network with nothing hosted. It's off until you turn it on in Settings → Phone. [The guide](https://github.com/ginstrom/office-species/blob/main/docs/phone.md) has the steps, for iPhone and Android
- Alerts on your phone when someone needs an answer, a job didn't work out or a job is delivered. They name nothing, and are sent only while you're away from the computer
- With your permission, a phone can give the bear work, answer questions, send agents notes, and pause, resume and stop them
- With one more permission, a phone can allow or deny what an agent asks to run, while you're away. What you allow runs on your computer. Under Wayland the app can't tell that you're away, so approvals stay at the computer
- When the bear stops to wait for your answer, the phone shows what he said and lets you reply. It also says when your request hasn't reached him, or the office isn't open on the computer
- A Claude Code agent can write its own "done" or "can't do it" report for a job without asking you first. Nothing else it writes is allowed this way
- Phone support is new. It has been tried on one real Android phone, and on an iPhone only in a simulator. [What's still untried](https://github.com/ginstrom/office-species/issues/57). No alert has been seen to arrive on an iPhone. Android may hold alerts while the phone sleeps deeply, and can't tell the app that you turned them off in its Settings. The phone's text in languages other than Japanese and English is an unchecked draft
- Fixed: an agent could get any program started outside its sandbox by asking for a temp. A temp now runs only an engine the app knows. If the request adds flags other than the model and effort, you're asked first, in Ask Me, on Claude Code and Codex. Other engines refuse them. Your own default command and its flags work as before
- Fixed: an agent could get a program started outside its sandbox by rewriting another agent's card. An agent now starts only on an engine the app knows with a model and an effort, or on a line you set. Anything else stays asleep, and a card over its terminal shows you the whole line to allow. An agent you gave other flags before this update asks once. One hired in auto mode before this update asks before it acts if auto mode is off now
- Fixed: the same went for an agent's folder. If you haven't picked it, and it isn't in the office, you're asked before anybody works in it, temps too
- Fixed: hooks, MCP servers and other programs in a project's own Claude Code files ran with no question, and its "always allow" rules could let a command out of the sandbox. The app now shows you both before the first agent starts there. After that it asks only about what is new, so a rule you add with "always allow" leads to one question the next time an agent starts there, and that agent's work waits until you answer. A project with none asks nothing. Temps and hires by voice have no terminal to ask on, so they wait in Settings → Agents & Models
- Fixed: a Codex agent started through your own wrapper could run a file called `resume` from its project. It now starts a new session and tells you, unless the wrapper is `npx` with Codex's own package
- An agent on Claude Code or Codex is no longer started if its settings can't be written, because its sandbox is in them
- A copy of an agent asks as well if the agent's flags aren't the ones you hired it with or last picked. For an agent from before this update, pick its model in Edit and save. That also clears flags you typed for it
- A temp's job can start on a cheaper model, and move up when the temp gets stuck. The agent that asks for a temp says whether the job is routine, normal or hard. You choose the model and effort for each in Settings → Temp levels
- A temp above the level you allow asks you first, in Ask Me. So does one whose agent names a model, or a higher effort, that isn't in the rows you allow, even a cheaper model
- After this update, a copy of an agent you already have may ask too, until you open Edit on that agent, pick its model and save. If the copy was for a Slack message, a webhook or a schedule and nobody answers in 2 minutes, the bear takes it
- A new temp now waits while the office's token limit is spent, or its engine's usage window is full. A routine one doesn't
- A Finished list shows each temp's job, how it ended and what it cost, estimated at list price. Attempts at one job are together
- Long tests no longer keep an agent busy. Agents run them with `md-run`, which keeps the whole log on disk and hands them a short receipt. If a run is slow, the agent ends its turn and gets one message when it's done. In ask-first mode it asks before every command it runs. You can't tell it to stop asking, because that would let any command through. Codex may ask twice for one run. An agent whose own command line sets when it asks can still be told to stop asking
- On Linux that hand-off doesn't work: `md-run` waits for the command to end. A Claude Code agent can run it in its own background and be told when it ends, but a Codex agent may have to check on a long one. Codex also waits on any computer when its folder isn't in a git repository
- Fixed: an agent could change the scripts that carry your approvals, and so approve its own requests. These, and each agent's engine settings, are now in `.office-species` in your home folder, where Claude Code and Codex agents can't write from their sandbox. The exception is a Codex agent whose project is your home folder itself. Your agents keep their sessions and sign-ins. Codex agents ask again about commands you'd told them to always allow, and anything you added yourself to an agent's own Codex, Pi, OpenCode or Crush settings has to be added again. Crush agents also have to sign in again if you signed in from inside Crush. If you back up an office, back up that folder too. If you go back to an older version, Codex and Pi agents start in new sessions. When you come forward again they go on with the ones from before, and what they did in the older version isn't brought along
- Fixed: on a Mac or Linux, a new Codex agent couldn't find commands the office gives it, such as `md-run`, or ones on your own shell's `PATH`, and a restarted one could keep what it was first started with
- Fixed: if the app was killed or crashed just after it put a message in an agent's inbox, it could put it there again at the next start. A message typed into an agent's terminal can still come twice
- Fixed: a new Codex temp could ask the orchestrator for work before its job reached it
- Fixed: going on with one of an agent's cut-off jobs did nothing if it had another. It works on that one now, and leaves the others until you say so
- Fixed: Wake, and sending a message, could give an agent a new session without asking. They check the same things as Go on now, and an agent in a new session is always told
- Fixed: when the app was closed or killed, a command Codex was running could carry on, and finish after its job said "Cut off". It's stopped with the app, or the next time you open it. If it can't be, Go on tells you
- You can pick Opus 5.6, Sonnet 5.6 and GPT-6.3 Astra
- Fixed: estimated costs used out-of-date prices, with Opus far too high. A model with no known price now shows its cost as unknown, not a guess. Codex, Antigravity and Qwen agents have no estimate, and now say so in place of $0.00

## 0.0.2

- If the app closes in the middle of a job, the job waits for you when you open it again. You can see how far it got, and nobody carries on until you say so. If their folder has changed or their session is gone, you're asked before anybody starts over
- Close the window and the agents can keep working. On a Mac, click the Dock icon to see them again. On Linux, open the app again. An icon beside the clock shows who's working and who needs you. Quitting still stops everyone, and always asks first
- Settings → Prerequisites shows what the Claude Code and Codex you have installed can do, and what to set up for the rest
- The same answers are there when you hire somebody and when you pick who gets a job. The bear sees them too
- Fixed: the badge on a sleeping agent was in English in every language
- Fixed: the update notice showed how to install the app, and not what's new

## 0.0.1

- The first import of Munder Difflin's harness, at 0.6.1, with its analytics, remote content and art left out
- An office of our own, drawn from scratch
- The Japanese title is 「リストラ・ワン」. The setup's first screen says so, and welcomes you to 株式会社イヌテック
- The staff are animals. A bear runs the place, and there are seven others to hire
- Agents ask before they act, unless you turn on auto mode
- The avatar editor is gone, and so are upstream's lines from *The Office*
- Fixed: the bear was told there were no approvals to wait for, even in ask-first mode
- Fixed: checking usage limits opened a Google sign-in page when Antigravity was installed but signed out
- Pasted and dropped files no longer go in the same temp folders as Munder Difflin's
- Fixed: Codex never got a message taller than its terminal
- The app is in Japanese, including its menus, dialogs and notifications
- A language is a folder in `src/locales`. Adding one needs no code change
- Choose the language on the first setup screen, and switch at any time in the settings
- Agents are asked to write to you in the language you chose
- Fixed: in several text boxes, the Enter that picks a kanji also sent or saved what you were typing
- On Linux, Japanese input works on Wayland too, without any extra flags
- Setup suggests an engine you have installed, and the model it would pick itself. No model name is typed into the app's text any more
- Fixed: choosing "CLI default" for the bear on Codex or another engine started it with a Claude model
- English is finished, so releases offer it beside Japanese. The eight characters have their own lines in it
- A missing sentence no longer appears in English while the app is in another language
- Agents that are already running write to you in the new language when you switch back to English, too
- The prompts the app comes with, such as the response style, are shown in your language
- Fixed: setup and settings described an agent gallery and an Automations screen that the app doesn't have
- The Jobs tab follows each request from the moment you ask until the bear delivers it: who has it, who's stuck, what needs your answer, and every step so far. What you type straight to a worker counts too. It's kept when the app restarts
- Everyone acts out taking work and finishing it in their own way, and a portrait crosses the floor to say who and what. If the window was hidden, you see what finished when you come back.
- Agents no longer cheer because they were busy for a minute. Only recorded work counts
- "Act out the work" in the settings turns all of that off, and it keeps still if your computer asks for less motion
- The office has sound effects and music: two tracks that take turns for ordinary work, and a faster one when four or more are busy. Setup asks before anything plays, there's a master volume, music and effects each have a volume and a mute of their own, and one button in the title bar mutes the lot
- With the window hidden, only an approval or a failure makes a sound. Nothing does while your microphone is on
- The bear and the pig have pictures of their own for handing out, taking and finishing work
- There's a copier. It prints when work is finished, and jams for as long as something needs fixing
- Everyone talks out loud, in Japanese and in English, one at a time and not often. The settings have off, sometimes and often. The voices are computer-made, and each language has its own
- The bear walks to each desk to hand out work
- Finished work goes in as a TPS report, questions for you are 稟議, and your answer is stamped
- The Bobs turn up when the circuit breaker is watching somebody
- There's a basement. The pig works there, and anyone with nothing to do for two hours finds their desk has moved
- Fixed: in a narrow panel, the last of an agent's tabs was cut off
- A delivered job gets a finale: everyone poses under a banner with streamers, confetti and a fanfare. You can skip it, and two jobs that finish together share one
- A results card says what you asked for, who did what, how it turned out and where to find it. One that failed, stopped, or needs your answer says what to do next. The Jobs tab keeps finished jobs
- The bear can say a job couldn't be done, and why
- Each delivered job gets a stamp in the ledger, and now and then a souvenir turns up on the break room's shelf. Click it and somebody explains. It counts jobs and nothing else, stays on your computer, and can be hidden in the settings
- Fixed: a Mac package built after the demos had run carried their pictures
- The settings have a credits page. Munder Difflin and the-office come first, with every licence in full
