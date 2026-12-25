# Making a release

Steps marked **you** need a person. Nothing here tags or publishes by itself.

1. Sync with upstream: [UPSTREAM.md](../UPSTREAM.md). If there's nothing new, it says so.
2. Run the checks in the [roadmap's Upkeep section](roadmap.md#upkeep) on a Mac.
3. Put the version in `package.json`, and its changes under the same number in the changelog. Commit and push.
4. Make the draft, on the Mac that has the [signing certificate](#signing-the-mac-app):

   ```sh
   npm run release:draft
   ```

   It builds and notarizes the Mac app while GitHub builds the Linux packages from the same commit. It starts all of them, on Apple silicon and Intel for the Mac. Then it puts the `.dmg`, the AppImage, the `.deb`, their checksums and the changelog in a draft release. If anything fails, there's no draft. If you change something, run it again: it replaces the files in the draft.
5. **You:** do the tests below, with the files from the draft. Only people who can write to the repo can see it, so log in to GitHub first.
6. **You:** say go. Then take "(unreleased)" out of the changelog, change the README's "Status" to link to the release, merge, and make the draft again from `main`. Publish that one, which also makes the tag:

   ```sh
   gh release edit v0.0.1 --draft=false
   ```

`check-package.cjs` gives the app its own home folder. Don't start a packaged app from a script any other way: it always opens your real office, even with `MD_USER_DATA` set.

## Signing the Mac app

The release is signed and notarized, so it opens without a trip to System Settings. The Mac that builds it needs two things, set up once. **You** do this part, because it needs your Apple login. An "Apple Development" certificate isn't enough.

1. In Xcode, go to Settings → Accounts, choose the team, then Manage Certificates → + → Developer ID Application.
2. Make an app-specific password at [account.apple.com](https://account.apple.com), under Sign-In and Security, and save it in the keychain. This asks for the Apple ID, the password and the team ID, and keeps them out of the repo and the shell:

   ```sh
   xcrun notarytool store-credentials office-species
   ```

The first build asks to use the key. Choose Always Allow. Apple's check took about 20 minutes the first time.

`npm run release:draft` stops if the app isn't notarized. `npm run dist:mac` only prints a warning, so check that one yourself:

```sh
app="dist/mac-universal/Office Species.app"
spctl -a -vv "$app"               # accepted, source=Notarized Developer ID
xcrun stapler validate "$app"
```

To notarize with `dist:mac`, set `APPLE_KEYCHAIN_PROFILE=office-species`. Without the certificate it still makes an app for your own use.

## Tests that need a person

Write down what happened, even when it worked. The clean machines matter most: ours have everything installed already.

### A clean Mac, 20 minutes

Use a Mac, or a new user account on one, that has never run Office Species. It needs Claude Code or Codex, logged in.

1. Download the `.dmg` from the draft with a browser, open it, and drag the app to Applications. Open the app. macOS should ask once whether to open something from the internet, and no more. Did it?
2. Go through setup in Japanese, and take the suggested engine.
3. Hire two animals. Ask the bear: 「小さな電卓をPythonで作って。二人で分担して、テストも書いて」
4. Answer what they ask. You should see the finale and a results card, and the files should be there.
5. Quit and open it again. The Jobs tab should still have the job, and the ledger one stamp.

### A clean Ubuntu, 25 minutes

Ubuntu 24.04, x64, on a real desktop.

1. `sudo apt install ./Office-Species-*.deb`, then start it from the app menu.
2. Do steps 2 to 5 of the Mac test.
3. Start the AppImage too: `chmod +x`, then double-click. If nothing happens, note whether `sudo apt install libfuse2t64` helps.

### Wayland, 10 minutes

On the same machine. `echo $XDG_SESSION_TYPE` should say `wayland`.

1. Type Japanese in the message box, with fcitx5 and then ibus. Enter should pick the kanji without sending.
2. Hide the window during a job, and come back. You should see what finished.
3. Close the lid for a minute and open it. The agents should still answer.
4. Log in again with "Ubuntu on Xorg", and repeat step 1.

### Someone who's never seen it, 15 minutes

Tell them only: "This runs AI agents as an office. Finish two small jobs." Don't help.

1. After the second job, ask: "What changed in the office?" They should find the shelf.
2. Ask: "What would you do to see the next one?" They should say, finish more jobs.
3. Ask them to hide the souvenirs, then do one more job. It should go as before.

### A working day, with the sound on

Turn on music and effects, leave the voices at 「ときどき」, and do your own work beside it. Write down the time whenever you turn something off or down, and what it was. If you mute the lot before the day's out, that's a fail, and worth knowing.
