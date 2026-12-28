# Office Species: design

## 1. Purpose and status

Munder Difflin runs a set of CLI agents (Claude Code, Codex and others) as a pixel-art office. Each agent is a real terminal process with a desk, a mailbox and a memory file. An orchestrator hands out the work.

Office Species takes its inspiration from Munder Difflin and borrows heavily from its code. It's a separate project because we want to follow our own vision, not because anything is wrong with the original.

Office Species keeps that harness and replaces the show. The joke is *Office Space*, the staff are animals, and the first language is Japanese.

**Status:** ready to plan milestones 0 and 1 of the [roadmap](../roadmap.md). The open questions in section 8 don't block either one.

## 2. Requirements and scope

| ID | Requirement | Accepted when |
|---|---|---|
| R1 | Works as an agent harness: hire, assign, message, watch, stop | A bear and two workers finish a small task using a real CLI on each supported OS |
| R2 | The theme riffs on *Office Space* | Each feature in the section 4 table has its joke in the app |
| R3 | The cast are animals that riff on the film's characters | Ten characters have a portrait, a walking sprite, a name and lines |
| R4 | Japanese is the default, and complete | A fresh install shows no unintended English, including native dialogs, menus and notifications |
| R5 | A new language needs no code change | Adding one locale folder makes the language appear in the picker, and CI reports what's missing |
| R6 | Runs natively on macOS and Linux | Packaged apps install and pass the R1 task on both |
| R7 | Windows stays possible | Upstream's Windows branches are kept, though we don't build or test them |
| R8 | Only ships assets we may redistribute | CI fails if a file under an asset folder has no licence entry |
| R9 | Never contacts upstream's services | A packaged app makes no request to upstream's repo, site or analytics |
| R10 | Says plainly what it borrowed and from whom | The README, the app's credits screen and the packaged licence files name Munder Difflin and the-office |
| R11 | Looks like a cute JRPG: pixel art with an anime feel | Every character and tile follows the style rules in section 5 |
| R12 | Has sound effects and background music, both easy to turn off | Every sound in section 5 plays in the app. Music and effects have separate volumes and mutes under a master volume, and one control mutes both |

**Not in scope:** the paid Munder Difflin features (upstream's hosted remote office, cloud office, teams), our own hosting, selectable themes, a landing page, and Windows builds. A paired phone on your own network is in scope, with nothing hosted: see [phone support](phone.md).

## 3. Current system

I inspected upstream at `979d1cfb` (23 December 2026, app version 0.6.1). It's Electron, React, Pixi.js, xterm.js and `node-pty`, about 128,000 lines of TypeScript. The source is MIT.

On an Apple silicon Mac, the typecheck and build pass. So does the test suite: 1,319 tests, of which 7 are skipped. Six tests failed on the first run because of how I had set up the test environment, and passed once that was fixed. I installed without the native rebuild and didn't launch the app, so launching it is still to be proven. I haven't run any of this on Linux.

### What we get for free

- **Localization is well under way.** Upstream uses i18next, with 11 languages. `ja.json` has all 1,995 of the English file's keys.
- **There's a theme seam.** `themeRegistry.ts` holds the map, seats, errands, palette and cast as data.
- **The boss can be renamed.** Locale strings say `{{godName}}`, not "Michael."
- **There's an IME guard.** `imeGuard.ts` stops the Enter that picks a kanji candidate from also sending the message.
- **Mac and Linux targets exist:** a universal Mac build, and an x64 AppImage.

### What gets in the way

| Finding | Consequence |
|---|---|
| The tilesets are LimeZu's *Modern Interiors*. Its licence says you can't "resell or distribute the asset to others" | We can't put them in this repo. We need our own tiles |
| Cast names, blurbs and break-room chatter are hardcoded English (`castRoster.ts`, `cafeteriaLines.ts`) | The jokes are the part that isn't localized |
| 46 of 137 `.tsx` files never call `useTranslation`. Main-process dialogs, menus and notifications contain literal English | R4 needs an audit. Some of the 46 have no text at all |
| The language is saved in the renderer's `localStorage` | The main process can't read it, so it can't translate its own dialogs |
| Font stacks list Chinese fonts ahead of any Japanese one | Where those fonts are installed, kanji can appear in their Chinese forms (直 and 骨 are the usual giveaways) |
| The pixel font is bundled as a Latin subset | Japanese headings fall back to a smooth system font |
| Speech bubbles cap text at 150 or 160 characters | That's tuned for English. The same count in Japanese takes up about twice the width |
| There are no sound effects or music. The only audio is the optional voice chat | Sound is all new work |
| Portraits are built from human parts: skin, hair, glasses | Animals need a different source of sprites |
| Settings content, the model list and update checks come from upstream's GitHub | These must be removed or repointed |
| Upstream's CI runs only on macOS | Ours runs only on Linux, and macOS is checked by hand |

Upstream also moves fast: at least 36 commits touched `src` in the past week. `main/index.ts` (8,573 lines) and `main/hive.ts` (5,742) are among the busiest files, so that's where our edits would hurt most.

## 4. Proposed behavior

### The premise

The user is the new owner of 株式会社イヌテック (Inutech), a software company of no clear purpose. 犬 plus Initech. The staff do real work and complain about it.

The film went straight to video in Japan, as 『リストラ・マン』, and few people there know it. So **every joke has to work for someone who has never seen it.** Fortunately, a boss who drops by late on Friday with a small favor needs no translation. Where the film has cover sheets, we also have ハンコ, 稟議 and 週報.

"TPS report" even improves. In Japan, TPS is the Toyota Production System, so a TPS報告書 sounds like something you'd really have to file.

### The cast

IDs are species, so they stay the same when names change. Names are written fresh for each language. The puns were chosen in Japanese, and an English pun doesn't have to match.

| ID | Riff on | Japanese | English | The joke |
|---|---|---|---|---|
| `bear` | Lumbergh | ランバーグマ | Bill Lumbear | ランバーグ + 熊. The orchestrator. Holds a mug, asks for one more thing |
| `gibbon` | Peter Gibbons | ギボン | Peter Gibbon | He was nearly one already. The default worker |
| `pig` | Milton | ミル豚 | Hamilton | 豚 is read *ton*. Red stapler, worst desk |
| `shark` | Samir | サメール | Sameru | サメ. Fierce, except with the printer |
| `colt` | Michael Bolton | コルトン | Michael Colton | Tired of being asked about his name |
| `bobcat-a`, `bobcat-b` | The Bobs | ボブとボブ | Bob and Bob | ボブキャット. Consultants. See below |
| `kangaroo` | Joanna | ジョーイナ | Joeyanna | Keeps the required badges in her pouch |
| `frog` | Tom Smykowski | トムガエル | Tom Croakowski | Jumps to conclusions |
| `donkey` | Lawrence | ロバレンス | Robarence | ロバ. Lives next door, heard everything |

Seven of the ten can be hired. The bear already runs the place, and the Bobs are not agents. They're the face of the spending and runaway checks, and they turn up when an agent is being audited.

One line we don't cross: Samir's joke is the shark, not his nationality or how hard his surname is to say.

### Where the jokes live

| Harness feature | In the office |
|---|---|
| Orchestrator assigns a task | The bear walks over to the desk |
| Agent's completion report | TPS報告書, with a cover sheet |
| "Ask me" approvals | 稟議. Approving stamps it with a ハンコ |
| Circuit breaker | The Bobs arrive with a clipboard |
| Agent idle for a long time | Desk moves toward the basement. The pig is already there |
| Engine or tool failure | The printer jams |
| Skills and tools | Badges on the kangaroo's sash |
| Cost ledger | Fractions of a yen, going somewhere |
| Monday schedule | 月曜日 notice on the wall |

**The bear's catchphrase** is his version of "...that would be great":

> 「……してもらえると、助かるんだよねえ」

It's a favor in form and an order in fact, which any Japanese office worker will recognize without having seen the film. He says it whenever he hands out work. In English it's simply "...that would be great."

The bubble can name the task: 「この報告書、今日中に出してもらえると、助かるんだよねえ」. The voice says only the ending, 「……助かるんだよねえ」, because task names can't be recorded in advance. That's funnier anyway: you see him stop at a desk, and all you hear is the part you were dreading.

Other sample lines, original to this project:

- Bear: 「あ、これ急ぎじゃないんだけどね。今日中で」
- Pig: 「席替え、ぼくだけ聞いてないです……」
- Bobs: 「この三時間のトークン、どなたの決裁ですか？」
- Frog: 「まだ読んでませんが、原因はわかりました」

### When the app stops joking

Anything that deletes, spends, grants access or reports an error is written plainly. The joke can stand beside the message, but it can't be the message. A person deciding whether to delete a folder shouldn't have to work out what the bear means.

If a joke is missing in some language, the character stays quiet. If a plain UI string is missing, its key appears and CI fails. A sentence in another language would look finished, and nobody would report it.

## 5. Technical design

### Relationship to upstream

Import a filtered snapshot and keep upstream's file layout.

- A branch called `upstream` holds only filtered upstream snapshots. Each sync adds one commit there, then merges into `main`. Git gets a common ancestor, so later syncs are ordinary three-way merges.
- `UPSTREAM.md` records the source commit and the filter. A script applies the filter, and the same script does every sync.
- The filter also renames the app. Done by hand on `main`, that would conflict every time upstream edited a line with its name in it.
- The filter leaves out `docs/`, `blog/`, `seo/`, `landing-remotion/`, `evidence/`, the tilesets, the map built on them, and logos that aren't needed.
- The filter must run **before the first commit**. A tileset deleted later is still in the history, and still being distributed.
- Upstream's MIT notice is kept in `LICENSE-UPSTREAM`, along with the ISC notice for `shahar061/the-office`. Upstream ported its map renderer, camera, pathfinding and character code from there. Both ship inside the packaged app.
- Comments in the source that credit other projects stay where they are.
- Fixes that aren't about our theme are offered back upstream.

A GitHub fork would be quicker to start, but it would carry the tilesets, over 500 MB of docs and blog, and all of their history. A rewrite would give us cleaner code and take away the thing that already works. The cost of my choice is that syncing is our job, so our changes go in new files wherever they can.

Internal names such as `window.cth` and the `md-` prefixes stay. Users don't see them, and renaming them would make every sync conflict.

### Theme and language

```text
src/
  locales/
    ja/
      locale.json      name, direction, fonts, bubble limits, status
      app.json         plain UI text
      flavor.json      names, blurbs, chatter, joke labels
    en/...
  renderer/src/theme/
    cast.ts            species IDs, colors, sprite references
    floor.ts           map, seats, errands (upstream's ThemeConfig shape)
assets/                sprites, tiles, fonts, LICENSES.json
```

**`app` and `flavor` are separate because they're different jobs.** `app` is translated and should match the source. `flavor` is written: the right Korean line may share nothing with the Japanese one except who says it. Flavor lines are lists, so each language can have as many as it likes:

```json
{
  "cast": { "pig": { "name": "ミル豚", "blurb": "総務部。席は地下。" } },
  "chatter": { "pig": { "coffee": ["席替え、ぼくだけ聞いてないです……"] } }
}
```

**`locale.json`** contains everything about a language that isn't a sentence:

```json
{
  "code": "ja",
  "label": "日本語",
  "dir": "ltr",
  "status": "supported",
  "english": "Japanese",
  "fonts": { "ui": ["Hiragino Sans", "Noto Sans CJK JP"], "pixel": ["DotGothic16"] },
  "bubble": { "columns": 120 }
}
```

Bubbles are measured in columns: a kanji takes two and a Latin letter one, so the limit is about the same width in any language.

Rules:

1. Vite discovers locale folders at build time. No list of languages exists anywhere in the code.
2. `supported` locales must have every `app` key and at least one line per character, or CI fails. `draft` locales get a report, and are offered in development builds only.
3. Placeholders such as `{{count}}` must match English in every locale.
4. English stays the source for `app` keys, because upstream adds them there. Japanese is the default the user sees.
5. The language is saved in the app's config file. The main process and the renderer both read it from there.
6. A generated `qps` pseudo-locale (`［Śàvé～～］`) makes hardcoded text visible.
7. Messages that main writes in English for upstream's own code to read stay as they are. The window translates them when it shows them (`src/shared/knownText.ts`).
8. No language falls back to another. A gap in a draft shows its key.
9. The prompts the app comes with, such as the response style and the compaction focus, are shown in the language in use and sent to agents in English until someone edits them (`src/renderer/src/i18n/defaults.ts`).
10. Upstream's other nine translations are imported as `draft`. No one has checked them against this theme, and they don't have the text we've moved out of the code. `node tools/check-locales.cjs --drafts` lists what's missing.

### What agents are told

The instructions that make the harness work (mailbox format, commands, task states) stay in English and stay identical in every language. They're a protocol, and upstream's tests cover them.

When you switch language, everything the app says follows at once. Text that's already there stays as it was:

- Agents keep the names they were hired with. A name is how you and the other agents refer to one, and it's in their notes.
- Messages, tasks, notes and the board stay in the language they were written in.
- A prompt you've edited is yours, so it isn't translated.
- Agents that are running write to you in the new language from their next message, without a restart. That's why the line below names English too: an agent whose conversation began in Japanese has to be told.

Two things are added per agent: a line asking it to write to the user in the chosen language, and an optional short persona. The persona is **off by default** and applies only to messages addressed to the user. A gibbon who hates his job is funny in a speech bubble and less so in a commit message.

### Art

**The look is a cute JRPG:** 8-bit pixels with an anime feel, closer to a cozy town than to an office park. The joke is better for it. The nicer the bear looks, the worse it is when he asks about Saturday.

The style is close to 漢字横丁, which already does this well. The rules:

- **Chibi proportions.** The head is more than half the height. Characters are 22×26.
- **Eyes carry the face.** They're large and dark, with a white highlight. Cheeks have a blush.
- **Warm colors.** Outlines are dark brown, never black. Cream stands in for white.
- **One detail per character** that survives at game size: the bear's suspenders and mug, the pig's stapler.
- **Round the corners** on furniture as well as on animals.
- **Emotion is shown the anime way,** with a sweat drop, a vein mark, sparkles or a small rain cloud over the head. These are symbols, so nobody has to translate them.

All of the pixel art, tiles as well as characters, is drawn with [sprite-tool](https://github.com/ginstrom/sprite-tool) as text files in `art/`. Agents can draw it, a diff shows what changed, and nobody else's licence is involved.

I tried this before committing to it. Everything below was drawn with sprite-tool. The room was laid out by upstream's own `TiledMapRenderer`, and the characters were placed on top by hand:

![Two bears and two pigs in a small test office with desks and a printer](../media/sprite-tool-test.png)

**What works now**

- Characters. The bear has standing and walking frames, front and back. Upstream reuses the front frames for walking sideways, so six drawings make a complete character. The pig has its three front frames so far.
- Tiles at 16×16, and furniture larger than one tile.
- The automatic outline, which keeps the characters looking like one cast.

**What sprite-tool couldn't do**

Upstream finds a tile by counting its position in an unpadded grid. sprite-tool sorted its sheets by height and name, so adding a tile moved the others. In the test, one new cabinet moved the carpet, printer and wall, which would have scrambled any map already drawn.

So sprite-tool got a new export type in 0.9.0, `tiled` ([ginstrom/sprite-tool#4](https://github.com/ginstrom/sprite-tool/issues/4)):

| It must | Because |
|---|---|
| Write an unpadded grid of fixed-size tiles, 16 columns by default, plus a Tiled `.tsj` tileset | That's what Tiled and the renderer read |
| Cut a larger sprite, such as a 32×32 desk, into tiles | A desk should be drawn in one piece |
| Keep each tile's number in a committed lock file. New tiles go at the end, and numbers of deleted tiles aren't reused | Maps refer to tiles by number |
| Write a list of tile names and numbers | Code can ask for the desk's screen by name. Upstream hardcodes the numbers |
| Fail when a sprite isn't a whole number of tiles | Otherwise it would be cut wrong without anyone noticing |

A throwaway version of the grid, slicing and numbering took about 20 lines and passed the test above, including a flipped tile. sprite-tool's design lists tilemap export as a non-goal. This doesn't change that, because it exports the tiles and not the map.

- The floor is a new map, drawn in [Tiled](https://www.mapeditor.org/) with these tiles. Upstream's map is 34×22 and uses 102 distinct tiles, so that's the rough size of the job. A 2×2 desk counts as four.
- A small loader supplies character frames through the existing `ThemeCast.getFrames` interface. Our characters are shorter and wider than upstream's 18×32, so the seated crop, the bubble position and the camera need adjusting.
- Portraits should be derived from the walking sprite where possible, so each animal is drawn once. I haven't tested that.
- When sprite-tool gets in the way, fix it there, release it, and pin the new version here. No workaround scripts in this repo.
- The avatar editor only draws humans. It's hidden until it can draw animals.
- Until the art is finished, rough sprite-tool tiles stand in. LimeZu tiles don't, even temporarily.

### Sound

The office should sound like a place in a JRPG. It's also a work app that people leave open all day, so it has to be pleasant for hours and quiet when asked.

**Music** follows what the office is doing:

| State | Music |
|---|---|
| Ordinary work | Light town theme, with two or more tracks in rotation |
| Many agents busy | The same mood, faster |
| Everyone idle | Break-room tune |
| Late at night | 残業: slow and a little sad |
| The Bobs are auditing | Suspicious bass line |

A state has to last a while before the music changes, or a busy afternoon would restart the song every minute. Tracks fade into each other.

**Effects** are short:

| Event | Sound |
|---|---|
| Task finished | Small victory jingle |
| Report filed | Paper, then a stamp |
| Approval needed | A two-note chime. The one sound that must be noticed |
| Approval given | ハンコ thump |
| Agent hired | "Joined the party" jingle |
| Engine or tool failure | Printer jam |
| Budget stop | The Bobs' sting |
| Buttons, tabs, messages | Soft clicks |
| A character speaks | A few notes in that character's own voice |

The notes work as they do in 漢字横丁. The bear is low and slow, and the pig mumbles. They're used for anything without a recorded line, so a new language has voices from the start.

The animals also talk out loud. See Chatter below.

**Rules**

- Music and effects have separate volumes and mutes. A master volume scales both, and one control in the main window mutes both: it and the master mute in the settings are the same switch. First-run setup asks about sound before playing any.
- Music pauses when the window is hidden. The approval chime and failure sound still play, unless muted.
- Everything stops while the microphone is in use.
- Sound never carries information alone. Whatever a cue says is also on screen.
- When many agents do the same thing at once, it plays once.

**Chatter**

The animals chat as they work, like a JRPG party on the road. They mutter at their desks, complain by the coffee machine, and go quiet when the bear walks up. Upstream already does this with text in the break room, including gossip when the boss is out of earshot. We add lines at the desk, and voices.

- **Every spoken line is written and recorded in advance.** Nothing is generated while the app runs, so chatter costs no tokens, works offline, and never reads out a user's work.
- Speech comes with its bubble. With the sound off, it's still a joke.
- One animal speaks at a time, with a gap between lines. Music dips under them. A setting picks how often: off, sometimes, often. *Sometimes* is the default.
- Lines rotate, and a line isn't repeated until the others have had a turn. The same joke four times a day is why people reach for the mute.
- The bear's catchphrase is the exception, since repeating it is the joke. It gets at least six recordings, from breezy to deeply disappointed, and it isn't spoken on every assignment. When he hands out several tasks at once, he says it once, at the last desk.
- **Chatter never sounds like a status report.** An animal may complain about its deadline. It may not say it's finished, or that something broke, unless that's true.
- Lines don't include agent names, file names or numbers, because those can't be recorded ahead of time.

Recordings belong to a language, beside its text:

```text
src/locales/ja/
  flavor.json        a line can have an id, and a reading if the engine needs one
  voice/             one Opus file per line, and a manifest
```

```json
{ "id": "pig.desk.03", "text": "今日中って、何時までですか……", "spoken": "きょうじゅうって、なんじまでですか" }
```

A language can ship with all, some or none of its lines recorded. CI fails if a line's text changes and its recording doesn't. That check, and the `spoken` field, both come from Yomi's narration.

**How it's made**

- Effects use the pipeline from [Yomi](https://github.com/ginstrom/yomi): each sound is a text recipe, and a tool renders it, matches its loudness, and packs the results. It already refuses any source that isn't CC0 or our own, which is the rule we need for R8.
- That tool is about 3,300 lines of Python inside Yomi, and it's named after the game. This would be its second user, so I'd move it to its own repo, as sprite-tool is. Copying it would leave two to maintain.
- Voices use Yomi's narration pipeline, in the same tool. A voice is designed from a written description, so no real person is cloned. That includes the film's actors: the bear's drawl should be his own, slow and pleasant, and not an impression.
- Yomi's narrator engine, Chatterbox Turbo, speaks only English, so Japanese needs another. Two are candidates: Qwen3-TTS (Apache 2.0), which Yomi already uses to design its voice, and the multilingual Chatterbox (MIT). Both list Japanese. The tool has English hardcoded in places and needs a language setting.
- Which one sounds right is decided by ear, by someone fluent. Pitch accent and misread kanji are the likely problems, and a test can't hear either.
- Recording needs an Apple silicon Mac. That's a developer's problem only, because the finished files ship with the app and play on both systems.
- Yomi's spoken lines average about 28 KB each. Ten characters with thirty lines each would be around 9 MB a language if ours ran as long, and chatter should be much shorter.
- Playback is new. Yomi's is written for Phaser, which we don't have. Ours is a small Web Audio player that reads the same files. For music, 漢字横丁's approach carries over: one player, told which scene it's in.
- Music is generated for this app with [Suno](https://suno.com), most likely on the Pro plan, as for 漢字横丁. Effects are rendered locally.

**The music isn't MIT.** The code can be MIT and still ship music under other terms, as upstream does with its art. MIT tells everyone who downloads the repo that they may sell what's in it, and we can only say that about things we have the right to pass on.

Suno's [terms](https://suno.com/terms) (effective 3 September 2026) and help pages, as read on 23 December 2026:

| | Free plan | Pro plan |
|---|---|---|
| Who owns the song | [Suno](https://help.suno.com/en/articles/2416769) | We do, as far as Suno is concerned. Suno doesn't promise that copyright exists in it |
| Use | Personal and non-commercial | Commercial, including [video games](https://help.suno.com/en/articles/9601665), for songs downloaded through Suno |
| After the plan ends | | The rights stay |
| Upgrading later | [Doesn't cover songs already made](https://help.suno.com/en/articles/2425729) by default | |

So:

- Every track is made **and** downloaded while on a paid plan. A free-plan draft isn't upgraded later. It's made again.
- `LICENSE-ASSETS` says the music is excluded from MIT and may be used as part of Office Species. A fork that wants to do more with it should bring its own.
- Each track's entry in `LICENSES.json` records the Suno link, the plan, and the dates it was made and downloaded. CI rejects a track without them.
- The app works with the music files missing, so a fork can remove them.

Suno's terms don't mention public repositories. I read them as allowing music that ships as part of an app, but that's a reading, not legal advice.

### Identity and network

Office Species gets its own app ID, name, URL scheme, data folder and default office folder, so it can be installed beside Munder Difflin without touching its data.

Removed: the PostHog client, the remote settings card, sponsor content, and links to upstream's paid plans. The model list ships with the app. Update checks look at this repo's releases.

Phone access ([design](phone.md)) is off until turned on, and then listens on one private address. With alerts on, the computer also sends to Apple's or Google's push service.

### Platforms

"Natively" is taken to mean a packaged desktop app, with no browser, container or VM. Electron does that. A Tauri or Swift version would mean rewriting the 46,000-line main process to gain a smaller download.

| | macOS | Linux |
|---|---|---|
| Package | Universal `.dmg` | x64 AppImage and `.deb` |
| CI | None. We don't have a Mac there | Typecheck, tests, build, and a launch under a virtual display |
| Check by hand | Everything CI does on Linux, Japanese input, permission prompts, sleep and wake | On Omarchy: the AppImage, Japanese input with fcitx5 on Wayland, sleep and wake, and saved keys with no keyring |

**Windows, to do:** keep upstream's `win32` branches and tests as imported, remove the Windows packaging targets, and open an issue listing what's needed to turn them back on.

## 6. Consequences

- **Security.** The app runs agents with the user's own logins, and can run them without asking first. We inherit that along with upstream's protections. Upstream starts with auto mode on. Ours starts with it off, and we pass each CLI its ask-first flags, because leaving the flags out isn't enough: Claude Code's own default is now a mode that approves most things itself.
- **Phone access.** A paired phone with the approval permission can let an agent run any command it asks for, as you. It's off by default, each permission is granted on the computer, and only a tap on "Allow once" is an allow. The risks and what's left of them are in [phone support, section 6](phone.md#6-consequences), and in [the guide](../phone.md#what-this-doesnt-protect-against).
- **Parody.** We don't use the film's title, logo, footage, or its actors' likenesses or voices. We don't copy its dialogue either, with one deliberate nod: the bear's "...that would be great," an ordinary phrase that the film made famous. The name *Office Species* is still an obvious pun on the title. I think that's reasonable for a free parody, but it's a judgment, not legal advice.

  I took the second look in December 2026. A web search found no product called Office Species. It didn't settle whether *Office Space* is registered as a trademark, and I didn't search the trademark registers. The US Supreme Court's 2023 decision in [Jack Daniel's v. VIP Products](https://www.dwt.com/insights/2023/06/scotus-jack-daniels-trademark-rogers-test) matters here: a parody used as a product's own name gets no special protection, only the ordinary test of whether people would be confused. I don't think anyone would take a free developer tool full of animals for the film, and the README says it's unofficial. So the name stays for now. Before charging for anything or putting it in an app store, search the registers and ask a lawyer. Renaming a repo is easy. Renaming a product with users isn't.
- **Upstream.** Upstream sells a paid edition. We don't use its name or branding for our product, and we credit it prominently (R10).
- **Going back.** Until the first release there are no users to migrate. After that, the office folder is plain files that remain readable without the app.

## 7. Verification

| Requirement | Check |
|---|---|
| R1 | Upstream's test suite on each push, plus the three-agent task by hand before a release |
| R2, R3 | Screenshot of each joke and character. A Japanese reader who hasn't seen the film reads the lines |
| R4 | Pseudo-locale walk through every screen, dialog, menu and notification. The same walk in Japanese and in English fails on text in the other language |
| R5 | A CI test adds a throwaway locale folder and expects it to be found and validated |
| R6 | Install the packaged app on a clean Mac and a clean Omarchy machine |
| R7 | Upstream's Windows logic tests keep passing on Linux in CI, and on a Mac by hand |
| R8 | `sprite build --check` confirms the exported art matches its sources. CI also compares asset folders with `LICENSES.json`, and rejects the known LimeZu files by hash |
| R9 | Search the build for upstream hosts, then record the packaged app's network requests from launch through one task. With phone alerts on, requests to Apple's and Google's push services are expected |
| R10 | Read the credits screen, and check that both notices are in the packaged app |
| R11 | Contact sheet of all art, checked against the style rules and at the size the app shows it |
| R12 | Trigger every cue. Then leave the app running through a working day with sound on, and see if anyone turns it off |

## 8. Open questions and assumptions

None of these block milestones 0 and 1.

| Question | Working answer | Needed by |
|---|---|---|
| Is *Office Species* the name? | Yes, for a free project. Two web searches found no product using it, but neither was a trademark search | Settled for M0. Again before charging for anything |
| What's the Japanese title? | 「リストラ・ワン」: the film's Japanese title, with a bark for the last word. The tagline is 「株式会社イヌテックへようこそ。」 The app is still called Office Species on disk and in menus | Settled |
| Which engines are supported at first? | Claude Code and Codex are tested. The rest stay available, marked untested | M1 |
| Are Mac builds signed? | Yes, with a Developer ID certificate, and notarized. See [releasing](../releasing.md#signing-the-mac-app) | Settled |
| Which engine speaks Japanese? | Qwen3-TTS or multilingual Chatterbox, after a listening test | M3, before recording |
| Which Suno plan? | Pro. The free plan's terms don't fit a repo that anyone may reuse commercially | M3, before the first track is made |
| Which Linux distribution do we test? | Omarchy (Arch, Hyprland on Wayland) by hand, with the AppImage. CI stays on Ubuntu, and installs and starts the `.deb` there | M5 |

**Assumptions:** upstream stays MIT, and its theme seam stays roughly where it is. If either changes, we stop syncing and carry on from the last good import.
