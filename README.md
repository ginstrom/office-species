# Office Species

*株式会社イヌテック：AIエージェントが働く、動物だらけのオフィス。*

A desktop app that runs your AI coding agents as an office you can watch. The staff are animals, the boss is a bear, and somebody has taken the pig's stapler.

![A test office in the project's art style, with a bear and a pig among the desks](docs/media/sprite-tool-test.png)

*An early art test, not a screenshot. The look we're after is a cute JRPG, with music and sound effects to match.*

It's a parody of a certain 1999 film about hating your job. Japanese comes first. Other languages are meant to be a folder you add, not a code change.

## Where this comes from

Office Species is inspired by [Munder Difflin](https://github.com/HarnessMD/munder-difflin), by Chaitanya Giri and its [contributors](https://github.com/HarnessMD/munder-difflin/blob/main/CONTRIBUTORS.md), and borrows a lot from it. We got the idea of running agents as an office you can watch from them. The harness underneath will be their code: the terminals, the mailboxes, the task board and the safety checks. If you'd like the original, with a different office and a working app, go and use it.

We decided to clone it rather than contribute a theme because we want to follow our own vision: a different joke, a cast of animals, and an app written for Japanese readers first. That changes too much to ask another project to carry it. We'll keep merging their improvements, and where a fix of ours would help them too, we'd like to offer it back.

## Status

**Design only.** There's nothing to run yet.

| Platform | Plan |
|---|---|
| macOS (Apple silicon and Intel) | First release |
| Linux (x64) | First release |
| Windows | To do |

## Documents

- [Design](docs/designs/office-species.md): the cast, the jokes, localization, and how this relates to upstream
- [Roadmap](docs/roadmap.md): what gets built, in what order, and how we know each step is done

## License and credits

Our code is [MIT](LICENSE). What we borrow keeps its own copyright and license notice:

- **Munder Difflin** (MIT, copyright Chaitanya Giri): the harness and most of the app.
- **[the-office](https://github.com/shahar061/the-office)** (ISC, copyright shahar061): parts of the office floor, which Munder Difflin ported from it.

The music, once there is some, won't be covered by MIT. It will have its own notice.

None of the borrowed code is here yet. It arrives with the first import, and the notices arrive with it.

Office Species is an unofficial parody. It isn't affiliated with or endorsed by the makers of *Office Space*, *The Office*, or Munder Difflin.
