# Phone setup: design

## 1. Purpose and status

**Status:** built, waiting for a real iPhone (P1, P2) and Android phone (P3). Designed 31 December 2026, for 0.2.0. Issue [#84](https://github.com/ginstrom/office-species/issues/84).

Connecting a phone works today, but you have to know to look in Settings → Phone, and then follow a separate guide. This adds a phone button to the top bar, and one guided setup that takes you from nothing to a phone that has been seen to work, with NetBird included.

It changes how [phone support](phone.md) is set up, and nothing about what a phone may do. Where this document says nothing, that design holds, its security rules above all.

**What was built differently,** 31 December 2026:

- **Nobody is asked whether the phone is for home only.** NetBird is suggested either way, so the answer changed nothing. Wi-Fi, another VPN and your own certificate are together under one line in step 2.
- **The pictures are drawn, not photographed** (`src/shared/phone/pictures.ts`). Their words come from the language files, so every language has its own, and the setup page needs no images. The guides keep the real screenshots.
- **The code isn't replaced between "check" and "pair".** An Android phone uses it as soon as it opens the page.
- **P1 to P3 weren't tried first.** The setup is what the real iPhone will be tried with. Every step also has a button, so a signal that never comes stops nobody.

## 2. Requirements

| ID | Requirement | Accepted when |
|---|---|---|
| R1 | A phone button in the top bar, with a tooltip and an accessible name | It's there in Japanese and English, and works from the keyboard |
| R2 | With no phone paired, it opens the setup. With one, it lists the phones, their connection and "Add a phone" | Both are shown by a demo |
| R3 | Nothing listens until the setup turns phone access on | Opening the button and the first screens opens no port and creates no phone folder |
| R4 | The setup asks which phone, and whether it's for home only. It shows only the steps for those answers | An iPhone never sees Android's steps, nor the other way round |
| R5 | One step on each screen, saying what to do on the computer and what on the phone | |
| R6 | It moves on by itself when the app can tell a step is done. It never claims to know what it can't | Section 5 says what each signal proves |
| R7 | If NetBird is connected, its address is used without a question | With NetBird and another VPN both connected, the setup takes NetBird's and goes on |
| R8 | With no VPN, it helps set up NetBird on both devices, and goes on when the address appears | |
| R9 | It covers the access rule for the two ports, and warns what turning off Default does | |
| R10 | The certificate steps are in the app, with pictures for each phone, in both languages | It works without the guide or the internet |
| R11 | It ends with a test of the connection, and of an alert if you want alerts | |
| R12 | You can stop and carry on later, also after a restart | |
| R13 | A step that doesn't work names itself and what to try | |
| R14 | Someone new sets up an iPhone and an Android phone without the guide | Two sittings, with notes on where they got stuck |

**Not included:** guided setup for other VPNs, getting a certificate for you, installing NetBird for you, changing your NetBird account, phones on extra floors, and Windows.

## 3. What there is now

| Fact | Where |
|---|---|
| Settings → Phone has four steps: address, trust, pair, confirm. Main does the work, and the window only asks | [`PhoneSection.tsx`](../../src/renderer/src/components/settings/PhoneSection.tsx), [`phone/index.ts`](../../src/main/phone/index.ts) |
| Without a VPN it links to the guide on GitHub | `GUIDE` in `PhoneSection.tsx` |
| Any address on a tunnel interface counts as a VPN, and the first in the list is suggested | [`addresses.ts`](../../src/main/phone/addresses.ts) |
| The setup page tells nobody that it was opened, or that the certificate was downloaded | [`setupPage.ts`](../../src/main/phone/setupPage.ts) |
| It's offered only on a VPN address. On ordinary Wi-Fi the certificate is saved to a file and sent by AirDrop or cable | Same, and Q4 in [the phone design](phone.md) |
| The phone app registers `/sw.js` whenever it's opened | [`main.tsx`](../../src/phone/main.tsx) |
| Alerts are sent only while you're away from the computer, so there's no way to try one while setting up | [`alerts.ts`](../../src/main/phone/alerts.ts) |
| The setup page's pictures are only in the guide. Android's are in English and the iPhone's in Japanese, with few exceptions | `docs/phone-android/`, `docs/media/phone-iphone/` |

Two things follow for the design:

- **A VPN address isn't enough.** A computer can be on a work VPN and NetBird at once, and the phone is on only one of them. So the setup looks for NetBird by name, and takes its address, not the first in the list.
- **An HTTPS request isn't proof of trust.** Someone can tap through the browser's warning, and then alerts and the installed app don't work. The setup needs a better sign (5.2).

## 4. What you see

### 4.1 The button

It sits between mute and the theme button, 28 px like its neighbours, and draws the same way.

| State | Look | Tooltip | Click |
|---|---|---|---|
| No phone paired | Phone outline | "Connect your phone" (「スマホをつなぐ」) | Opens the setup |
| Setup stopped partway | The same, with a small dot | "Continue connecting your phone" (「スマホの接続を続ける」) | Opens the setup where it stopped |
| Paired, none connected | Phone outline | "Phones" (「スマホ」) | Opens the list |
| Paired and connected | Filled phone | "Phones: 1 connected" (「スマホ：1台接続中」) | Opens the list |
| Phone access has a problem | Phone with "!" | What is wrong, in a few words | Opens the list, with the problem on top |

The list is a small panel: each phone's name, whether it's connected or when it last was, "Add a phone", and "Phone settings". With 5 phones, "Add a phone" is off and says why. On an extra floor there's no button, since those have no phone access.

Express setup ([#79](https://github.com/ginstrom/office-species/issues/79)) ends with "Connect your phone" and "Later", which open and skip the same setup.

### 4.2 The setup

A window over the office, with the step's name, how many are left, Back, and Close. Close always keeps your place. Each screen has two halves, **On this computer** and **On your phone**, and leaves out a half with nothing to do.

| # | Step | Shown | Done when |
|---|---|---|---|
| 1 | **Your phone.** iPhone or Android. At home only, or away too | Always | You answer |
| 2 | **Private network** (4.3) | Only when NetBird isn't connected and phone access is off | An address is chosen |
| 3 | **Certificate** (4.4) | Unless you use your own certificate | The phone is seen to trust it |
| 4 | **Pair.** The four digits and a name, as now | Always | You press Pair |
| 5 | **What it may do.** Look only, give instructions, answer approvals | Always | You choose. Look only is already selected |
| 6 | **Alerts** (4.5) | Always, and can be skipped | You say the test arrived, or skip |
| 7 | **Limit the phone to the office** (4.6) | Only with NetBird, and can be skipped | The phone connects again, or you skip |
| 8 | **Done.** What works, and what you skipped | Always | |

Before step 2, if this computer can't keep keys encrypted, the setup says what to install and stops there, as Settings does now.

**Step 5** uses the same two permissions and the same questions as Settings. It's there because a phone that can only look is a surprise after you've been promised you can answer from it.

**The access rule comes after pairing.** If it's wrong, nothing connects. Doing it last means you know it was working a minute ago, and the setup can tell you to turn Default back on.

### 4.3 Private network

The setup looks for addresses every 2 seconds while this step is open.

1. **NetBird is connected (5.1).** Its address is used, with no question, and this step isn't shown. The next step says "Using NetBird" and the address, with "Change" for anyone who wants another. This is also what happens when NetBird connects while the step is open.
2. **It isn't, and you want it away from home.** NetBird, in this order, each part marked done when it is:
   - Install it on the computer. The button opens NetBird's own page for Mac or Linux. The app doesn't download or run anything.
   - Connect and sign in. On Linux it shows `netbird up` with a copy button.
   - Install it on the phone: a QR code for the App Store or Google Play.
   - Connect on the phone, with **the same account**.
   - "I use another VPN" lists the other VPN addresses, for you to choose from. They are never taken by themselves.
3. **Home only.** It still suggests NetBird, and says why: on ordinary Wi-Fi you have to move the certificate file by hand, and if the router gives the computer a new address you have to set the phone up again. "Use my Wi-Fi" goes on with the local address.

Whether the phone is on the VPN can't be seen yet. The next step shows that, when the phone opens the setup page.

"Advanced" on this step holds what Settings has now: the full list of addresses, and your own certificate.

### 4.4 Certificate

The hardest part. Each phone gets its own small steps, one at a time, with a picture of the phone's screen in the app's language.

| iPhone | Android | The setup moves on when |
|---|---|---|
| Scan the QR code | Scan the QR code | The setup page is opened |
| Download, then Allow | Download, then Keep | The file is downloaded |
| Settings → Profile Downloaded → Install | Settings → search "CA certificate" → Install anyway | You press "Done", as nothing shows this |
| Certificate Trust Settings → turn it on | | The same |
| Scan the second QR code | Scan the second QR code | The phone is seen to trust the certificate |
| Add to Home Screen, open it, and scan again inside it | | The phone sends the code |

- The setup page shows the same small steps and pictures, so you can follow it on the phone alone.
- On Wi-Fi, the first two rows become "Save the file" and "Send it with AirDrop or a cable".
- The fingerprint stays on both screens, with one line on what to compare. It isn't something you have to confirm.
- **If the phone gets there but doesn't trust the certificate,** the setup says so, and goes back to the step that is usually missed: full trust on an iPhone, or "CA certificate" and not another kind on Android.

**Can a step be removed?** We looked at what would avoid the certificate:

| Way | Why not |
|---|---|
| Plain HTTP | No alerts, camera or installed app, and nothing to protect approvals outside a VPN |
| A name of ours with a shared certificate | Its key would be in every copy of the app, so anyone could pretend to be your office |
| A name of ours for each person | We'd be hosting something, and every office's name would be public |
| Tailscale's certificates | Good for Tailscale users, but needs Tailscale and publishes the name. It works today as "your own certificate" |
| An iPhone profile that is trusted at once | Only for managed phones |

So the steps stay, and the pictures, the order and the checks do the work.

### 4.5 Alerts

1. On the phone, open the app's settings and turn alerts on. The setup sees it.
2. Press **Send a test** on the computer, and lock the phone. The test goes 10 seconds later, so there's time to.
3. The setup asks "Did it arrive?". Tapping the alert answers that by itself.

If not, it lists what to check for that phone: notifications in the phone's settings, the internet, and Do Not Disturb or Focus. On Android it adds that a sleeping phone can get it late.

The setup says that real alerts come only while you're away from the computer. Under Wayland, where the app can't tell, it says that they may not come.

If S1 shows that iPhone alerts need your own certificate, this step says so on an iPhone and offers no test without one. **That's the only part of this design that waits for S1.**

### 4.6 Limit the phone to the office

NetBird lets every device reach every other until you change it. The step has the three parts from [the guide](../phone.md#netbird): two groups, a policy for TCP with the ports the app really uses, and turning off Default. A button opens NetBird's dashboard, and the ports have a copy button.

Before the third part, a warning: **turning off Default cuts off everything else that uses NetBird, unless it has a policy of its own.** Someone who uses NetBird for other things is told to skip this until those policies exist.

Then the setup waits for the phone to connect again. After a minute without it, it says to turn Default back on. This proves that the office still works. It doesn't prove that the rest is blocked, and the screen says so.

### 4.7 When something doesn't work

| Seen | Said |
|---|---|
| Setup page not opened after 60 seconds | Is the phone connected to the VPN, with the same account? Does the computer's firewall allow the port? With the `ufw` line on Linux |
| Setup page closed after its 10 minutes | A button for a new one |
| Phone arrives, trust not seen in 10 seconds | The trust step, as in 4.4 |
| The code runs out, or is wrong | As now: a new one by itself |
| The address goes away | "NetBird isn't connected on this computer". It goes on when it's back |
| A port is taken | As now, and the new number is used everywhere in the setup |
| The computer sleeps | On waking, the same step, with a new code or page |

## 5. Technical design

### 5.1 Finding NetBird

`src/main/phone/netbird.ts`, Electron free, with the way to run a program handed in.

```ts
export type NetBird =
  | { state: 'missing' }
  | { state: 'installed' }                      // there, but not connected, or it wouldn't say
  | { state: 'connected'; address: string };
export function lookForNetBird(run: RunFile, platform: string): Promise<NetBird>;
```

- It looks for the program at fixed paths, and never through a shell or the person's `PATH`: `/usr/local/bin`, `/opt/homebrew/bin` and `/Applications/NetBird.app` on a Mac, `/usr/bin`, `/usr/local/bin` and `/home/linuxbrew/.linuxbrew/bin` on Linux.
- It runs only `netbird status --json`, with a 3 second limit and 1 MB of output at most, and reads only `daemonStatus` and `netbirdIp`. NetBird 0.86.0 gives `"Connected"`, and an address with its mask (`100.x.y.z/16`). NetBird's documentation has the flag but not these names, so anything unexpected counts as `installed`.
- The address must also be one of this computer's own, from `listAddresses`. NetBird's answer only names an address. It never adds one.
- The other fields name your other devices. They are never kept, logged or shown.
- It runs only while step 2 is open.

If it fails altogether, the step is shown, and an address can be chosen by hand.

### 5.2 What the app can tell

| Signal | From | Proves | Doesn't prove |
|---|---|---|---|
| `page` | `GET /`, `/ios` or `/android` on the setup page | The phone is on the network, and the port is open | |
| `file` | `GET` of the certificate file there | It was asked for | That it was kept or installed |
| `reached` | `GET /` on the HTTPS server | The phone got there | Trust: a warning can be tapped through |
| `trusted` | `GET /sw.js` on the HTTPS server | The browser accepts the certificate, since it refuses a service worker otherwise | |
| Paired, connected, alerts on | `PhoneState`, as now | What it says | |
| `opened` | The phone's `opened` message with the test's ID | The alert arrived and was tapped | |

**These signals only move the setup's screens. None of them lets a phone in or gives it a permission.** Pairing stays as it is: a code, four digits and your press.

- A signal counts only while the setup is open, and only from an address with no paired phone connected. Once the setup page has been used, it has to come from the same address as that.
- The refusal of `/sw.js` is documented for Chrome. **For Safari it has to be tried on a real iPhone** (P1 below). If Safari asks for it anyway, `trusted` isn't used there: the setup goes on when the phone sends the code, and `reached` with no code after 60 seconds shows the help for trust.

### 5.3 Contracts

Added to `src/shared/phoneDesk.ts`:

```ts
export type GuideStep = 'phone' | 'network' | 'certificate' | 'pair' | 'permissions' | 'alerts' | 'limit' | 'done';
export type GuideSignal = 'page' | 'file' | 'reached' | 'trusted';

/** Kept so the setup can go on later. It holds no code, key or address. */
export interface PhoneGuide { kind?: 'ios' | 'android'; away?: boolean; step: GuideStep; phone?: string }

// PhoneState gains, for the window that has the setup open:
//   signals: GuideSignal[];
//   test: { phone: string; state: 'waiting' | 'sent' | 'opened' | 'failed' } | null;
```

| Call | Does | Refuses |
|---|---|---|
| `phone:network` | Answers `{ addresses: PhoneAddress[]; netbird: NetBird }` | Extra floors |
| `phone:testAlert` `{ id }` | Sends one test to that phone after 10 seconds | An unknown phone, alerts off or stopped, or a test in the last 10 seconds |

- `PhoneGuide` is `phoneGuide` in the app's config, because the phone folder must not exist before phone access is on (R3). An unknown value is dropped, and the setup starts at step 1. Finishing, "Remove everything" and "Reset & start over" clear it.
- **On opening again,** what is true wins over what was saved: with no phone access it goes no further than step 2, and with the saved phone gone, no further than step 3.
- Every call has the same check for the app's own windows as the rest (`allowed`).

### 5.4 The test alert

It goes through the same sender, keys, endpoint check and format as the others, with fixed text of its own (`native.phone.alerts.test`) that names nothing. It has no row in the outbox, isn't tried again, and lives 60 seconds at the push service. It ignores the rules about being away and the app being in front, because you've just asked for it. Nothing else may use this path. Its ID is kept in memory, so that `opened` can be recognised, and it opens the phone's home page.

### 5.5 Parts

| Part | Change |
|---|---|
| `components/phone/PhoneButton.tsx`, `PhoneList.tsx`, `PhoneGuide.tsx`, and a file for each step | New |
| `components/phone/guideSteps.ts` | New, and without React: which step comes next, from the answers, the state and the signals. This is where the tests are |
| `PhoneSection.tsx` | Loses its four steps, and "Turn on" opens the setup. Keeps the phones, permissions, the setting for Codex and helpers, the record and Remove everything. The address form moves to "Advanced" in step 2 |
| `App.tsx` | The button, and the setup's place. Nothing more |
| `main/phone/netbird.ts`, `signals.ts` | New |
| `main/phone/setupPage.ts`, `server.ts` | Report requests to `signals.ts`. The setup page also serves its pictures |
| `main/phone/index.ts`, `alerts.ts` | The two calls, and the test alert |
| `docs/phone.md` and the two phone guides | Start with the button. They keep the manual steps for reference |

The setup and Settings use the same ownership as now: one window has the setup open, and closing it ends the code and the setup page.

**Pictures.** 14 of them at most, in Japanese and English, from a simulator and an emulator with the fixture's made-up office. At most 60 KB each, in the app and on the setup page, from the same files. Other languages get the English ones. The setup page's content rule gets `img-src 'self'` and nothing else, and still has no script.

### 5.6 Privacy and safety

- The store QR codes and NetBird's pages open only when you press or scan. The setup itself makes no request to the internet, except for the test alert.
- Links are fixed `https` addresses in the code: `netbird.io`, `docs.netbird.io`, `app.netbird.io`, `apps.apple.com` and `play.google.com`.
- The setup page is still offered only on a VPN address, for 10 minutes.
- No signal, address or NetBird detail goes in a log.

## 6. Checking it

| ID | Check | Covers |
|---|---|---|
| T1 | Unit: every path through `guideSteps.ts`, with each phone, VPN, Wi-Fi, own certificate, a second phone, and coming back at each step | R2, R4, R6, R12 |
| T2 | Unit: `netbird.ts` with missing, disconnected, connected, slow, huge and broken output, and an address that isn't this computer's | R7, R8 |
| T3 | Unit: signals from a paired phone, another address, or with the setup closed don't count. No signal changes the phones or permissions | R6 |
| T4 | Unit: no port, folder or keychain use before step 2 is finished | R3 |
| T5 | Unit: the test alert's refusals, that it's sent once, and that ordinary alerts keep their rules | R11 |
| T6 | `tools/demo-phone.cjs`: the button's states, and the whole setup in Japanese and English with a scripted phone, NetBird missing and then connected | R1, R2, R5, R8, R9, R10 |
| T7 | Each row of 4.7, in the demo or a unit test | R13 |
| T8 | Keyboard only, and with the pseudo-locale | R1, R5 |
| T9 | A new person, with a real iPhone and a real Android phone, and no guide | R14 |

**Try first, before building the steps that need them:**

| # | Question | Needs | If not |
|---|---|---|---|
| P1 | Does Safari leave out `/sw.js` when the certificate isn't trusted, and ask for it when it is? | The real iPhone, in the same sitting as S1. The simulator can give a first answer | The fallback in 5.2 |
| P2 | Do alerts arrive on a real iPhone (S1)? | The real iPhone | The end of 4.5 |
| P3 | Does Chrome on a real Android phone behave as documented for P1? | The Android phone | The same fallback |

## 7. Order of work

1. P1 to P3, with the test pages we have.
2. `signals.ts`, `netbird.ts`, the test alert and the contracts, with T2 to T5.
3. `guideSteps.ts` and the screens, with T1.
4. The button, the list, and the move out of Settings.
5. The pictures, the setup page and the guides.
6. The demo, then T9.

Only the alerts step waits for S1. The rest can start now.

## 8. Decisions made here

| Decision | Why |
|---|---|
| Use NetBird's address without asking, and no other VPN's | The user's decision, 31 December 2026. Another VPN may be a work one that the phone isn't on |
| Suggest NetBird for home use too | Ordinary Wi-Fi is the harder way |
| The access rule comes last | It can break a connection you haven't seen working yet |
| The app only opens NetBird's pages | Installing needs an administrator, and it's their installer |
| One setup, not one in Settings as well | Two would drift apart |
| A step for permissions | Otherwise the phone can only look, and it isn't clear why |

**Nothing here needs an answer before work starts.** P1 and P2 need the iPhone.
