# Giving a line a voice

A line in `src/locales/<code>/flavor.json` is either plain text or an entry with an `id`. One with an `id` can be recorded:

```json
{ "id": "pig.desk.1", "text": "今日中って、何時までですか……", "spoken": "きょうじゅうって、なんじまでですか……" }
```

- `text` goes on screen, and `spoken` is what the engine gets. For Japanese, write `spoken` in kana, because the engine guesses at kanji. It can be just the part that's said aloud, as with the bear's 「……助かるんだよねえ」.
- `emotion` is one of sound-tool's (`neutral`, `warm`, `sad`, `grave` and so on), with an `intensity` from 0 to 1.
- `takes` records the line several times. The bear's catchphrase has six.
- `seed` is another throw of the dice, for when the engine swallows a word.

Then, on an Apple silicon Mac:

```sh
npm run voice ja       # records whatever has changed
npm run check:voices   # fails if a line changed and its recording didn't
```

Voices are in `audio/voices.toml`, named for the language and the animal: `ja_pig`. If a language has no voice for an animal, it makes a few noises of its own instead (`audio/sfx/office/say.pig.toml`), so a new language isn't silent.

Listen to every new recording. Lines that begin with a soft consonant are the ones to watch: the first take of 「ハンコ」 sounded like 「アンコ」. Questions without a か tend to come out flat, so I'd add the か.
