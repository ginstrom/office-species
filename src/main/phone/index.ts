/**
 * PHONE ACCESS IN THE APP (contract P13): builds the phone parts from what the
 * host hands in, and answers the settings page. Off means no port, no folder and
 * nothing asked of the keychain.
 *
 * It listens only on the address the person chose. Codes and QR pictures go only
 * to the window that has setup open. A part that fails is shown in the settings
 * and logged in one line; nothing here throws into the app.
 *
 * Electron free: windows, IPC, dialogs, the cipher and the office's sources are
 * handed in.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import QRCode from 'qrcode';
import type { SecretCipher } from '../../core/secrets';
import { androidTrust } from '../../shared/phone/trust-android';
import { iosTrust } from '../../shared/phone/trust-ios';
import type { Permission } from '../../shared/phone/protocol';
import type { NetBird, OwnCertificateChoice, PhoneAddress, PhoneAnswer, PhoneError, PhoneGlance, PhoneNetwork, PhoneState } from '../../shared/phoneDesk';
import { createAlertOutbox, makePushKeys, takeAlertMessage, type AlertOutbox, type SendPush } from './alerts';
import { canServeOn, isLoopback, isVpnAddress, listAddresses, type Interfaces } from './addresses';
import { fingerprint, readOwnCertificate } from './cert';
import { createCommandGate, type CommandGate, type GateDeps, type GateOffice } from './commands';
import { createDeviceStore, type DeviceStore } from './devices';
import { isOwnChoice, readOfficeFile, removeOfficeFile, writeOfficeFile, type OfficeFile } from './officeFile';
import { createPhoneServer, type PhoneServer } from './server';
import { createSignals, plainAddress } from './signals';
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
  /** The built phone app, `out/phone`. */
  files: string;
  cipher: () => SecretCipher;
  /** `safeStorage.getSelectedStorageBackend()`, on Linux only. */
  backend?: () => string | undefined;
  interfaces?: () => Interfaces;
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
  /** Asks where to put the file, and writes it. False when nothing was saved. */
  saveFile: (window: PhoneWindow, name: string, body: Uint8Array) => Promise<boolean>;
  /** The path of a file the person picks, or null. */
  pickFile: (window: PhoneWindow) => Promise<string | null>;
  /** Looks for NetBird (./netbird). Not given: it isn't there. */
  netbird?: () => Promise<NetBird>;
  /** An extra floor never starts a server. */
  floor: boolean;
  /** Development only: 127.0.0.1 is offered as an address. */
  loopback: boolean;
  now?: () => number;
  log?: (line: string) => void;
  firstPort?: number;
  setupPort?: number;
  /** The tests' way to shorten the wait before a test alert. */
  testAfter?: number;
}

export interface Phone {
  /** At the app's start: listens again if it was on. */
  start(): Promise<void>;
  suspend(): void;
  resume(): Promise<void>;
  stop(why: 'quit'): Promise<void>;
  /** The whole app is starting over: what "Remove everything" removes. Doesn't reject. */
  forget(): Promise<void>;
  /** What happens by itself, once a second while on. */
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
/** A code is replaced this long before it ends. */
const RENEW_MS = 20_000;
/** Time to lock the phone before the test alert comes. */
const TEST_AFTER_MS = 10_000;
const LOOPBACK = '127.0.0.1';

const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const field = (arg: unknown, key: string): unknown => (typeof arg === 'object' && arg !== null ? (arg as Record<string, unknown>)[key] : undefined);
const svg = (text: string): Promise<string> => QRCode.toString(text, { type: 'svg', margin: 2 });

export function createPhone(host: PhoneHost): Phone {
  const now = host.now ?? Date.now;
  const log = host.log ?? ((line: string) => console.log(line));
  let store: DeviceStore | null = null;
  let server: PhoneServer | null = null;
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
  /** Phones no longer have Codex's and helpers' requests at the desk, and the file still says they do. */
  let unsavedAlways = false;
  /** Stops listening to the window that has setup open. */
  let unwatch: (() => void) | null = null;

  /** The window that has setup open, and what it is shown. */
  let owner: PhoneWindow | null = null;
  let setupPage: PhoneState['setup'] = null;
  let code: PhoneState['code'] = null;
  let codeWanted = false;
  const signals = createSignals({
    paired: (address) => server?.sessions().some((s) => plainAddress(s.address) === address) ?? false,
    changed: () => push()
  });
  /** The last test alert, and the ID it went with. */
  let test: { phone: string; state: 'waiting' | 'sent' | 'opened' | 'failed'; at: number; id?: string } | null = null;
  /** What each window was last sent. */
  const sent = new Map<number, string>();

  function devices(): DeviceStore {
    if (store) return store;
    store = createDeviceStore({ dir: host.dir, cipher: host.cipher, backend: host.backend, now, log });
    store.onChange((e) => {
      // Paired: there is nothing left to set up.
      if (e.what === 'added') endPanels();
      if (e.what === 'removed') {
        outbox?.dropDevice(e.id);
        if (test?.phone === e.id) test = null;
        gate?.dropDevice(e.id);
      }
      accessChanged();
      push();
    });
    return store;
  }

  function accessChanged(): void {
    try { host.accessChanged?.(); } catch { log('[phone] the approvals could not be told'); }
  }

  /** Phones that may answer a permission request. */
  const approvers = (): string[] => devices().list().filter((d) => d.can.includes('approve')).map((d) => d.id);

  function interfaces(): Interfaces {
    try {
      return (host.interfaces ?? networkInterfaces)();
    } catch {
      log('[phone] the network interfaces could not be read');
      return {};
    }
  }

  function addresses(): PhoneAddress[] {
    if (host.floor) return [];
    const offered = listAddresses(interfaces());
    if (host.loopback) offered.push({ address: LOOPBACK, name: 'loopback', vpn: false });
    return offered.map((a) => ({ ...a, current: a.address === file.address }));
  }

  /** An address the app may listen on at all. A file that names another one is not obeyed. */
  const usable = (address: string): boolean => canServeOn(address) && (host.loopback || !isLoopback(address));

  // ── What the windows are told ──────────────────────────────────────────────

  function sealing(): PhoneState['sealing'] {
    try {
      return devices().state();
    } catch {
      return 'no-sealing';
    }
  }

  function state(window?: PhoneWindow): PhoneState {
    const mine = window !== undefined && window.id === owner?.id;
    const status = server?.status();
    const sealed = sealing();
    const list = sealed === 'no-sealing' ? [] : devices().list();
    const connected = new Set(server?.sessions().map((s) => s.device) ?? []);
    const root = sealed === 'no-sealing' || file.own ? undefined : devices().keys().chain?.root;
    const problem = error ?? (status?.state === 'error' ? status.error : undefined);
    return {
      floor: host.floor,
      on: file.on && !host.floor,
      ...(file.address ? { address: file.address } : {}),
      ...(file.own ? { own: { name: file.own.name } } : {}),
      vpn: file.address ? isVpnAddress(file.address, interfaces()) : false,
      sealing: sealed,
      status: !file.on || host.floor ? 'off' : problem ? 'error' : status?.state ?? 'off',
      ...(status?.url ? { url: status.url } : {}),
      ...(problem ? { error: problem } : {}),
      ...(root ? { fingerprint: fingerprint(Buffer.from(root, 'base64')) } : {}),
      ...(host.tellsAway?.() === false ? { approvalsAtDesk: true as const } : {}),
      always: file.always === true,
      phones: list.map((d) => ({
        id: d.id, name: d.name, kind: d.kind, can: d.can, pairedAt: d.pairedAt,
        ...(d.lastSeen !== undefined ? { lastSeen: d.lastSeen } : {}),
        connected: connected.has(d.id),
        alerts: { kinds: d.alerts.kinds, stopped: d.alerts.stopped }
      })),
      waiting: sealed === 'no-sealing' ? null : devices().waiting(),
      setup: mine ? setupPage : null,
      code: mine ? code : null,
      signals: mine ? signals.seen() : [],
      test: test && { phone: test.phone, state: test.state }
    };
  }

  /** Tells each window what changed for it. Nothing, until something has been on. */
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

  // ── Setup: the page and the code ───────────────────────────────────────────

  function endCode(): void {
    codeWanted = false;
    code = null;
    store?.endCode();
  }

  function endPanels(): void {
    unwatch?.();
    unwatch = null;
    codeWanted = false;
    code = null;
    setupPage = null;
    owner = null;
    signals.close();
  }

  /** Closing setup: no code works, and the setup page closes. */
  function closeSetup(): void {
    endPanels();
    endCode();
    void server?.setup(false);
  }

  function take(window: PhoneWindow): void {
    if (owner?.id === window.id) return;
    closeSetup();
    owner = window;
    signals.open();
    const gone = (): void => {
      if (owner !== window) return;
      closeSetup();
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

  /** A code of its own for step 3, replaced before it ends and after one is used. Never while a phone waits. */
  async function renewCode(force = false): Promise<void> {
    const url = server?.status();
    if (!codeWanted || !url?.url || url.state !== 'on') {
      code = null;
      return;
    }
    if (devices().waiting()) {
      code = null;
      return;
    }
    if (!force && code && now() < code.until - RENEW_MS) return;
    const next = devices().newCode();
    const at = `${url.url}/#/pair/${next.code}`;
    const qr = await svg(at);
    // Closed while the picture was drawn: the code must not stay.
    if (!codeWanted) return devices().endCode();
    code = { ...next, url: at, qr };
  }

  // ── Alerts ─────────────────────────────────────────────────────────────────

  function alerts(): AlertOutbox {
    outbox ??= createAlertOutbox({
      dir: host.dir, store: devices(), send: host.send, desk: host.desk, lang: host.lang, text: host.text, now, log,
      needs: () => host.view.attention.now().needs,
      people: () => host.view.attention.now().people,
      jobs: host.view.jobs,
      approvals: () => host.view.approvals?.list() ?? [],
      front: (device) => server?.sessions().some((s) => s.device === device && s.front()) ?? false,
      origin: () => server?.status().url
    });
    return outbox;
  }

  // ── Commands ───────────────────────────────────────────────────────────────

  /** One for as long as the app runs: phone access off and on again doesn't stop what is on its way. */
  function commands(): CommandGate {
    gate ??= createCommandGate({
      file: join(host.dir, 'commands.jsonl'), now, log, at: host.at,
      phone: (id) => devices().get(id),
      send: (device, m) => server?.sessions().find((s) => s.device === device)?.send(m),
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

  // ── Running ────────────────────────────────────────────────────────────────

  function run(): PhoneServer {
    if (server) return server;
    const taken = commands();
    view ??= createOfficeView({ ...host.view, sentBy: (mail) => taken.sentBy(mail), now, log });
    server = createPhoneServer({
      store: devices(), office: () => file.officeId ?? '', files: host.files, lang: host.lang, text: host.text,
      snapshotFor: (s) => view!.snapshotFor(s.device, s.can()), seen: signals.note,
      interfaces: host.interfaces, now, log, firstPort: host.firstPort, setupPort: host.setupPort
    });
    const made = server;
    view.onChange((changesFor) => {
      for (const s of made.sessions()) {
        for (const { n, change } of changesFor(s.device, s.can())) s.send({ t: 'update', n, change });
      }
    });
    made.onPairing(() => {
      // A phone waits: its code is used up.
      if (devices().waiting()) code = null;
      push();
    });
    made.onSessions(push);
    made.onMessage((s, m) => {
      if (m.t === 'opened' && test?.id === m.alert && test.phone === s.device) {
        test = { ...test, state: 'opened' };
        push();
      }
      if (m.t === 'alerts' || m.t === 'opened') takeAlertMessage({ store: devices(), outbox: alerts(), log }, s, m);
      // Cards don't announce themselves, so what a command changed is looked for at once.
      else if (m.t === 'command') void commands().take(s, m).then(() => view?.refresh());
      else commands().ask(s, m.ids);
    });
    return server;
  }

  /** Starts listening where `file` says. */
  async function listen(): Promise<PhoneError | undefined> {
    const { address, port, own } = file;
    if (!address || !usable(address)) return 'no-address';
    if (asleep || closed) return undefined;
    const phones = devices();
    if (phones.state() === 'ready' && !phones.keys().push) phones.setKeys({ ...phones.keys(), push: makePushKeys() });
    const made = run();
    const got = await made.start({ address, port, own });
    // Put to sleep or quit while it started.
    if (asleep || closed) return undefined;
    if (timer) clearInterval(timer);
    timer = setInterval(() => void tick(), TICK_MS);
    timer.unref();
    if ('port' in got) {
      keepPort(got.port);
      return undefined;
    }
    return made.status().state === 'waiting-for-address' ? undefined : got.error;
  }

  function keepPort(port: number): void {
    if (file.port === port) return;
    file = { ...file, port };
    if (!writeOfficeFile(host.dir, file)) log('[phone] the phone settings could not be saved');
  }

  async function halt(why: 'quit' | 'sleep' | 'off'): Promise<void> {
    if (why !== 'sleep') {
      if (timer) clearInterval(timer);
      timer = null;
    }
    closeSetup();
    await server?.stop(why);
  }

  /** Writes an off that didn't stick, so that the next launch doesn't open the port again. */
  function saveOff(): void {
    if (!unsavedOff || file.on) return;
    if (!writeOfficeFile(host.dir, file)) return;
    unsavedOff = false;
    if (error === 'not-saved') error = undefined;
  }

  async function off(): Promise<void> {
    // Off in the file first: a quit while the port closes must not bring it back.
    if (file.on) {
      file = { ...file, on: false };
      unsavedOff = true;
    }
    error = undefined;
    saveOff();
    accessChanged();
    await halt('off');
    view?.close();
    view = null;
    server = null;
    if (!unsavedOff) return;
    error = 'not-saved';
    timer = setInterval(() => void tick(), TICK_MS);
    timer.unref();
  }

  async function tick(): Promise<void> {
    if (closed) return;
    if (unsavedOff) {
      saveOff();
      if (!unsavedOff) push();
    }
    if (unsavedAlways && writeOfficeFile(host.dir, file)) unsavedAlways = false;
    if (asleep || !server || !file.on) return;
    try {
      if (owner && (owner.isDestroyed() || host.visible?.(owner) === false)) closeSetup();
      const url = server.status();
      // A port found only when the address appeared.
      if (url.state === 'on' && url.url && file.port === undefined) keepPort(Number(new URL(url.url).port || 443));
      if (setupPage && now() >= setupPage.until) setupPage = null;
      await renewCode();
      // Cards, the roster and terminals don't announce themselves.
      if (++ticks % REFRESH_TICKS === 0 && server.sessions().length > 0) view?.refresh();
      push();
      // A prompt that a phone can have by now becomes a request first, so that it alerts once.
      accessChanged();
      alerts().check();
      gate?.tick();
      await alerts().tick(now());
    } catch {
      log('[phone] phone access had a problem');
    }
  }

  async function turnOn(arg: unknown): Promise<PhoneError | undefined> {
    if (host.floor) return 'floor';
    if (closed) return 'failed';
    const address = field(arg, 'address');
    // Not said: the certificate of your own that is in use stays. Null: it is dropped.
    const ownArg = field(arg, 'own');
    if (!isString(address) || !usable(address) || !addresses().some((a) => a.address === address)) return 'no-address';
    if (ownArg !== undefined && ownArg !== null && !isOwnChoice(ownArg)) return 'certificate';
    const own: OwnCertificateChoice | undefined = ownArg === undefined ? file.own
      : ownArg === null ? undefined : { name: ownArg.name.trim(), chainFile: ownArg.chainFile, keyFile: ownArg.keyFile };
    const phones = devices();
    if (phones.state() === 'no-sealing') return 'no-sealing';
    // The damaged file was set aside. Saving what is here now clears it.
    if (phones.state() === 'damaged') phones.setKeys(phones.keys());
    if (phones.state() !== 'ready') return 'not-saved';
    if (own) {
      const read = readOwnCertificate(own, now());
      if ('error' in read) return `own-${read.error}`;
    }
    // Phones reach the office by this name. Under another one, each has to trust it and pair again,
    // and they are removed only when the person has said so.
    const before = file.own?.name ?? file.address;
    if (before && before !== (own?.name ?? address) && phones.list().length > 0) {
      if (field(arg, 'removePhones') !== true) return 'not-confirmed';
      if (!phones.removeAll()) return 'not-saved';
    }

    const wasOn = file.on;
    await halt('off');
    error = undefined;
    file = { on: true, address, ...(file.port ? { port: file.port } : {}), officeId: file.officeId ?? randomBytes(16).toString('base64url'), ...(own ? { own } : {}), ...(file.always ? { always: true as const } : {}) };
    if (!writeOfficeFile(host.dir, file)) {
      file = { ...file, on: false };
      unsavedOff ||= wasOn;
      await off();
      return 'not-saved';
    }
    unsavedOff = false;
    let failed = await listen();
    // With no phone to lose, another port does as well.
    if (failed === 'port' && file.port !== undefined && phones.list().length === 0) {
      delete file.port;
      failed = await listen();
    }
    if (failed) {
      await off();
      if (wasOn) log('[phone] phone access was turned off, since it could not start');
    }
    return failed;
  }

  async function removeAll(): Promise<PhoneError | undefined> {
    const phones = devices();
    const removed = phones.removeAll();
    phones.setKeys({});
    const saved = removed && Object.keys(phones.keys()).length === 0;
    await off();
    if (!saved) return 'not-saved';
    removeOfficeFile(host.dir);
    rmSync(join(host.dir, 'alerts.json'), { force: true });
    rmSync(join(host.dir, 'commands.jsonl'), { force: true });
    outbox = null;
    gate?.close();
    gate = null;
    file = { on: false };
    unsavedOff = false;
    unsavedAlways = false;
    error = undefined;
    // What was set aside earlier holds old keys.
    for (const name of readdirSync(host.dir)) if (name.includes('.unreadable-')) rmSync(join(host.dir, name), { recursive: true, force: true });
    return undefined;
  }

  async function forget(): Promise<void> {
    // Never set up: nothing to remove, and nothing to ask the keychain about.
    if (!existsSync(host.dir)) return;
    let failed: PhoneError | undefined = 'failed';
    try {
      failed = await removeAll();
    } catch {
      log('[phone] phone access could not be removed');
    }
    // The keys and the phones have to be gone either way.
    if (!failed) return;
    try {
      await off();
      if (timer) clearInterval(timer);
      timer = null;
      rmSync(host.dir, { recursive: true, force: true });
    } catch {
      log('[phone] the phone folder could not be deleted');
    }
  }

  async function start(): Promise<void> {
    try {
      file = readOfficeFile(host.dir, now(), log);
      if (!file.on || host.floor) return;
      const sealed = devices().state();
      if (sealed === 'damaged') {
        await off();
        error = 'damaged';
        return;
      }
      error = sealed === 'no-sealing' ? 'no-sealing' : await listen();
    } catch {
      log('[phone] phone access could not be started');
      error = 'failed';
    }
    push();
  }

  // ── The settings page ──────────────────────────────────────────────────────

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
  function action(channel: string, work: (arg: unknown, window: PhoneWindow) => PhoneError | undefined | Promise<PhoneError | undefined>,
    order: <T>(run: () => Promise<T>) => Promise<T> = serial): void {
    handle(channel, (window, arg) => order(async (): Promise<PhoneAnswer> => {
      let failed: PhoneError | undefined;
      try {
        failed = await work(arg, window);
      } catch {
        log(`[phone] ${channel} failed`);
        failed = 'failed';
      }
      push();
      return { state: state(window), ...(failed ? { error: failed } : {}) };
    }));
  }

  /** From what is known already: with phone access off, nothing is asked of the keychain. */
  function glance(): PhoneGlance {
    const on = file.on && !host.floor;
    const known = on ? state() : null;
    return {
      floor: host.floor, on, problem: known?.status === 'error' || (!on && error !== undefined),
      phones: known?.phones.length ?? 0, connected: known?.phones.filter((p) => p.connected).length ?? 0
    };
  }

  async function network(): Promise<PhoneNetwork> {
    const offered = addresses();
    let netbird: NetBird = { state: 'missing' };
    try {
      netbird = await host.netbird?.() ?? netbird;
    } catch {
      log('[phone] NetBird could not be asked');
    }
    // It only names an address. One that isn't this computer's isn't offered because of it.
    if (netbird.state === 'connected' && !offered.some((a) => a.address === (netbird as { address: string }).address)) netbird = { state: 'installed' };
    return { addresses: offered, netbird };
  }

  /** After a moment, so that the phone can be locked. */
  function testAlert(id: string): PhoneError | undefined {
    const device = devices().get(id);
    if (!server || !file.on || !device?.alerts.subscription || device.alerts.kinds.length === 0) return 'failed';
    if (test && (test.state === 'waiting' || now() < test.at + TEST_AFTER_MS)) return 'failed';
    const mine = { phone: id, state: 'waiting' as const, at: now() };
    test = mine;
    setTimeout(() => {
      if (test !== mine || closed) return;
      void (async () => {
        const sentAs = file.on ? await alerts().test(id).catch(() => null) : null;
        if (test !== mine) return;
        test = { ...mine, at: now(), ...(sentAs ? { state: 'sent', id: sentAs } : { state: 'failed' }) };
        push();
      })();
    }, host.testAfter ?? TEST_AFTER_MS).unref();
    return undefined;
  }

  const saved = (ok: boolean): PhoneError | undefined => (ok ? undefined : 'not-saved');

  handle('phone:state', (window) => state(window));
  handle('phone:glance', () => glance());
  handle('phone:addresses', () => addresses());
  handle('phone:network', () => network());
  handle('phone:record', () => (host.floor ? [] : commands().record()));
  handle('phone:pickFile', (window) => host.pickFile(window));
  action('phone:turnOn', turnOn);
  action('phone:turnOff', async () => {
    await off();
    return error;
  });
  action('phone:removeAll', removeAll);
  action('phone:setup', async (arg, window) => {
    if (field(arg, 'open') !== true) return void (owner?.id === window.id && closeSetup());
    if (!server || !file.on) return 'failed';
    take(window);
    const page = await server.setup(true);
    setupPage = page && owner === window ? { ...page, qr: await svg(page.url) } : null;
    return undefined;
  });
  action('phone:code', async (arg, window) => {
    // Ends the code alone: the setup page may still be in use.
    if (field(arg, 'open') === false) return void (owner?.id === window.id && endCode());
    if (!server || !file.on) return 'failed';
    take(window);
    codeWanted = true;
    await renewCode(true);
    return undefined;
  });
  action('phone:saveRoot', async (arg, window) => {
    const platform = field(arg, 'platform');
    const root = file.own ? undefined : devices().keys().chain?.root;
    if ((platform !== 'ios' && platform !== 'android') || !root) return 'certificate';
    // The same file the setup page gives.
    const { name, body } = (platform === 'ios' ? iosTrust : androidTrust).file;
    await host.saveFile(window, name, body(Buffer.from(root, 'base64')));
    return undefined;
    // Not in the queue: turning off must not wait for a dialog.
  }, (run) => run());
  action('phone:confirm', (arg) => {
    const request = field(arg, 'request');
    const name = field(arg, 'name');
    if (!isString(request) || !isString(name)) return 'failed';
    return saved(devices().confirm(request, name) !== null);
  });
  action('phone:decline', async (arg) => {
    const request = field(arg, 'request');
    if (!isString(request)) return 'failed';
    devices().decline(request);
    // Its code is used up, so the next phone gets another.
    code = null;
    await renewCode();
    return undefined;
  });
  action('phone:permit', (arg) => {
    const id = field(arg, 'id');
    const can = field(arg, 'can');
    if (!isString(id) || !Array.isArray(can) || !can.every((p): p is Permission => p === 'command' || p === 'approve')) return 'failed';
    return saved(devices().permit(id, can));
  });
  action('phone:always', (arg) => {
    const on = field(arg, 'on');
    if (typeof on !== 'boolean' || host.floor) return 'failed';
    const { always: _, ...rest } = file;
    const next: OfficeFile = on ? { ...rest, always: true } : rest;
    const kept = writeOfficeFile(host.dir, next);
    // Not saved: turning it off holds all the same and is tried again, and turning it on doesn't.
    if (kept || !on) {
      file = next;
      unsavedAlways = !kept;
    }
    accessChanged();
    return saved(kept);
  });
  action('phone:testAlert', (arg) => {
    const id = field(arg, 'id');
    return isString(id) ? testAlert(id) : 'failed';
  });
  action('phone:rename', (arg) => {
    const id = field(arg, 'id');
    const name = field(arg, 'name');
    return isString(id) && isString(name) ? saved(devices().rename(id, name)) : 'failed';
  });
  action('phone:remove', (arg) => {
    const id = field(arg, 'id');
    return isString(id) ? saved(devices().remove(id)) : 'failed';
  });

  return {
    start: () => serial(start),
    forget: () => serial(forget),
    suspend() {
      if (closed) return;
      asleep = true;
      // `bye: sleep` goes out here and now; closing the port is not waited for.
      void halt('sleep').catch(() => log('[phone] phone access could not sleep'));
    },
    resume() {
      if (!asleep) return Promise.resolve();
      asleep = false;
      return serial(async () => {
        if (closed || !file.on || host.floor) return;
        try {
          error = await listen();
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
      accessChanged();
      try {
        await halt(why);
        view?.close();
        saveOff();
      } catch {
        log('[phone] phone access could not be stopped');
      }
    },
    tick,
    store: devices,
    approvals: {
      on: () => file.on && !host.floor && !closed && server !== null,
      paired: () => approvers().length > 0,
      reach: () => {
        const here = new Set(server?.sessions().map((s) => s.device));
        const open = server?.status().state === 'on';
        return approvers().some((id) => here.has(id) || (open && alerts().canReach(id)));
      },
      available: (engine) => view?.features()[engine as 'claude' | 'codex']?.approvals.state === 'available',
      always: () => file.always === true
    }
  };
}
