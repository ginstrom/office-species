# Office Species

**リストラ・ワン**

*株式会社イヌテックへようこそ。AIエージェントが働く、動物だらけのオフィスです。*

A desktop app that runs your AI coding agents as an office you can watch. The staff are animals, the boss is a bear, and somebody has taken the pig's stapler.

![Three animals taking work at once. Banners across the office say who they are, what they're doing, and what they think of it](docs/media/office-floor.png)

*Each animal is a real agent in its own terminal. Here a gibbon, a pig and a shark take on work, and none of them sounds pleased.*

It's a parody of a certain 1999 film about hating your job. Japanese comes first. Other languages are a folder you add, not a code change.

## Where this comes from

Office Species is inspired by [Munder Difflin](https://github.com/HarnessMD/munder-difflin), by Chaitanya Giri and its [contributors](https://github.com/HarnessMD/munder-difflin/blob/main/CONTRIBUTORS.md), and borrows a lot from it. We got the idea of running agents as an office you can watch from them. The harness underneath is their code: the terminals, the mailboxes, the task board and the safety checks. If you'd like the original, with a different office and a working app, go and use it.

We decided to clone it rather than contribute a theme because we want to follow our own vision: a different joke, a cast of animals, and an app written for Japanese readers first. That changes too much to ask another project to carry it. We'll keep merging their improvements, and where a fix of ours would help them too, we'd like to offer it back.

## Status

**[0.1.1](https://github.com/ginstrom/office-species/releases/tag/v0.1.1) is the latest release.** You can hire the animals, give the bear a job, and watch him hand it out. We've had a bear and two workers write and test a small tool with Claude Code, and again with Codex. The other engines are still there, but we haven't tested them.

What the animals do comes from real work. A banner means somebody took a task or finished one. The finale means the bear delivered your job, and a card then says who did what and where to find it. If you'd rather have a quiet office, turn off 「仕事の様子を演出する」 in the settings.

![The finale: a kangaroo, the bear and the pig pose over a banner that says the case is closed](docs/media/finale.png)

Finished jobs also fill the bear's ledger and a shelf of souvenirs in the break room. Click one and somebody explains.

![A page of ten stamps, a full shelf, and a kangaroo explaining that the trophy is for taking part, and that taking part was mandatory](docs/media/souvenirs.png)

**There's music, and everyone has a voice,** in Japanese and in English. The music has two tracks for ordinary work and one for a busy office. Tunes for an idle office, for overtime and for the Bobs are on the way.

**It's in Japanese or English,** from the first window to the quit dialog. It starts in Japanese. You can switch on the first setup screen, or at any time in the settings (設定 → 一般).

![Hiring: a gibbon, a pig, a shark, a colt, a kangaroo, a frog and a donkey to choose from](docs/media/hiring.png)

## From your phone

New in 0.1.0: see who's waiting and what's being done from your phone, and answer from there. It goes over your own network, and we host nothing. It's off until you turn it on. [The guide](docs/phone.md) says what it can do and how to set it up. It's been tried on one real Android phone, and on no real iPhone yet.

## Installing

Get the [latest release](https://github.com/ginstrom/office-species/releases/latest), or use one of the commands below. You also need a logged-in agent CLI, such as Claude Code or Codex.

**macOS** (Apple silicon and Intel), with [Homebrew](https://brew.sh):

```sh
brew install --cask ginstrom/tap/office-species
```

**Linux** (x64):

```sh
curl -fsSL https://raw.githubusercontent.com/ginstrom/office-species/main/scripts/install-linux.sh | bash
```

On Debian and Ubuntu, [the script](scripts/install-linux.sh) installs the `.deb`, and asks for your password. Elsewhere, it puts the AppImage in `~/.local/bin`. Run it again to update.

**From source,** you need Node 22 and the same agent CLI:

```sh
npm ci
npm run dev
```

It runs agents under your own logins. Claude Code and Codex agents can read files on their own, but they ask before they change anything, unless your own settings for those tools already allow it. That means a lot of asking, even for a small job. You can turn on auto mode in the settings, and then they don't ask at all.

| Platform | Status |
|---|---|
| macOS (Apple silicon and Intel) | Released |
| Linux (x64) | Released |
| Windows | To do |

## Where your files are

| | macOS | Linux |
|---|---|---|
| Settings, keys, history, paired phones | `~/Library/Application Support/office-species/data` | `~/.config/office-species/data` |
| Logs | `~/Library/Logs/office-species` | `~/.config/office-species/logs` |
| What the agents' engines run and trust | `~/.office-species` | `~/.office-species` |
| Your office: agents, memory, jobs | The folder you chose in setup | The same |

To back up, close the app and copy `data`, `~/.office-species` and your office folder. Saved keys and paired phones are encrypted with this computer's keychain, so they don't work on another one. The rest of `office-species` belongs to Chromium, and is made again if you delete it.

**From 0.1.1 or earlier,** these files were beside Chromium's, and 0.2.0 doesn't look for them there. To bring them over, close the app and move the ones you have into `data`, replacing what's there: `config.json`, `harness.db` and any `harness.db-wal` or `harness.db-shm`, `integration-secrets.json`, `secret-store.key`, `agent-launches.json`, `start-oks.json`, `levels.json`, the files whose names start with `slack-`, `trigger-history` or `worker-history`, and the folders `phone` and `knowledge`. If you'd rather start afresh, you can delete them. An extra floor has its own set, in `floors`.

## Documents

- [Your phone](docs/phone.md): set it up, what leaves the computer, and how to remove it
- [Design](docs/designs/office-species.md): the cast, the jokes, localization, and how this relates to upstream
- [Roadmap](docs/roadmap.md): what gets built, in what order, and how we know each step is done
- [Adding a language](docs/languages.md): a folder, some jokes, and voices if you like
- [Making a release](docs/releasing.md): the packages, and the tests that need a person
- [What comes from upstream](UPSTREAM.md): what we import, what we leave out, and how to sync

## License and credits

Our code is [MIT](LICENSE). What we borrow keeps its own copyright, and [LICENSE-UPSTREAM](LICENSE-UPSTREAM) has the notices in full:

- **Munder Difflin** (MIT, copyright Chaitanya Giri): the harness and most of the app.
- **[the-office](https://github.com/shahar061/the-office)** (ISC, copyright shahar061): parts of the office floor, which Munder Difflin ported from it.

The music isn't covered by MIT. [LICENSE-ASSETS](LICENSE-ASSETS) says what you can do with it. The sound effects are ours, and they are.

The art is ours. Munder Difflin's tilesets are by LimeZu, under a licence that doesn't let us pass them on, so they aren't here or in the history. [assets/LICENSES.json](assets/LICENSES.json) says where every asset came from.

Office Species is an unofficial parody. It isn't affiliated with or endorsed by the makers of *Office Space*, *The Office*, or Munder Difflin.
