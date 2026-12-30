# Contracts between steps

What one step makes and another uses, in one place. Task files cite the labels. Once a step has landed, its code is the reference, and this file has to match it. If one has to change, change it here and tell whoever uses it.

Additions to the design's types are marked `// added`.

## P1. Protocol: `src/shared/phone/protocol.ts` and `limits.ts`

*Made by 04. Used by everything.*

```ts
export const PHONE_PROTOCOL = 5;   // 2: the `reply` stage, events `asks` and `resumed`, the `reply` command. 3: reason `not-taken`. 4: reason `office-closed`. 5: refused `paused` and `gated`
export type PhoneKind = 'ios' | 'android' | 'other';
/** Reading needs neither. 'approve' is only given together with 'command'. */
export type Permission = 'command' | 'approve';
export type AlertKind = 'decision' | 'failure' | 'delivery';

export type FromOffice =
  | { t: 'hello'; v: number; office: string; run: string; nonce: string; lang: string }          // lang added
  | { t: 'no'; why: 'code' | 'auth' | 'full' | 'declined' }                                      // added
  | { t: 'pairing'; check: string }
  | { t: 'paired'; device: string; name: string }
  | { t: 'welcome'; time: number; can: Permission[]; n: number; snapshot: PhoneSnapshot;
      alerts: { key: string; kinds: AlertKind[]; stopped: boolean } }                            // alerts added
  | { t: 'update'; n: number; change: Change }
  | { t: 'beat'; time: number }
  | { t: 'outcome'; id: string; stage: Stage; reason?: RefusedWhy; detail?: OutcomeDetail }
  | { t: 'open'; alert: string; need?: string; job?: string }                                    // added
  | { t: 'bye'; why: 'quit' | 'sleep' | 'off' | 'removed' | 'replaced' | 'version' };

export type FromPhone =
  | { t: 'auth'; device: string; sig: string }
  | { t: 'pair'; code: string; publicKey: string; platform: PhoneKind }
  | { t: 'command'; id: string; expires: number; do: Command }
  | { t: 'ask'; ids: string[] }
  | { t: 'alerts'; kinds: AlertKind[]; subscription: PushSubscriptionJSON | null }
  | { t: 'opened'; alert: string }                                                               // added
  | { t: 'front'; visible: boolean };

export type Command =
  | { a: 'tell-bear'; text: string }
  | { a: 'answer'; taskId: string; ref: HumanQARef; text: string; chosen?: number[] }
  | { a: 'steer'; agent: string; start: string; text: string }
  | { a: 'pause' | 'resume' | 'stop'; agent: string; start: string }
  | { a: 'go-on'; job: string; stoppedSeq: number; fresh?: string[] }
  | { a: 'approve'; approval: string; digest: string; decision: 'allow' | 'deny' }
  | { a: 'reply'; job: string; since: string; text: string };   // added: answers a job that waits (PhoneJob.asks.at)

export type Stage = 'acknowledged' | 'applied' | 'refused' | 'unknown';
export type RefusedWhy = 'expired' | 'answered' | 'gone' | 'changed' | 'not-permitted' | 'not-available'
  | 'invalid' | 'problems' | 'failed' | 'never-arrived' | 'paused' | 'gated';
/** `handed`: an approval's answer reached the engine. The stage is still 'acknowledged'. */
export interface OutcomeDetail { handed?: boolean; by?: 'desktop' | 'phone'; at?: string; problems?: GoOnProblem[] }

export type DeskReason = 'needs-more' | 'cannot-show' | 'not-proven' | 'no-hook' | 'engine' | 'at-desk' | 'timed-out' | 'not-held' | 'dropped' | 'not-taken' | 'office-closed';

export interface PhoneSnapshot {
  office: { name: string; lang: string };
  people: number;                       // how many need you, from P7
  needs: Need[]; questions: PhoneQuestion[]; approvals: PhoneApproval[];
  jobs: PhoneJob[]; agents: PhoneAgent[]; controls: PhoneControl[];
  features: Record<'claude' | 'codex', Record<EngineFeature, FeatureAnswer> | null>;
}
export interface PhoneJob {
  id: string; title: string; state: JobState; stage: JobStage; openedAt: string; closedAt?: string;
  result?: string; link?: string; joined?: string; by?: string; names?: Record<string, string>;
  stopped?: { agents: string[]; seq: number };
  sent?: string;                        // this phone's own command ID, if it sent the job
  /** The bear's current turn is about this one (`JobHistory.turn()`, handed to the view as `turn()`). */
  turn?: boolean;
  /** It waits for the person's reply (stage 'reply'). */
  asks?: { at: string; text?: string };
  pieces: { id: string; title: string; owner?: string; state: PieceState; attempt: number; question?: boolean }[];
  events: JobEvent[];
}
export interface PhoneAgent { id: string; name: string; character: string; title: string; engine: string;
  state: AttentionNow['agents'][string]; bear: boolean; start: string | null; work?: string }
export interface PhoneQuestion { taskId: string; ref: HumanQARef; card: string; agent?: string; q: string;
  options?: { label: string; detail?: string }[]; recommended?: number; multi?: boolean;
  earlier: { q: string; a: string; answeredAt?: string }[] }
export interface PhoneApproval { id: string; agent: string; helper?: string; engine: 'claude' | 'codex'; tool: string; at: number; until: number;   // tool is empty without 'approve' (phone-14)
  same?: number;                        // how many waiting requests are exactly like this one, itself included
  /** Only for a phone with 'approve'. */
  action?: { digest: string; cwd: string; input: unknown; reason?: string } }
export interface PhoneControl { agent: string; paused: boolean; stopping: boolean; steers: number }

export type Change =
  | { job: PhoneJob } | { dropJob: string } | { office: PhoneSnapshot['office'] }
  | { needs: Need[]; people: number } | { questions: PhoneQuestion[] } | { approvals: PhoneApproval[] }
  | { agents: PhoneAgent[] } | { controls: PhoneControl[] } | { features: PhoneSnapshot['features'] };

export function readFromPhone(v: unknown): FromPhone | null;     // null: refuse
export function readFromOffice(v: unknown): FromOffice | null;
export function signedText(o: { office: string; run: string; nonce: string; device: string; origin: string }): string;
```

`Need` and `AttentionNow` are in P7. `DeskReason` is defined in `src/shared/attention.ts`, and this file exports it again. The other types come from `src/shared/jobs.ts`, `jobShow.ts` and `engineFeatures.ts`. phone-02 moves `HumanQARef` to `src/shared/humanAsk.ts`.

// added: what `readFromPhone` accepts, so whoever makes one of these makes it to fit.

| Field | Accepted |
|---|---|
| Command, device, alert and approval IDs (`command.id`, `ask.ids`, `auth.device`, `opened.alert`, `approve.approval`) | 8 to 64 of `A-Za-z0-9_-` |
| `agent`, `start`, `taskId`, `job`, `fresh`, `ref.labels` | 1 to 200 characters, not only spaces |
| `ref.askedAt` | Any string up to 200 characters, also empty or blank |
| `text` | Not only spaces, up to `tellChars`, `steerChars` or `answerChars` UTF-16 units |
| `ref.q`; `chosen` | Up to 16,384 units; up to 8 positions, 0 to 63 |
| `code`; `publicKey`; `sig` | 8 digits; 122 and 86 base64url characters |
| `digest` | 1 to 128 base64url characters |
| `subscription` | `https` endpoint up to 2,048, `keys.p256dh` 87 and `keys.auth` 22 base64url characters, or `null` |
| Lists | `kinds` 3, `ids` and `fresh` 100 |

Unknown extra fields are dropped, not refused.

// changed, by phone-12: an `answer`'s `chosen` counts among the `options` the phone was shown (`PhoneQuestion.options`), from 0. The gate turns them into the card's raw positions (P4) and refuses one that is out of range as `invalid`. `text` is what `composeAnswer` makes of the picks and the note, as on the desktop.

- `signedText` is `office-species-phone-1`, office, run, nonce, device and origin, joined with `\n`.
- `publicKey` is SPKI, `sig` is the 64-byte `r‖s` that WebCrypto makes, and `nonce` is 32 bytes. All are base64url without padding.
- The four digits are the first 4 bytes of SHA-256(public key bytes, then nonce bytes), as a big-endian number modulo 10000, padded with zeros.
- When a phone's permissions change, the office sends a new `welcome` on the same connection.
- Addresses in the app: `#/pair/<8 digits>`, `#/open/<alert ID>` and, from 14, `#/approval/<approval ID>`.

```ts
export const PHONE_LIMITS = { fromPhoneBytes: 65536, phones: 5, codeDigits: 8, codeMs: 120_000, codeTries: 5, nonceMs: 30_000,
  commandMs: 30_000, beatMs: 15_000, staleMs: 30_000, retryMs: [1000, 2000, 4000, 8000, 15000], connectsPerMinute: 20, failedTries: 5, failedWaitMs: 60_000,
  tellChars: 4000, steerChars: 2000, answerChars: 4000, actionBytes: 16384, setupMs: 600_000, port: 47820, setupPort: 47821,
  recordDays: 30, recordMax: 1000, holdMs: 540_000, awayMs: 120_000 };
```

## P2. The seam for the tracks: `src/shared/phone/trust.ts` and `src/phone/platform/types.ts`

*Made by 04. Used by 06, 09, 11 and both tracks. Frozen at checkpoint A.*

```ts
// src/shared/phone/trust.ts
export type StepId =
  | 'ios.download' | 'ios.install' | 'ios.trust' | 'ios.home' | 'ios.open' | 'ios.scan' | 'ios.alerts' | 'ios.alertsOff' | 'ios.removeApp' | 'ios.removeTrust'
  | 'android.download' | 'android.install' | 'android.warning' | 'android.open' | 'android.app' | 'android.shortcut' | 'android.alerts' | 'android.alertsOff' | 'android.removeApp' | 'android.removeTrust';
export interface TrustSteps { file: { name: string; type: string; body(root: Uint8Array): Uint8Array }; steps: StepId[]; removeSteps: StepId[] }

// src/phone/platform/types.ts
export interface PhonePlatform {
  kind: 'ios' | 'android' | 'other';
  /** Is it running the way it has to for pairing and alerts? */
  install(): { state: 'ready' | 'needs-install' | 'optional' | 'unsupported'; steps: StepId[] };
  /** Must be called from a tap. */
  askForAlerts(vapidKey: string): Promise<{ ok: true; subscription: PushSubscriptionJSON } | { ok: false; why: 'denied' | 'needs-install' | 'unsupported'; steps: StepId[] }>;
  currentSubscription(): Promise<PushSubscriptionJSON | null>;
  setBadge(count: number): void;
  onFront(cb: (visible: boolean) => void): () => void;
}
```

- `platform/browser.ts` exports `browser: PhonePlatform`. // added
- `unsupported`: this browser can't be used at all. The phone app says so in its own words (`phone.pair.unsupported`), shows any `steps`, and doesn't use a code. With `optional`, the app shows `steps` on the first page once paired. // added by 09
- The text of each step is `native.phone.steps.<id>`, because both the setup page (main) and the phone app show it.
- `trust-ios.ts` exports `iosTrust: TrustSteps`, `trust-android.ts` exports `androidTrust: TrustSteps`, `ios.ts` exports `ios: PhonePlatform`, and `android.ts` exports `android: PhonePlatform`.
- `<html>` has `data-platform="ios"`, `"android"` or `"other"`. Each track has a stylesheet of its own, `ios.css` or `android.css`, imported by its platform file.

## P3. Certificates: `src/main/phone/cert.ts`

*Made by 01. Used by 06, 08, 10 and each track's first stage.*

```ts
export interface MadeChain { root: Uint8Array /* DER */; intermediate: string /* PEM */; intermediateKey: string; server: string; serverKey: string }
export function makeChain(address: string, now: number): Promise<MadeChain>;     // the root's key is never returned
export function renewServer(c: Pick<MadeChain, 'intermediate' | 'intermediateKey'>, address: string, now: number): Promise<{ server: string; serverKey: string }>;
export function readOwnCertificate(o: { name: string; chainFile: string; keyFile: string }, now: number): { chain: string; key: string; until: number } | { error: 'unreadable' | 'mismatch' | 'name' | 'expired' };
export function fingerprint(der: Uint8Array): string;                             // SHA-256, "AB:CD:…"
export function daysLeft(pem: string, now: number): number;
```

## P4. A person's answer: `src/main/humanAnswers.ts`

*Made by 02. Used by 12 and by cost-11. The first function is K7 in the cost plan, word for word.*

```ts
export function answerHumanQuestions(items: ReadonlyArray<{ taskId: string; ref: HumanQARef; change: HumanQAChange }>): Array<{ taskId: string; ok: boolean; error?: 'gone' | 'invalid' }>;

export function answerAsPerson(o: {
  taskId: string; ref: HumanQARef; change: { a: string; answeredAt: string; chosen?: number[] };
}): { ok: true; told: string } | { ok: false; error: 'gone' | 'invalid' };
```

`chosen` holds raw positions, as `hive.answerQuestions` takes them. IPC: `human:answer`.

// added: `bindHumanAnswers({ hive, noticeSent? })` has to be called once before either function. Main does it where it makes the `HiveManager`; a test or the fixture does it with its own. Unbound, or with no hive folder, everything is `gone`. `told` is the recipient the notice was for, also when sending it failed.

## P5. Controls that announce themselves

*Made by 02. Used by 07 and 12.*

- `ControlRegistry.onChange(cb: (agentId: string) => void): () => void`. Main sends `control:changed` with `{ agentId, snapshot }` to every window.
- `HookServer.onLanded(cb: (e: { agentId: string; what: 'steer' | 'stop'; text?: string; note?: number }) => void): () => void`. It fires when the reply was written. `note` is the number `ControlRegistry.steer` gave the note that landed. // note added by phone-12 A stop counts only on an event the engine honors: any for Claude Code, but not `PreToolUse` for Codex. `hive:steerLanded` stays as it is. A stop flag stays set until resume or unhalt, so `stop` fires again for each later hook it answers. Take the first.

## P6. Phones: `src/main/phone/devices.ts`

*Made by 05. Used by 06, 07, 10, 11, 12 and 13.*

```ts
export interface PhoneDevice { id: string; name: string; kind: PhoneKind; publicKey: string; can: Permission[]; pairedAt: number; lastSeen?: number;
  alerts: { kinds: AlertKind[]; subscription: PushSubscriptionJSON | null; stopped: boolean } }
export interface PhoneKeys { chain?: { address: string; root: string /* base64 DER */; intermediate: string; intermediateKey: string; server: string; serverKey: string };
  push?: { publicKey: string; privateKey: string } }
export interface DeviceStore {
  state(): 'ready' | 'no-sealing' | 'damaged';
  list(): PhoneDevice[]; get(id: string): PhoneDevice | undefined;
  newCode(): { code: string; until: number };                                      // replaces any other
  tryCode(code: string, phone: { publicKey: string; kind: PhoneKind; nonce: string }): { request: string; check: string } | null;
  waiting(): { request: string; check: string; kind: PhoneKind } | null;
  confirm(request: string, name: string): PhoneDevice | null; decline(request: string): void;
  permit(id: string, can: Permission[]): boolean; rename(id: string, name: string): boolean;
  setAlerts(id: string, a: PhoneDevice['alerts']): void; seen(id: string, at: number): void;
  remove(id: string): boolean; removeAll(): boolean;
  endCode(): void;                                                                 // added
  keys(): PhoneKeys; setKeys(k: PhoneKeys): void;
  onChange(cb: (e: { id: string; what: 'added' | 'permissions' | 'removed' | 'alerts' | 'name' }) => void): () => void;
}
export function createDeviceStore(deps: { dir: string; cipher: () => SecretCipher; backend?: () => string | undefined; // added
  now?: () => number; log?: (line: string) => void }): DeviceStore;
```

// added, by phone-05:

- `dir` is `<userData>/phone`; the store's files in it are `secrets.json` and `secret-store.key`. `backend` is `safeStorage.getSelectedStorageBackend()`, on Linux only.
- `newCode` drops a waiting request, and so does `endCode`. In `no-sealing` it returns a code that has already ended.
- `tryCode` returns null for a sixth phone too, so look at `list()` first to answer `full`: five phones, none with this public key. A phone that pairs again with the same key replaces its old entry, with no permissions.
- `confirm` returns null, and keeps the request, for an empty name or a failed save. Names are trimmed to 40 characters, without control or direction characters.
- A phone, a wider permission, a name and new keys take effect only if saved. Removals, narrower permissions and alert settings take effect even if not, `permit`, `remove` and `removeAll` return false, and the store saves them at its next chance. `removeAll` keeps the keys.
- Both sealed values carry the same stamp. With a `backend`, only bytes the system would seal itself are opened.
- The store writes `secrets.json` and `secret-store.key` only. `office.json` in the same folder is phone-10's.
- `damaged` lasts until something is saved, or the app restarts.

## P7. Who needs you: `src/core/attention.ts`, types in `src/shared/attention.ts`

*Made by 03. Used by 07, 11, 13 and 14.*

```ts
export type NeedKind = 'approval' | 'question' | 'terminal' | 'held';
export interface Need { id: string; kind: NeedKind; agent?: string; job?: string; since: number;
  approval?: string; question?: { taskId: string; ref: HumanQARef }; why?: DeskReason; reply?: true }   // why, reply added
export interface AttentionNow { agents: Record<string, 'working' | 'idle' | 'waiting' | 'asleep' | 'gone' | 'unknown'>; needs: Need[]; people: number }

export interface Attention {
  now(): AttentionNow;
  onChange(cb: (now: AttentionNow) => void): () => void;
  noteHook(agentId: string | undefined, event: string, o: { message?: string; tool?: string; source?: string; notificationType?: unknown }): void;
  noteBreaker(agentId: string, level: string): void;
  noteTerminal(agentId: string, up: boolean): void;
  refresh(): void;                                                                  // cards, jobs or the roster changed
  setHeld(list: { id: string; agent: string; at: number }[]): void;                 // from P10
  setDesk(agentId: string, why: DeskReason | null, dropped?: boolean): void;         // from P10
  answered(agentId: string): void;                                                  // added by 13: its prompt was answered from a phone
}
```

phone-03 added, in `src/core/attention.ts`:

```ts
export function createAttention(host: AttentionHost): Attention;   // Electron free: clock, roster, jobs, cards and terminal silence are passed in
// Attention also has:
  screen(agentId: string, status: 'working' | 'idle' | 'waiting' | 'blocked'): void;  // the window's screen reading
  noteExit(agentId: string): void;                                                 // the process ended on its own
  delivered(agentId: string, text: string): void;                                  // the window's queue typed a message
  tick(): void;                                                                    // every 4 s: the quiet terminal fallback
  windowReloaded(): void;
  glance(): Glance;                                                                // the tray's line
```

`src/main/attention.ts` (`startAttention`) feeds it, ticks it and answers IPC. The window also sends `attention:screen`. `now().agents` lists the registry's agents that aren't archived. A `question` need comes only from a blocked piece of an open job, one for each open question on its card, so a card outside any job is no need.

`held` in `NeedKind` means the Bobs stopped the agent. `setHeld` gives the `approval` needs. A need's ID stays the same while the thing it's about does, and is never used again. A window reload forgets what the window had reported, so a need that was there before it and is back within 60 s keeps its ID. IPC: `attention:changed` and `attention:now`.

// changed by phone-13: a `setDesk` reason is a `terminal` need of its own, since Codex never says that its terminal asks. A dropped request's need has an ID of its own, kept while the request stands, also while an approval or a live prompt is shown instead. `MainAttention` has `onTerminalGone(cb)`.

## P8. The server: `src/main/phone/server.ts`

*Made by 06. Used by 08, 10, 11, 12 and 13.*

```ts
export interface PhoneSession { device: string; can(): Permission[]; front(): boolean; send(m: FromOffice): void }
export interface PhoneServer {
  start(o: { address: string; bind?: string; port?: number; own?: OwnCertificate }): Promise<{ port: number } | { error: 'no-address' | 'port' | 'certificate' }>; // own added
  stop(why: 'quit' | 'sleep' | 'off'): Promise<void>;
  setup(open: boolean): Promise<{ url: string; until: number; movedTo?: number } | null>; // a Promise. null: closed, or not on offer. movedTo: 47821 was taken
  sessions(): PhoneSession[];
  onMessage(cb: (s: PhoneSession, m: Extract<FromPhone, { t: 'command' | 'ask' | 'alerts' | 'opened' }>) => void): void;
  onSessions(cb: () => void): () => void;
  status(): { state: 'off' | 'on' | 'waiting-for-address' | 'error'; url?: string; error?: string };
  onPairing(cb: () => void): () => void;                                           // added
  check(): Promise<void>;                                                          // added
}
export interface OwnCertificate { name: string; chainFile: string; keyFile: string }  // added
export function createPhoneServer(deps: { store: DeviceStore; office: () => string; files: string; lang: () => string;  // added
  text: (key: string) => string; snapshotFor: (s: PhoneSession) => { n: number; snapshot: PhoneSnapshot };
  interfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>; now?: () => number; log?: (line: string) => void; firstPort?: number }): PhoneServer;
```

`address` is the one phones use, in the certificate and in the `Host` and `Origin` checks. `bind` differs from it only in the fixture, because an emulator reaches the Mac under another address. The desktop never sets it.

// added, by phone-06:

- With `own`, `address` is still the IP to listen on, and `own.name` is what phones use in the address, `Host` and `Origin`. `setup` is then null.
- Without `port`, `start` takes 47820 or the next free one (20 are tried) and the caller keeps it. With `port`, only that one.
- The setup page listens on `PHONE_LIMITS.setupPort` (47821). Only when that is taken does it try the ones after it (20 in all), and `movedTo` says which. `setupPort: 0` in the dependencies: any port, for tests.
- `start` answers `no-address` in two ways. An address that may never be served (public, all addresses, not an IP) leaves the server off (`status` is `error`). One this computer doesn't have just now leaves it on (`waiting-for-address`), and it listens when the address appears, on a port `status().url` then shows.
- The server runs `check()` once a second: heartbeats, deadlines, a declined request, the address, the certificate. A test or the fixture calls it itself.
- `start` makes the chain, or a new one for a new address, and saves it with `store.setKeys`. It never removes phones.
- `text(key)` is `native.phone.<key>`: `setup.title`, `setup.download`, `setup.fingerprint`, `setup.other.ios`, `setup.other.android` and `steps.<StepId>`.
- `listAddresses(os.networkInterfaces())` in `src/main/phone/addresses.ts` gives what `phone:addresses` offers, without `current`.
- `front()` is false until the phone says otherwise. A phone waiting to be paired may send `front`.
- One address holds 32 open connections at most. A ping ends a connection.
- `start` and `setup` don't reject.

## P9. Commands: `src/main/phone/commands.ts`

*Made by 12. Used by 07 (`sentBy`), 10 (`record`) and 14.*

```ts
export interface RecordRow { at: number; device: string; name: string; a: Command['a']; on?: string; tool?: string; decision?: 'allow' | 'deny'; digest?: string; stage: Stage; reason?: RefusedWhy }
export interface CommandGate {
  take(s: PhoneSession, m: Extract<FromPhone, { t: 'command' }>): Promise<void>;
  ask(s: PhoneSession, ids: string[]): void;
  sentBy(mail: string): { device: string; id: string } | undefined;
  answeredBy(o: { taskId: string; ref: HumanQARef }): { device: string; at: number } | undefined;
  record(): RecordRow[];
  dropDevice(id: string): void;
  tick(): void;
  close(): void;
}
export function createCommandGate(deps: GateDeps): CommandGate;
```

// added, by phone-12:

- `GateDeps`: `file`, `office` (`GateOffice`), `phone(id)` (`{ name, can }`, or undefined once removed), `send(device, message)`, `now?`, `log?` and `at?(point, command)`, where the point is `known`, `check`, `target`, `save`, `ack`, `run` or `outcome`, and a returned promise holds the command there.
- `GateOffice`: what it reads (`registry`, `terminal`, `cards`, `jobs`, `enabled`, `canStop(engine)`), the desktop's functions (`tellBear`, `answer`, `control`, `onLanded`, `goOn`) and `awaitingApproval?(agent)`, which makes `stop` answer `not-available`.
- `approve` // changed by phone-13: `GateOffice.approvals` (`list`, `answer`, `onSettled`) answers it. Without it, `not-available`. A request that isn't held is `gone`, another digest `changed`. Then `acknowledged`, `acknowledged` with `detail.handed`, and `applied`, `refused` `answered` `by: 'desktop'`, or `unknown`. `handed` stays in `detail` to the end. The record has `tool`, `decision` and `digest`.
- A waiting `stop` holds only for the session it named (`ControlRegistry.haltWhile`, asked as each hook arrives). In another session it is refused `changed`, and the desktop's own stop, if there is one, stays. `tick()` notices a session that ends without running a hook. After `close()` the gate runs, says and writes nothing.
- A queued note has a number (`ControlRegistry.steer` returns it, `Landed.note` carries it). One that is dropped from a full queue is refused `not-available`.
- An `answer` without `ref.labels` is `invalid` when the question has options.
- A command ID is kept by device. One phone may send 2,000 a day, then gets `not-available`. An invalid command isn't saved. A refused one is. A `never-arrived` row isn't listed by `record()`.
- `createPhone` keeps one gate for as long as the app runs, also while phone access is off. "Remove all" deletes the record.
- `PhoneHost.act` is the desktop's functions; `PhoneHost.at` is for tests.

## P10. Approvals: `src/core/approvals.ts`

*Made by 13. Used by 07, 11, 12 and 14.*

```ts
export interface Held { id: string; digest: string; agent: string; helper?: string; engine: 'claude' | 'codex';
  cwd: string; tool: string; input: unknown; reason?: string; at: number; until: number;
  dropped?: true }                                   // added: only in `dropped()`
export interface HookRequest { agent: string; helper?: string; engine: 'claude' | 'codex'; session?: string; cwd: string; tool?: string; input?: unknown; reason?: string;
  reply(body: object | null): Promise<boolean>;      // true: written. null: no output, "no decision"
  onClosed(cb: () => void): void }
export interface ApprovalDesk {
  /** Undefined: don't hold, let the engine ask. */
  request(r: HookRequest): Held | undefined;
  /** 'handed': written to the engine. What became of it comes from onSettled. */
  answer(id: string, digest: string, decision: 'allow' | 'deny', device: string): Promise<'handed' | 'gone' | 'changed'>;
  release(id: string, why: 'terminal' | 'back' | 'timeout' | 'closed' | 'over' | 'off'): void;
  list(): Held[];
  noteHook(agent: string, event: string, o: { helper?: string; session?: string; tool?: string; input?: unknown }): void;
  noteTerminal(agent: string, up: boolean): void;
  noteKeys(agent: string, data: string, person?: boolean): void;  // added: typed into the terminal. person false: by the app
  holdsInput(agent: string): boolean | 'look';       // added: true: nothing may be typed there for the app. 'look': see below
  /** Call once a second while anything is held, when the screen is unlocked, and when phone access or a permission changes. */
  tick(now: number): void;
  onSettled(cb: (id: string, how: 'applied' | 'desk' | 'unconfirmed') => void): () => void;
  onChange(cb: () => void): () => void;
  onReturned(cb: (held: Held) => void): () => void;  // added by 14: somebody came back, or time ran out, and the terminal asks. Never for a dropped one
  dropped(): Held[];                                 // added: dropped and not yet ended, the newest of each agent and helper
  onDropped(cb: () => void): () => void;
  forget(id: string): void;                          // added: the person dismissed it
  close(): void;                                     // added: the app quits
}
```

IPC: `approval:list`, `approval:release`, `approval:dropped`, `approval:forget`, and the events `approval:changed`, `approval:returned` (added by 14, one `Held`; `onApprovalReturned` in preload) and `approval:dropped` (the whole list; `onApprovalsDropped`). The window can't allow or deny.

// added, by phone-13:

- `Held` is in `src/shared/approval.ts`. In preload: `approvalList()`, `approvalRelease(id)` and `onApprovalsChanged(cb)`, which gets the whole list.
- `reason` is the `description` in the tool's input, the agent's own words. It's in `input` too.
- `noteHook` also takes `source`, `message` and `notificationType`.
- `src/main/approvalDesk.ts` (`startApprovals`) puts it together with `core/away.ts` and `core/permissionHook.ts`. `Phone.approvals` (`on`, `paired`, `reach`, `available`, and `always`, added after 0.1.0: phones also have Codex's and helpers' requests with somebody at the desk) is what it asks of phone access, and `PhoneHost.accessChanged` tells it to look again.
- The reasons are tried in this order: `needs-more`, `not-proven`, `cannot-show`, `engine`, `not-held`, `at-desk`. A request let go because the last phone with `approve` is gone has `not-held`, and so do identical ones let go together.
- A `terminal` need with its reason stays until a matching event, the end of that turn, Claude's next step, Esc or Ctrl+C, or as many answers typed there as prompts are open (each engine has its own keys). After a "No" the engines send nothing.
- **A key is only a guess, so it clears the reason but never the hold on the app's typing.** Once somebody has typed there since the newest request, at least 2 s ago, `holdsInput` is `'look'`: the app types or presses Enter only if the same look at the screen shows the engine's own input box and no prompt. An unreadable screen counts as an open prompt. The hold itself ends with a hook event, the end of the turn or the terminal, or phone access off.
- **`dropped`** is for Codex, whose turn can end while its hook waits (design 5.7). The reason stays until the same request is asked again or a matching tool runs, the person types a key there that answers or closes a prompt, the dismissal, the end of the session or terminal, or phone access off. Turns and other requests don't end it: they may be the app's own work, seen by nobody. It never outranks the reason of a prompt that is there, and it doesn't hold the app's typing.
- Two denies of identical requests may read `unconfirmed`: Codex sends no ID, so nobody can say which answer was which.
- `tool` is the engine's own name for it, unchanged on the phone too. A name that `redactSecrets` would change, or over 256 bytes, is `cannot-show`.
- A number in the input that JavaScript would change is `cannot-show`: a whole number past 9007199254740991, one too large or too small, `-0`, or a decimal with more digits than a double keeps (about 17). The hook script looks at the text itself and drops the input.
- The hook script sends `hive_agent`, the agent's own ID. The office writes one line break as soon as it holds a request. Without it the script gives up after 5 s.

## P11. Alerts: `src/main/phone/alerts.ts`

*Made by 11. Used by 10, 12 and 13.*

```ts
export interface AlertOutbox { check(): void; tick(now: number): Promise<void>; opened(device: string, alertId: string): { need?: string; job?: string } | null;
  dropDevice(id: string): void; canReach(device: string): boolean /* decision alerts are on and working */ }
```

The push is JSON in the declarative format: `web_push: 8030`, `notification` with `title`, `body`, `tag`, `navigate` and `lang`, and `app_badge`. `navigate` is `https://<office>/#/open/<alert ID>`.

// added, by phone-11:

- `createAlertOutbox(deps)` takes the store, `needs`, `jobs`, `approvals` (each with `until`), `people`, `front(device)`, `desk()` (`{ locked, idleMs }`; a throw means somebody is there; none means nobody is), `origin`, `lang`, `text`, `send` (web-push's `sendNotification`), `now` and `log`. Call `check()` then `tick(now)` once a second.
- `takeAlertMessage({ store, outbox, log }, session, message)` handles `alerts` and `opened`. `pushEndpointAllowed` and `makePushKeys` are beside it.
- An alert goes only while the person is away (`awayMs`, or a locked screen). phone-13's approval alerts follow the same rule.
- While `front(device)` is true a decision's alert waits, and a finished job's is dropped. It waits 10 seconds more after `front` turns false, and a tried alert is dropped once the app has been in front since its first try.
- A change to a phone's alerts sends it a new `welcome`. The phone's `front()` counts only for `staleMs` after it was last said, and the app says it again at each `beat`.
- `PhoneHost` also takes `send` and `desk`. phone-13 asks `canReach` through `Phone.approvals.reach()`.
- On the phone, `PhoneAlerts` (`src/phone/alerts.ts`) takes `unsubscribe`, which `main.tsx` gives as `dropSubscription` from `platform/browser.ts`. It isn't part of `PhonePlatform`. "Forget this office" calls `PhoneAlerts.forget()`, which waits at most 60 s for it and goes on if it fails. `dropSubscription` does nothing in a browser without web push, or with no subscription.

## P12. The fixture: `tools/phone-fixture/serve.cjs`

*Made by 08. Extended by 11, 12 and 14. Used by 09 and both tracks.*

```sh
node tools/phone-fixture/serve.cjs --address <ip> [--bind <ip>] [--port 47820] [--control 47900] [--state <folder>] [--lang ja|en] [--vpn] [--auto-pair] [--push-to <url>]
```

- It prints one line of JSON when it's ready: `{ "url", "setupUrl", "rootFile", "code", "control" }`. `setupUrl` is null without `--vpn`.
- `--state` keeps the certificates and phones between runs, so the root is installed only once. The default is a temporary folder.
- `--bind` is needed for the Android emulator, which sees this Mac's loopback as `10.0.2.2`: `--address 10.0.2.2 --bind 127.0.0.1`.
- `--auto-pair` presses the desktop's Pair button for you.
- Control it with `POST http://127.0.0.1:<control>/` and `{ "do": <name>, … }`:

| `do` | Does |
|---|---|
| `code`, `confirm`, `remove`, `permit` (`can`) | What the desktop's settings do |
| `drop`, `silence` (`ms`), `sleep`, `wake`, `quit`, `restart` | The connection closes, goes quiet, the computer sleeps or wakes, the app quits, or it comes back with a new run ID |
| `question`, `answer-at-desk`, `deliver`, `fail`, `cut-off` | Something happens in the office |
| `alert` (`kind`: decision, failure, delivery) | From 11: it happens in the office, and a real push goes to each phone that asked. With `--push-to`, to a stand-in on loopback instead |
| `delay` (`stage`, `ms`), `halt-at` (`stage`) | From 12: a command waits, or the app dies, before a stage (the gate's points, P9) |
| `step` (`agent`), `go-on-problem` | From 12: an agent's next step, where a waiting stop or note lands; the next "go on" comes back with a problem |
| `approval` (`agent`, `tool`, `input`, `helper`), `change` (`id`, `input`), `withdraw`, `time-out` (`id`), `back`, `settle` (`how`) | From 14: a request arrives, changes, goes away, runs out, or the person comes back to the desk; and how an answer turned out. Without `id`, the newest. `state` also lists `replies` |
| `state` | Answers with what the office holds, to compare with the phone |

## P13. The settings page: `src/main/phone/index.ts`

*Made by 10. Used by 11, 12, 13 and 14.*

It exports `createPhone(host): Phone`, which builds the parts and answers these. `index.ts` in main only creates it and passes calls through.

| IPC | Does |
|---|---|
| `phone:state` and the event `phone:changed` | On or off, address, status, setup step, phones without keys or subscriptions, the waiting request, the code and when it ends |
| `phone:addresses` | `{ address, name, vpn: boolean, current: boolean }[]` |
| `phone:turnOn` `{ address, own?, removePhones? }`, `phone:turnOff`, `phone:removeAll` | `own` not said keeps your certificate, null drops it. Under a new name, phones are removed only with `removePhones: true`, else `not-confirmed` // changed by 10 |
| `phone:setup` `{ open }`, `phone:saveRoot` | The setup page, or saving the certificate to a file |
| `phone:code` `{ open }`, `phone:confirm` `{ request, name }`, `phone:decline` `{ request }` | Pairing. `open: false` ends the code and leaves the setup page; `phone:setup`'s closes both. Only for the window that has setup open // changed by 10 |
| `phone:pickFile` | A path for your own certificate's files, or null // added by 10 |
| `phone:permit`, `phone:rename`, `phone:remove`, `phone:record` | |
| `phone:always` `{ on }` | Added after 0.1.0. Kept in `office.json`, and `PhoneState.always` |

Main draws the QR codes with `qrcode` as SVG and sends them with the state.

// added, by phone-10: the types are in `src/shared/phoneDesk.ts`. `phone:state` answers a `PhoneState`; every action answers `{ state, error? }`. `createPhone` returns `start`, `suspend`, `resume`, `stop('quit')`, `tick` and `store()`. `MD_PHONE_LOOPBACK=1`, in development builds only, offers 127.0.0.1.

// added, by phone-13: `PhoneState.approvalsAtDesk` is `true` when this computer can't tell that nobody is there (Linux under Wayland, or an idle time that never moves). Nothing shows it yet.

## P14. What the phone sees: `src/main/phone/view.ts`

*Made by 07. Used by 08, 09, 10, 12, 13 and 14.*

```ts
export function createOfficeView(deps: OfficeViewDeps): OfficeView;
export const startOf: (terminalId: string, startedAt: number) => string;   // a command's `start`
export interface OfficeViewDeps {
  office(): { name: string; lang: string };
  jobs(): readonly Job[];                                   // JobHistory.all()
  cards(): readonly unknown[];                              // hive.tasks().tasks, [] if it isn't a list
  registry(): Registry;                                     // hive.registry()
  card?(agentId: string): { character?: string } | null | undefined;   // savedCardOf(roster.read(), id)
  terminal(agentId: string): { id: string; startedAt: number } | undefined;   // only while the process runs
  attention: Pick<Attention, 'now' | 'onChange'>;
  controls: Pick<ControlRegistry, 'snapshot' | 'onChange'>;
  sentBy?(mail: string): { device: string; id: string } | undefined;          // phone-12
  approvals?: { list(): readonly HeldRequest[]; onChange(cb: () => void): () => void };   // phone-13: ApprovalDesk
  probeFeatures(): Promise<EngineFeatureReport[]>;          // probeEngineFeatures
  now?(): number; later?(cb: () => void, ms: number): void; log?(line: string): void;
}
export type ChangesFor = (device: string, can: readonly Permission[]) => { n: number; change: Change }[];
export interface OfficeView {
  snapshotFor(device: string, can: readonly Permission[]): { n: number; snapshot: PhoneSnapshot };   // for a `welcome`; n is 0
  onChange(cb: (changesFor: ChangesFor) => void): () => void;
  refresh(): void;
  close(): void;
}
```

- The view hears `attention`, `controls` and `approvals` itself. **Call `refresh()` for everything else:** the jobs' `announce`, a new `hive.tasksSince` stamp, a registry or roster change, a terminal starting or ending, the office's name or language. It costs a comparison when nothing changed.
- `onChange` fires 100 ms after the first change. Call `changesFor` there and then, once for each connected phone with its permissions now, and send everything it returns. A phone that never had `snapshotFor` gets nothing.
- `snapshotFor` can throw (a source that fails). The caller catches it.
- `controls` lists only agents that are paused, stopping or have steers waiting. `work` is the title of the agent's piece that's working, or else blocked. `character` is `''` when neither the window nor the registry has one.
- A question has `ref: { q: '', nth }` (`nth`: its place on the card), in `questions` and in its need, when its text, `askedAt`, labels or card ID hold a secret or can't be sent back (blank, or too long), and when its `q` had to be cut. **The phone shows it without answer controls.** A card ID that holds a secret goes as `[redacted]`, so `taskId` doesn't tell such cards apart.
- Text on a question is redacted, then cut with `…`: `q` 4,000 UTF-16 units, the card's title 200, each earlier `q` and `a` 1,000, `answeredAt` 200, option labels 200 and details 2,000 (askOptions.ts). Only the last 5 earlier answers go along. The number of open questions isn't limited.
- `HeldRequest` has the fields of `Held` (P10) that the view reads. `same` counts requests with the same agent, helper, folder, tool and input, and is left out when it's 1.

