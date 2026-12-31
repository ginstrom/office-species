# Office Species on your phone

See what the office is doing and who's waiting for you, and answer from your phone. It goes over your own network. We
host nothing, there's no account with us, and there's no app from a store: the phone opens a web app that your computer
serves.

This is new in 0.1.0. It has been tried on one real Android phone, and on an iPhone only in a simulator.
[What hasn't been tried](https://github.com/ginstrom/office-species/issues/57) is listed.

- [What the phone can do](#what-the-phone-can-do)
- [Set it up](#set-it-up)
- [NetBird: reach your computer from anywhere](#netbird)
- [Approvals](#approvals)
- [What leaves the computer](#what-leaves-the-computer)
- [A lost or stolen phone](#a-lost-or-stolen-phone)
- [What this doesn't protect against](#what-this-doesnt-protect-against)
- [Known limits](#known-limits)
- [Remove it all](#remove-it-all)

## What the phone can do

A paired phone can **look**: who's waiting for you, the jobs and their history, each agent's state, and the open
questions. It can't see terminals, transcripts, diffs or your files.

Two more things are off until you allow them for that phone, on the computer:

- **Can give instructions:** ask the boss for something, answer questions, reply to the boss when he's stopped to
  ask you something, send an agent a note, pause, resume and stop, and go on with a job that was cut off. A job you send while one is cut off waits for it, and says so:
  go on with the old one, or close it on the computer.
- **Can answer approvals:** allow or deny when an agent asks to run a command or the like. **What you allow runs on
  your computer, as you.** This needs the permission above too.

It can also send you **alerts** when someone needs an answer, a job didn't work out, or a job is delivered. On an
iPhone, no alert has been seen to arrive yet.

Up to 5 phones can be paired. Each command says how far it got. Nothing is stored to be sent later: without a
connection the buttons are off.

## Set it up

**Press the phone button at the top of the window** (「スマホをつなぐ」, or Settings, then Phone) and choose your phone. The
setup shows one step at a time and goes on by itself when it sees your phone do something. You can close it and go on
later.

1. **The network.** If [NetBird](#netbird) is connected on the computer, its address is used. If it isn't, the setup helps
   you install it on both. "Use another VPN, my Wi-Fi, or my own certificate" has the other ways. Wi-Fi works at home only.
2. **The certificate.** The phone has to be told to trust your computer. This is the longest part. The pages for
   [iPhone](phone-iphone.md) and [Android](phone-android.md) have pictures of each screen.
3. **Pairing.** Scan a QR code, compare four digits, and give the phone a name.
4. **What the phone may do.** Only looking is chosen until you say otherwise.
5. **A test alert,** which you can skip.
6. **With NetBird, a rule** that lets the phone reach only the office, which you can skip too.

If your computer's firewall asks, allow incoming connections. Two TCP ports are used: **47820** for the office, and
**47821** for the page the first QR code opens (VPN only). On Linux, if you use ufw,
`sudo ufw allow 47820:47821/tcp` should open them; this hasn't been tried.

Two things to know before you start:

- **The computer has to be awake.** A sleeping computer sends nothing. Settings → Phone links to the setting that keeps
  it awake while agents work.
- **The office has to be open.** While the computer still asks which office to open, or its window is closed with no agent running, nobody works. The phone says so,
  and what you sent is delivered once you open it.
- **The address stays.** The certificate is for one address. If you choose another, every phone has to trust and pair
  again. A VPN address doesn't change when you move, which is another reason to use one.

**On Linux,** the app needs a keyring (gnome-keyring or KWallet), unlocked, to keep its keys encrypted. Without one,
phone access can't be turned on.

## NetBird

[NetBird](https://netbird.io) is an open source VPN. It gives your computer and your phone private addresses that work
from anywhere, without opening anything to the internet. You need a NetBird account, or a server of your own. The names
below are from NetBird's documentation as of December 2026.

**1. Install it on the computer** ([macOS](https://docs.netbird.io/get-started/install/macos),
[Linux](https://docs.netbird.io/get-started/install/linux)), and connect: press **Connect** in its app, or run
`netbird up`. Sign in when the browser opens.

**2. Install it on the phone** ([iPhone](https://docs.netbird.io/get-started/install/ios), the app is **NetBird P2P
VPN**; [Android](https://docs.netbird.io/get-started/install/android)). Sign in to the same account, connect, and let
the phone add the VPN when it asks. It has to be connected whenever you use Office Species away from home.

**3. Press the phone button** in Office Species. It finds NetBird's address and uses it. Settings → Phone shows it under
"Listening at", with the port after it, usually 47820. The setup page uses 47821. If something else has either port, the app takes
another and shows it; use the numbers it shows.

**4. Allow only the phone to reach only those two ports.** A new NetBird account lets every device reach every other on any
port, through a policy called **Default**. In the NetBird dashboard:

1. On **Peers**, open your phone and, under **Assigned Groups**, give it a group such as `phone`. Give your computer
   another, such as `office`.
2. Under **Access Control → Policies**, **Add Policy**: Source `phone`, Destination `office`, Protocol **TCP**, Ports
   **47820** and **47821** (or the ports your app shows), and Direction from source to destination only.
3. Turn off **Default**, with its switch in the **Active** column. Until you do, the new policy changes nothing.

If you use NetBird for other things, they lose their access when Default goes. Write the policies they need first
([NetBird's guide](https://docs.netbird.io/manage/access-control/manage-network-access)).

**Don't use NetBird's Reverse Proxy for this.** In its HTTP mode it
[ends the encryption at NetBird's proxy](https://docs.netbird.io/manage/reverse-proxy), which could then read and
**change** what passes, approvals included. It also puts the office on the public internet. It isn't supported.

## Approvals

You can answer from the phone whether or not you're at the computer. How it works depends on who asks.

- **A Claude Code agent's own question** (the boss's too) shows in the terminal and on the phone. The first answer counts.
- **Codex, and the helpers a Claude Code agent starts,** can't show their question in both places: while the phone can
  answer, their terminal shows nothing. So the phone gets it only while you're **away**: the screen is locked, or nobody
  has touched the keyboard or mouse for 2 minutes. When you come back, it goes to the terminal within about a second.
  What they asked while you were there stays there, even if you then leave.
- **To answer those from the phone at any time,** turn on "Also answer Codex and helpers from the phone while I'm at the
  computer" in Settings → Phone. A card in the app then shows what is asked, and you press "Answer in the terminal"
  on it each time you want to answer at the computer.
- **Alerts come only while you're away.** At the computer, open the app on the phone to see what's waiting. Lock the
  screen when you leave, and alerts can come at once.
- **Typing in a Claude Code agent's terminal while it asks** can take the question off the phone, if the key could be an
  answer. So can Claude Code not saying within 20 seconds that its question is on screen.
- The phone has 9 minutes to answer, counted from when the agent asked. After that the terminal asks, as usual.
- **Codex may give up sooner.** After a few minutes (we saw about 2 to 3) its turn can end while the phone is still
  asking. Allow still runs the command then. But Codex shows no prompt for it any more: if you come back, the 9 minutes
  run out or new work reaches the agent first, the request is dropped and nothing runs. The phone and the computer say
  so, and you ask the agent again. Codex's screen may list the command as run even so.
- A "stopped waiting" notice can only be cleared from the computer, or by the agent asking the same thing again.
- **"Always allow" at the terminal leads to one more question.** The next time an agent starts in that project, the app
  shows you the new rule, because agents can write that file too. The agent doesn't start, and its work waits, until you
  answer at the computer. The phone can't answer this one.

While a request waits for the phone, every page of the app says so at the top, with a link to it. A job whose agent is
waiting, for the phone or at the computer, says so. When the app knows that this job is what waits, it says it in place
of how far it got, and a job asked after it says it comes next.

**When the boss doesn't take what you sent,** because something at the computer is holding him, the job and the home
page say so after half a minute, and the phone alerts you under the usual rules. Look at the computer: a prompt, a
half typed line or an open menu in the boss's terminal are the likely reasons. The app never answers a prompt to get
your message in. Closing a job doesn't answer or dismiss anything in a terminal either.

**In Claude Code, an agent writes its own "done" or "can't be done" report without asking.** Only that: a new file
in its own outbox, written with the Write tool, addressed to you, about a job that is its to report. It may say which file
the result is in, which the app only ever shows in its folder. A web address or any other field is asked about, and so
is anything else, as before. Your own deny and ask rules still hold. Codex agents are
asked as before.

**When the boss stops and the job isn't finished,** the job says it's waiting for you, with the last thing he said, on
the phone and on the computer. It counts as someone needing an answer, so it alerts like one. Reply from the phone, and it goes on as
the same job. So does what you type in the boss's terminal when he ended on a question in the last 30 minutes and you've asked for
nothing since. Otherwise what you type is a new request, as before. It shows a few seconds after his turn ends, and
only when nothing else would move the job: no agent on a piece of it, no background task or scheduled wake of the
boss's own, and no message waiting for him. He doesn't have to have asked anything. If he finished and forgot to say
so, or just answered you in the terminal, the job waits the same way. Read what he said, then tell him it's done, or
close the job on the computer.

Silence is never a yes. A timeout, an error, a lost connection, a restart or turning phone access off all leave the
question in the terminal.

**What a phone can answer:** commands, file changes and MCP tools in Claude Code (and its Monitor tool), and commands,
patches and MCP tools in Codex. We tried these with Claude Code 2.1.358 and Codex 0.180.0. Everything else, such as a
multiple choice question or a plan to approve, stays at the computer, and so does anything that can't be shown whole.

**On Linux,** the app can't see that the screen is locked. Under X11 the 2 minutes of no input work. **Under Wayland**,
which includes Hyprland and most current desktops, the app can't tell that you're away, so alerts may not be
sent, and Settings says so. You can still answer Claude Code agents from the phone. For Codex and helpers, turn on the
setting above.

## What leaves the computer

| Who | Learns |
| --- | --- |
| Apple or Google, only with alerts on | That your phone got a message, when, its size, and your computer's internet address. The text is encrypted, and names nothing: "Someone needs an answer" |
| NetBird, or your VPN | Which devices connect and when, not what they say. NetBird can be hosted by you |
| Public certificate logs, only with your own certificate | The name in it |
| Us | Nothing |

On the phone, the app keeps its key and the last view it saw, without the contents of approvals. What an agent wrote is
checked for things that look like keys and passwords, which are hidden. That check knows common shapes only.

## A lost or stolen phone

1. On the computer, open Settings, then Phone, and remove it. It's cut off at once, and gets no more alerts.
2. **Restart the app and look at the list again.** See the next part for why.
3. A phone that's offline keeps what it last saw until it connects again. Its screen lock is what protects that.

## What this doesn't protect against

The app runs as you, and so do your agents. Anything that can write the app's data folder can do the following. Claude
Code agents are denied that folder and Codex's sandbox stops writes there, but an agent that asks and is allowed, or
one running without those limits, is not stopped.

- **Bring back an old list of phones.** Putting back an older copy of `phone/secrets.json` brings back, at the next
  start, a removed phone, or an old permission or key, as the copy had them. It does nothing while the app is running.
  After removing a lost or stolen phone, restart the app and check the list.
- **Turn phone access on.** `phone/office.json` isn't encrypted. Changing it can switch phone access on, or move it to
  another private address of this computer, from the next start. It can also switch on the setting that lets the phone
  answer Codex and helpers while you're at the computer. That can't pair a phone or give one a permission.
- **Add a phone, where the keyring is open to your programs.** On Linux it's usual that any program of yours can read
  an unlocked keyring. Such a program can seal what the app can, and so add a phone of its own.

An agent that can operate your screen can press the app's buttons, pairing included.

The app has no Face ID or fingerprint step. Your phone's lock is what stands between somebody holding it and your
approvals.

## Known limits

- **Little tried on real phones.** One Android phone over NetBird: pairing, giving work, alerts for approvals,
  allowing and denying, and answering the bear. The NetBird policy above hasn't been tried. No real iPhone has been,
  no iPhone alert has been seen to arrive, and neither VoiceOver nor TalkBack has been listened to.
- **Some questions that opened while you were at the computer stay there:** those from Codex or a helper, unless the
  setting for them is on, and any asked more than 9 minutes before. Until you answer one at the computer, that agent waits, and if it's the boss, what
  you send him from the phone waits too.
- **Android alerts can be late.** When the phone is deep asleep (Doze), alerts wait until it wakes. On the emulator,
  even urgent ones did.
- **Android can switch alerts off without the app knowing.** If you turn Chrome's notifications off in Android's
  Settings, the switches still look on.
- **On Android, the app may only be a shortcut.** On the emulator Chrome made a shortcut, not an installed app. With
  the largest system text, Chrome 124 enlarged the running text but not the headings or links. Text you've typed is
  lost if Android closes Chrome altogether. [More about Android](phone-android.md)
- **Some MCP tools stay at the computer.** A name that looks like a key is hidden, and then the request can't be shown
  whole. That happens when "sk-" is followed by 16 or more letters, digits, `-` or `_`, counting the tool's name after
  it: for example, the tools of a server called `task-manager` or `desk-booking`.
- **A question with a hidden part can't be answered from the phone.** If something in it looks like a password or a
  key, the phone shows it with that part hidden, and you answer at the computer.
- **Once a request is gone,** the page can show why an earlier prompt of the same agent went to the computer.
- **Codex as the boss** doesn't say what it has running in the background, so a job can show as waiting for you while
  a command of its own is still going. Other engines may not send what was last said.
- **Only the first office.** Extra floors aren't shown.
- **Only the text in Japanese and English was written with care.** The other languages' text for the phone is a draft
  that nobody who reads them has checked.

## Remove it all

On the computer, Settings, then Phone, then **Remove everything** (「すべて削除」). This deletes the paired phones, the
keys, the certificates and the record of commands, and turns phone access off.
**Reset & start over** (「リセットして最初から」) does the same, since it starts the whole app over.

Then on each phone, remove the app and the certificate: [iPhone](phone-iphone.md#remove-it),
[Android](phone-android.md#remove-it).
