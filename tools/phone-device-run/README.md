# The phone app against the real desktop

Helpers for the device run of native-13: the development app on an emulator or a simulator, the built desktop and the
stand-in relay, all on this computer. No account, agent or money, and never your own Office Species data.

**State:** `relay.mjs` and `desk.cjs` have run together on a Mac, up to the QR code's text. `android.py`, `ios/` and
`desk.cjs` on Linux have never run against the app: expect to fix small things.

```sh
npm run build
node tools/phone-device-run/relay.mjs &            # port 8787, control on 47912
node tools/phone-device-run/desk.cjs 47913 en &    # wait for "ready"
curl 127.0.0.1:47913/settings; curl 127.0.0.1:47913/on; curl 127.0.0.1:47913/code
```

Then, on the phone: `type` the code's text in the entry, press "Use this text" and "Connect", compare with `/digits`,
and `/accept`, `/decline` or `/remove` at the desktop. `curl 127.0.0.1:47912/log` shows the sockets.

- **Android:** `adb -s <ID> reverse tcp:8787 tcp:8787`, then `android.py`.
- **iPhone simulator, on a Mac only:** `ruby ios/project.rb <folder>`, then
  `TEST_RUNNER_DRIVER_DIR=<folder> xcodebuild test -project <folder>/Driver.xcodeproj -scheme Driver -destination id=<ID>`
  in the background, and `ios/tell.sh` once `<folder>/done` says "ready". It reads the accessibility tree, as VoiceOver does.
