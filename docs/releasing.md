# Making a release

Steps marked **you** need a person. Nothing here tags or publishes by itself.

1. Sync with upstream: [UPSTREAM.md](../UPSTREAM.md). If there's nothing new, it says so.
2. Run the checks in the [roadmap's Upkeep section](roadmap.md#upkeep) on a Mac.
3. Build the packages.
   - **Mac:** `npm run dist:mac`, then

     ```sh
     app="dist/mac-universal/Office Species.app/Contents/MacOS/Office Species"
     node tools/check-package.cjs "$app"                           # Apple silicon
     node tools/check-package.cjs "$app" /usr/bin/arch -x86_64     # Intel, through Rosetta
     ```
   - **Linux:** the Packages workflow builds the AppImage and the `.deb`, installs them, starts them, and keeps them for 14 days.
4. **You:** do the tests below.
5. **You:** say go. Then tag, make the GitHub release from the changelog, attach the `.dmg`, AppImage and `.deb`, and change the README's "Status" to link to it.

`check-package.cjs` gives the app its own home folder. Don't start a packaged app from a script any other way: it always opens your real office, even with `MD_USER_DATA` set.

## Signing the Mac app

The build isn't signed with anyone's certificate. It has an ad-hoc signature, because Apple silicon won't open an app with none. Someone who downloads it has to allow it once:

1. Open the `.dmg` and drag the app to Applications.
2. Open it. macOS says it can't check the app. Choose Done.
3. Go to System Settings → Privacy & Security, scroll down, and choose Open Anyway.

The release will be signed and notarized, so that nobody has to do that. **You** do this part once, on the Mac that builds it. An "Apple Development" certificate isn't enough.

1. In Xcode, go to Settings → Accounts, choose the team, then Manage Certificates → + → Developer ID Application.
2. Make an app-specific password at [account.apple.com](https://account.apple.com), under Sign-In and Security.
3. Save it in the keychain. This asks for the Apple ID, the password and the team ID, and keeps them out of the repo and the shell:

   ```sh
   xcrun notarytool store-credentials office-species
   ```

Then delete `identity: null` from `electron-builder.yml`, build, and check the result. A failed notarization only prints a warning, so don't skip the checks:

```sh
APPLE_KEYCHAIN_PROFILE=office-species npm run dist:mac
app="dist/mac-universal/Office Species.app"
spctl -a -vv "$app"               # accepted, source=Notarized Developer ID
xcrun stapler validate "$app"
```

Once a signed build passes, take the Open Anyway steps out of this page and out of the clean Mac test.

## Tests that need a person

Write down what happened, even when it worked. The clean machines matter most: ours have everything installed already.

### A clean Mac, 20 minutes

Use a Mac, or a new user account on one, that has never run Office Species. It needs Claude Code or Codex, logged in.

1. Install it with the three steps above. Did they match what macOS showed?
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
