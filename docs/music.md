# Music to make

Six tracks, made in Suno by hand. Only `work-1` is needed for the finished corner. The app runs without any of them, so they can arrive in any order.

## Where they are

Six tracks for the states in [section 5 of the design](designs/office-species.md), made with Suno on the Pro plan. All six are made and chosen. Three are in the app, and three are waiting for the plan to renew. Until those arrive, the office plays the `work` tracks in their place.

| Track | Plays when | Length | Made | Downloaded | Suno link |
|---|---|---|---|---|---|
| work-1 | Ordinary work | 2:45 | 2026-12-25 | 2026-12-25 | [bf001f80](https://suno.com/song/bf001f80-3fc9-4468-971c-1707815a4ee3) |
| work-2 | Ordinary work, taking turns with work-1 | 2:34 | 2026-12-25 | 2026-12-25 | [c181fde2](https://suno.com/song/c181fde2-8fc5-4c3b-b0ab-de7062efb65b) |
| busy-1 | Four or more agents working | 2:20 | 2026-12-25 | 2026-12-25 | [32ab15f2](https://suno.com/song/32ab15f2-cc5f-4d4a-9cd3-40e53eda7433) |
| idle-1 | Nobody working | 2:28 | 2026-12-25 | **Not yet** | [a3a512b2](https://suno.com/song/a3a512b2-36b8-4015-b890-8f9aa1a8fcae) |
| overtime-1 | Work after 10 at night | 2:31 | 2026-12-25 | **Not yet** | [1628ef47](https://suno.com/song/1628ef47-2e27-42df-a27d-72750feb4bf4) |
| audit-1 | The Bobs are looking into someone | 1:59 | 2026-12-25 | **Not yet** | [466a24a3](https://suno.com/song/466a24a3-d24e-4381-ad07-97d7a77c888a) |

Dates are Japan time. The account was on Pro for every one of them.

`work-2` didn't come from the prompt below as written. Both versions from that prompt missed the guitar and flute, so this one put them first, asked for G major, and steered away from electric guitar, lead and plucked synths, electronic drums and chiptune. Suno's listening tool still heard no flute in it.

### Waiting for the renewal

The month's download credits ran out after busy-1. The plan renews on **10 January 2027, about 08:30 Japan time** (9 January, 23:32 UTC). The credits should reset then, but that isn't confirmed.

- [ ] Check that the account is still on Pro and has at least three download credits
- [ ] Download idle-1, overtime-1 and audit-1 as WAV, and fill in their dates above
- [ ] Convert those three, and add their entries to `assets/LICENSES.json`

**Stay on Pro until all three are downloaded.** Each track has to be made and downloaded on a paid plan.

### Originals

The WAVs are kept as downloaded, outside the repo, in `~/Music/office-species-originals/` on Ryan's Mac. Convert copies, and leave these alone:

```sh
ffmpeg -i ~/Music/office-species-originals/work-1.wav -c:a libopus -b:a 96k assets/music/work-1.opus
```

That keeps Suno's note in the metadata, and changes neither the length nor the loudness. All three so far measure about -15.4 LUFS. A new one that's far off will stand out when the mood changes.

| File | SHA-256 |
|---|---|
| work-1.wav | `c2ed79c6ef9c7c8415a17ea3dbd338ea7d5b650defc17afc86fa61321b612126` |
| work-2.wav | `2794e37de514a3bf4c06933969c11e6f222451adeff1b097aad0fcd1e5556291` |
| busy-1.wav | `6df1831129ebf24c05dd31daf19d14170d150e3a5bde7b4bc8ce0673fae515e2` |

## For every track

- Turn **Instrumental** on, and paste the prompt into the style box.
- Make it **and** download it while on the Pro plan. A track from a free plan has to be made again, not upgraded.
- Download the WAV if it's offered, or else the MP3. Pro has a monthly download limit, so listen in Suno first and download only the one you pick.
- Don't trim it, convert it or clean out its metadata. That happens here, and Suno's terms say to leave the metadata in.
- When a track ends, the player goes to the next one in the same mood, or plays the same one again after a short fade. It doesn't need to loop perfectly. It does need a quiet start and a quiet end. Turn down a version that opens with a crash or stops dead.
- People will hear these for hours under their own work. If a melody makes you look up, it's too busy.

## The tracks

| File | When it plays | Length | Listen for |
|---|---|---|---|
| `work-1` | Ordinary work | 2:30–3:30 | The one people hear most. It has to survive the tenth time |
| `work-2` | Ordinary work, in turn with `work-1` | 2:30–3:30 | The same office on another morning: a different key and lead instrument, about the same loudness |
| `busy-1` | Four or more agents working | 2:00–3:00 | The mood of `work-1`, but late for a meeting. Busy, not tense |
| `idle-1` | Nobody working | 2:00–3:00 | The coffee machine. Sparse enough to forget |
| `overtime-1` | Work after 10 at night | 2:30–3:30 | 残業: slow and a little sad, and never spooky |
| `audit-1` | The Bobs are looking into someone | 1:30–2:30 | Two consultants with a clipboard. The bass does the work |

### work-1

> Cozy JRPG town theme for a small office in the morning, instrumental. Light pizzicato strings, marimba, soft clarinet lead, upright bass, brushed snare, a little 16-bit synth. Major key, 104 BPM, gentle swing. Simple hummable melody that leaves plenty of space, steady dynamics, no big build. Soft intro, soft ending.

### work-2

> Cozy JRPG town theme for a small office in the afternoon, instrumental. Nylon guitar and flute lead, glockenspiel accents, warm electric piano, upright bass, light shaker, a little 16-bit synth. Major key, 98 BPM, relaxed. Unhurried melody with long rests, steady dynamics, no big build. Soft intro, soft ending.

### busy-1

> Bustling JRPG market town theme for a hectic office, instrumental. Quick pizzicato strings, marimba runs, clarinet and bassoon trading short phrases, walking upright bass, brushed drums, a little 16-bit synth. Major key, 138 BPM, bouncy and comic, cheerful and never tense. Steady dynamics, no big build. Soft intro, soft ending.

### idle-1

> Sleepy break room music for a cozy JRPG, instrumental. Soft electric piano, vibraphone, slow upright bass, brushed hi-hat, faint tape warmth. Major seventh chords, 76 BPM, bossa nova feel. Very sparse, almost no melody, quiet throughout. Soft intro, soft ending.

### overtime-1

> Late night theme for a cozy JRPG, one desk lamp still on in an empty office, instrumental. Solo felt piano, distant muted trumpet, soft strings, slow upright bass. Minor key with a warm turn to major, 66 BPM. Lonely, tired and kind, never scary. Quiet throughout, no big build. Soft intro, soft ending.

### audit-1

> Sneaky comic theme for a cozy JRPG, two polite consultants inspecting an office, instrumental. Prominent plucked upright bass line, finger snaps, bass clarinet, muted trombone, ticking woodblock. Minor key, 92 BPM, dry and spacious. Suspicious and funny, never dangerous. Steady dynamics. Soft intro, soft ending.

The victory fanfare isn't here. It's short and has to land on a stamp, so it's a recipe in `audio/`, like the other effects.

## What to send for each

The file, and these four things. CI turns down a track without them.

| | Example |
|---|---|
| Link to the song | `https://suno.com/song/…` |
| Plan on the day it was made | Pro |
| Date it was made | 2026-12-24 |
| Date it was downloaded | 2026-12-24 |

They go in [assets/LICENSES.json](../assets/LICENSES.json), one entry a track:

```json
{
  "files": ["assets/music/work-1.opus"],
  "what": "Music: ordinary work, first track",
  "author": "Ryan Ginstrom, with Suno",
  "license": "Not MIT. See LICENSE-ASSETS",
  "text": "LICENSE-ASSETS",
  "suno": { "url": "https://suno.com/song/…", "plan": "Pro", "made": "2026-12-24", "downloaded": "2026-12-24" }
}
```
