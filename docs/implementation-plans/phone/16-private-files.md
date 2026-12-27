# phone-16: Hook scripts out of the agents' reach

**Why.** The engines run the app's hooks outside their sandbox, and the hook for `PermissionRequest` carries a person's answer from the phone. Its script, the launchers, the hook socket and the agents' engine settings were all in the hive, which every sandboxed agent may write. An agent could replace the script, or listen on the socket, and allow its own requests.

## What could write them before

Tried with the real engines (Claude Code 2.1.358, Codex 0.180.0) in throwaway homes, with a stand-in API on this computer. No paid calls.

| Engine and mode | macOS | Linux |
|---|---|---|
| Claude, auto mode, from its shell and its Write tool | yes | yes (shell tried) |
| Claude, ask first | after one approved command, or with no question if the person's settings let sandboxed commands run | not tried |
| Claude, accept edits, Write tool | yes, no question | not tried |
| Codex, auto mode (`workspace-write`) | yes, and other agents' settings too | yes, the same |
| Codex, ask first (`read-only`) | no | not tried |
| The other engines | the app gives them no sandbox, so they can write anywhere | the same |

"Yes" covers the hook script, every launcher, the proxy script and the socket's folder. Claude and Codex each protect their own agent's settings file, but not another agent's. Codex could also write `/tmp`, where the short links to Codex homes were.

## What moved

To `~/.office-species/<hash of the hive's real path>/`. Both folders are mode 700. The layout is at the top of `src/main/hivePrivate.ts`.

- The scripts, the launchers (`md-run` and the rest) and the hook socket
- Each agent's engine files: Claude's settings, `CODEX_HOME`, and the settings and plugins of Gemini, Pi, OpenCode, Crush and Cursor
- The short links to Codex homes, from `/tmp/mdc` to `~/.office-species/c`

Claude is also denied the folder by name, in its sandbox and for its tools, so it holds even when an agent's project is the home folder.

## Upgrading

- **The first start** moves sessions, databases, Codex's memories and sign-ins, and removes the old scripts. What there is to move is listed once: whatever is at the old places later is ignored.
- **Nothing else comes along,** since an agent could have planted it: settings, hooks, plugins, extensions, packages, skills and saved approvals. Settings are written new, and Codex asks again about commands it was told to always allow. What wasn't taken stays in the hive, unread. That includes sign-ins made inside Crush: they're in the same file as settings that Crush obeys, so the person signs in again.
- **Each item is looked over after it's moved,** where no agent can change it. Links are refused, except the app's own to an agent's sessions in `~/.codex`. A file with a second name is copied. Pi's sign-in is refused if it has a key that runs a command.
- **If something can't be moved,** it's tried again at each start. Until then its agent isn't started on that engine, and the person is told which folder to look at. A folder that can't be read is never taken as empty: it's listed when it can be read, so what an agent adds before then would come along, after the same checks. Every other agent starts as usual. Old files that can't be deleted hold nothing up.
- **Codex** opens a session by the full path in its own database, and `codex resume` fails after a move. The paths are rewritten (`src/main/codexMoved.ts`), and again when the old daemons have gone, since one could still write the old path. A real `codex resume` was tried on a moved home.
- **Every Codex home** is given the new hook line at start, because a session can be resumed from the home of an agent that never starts again.
- **Codex daemons** left by an older version are found by their old links and stopped.
- **An approval saved for `md-run`'s old path** still asks.
- **A hive that's moved:** the app copies its private folder too. If you move it by hand, the folder is found by a random ID that both have. Agents can write the hive's copy, so it's only a hint: the old path must be gone, every agent in the folder must be in the hive, and the hive must have nothing of its own to move. If in doubt, nothing is taken, and the log names the folder.
- **Going back to an older version** starts Codex and Pi agents in new sessions. Their old ones stay in the private folder, and are used again when you come forward. What was done in the older version isn't brought along.

## What still can't be protected

- An agent with no sandbox: every engine but Claude and Codex, and any on Windows where the sandbox is off.
- Claude in auto mode can ask to run a command outside its sandbox, and nobody is asked (known from its documentation, not tried here). So can a command that a person approves to run outside.
- Codex when its project is the home folder, or a folder above `~/.office-species`. It has no way to deny a folder inside one it may write.
- What was in a session, a database or a sign-in before the upgrade. An agent could have changed those, and they're taken as they are.
- An office's private folder, if an agent knows its ID and its agents' names, that office's disk isn't there, and the agent's own office is new. Then the new one could take its sessions.
- A home folder with a very long name puts the socket in the temp folder, which Codex can write.
- **A hook written into a project while a Claude Code agent is running there** runs outside the sandbox. See phone-18 below, with what else its checks can't cover.

## Requests for a temp (phone-17)

`spawn-requests/*.json` could have a `command` with any program, and the app started it outside the sandbox. The user approved the fix. `src/main/tempRequest.ts` now checks every request, and the card of the agent being cloned, before anything is started.

| What an agent can write | Now |
|---|---|
| `command` | The bare name of an engine the app knows, with a model and an effort. A path, a wrapper or another program goes to `.failed/` with the names that work |
| Any other flag, on Claude Code or Codex | Asked about in Ask Me, with the whole line as it would run. Refused when it can't be shown whole, has invisible characters, or has a flag that may take the model as its value. On Windows also with `"`, `%`, `!` or a `\` at the end of a word. Characters outside plain English are listed under the line |
| Any other flag, on the other engines | Refused |
| `provider` | A known engine. One that contradicts `command` gives way to it |
| `model`, `effort` | A plain name: no leading dash, quotes, line breaks or shell characters |
| `cloneOf` | The source's line, in `roster.json`, is checked like a request, unless it has the flags a person set for that agent |
| `name`, and the source's name in `registry.json` | Letters and digits of any language and the usual marks. Anything else becomes a space, so a clone of "R&D" is "R D (temp)". Cut to 80 characters |

- **Why asking:** the question for a model hidden behind a flag already showed the line and kept the app's own copy, so this needed no new screen. It knows only Claude Code and Codex, so the others are refused.
- **What a yes covers:** that line, once. A file it names can still change after the answer, and the question says so. The next attempt at a stuck job asks again.
- **What a person set still works:** the default command, wrapper and flags too, and an agent's own flags. These are in `config.json` and `agent-launches.json` in the app's data folder, where the sandboxes can't write. Exceptions: an agent with no sandbox, and Codex when its project is the home folder.
- **A line a person set runs in the person's own words,** never the request's, with a checked model and effort added. On a wrapper such as `npx <package>` or `python3 -m tool claude`, every word of the person's stays, in order, and they go at the end (`src/shared/engineWords.ts`). Only an exact `--model` or `--effort` after the engine's name is replaced. A `-m`, `-c` or `-p` before that name is the wrapper's. Restart and restore write the stored model by the same rule. With `npx [-y] @anthropic-ai/claude-code -- text`, and Codex's package, they go before the `--`. On any other wrapper with a `--` they go after it, so the engine may read them as text.
- **In auto mode** the app's own flag for it is accepted on a line, since the app adds it anyway.
- **An agent from before this update, or one whose flags were edited without changing its model,** has no record of its flags, so a clone of it asks if its card has any. Picking its model in Edit and saving ends that, and clears the flags.

## What a lasting agent may run (phone-18)

The app starts lasting agents outside any sandbox too, on what `roster.json` and `registry.json` say. The user approved closing this. `src/main/startGate.ts` now checks every start, before an installer or anything else runs: the window's (hire, boot, Restart, Restore, Reopen, revive after sleep), a wake on mail, Wake, "go on", temps and hires by voice.

| What an agent can write | Now |
|---|---|
| `command` on a card, the bear's included | Runs if `tempRequest.ts` passes it, or if a person set it for that agent. The bear's own line is the one in `config.json` |
| `provider` on a card | Gives way to an engine the line names, and to the one a person set or allowed the line with. The question shows the engine, since only Claude Code and Codex get a sandbox. The bear's own wrapper is Claude Code's if the settings name no engine |
| `ptyId` on a card | A question can't go on another agent's terminal |
| `cwd`, `worktreePath` | The sandbox lets the agent write in its folder, so it must be in the office, in a registered project, or one a person allowed. Links are followed. Claude Code's own trusted folders count too, but never the home folder or one above it |
| `name` | On Windows, letters, digits and the usual marks only |
| Session ids in `registry.json` | One that could be an option isn't used |
| `env`, `args`, scripts, settings paths | A card has none that reach a start. The window's request is cut to the fields it needs |
| The agent's own folder in the hive, broken on purpose | Claude Code and Codex aren't started when their settings can't be written. Before, they started with no sandbox |
| `.claude/` in a project, and `.mcp.json` there and in every folder above it, the home folder too | `src/main/claudeSettings.ts` lists what they would run, and the allow rules that let a command out of the sandbox. A person allows those contents, not the folder. Only then is the folder marked as trusted |

**What a person sees**

- **A start with a terminal** (any lasting agent): the card Codex folders already had, with the whole line, the folder, and each command the files would run. A notice in the window and one from the system say so once. Until the answer, the agent sleeps and its mail waits.
- **A temp or a hire by voice:** refused with the reason. It waits in Settings, Agents & Models, where Codex folders do. Allowing it starts nothing, so it has to be asked for again.
- **An ordinary first run asks nothing.** Neither does an agent from before this update on an engine, a model and an effort, or on the default command.
- **An agent from before it with other flags asks once.** With auto mode off, the app's own flag for auto mode is taken off such a line, so that agent asks before it acts.
- **A project whose files run programs asks once,** before its first Claude Code agent, and again when what they run changes. Each allow rule is asked about once, so one added by "always allow" leads to one question at the next start, and the agent's work waits for the answer. That is kept for this release. Rules for reading, searching and fetching aren't. One answer covers the project's worktrees, if the git folder they share lists them. That may be a submodule's or a bare repository's.
- **Typing other flags over a line nobody has allowed** shows the whole line once more.
- **Allow is for the card it was pressed on.** If something else is asked by then, nothing starts and the card shows that. In the Add Agent dialog it works once the end of the list has been on screen. The folder is read again just before it's trusted and the engine starts.

The answers are in `agent-launches.json` and `start-oks.json` in the app's data folder.

**What Claude Code 2.1.358 does,** tried with a throwaway home and a stand-in API: in a folder that isn't trusted it asks, and runs nothing until then. In a trusted one it runs the hooks and the status line at once, and in auto mode the servers in `.mcp.json` as well. Trust in a folder covers everything under it, so holding the trust back isn't enough by itself, and the start waits instead. In a worktree it also reads the main checkout's `settings.local.json`, and it reads `.mcp.json` in every folder above. An allow rule such as `Bash(touch:*)` lets that command leave the sandbox with no question, in settings and in a command's own `allowed-tools`.

**Resume.** `resume <id>` goes first only when the program is Codex, or right after the package's name with `npx`. On any other line a new session starts, and the person is told. The same went for `app-server` (Codex's background server), `login`, `auth status` and `claude stop`, which now need the engine itself. The other engines take a flag after the person's words.

**What remains**

- A script that an allowed line, hook or server names can change after the answer.
- A folder that Claude Code already trusts needs no question, and before this update an agent could get one trusted by naming it in a request for a temp or on a card. What its files run is still asked about.
- Allow rules for `WebFetch` aren't shown, and may let sandboxed commands reach those sites.
- A line in a skill that runs a command as the skill loads isn't shown, unless the skill's `allowed-tools` lets it.
- Codex's OK is for the folder, not for its contents, as before.
- An agent can be moved from one of your projects to another without a question.
- A folder could be changed, or swapped for a link, in the moment between the last check and Claude Code reading it. For Codex that moment is longer, as its background server starts first.
- Engines other than Claude Code and Codex have no sandbox to get out of, and what their project files run isn't checked.

## Execution record

| Check | Run ID | Result |
|---|---|---|
| New tests on the starting commit | #1356 | 8 of 8 fail |
| `test/hive-private.test.cjs`, first round | #1371 | pass |
| All tests, before the old tests got the new paths, then after | #1358, #1373 | 40 fail on old paths, then all pass |
| `typecheck` | #1372 | pass |
| `check:locales`, `check:licenses` | #1363, #1364 | pass |
| `tools/smoke.cjs`, `demo-jobs.cjs`, `demo-closing.cjs` | #1366 to #1368 | pass |
| The sandbox probe on both commits, macOS and Linux | none, throwaway scripts | nothing private is writable now, but for Codex in the home folder |
| `test/hive-private.test.cjs` and `hive-hook-node.test.cjs` in the Linux container | none | 23 pass |

After the review:

| Check | Run ID | Result |
|---|---|---|
| New tests before the fixes | #1398 | 8 of 15 fail |
| `test/hive-private.test.cjs` | #1402 | 15 pass |
| `test/codex-daemon-env.test.cjs` (a refused start) | #1409, #1415 | a mistake in the test, then 8 pass |
| All tests | #1424 | 2515 pass, 7 skipped |
| `typecheck`, `check:locales`, `build`, `check:licenses` | #1410 to #1412, #1422 | pass |
| `tools/demo-runs.cjs` | #1413, #1417 | the wrong folder for `md-run`, then pass |
| `tools/check-package.cjs` on an unsigned Apple silicon package | #1419, #1420 | pass |
| `tools/smoke.cjs` | #1423 | pass |
| `codex resume` after a move, with a stand-in API | #1430 | pass, with its history |
| The sandbox probe, Claude and Codex in auto mode, macOS | none, a throwaway script | only the mail is writable |
| Round 2: `test/hive-private.test.cjs` before and after | #1440, #1441 | 2 of 17 fail, then 17 pass |
| Round 2: all tests, `typecheck`, `check:locales`, `build`, smoke | #1451 (2517 pass, 7 skipped), #1442, #1444, #1445, #1447 | pass |

After merging `phone` (with phone-14):

| Check | Run ID | Result |
|---|---|---|
| `typecheck`, all tests | #1478, #1479 | pass, 2583 pass and 7 skipped |
| `check:locales`, `check:licenses`, `build`, smoke | #1481 to #1484 | pass |
| `tools/demo-phone.cjs`, `demo-runs.cjs`, `demo-jobs.cjs` | #1486, #1492, #1493 | pass |

phone-17:

| Check | Run ID | Result |
|---|---|---|
| New tests on the old intake | #1650 | 8 of 14 fail |
| Old tests of the behavior that changed | #1651, #1652 | 8 fail and are updated, then 1 more |
| All tests | #1654 | 2631 pass, 7 skipped |
| `test/temp-request.test.cjs`, with one test added since | #1655 | 16 pass |
| `typecheck`, `check:locales`, `check:licenses`, `build`, smoke | #1656 to #1660 | pass |
| `tools/demo-levels.cjs`, `demo-jobs.cjs`, `demo-sound.cjs`, `demo-runs.cjs` | #1661 to #1664 | pass |
| A rewritten `roster.json` at start, a throwaway script | #1665 | it starts programs |
| Review round 1: new tests before the fixes | #1668 | 9 fail |
| Review round 1: `test/temp-request.test.cjs`, `level-gate.test.cjs` | #1675 | 93 pass |
| Review round 1: all tests | #1686 | 2640 pass, 7 skipped |
| Review round 1: `typecheck`, `check:locales`, `check:licenses`, `build`, smoke | #1676 to #1678, #1680, #1681 | pass |
| Review round 1: the same four demos | #1682 to #1685 | pass |

| Review round 2: `test/temp-request.test.cjs` before the fix | #1688 | 3 of 25 fail |
| Review round 2: all tests | #1696 | 2642 pass, 7 skipped |
| Review round 2: `typecheck`, `check:locales`, `check:licenses`, `build`, smoke | #1692 to #1695, #1697 | pass |
| Review round 2: the same four demos | #1698 to #1701 | pass |

phone-18:

| Check | Run ID | Result |
|---|---|---|
| All tests and `typecheck` on the starting commit | #1881, #1882 | pass |
| `test/resume-placement.test.cjs` before and after | #1883, #1884 | fails, then 34 pass and 5 skipped (Windows) |
| `test/start-gate.test.cjs` and `claude-settings.test.cjs`, first run | #1888 | 2 of 29 fail: the word "hooks" in a skill's description counted as a hook, and a mistake in the test |
| The same with the tests around them | #1891 | 156 pass |
| All tests | #1893, #1898 | 2 fail on fakes without the new check, then 2735 pass, 7 skipped |
| `typecheck`, `check:locales`, `check:licenses`, `build`, smoke | #1899 to #1903 | pass |
| `tools/demo-held.cjs` (new): a rewritten card and a planted hook in the built app | #1895, #1896, #1904 | a mistake in the script, then pass |
| `demo-closing`, `-corner`, `-endings`, `-jobs`, `-jokes`, `-levels` | #1905 to #1910 | pass |
| `demo-runs`, `-sound`, `-souvenirs`, `-stopped`, `-stopped --refused` | #1912 to #1916 | pass |
| `demo-phone` | #1911, #1917 | cut off at 200 s, then pass with a longer limit |
| Claude Code 2.1.358 in trusted and untrusted folders, throwaway scripts | none | as described above |

| Review round 1: new tests before the fixes | #1918 | 12 fail |
| Review round 1: all tests | #1927 | 2744 pass, 7 skipped |
| Review round 1: `typecheck`, `check:locales`, `check:licenses`, `build`, `demo-held` | #1922 to #1926 | pass |
| Review round 1: smoke, `demo-levels`, `-jobs`, `-sound`, `-runs`, `-stopped` | #1928 to #1933 | pass |
| Review round 2: new tests before the fixes | #1934, #1937 | 4 fail, then 1 more for a submodule's own checkout |
| Review round 2: all tests | #1943 | 2747 pass, 7 skipped |
| Review round 2: `typecheck`, `check:locales`, `check:licenses`, `build`, smoke | #1939 to #1942, #1944 | pass |
| Review round 2: `demo-held`, `-levels`, `-jobs`, `-sound`, `-runs` | #1950, #1946 to #1949 | pass (#1945 was a mistyped command) |
| A command's `allowed-tools` with real Claude Code and a stand-in API, a throwaway script | none | its command left the sandbox unasked |

| phone-18 review round | Found | Fixed | Disputed |
|---|---|---|---|
| 2 | 3: `allowed-tools` hidden by a comment or a description, temps refused forever in a submodule or a bare repository's worktree, a yes that covered later changes when something couldn't be read | 3 | none |
| 1 | 9: `.mcp.json` above the checkout, ways to hide a hook from the scan, allow rules, a forged worktree, the engine not shown, an Allow for a card that changed, files changed during a start, a hook shown in part, names not made visible | 9, and `allowed-tools`, which had the same hole as the allow rules | none |

- The gate's tests were written after its code, unlike the resume tests. They weren't run against the old code, where #1665 had shown two of the routes open.
- `tools/live-approval.cjs` now sets its agents' lines and folders first. It wasn't run, as it costs money.
- Not tried: Windows, Linux, a real engine started from the card, and an upgrade of a real office.
- Budget: nothing spent.

| phone-17 review round | Found | Fixed | Disputed |
|---|---|---|---|
| 2 | 2: a wrapper's own `-m` was taken off as a model, so another file ran; a model after `npx -y <package> --` | 2 | none |
| 1 | 4: a wrapper could be made to run another package, names on the Windows command line, invisible characters in the question, a question that differed from the line run | 4 | none |

Codex's `resume <id>` on a wrapper was left as it was, and closed in phone-18.

Not tried for phone-17: Windows, Linux, and a real engine started on an approved flag.

| phone-16 review round | Found | Fixed | Disputed |
|---|---|---|---|
| 3 | none: clean | none | none |
| 2 | 3: an unreadable `.codex` stopped the app from opening, the message named the wrong folder, Crush's sign-ins weren't mentioned | 3 | none |
| 1 | 8: adoption, planted files, a move cut short, two tools with the old path, the hash of a link, the changelog, folder mode, the database after the daemons | 8 | none |

Not tried: an agent answering its own request from start to end (only that it could write the files), Windows, Linux since the review, and an upgrade of a real office.

For phone-14 and later: ask `HiveManager` for a path (`privateRoot()`, `privateAgentDir(id)`, `codexHome(id)`, `sockPath()`), and never build one from the hive's folder. A tool that opens an office on the person's own account sets `MD_PRIVATE_DIR`.

Budget: nothing spent.
