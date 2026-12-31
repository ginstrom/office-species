# Roadmap

Milestones are in dependency order. There are no dates, because the art and sound are the biggest jobs. We know the tool works, but not how long 102 good tiles will take.

Requirement numbers refer to the [design](designs/office-species.md).

## M0: Import, and go public

Get upstream into the repo without anything we can't distribute, settle what cloning it leaves us to clean up, and open the repo.

- [x] Write the filter and sync script
- [x] Commit the filtered snapshot to the `upstream` branch and merge it to `main`
- [x] Add `UPSTREAM.md`, `LICENSE-UPSTREAM` with both the MIT and ISC notices (R10), and the asset licence check (R8)
- [x] Add a `tiled` export to sprite-tool and release it: [sprite-tool#4](https://github.com/ginstrom/sprite-tool/issues/4)
- [x] Draw rough tiles and a placeholder map. The bear, pig and furniture in `art/` are a start, and set the style
- [x] Pin that sprite-tool release (0.9.1), commit the exported art, and run `sprite build --check` in CI
- [x] Run typecheck, tests and build in CI on Linux
- [x] New app ID, name, URL scheme, data folder and default office folder
- [x] Remove upstream's branding, analytics, remote settings content and paid-plan links (R9)
- [x] Take a second look at the name and the parody question
- [x] Make the repo public

**Before going public:** no LimeZu file is anywhere in the git history on any branch, both licence notices are in place, nothing presents itself as Munder Difflin, and a secrets scan of the history is clean.

**Done when:** CI is green, the app launches with placeholder tiles, and the repo is public.

## M1: Make it ours

- [x] Start new installs in ask-first mode
- [x] Replace the cast roster with species IDs. The bear is the orchestrator
- [x] Hide the avatar editor
- [x] Run the three-agent task with Claude Code, then with Codex (R1)

**Done when:** it runs beside Munder Difflin without sharing any data, and makes no request to an upstream service.

## M2: Language machinery, and Japanese

This comes before the jokes, so they're written once, in the right place.

- [x] Locale folders, discovery, and separate `app` and `flavor` files (R5)
- [x] Save the language in config, and read it from the main process
- [x] Pseudo-locale and CI checks
- [x] Move hardcoded text out of components, dialogs, menus and notifications (R4)
- [x] Japanese fonts, bubble sizes and line breaks
- [x] Test Japanese input on Linux (Ubuntu 24.04, X11) with fcitx5 and ibus
- [x] Test Japanese input by hand on macOS
- [x] Test Japanese input by hand on Linux under Wayland, on Omarchy with fcitx5
- [x] Read all of the imported Japanese and fix what sounds translated

**Done when:** a pseudo-locale walk finds no hardcoded text, and a fresh install is in Japanese from the first window to the quit dialog.

## M3: The office

Start with one finished corner: the bear, the pig, two desks and the printer. If that isn't funny, the other eight characters won't save it.

- [x] Confirm the Suno Pro plan, reread its terms, and add `LICENSE-ASSETS` for the music
- [x] Move Yomi's sound and narration tool to its own repo, [sound-tool](https://github.com/ginstrom/sound-tool), and have both projects use it (R12)
- [x] Give it a language setting, and hold a Japanese listening test: the bear and the pig, two engines, five lines each. One of the bear's is 「……助かるんだよねえ」, and the engine that can't make it sound like an order loses
- [x] Sound player: volumes, mutes, pause rules, and music that follows the office
- [x] Give each job a history ([#4](https://github.com/ginstrom/office-species/issues/4))
- [x] Act out real work ([#5](https://github.com/ginstrom/office-species/issues/5)). Everyone has their own pictures, lines and voice for it
- [x] One corner, complete with art, lines, animation, spoken lines, one music track and its sound effects
- [x] Show it to a Japanese reader who hasn't seen the film. They gave it 5 out of 5, laughed at 15 of the 24 lines, and understood all of them. The stapler and cake jokes had been explained to them first, so those three laughs prove nothing
- [x] Tiles for the whole floor, drawn in sprite-tool, and the map, drawn in Tiled
- [x] The remaining eight characters (R3), each with a designed voice
- [x] Desk and break-room chatter, recorded in Japanese
- [x] 稟議 and ハンコ, TPS報告書, the Bobs, the printer, and the basement (R2)
- [x] Put the first three music tracks in the app: two for ordinary work, one for a busy office
- [x] Every sound effect in the design (R12)
- [x] Work beside it for a day with the sound on (R12). The steps are in [releasing.md](releasing.md)
- [x] The big finish when the bear delivers a job ([#6](https://github.com/ginstrom/office-species/issues/6)): a victory sequence you can skip, a results card, and endings just as clear for failed, canceled and blocked jobs
- [x] Stamps in the ledger and a souvenir shelf ([#7](https://github.com/ginstrom/office-species/issues/7)). Someone new has tried it
- [x] Settle the Japanese title: 「リストラ・ワン」

**Done when:** no placeholder art is left and every joke in the design has a screenshot, and you can work beside it for a day with the sound on.

## M4: Prove the machinery with English

- [x] Write the English `flavor` file for the cast we have
- [x] Record the English chatter, with voices that suit the English lines
- [x] Check every English `app` string against the new theme
- [x] Mark English `supported`, so a release offers it
- [x] Write a short [guide to adding a language](languages.md)

The text was brought forward, so that a release offers English and Japanese. The voices touched no code.

**Done when:** English has its voices, and adding them touched no code. If it did, fix the machinery first.

## M5: First release, 0.0.1

- [x] Universal `.dmg`, AppImage and `.deb`
- [x] Decide on Mac signing: yes
- [x] Get the certificate, and sign and notarize the Mac app
- [x] Clean-machine installs on a Mac and on Omarchy (R6). The steps are in [releasing.md](releasing.md)
- [x] Credits screen that names Munder Difflin and the-office first (R10), and README screenshots
- [x] Sync with upstream once more. On 25 December 2026 there was nothing new for us

**Done when:** someone else can install it and finish the three-agent task without help.

## M6: Cost and context, 0.1.0

The aim is that agents stop paying to read the same logs, poll for results and use a costly model for simple work ([design](designs/cost-and-context.md)). How far that holds is in the two results: the [replay with and without `md-run`](implementation-plans/cost-and-context/results-replay.md), which showed no saving, and the [comparison of levels](implementation-plans/cost-and-context/results-levels.md), where `routine` was cheaper on two small jobs.

- [x] `md-run`: keep a test run's log, hand back a short receipt, and wake the agent once when a long run ends ([#13](https://github.com/ginstrom/office-species/issues/13))
- [x] Levels for temps: a cheaper model for routine work, one step up when stuck, and a question above what's allowed ([#14](https://github.com/ginstrom/office-species/issues/14))
- [x] Try both on a Mac with real engines
- [ ] Try both on Linux with signed-in engines. The steps are in [releasing.md](releasing.md)

## M7: Your phone, 0.1.0

See what the office is doing from a phone, and answer from there, over your own network with nothing hosted ([design](designs/phone.md), [guide](phone.md)).

- [x] Pair a phone, see who's waiting and the jobs, and get alerts ([#15](https://github.com/ginstrom/office-species/issues/15))
- [x] Give instructions and answer approvals ([#16](https://github.com/ginstrom/office-species/issues/16))
- [x] Try both on an iPhone simulator and an Android emulator
- [ ] Try them on a real iPhone and a real Android phone over NetBird. The steps are in [the list](implementation-plans/phone/real-phones.md)
- [ ] Approve from a phone with real engines. The steps are in [releasing.md](releasing.md)

## M8: Launch, 0.2.0 and 0.2.1

From the home page to a working office and a connected phone, without reading a guide ([scope and order](features/launch-0.2.0.md)).

- [ ] Try the phone setup and its test alert on a real iPhone, once the setup is built
- [ ] Keep our data in a folder of its own ([#54](https://github.com/ginstrom/office-species/issues/54))
- [ ] A phone button and a guided setup, with NetBird ([#84](https://github.com/ginstrom/office-species/issues/84), [design](designs/phone-setup.md))
- [ ] Several providers at once ([#78](https://github.com/ginstrom/office-species/issues/78)), and an express setup ([#79](https://github.com/ginstrom/office-species/issues/79))
- [ ] Skills and the graph in Settings ([#83](https://github.com/ginstrom/office-species/issues/83)), and a simple panel ([#82](https://github.com/ginstrom/office-species/issues/82))
- [ ] Clear update checks ([#80](https://github.com/ginstrom/office-species/issues/80)), and upgrades in place ([#81](https://github.com/ginstrom/office-species/issues/81))
- [ ] Gaps between the office tracks ([#60](https://github.com/ginstrom/office-species/issues/60))
- [ ] Release 0.2.0 without announcing it, and have someone new try it with a real iPhone and a real Android phone
- [ ] Release 0.2.1 with the fixes, installed from inside 0.2.0
- [ ] Update the home page and announce it

**Done when:** someone new has gone from the download to a paired phone without help, and 0.2.0 has upgraded itself to 0.2.1.

## Later

- [ ] Download the last three music tracks after Suno renews on 10 January 2027. All six are made: see [music](music.md)
- [ ] **Windows.** Turn the build targets back on, add CI, and test ConPTY, installer and Japanese input
- [ ] More languages, starting from upstream's nine drafts
- [ ] An avatar editor that draws animals
- [ ] ARM Linux builds

## Upkeep

CI has only Linux, and it isn't getting a Mac. Run the same checks on a Mac before merging a milestone and before a release: `npm run typecheck`, `npm run check:locales`, `npm run check:voices`, `npm run build`, `npm run test:focused`, `node tools/smoke.cjs`, `node tools/walk-locale.cjs` alone and with `ja` and `en`, `node tools/demo-jobs.cjs`, `node tools/demo-sound.cjs`, `node tools/demo-corner.cjs`, `node tools/demo-cast.cjs`, `node tools/demo-jokes.cjs`, `node tools/demo-endings.cjs`, `node tools/demo-souvenirs.cjs`, `node tools/demo-closing.cjs`, `node tools/demo-crashed.cjs`, `node tools/demo-stopped.cjs` alone and with `--refused`, `node tools/demo-phone.cjs`, `node tools/demo-runs.cjs`, and `node tools/demo-levels.cjs`.

Fix sprite-tool's rough edges in sprite-tool, not here. Each fix is a tagged release, and this repo moves its pin.

Sync with upstream at the end of each milestone, or sooner for a security fix. If a sync conflicts in the same file twice, move our change out of that file.
