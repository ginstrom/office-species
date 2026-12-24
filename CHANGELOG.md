# Changelog

## 0.0.1 (unreleased)

- The first import of Munder Difflin's harness, at 0.6.1, with its analytics, remote content and art left out
- A placeholder office, drawn from scratch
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
- The office has sound effects, and a place for music. Setup asks before anything plays, music and effects have their own volumes, and one button in the title bar mutes the lot
- With the window hidden, only an approval or a failure makes a sound. Nothing does while your microphone is on
- The bear and the pig have pictures of their own for handing out, taking and finishing work
- There's a copier. It prints when work is finished, and jams for as long as something needs fixing
- The bear and the pig talk out loud in Japanese, one at a time and not often. The settings have off, sometimes and often. In English they make noises for now
- The bear walks to each desk to hand out work
- Finished work goes in as a TPS report, questions for you are 稟議, and your answer is stamped
- The Bobs turn up when the circuit breaker is watching somebody
- There's a basement. The pig works there, and anyone with nothing to do for two hours finds their desk has moved
- Fixed: in a narrow panel, the last of an agent's tabs was cut off
