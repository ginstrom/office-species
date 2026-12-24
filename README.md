# Office Species

*株式会社イヌテック：AIエージェントが働く、動物だらけのオフィス。*

A desktop app that runs your AI coding agents as an office you can watch. The staff are animals, the boss is a bear, and somebody has taken the pig's stapler.

![The office floor: a bear in the corner office, animals at their desks, and a few more in the break room](docs/media/office-floor.png)

*Each animal is a real agent in its own terminal. The art is a first draft. The look we're after is a cute JRPG, with music and sound effects to match.*

It's a parody of a certain 1999 film about hating your job. Japanese comes first. Other languages are a folder you add, not a code change.

## Where this comes from

Office Species is inspired by [Munder Difflin](https://github.com/HarnessMD/munder-difflin), by Chaitanya Giri and its [contributors](https://github.com/HarnessMD/munder-difflin/blob/main/CONTRIBUTORS.md), and borrows a lot from it. We got the idea of running agents as an office you can watch from them. The harness underneath is their code: the terminals, the mailboxes, the task board and the safety checks. If you'd like the original, with a different office and a working app, go and use it.

We decided to clone it rather than contribute a theme because we want to follow our own vision: a different joke, a cast of animals, and an app written for Japanese readers first. That changes too much to ask another project to carry it. We'll keep merging their improvements, and where a fix of ours would help them too, we'd like to offer it back.

## Status

**It works, but the jokes haven't arrived yet.** You can hire the animals, give the bear a job, and watch him hand it out. We've had a bear and two workers write and test a small tool with Claude Code, and again with Codex. The other engines are still there, but we haven't tested them.

**It's in Japanese,** from the first window to the quit dialog. When you run it from source you can switch to English on the first setup screen, or at any time in the settings (設定 → 一般). We haven't been through the English yet, so a release won't offer it until we have.

![Hiring: a gibbon, a pig, a shark, a colt, a kangaroo, a frog and a donkey to choose from](docs/media/hiring.png)

There's no release. To run it from source, you need Node 22 and a logged-in agent CLI, such as Claude Code:

```sh
npm ci
npm run dev
```

It runs agents under your own logins. Claude Code and Codex agents can read files on their own, but they ask before they change anything, unless your own settings for those tools already allow it. That means a lot of asking, even for a small job. You can turn on auto mode in the settings, and then they don't ask at all.

| Platform | Plan |
|---|---|
| macOS (Apple silicon and Intel) | First release |
| Linux (x64) | First release |
| Windows | To do |

## Documents

- [Design](docs/designs/office-species.md): the cast, the jokes, localization, and how this relates to upstream
- [Roadmap](docs/roadmap.md): what gets built, in what order, and how we know each step is done
- [What comes from upstream](UPSTREAM.md): what we import, what we leave out, and how to sync

## License and credits

Our code is [MIT](LICENSE). What we borrow keeps its own copyright, and [LICENSE-UPSTREAM](LICENSE-UPSTREAM) has the notices in full:

- **Munder Difflin** (MIT, copyright Chaitanya Giri): the harness and most of the app.
- **[the-office](https://github.com/shahar061/the-office)** (ISC, copyright shahar061): parts of the office floor, which Munder Difflin ported from it.

The music, once there is some, won't be covered by MIT. It will have its own notice.

The art is ours. Munder Difflin's tilesets are by LimeZu, under a licence that doesn't let us pass them on, so they aren't here or in the history. [assets/LICENSES.json](assets/LICENSES.json) says where every asset came from.

Office Species is an unofficial parody. It isn't affiliated with or endorsed by the makers of *Office Space*, *The Office*, or Munder Difflin.
