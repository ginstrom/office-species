# Office Species on an Android phone

See who's waiting and what's being done from your phone, over your own network. Nothing is hosted anywhere.

This is a first version, tried on an Android 15 emulator with Chrome 124. It hasn't been tried on a real phone yet.
The pictures show a made-up office.

## Before you start

- Use **Chrome**. Firefox isn't supported, and neither is a browser that opens inside another app, such as from a chat.
- The phone needs a screen lock: Android asks for it when you install a certificate.
- The phone and the computer are on the same network, or the same VPN.
- On the computer, press the phone button at the top of the window, then Android. The setup shows these same steps, one at
  a time.

## 1. Get the certificate

Your computer isn't on the public internet, so the phone has to be told to trust it. How the certificate gets to the
phone depends on the address your computer uses. The computer shows the certificate's fingerprint either way.

**If you set up phone access with your own certificate,** there's nothing to install. Skip parts 1 and 2.

**On ordinary Wi-Fi** there's no setup QR code. Save the certificate to a file from the setup on your computer
(**Save for Android**, 「Android用に保存」), send the file to the phone by cable or in another way you trust, and carry
on at part 2. Sending the file has not been tried yet.

**On a VPN address** the computer shows a setup QR code. Scan it and tap **Download the certificate**. The setup page
closes after 10 minutes, or as soon as pairing finishes. If it doesn't open, open the setup step on the computer again
for a new QR code.

<img src="phone-android/setup-page.png" width="270" alt="The setup page in Chrome, with the download button, the steps and the fingerprint">

The setup page isn't encrypted, so Chrome says the file can't be downloaded securely. Tap **Keep**. You check the
fingerprint afterwards, which shows that you got the right file.

<img src="phone-android/keep-file.png" width="270" alt="Chrome asking whether to keep the downloaded file">

If Android then says "Install CA certificates in Settings", tap **Close**.

## 2. Install it as a CA certificate

Android will warn you that your data won't be private, and afterwards keeps a notice that the network may be
monitored. That's what it says for any certificate you add yourself. This one can only vouch for **your computer's one
address**: Chrome refuses it for any website. Your computer keeps the key that could sign for that address, so only
add it for a computer of your own.

1. Open Settings and search for **CA certificate**. On a Pixel it's under Security & privacy, More security & privacy,
   Encryption & credentials, Install a certificate. Other makers arrange this differently, so search for "certificate".
2. Choose **CA certificate**, not "VPN & app user certificate" or "Wi-Fi certificate".

   <img src="phone-android/ca-certificate.png" width="270" alt="The three kinds of certificate, with CA certificate first">

3. Tap **Install anyway**, unlock, and choose `office-species.crt`.

   <img src="phone-android/warning.png" width="270" alt="Android's warning that your data won't be private">

4. Check it: search Settings for **Trusted credentials**, open the **User** tab and tap "Office Species" with your
   computer's address. Its SHA-256 fingerprint must match the one on your computer. If it doesn't, tap Uninstall.

   <img src="phone-android/trusted-credentials.png" width="270" alt="Trusted credentials, User tab, with the Office Species certificate">

## 3. Pair

Scan the second QR code and open it in Chrome. The phone shows four digits. Check that they're the same as on the
computer, then press Pair on the computer. If the camera can't be used, type the 8-digit code.

<img src="phone-android/pairing.png" width="270" alt="Four digits on the phone, to compare with the computer">

<img src="phone-android/home.png" width="270" alt="The office on the phone, in Japanese: who's waiting and the open jobs">

## 4. Keep it on the Home screen

This is optional. In Chrome's menu, tap **Install app** or **Add to Home screen**, whichever it shows, and follow what
it asks. Android may then show the icon and ask once more: tap **Add to home screen**.

<img src="phone-android/install.png" width="270" alt="Chrome asking whether to install Office Species">

On the emulator Chrome made only a shortcut, whose icon has a small Chrome mark. It opened without an address bar, and
there was no pairing again. A real phone may get a real app, which is also in the list of all apps. That hasn't been
tried yet, including whether you have to pair again in it.

## 5. Turn on alerts

In the app, open Settings. Under **Alerts**, press the switches for what you want to hear about: someone needs an
answer, a job didn't work out, a job is delivered. Android may ask twice, once for the site and once for Chrome.
Choose **Allow** both times.

<img src="phone-android/alerts.png" width="270" alt="The three alert switches in the app's settings, in Japanese, all on">

An alert arrives while the computer's screen is locked, or nobody has touched it for 2 minutes. It doesn't arrive
while the app is in front on your phone: if somebody is still waiting for an answer when you leave the app, it comes
then. It says only what kind of thing happened, with no names or details. Tap it
and the app opens on the page it's about. Opening the app clears its alerts.

<img src="phone-android/alert-locked.png" width="270" alt="An alert on the locked screen, saying that a job didn't work out">

Alerts go through Google's push service, so the phone needs the internet. On the emulator they arrived with the app
in the background, with the screen locked, after Chrome was swiped away, and after a restart once the phone had been
unlocked. When the emulator was forced into Android's deep sleep, they waited until it woke. That hasn't been tried
on a real phone.

**If you were asked and said no**, or you press a switch and the app says notifications aren't allowed:

- Tap the icon left of the address in Chrome, then **Permissions**, then **Reset permissions**, and press the switch
  again.
- If that doesn't help, open Android's Settings, **Apps**, **Chrome**, **Notifications**, and turn them on.

**If the switches are on and nothing arrives**, check that same Android screen for Chrome. The app can't tell that
notifications were turned off there, and goes on showing the switches as on.

Android lists each site's alerts inside Chrome's notification settings, under the computer's address. That's where to
change the sound. By default it's the phone's notification sound, without vibration.

## 6. Give instructions and answer approvals

A paired phone can only look. To let it act, open Settings, then Phone on the computer, and find the phone in the
list:

- **Can give instructions:** ask the boss for something, answer questions, send an agent a note, pause, resume and
  stop, and go on with a job that was cut off.
- **Can answer approvals:** allow or deny when an agent asks to run a command or the like. What you allow runs on
  your computer.

Nothing is sent by the keyboard's Enter key, also when it picks a kanji. You press the button. The app says how far
each instruction got. Without a connection the buttons are off, and nothing is saved to send later.

What you've typed stays in the box while you use another app, and when the page is loaded again. If Android closes
Chrome altogether in the meantime, which it may do to save memory, the text is gone.

<img src="phone-android/agent.png" width="270" alt="An agent's page in Japanese, with resume, stop and a box for a note">

### Approvals

The phone can answer a Claude Code agent at any time, and Codex and helpers while you're away from the computer, or always
if you [choose that](phone.md#approvals). A request waits only for a few minutes. The page shows how long is left.

Read what will be done, to the end. **Allow once** turns on when the line that marks the end has stayed on your screen
for a moment, and a second has passed. Flicking past it doesn't count. If it stays off, scroll back until you can see that line. If what's asked changes while you
read, it turns off again. **Deny** can be pressed at once.

<img src="phone-android/approval.png" width="270" alt="An approval in Japanese: the command, the line marking its end, what it means, and the two buttons">

This also works with the largest text size, with pinch zoom (the end line has to be in the part you can see) and with
TalkBack, which gets there as you swipe through the page. TalkBack was tried only on the emulator, and nobody has
listened to it.

## Remove it

1. In the app, open Settings and tap **Forget this office**. On the computer, remove the phone.
2. Take the icon off the Home screen (or uninstall the app).
3. In Chrome, open Settings, Site settings, All sites, your computer's address, and delete its data.
4. In Android's Settings, search for **Trusted credentials**, open the **User** tab, tap the Office Species
   certificate and tap **Uninstall**. Use this screen: uninstalling under "User credentials" leaves it trusted. If
   your computer's address has changed, there may be more than one.
5. Delete `office-species.crt` from Downloads.

**To check that it's gone**, look at the User tab of Trusted credentials: nothing from Office Species is left. Opening
the old address proves nothing by itself, because Chrome can show the app's saved pages until you've done step 3.
