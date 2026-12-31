# 0.2.0 and the launch

## State

**Request (2026-12-31):** plan a substantial set of features and improvements before the home page is updated with the release, with the phone connection prominent.

**Phase:** scope agreed. The [phone setup design](../designs/phone-setup.md) is written and waits for review.
**Next:** publish 0.1.1, the groundwork and the phone setup, then try that setup on a real iPhone.

## Goal

Someone who finds the home page can download the app, pick the accounts they already have, see the office, give the bear a job and connect their phone, without reading a guide.

0.2.0 is released without an announcement and tested by someone new. 0.2.1 has the fixes, and is the version we announce.

## Scope

| Track | Issues | Notes |
|---|---|---|
| Phone | [#84](https://github.com/ginstrom/office-species/issues/84), [#57](https://github.com/ginstrom/office-species/issues/57) | The headline. [Design](../designs/phone-setup.md) |
| First run | [#78](https://github.com/ginstrom/office-species/issues/78), then [#79](https://github.com/ginstrom/office-species/issues/79) | Express setup is built on the list of providers. It ends with an offer to connect a phone |
| Simple panel | [#83](https://github.com/ginstrom/office-species/issues/83), then [#82](https://github.com/ginstrom/office-species/issues/82) | Includes Allow and Deny in Ask Me for Claude Code, since the simple view may hide the terminal |
| Updates | [#80](https://github.com/ginstrom/office-species/issues/80), then [#81](https://github.com/ginstrom/office-species/issues/81) | Has to be in the version people first install |
| Data folder | [#54](https://github.com/ginstrom/office-species/issues/54) | Starts everyone afresh, so it has to come before the launch |
| Music | [#60](https://github.com/ginstrom/office-species/issues/60) | Small |

**Not in 0.2.0:** #3, #10, #11, #12, Windows, and the rest of [#75](https://github.com/ginstrom/office-species/issues/75) (buttons for every choice, on every engine).

## Order

1. **Before anything else.** Publish 0.1.1. The real iPhone comes after the phone setup is built, and is tried with it (S1 in [real-phones.md](../implementation-plans/phone/real-phones.md)). The setup has a test alert, so it answers S1 too. If alerts need more on an iPhone, that step changes.
2. **#54, then the phone setup.**
3. **The rest.** #83, #80 and #60, which are small. Then #81, #78, #79 and #82. The phone setup, #79 and #82 all change `App.tsx` and the locale files, so they take turns there.
4. **0.2.0,** with no announcement. Someone new goes through the setup, the simple panel and a phone of each kind without the guide. The rest of #57 and [#55](https://github.com/ginstrom/office-species/issues/55) is done too.
5. **0.2.1,** with the fixes, installed from inside 0.2.0. That is the first real test of the updater.
6. **Launch.** The home page gets its downloads, the beta list gets its one message, and the video goes up.

## What the launch waits for

- On a real iPhone and a real Android phone: setup, viewing, instructions and approvals.
- Alerts on a real iPhone, or a plain statement of what they need. If they fail with the app's certificate, try one of your own next, as the phone design says (Q6).
- 0.2.0 has upgraded to 0.2.1 in place, from the `.dmg` and the AppImage.
- Someone new has finished the setup and paired a phone without help.

## Decisions

| Decision | By | Reason |
|---|---|---|
| A real iPhone is tested before the launch | user | |
| Only NetBird has a guided setup. Any other VPN is used as it is | user | People who use another one can manage |
| Upgrade in place for the `.dmg` and the AppImage. The Homebrew cask says the app updates itself (`auto_updates`). The `.deb` shows the command | user | A `.deb` needs a password |
| If NetBird is connected, the phone setup uses it without asking | user | |
| The phone setup is built straight after #54 | orchestrator | It's the headline, and there's no easy way to connect a phone until then |
| An iPhone and someone new are available for testing | user | |
| 0.2.0 without an announcement, then 0.2.1 as the launch | user, by accepting the plan | An update can only be tested between two released versions |
| No migration of old data or layouts | user | Nothing before the launch needs it |

## For the user only

Publishing releases, the tests on real phones, finding the new person, deploying the home page, writing to the beta list, and the video.
