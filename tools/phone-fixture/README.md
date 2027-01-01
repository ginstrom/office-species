# The phone fixture

The desktop's real relay client, pairing, view and protocol around a made-up office, over the stand-in relay
(`relay/local/standin.mjs`). No agent, model, Electron, keychain or money. It serves `out/phone` when the app is built
(`npm run build:phone`), and one page saying it isn't when it isn't.

```sh
node tools/phone-fixture/serve.cjs [--relay-port 8787] [--app-port 8788] [--control 47900] [--lang ja|en] [--auto-pair] [--push-to <url>]
```

- Everything listens on 127.0.0.1 only. A port of 0 takes any free one.
- When ready it prints one line: `{"pairingUrl","until","appOrigin","relayOrigin","control","stop":{"pid","signal"}}`.
- The built app looks for its relay at port 8787 when its page is on loopback, so **leave `--relay-port` alone when a
  browser is the phone**. Build it without `VITE_RELAY_ORIGIN`, or with this relay's origin.
- `pairingUrl` is the text of the pairing QR code. The web page can no longer pair with it. It works once, for 2 minutes (`until`). `control` `invite` makes another.
- Nothing is kept: the relay forgets who registered when it stops, so phones pair again with the next run. Within a run,
  `restart` reads the phones from their file again, as the app does.
- `--auto-pair` presses the desktop's Pair button for you. Permissions still need `permit`.
- A phone that turns alerts on gets real pushes, through Apple or Google. With `--push-to`, every push goes to a
  stand-in on this computer instead (an https loopback address; `push.cjs` makes one that decrypts).
- Ctrl+C or SIGTERM to `stop.pid` stops it.

## iPhone simulator

It shares the Mac's network, so loopback works.

```sh
xcrun simctl openurl office-species-ios "<pairingUrl>"
```

## Android emulator

Its own loopback has to lead to the Mac's.

```sh
adb -s emulator-5554 reverse tcp:8787 tcp:8787
adb -s emulator-5554 reverse tcp:8788 tcp:8788
adb -s emulator-5554 shell "am start -a android.intent.action.VIEW -d '<pairingUrl>'"
```

## Control

`POST` JSON to `control`. It listens on 127.0.0.1 only and refuses a request with an `Origin` header.

```sh
curl -s http://127.0.0.1:47900/ -d '{"do":"permit","can":["command"]}'
```

| `do` | Does |
|---|---|
| `invite`, `confirm` (`name`), `remove` (`device`), `permit` (`can`, `device`) | What the desktop's settings do. Without `device`: every phone |
| `drop` | Connections close with no goodbye |
| `silence` (`ms`, 35000) | Nothing arrives either way, then everything held does |
| `sleep`, `wake` | The computer sleeps, and wakes with the same run ID |
| `quit`, `restart` | The app quits, or comes back with a new run ID: work under way is cut off and controls are gone |
| `question`, `answer-at-desk` (`taskId`) | A question arrives, or is answered at the computer |
| `deliver` (`job`), `fail` (`job`), `cut-off` | A job ends, or work is cut off |
| `alert` (`kind`: decision, failure or delivery) | It happens, and the phones that asked are pushed. A phone with the app in front gets nothing |
| `state` | The connection to the `relay`, the `run` ID, and what the office holds: `snapshot`, and one for each phone with its permissions, to compare with the phone |

Approvals go through the app's own desk (`src/core/approvals.ts`), with a stand-in for the engine's hook. Without
`id`, a command is about the newest request.

| `do` | Does |
|---|---|
| `approval` (`agent`: pig or frog, `tool`, `input`, `helper`) | A request arrives while nobody is at the desk. Without `input`, a long command. `held` is false when the desk leaves it to the engine |
| `change` (`id`, `input`) | What it asks changes, under the same ID |
| `withdraw`, `time-out` (`id`) | The hook hangs up, or the 9 minutes are over |
| `back` | Somebody comes back to the desk, and takes what is held to the terminal |
| `settle` (`how`: applied, desk or unconfirmed) | How the last answer from a phone turned out |

`state` also lists `replies`: what each hook was told. `null` is "no decision".

Commands from a phone go through the app's own gate (`src/main/phone/commands.ts`). No engine runs, so a stop
and a steer wait until `step` makes one:

| `do` | Does |
|---|---|
| `step` (`agent`, pig) | The agent's next step: a waiting stop or steer lands |
| `delay` (`stage`, `ms`) | The next command waits before a stage: `known`, `check`, `target`, `save`, `ack`, `run` or `outcome` |
| `halt-at` (`stage`) | The app dies before that stage. `restart` brings it back |
| `go-on-problem` | The next "go on" comes back with a problem |
