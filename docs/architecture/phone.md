# Phone support: architecture brief

**Status:** proposed, 26 December 2026. Three decisions are the user's (section 8). None of them stops the design from starting. The iPhone spike S1 must pass before the iPhone track builds alerts.

**Covers:** [#15](https://github.com/ginstrom/office-species/issues/15) (read-only pairing and alerts) and [#16](https://github.com/ginstrom/office-species/issues/16) (control and approvals), for 0.1.0. The phone must agree with the desktop on recovered jobs ([#9](https://github.com/ginstrom/office-species/issues/9)) and engine features ([#8](https://github.com/ginstrom/office-species/issues/8)).

## 1. Context

The phone answers three questions: what's running, who needs me, and where's the result. With a separate permission, it can also act.

**Decided by the user:** test on iPhone and Android. Two agents build the two platforms in parallel on a shared core. Use something open source, such as NetBird, to reach the computer from away.

**Assumed, not confirmed:** the phone app is a web app served by the desktop, with no app store.

What shapes the structure:

| Force | Consequence |
|---|---|
| Web push and service workers need HTTPS the phone trusts | Something has to give a private computer a trusted certificate |
| A control device can approve commands on this computer | Pairing, revocation and replay matter more than convenience |
| Agents run as the same user and can write the office's files | The phone list and permissions can't be plain config, or an agent could pair itself |
| The project has no hosting, by [design](../designs/office-species.md) | No relay, accounts or push gateway of ours |
| The window can be closed while agents work | The phone can't depend on state that only the window has |
| Upstream syncs conflict in `main/index.ts` and `main/hive.ts` | New code goes in new files, with thin wiring |

## 2. Current architecture

Inspected at `5e15e1a`.

- **Main process.** `src/main/index.ts` wires everything. The office core (hive, terminals, hooks) loads no Electron and reaches its host through `src/core/host.ts`.
- **Jobs.** `src/shared/jobs.ts` and `src/main/jobHistory.ts` own the history, saved in `jobs.json`. Events have a rising `seq`, and `since(seq)` catches a client up. Recovered jobs have `stopped`, and `src/main/goOn.ts` checks for a live worker, the folder and the session before going on.
- **Questions on cards.** `hive.answerQuestions` in `src/main/hive.ts` changes one exact entry and returns `gone` if it was answered or rewritten. **The notice that tells the agent about the answer is sent by the window** (`src/renderer/src/components/askMeActions.ts`), not by main.
- **Engine approvals.** There's no approval queue. The prompt appears in the agent's terminal. Neither engine's `PermissionRequest` hook is registered. `src/main/control.ts` says slow approval was left to the native prompt on purpose.
- **Controls.** `ControlRegistry` holds pause, steer and halt, applied at the next hook. It's in memory only. Main announces when a steer lands (`hive:steerLanded`), but not when a halt does.
- **Who needs you.** The count beside the clock is computed by the window from its own store (`useGlance.ts`) and sent to main.
- **Engine features.** `src/shared/engineFeatures.ts` answers `available`, `needs-setup`, `unavailable` or `unknown` for `resume`, `approvals`, `stop` and others.
- **Remote actions.** `src/main/realtimeActions.ts` is the precedent: a thin, attributed layer over existing functions, with tiers and forbidden targets enforced in main.
- **Secrets.** `src/main/sealedStore.ts` keeps values encrypted and bound to a name and a use, because agents can write the file.
- **Public tunnel.** `src/main/tunnel.ts` uses tunnelmole for webhooks. Its service sees the traffic, so the phone must not use it.
- **Lifecycle.** Closing the window hides it while terminals run. By default the Mac can still go to sleep (`syncKeepAwake` in `index.ts`), and quitting stops everyone.
- **Extra floors** are separate processes with their own offices.

Two gaps follow. "Who needs you" and "answer a question" partly live in the window, and engine approvals have no path in the app at all. Both need work in main before any phone screen.

## 3. What we checked

"Tested" means I ran it on 26 December 2026 in throwaway emulators: iOS 27.2, and Android 15 with Chrome 124. The page was served from a private IP address with a certificate from our own test authority (CA).

| Claim | Result | Basis |
|---|---|---|
| iOS Safari registers a service worker under a CA we added, on an IP address | Yes. The CA was added with `simctl`, not by hand | Tested |
| Android Chrome does the same with a CA installed by hand in Settings | Yes | Tested |
| Android Chrome receives a real web push on that page | Yes. Google's service returned 201, and the notification appeared | Tested in a tab, not an installed app |
| A key that can't be exported can be saved in the phone's browser | Yes, on both | Tested |
| iOS enforces a name limit on the CA the user installs | Yes. It refused a certificate that broke the limit | Tested |
| Android Chrome enforces that limit | **No.** It accepted the same bad certificate | Tested, Chrome 124 |
| Android Chrome enforces the limit on an intermediate CA | Yes | Tested |
| iPhone web push needs a Home Screen app and a tap to allow it. No Apple developer account is needed | Yes | [WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/). `PushManager` was also missing in a Safari tab |
| iOS needs a second step to trust a CA, in Certificate Trust Settings | Yes | [Apple](https://support.apple.com/en-us/102390) |
| Chrome accepts CAs the user added, and requires public logging only for public ones | Yes | [Chrome Root Store](https://chromium.googlesource.com/chromium/src/+/main/net/data/ssl/chrome_root_store/faq.md), [CT policy](https://chromium.googlesource.com/chromium/src/+/main/net/docs/certificate-transparency.md) |
| NetBird names such as `mac.netbird.cloud` work everywhere | **No.** On macOS and phones they resolve only if a nameserver is configured. Addresses always work | [NetBird DNS](https://docs.netbird.io/manage/dns) |
| NetBird's proxy always reads the traffic | **No.** It does in HTTP mode. Its TLS mode passes the encrypted connection through | [NetBird proxy](https://docs.netbird.io/manage/reverse-proxy) |
| Claude Code and Codex can take an approval from a hook | Yes. `PermissionRequest` returns allow or deny, and no answer leaves the normal prompt. The default timeout is 600 seconds | [Claude Code](https://code.claude.com/docs/en/hooks), [Codex](https://developers.openai.com/codex/hooks) |

Still unproven: web push in an iPhone Home Screen app under our CA. Everything around it passed, but that exact combination needs S1.

## 4. Options

### How the phone reaches and trusts the computer

| Option | For | Against |
|---|---|---|
| **A. Any private network, with the app's own limited CA** | Works with NetBird, Tailscale or home Wi-Fi. No account, domain or hosting. Nothing is public. Keeps working if you change VPN | Installing a CA takes several steps and shows a frightening warning on Android. The phone trusts something new |
| **B. Your own certificate files** (your domain with DNS-01, or `tailscale cert`) | Nothing to install on the phone. The name can point at the VPN address | Needs a domain and its DNS token, or Tailscale. The name goes in public logs. Something must renew it |
| **C. NetBird's reverse proxy** | No VPN app on the phone. Trusted certificate included in HTTP mode | Beta. The address is public. HTTP mode lets the proxy read and change traffic, including approvals. TLS mode needs B's certificate anyway |
| **D. Native or wrapped apps** | Smoothest install and best notifications | Two store releases or TestFlight. Native push needs a sender key we can't ship in an open source app, so it needs a relay we'd host |
| **E. A page on public hosting that connects to the computer with a pinned certificate** (WebTransport) | No CA and no domain | Whoever controls that site can send code that controls your computer. Needs an HTTP/3 server in the app. Both browsers [list support](https://github.com/mdn/browser-compat-data/blob/main/api/WebTransport.json), but we haven't tried it |

A and B differ only in where the certificate comes from. C in TLS mode is B with a different route. D and E change who has to be trusted, or who has to run a server.

### Approvals

| Option | Tradeoff |
|---|---|
| **Hold the engine's `PermissionRequest` hook while the phone decides** | A documented route in both engines, tied to one waiting request. Needs new hook wiring, and falls back to the terminal |
| Type the answer into the terminal | No new hooks, but a changed prompt could receive the wrong key. Rejected |
| Leave approvals to each vendor's own remote control | No work, but it isn't one office on the phone, and it doesn't satisfy #16 |

## 5. Decision

**Recommended: A by default, with B as an alternative certificate source.** The app doesn't know or care which VPN is in use. It binds to one address the user picks, and serves the web app there. NetBird is the VPN we document and test.

**The engine's hook carries approvals**, and the terminal remains the fallback.

This rules out, for 0.1.0: store apps, a relay, a public address by default, the tunnelmole tunnel, raw terminals, and controlling extra floors. C in HTTP mode is unsupported, and the setup guide should say why.

If S1 fails, first try the iPhone with option B. If that works, the iPhone needs B for alerts and Android can stay on A. If it doesn't, bring D or E back to the user.

Going back is cheap. The state, command and alert modules don't depend on the certificate, so a native app could use the same protocol later. Phones do have to pair again if the address changes, because a web app belongs to its address.

## 6. Structure

Everything below is proposed.

```text
 iPhone / Android                      Office Species, main process
┌──────────────────┐   HTTPS + WSS   ┌──────────────────────────────┐
│ web app          │◄───────────────►│ PhoneServer ── DeviceStore   │
│  shared screens  │  over NetBird,  │   │        └── OfficeCert    │
│  ios │ android   │  other VPN, LAN │   ├─ OfficeView (read)       │
└────────▲─────────┘                 │   └─ CommandGate (write)     │
         │                           │        ├─ ApprovalDesk ◄─ hooks
  Apple / Google push ◄──encrypted───┤ AlertOutbox                  │
                                     └──────────────────────────────┘
```

| Component | Place | Owns |
|---|---|---|
| **Protocol** | `src/shared/phone/` | Message types, validation, version number, limits. No I/O |
| **PhoneServer** | `src/main/phone/server.ts` | HTTPS, WebSocket, static files, session checks, rate limits. Off by default |
| **OfficeCert** | `src/main/phone/cert.ts` | Creating or loading the certificate, and renewing it |
| **DeviceStore** | `src/main/phone/devices.ts` | Invitations, phones, permissions, push subscriptions, revocation |
| **OfficeView** | `src/main/phone/view.ts` | The one read model for phones, built from existing owners |
| **Attention** | `src/core/attention.ts` | Who needs you, worked out in main. The desktop count uses it too |
| **CommandGate** | `src/main/phone/commands.ts` | Permission, expiry, duplicates, outcomes, record |
| **ApprovalDesk** | `src/core/approvals.ts` | Approvals waiting now, for the desktop and the phone |
| **AlertOutbox** | `src/main/phone/alerts.ts` | Which alerts are due, sent or no longer needed |
| **Phone web app** | `src/phone/` | Shared screens, with `platform/ios.ts` and `platform/android.ts` |
| **Desktop settings** | renderer, new files | Turning it on, pairing, permissions, revoking, the action record |

None of the core modules import Electron. The phone web app is a separate Vite build that shares locales, fonts and art but never the preload bridge. `index.ts` only constructs and connects these modules.

### Contracts

**Connection.** One WebSocket carries everything. The phone signs the server's one-time challenge with its device key. It then receives the protocol version, office ID, run ID (new each time the app starts), server time, permissions and a full snapshot. After that come numbered updates. A gap or a new run ID means a new snapshot. A full snapshot is affordable because at most 100 jobs are kept.

**Snapshot.** It holds attention items, jobs with their events, agents' names and states, engine features, pending approvals, and pause or halt state. It never holds terminal output, transcripts, memory, secrets or file contents. Free text goes through `redactSecrets`. File results show their path but can't be opened.

**Commands.** Each has an ID made by the phone, a target with the version the phone saw, and an expiry. The actions are: send to the bear, reply to a question, steer, pause, resume, stop, go on with a stopped job, and answer an approval. Nothing else is accepted.

**Three stages**, as #16 asks:

| Stage | Means |
|---|---|
| Sent | It left the phone. The phone doesn't know more |
| Acknowledged | The office saved it, and will run it at most once |
| Applied, refused, or unknown | The effect was seen, it was turned down with a reason, or the app stopped halfway |

| Action | Applied when |
|---|---|
| Send to the bear, or reply | The message or answer is saved. When he reads it is shown separately, from the job's history |
| Steer | The hook reply carrying it was written. The signal exists today |
| Stop | A hook returned the halt. This signal is new |
| Pause, resume | The registry changed. A tool that's already running isn't interrupted |
| Go on | `GoOn` succeeded. Its problems come back as choices, and choosing a folder stays on the desktop |
| Approval | The decision was written to the engine's waiting hook |

**Engine features** decide what's offered, using #8's answers unchanged. `approvals` or `stop` that isn't `available` appears with its reason, not as a working button.

**Two things move to main** so both screens share one path: answering a question together with its notice, and working out who needs you. The window then calls the same functions.

### Data

| Data | Where | Note |
|---|---|---|
| Phones, permissions, push subscriptions, CA key, push key | Sealed, in the app's data folder | Never in the office folder or `config.json`. If the OS can't encrypt, pairing is refused |
| Command record | App's data folder | Written before the effect. Keeps device, action, target and outcome |
| Alert outbox | App's data folder | Written before sending |
| Pending approvals | Memory only | They die with the hook that's waiting |
| Device key | Phone, not exportable | |
| Last snapshot | Phone | So stale data can be shown when the computer is asleep |

### New dependencies

- `web-push` 4.0.0 (MPL-2.0), for standard encryption and signing. It delivered the tested message.
- A certificate builder, because Node can't create certificates. The candidate is `@peculiar/x509` 3.1.0 (MIT). It asks for Node 20.19 or later and is an ES module, so S4 has to try it in Electron 32. `node-forge` 1.4.5 is the alternative.
- `qrcode` 1.5.4 (MIT), for the setup address.

The WebSocket server is `ws`, already in the app.

## 7. Cross-cutting concerns

### Certificates

- The app makes a root, uses it once to sign an intermediate, and **discards the root's key without writing it to disk**. The phone installs the root.
- The intermediate is limited to the one chosen address, or name, and to servers. It signs a certificate that the app renews.
- The limit must be on the intermediate because Android Chrome ignored it on the root. We put it on the root as well, for iOS. A stolen intermediate key can then impersonate only this office.
- iOS refuses server certificates valid for more than [825 days](https://support.apple.com/en-us/103769). We use 397 or fewer.
- With B, the app reads a certificate chain and a key from paths the user gives, and reloads them when they change. It doesn't talk to DNS providers.

**Getting the root onto the phone is the weakest moment.** An attacker who swaps it gets a CA the phone trusts for everything. So:

- Over a VPN, the phone downloads it from a setup page that's open only during pairing. The VPN already encrypts and authenticates that connection.
- On ordinary Wi-Fi, recommend AirDrop or a cable. The desktop shows the fingerprint to compare.
- The guide also says how to remove it, on both platforms.

### Pairing and permissions

1. On the desktop, the user turns phone access on, picks an address and sets up trust.
2. The phone opens the address and installs the web app.
3. The desktop shows a code: single use, two minutes, five tries. The user types it **inside the installed app**, because an iPhone Home Screen app keeps its own storage.
4. The phone makes its key pair and sends the public half.
5. The desktop names the phone and asks the user to confirm. It gets read access only.
6. Control is a separate switch per phone, on the desktop, with its own confirmation. A phone can't ask for it.

Revoking closes the connection at once, deletes the push subscription, cancels alerts and refuses anything not yet acknowledged. It can't erase what an offline phone has already saved, and the settings should say so.

### Threats

| Threat | Answer |
|---|---|
| Someone else on the VPN or Wi-Fi | They see a login shell with no data. Everything else needs a device key |
| A malicious website in the phone's browser | Strict `Host` and `Origin` checks, no cookies, and a strict content policy |
| An agent on this computer | Phone records are sealed, and pairing and control need the desktop window. An agent that can operate the desktop's screen can already press its buttons |
| A lost phone | Phone lock, then revoke. Offer the option of asking for Face ID or a fingerprint before approving; the design decides |
| Text from an agent or a web page | Shown as plain text. Links open only if they're `https` |
| A command captured and sent again | One-time challenges, command IDs, expiry and target versions |

### At most once

- CommandGate saves a command as acknowledged **before** running it. The same ID always gets the saved answer.
- If the app dies in between, the outcome is **unknown**, and it's never run again by itself.
- Commands expire in 30 seconds by the server's clock. The phone never queues them offline, and doesn't use background sync.
- After a dropped connection the phone asks what happened to the ID. It doesn't send a new one.
- Limits on IDs kept must outlast the expiry by a wide margin. An unknown ID that has expired is refused.
- Whoever answers first wins, on either screen. The other sees who answered, and when. The existing `gone` answer does this for questions.
- Stop asks for confirmation. Killing a process, deleting and hiring aren't offered.

### Approvals

- ApprovalDesk gives each waiting hook its own ID and a digest of the engine, agent, folder, tool and complete input. An answer must match both.
- It answers only on the connection that asked. If that connection closes, the approval is gone.
- Only "allow once" and "deny" exist. The phone can't add permission rules or edit the action.
- If the whole action can't be shown, because it's too long or `redactSecrets` would change it, it can only be answered at the desk.
- Claude's own questions and plan approvals, which need edited input, also stay at the desk. So do requests that don't fire the hook, such as Claude's sandbox network prompts.
- A timeout, an error or no answer returns **no decision**, and the engine shows its own prompt. It never becomes an allow.
- Hooks are held only while a phone with control is paired, for less than the engine's own timeout. The desktop shows the same request with "Answer in the terminal", which lets go at once. Codex's current hook program gives up after 5 seconds, so it needs a longer path for this event.

### Alerts and what leaves the machine

Alerts are off until the user turns them on, per phone, for decisions, failures and final delivery.

| Who | Learns |
|---|---|
| Apple or Google | That this phone got a message, when, how big, and the computer's IP address. Not the text, which is [encrypted to the phone](https://www.rfc-editor.org/rfc/rfc8291) |
| NetBird or another VPN service | Which devices connect and when. Not the contents. NetBird can be self-hosted |
| Certificate logs, only with B | The name in the certificate |
| Us | Nothing |

- The text is general: "Someone needs an answer," in the chosen language. Task names, agents and paths are left out, even though the message is encrypted, because it shows on the lock screen.
- The message carries an opaque ID. Tapping it opens the job after reconnecting.
- One event makes one alert per phone, saved before sending. A retry checks that it's still needed. A shared tag replaces an earlier copy on the phone.
- Use the [declarative format](https://webkit.org/blog/16535/meet-declarative-web-push/), so an iPhone shows the alert even if our script fails. Android's service worker reads the same message.

### Failure and recovery

- **Sleep:** nothing is sent while the computer sleeps, including alerts. The phone shows last contact and marks data stale after two missed heartbeats. On waking, the office sends only alerts that still matter. The app should point to the existing setting that keeps the Mac awake.
- **Quit or crash:** agents stop. The new run ID makes the phone take a new snapshot, where cut-off jobs are marked as stopped.
- **Address gone** (VPN off): the server waits for it to return, and never falls back to every interface.
- **Old web app after an update:** the page is fetched from the office first. A version mismatch reloads it, and disables commands until it matches.
- **Phone access can't start:** the desktop says so, and agents carry on.

The log records connections, refusals, command outcomes and push results. It never records codes, keys, subscriptions or message text.

## 8. Decisions for the user

| # | Decision | Recommendation | The tradeoff |
|---|---|---|---|
| 1 | How the phone comes to trust the computer | The app's own CA, with your own certificate as an option | The CA costs a few minutes and an Android warning, once per phone. A domain avoids that, but needs DNS access and publishes a name |
| 2 | Confirm: a web app, not store apps | Web app for 0.1.0 | No store account, review or relay. Installing is less smooth, and iPhone alerts depend on adding it to the Home Screen |
| 3 | Whether the phone may answer engine approvals in 0.1.0, or only questions on cards | Include approvals, "once" or "deny" only | It's the riskiest part and needs new hook wiring, but #16 asks for it. Without it, ask-first agents still stop until you're at the desk |

**For the designer to settle:** exact expiry and heartbeat times, whether approvals ask for Face ID, and all wording.

## 9. Building it

### Two tracks on one core

Core comes first, and freezes the protocol before the tracks start.

| | Shared core (one agent) | iPhone track | Android track |
|---|---|---|---|
| **Owns** | `src/shared/phone/`, `src/main/phone/`, `src/core/`, shared screens in `src/phone/`, desktop settings, locale files, `tools/phone-fixture` | `src/phone/platform/ios.ts`, `tools/phone-ios/`, `docs/phone-iphone.md` | `src/phone/platform/android.ts`, `tools/phone-android/`, `docs/phone-android.md` |
| **Builds** | Everything that isn't about one platform | Certificate profile and trust steps, Home Screen install, alert permission, badge, safe areas, waking from background | CA install steps, app install or shortcut, alert permission and channels, back button, waking from background |
| **Tests on** | Node tests and a desktop browser | Its own simulator, iOS 27.2, then a real iPhone | Its own emulator, Android 15 with Play services, then a real phone |

- The seam is one interface, `PhonePlatform`: install state and steps, asking for alerts, badge, and returning to the foreground. Core ships a plain browser version, so neither track waits for the other.
- `tools/phone-fixture` runs the real server with a scripted office and no agents or model cost. It can drop connections, sleep, revoke and change a request.
- Tracks don't edit shared files. They ask core for a change, which goes in before either depends on it.
- Emulators need their own names and ports. The `ky-*` Android devices and the "Kanji" simulators belong to another project.

Order: spikes, then core for #15, then both tracks in parallel, then core for #16 and both tracks again. #16's core can start while the tracks work on #15.

### Spikes

| # | Question | Where | If it fails |
|---|---|---|---|
| **S1** | Does a Home Screen app under our CA subscribe and receive a push? Check hand-installed trust, that pairing survives relaunch, and that `navigate` opens the job | iOS simulator, then **a real iPhone**. We found no documentation that the simulator supports web push, so a simulator failure alone proves nothing | Try option B, then ask the user |
| **S2** | Can Chrome install the app from a private address, or only make a shortcut? Google's server builds the installed package, and may not reach the icons. Repeat push with a current Chrome | Android emulator, then a real phone. Push itself passed in a tab | Use a shortcut. Alerts don't need an install |
| **S3** | While a `PermissionRequest` hook waits, does the terminal show its prompt? What happens if someone answers there, or interrupts? Can Codex wait minutes? | Real Claude Code 2.1.358 and Codex 0.180.0. Uses a little paid model time | Show the request on the desktop too, or hold for less time. As a last resort, approvals stay at the desk |
| **S4** | Can the certificate library make the limited chain inside packaged Electron 32? | Mac and Linux | Use `node-forge` |
| **S5** | Does NetBird on both phones reconnect after switching between Wi-Fi and mobile data? | Real phones. An emulator can't show this | Document it, or test Tailscale |

S1 and S2 belong to the platform tracks and can run first. S3 and S4 belong to core. The test in section 3 already covers Android's CA, service worker and push delivery.

### Rollout

Phone access is off by default, so nothing changes for anyone who doesn't turn it on. Moving question answers and attention into main does change the desktop, and should ship first with its own tests. Turning phone access off closes the port and keeps the paired phones. Removing it all deletes keys and phones too. An older version of the app ignores the new files.

Update the main design's scope when this ships: it lists remote access among the things we leave out.

## 10. Risks

| Risk | Early sign | Response |
|---|---|---|
| The CA steps are too much for people | Someone new can't finish setup in 10 minutes | Lead with option B, or reconsider D or E |
| Apple or Google stop honoring installed CAs for web apps | A platform beta fails the S1 or S2 check | Option B is already there |
| An engine changes its approval hook | The release checklist from #8 fails | The terminal prompt remains |
| Phone and desktop disagree | A test compares both after a restart, and during an approval | Both read the same functions in main |
| `index.ts` grows and upstream syncs hurt | More than wiring appears in the diff | Move it to the phone modules |
