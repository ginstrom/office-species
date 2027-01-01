/**
 * PHONE ACCESS IN THE APP (contract X7): wires the desktop's sealed DeviceStore,
 * Sessions, and outbound Noise RelayClient, and answers Settings → Phone.
 * Off by default: no folder, no keychain access, and no network activity until enabled.
 *
 * Electron free: windows, IPC, cipher, clock, and the office's sources are handed in.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import QRCode from 'qrcode';
import type { SecretCipher } from '../../core/secrets';
import { modeOf } from '../../shared/phone/phoneKeys';
import type { Permission, PhoneKind } from '../../shared/phone/protocol';
import { PAIR_CHANNEL_ID } from '../../shared/phone/relayProtocol';
import type { ConfirmChoice, PhoneAnswer, PhoneError, PhoneGlance, PhoneState, RecordRow, RelayStatus } from '../../shared/phoneDesk';
import { hasProblem } from '../../shared/phoneDesk';
import { createAlertOutbox, makePushKeys, newAlertId, takeAlertMessage, type AlertOutbox, type SendPush } from './alerts';
import { createCommandGate, type CommandGate, type GateDeps, type GateOffice } from './commands';
import { createDeviceStore, type DeviceStore, type OwedReset } from './devices';
import { readOfficeFile, removeOfficeFile, writeOfficeFile, type OfficeFile } from './officeFile';
import { createRelayClient, postReset, type RelayClient, type RelayClientDeps, type RelayClientError } from './relayClient';
import { REMOTE_APPROVALS } from './remoteApprovals';
import { REMOTE_INSTRUCTIONS } from './remoteInstructions';
import { createSessions, type Sessions } from './sessions';
import { createOfficeView, type OfficeView, type OfficeViewDeps } from './view';

/** A window of the app, as this sees one. */
export interface PhoneWindow {
  id: number;
  send(channel: 'phone:changed', state: PhoneState): void;
  isDestroyed(): boolean;
  once(event: 'destroyed' | 'did-start-loading', cb: () => void): unknown;
  removeListener(event: 'destroyed' | 'did-start-loading', cb: () => void): unknown;
}
export interface PhoneCall { sender: PhoneWindow }

export interface PhoneHost {
  /** `<userData>/phone`. */
  dir: string;
  cipher: () => SecretCipher;
  /** `safeStorage.getSelectedStorageBackend()`, on Linux only. */
  backend?: () => string | undefined;
  lang: () => string;
  /** `native.phone.<key>`. */
  text: (key: string) => string;
  view: Omit<OfficeViewDeps, 'now' | 'later' | 'log' | 'sentBy'>;
  /** The desktop's own functions, which a phone's commands run. */
  act: Pick<GateOffice, 'enabled' | 'tellBear' | 'reply' | 'answer' | 'control' | 'onLanded' | 'goOn' | 'approvals' | 'awaitingApproval'>;
  /** The fixture's and the tests' way to hold a command before one of its steps. */
  at?: GateDeps['at'];
  /** web-push's `sendNotification`. */
  send: SendPush;
  /** The computer's lock and idle time, for alerts (main/phone/alerts). A throw: somebody is taken to be there. */
  desk?: () => { locked: boolean; idleMs: number };
  /** False: this computer has no way to know when nobody is there (core/away.ts). */
  tellsAway?: () => boolean;
  /** Phone access, or what a phone may do, has changed: what is held is looked at again. */
  accessChanged?: () => void;
  ipc: { handle(channel: string, listener: (event: PhoneCall, arg?: unknown) => unknown): void };
  /** Is this call from one of the app's own windows? */
  allowed: (event: PhoneCall) => boolean;
  windows: () => PhoneWindow[];
  /** False for a window the person can't see. */
  visible?: (window: PhoneWindow) => boolean;
  /** An extra floor never connects to the relay or pairs phones. */
  floor: boolean;
  /** May phones answer permission requests? Only tests say; the app goes by its build (./remoteApprovals). */
  remoteApprovals?: boolean;
  /** May phones give instructions? As above (./remoteInstructions). */
  remoteInstructions?: boolean;
  /** Active office ID for execution-time rechecks (`R8`). Defaults to `office.json`'s `officeId`. */
  officeId?: () => string;
  /** ./origins.ts. There is no fallback here, and the environment isn't read. */
  relayOrigin: string;
  builtIn?: true;
  fetch?: typeof fetch;
  connectSocket?: RelayClientDeps['connectSocket'];
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  now?: () => number;
  log?: (line: string) => void;
  /** The tests' way to shorten the wait before a test alert. */
  testAfter?: number;
}

export interface Phone {
  /** At the app's start: reconnects if phone access was enabled. */
  start(): Promise<void>;
  suspend(): void;
  resume(): Promise<void>;
  stop(why: 'quit'): Promise<void>;
  /** The whole app is starting over: what "Remove everything" removes. Doesn't reject. */
  forget(): Promise<void>;
  /** What happens by itself, once a second while enabled. */
  tick(): Promise<void>;
  store(): DeviceStore;
  /** What the approvals ask before they hold a request (core/approvals.ts). */
  approvals: {
    on(): boolean;
    /** Is a phone paired that may approve? */
    paired(): boolean;
    /** Is one of those connected, or can a decision alert reach it? */
    reach(): boolean;
    /** Has the engine been found to have the feature? */
    available(engine: string): boolean;
    /** Has the person let phones also answer Codex and helpers while they are at the computer? */
    always(): boolean;
  };
}

const TICK_MS = 1000;
/** Every so many ticks, a connected phone's view is looked at again. */
const REFRESH_TICKS = 2;
/** How long after a failure the relay is told of a full reset again. */
const RESET_RETRY_MS = 60_000;
/** How long the person waits at a full reset for the phones to hear of it. It goes on without them after that. */
const GOODBYES_SHOWN_MS = 1_000;
/** How long after a failure a removed phone, a permission taken away or a full reset is saved again. */
const SAVE_RETRY_MS = 60_000;
/** An empty file: the sealed store holds a reset to send, so the next start opens it though phone access is off. */
const RESET_OWED = 'reset-owed';
/** Time to lock the phone before the test alert comes. */
const TEST_AFTER_MS = 10_000;

const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const field = (arg: unknown, key: string): unknown => (typeof arg === 'object' && arg !== null ? (arg as Record<string, unknown>)[key] : undefined);
const svg = (text: string): Promise<string> => QRCode.toString(text, { type: 'svg', margin: 2 });

function mapRelayError(err: RelayClientError): PhoneError {
  switch (err) {
    case 'no-sealing':
    case 'not-saved':
    case 'not-registered':
    case 'try-later':
    case 'quota-exceeded':
    case 'unavailable':
    case 'pairing-disabled':
      return err;
    case 'error':
      return 'failed';
  }
}

function suggestPhoneName(kind: PhoneKind, existing: readonly { name: string }[]): string {
  const base = kind === 'ios' ? 'iPhone' : kind === 'android' ? 'Android' : 'Phone';
  const taken = new Set(existing.map((d) => d.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 100; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}

export function createPhone(host: PhoneHost): Phone {
  const now = host.now ?? Date.now;
  const log = host.log ?? ((line: string) => console.log(line));
  const remoteApprovals = host.remoteApprovals ?? REMOTE_APPROVALS;
  const remoteInstructions = host.remoteInstructions ?? REMOTE_INSTRUCTIONS;
  const runId = randomBytes(16).toString('base64url');
  let store: DeviceStore | null = null;
  let sessions: Sessions | null = null;
  let relay: RelayClient | null = null;
  /** Stopped for a full reset, while they still tell the phones, and when each is done. */
  const leaving = new Map<RelayClient, Promise<void>>();
  let detachSessions: (() => void) | null = null;
  let view: OfficeView | null = null;
  let outbox: AlertOutbox | null = null;
  let gate: CommandGate | null = null;
  let file: OfficeFile = { on: false };
  let error: PhoneError | undefined;
  let timer: NodeJS.Timeout | null = null;
  let asleep = false;
  let closed = false;
  let ticks = 0;
  /** It was turned off, and the file still says on. */
  let unsavedOff = false;
  /** How often the person has turned phone access off in this run: an Enable pressed before the last time is over. */
  let turnedOff = 0;
  /** Phones no longer have Codex's and helpers' requests at the desk, and the file still says they do. */
  let unsavedAlways = false;
  /** The last full reset of this run: done, or not saved. */
  let lastReset: 'done' | 'not-saved' | null = null;
  let resetTimer: NodeJS.Timeout | null = null;
  let telling = false;
  /** Until the next code, or a phone that is let in. */
  let pairingFailed: PhoneState['pairingFailed'];
  /** Codes lost so far, so that one lost while its picture was being drawn isn't shown. */
  let codesLost = 0;
  /** Stops listening to the window that has pairing open. */
  let unwatch: (() => void) | null = null;

  /** The window that has pairing open, and what it is shown. */
  let owner: PhoneWindow | null = null;
  let pairing: PhoneState['pairing'] = null;
  /** The last test alert, the ID it goes with, and where it was sent. */
  let test: (NonNullable<PhoneState['test']> & { id: string; to?: string | null }) | null = null;
  /** What each window was last sent. */
  const sent = new Map<number, string>();
  /** The keychain has refused. Each ask can put a question to the person, so it isn't asked again until the computer
   *  wakes or the person does something here. What was taken away is tried again anyway (`saveOwed`). */
  let denied = false;
  /** A full reset the person asked for holds here and isn't saved. */
  let unsavedReset = false;
  /** When what was taken away may be saved again without the person. */
  let saveAt = -Infinity;

  function refuse(): void {
    denied = true;
    saveAt = now() + SAVE_RETRY_MS;
    // So that opening phone settings starts the relay again (`retry`).
    if (file.on) error ??= 'no-sealing';
  }

  /** The host's cipher, for as long as it hasn't refused. Whoever reads the store goes through this. */
  function cipher(): SecretCipher {
    const keychain = host.cipher();
    return {
      ...(keychain.sealed ? { sealed: true as const } : {}),
      available: () => {
        if (denied) return false;
        const can = keychain.available();
        if (!can) refuse();
        return can;
      },
      encrypt: (text) => {
        if (denied) throw new Error('the keychain refused before');
        try {
          return keychain.encrypt(text);
        } catch (e) {
          refuse();
          throw e;
        }
      },
      // Not a refusal: a damaged file can't be decrypted either, and the store asks again to tell which it was.
      decrypt: (bytes) => {
        if (denied) throw new Error('the keychain refused before');
        return keychain.decrypt(bytes);
      }
    };
  }

  /** The store couldn't be opened the last time it was tried. */
  const locked = (): 'no-sealing' | 'unreadable' | null => (error === 'no-sealing' || error === 'unreadable' ? error : null);

  /** The file still has a phone, a permission or keys that were taken away: they would be back after a restart. */
  const owesSave = (): boolean => unsavedReset || (store?.owesSave() ?? false);

  function keepTicking(): void {
    if (timer) return;
    timer = setInterval(() => void tick(), TICK_MS);
    timer.unref();
  }

  /** Has the next tries of `saveOwed` made, also with phone access off. */
  function saveLater(): void {
    if (closed || !owesSave()) return;
    if (now() >= saveAt) saveAt = now() + SAVE_RETRY_MS;
    keepTicking();
  }

  /** Asks the keychain even if it has refused, for this alone: nothing else may ask because of it. */
  function saveOwed(): void {
    if (!owesSave()) return;
    const before = denied;
    denied = false;
    saveAt = now() + SAVE_RETRY_MS;
    try {
      if (!unsavedReset) devices().saveOwed();
      else if (resetStore(true)) {
        resetFiles();
        if (!closed) void tellResets().then(push);
      }
    } catch {
      log('[phone] what was taken away could not be saved');
    } finally {
      denied ||= before;
    }
  }

  function devices(): DeviceStore {
    if (store) return store;
    store = createDeviceStore({
      dir: host.dir, cipher, backend: host.backend, remoteInstructions, remoteApprovals, now, log,
      ...(host.builtIn ? { only: { relayOrigin: host.relayOrigin } } : {})
    });
    store.onChange((e) => {
      // Paired: clear QR panel for the owning window.
      if (e.what === 'added') {
        endPanels();
        pairingFailed = undefined;
        relay?.phoneIsNew(PAIR_CHANNEL_ID);
      }
      if (e.what === 'removed') {
        outbox?.dropDevice(e.id);
        if (test?.phone === e.id) test = null;
        gate?.dropDevice(e.id);
      }
      if (e.what === 'permissions') {
        gate?.recheckPermissions(e.id);
      }
      saveLater();
      // A result is about where it was sent. A waiting one has not been sent yet.
      if (test?.phone === e.id && test.state !== 'waiting' && alertedAt(e.id) !== test.to) test = null;
      accessChanged();
      push();
    });
    return store;
  }

  /** Where a phone is alerted. Null: its alerts are off. A place the push service has dropped is still the place the
   *  phone gave, until it gives another. */
  function alertedAt(id: string): string | null {
    const alerts = devices().get(id)?.alerts;
    if (!alerts || alerts.kinds.length === 0) return null;
    return alerts.stopped ? 'stopped' : alerts.subscription?.endpoint ?? null;
  }

  function accessChanged(): void {
    try { host.accessChanged?.(); } catch { log('[phone] the approvals could not be told'); }
  }

  /** Phones that may answer a permission request. */
  const approvers = (): string[] => devices().list().filter((d) => d.can.includes('approve')).map((d) => d.id);

  function sealing(): PhoneState['sealing'] {
    try {
      return devices().state();
    } catch {
      return 'no-sealing';
    }
  }

  /** `asked`: the person did, so a store that couldn't be opened is tried again. Otherwise it is left alone. */
  function state(window?: PhoneWindow, asked = false): PhoneState {
    if (host.floor) {
      return {
        floor: true,
        on: false,
        registered: false,
        sealing: 'ready',
        relayStatus: 'off',
        always: false,
        phones: [],
        waiting: null,
        pairing: null,
        test: null
      };
    }
    const mine = window !== undefined && window.id === owner?.id;
    const sealed = (asked ? null : locked()) ?? sealing();
    const list = sealed === 'no-sealing' || sealed === 'unreadable' ? [] : devices().list();
    const registered = sealed === 'ready' && Boolean(devices().keys().relay);
    const waitingRaw = sealed === 'no-sealing' ? null : devices().waiting();
    const waiting = waitingRaw ? { ...waitingRaw, suggestedName: suggestPhoneName(waitingRaw.kind, list) } : null;
    const connected = new Set(sessions?.list().map((s) => s.device) ?? []);
    const on = file.on && !host.floor;
    const relayStatus: RelayStatus = !on
      ? 'off'
      : locked() || error === 'damaged'
        ? 'error'
        : relay?.status() ?? 'off';
    const untold = sealed === 'ready' && lastReset !== 'not-saved' && devices().pendingResets().length > 0;
    const setUpAgain = !on && sealed === 'ready' && lastReset === null && devices().dropped();
    // Last: looking at the store can have saved it.
    const problem: PhoneError | undefined = (owesSave() && sealed !== 'unreadable' ? 'not-saved' : error)
      ?? (setUpAgain ? 'not-registered' : undefined)
      ?? (relayStatus === 'error' ? 'failed' : relayStatus === 'quota-exceeded' ? 'quota-exceeded' : undefined);
    return {
      floor: host.floor,
      on,
      registered,
      sealing: sealed,
      relayStatus,
      ...(problem ? { error: problem } : {}),
      ...(host.tellsAway?.() === false ? { approvalsAtDesk: true as const } : {}),
      ...(remoteInstructions ? { remoteInstructions: true as const } : {}),
      ...(remoteApprovals ? { remoteApprovals: true as const } : {}),
      ...(relay?.oldPhoneTried() ? { oldApp: true as const } : {}),
      ...(untold ? { reset: 'untold' as const } : lastReset === 'done' ? { reset: 'done' as const } : {}),
      always: file.always === true,
      phones: list.map((d) => ({
        id: d.id, name: d.name, kind: d.kind, mode: modeOf(d.keys), can: d.can, pairedAt: d.pairedAt,
        ...(d.lastSeen !== undefined ? { lastSeen: d.lastSeen } : {}),
        connected: connected.has(d.id),
        alerts: { kinds: d.alerts.kinds, stopped: d.alerts.stopped }
      })),
      waiting,
      ...(pairingFailed ? { pairingFailed } : {}),
      pairing: mine ? pairing : null,
      test: test && { phone: test.phone, state: test.state }
    };
  }

  /** Tells each window what changed for it. Nothing, until something has been enabled or inspected. */
  function push(): void {
    if (closed || !store) return;
    try {
      for (const window of host.windows()) {
        if (window.isDestroyed()) continue;
        const next = state(window);
        const text = JSON.stringify(next);
        if (sent.get(window.id) === text) continue;
        sent.set(window.id, text);
        window.send('phone:changed', next);
      }
    } catch {
      log('[phone] the windows could not be told');
    }
  }

  // ── Pairing QR lifecycle ──────────────────────────────────────────────────

  function endPanels(): void {
    unwatch?.();
    unwatch = null;
    pairing = null;
    owner = null;
  }

  function closePairing(): void {
    endPanels();
    relay?.cancelInvitation();
  }

  function take(window: PhoneWindow): void {
    if (owner?.id === window.id) return;
    closePairing();
    owner = window;
    const gone = (): void => {
      if (owner !== window) return;
      closePairing();
      push();
    };
    window.once('destroyed', gone);
    window.once('did-start-loading', gone);
    unwatch = () => {
      if (window.isDestroyed()) return;
      window.removeListener('destroyed', gone);
      window.removeListener('did-start-loading', gone);
    };
  }

  // ── Alerts & Commands ─────────────────────────────────────────────────────

  function alerts(): AlertOutbox {
    outbox ??= createAlertOutbox({
      dir: host.dir, store: devices(), send: host.send, desk: host.desk, lang: host.lang, text: host.text, now, log,
      needs: () => host.view.attention.now().needs,
      people: () => host.view.attention.now().people,
      jobs: host.view.jobs,
      approvals: () => host.view.approvals?.list() ?? [],
      front: (device) => sessions?.list().some((s) => s.device === device && s.front()) ?? false,
      // Only for Web Push. No phone can pair from there any more, and phase 3 replaces the sending.
      origin: () => 'https://phone.officespecies.com'
    });
    return outbox;
  }

  const activeOfficeId = (): string => host.officeId?.() ?? file.officeId ?? '';

  function commands(): CommandGate {
    gate ??= createCommandGate({
      file: join(host.dir, 'commands.jsonl'), now, log, at: host.at, remoteInstructions, remoteApprovals,
      officeId: activeOfficeId,
      phone: (id) => devices().get(id),
      send: (device, m) => sessions?.list().find((s) => s.device === device)?.send(m),
      office: {
        ...host.act,
        registry: host.view.registry,
        terminal: host.view.terminal,
        cards: host.view.cards,
        jobs: host.view.jobs,
        canStop: (engine) => view?.features()[engine as 'claude' | 'codex']?.stop.state === 'available'
      }
    });
    return gate;
  }

  // ── Relay & Sessions lifecycle ────────────────────────────────────────────

  function ensureRelay(): { sessions: Sessions; relay: RelayClient } {
    if (relay && sessions) return { sessions, relay };
    const phones = devices();
    const madeSessions = createSessions({
      store: phones,
      office: activeOfficeId,
      run: runId,
      lang: host.lang,
      snapshotFor: (s, can) => view!.snapshotFor(s.device, can),
      now,
      log
    });
    const madeRelay = createRelayClient({
      store: phones,
      sessions: madeSessions,
      fetch: host.fetch,
      connectSocket: host.connectSocket,
      pingIntervalMs: host.pingIntervalMs,
      pongTimeoutMs: host.pongTimeoutMs,
      handshakeTimeoutMs: host.handshakeTimeoutMs,
      now,
      log
    });
    madeSessions.onSessions(() => {
      for (const s of madeSessions.list()) {
        const phone = devices().get(s.device);
        if (phone) madeRelay.phoneIsNew(phone.channelId);
      }
      push();
    });
    madeSessions.onMessage((s, m) => {
      if (m.t === 'opened' && test?.id === m.alert && test.phone === s.device) {
        test = { ...test, state: 'opened' };
        push();
      }
      if (m.t === 'alerts' || m.t === 'opened') takeAlertMessage({ store: devices(), outbox: alerts(), log }, s, m);
      else if (m.t === 'command') void commands().take(s, m).then(() => view?.refresh());
      else commands().ask(s, m.ids);
    });
    madeRelay.onStatus(() => push());
    madeRelay.onPairing(() => {
      if (devices().waiting()) pairing = null;
      push();
    });
    madeRelay.onPairingFailed((replaced, codeUsed) => {
      if (codeUsed) {
        pairing = null;
        codesLost++;
      }
      // Two can fail at once, and each may have replaced a phone.
      pairingFailed = {
        replaced: [...(pairingFailed?.replaced ?? []), ...replaced],
        ...(codeUsed || pairingFailed?.codeUsed ? { codeUsed: true as const } : {})
      };
      push();
    });
    sessions = madeSessions;
    relay = madeRelay;
    return { sessions: madeSessions, relay: madeRelay };
  }

  async function startRelay(): Promise<void> {
    if (asleep || closed) return;
    const phones = devices();
    if (phones.state() === 'ready' && !phones.keys().push) {
      phones.setKeys({ ...phones.keys(), push: makePushKeys() });
    }
    const taken = commands();
    if (!view) {
      view = createOfficeView({ ...host.view, sentBy: (mail) => taken.sentBy(mail), now, log });
      view.onChange((changesFor) => {
        if (!sessions) return;
        for (const s of sessions.list()) {
          for (const { n, change } of changesFor(s.device, s.can())) s.send({ t: 'update', n, change });
        }
      });
    }
    const { sessions: madeSessions, relay: madeRelay } = ensureRelay();
    if (timer) clearInterval(timer);
    timer = setInterval(() => void tick(), TICK_MS);
    timer.unref();
    // It can be opened now, and reaching the relay can take a while. Unless the keychain refused partway through this
    // start: opening phone settings has to start it again.
    error = denied ? 'no-sealing' : undefined;
    // It gave up when it was refused the store, and still counts as started.
    if (madeRelay.status() === 'error') madeRelay.reconnectNow();
    await madeRelay.start();
    // Turned off meanwhile.
    if (relay !== madeRelay) {
      await madeRelay.stop('off');
      return;
    }
    if (!detachSessions) detachSessions = madeSessions.attach();
    if (asleep || closed) {
      await madeRelay.stop(closed ? 'quit' : 'sleep');
    }
  }

  /** Changes nothing here once it has waited: phone access may be on again by then. */
  async function halt(why: 'quit' | 'sleep' | 'off'): Promise<void> {
    // There is no time left for them.
    if (why !== 'off') for (const old of leaving.keys()) void old.stop(why);
    if (why !== 'sleep') {
      if (timer) clearInterval(timer);
      timer = null;
    }
    closePairing();
    const stopped = relay?.stop(why);
    if (why !== 'sleep') {
      detachSessions?.();
      detachSessions = null;
    }
    await stopped;
  }

  /** Writes an off that didn't stick, so that the next launch doesn't connect again. */
  function saveOff(): void {
    if (!unsavedOff || file.on) return;
    if (!writeOfficeFile(host.dir, file)) return;
    unsavedOff = false;
    if (error === 'not-saved') error = undefined;
  }

  /** Off when it returns its promise: the person's Disable doesn't wait for its turn (`serial`), so an Enable, a new
   *  code or a start can be under way, and finds its relay gone. Answers with what went wrong. */
  async function off(): Promise<PhoneError | undefined> {
    if (file.on) {
      file = { ...file, on: false };
      unsavedOff = true;
    }
    error = undefined;
    test = null;
    // The code it speaks of is gone with the connection. Which phones were replaced still has to be said.
    pairingFailed = pairingFailed?.replaced.length ? { replaced: pairingFailed.replaced } : undefined;
    saveOff();
    accessChanged();
    const halted = halt('off');
    view?.close();
    view = null;
    relay = null;
    sessions = null;
    const failed: PhoneError | undefined = unsavedOff ? 'not-saved' : undefined;
    if (failed) {
      error = failed;
      keepTicking();
    }
    saveLater();
    await halted;
    return failed;
  }

  async function tick(): Promise<void> {
    if (closed) return;
    if (unsavedOff) {
      saveOff();
      if (!unsavedOff) push();
    }
    if (unsavedAlways && writeOfficeFile(host.dir, file)) unsavedAlways = false;
    if (!asleep && owesSave() && now() >= saveAt) {
      saveOwed();
      push();
    }
    if (asleep || !relay || !file.on) return;
    try {
      if (owner && (owner.isDestroyed() || host.visible?.(owner) === false)) closePairing();
      relay.tick();
      sessions?.tick();
      if (pairing && now() >= pairing.until) {
        pairing = null;
        relay.cancelInvitation(false);
      }
      if (++ticks % REFRESH_TICKS === 0 && (sessions?.list().length ?? 0) > 0) view?.refresh();
      push();
      accessChanged();
      alerts().check();
      gate?.tick();
      await alerts().tick(now());
    } catch {
      log('[phone] phone access had a problem');
    }
  }

  const register = (): ReturnType<RelayClient['register']> => ensureRelay().relay.register({ relayOrigin: host.relayOrigin });

  /** `pressed`: `turnedOff` when the person asked for it. */
  async function enable(pressed: number): Promise<PhoneError | undefined> {
    if (host.floor) return 'floor';
    if (closed) return 'failed';
    if (turnedOff !== pressed) return undefined;
    const phones = devices();
    const sealed = phones.state();
    if (sealed === 'no-sealing' || sealed === 'unreadable') return sealed;
    if (phones.state() === 'damaged') phones.setKeys(phones.keys());
    if (phones.state() !== 'ready') return 'not-saved';

    if (!phones.keys().relay) {
      const reg = await register();
      if (turnedOff !== pressed) return undefined;
      if (!reg.ok) return mapRelayError(reg.error);
    }

    lastReset = null;
    unsavedReset = false;
    const wasOn = file.on;
    error = undefined;
    file = {
      on: true,
      officeId: file.officeId ?? randomBytes(16).toString('base64url'),
      ...(file.always ? { always: true as const } : {})
    };
    if (!writeOfficeFile(host.dir, file)) {
      file = { ...file, on: false };
      unsavedOff ||= wasOn;
      await off();
      return 'not-saved';
    }
    unsavedOff = false;
    await startRelay();
    return undefined;
  }

  /** Leaves word for the next start while the relay is owed a reset, and takes it back once nothing is owed. */
  function noteOwed(phones: DeviceStore): void {
    const marker = join(host.dir, RESET_OWED);
    try {
      if (phones.pendingResets().length > 0) writeFileSync(marker, '', { mode: 0o600 });
      else if (phones.state() === 'ready') rmSync(marker, { force: true });
    } catch {
      log('[phone] a reset still owed to the relay could not be noted');
    }
  }

  /** Until no phone is still being told of a full reset, also of one that came meanwhile. */
  async function goodbyes(): Promise<void> {
    while (leaving.size > 0) await Promise.all(leaving.values());
  }

  /** Sends the relay the resets it is owed, and tries those that fail again later. */
  async function tellResets(): Promise<void> {
    if (telling || closed) return;
    telling = true;
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = null;
    const phones = devices();
    const waits: number[] = [];
    try {
      // The app can quit before the relay answers.
      noteOwed(phones);
      // The relay cuts the phones off at once, and they have to hear first that they are removed.
      await goodbyes();
      if (store !== phones || closed) return;
      await Promise.all(phones.pendingResets().map(async (owed) => {
        const told = await postReset(host.fetch ?? fetch, owed);
        if (told.done) phones.resetSent(owed.routeId);
        else waits.push(told.waitMs);
      }));
      // Forgotten meanwhile: nothing of it may be written again.
      if (store !== phones || closed) return;
      noteOwed(phones);
    } catch {
      log('[phone] the relay could not be told of a reset');
    } finally {
      telling = false;
      // Also one that was added while this ran.
      if (store === phones && !closed && phones.pendingResets().length > 0) {
        resetTimer = setTimeout(() => void tellAgain(), Math.max(RESET_RETRY_MS, ...waits));
        resetTimer.unref();
      }
    }
  }

  /** Not asked for by the person, and each look at a store that can't be opened can make the keychain ask them. So one
   *  look, and nothing more until they open phone settings or the app starts again. */
  async function tellAgain(): Promise<void> {
    if (telling || closed || devices().state() !== 'ready') return;
    await tellResets();
    push();
  }

  /** The part of a full reset that needs the keychain. False when it is not saved yet; then it can be done again. */
  function resetStore(asked: boolean): boolean {
    const phones = devices();
    if (asked) phones.setUnreadableAside();
    const removed = phones.removeAll();
    phones.rotateRelay();
    // At once: the app can quit before the rest is done.
    noteOwed(phones);
    phones.setKeys({});
    return removed && Object.keys(phones.keys()).length === 0;
  }

  /** The rest of a full reset, once its store is saved. */
  function resetFiles(): void {
    unsavedReset = false;
    removeOfficeFile(host.dir);
    rmSync(join(host.dir, 'alerts.json'), { force: true });
    rmSync(join(host.dir, 'commands.jsonl'), { force: true });
    outbox?.close();
    outbox = null;
    gate?.close();
    gate = null;
    file = { on: false };
    unsavedOff = false;
    unsavedAlways = false;
    error = undefined;
    lastReset = 'done';
    if (existsSync(host.dir)) {
      for (const name of readdirSync(host.dir)) {
        if (name.includes('.unreadable-')) rmSync(join(host.dir, name), { recursive: true, force: true });
      }
    }
  }

  /** Holds here at once, whatever the relay says: it is told afterwards (`tellResets`).
   *  `asked`: the person pressed "Full reset", which also gets past files the system won't open. */
  async function resetAll(asked = false): Promise<PhoneError | undefined> {
    const phones = devices();
    lastReset = 'not-saved';
    closePairing();
    // Said before the phones are gone: a session of a phone nobody knows can't be told anything.
    // That can take seconds, and nothing here waits for it. Phone access can be on again before it is over, with another relay client.
    if (relay) {
      const parting = relay;
      leaving.set(parting, parting.stop('removed')
        .catch(() => log('[phone] the phones could not be told of a reset'))
        .finally(() => { leaving.delete(parting); }));
      // Turning off below would cut it short.
      relay = null;
    }
    pairingFailed = undefined;
    const savedAll = resetStore(asked);
    unsavedReset = asked && !savedAll;
    await off();
    if (!savedAll) return phones.state() === 'unreadable' ? 'unreadable' : 'not-saved';
    resetFiles();
    return undefined;
  }

  async function forget(): Promise<void> {
    // Never set up: nothing to remove, and nothing to ask the keychain about.
    if (!existsSync(host.dir)) return;
    let failed: PhoneError | undefined = 'failed';
    denied = false;
    try {
      failed = await resetAll();
    } catch {
      log('[phone] phone access could not be removed');
    }
    try {
      if (failed) await off();
    } catch {
      log('[phone] phone access could not be turned off');
    }
    // While the folder still says what the relay is owed: the app can quit meanwhile.
    await goodbyes();
    if (timer) clearInterval(timer);
    timer = null;
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = null;
    lastReset = null;
    unsavedReset = false;
    let owed: OwedReset[] = [];
    try {
      owed = store?.pendingResets() ?? [];
    } catch {
      log('[phone] the relay could not be told of the reset');
    }
    // A push or a command can still be on its way, and must not write the folder again. What is used next is made anew.
    outbox?.close();
    outbox = null;
    gate?.close();
    gate = null;
    store?.close();
    store = null;
    file = { on: false };
    unsavedOff = false;
    unsavedAlways = false;
    error = undefined;
    // The whole folder, whatever came of that: files that a full reset set aside still hold keys and phones.
    try {
      rmSync(host.dir, { recursive: true, force: true });
    } catch {
      log('[phone] the phone folder could not be deleted');
    }
    // One try: what would be needed for another is gone.
    await Promise.all(owed.map((reset) => postReset(host.fetch ?? fetch, reset)));
  }

  /** Phone access is on: opens the store and starts the relay, or says why not. */
  async function open(): Promise<void> {
    const sealed = devices().state();
    if (sealed === 'damaged') {
      await off();
      error = 'damaged';
      return;
    }
    if (sealed === 'no-sealing' || sealed === 'unreadable') {
      error = sealed;
      return;
    }
    if (!devices().keys().relay) {
      // The person had it on, at addresses this app doesn't use. An older version's files don't say yes to a relay.
      const before = turnedOff;
      const again = devices().dropped() && (await register()).ok;
      if (turnedOff !== before || closed) return;
      if (!again) {
        await off();
        error = 'not-registered';
        return;
      }
    }
    await startRelay();
  }

  async function start(): Promise<void> {
    try {
      file = readOfficeFile(host.dir, now(), log);
      if (host.floor) return;
      if (!file.on) {
        if (existsSync(join(host.dir, RESET_OWED))) void tellAgain();
        return;
      }
      await open();
      // `not-registered` is also what an older version's registration, dropped just now, leaves.
      if ((!error || error === 'not-registered') && devices().pendingResets().length > 0) void tellAgain();
    } catch {
      log('[phone] phone access could not be started');
      error = 'failed';
    }
    push();
  }

  /** The store could not be opened before. */
  const blocked = (): boolean => !closed && !asleep && file.on && !host.floor && locked() !== null;
  let retrying = false;

  /** Only when the person looks, never on a timer: the keychain can ask them to unlock it. */
  function retry(): void {
    if (retrying) return;
    retrying = true;
    // After the answer to the window that asked, which is older than what this tells it.
    setImmediate(() => void serial(async () => {
      if (!blocked()) return;
      try {
        await open();
      } catch {
        log('[phone] phone access could not be started');
        error = 'failed';
      }
      push();
    }).finally(() => { retrying = false; }));
  }

  /** What a window is answered when the person asked. */
  function answer(window: PhoneWindow): PhoneState {
    const next = state(window, true);
    if (blocked() && (next.sealing === 'ready' || next.sealing === 'damaged')) retry();
    return next;
  }

  // ── The settings page IPC ─────────────────────────────────────────────────

  /** One change at a time. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  function handle(channel: string, listener: (window: PhoneWindow, arg: unknown) => unknown): void {
    host.ipc.handle(channel, async (event, arg) => {
      if (!host.allowed(event)) throw new Error('not allowed');
      return listener(event.sender, arg);
    });
  }

  /** A handler that changes something, and answers with how things are then. */
  function action(channel: string, work: (arg: unknown, window: PhoneWindow, pressed: number) => PhoneError | undefined | Promise<PhoneError | undefined>,
    order: <T>(run: () => Promise<T>) => Promise<T> = serial): void {
    handle(channel, (window, arg) => {
      const pressed = turnedOff;
      return order(async (): Promise<PhoneAnswer> => {
        let failed: PhoneError | undefined;
        denied = false;
        try {
          failed = await work(arg, window, pressed);
        } catch {
          log(`[phone] ${channel} failed`);
          failed = 'failed';
        }
        push();
        return { state: answer(window), ...(failed ? { error: failed } : {}) };
      });
    });
  }
  /** The order of what takes access away: at once, whatever waits for the relay. */
  const atOnce = <T>(run: () => Promise<T>): Promise<T> => run();

  /** From what is known already: with phone access off, or a store that couldn't be opened, nothing is asked of the
   *  keychain. So the count is 0 then, even with phones paired, as after a restart. Pressing the button reads the whole
   *  state and lists them. */
  function glance(): PhoneGlance {
    const on = file.on && !host.floor;
    const known = on && !locked() ? state() : null;
    return {
      floor: host.floor, on, problem: known ? hasProblem(known) : error !== undefined || owesSave(),
      phones: known?.phones.length ?? 0, connected: known?.phones.filter((p) => p.connected).length ?? 0
    };
  }

  /** After a moment, so that the phone can be locked. One at a time. */
  function testAlert(id: string): PhoneError | undefined {
    if (!relay || !file.on) return 'failed';
    const device = devices().get(id);
    if (!device?.alerts.subscription || device.alerts.kinds.length === 0 || test?.state === 'waiting') return 'failed';
    const mine: NonNullable<typeof test> = { phone: id, state: 'waiting', id: newAlertId() };
    test = mine;
    setTimeout(() => {
      // Turned off or the phone removed meanwhile.
      if (test !== mine || closed) return;
      void (async () => {
        mine.to = alertedAt(id);
        const went = await alerts().test(id, mine.id).catch(() => false);
        // Tapped on the phone meanwhile: it arrived, whatever the send says.
        if (test !== mine) return;
        const to = alertedAt(id);
        // Changed while it was sent. Stopped is the send's own doing, and has to be told.
        test = to === mine.to || to === 'stopped' ? { ...mine, state: went ? 'sent' : 'failed', to } : null;
        push();
      })();
    }, host.testAfter ?? TEST_AFTER_MS).unref();
    return undefined;
  }

  const saved = (ok: boolean): PhoneError | undefined => (ok ? undefined : 'not-saved');

  // Asked when the person opens phone settings or presses the phone button.
  handle('phone:state', (window) => {
    denied = false;
    const owed = owesSave();
    saveOwed();
    const next = answer(window);
    if (owed) push();
    // Owed, and nothing under way: the store couldn't be opened before.
    if (next.reset === 'untold' && !resetTimer && !telling) setImmediate(() => void tellAgain());
    return next;
  });
  handle('phone:glance', () => glance());
  handle('phone:record', (): RecordRow[] => (host.floor ? [] : commands().record()));
  action('phone:enable', (_arg, _window, pressed) => enable(pressed));
  action('phone:disable', () => {
    turnedOff++;
    return off();
  }, atOnce);
  action('phone:reset', async () => {
    if (host.floor) return 'floor';
    try {
      return await resetAll(true);
    } finally {
      const told = tellResets();
      // With a slow network the person goes on, and the windows hear later that the relay was told.
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([goodbyes(), new Promise<void>((resolve) => { timer = setTimeout(resolve, GOODBYES_SHOWN_MS); })]);
      clearTimeout(timer);
      if (leaving.size > 0) void told.then(push);
      else await told;
    }
  });
  action('phone:newCode', async (_arg, window) => {
    if (host.floor) return 'floor';
    // Turned off since it was asked for, which the answer says.
    if (!file.on) return undefined;
    if (!relay) return 'failed';
    take(window);
    pairingFailed = undefined;
    const asked = relay;
    const res = await asked.createInvitation(host.lang());
    if (!res.ok) {
      if (relay !== asked) return undefined;
      if (owner?.id === window.id) pairing = null;
      return mapRelayError(res.error);
    }
    // The code before this one can have been lost while this one was asked for, which is no longer of interest.
    const failed = pairingFailed as PhoneState['pairingFailed'];
    if (failed?.codeUsed) pairingFailed = failed.replaced.length ? { replaced: failed.replaced } : undefined;
    const lost = codesLost;
    const qr = await svg(res.url);
    if (owner?.id !== window.id || relay !== asked) {
      asked.cancelInvitation();
      devices().endCode();
      return undefined;
    }
    if (codesLost === lost) pairing = { url: res.url, qr, until: res.until };
    return undefined;
  });
  action('phone:cancelCode', (_arg, window) => {
    if (host.floor) return 'floor';
    if (owner?.id === window.id) closePairing();
    return undefined;
  });
  action('phone:confirm', (arg) => {
    if (host.floor) return 'floor';
    const request = field(arg, 'request');
    const name = field(arg, 'name');
    const replaceId = field(arg, 'replaceId');
    if (!isString(request) || !isString(name)) return 'failed';
    if (replaceId !== undefined && !isString(replaceId)) return 'failed';
    const choice: ConfirmChoice = { request, name, ...(replaceId ? { replaceId } : {}) };
    return saved(devices().confirm(choice.request, choice.name, choice.replaceId ? { replaceId: choice.replaceId } : undefined) !== null);
  });
  action('phone:decline', (arg) => {
    if (host.floor) return 'floor';
    const request = field(arg, 'request');
    if (!isString(request)) return 'failed';
    devices().decline(request);
    relay?.cancelInvitation();
    pairing = null;
    return undefined;
  });
  action('phone:permit', (arg) => {
    if (host.floor) return 'floor';
    const id = field(arg, 'id');
    const can = field(arg, 'can');
    if (!isString(id) || !Array.isArray(can) || !can.every((p): p is Permission => p === 'command' || p === 'approve')) return 'failed';
    const most = devices().grantable(id);
    if (most && !can.every((p) => most.includes(p))) return 'failed';
    return saved(devices().permit(id, can));
  });
  action('phone:always', (arg) => {
    const on = field(arg, 'on');
    if (typeof on !== 'boolean' || host.floor) return 'failed';
    const { always: _, ...rest } = file;
    const next: OfficeFile = on ? { ...rest, always: true } : rest;
    const kept = writeOfficeFile(host.dir, next);
    if (kept || !on) {
      file = next;
      unsavedAlways = !kept;
    }
    accessChanged();
    return saved(kept);
  });
  action('phone:testAlert', (arg) => {
    if (host.floor) return 'floor';
    const id = field(arg, 'id');
    return isString(id) ? testAlert(id) : 'failed';
  });
  action('phone:rename', (arg) => {
    if (host.floor) return 'floor';
    const id = field(arg, 'id');
    const name = field(arg, 'name');
    return isString(id) && isString(name) ? saved(devices().rename(id, name)) : 'failed';
  });
  action('phone:remove', (arg) => {
    if (host.floor) return 'floor';
    const id = field(arg, 'id');
    return isString(id) ? saved(devices().remove(id)) : 'failed';
  }, atOnce);

  return {
    start: () => serial(start),
    forget: () => serial(forget),
    suspend() {
      if (closed || asleep) return;
      asleep = true;
      void halt('sleep').catch(() => log('[phone] phone access could not sleep'));
    },
    resume() {
      if (!asleep) return Promise.resolve();
      asleep = false;
      return serial(async () => {
        if (closed || host.floor) return;
        if (!file.on) {
          if (!owesSave()) return;
          saveOwed();
          push();
          return;
        }
        // The look at the store below also saves what was taken away.
        denied = false;
        try {
          const sealed = devices().state();
          if (sealed === 'no-sealing' || sealed === 'unreadable') error = sealed;
          else if (sealed !== 'ready' || (!devices().keys().relay && !devices().dropped())) return;
          else await open();
        } catch {
          log('[phone] phone access could not start again');
          error = 'failed';
        }
        push();
      });
    },
    async stop(why) {
      if (closed) return;
      closed = true;
      if (resetTimer) clearTimeout(resetTimer);
      accessChanged();
      try {
        const halted = halt(why);
        // Before anything is waited for: the app doesn't wait long.
        saveOwed();
        await halted;
        view?.close();
        saveOff();
      } catch {
        log('[phone] phone access could not be stopped');
      }
    },
    tick,
    store: devices,
    approvals: {
      on: () => file.on && !host.floor && !closed && relay !== null,
      paired: () => approvers().length > 0,
      reach: () => {
        const here = new Set(sessions?.list().map((s) => s.device));
        const open = relay?.status() === 'connected';
        return approvers().some((id) => here.has(id) || (open && alerts().canReach(id)));
      },
      available: (engine) => view?.features()[engine as 'claude' | 'codex']?.approvals.state === 'available',
      always: () => file.always === true
    }
  };
}
