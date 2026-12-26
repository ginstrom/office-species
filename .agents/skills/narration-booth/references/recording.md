# Recording in the booth

Double-click `tools/booth/Record.command` in Finder to open the newest script. Leave its Terminal window open while recording. To pick a script, run `python3 .agents/skills/narration-booth/scripts/booth.py docs/devlogs/01-narration.md --open` from the project root. You need Python 3.9 or later and ffmpeg. Use one booth at a time.

1. Start with the first cue. Click **Record**, allow microphone access, wait for the timer and read the large text. The smaller text is an editing note. Press Space to stop. Takes stop automatically at 90 seconds.
2. Listen back before recording the rest. Leave a short pause before and after each line. Keep the same mic position between sessions.
3. Record again whenever you like. The first take is selected automatically. A retake is ready to audition when you stop. Click **Use take** to replace the selection. **Exclude** leaves every take on disk and removes the line from the cut.
4. Use the arrow keys to move between lines. Record in any order. Check the actual demo before narrating its result. Keep cue numbers stable after recording starts.
5. **Compose preview** joins the selected takes in script order. Drier is the default. It trims the edges, reduces room reflections, adjusts EQ and matches levels, leaving 0.15 seconds between trimmed clips. Light uses gentler processing. Raw keeps the original audio with 0.3 seconds between lines and 0.7 between chapters. Individual takes always play raw. Recompose after changing a selection.

Everything stays in `.preview/booth-<episode>/` under the project, ignored by Git. Keep this folder when cleaning the workspace: it has the only copy of your takes. The SRT uses script text and whole take boundaries, so check it against your delivery and the final video edit.

Stop with Control-C in Terminal once saving finishes. Reopening the booth restores saved takes and selections. To hand off the recording, say which cues are ready and where the screen recording is. There's no need to upload each file.

## Audio processing

Drier and Light need a few audio packages. On a fresh checkout, run this from the project root:

```sh
uv venv .preview/voice-env
uv pip install --python .preview/voice-env/bin/python numpy scipy pyloudnorm
```

The booth uses this environment automatically. Without it, only Raw is available.
