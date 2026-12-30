# The phone fixture

The real phone server, pairing, view and protocol around a made-up office. No agent, model, Electron or money. It serves
`out/phone` when the app is built, and one page saying it isn't when it isn't.

```sh
node tools/phone-fixture/serve.cjs --address <ip> [--bind <ip>] [--port 47820] [--control 47900] [--state <folder>] [--lang ja|en] [--vpn] [--auto-pair] [--push-to <url>]
```

- `--address` is what phones use. It listens on `--bind`, or else on `--address`. Public and all-addresses are refused.
  Use `127.0.0.1` or `--bind 127.0.0.1` unless a real phone has to reach it: any other address is open to that network.
- When ready it prints one line: `{"url","setupUrl","rootFile","code","control"}`. `setupUrl` is null without `--vpn`,
  which makes the server treat the address as a VPN's and open the setup page (for 10 minutes, or until a phone pairs).
- `code` works once, for 2 minutes. `control` `code` makes another. A phone opens `<url>/#/pair/<code>`.
- `--state` keeps the certificate and the phones, so the root is installed once. Without it everything is temporary.
  The key that seals them is a plain file beside them. **That is for a fixture and nowhere else.**
- `--auto-pair` presses the desktop's Pair button for you. Permissions still need `permit`.
- A phone that turns alerts on gets real pushes, through Apple or Google. With `--push-to`, every push goes to a
  stand-in on this computer instead (an https loopback address; `push.cjs` makes one that decrypts).
- Ctrl+C or SIGTERM stops it.

## iPhone simulator

It shares the Mac's network, so loopback works.

```sh
node tools/phone-fixture/serve.cjs --address 127.0.0.1 --vpn --state ~/.office-species-fixture/ios
# with the printed values
xcrun simctl keychain office-species-ios add-root-cert <rootFile>   # or open <setupUrl> and take the steps a person takes
xcrun simctl openurl office-species-ios "<url>/#/pair/<code>"
```

## Android emulator

It sees the Mac's loopback as `10.0.2.2`.

```sh
node tools/phone-fixture/serve.cjs --address 10.0.2.2 --bind 127.0.0.1 --vpn --state ~/.office-species-fixture/android
# with the printed values
adb -s emulator-5554 push <rootFile> /sdcard/Download/office-root.cer        # then install it in Settings
adb -s emulator-5554 shell am start -a android.intent.action.VIEW -d "<setupUrl>"
adb -s emulator-5554 shell am start -a android.intent.action.VIEW -d "<url>/#/pair/<code>"
```

## Control

`POST` JSON to `control`. It listens on 127.0.0.1 only and refuses a request with an `Origin` header.

```sh
curl -s http://127.0.0.1:47900/ -d '{"do":"permit","can":["command"]}'
```

| `do` | Does |
|---|---|
| `code`, `confirm` (`name`), `remove` (`device`), `permit` (`can`, `device`) | What the desktop's settings do. Without `device`: every phone |
| `drop` | Connections close with no goodbye |
| `silence` (`ms`, 35000) | Nothing arrives either way, then everything held does |
| `sleep`, `wake` | The computer sleeps, and wakes with the same run ID |
| `quit`, `restart` | The app quits, or comes back with a new run ID: work under way is cut off and controls are gone |
| `question`, `answer-at-desk` (`taskId`) | A question arrives, or is answered at the computer |
| `deliver` (`job`), `fail` (`job`), `cut-off` | A job ends, or work is cut off |
| `alert` (`kind`: decision, failure or delivery) | It happens, and the phones that asked are pushed. A phone with the app in front gets nothing |
| `state` | What the office holds: `snapshot`, and one for each phone with its permissions, to compare with the phone |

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
