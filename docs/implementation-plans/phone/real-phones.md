# Checks on real phones

Everything that needs you, in two sittings. An emulator can't stand in for any of it. Agents may correct the instructions, but only a person fills in a result. Write down what happened, even when it worked.

**You need:** an iPhone and an Android phone, and this Mac. For the second sitting, also NetBird on all three. Each test page has a README with its command, steps and clean-up: [iPhone](../../../tools/phone-ios/s1/README.md), and [Android](../../../tools/phone-android/s2/README.md).

## First sitting: two test pages, about 30 minutes

As early as possible. It decides whether iPhone alerts can work this way at all. Do it at home, with the phones on the same Wi-Fi as the Mac.

### iPhone (S1), about 20 minutes

Follow [the iPhone README](../../../tools/phone-ios/s1/README.md). In short:

1. On the Mac, start the test page. It shows an address, a QR code and a certificate file (`.mobileconfig`).
2. Send the file to the iPhone with AirDrop. Install it from Settings → Profile Downloaded, then turn on full trust for it under General → About → Certificate Trust Settings.
3. Scan the QR code with the Camera app. In Safari, "…" → Share → View More → Add to Home Screen, with "Open as Web App" on. Open the app from there.
4. Go down the page and press each button. When it asks, allow alerts, then lock the phone and wait.
5. Tap the alert. Does the app open and say so? Close the app completely and do it once more.
6. Restart the phone and open the app. Does it still have its key?
7. Take a screenshot of the page. Then clean up: the app, the profile, Safari's website data, and the folder on the Mac.

| | Result | iOS version | Date |
|---|---|---|---|
| Alert arrived on the locked phone | | | |
| Tapping it opened the right page, app closed and open | | | |
| The camera read the QR code inside the app | | | |
| The key was still there after a restart | | | |

If no alert comes, stop there. The next thing to try is a certificate of your own, and the agent will tell you what that needs.

### Android (S2), about 10 minutes

Follow `tools/phone-android/s2/README.md`. In short:

1. On the Mac, start the test page, and get the certificate file to the phone by cable, Drive or mail. Install it as a CA certificate. Android warns you, and that's expected.
2. Open the address in Chrome, and press each button.
3. Install the app from the page's button or Chrome's menu. Did the menu say "Install" or "Add to Home screen"? Is it in the list of all apps? Only then is it a real app, not a shortcut.
4. Send three alerts: with the app open, with the phone locked, and with the app swiped away. Tap each one.
5. Clean up: remove the app, the site's data and notification permission, and the certificate (Trusted credentials → User, not "User credentials"), then the file and the folder on the Mac.

| | Result | Phone, Android and Chrome versions | Date |
|---|---|---|---|
| Alert arrived on the locked phone, and opened the right page | | | |
| Installed as an app, or only a shortcut | | | |

## Second sitting: the finished app, about 45 minutes for each phone

With version 0.1.0 as phone-15 built it: `dist/Office-Species-0.1.0-mac-universal.dmg` in the `phone` worktree, or make it again with `npm run dist:mac` on the same code. It's signed but not notarized, so use it on this Mac only. **It opens your real office** and brings it to 0.1.0 (the changelog says what moves, and what going back costs), so back up your office and `~/.office-species` first. Do it once for each phone. Use the guide (`docs/phone.md`) and nothing else, and note every place where it left you guessing.

| # | Do | Should happen | iPhone | Android |
|---|---|---|---|---|
| 1 | Follow the guide from the start, with the phone on mobile data at the end. Time it | You see the office within 10 minutes (A6) | | |
| 2 | Scan the desktop's QR code to pair | No typing, and the same four digits on both screens | | |
| 3 | Look at Home, a job, a question and an agent, in Japanese, at your usual text size | Easy to read, and nothing cut off (A1) | | |
| 4 | Turn on all alerts. Lock the phone. Let an agent ask a question, let one job fail and one be delivered | One alert each, with no names or titles. Each opens the right page (A7) | | |
| 5 | Give the phone both permissions on the Mac. Send the bear a small job from the phone | The job appears on both screens | | |
| 6 | Answer a question. Steer somebody. Pause and resume. Stop, and say yes | Each shows sent, accepted and applied. The Mac shows the same | | |
| 7 | Let an ask-first agent start on something, lock the Mac, and wait for its request. Read it on the phone, and allow it once | The agent goes on. The next request asks again (A13) | | |
| 8 | Lock the Mac again, wait for another request, and deny it | It isn't run | | |
| 9 | Lock the Mac, wait for a request, then unlock without answering | The terminal asks, and the phone says so (A14) | | |
| 10 | Put the Mac to sleep. Wake it. Quit the app. Start it again | The phone says which it was, and since when. Its buttons are off. Then it catches up (A9) | | |
| 11 | Close the app's window on the Mac. Walk out of your Wi-Fi and back | The phone reconnects both times without you doing anything (A21) | | |
| 12 | Leave the phone in your pocket for an hour, on mobile data, with the Mac locked and a job that will ask something | The alert comes, and you can answer it (A21) | | |
| 13 | Remove the phone on the Mac while it's connected. With the other phone, do it while that one is in airplane mode | The first says so at once, and the second when it's back (A5) | | |
| 14 | Remove the app and the certificate, as the guide says | Nothing is left in the phone's settings | | |

Also, on a real phone only:

| # | Do | Should happen | iPhone | Android |
|---|---|---|---|---|
| 15 | Turn on the screen reader (VoiceOver, TalkBack) and go through setup, Home, a job and a question | Read in the order on screen, every button by a name that makes sense. Note whether "‹" and "●" are read aloud | | |
| 16 | On the iPhone, open the address in Chrome and any other browser you use | Note what each does: whether it says to add the app to the Home Screen, and whether that works | | |
| 17 | Leave the app in the background for several hours, then come back | It reconnects at once, still paired, and never shows the old picture as connected | | |
| 18 | Install the app (Home Screen, or Chrome's menu) after pairing in the browser, and open it | Android: note whether it's already paired. iPhone: it asks you to pair in the app, and only there | | |
| 19 | On a Samsung phone, follow the guide in Samsung Internet | Note where "Add to Home screen" is, and whether pairing and alerts work | | |
| 20 | Make the system's text as large as you use it, and then as large as it goes | Note what grows and what doesn't. Nothing is cut off or scrolls sideways | | |
| 21 | Turn on TalkBack and open a request for approval. Swipe down through it to "Allow once", then stop on the time left and wait two minutes | The whole action is read before the buttons. "Allow once" is said to be off until the end has been reached, and a double tap then sends it. The time is read in minutes, not again every few seconds | | |
| 22 | On Android, with the Japanese on-screen keyboard, type in the box for the bear, an answer and a note. Press its Enter to pick a kanji, and again after it | The kanji is picked and nothing is sent. Another Enter only starts a new line | | |
| 23 | iPhone: press an alert switch and choose "Don't Allow". Then allow it in the Settings app, and press the switch again | The app says alerts aren't allowed and where to change it. Note where the Settings app has it (Notifications, or Apps). Afterwards the switch turns on | | |
| 24 | iPhone: with alerts on, get one of each kind with the app closed, in the background and in front (lock the Mac first; in front, nothing should arrive) | One alert each, never two. Tapping it opens the right page, also when the app was already open on another page | | |
| 25 | iPhone: turn the VPN off, wait for an alert, tap it, and turn the VPN on after the app has opened | The app connects and then goes to the page the alert was about | | |
| 26 | Look at the app icon's number while somebody is waiting, and after you've answered. Open the app with old alerts in Notification Center | The number follows who's waiting. Note whether opening the app clears the alerts | | |
| 27 | iPhone: with alerts on, turn them off in the Settings app, then open the app | Note what the switches say, and whether it says that alerts stopped | | |
| 28 | iPhone: after an update of iOS, or a few weeks of not opening the app, open its Settings | The switches are still on, or it says alerts stopped. Then alerts arrive again | | |
| 29 | Open a long approval with the screen reader on, and swipe to the end. Do it again while an identical second request arrives | The page reads in order, "Allow once" turns on as you reach the end, and a double tap sends it. Note whether focus stays on the button when the line above it arrives | | |
| 30 | Type a note or a request with the Japanese on-screen keyboard, and confirm a kanji with its key | Nothing is sent until you press the button | | |
| 31 | On an approval, with your text as large as you use it, scroll to the buttons while another request for the same thing arrives, and while it goes | The buttons stay where they are. Also try it while the page is still coasting after a flick | | |

Phone, system, browser and NetBird versions, and the date:

- iPhone:
- Android:

Keep the Mac from sleeping during steps 4 to 9, 11 and 12: a sleeping Mac sends nothing.

## On your Omarchy machine, 5 minutes

Only if you want approvals from the phone on Linux. In a container with Wayland the idle time was always 0 ([what was tried](../../architecture/phone-spike-s3.md#idle-time-on-linux)), so the app keeps approvals at the desk under Wayland, and Settings says so. This shows whether Hyprland is any different. In the app's folder:

```sh
cat > /tmp/idle.cjs <<'EOF'
const { app, powerMonitor } = require('electron');
app.whenReady().then(() => setInterval(() => console.log(powerMonitor.getSystemIdleTime(), powerMonitor.getSystemIdleState(5)), 1000));
EOF
npx electron /tmp/idle.cjs
```

Leave it alone for 20 seconds, move the mouse, then lock the screen for 20 seconds and look at what was printed. Ctrl+C ends it.

| | Result | Date |
|---|---|---|
| Idle time rises while you leave it alone, and drops when you come back | | |
| It knows when the screen is locked | | |

## Someone who reads Japanese

Look through the pictures of the phone's screens that phone-15 collects. Is anything stiff, unclear or cut off?

| Who | Result | Date |
|---|---|---|
| | | |
