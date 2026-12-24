# Adding a language

A language is a folder in `src/locales`. The app finds it by itself, so there's no code to change.

## 1. Make the folder

Name it with the language code, such as `nl` or `pt-BR`, and add `locale.json`:

```json
{ "code": "nl", "label": "Nederlands", "english": "Dutch", "dir": "ltr", "status": "draft" }
```

`label` is what the picker shows. `english` goes in the line that asks agents to write to the user in it. A `draft` is offered only when you run the app from source.

If our fonts lack its letters, add `fonts` with the names of fonts people already have. To ship one, put it in a `fonts` folder with its license, and list it under `bundledFonts`. `ja/locale.json` does both. Any font you ship needs an entry in `assets/LICENSES.json`.

## 2. Translate the interface

Copy `en/app.json` and translate the values. Leave the keys, the `{{names}}` and the `<tags>` as they are. Nine languages already have a draft from Munder Difflin, and nobody has checked those against this app.

```sh
npm run check:locales                       # fails on anything that would look broken
node tools/check-locales.cjs --drafts       # lists what a draft still lacks
```

A missing sentence shows its key. It never falls back to English.

## 3. Write the jokes

`flavor.json` has the names, what everyone mutters, and the office's paperwork. **Don't translate it.** The Japanese and English files have different jokes, because the same one is rarely funny twice. Keep who they are: the pig is always wronged, and the shark is always polite.

- `cast` has a name and a few words about each animal, and the two consultants.
- `chatter` is by animal, then by place: `desk`, `coffee`, `table`, `basement`, `jam` (the copier), `souvenir`, and `any`. `all` is for lines anyone might say.
- `work` is what they say as they take and finish work.
- The consultants speak in pairs. Their first `audit` lines go together, then their second, and so on.

A line that sounds like a real report ("tests pass") doesn't belong here. Someone will believe it.

Once `app.json` is complete, run it in your language. Then have somebody else read the lines. If they have to ask, it isn't finished.

```sh
npm run build
node tools/walk-locale.cjs nl               # a picture of every screen
node tools/demo-cast.cjs nl                 # everyone, at work
node tools/demo-jokes.cjs nl
```

When nothing is missing and someone fluent has read it all, change `status` to `supported`, and releases will offer it.

## 4. Give it voices, if you like

Until then, the animals make noises, which works in any language. To record them, you need an Apple silicon Mac:

1. Describe each voice in words, as `audio/casting.en.toml` does, and make three of each. Don't describe a real person, and don't use a recording of one.
2. Have someone fluent choose. Do this before recording everything, because it's the part you can't check yourself.
3. Put the chosen clips in `audio/sources/voices`, with entries in `assets/LICENSES.json`. Add a table for each to `audio/voices.toml`, named for the language and the animal: `nl_pig`.
4. Give each line an `id`, run `npm run voice nl`, and listen to every one. [voices.md](voices.md) has the details.
