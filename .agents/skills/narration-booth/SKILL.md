---
name: narration-booth
description: Record and assemble voice-over for an Office Species devlog with the local narration booth. Use to write or fix a numbered narration script, open the booth for recording, check which cues are recorded, compose or compare the takes, or pick up finished recordings for a video edit. Not for the animals' generated voices (docs/voices.md).
---

# Narration booth

A local web page that shows a script one cue at a time and records the user's own voice. Every retake is kept. The booth joins the selected takes into one WAV with a draft SRT and an edit list.

Commands run from the repository root. Use the main checkout, not a temporary worktree: takes are saved under its ignored `.preview/` and would be deleted with the worktree.

## Protect the takes

`.preview/booth-<episode>/` holds the only copy of the user's recordings, and git doesn't have it. Never delete, rename or overwrite the takes or `choices.json`. Test with `--data <scratch folder>`. Composing replaces `preview.wav`, `preview.srt` and `edit.json`, so copy those elsewhere before building on them.

## Write the script

Save it as `docs/devlogs/<episode>-narration.md`, for example `02-narration.md`. The booth reads this format:

```markdown
## Chapter title

01. One or two sentences to read aloud.

*Optional note for the edit. It is shown smaller and isn't read.*
```

- Each cue is a single line under a `##` chapter, zero-padded and used once. Other text is ignored.
- Keep a cue to a thought or two. A take stops at 90 seconds.
- Takes are filed by cue number. Once recording starts, never renumber: a changed number attaches old audio to the wrong line. Add new cues with unused numbers. They play in script order.
- If the wording of a recorded cue changes, tell the user it needs a retake. The booth can't tell.

[Episode 01](../../../docs/devlogs/01-narration.md) is a full example. The narration is in Japanese, with notes in English.

## Open the booth

```sh
python3 .agents/skills/narration-booth/scripts/booth.py docs/devlogs/02-narration.md --open
```

Without a script it picks the last one by name. Run it as a background process that outlives the command, and give the user the URL it prints. Run one booth per episode at a time. If the sandbox blocks the port or the browser, ask the user to double-click `tools/booth/Record.command`, which opens the newest script.

The user does the recording, in their own browser, because it needs their microphone and their voice. Don't record for them or choose between takes unless they ask. Point them to [the recording guide](references/recording.md) for the controls and for setting up audio processing.

Leave the booth running until the user says they're done, then stop it.

## Pick up the recording

```sh
python3 .agents/skills/narration-booth/scripts/booth.py docs/devlogs/02-narration.md --status
```

This lists unrecorded and excluded cues without starting a server. In the data folder:

- `<cue>-<timestamp>.wav`: raw takes, 48 kHz mono
- `choices.json`: the selected take for each cue
- `preview.wav`, `preview.srt`, `edit.json`: the last composed cut. They can be older than `choices.json`; if so, recompose.

The user composes with **Compose preview**. With the booth running on port 8765 you can do it too, using `Drier`, `Light` or `Raw`:

```sh
curl -fsS -X POST -H 'X-Booth: 1' -d '' http://127.0.0.1:8765/compose/Drier
```

The SRT contains the script, not what was said. Check it against the audio before it becomes captions.

To help the user choose a processing mode, build a page that switches between versions mid-sentence, then serve its folder:

```sh
.preview/voice-env/bin/python .agents/skills/narration-booth/scripts/compare.py .preview/booth-02
python3 -m http.server 8766 --bind 127.0.0.1 --directory .preview/booth-02/comparison
```
