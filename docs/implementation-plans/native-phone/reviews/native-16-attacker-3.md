# native-16, attacker 3, commit 2431eb2

What attackers 1 and 2 didn't cover: the phone's storage, agents' text, a hostile paired phone, QR codes, a second computer, the relay's own objects and the use of Noise. **No blocking finding.**

## Findings

| # | Finding | How it was found | State |
|---|---|---|---|
| 1 | Medium. One card with an assignee or ID without end made the office too large for every phone | test | fixed in 50f2719 |
| 2 | Medium to low. Frames for a phone that had just left counted for the route and not for the phone | test, in the relay | fixed in 50f2719 |
| 3 | Low. Questions under invented names pushed out another agent's | test | fixed in 52b92cf |
| 4 | Low. A view-only phone could put 200 characters of its own into the command record. No screen uses it yet | test | fixed in 50f2719 |
| 5 | Low now, blocks `REMOTE_APPROVALS`. The app switcher's picture shows the office: no cover, no `FLAG_SECURE` | reading | later step |
| 6 | Low. On Android the stored keys aren't bound to an unlocked phone: the option is for iPhones only | reading | later step |
| 7 | Very low. An iPhone's backup may hold a pairing ID and a marker of the enrolled faces or fingers, no key | reading | documented here |
| 8 | Blocks `REMOTE_APPROVALS`. The phone returns the fingerprint it was sent and doesn't compute it from what it shows | reading | already planned for phase 5 |

## Attacks that failed

- **Tested:** the app dying at any step of replacing, forgetting or removing a pairing, and again at the next start, on both simulated systems; 200,000 changed QR codes; Noise with weak keys and with cut, changed, repeated and misordered messages; text made to slow down the removal of secrets; agents' text that looks like the app's own translation keys; 6,000 small pieces in one job.
- **Read:** guessing the digits; forged or mixed-up tickets; races between reset and removal; a second computer reaching the first one's pairing; a command ID used again with other contents; Android backup and transfer; commands from a view-only phone.

## Not covered

Real phones (backups, keychain, app switcher, reinstalling), Cloudflare's live service, the screens beyond a partial reading, and the correctness of the encryption libraries.
