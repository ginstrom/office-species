# Making a release

Steps marked **you** need a person. Nothing here tags or publishes by itself.

1. Sync with upstream: [UPSTREAM.md](../UPSTREAM.md). If there's nothing new, it says so.
2. Run the checks in the [roadmap's Upkeep section](roadmap.md#upkeep) on a Mac.
3. Check what the app says about Claude Code and Codex:
   - Update both, then open Settings → Prerequisites. Does what it says match what they do?
   - Reread the pages in `FALLBACK_SOURCES` in `src/shared/engineFeatures.ts`. If a rule changed, fix it. Then put in the versions you tested.
   - Save the new help and flags in `test/fixtures/engine-features/`, and keep the old ones.
   - Check that both still answer the question that lists their models: `initialize` for Claude Code, `model/list` for Codex (`askModels` in `src/main/engineCatalog.ts`). Settings → Temp levels says when an engine couldn't be checked. Save the new answers there as `<engine>-<version>-models.jsonl`, and point `test/engine-catalog.test.cjs` at them.
   - Check that a rule that asks still wins over a saved approval. In ask-first mode, put `{"permissions":{"allow":["Bash(md-run *)"]}}` in the project's `.claude/settings.local.json`, and `prefix_rule(pattern=["md-run"], decision="allow")` in the Codex agent's `.codex/rules/default.rules`. Restart both agents. Each should still ask before `md-run -- ls`.
   - **Approvals from a phone** ([design](designs/phone.md), section 5.7). If either engine changed, check again with each, in ask-first mode, with a phone paired and the screen locked: does Claude Code's main agent still show its own prompt while the hook waits, do Codex and Claude Code's background agents still show none, and does Codex still read exit code 2 as a deny? Then allow one request from the phone, deny one, see that the next asks again, let one time out, and come back to the desk with one waiting. This costs model time, so ask first. `src/core/approvals.ts` lists the tools a phone may answer: add none that wasn't seen to honor the answer.
   - If Electron changed, check on Linux, with a keyring, that a paired phone is still there after the update. The app only trusts a phone list that seals back to the same bytes (`ownSealOnly` in `src/main/phone/devices.ts`). If Chromium ever seals differently each time, every start reads the list as damaged.
   - Recheck the rows `knownPrice` reads, in `src/main/pricing.ts`, against both price pages.
4. Put the version in `package.json`, and its changes under the same number in the changelog. Commit and push.
5. Make the draft, on the Mac that has the [signing certificate](#signing-the-mac-app):

   ```sh
   npm run release:draft
   ```

   It builds and notarizes the Mac app while GitHub builds the Linux packages from the same commit. It starts all of them, on Apple silicon and Intel for the Mac. Then it puts the `.dmg`, the AppImage, the `.deb`, their checksums and the changelog in a draft release. If anything fails, there's no draft. If you change something, run it again: it replaces the files in the draft.
6. **You:** do the tests below, with the files from the draft. Only people who can write to the repo can see it, so log in to GitHub first.
7. **You:** say go. Then take "(unreleased)" out of the changelog, change the README's "Status" to link to the release, take "which isn't released yet" out of the README's "From your phone", merge, and make the draft again from `main`. Publish that one, which also makes the tag:

   ```sh
   gh release edit v0.0.1 --draft=false
   ```

8. Update the Homebrew cask in [ginstrom/homebrew-tap](https://github.com/ginstrom/homebrew-tap): in `Casks/office-species.rb`, put in the new `version`, and the `.dmg`'s `sha256` from the release's `SHA256SUMS.txt`. Commit and push.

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

### Real phones

[The checks](implementation-plans/phone/real-phones.md) take two sittings: about 30 minutes for the test pages, then about 45 minutes with each phone. An emulator can't stand in for them, and 0.1.0 doesn't claim full phone support until they pass.

### A clean Mac, 20 minutes

Use a Mac, or a new user account on one, that has never run Office Species. It needs Claude Code or Codex, logged in.

1. Download the `.dmg` from the draft with a browser, open it, and drag the app to Applications. Open the app. macOS should ask once whether to open something from the internet, and no more. Did it?
2. Go through setup in Japanese, and take the suggested engine.
3. Hire two animals. Ask the bear: 「小さな電卓をPythonで作って。二人で分担して、テストも書いて」
4. Answer what they ask. You should see the finale and a results card, and the files should be there.
5. Quit and open it again. The Jobs tab should still have the job, and the ledger one stamp.

### A clean Omarchy, 25 minutes

[Omarchy](https://omarchy.org) is Arch Linux with the Hyprland desktop. Use an x64 machine, or a new user account, that has never run Office Species.

1. Download the AppImage from the draft with a browser. `chmod +x` it, then start it from a terminal, so you can see any error. If it asks for `libfuse.so.2`, run `sudo pacman -S fuse2`, try again, and note that it was needed.
2. Do steps 2 to 5 of the Mac test.

Nobody tests the `.deb` by hand. GitHub installs it on Ubuntu and starts it for every release, but doesn't run a job in it.

### Long runs and temp levels on Linux, 30 minutes, about $2

**Not done yet.** Our spike found that a command `md-run` leaves running dies with the sandbox on Linux, so `md-run` waits there. It was tried in a container, never in a signed-in session on real hardware ([results](implementation-plans/cost-and-context/spike-results.md)). Use the Omarchy machine, with Claude Code and Codex both signed in. Write down both versions. For less than $2, set cheaper models in Settings → Temp levels before you start.

**The probe.** Install what it needs with `sudo pacman -S bubblewrap socat nodejs git`. Make an empty folder, `~/md-probe`, run `git init` in it, and save `probe.js` and `server.js` there from the end of the results file. In one terminal, leave `node server.js 47811` running.

1. Codex:

   ```sh
   cd ~/md-probe
   codex sandbox -c 'sandbox_mode="workspace-write"' -c sandbox_workspace_write.network_access=true -- node probe.js "$PWD/codex.txt" "$HOME/probe-outside" http://127.0.0.1:47811/
   ```

2. Claude Code: start `claude` in the folder, turn the sandbox on with `/sandbox`, and ask: `Run node probe.js "$PWD/claude.txt" "$HOME/probe-outside" http://127.0.0.1:47811/ and then stop.` Then quit with `/exit`.
3. Wait 70 seconds after each, then read the log. A last line of `done` means `survives`. No `alive` lines means `killed`. We expect `killed` for both.

**In the app.** In a new git repository, add `test/pass.test.js` with one test that passes, and `test/slow.test.js` with one that waits 2 minutes:

```js
require('node:test')('waits', () => new Promise((done) => setTimeout(done, 120_000)));
```

Hire a Claude Code animal and a Codex animal on that folder. Do 4 to 6 with each.

4. Ask: `Run md-run -- node --test test/pass.test.js and show me what it printed.` It should print `run N: PASSED`. In ask-first mode it asks, and Codex may ask a second time to run it outside its sandbox.
5. Ask the same with `test/slow.test.js`. It shouldn't say `still running`, and no message should arrive later. Claude Code may run it in its own background and be told when it ends. Count how often either one checks on it.
6. Ask the bear: `Start a routine temp on this engine with exactly this job: "If your task has no note about an earlier attempt, do no work and report that you are stuck. If it has one, run md-run -- node --test test/pass.test.js, then report done and quote the note."` The Finished list should show two attempts, routine and then normal, and the second should quote the first. With the default `normal` this costs about $0.50 on Claude Code. Set a cheaper one in Settings → Temp levels to spend less.

If the probe says `survives` for either engine, or step 5 says `still running` and no message comes, change the table of platforms in `src/shared/runHandOff.ts` to match, add the result to the results file, and fix the Linux line in the changelog.

### Japanese input and sleep on Omarchy, 10 minutes

On the same machine. `echo $XDG_SESSION_TYPE` should say `wayland`. Omarchy comes with fcitx5 but not a Japanese engine, so run `sudo pacman -S fcitx5-mozc fcitx5-configtool`, log in again, and add Mozc in `fcitx5-configtool`. Check that it works in another app first.

1. Type Japanese in the message box. Enter should pick the kanji without sending. The app turns on Wayland's input method itself, so start it without any flags.
2. Send the window to the scratchpad during a job (Super + Alt + S), and bring it back (Super + S). You should see what finished.
3. Suspend from the system menu (Super + Escape) for a minute, then wake it. The agents should still answer.

### Someone who's never seen it, 15 minutes

Tell them only: "This runs AI agents as an office. Finish two small jobs." Don't help.

1. After the second job, ask: "What changed in the office?" They should find the shelf.
2. Ask: "What would you do to see the next one?" They should say, finish more jobs.
3. Ask them to hide the souvenirs, then do one more job. It should go as before.

### A working day, with the sound on

Turn on music and effects, leave the voices at 「ときどき」, and do your own work beside it. Write down the time whenever you turn something off or down, and what it was. If you mute the lot before the day's out, that's a fail, and worth knowing.
