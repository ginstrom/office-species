# Office Species on an iPhone

See what your office is doing from your iPhone, over your own network, with nothing hosted.

The names below are as iOS 27.2 showed them in Apple's iPhone simulator, except the Japanese ones for the website data
in "Remove it". Nothing here has been tried on a real iPhone yet. The pictures show a made-up office.

## What you need

- An iPhone and your computer on the same network, or on the same VPN.
- The setup open on your computer: press the phone button at the top of the window, then iPhone. It shows these same
  steps, one at a time.

## Set it up

You do this once. There are five parts, and the second is easy to forget. Alerts and instructions come after, and are
optional.

### 1. Get the certificate

Your computer makes a certificate of its own, so the phone has to be told to trust it. How the certificate gets to the
phone depends on the address your computer uses. The computer shows the certificate's fingerprint either way.

**If you set up phone access with your own certificate,** there's nothing to install. Skip parts 1 and 2.

**On ordinary Wi-Fi** there's no setup QR code. Save the certificate to a file from the setup on your computer,
send the file to the iPhone with AirDrop or by cable, and open it there. Then carry on at **Install** in part 2. Sending
the file has not been tried yet.

**On a VPN address** the computer shows a setup QR code. Scan it with the Camera app. The page has a download button,
the steps, and the fingerprint. Tap 「証明書をダウンロード」 ("Download the certificate"), then **Allow** (「許可」).
The setup page closes after 10 minutes, or as soon as pairing finishes. If it doesn't open, open the setup step on the
computer again for a new QR code.

![The setup page](media/phone-iphone/setup.jpg)

### 2. Install it, then trust it

These are two separate things.

**Install.** Open the Settings app and tap **Profile Downloaded** (「ダウンロード済みのプロファイル」), then
**Install** (「インストール」), and Install again each time it asks. iOS calls the profile "Not Signed" (「未署名」).
That's expected: it holds your computer's certificate and nothing else.

![The profile, before installing](media/phone-iphone/profile.jpg)

**Trust.** Go to Settings → General → About → **Certificate Trust Settings** (「一般」→「情報」→「証明書信頼設定」), turn
on **Office Species** followed by your computer's address, and tap **Continue** (「続ける」).

![Full trust turned on](media/phone-iphone/trust.jpg)

If you skip this, the profile shows as installed, but Safari refuses the office's address and says the connection isn't
private (「接続はプライベートではありません」). Don't tap through it: turn the switch on.

![Safari refusing the address](media/phone-iphone/untrusted.jpg)

### 3. Add it to the Home Screen

Scan the pairing QR code with the Camera app. Safari opens and tells you to add the app first. It doesn't use the code.

In Safari, tap **…** → **Share** → **View More** → **Add to Home Screen** (「…」→「共有」→「表示を増やす」→
「ホーム画面に追加」). Leave **Open as Web App** (「ウェブアプリとして開く」) on, and tap **Add** (「追加」).

![Add to Home Screen in the share sheet](media/phone-iphone/add.jpg)

A page opened inside another app, such as a chat app, can't be added. Open the address in Safari.

### 4. Pair

Open **Office Species** from the Home Screen. Tap "Scan the QR code" (「QRコードを読み取る」), allow the camera, and
point it at the pairing QR code on your computer. If the camera can't be used, type the eight digits shown there.
A code works once, for two minutes.

The phone shows four digits. Check that your computer shows the same ones, then press Pair there.

![The four digits to compare](media/phone-iphone/digits.jpg)

### 5. Done

| Japanese | English |
| --- | --- |
| ![The office in Japanese](media/phone-iphone/home-ja.jpg) | ![The office in English](media/phone-iphone/home-en.jpg) |

The office is in the language your computer uses. The text follows your iPhone's text size.

The line by the office's name says how the connection is. When it isn't "Connected", what you see may be old.

## Turn on alerts

**No alert has been seen to arrive on an iPhone yet.** Apple's simulator can't get them, so only the asking and the
refusals below have been tried.

In the app on the Home Screen, open Settings. Under **Alerts** (「通知」), press the switches for what you want to hear
about: someone needs an answer, a job didn't work out, a job is delivered. iOS asks once. Choose **Allow** (「許可」).

<img src="media/phone-iphone/alerts-ask.jpg" width="270" alt="iOS asking whether Office Species may send notifications, in Japanese">

An alert is sent while the computer's screen is locked, or nobody has touched it for 2 minutes, and not while the app is
in front on your phone: if somebody is still waiting for an answer when you leave the app, it comes then. It says only
what kind of thing happened, with no names or details. Tapping it should open the
app on the page it's about. The number on the app's icon is how many are waiting for you.

**If you chose not to allow**, the app says notifications aren't allowed, and iOS won't ask again. Open the Settings
app, **Notifications** (「通知」), **Office Species**, and turn on **Allow Notifications** (「通知を許可」). The
simulator has it under **Apps** (「アプリ」) → **Office Species** → **Notifications** instead. Then press the switch in
the app again.

If the app says alerts couldn't be turned on, check that the iPhone has internet (Apple's push service is used) and
press the switch again.

## Give instructions and answer approvals

A paired phone can only look. To let it act, open Settings, then Phone on the computer, and find the phone in the
list:

- **Can give instructions:** ask the boss for something, answer questions, send an agent a note, pause, resume and
  stop, and go on with a job that was cut off.
- **Can answer approvals:** allow or deny when an agent asks to run a command or the like. What you allow runs on
  your computer.

Nothing is sent by the keyboard's Return or 確定 key, also when it picks a kanji. You press the button. The app says
how far each instruction got. Without a connection the buttons are off, and nothing is saved to send later. What you've
typed stays in the box while you use another app.

### Approvals

The phone can answer a Claude Code agent at any time, and Codex and helpers while you're away from the computer, or always
if you [choose that](phone.md#approvals). A request waits only for a few minutes. The page shows how long is left.

Read what will be done, to the end. **Allow once** (「一度だけ許可」) turns on when the line that marks the end has stayed
on your screen for a moment, and a second has passed. Flicking past it doesn't count. If it stays off, scroll back until you can see that line. If what's asked
changes while you read, it turns off again. **Deny** (「拒否」) can be pressed at once.

| Japanese | English |
| --- | --- |
| ![An approval in Japanese, scrolled to the end of the command](media/phone-iphone/approval-ja.jpg) | ![An approval in English](media/phone-iphone/approval-en.jpg) |

It follows your iPhone's text size, up to the largest, where a long command takes many screens. With pinch zoom, the
end line has to be in the part you can see. VoiceOver hasn't been tried.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| Safari says the connection isn't private | Turn on full trust (part 2) |
| "Add it to the Home Screen first" | You're in Safari. Open the app from the Home Screen |
| "This browser can't be used" | You're inside another app's browser. Open the address in Safari |
| "That code is wrong or has expired" | Make a new code on the computer |
| "Can't connect", or "Last contact" and a time | Check that the computer is awake, the app is running, and both are on the same network or VPN |

If the computer's address changes, it makes a new certificate. Do parts 1 and 2 again, and remove the old profile (see
below for telling them apart).

## Remove it

1. On the computer, remove the phone under Settings, then Phone.
2. On the iPhone, touch and hold **Office Species** on the Home Screen and tap **Delete Bookmark**
   (「ブックマークを削除」), then **Delete** (「削除」). This deletes what the app saved, too.
3. Settings → General → **VPN & Device Management** (「一般」→「VPNとデバイス管理」) → **Office Species** → **Remove
   Profile** (「プロファイルを削除」). This takes the trust with it. With your own certificate there's no profile.
4. Settings → Apps → Safari → Advanced → Website Data, and delete your computer's address.

**If there's more than one Office Species profile,** they all have that name in the list. Open one and tap **More
Details** (「詳細」). The certificate there is called **Office Species** followed by the computer's address, with the date
it expires. Tap it: the **SHA-256** fingerprint (「指紋」) is near the bottom. The profile in use now has the fingerprint
your computer shows. Remove the others.

**To check that it's gone:** VPN & Device Management lists no Office Species profile, and there's no Office Species
switch under Certificate Trust Settings. Don't go by Safari: it can still show a copy of the page that it kept, until
step 4.
