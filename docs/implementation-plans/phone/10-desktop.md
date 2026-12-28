# phone-10: In the desktop app

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** the 「スマホ」 section in Settings, and the wiring that runs the phone parts in the real app.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SHARED-FILES`, `C-SAFE`, `C-TEXT`, `C-GIT`. [contracts.md](contracts.md): P6, P7, P8, P13. The [design](../../designs/phone.md), section 4.1.

## Requirements

- One switch, off by default. Turning it on opens four steps: address, trust, install and pair, confirm. Each can be left and picked up again.
- A VPN address comes first and is recommended. Without one, there's a link to the guide's NetBird part. Changing the address warns that every phone has to set up trust and pair again.
- On an address that isn't a VPN, the certificate is saved to a file for AirDrop or a cable. "Use my own certificate" takes a name and two files.
- The desktop shows the fingerprint, the QR codes, the code as digits, and the four digits to compare. You name the phone and press 「ペアリングする」.
- The list shows each phone's name, kind, last connection, alerts and permissions. Turning on either permission asks first and says plainly what the phone will be able to do. Removing one says that a phone that's offline keeps what it last saw.
- 「すべて削除」 deletes phones, keys and certificates.
- Without real encryption, setup stops at step 1 and says what to install.
- A failure to start phone access is shown here, and nothing else in the app changes.

## Dependencies

phone-03's `Attention`, phone-05, 06, 07 and 09. The desktop already keeps working with its window hidden (`hideWindow` in `index.ts`), and `powerMonitor` handlers are near the end of that file.

## Guidance

- `src/main/phone/index.ts` with `createPhone(host)` as in P13. `src/main/index.ts` gets one block that creates it, plus calls on suspend, resume and quit. `test/phone-wiring.test.cjs` runs `createPhone` with a made-up host.
- `src/renderer/src/components/settings/PhoneSection.tsx`, using `primitives.tsx`. `SettingsModal.tsx` only gets the section's entry.
- The IPC handlers accept calls only from the app's own windows. Codes and QR pictures go to the window that has setup open.
- **While step 3 is open, a new code replaces the old one before it ends** (D1 in the index), and the QR changes with it. Closing setup ends the code.
- `bye: sleep` on suspend has very little time. Send it without waiting for anything. On resume, look at the address again and start listening.
- On quit, `stop('quit')` joins what `will-quit` already waits for, with a limit of a second.
- Extra floors don't start a phone server.
- Under the phone switch, link to the setting that keeps the Mac awake (`syncKeepAwake`), and don't change it.
- The action record's list comes with phone-12, and alerts with phone-11. Leave them out for now.
- Turning access off closes the port and keeps the phones.

**From phone-05** (P6 in contracts.md): `createDeviceStore` needs `backend` on Linux. `office.json` (on or off, address, port, office ID, certificate source, not sealed; folder 0700, file 0600) is this step's to write: phone-05 didn't. `newCode` drops a waiting request, so don't renew the code while `waiting()` isn't null. Closing setup calls `endCode()`. 'Remove all' also calls `setKeys({})`, and checks with `keys()` that it was saved. `removeAll()` returns false when it isn't saved yet. Read `state()` at start: `damaged` turns phone access off, and it clears once something is saved. `setKeys` returns nothing, so look at `keys()` to see that it saved.

## Verification

- `test/phone-wiring.test.cjs`: off opens no port and creates no folder. On, off and on keeps phones and port. A failure in any part leaves `createPhone` standing, with an error to show. Suspend, resume and quit.
- Extend `tools/demo-phone.cjs`: the real app on 127.0.0.1, pairing from its settings with a phone-sized window, the same job on both screens (**A2**), the window closed while the phone still follows, removing the phone, and turning it off. Allow loopback as an address only when a variable is set in development builds.
- The settings walk: add the section to `tools/walk-locale.cjs`.
- The full `C-CHECKS`, and `node tools/check-package.cjs` on a packaged app, to show that `out/phone` is inside and its two new libraries load.

## Done when

- [x] A phone-sized window pairs with the real app and follows it, with the window closed too
- [x] With access off, no port is open and nothing looks different
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| `test/phone-wiring.test.cjs`, red before the code | #1031 | module missing |
| `test/phone-wiring.test.cjs` | #1041 | 30 pass |
| Types | #1058 | pass |
| Strings | #1045 | pass |
| Licences | #1054 | pass |
| Build | #1059 | pass |
| All tests (first run #1046: 2 fail, both from this step, fixed) | #1063 | 2164 pass, 7 skipped |
| `demo-phone.cjs`: fixture pages and the real app | #1060 | pass |
| `walk-locale.cjs`, pseudo, ja, en | #1062, #1050, #1051 | 0 foreign lines (ja and en ran before the last small UI change) |
| Smoke | #1066 | pass |
| Packaged app (`electron-builder --mac dir --arm64`), `check-package.cjs` | #1055, #1056 | pass, before the last small UI change |
| `out/phone` in the asar; `ws` and `qrcode` load from it; `@peculiar/x509` bundled into main | #1057 | pass |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | B1: using an address could remove every phone unasked and drop your own certificate. B2: a code stayed live unseen. B3: an unsaved off was forgotten and errors hidden. N1: off waited on a save dialog. N2: loopback spellings. N3: window listeners piled up. N4: stale approvals question. N5: screen logic untested, a misleading test title | All. Red #1088, green #1099 and #1098 to #1099 (Remove all with a set-aside folder, found by the probe); full suite #1111, typecheck #1100, build #1102, demo #1114, walks #1116, #1117, #1119, smoke #1121, the review's probe #1104 | none |
| 2 | A failed on forgot an unsaved off. N6: an answered problem stayed after the state dropped it | Both. Red #1138, green #1139; full suite #1140, typecheck #1141, build #1142, the review's probe #1143 | none |

Deviations:

- `phone:code` takes `{ open }` (false ends the code and leaves the setup page), and `phone:pickFile` is new (P13 updated).
- Turning access on under another name (address, or your certificate's name) removes the listed phones, only when the person confirmed (`removePhones`, else `not-confirmed`). Your certificate stays until it is dropped.
- A damaged `secrets.json` turns access off at start. Turning it on again saves the store first, since the server won't start on a damaged one.
- The app's own `web-push` isn't imported yet (phone-11), so the packaged check covers `ws`, `qrcode` and `@peculiar/x509`.
- `tools/demo-phone.cjs` skips its real-app part where nothing can be sealed (CI on Linux without a keyring).
- Two existing tests changed: `arabic-ui` lists "iPhone" and "Android" as the same on purpose, and `worker-done-row` gives `will-quit` a stand-in `phone`.

Hand-off:

- `src/main/phone/index.ts` owns the server, the view and the store. phone-11 and 12 add their parts inside `run()`, next to `onPairing`; `server.onMessage` isn't listened to yet.
- Not seen by anyone yet: the unsealed screen (only the module is tested), a real VPN address with its setup page from the app, and the save and file dialogs.

**From the iPhone track:** on an address that isn't a VPN, the person sends the saved certificate to the phone. `phone:saveRoot` saves `iosTrust.file` for an iPhone (its `name`, `type` and `body(root)`), the same file the setup page gives, not the bare root. For Android it's `androidTrust.file`.

**From phone-09:** `npm run build` makes `out/phone`, and `electron-builder.yml` packages it: pass that folder as the server's `files`. `text(key)` is `native.phone.<key>`, now written in every language. A phone that isn't paired opens one connection just to hear the language, so it counts toward the 20 a minute.

**From phone-06** (P8 in contracts.md): keep the port from `start` (or from `status().url` after waiting) and pass it from then on. A new address makes a new chain but removes no phones: warn, and `removeAll` if they're to go. `onPairing` says when to push `phone:changed` for a waiting request. `setup` returns a Promise and is null with your own certificate. Restart the server after the built files change. Nothing in main imports the server yet, so this step's build is the first that bundles it and `ws`.
