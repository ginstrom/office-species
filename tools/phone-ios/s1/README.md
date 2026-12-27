# S1: an iPhone, tested for real

Twenty minutes. The iPhone and the Mac are on the same Wi-Fi. Nothing is paid for.

## On the Mac

```sh
cd <this repository>          # until it's merged: the phone-ios worktree
caffeinate -i node tools/phone-ios/s1/serve.cjs --address $(ipconfig getifaddr en0)
```

Allow incoming connections if macOS asks. It prints an address, a QR code and a
certificate file, `~/.office-species-s1/office-species-<address>.mobileconfig`,
and then everything the phone reports. Leave it running.

## On the iPhone

The names below are as iOS 27 showed them in the simulator.

1. AirDrop the `.mobileconfig` file to the iPhone. The folder is hidden;
   `open -R <file>` in another terminal shows the file in Finder. It holds no
   secret.
2. Settings → **Profile Downloaded** → Install, and Install again each time it
   asks. It calls the profile unverified, because it isn't signed. That's
   expected.
3. Settings → General → About → **Certificate Trust Settings** → turn on
   "Office Species <address>" → Continue. Without this step the profile is
   installed but not trusted, and Safari still refuses the page.
4. Scan the QR code with the Camera app. In Safari: "…" → Share → View More →
   **Add to Home Screen**, with "Open as Web App" on. Open "S1 test" from the
   Home Screen.
5. Go down the page and press each button.
   - Alerts: allow them, then lock the phone and wait. Tap the alert. Does the
     app open and say so? Close the app completely and do it once more, then
     once with the app open.
   - Badge: press the button and look at the icon.
6. Restart the phone, open the app, and check section 3: is the key still there?
7. Take a screenshot of the page.

If no alert comes, stop there and say what section 5 shows.

## Clean up

1. iPhone: delete the "S1 test" app.
2. iPhone: Settings → General → VPN & Device Management → "Office Species test
   <address>" → **Remove Profile**. If the Mac's address changed between runs
   there is one for each address: remove every one.
3. iPhone: Settings → Apps → Safari → Advanced → Website Data → delete the
   address.
4. Mac: Ctrl+C, then `rm -rf ~/.office-species-s1`.
