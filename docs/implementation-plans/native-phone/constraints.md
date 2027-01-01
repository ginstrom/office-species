# Shared constraints, phase 2

Each task file names the labels that apply to it.

## C-SETUP

- Work in the worktree of branch `native-phone`. Don't touch other worktrees.
- Node 22 (`.nvmrc`). `npm ci` in the root, `relay/` and `mobile/`. Each has its own lockfile.
- Android builds need JDK 17. iOS builds need CocoaPods and the maintainer's Apple team in Xcode.

## C-CHECKS

Run each check through `"$HOME/.claude/skills/orchestrator/scripts/runlog" run --label "<step> <role>" --timeout <seconds> -- <command>` and cite the run ID. Nothing in the app or repository may depend on that tool.

| Check | Command | Timeout |
|---|---|---|
| One test file | `node --test --test-timeout=180000 test/<name>.test.cjs` | 300 |
| Types | `npm run typecheck` | 600 |
| Text | `npm run check:locales` | 120 |
| Licenses | `npm run check:licenses` | 120 |
| Build | `npm run build` | 900 |
| All desktop tests | `npm run test:focused` | 1800 |
| Relay | `cd relay && npm run typecheck && npm test` | 600 |
| Phone app types | `cd mobile && npm run typecheck` | 300 |
| Phone app screens (from native-12) | `cd mobile && npm test` | 600 |

A step is done when its own tests, types and all desktop tests pass. Run checks that don't depend on each other at the same time.

## C-TESTS

- Write the failing test first. For a security check, also show that removing the check makes a test fail.
- Logic is tested in Node, in `test/<subject>.test.cjs` with `test/load-ts.cjs`. Only screens are tested in `mobile/`.
- No test uses the network beyond loopback. Pass clocks in, and don't wait for real time where that's possible.

## C-HOSTILE-RELAY

The relay may read, drop, delay, repeat, reorder and forge anything outside the encryption. On its word alone the phone never deletes a pairing, changes a protocol version, opens a link or enables a control. Close codes 4003 and 4004 and answers 401, 403 and 404 mean "refused": say so, and try again every 60 seconds. Only the desktop's encrypted `bye: removed` deletes a pairing.

## C-SECRETS

No secret, key, ticket, route ID, device ID or office content in logs, crash text, URLs or test output. Secrets on the phone are for this device only and never in a backup. Approval contents are never saved.

## C-VIEW-ONLY

Phase 2 shows and changes nothing in the office. The app sends only `auth`, `front` and the connection check. `REMOTE_APPROVALS` and `REMOTE_INSTRUCTIONS` stay `false`.

## C-LIBRARIES

Use an existing library where a sound one exists: maintained, permissive license, exact version, native code read before it goes in. Never install `expo-updates`, `expo-dev-client` in a release build, analytics or crash reporting services. No Expo account and no EAS.

**Exception, decided by the maintainer on 1 January 2027:** Google's ML Kit, which `expo-camera` brings on Android to read QR codes, may stay as long as it doesn't block the store listing. Our texts and the store's forms say plainly that any data it collects goes to Google and not to us. Its reporting stays blocked where that works.

## C-TEXT

All text is in `src/locales`, English and Japanese first, in plain words for people who don't program. Office text is always plain text: no WebView, no HTML, no links made from it. Hidden and direction-changing characters are marked as `src/phone/text.tsx` does.

## C-NO-MERGE

Nothing goes to `main`. Nothing is deployed, except the relay on staging in native-09 and native-17, which the maintainer has agreed to. Production is never touched.
