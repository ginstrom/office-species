# Changelog

## Unreleased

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
