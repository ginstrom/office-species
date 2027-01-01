# Work for the Mac

What only a Mac can do: building for the iPhone, and its simulator. The rules for passing work are in [handoff.md](handoff.md). The Mac works on `-ios` branches. A `[Mac]` issue on GitHub says which of these requests to do, and the results go in a comment there and in the step's record. Requests 1 and 2 can also be started without an issue.

**Before you start:** `git fetch origin`, then for each request make a worktree, for example `git worktree add -b native-13-ios ../native-13-ios origin/native-13`. The Mac is often overloaded: one build at a time, and no full desktop test run, which belongs to Omarchy.

Make your own simulator with a name starting `os-native`, use it by its ID, and delete it afterwards. Other projects use simulators and emulators on this Mac: leave them alone. Use a throwaway data folder for the desktop, never the real Office Species data.

## Request 1: the first pairing on the iPhone simulator

**Status:** open. Can start at once, from `native-13` at `0a76550` or later.

The app has never run on an iPhone or simulator with the real connection, so this matters most.

1. Build the development app for the simulator. The steps are under "Building and driving, for the next engineer" in native-13's record, **on that branch**, and the helpers are in `tools/phone-device-run/`. The phone side of the helpers has never been tried.
2. Pair through the development entry with the desktop and the stand-in relay. See the office, close and open the app, lose the connection and get it back.
3. Cancel on each side, let the code run out, remove the phone at the desktop, and forget the computer on the phone.
4. "Replace" needs the fix of blocking finding 2 in [reviews/native-13-round-1.md](reviews/native-13-round-1.md). Omarchy makes that fix, so leave this part if it isn't on `origin/native-13` yet.
5. Search the staging and production bundles for the development entry.
6. Screenshots of each screen in light, dark and the largest text. Check that VoiceOver's tree reads the six digits one at a time.

**Done when** each step has a result in native-13's record on `native-13-ios`. Fix what is plainly wrong on iOS only. Report faults in shared code in the issue and leave them to Omarchy, unless they stop the run.

## Request 2: the office pages on the iPhone simulator

**Status:** open. From `native-14` at `6e1ffd2` or later. Do request 1 first.

Build `mobile/test/device/PagesCheck.tsx` as native-14's record says. Look at every page in light, dark and the largest text, in English and Japanese: above all job, question, agent, home, and the settings in mode `limited`. Check that the question before forgetting scrolls into view, and scroll the large office. None of the review fixes has been seen on a device.

**Done when** the record on `native-14-ios` says what each page showed.

## Later: the iPhone in native-17

Needs steps 11 and 13 to 16 finished, and the maintainer for about an hour with both phones. Omarchy opens an issue with the commit to build.
