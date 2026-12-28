# S2: an Android phone, tested for real

Ten minutes. The phone and the Mac are on the same Wi-Fi. Nothing is paid for.

## On the Mac

```sh
cd <this repository>          # until it's merged: the phone-android worktree
ipconfig getifaddr en0        # this Mac's address, used below
caffeinate -i node tools/phone-android/s2/serve.cjs --address <that address>
```

Allow incoming connections if macOS asks. It prints an address, a QR code and a
certificate file, `~/.office-species-s2/office-species-<address>.crt`, and then
everything the phone reports. Leave it running.

## On the phone

1. Get the certificate file into the phone's Downloads. Send it over a cable, or
   to yourself by Drive or mail; with wireless debugging on, `adb -s <phone>
   push <file> /sdcard/Download/`. It holds no secret. Don't serve it over plain
   HTTP.
2. Settings, search "certificate" → **Install a certificate** → **CA
   certificate** → Install anyway → unlock → pick the file. (On a Pixel: Security
   & privacy → More security & privacy → Encryption & credentials.) Android warns
   that your data won't be private. That's expected, and this certificate can
   only vouch for this one address. Its SHA-256 fingerprint, under Trusted
   credentials → User, matches the one on the Mac.
3. Scan the QR code with the camera and open it **in Chrome**.
4. Go down the page. Answer the questions; press each button.
   - Install: use the page's button or Chrome's ⋮ menu. An app is in the list of
     all apps and its icon has no small Chrome logo. A shortcut also opens
     without an address bar, so that alone says nothing. A real app can take a
     minute to appear.
   - Then carry on in the installed app (close the Chrome tab).
   - Alerts: allow both questions, Chrome's and Android's. Press the button three
     times and, within 15 seconds each time: stay in the app; lock the phone;
     swipe the app away from recent apps. Tap each alert.
   - Restart the phone, open the app, and check section 3.

## Clean up

The settings names here and above are a Pixel's. Other makers word and arrange
them differently: search Settings for "certificate".

1. Phone: hold the "S2 test" icon → Uninstall (or remove it, if it's only a
   shortcut).
2. Phone: Chrome → ⋮ → Settings → Site settings → **Notifications** → the
   address → turn it off or remove it.
3. Phone: Chrome → ⋮ → Settings → Site settings → All sites → the address →
   delete the data and permissions. If Chrome wasn't allowed to send
   notifications before this test, turn that off too: Settings → Apps → Chrome →
   Notifications.
4. Phone: Settings → search "trusted credentials" → **User** tab → Office Species
   → **Uninstall**. Not "User credentials": uninstalling there leaves it trusted.
   If the Mac's address changed between runs there may be several "Office
   Species" certificates: remove every one (and do steps 2 and 3 for each
   address).
5. Phone: delete the file from Downloads (and from Drive or mail).
6. Mac: Ctrl+C, then `rm -rf ~/.office-species-s2`.
