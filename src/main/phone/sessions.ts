/**
 * THE RULES OF A PHONE'S CONNECTION: hello, then a signature, then a session.
 * It takes messages and sends messages through a `Link`, and knows nothing of sockets.
 *
 * Electron free: the store, the clock and the snapshot are handed in.
 */
import { randomBytes } from 'node:crypto';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import { statement } from '../../shared/phone/phoneKeys';
import {
  MIN_PHONE_PROTOCOL, PHONE_PROTOCOL, SUPPORTED_PHONE_PROTOCOL,
  negotiatePhoneVersion, readFromPhone, signedText,
  type AlertSettings, type FromOffice, type FromPhone, type Permission, type PhoneSnapshot
} from '../../shared/phone/protocol';
import { samePublicKey, type DeviceChange, type DeviceStore, type PhoneDevice } from './devices';
import { signedBy } from './signatures';

export interface PhoneSession {
  device: string;
  can(): Permission[];
  front(): boolean;
  send(m: FromOffice): void;
  /** The office ID this session authenticated against. */
  office?: () => string;
  /** True only after desktop authentication AND initial fresh snapshot (`welcome`) have completed. */
  ready?: () => boolean;
}
export type PhoneRequest = Extract<FromPhone, { t: 'command' | 'ask' | 'alerts' | 'opened' }>;
export type ByeWhy = Extract<FromOffice, { t: 'bye' }>['why'];
export interface ConnectAuthContext {
  handshakeHash: Uint8Array;
  expectedDeviceId: string;
}

/** One connection, as the rules see it. */
export interface Link {
  send(text: string): void;
  /** Close it, after what was sent. */
  end(): void;
  /** Cut it off now. */
  drop(): void;
  /** Bytes sent that the phone hasn't taken. */
  buffered(): number;
}
export interface Connection {
  receive(text: string): void;
  /** A frame that could not be read: too long, binary or broken. */
  broke(): void;
  closed(): void;
}

export interface SessionsDeps {
  store: DeviceStore;
  office: () => string;
  run: string;
  lang: () => string;
  snapshotFor: (session: PhoneSession, can: readonly Permission[]) => { n: number; snapshot: PhoneSnapshot };
  now?: () => number;
  log?: (line: string) => void;
}

export interface Sessions {
  /** May this address open another connection? Counts it if so. Not when `device` has just had the whole office several times. */
  admit(address: string, device?: string): boolean;
  connect(address: string, link: Link, authContext: ConnectAuthContext): Connection;
  /** Deadlines. Call about once a second. */
  tick(): void;
  list(): PhoneSession[];
  /** Says why to every phone and closes every connection. */
  end(why: ByeWhy): void;
  /** Follow the store's changes until the returned function is called. */
  attach(): () => void;
  onMessage(cb: (s: PhoneSession, m: PhoneRequest) => void): () => void;
  onSessions(cb: () => void): () => void;
}

/** A phone with this much unread is not reading. A snapshot is far smaller. */
const BUFFER_LIMIT = 8 * 1024 * 1024;
const MINUTE = 60_000;
/** A phone hears of its alert settings at most this often. */
const ALERTS_MS = 1000;
/**
 * How often a phone that connects again and again gets the whole office: this many times in so long. Each can be
 * 17 frames, and the relay ends this computer's connection, and so every phone's, over 240 frames a second.
 */
const WELCOMES = 4;
const WELCOMES_MS = 2000;

/** A visible phone asks every 90 seconds whether this computer is there. One that is silent for longer has gone without a word. */
const FRONT_MS = 120_000;

interface Conn {
  address: string;
  link: Link;
  state: 'hello' | 'session' | 'done';
  nonce: string;
  office: string;
  openedAt: number;
  version: number;
  authContext: ConnectAuthContext;
  publicKey?: string;
  session?: PhoneSession;
  front: boolean;
  /** When it last said anything. */
  heardAt: number;
  /** It said more than it may. Only its stops are still heard, until the next tick closes it. */
  over: boolean;
  /** When it was last told of a change to its alert settings, and whether the next tick has to. */
  alertsAt: number;
  alertsDue: boolean;
  /** The number of the last alert settings it sent, which every answer repeats. */
  alertsN: number;
}

/** What a phone may still say, as of `at`. */
interface Allowance { left: number; at: number }

function refilled(a: Allowance, now: number): Allowance {
  const back = (Math.max(0, now - a.at) / 1000) * PHONE_LIMITS.messagesPerSecond;
  return { left: Math.min(PHONE_LIMITS.messageBurst, a.left + back), at: now };
}

/** Would storing these leave the phone's alerts as they are? An address that is refused is never the stored one. */
function sameAlerts(stored: PhoneDevice['alerts'], m: Extract<FromPhone, { t: 'alerts' }>): boolean {
  const kinds = new Set(m.kinds);
  const a = stored.subscription;
  const b = m.subscription;
  const samePlace = a && b
    ? a.endpoint === b.endpoint && (a.expirationTime ?? null) === (b.expirationTime ?? null)
      && a.keys?.p256dh === b.keys?.p256dh && a.keys?.auth === b.keys?.auth
    : !a && !b;
  // Stopped lasts only while there is no address: see `takeAlertMessage`.
  const sameStopped = !stored.stopped || (!b && kinds.size > 0);
  return samePlace && sameStopped && kinds.size === stored.kinds.length && stored.kinds.every((k) => kinds.has(k));
}

export function createSessions(deps: SessionsDeps): Sessions {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(line));
  const conns = new Set<Conn>();
  const connects = new Map<string, number[]>();
  /** When each phone signed in, by device. */
  const welcomes = new Map<string, number[]>();
  const failures = new Map<string, { count: number; until: number; at: number }>();
  /** By device, not by connection: connecting again gives nothing back. */
  const allowances = { messages: new Map<string, Allowance>(), stops: new Map<string, Allowance>() };
  const messageListeners = new Set<(s: PhoneSession, m: PhoneRequest) => void>();
  const sessionListeners = new Set<() => void>();

  function tell<A extends unknown[]>(listeners: Set<(...args: A) => void>, ...args: A): void {
    for (const cb of [...listeners]) {
      try { cb(...args); } catch { log('[phone] a listener for phone sessions failed'); }
    }
  }
  function listen<T>(set: Set<T>, cb: T): () => void {
    set.add(cb);
    return () => { set.delete(cb); };
  }

  function send(c: Conn, m: FromOffice): void {
    if (c.state === 'done') return;
    try {
      if (c.link.buffered() > BUFFER_LIMIT) {
        log('[phone] dropped a phone that was not reading');
        finish(c);
        c.link.drop();
        return;
      }
      c.link.send(JSON.stringify(m));
    } catch {
      log('[phone] a message to a phone could not be sent');
    }
  }

  /** The connection is over, whoever ended it. */
  function finish(c: Conn): void {
    if (c.state === 'done') return;
    c.state = 'done';
    conns.delete(c);
    if (c.session) {
      store.seen(c.session.device, now());
      tell(sessionListeners);
    }
  }

  function end(c: Conn, last?: FromOffice): void {
    if (c.state === 'done') return;
    if (last) send(c, last);
    finish(c);
    c.link.end();
  }

  const blocked = (address: string): boolean => (failures.get(address)?.until ?? 0) > now();

  function failed(address: string): void {
    const f = failures.get(address) ?? { count: 0, until: 0, at: now() };
    // A try counts for a minute after the last one.
    if (now() - f.at >= MINUTE) f.count = 0;
    f.at = now();
    f.count++;
    if (f.count >= PHONE_LIMITS.failedTries) {
      f.count = 0;
      f.until = now() + PHONE_LIMITS.failedWaitMs;
      log('[phone] too many failed tries from one address');
    }
    failures.set(address, f);
  }

  /** A try that failed: counted, answered and closed. */
  function refuse(c: Conn, why?: Extract<FromOffice, { t: 'no' }>['why']): void {
    failed(c.address);
    end(c, why && { t: 'no', why });
  }

  const alertSettings = (c: Conn, { alerts }: PhoneDevice): AlertSettings =>
    ({ key: store.keys().push?.publicKey ?? '', kinds: alerts.kinds, stopped: alerts.stopped, n: c.alertsN });

  /** A phone can change them 30 times at once. It's told of the first at once, and of the rest together. */
  function tellAlerts(c: Conn): void {
    c.alertsDue = now() - c.alertsAt < ALERTS_MS;
    if (c.alertsDue) return;
    sendAlerts(c);
  }

  function sendAlerts(c: Conn): void {
    c.alertsDue = false;
    const device = c.session && store.get(c.session.device);
    if (!device) return;
    c.alertsAt = now();
    send(c, { t: 'alerts', alerts: alertSettings(c, device) });
  }

  function welcome(c: Conn, session: PhoneSession): boolean {
    try {
      const device = store.get(session.device);
      if (!device) return false;
      const { n, snapshot } = deps.snapshotFor(session, device.can);
      send(c, {
        t: 'welcome', v: c.version, time: now(), can: device.can, n, snapshot,
        alerts: alertSettings(c, device)
      });
      c.alertsDue = false;
      return c.state === 'session';
    } catch {
      log('[phone] the office could not be shown to a phone');
      end(c);
      return false;
    }
  }

  const recentWelcomes = (device = ''): number[] => (welcomes.get(device) ?? []).filter((at) => now() - at < WELCOMES_MS);

  function begin(c: Conn, device: string): void {
    welcomes.set(device, [...recentWelcomes(device), now()]);
    for (const other of [...conns]) if (other !== c && other.session?.device === device) end(other, { t: 'bye', why: 'replaced' });
    let welcomed = false;
    const session: PhoneSession = {
      device,
      can: () => (welcomed ? (store.get(device)?.can ?? []) : []),
      // What it said last, for as long as it's heard: a phone without a network can't say that it was put away.
      front: () => c.front && now() - c.heardAt < FRONT_MS,
      send: (m) => send(c, m),
      office: () => c.office,
      ready: () => welcomed && c.state === 'session'
    };
    c.session = session;
    c.publicKey = store.get(device)?.publicKey;
    c.state = 'session';
    failures.delete(c.address);
    store.seen(device, now());
    welcomed = welcome(c, session);
    if (welcomed && c.session && conns.has(c)) tell(sessionListeners);
  }

  function auth(c: Conn, m: Extract<FromPhone, { t: 'auth' }>): void {
    const negotiated = m.v === undefined ? null : negotiatePhoneVersion({ v: m.v, minV: m.minV }, SUPPORTED_PHONE_PROTOCOL);
    if (negotiated === null) {
      failed(c.address);
      return end(c, { t: 'bye', why: 'version' });
    }
    c.version = negotiated;
    if (m.device !== c.authContext.expectedDeviceId) {
      return refuse(c, 'auth');
    }
    const device = store.get(m.device);
    if (!device) {
      // Only a list that was read can say a phone isn't on it.
      if (store.state() !== 'ready') return refuse(c, 'auth');
      failed(c.address);
      return end(c, { t: 'bye', why: 'removed' });
    }
    const text = signedText({ office: c.office, run: deps.run, nonce: c.nonce, device: m.device });
    const withinTime = now() - c.openedAt <= PHONE_LIMITS.nonceMs && c.office === deps.office();
    const good = withinTime && signedBy(device.keys.identity, statement('identity', c.authContext.handshakeHash, text), m.sig);
    if (!good) return refuse(c, 'auth');
    begin(c, m.device);
  }

  function hasIncompatibleAuthVersion(raw: unknown): boolean {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
    const obj = raw as Record<string, unknown>;
    if (obj.t !== 'auth' || typeof obj.v !== 'number') return false;
    return negotiatePhoneVersion({ v: obj.v, minV: typeof obj.minV === 'number' ? obj.minV : undefined }, SUPPORTED_PHONE_PROTOCOL) === null;
  }

  /** May the phone say this now? Counts it if so. */
  function allowed(c: Conn, device: string, m: FromPhone): boolean {
    const stop = m.t === 'command' && m.do.a === 'stop';
    if (c.over && !stop) return false;
    const kind = stop ? allowances.stops : allowances.messages;
    const a = refilled(kind.get(device) ?? { left: PHONE_LIMITS.messageBurst, at: now() }, now());
    const ok = a.left >= 1;
    if (ok) a.left--;
    kind.set(device, a);
    if (!ok && !c.over) {
      c.over = true;
      log('[phone] a phone said too much at once, and is closed');
    }
    return ok;
  }

  function receive(c: Conn, text: string): void {
    if (c.state === 'done') return;
    let parsed: unknown;
    let m: FromPhone | null = null;
    try {
      parsed = JSON.parse(text);
      m = readFromPhone(parsed);
    } catch { /* refused below */ }
    if (c.state === 'hello') {
      if (blocked(c.address)) return end(c);
      if (m?.t === 'auth') return auth(c, m);
      if (m === null && hasIncompatibleAuthVersion(parsed)) {
        failed(c.address);
        return end(c, { t: 'bye', why: 'version' });
      }
      return refuse(c);
    }
    if (!m || m.t === 'auth') return end(c);
    const { session } = c;
    if (session && !allowed(c, session.device, m)) return;
    c.heardAt = now();
    // Visibility is updated only when the phone sends `front` on transitions.
    if (m.t === 'front') {
      if (c.front === m.visible) return;
      c.front = m.visible;
      if (session) tell(sessionListeners);
      return;
    }
    if (!session) return end(c);
    if (m.t === 'alerts') {
      c.alertsN = m.n;
      const device = store.get(session.device);
      if (device && sameAlerts(device.alerts, m)) return tellAlerts(c);
      // The change is what answers it. If there is none after all, the next tick does.
      c.alertsDue = true;
    }
    tell(messageListeners, session, m);
  }

  /** A listener or the store failing must not reach the socket's caller. */
  function safely(c: Conn, run: () => void): void {
    try {
      run();
    } catch {
      log('[phone] a phone\'s connection failed');
      try { end(c); } catch { c.link.drop(); }
    }
  }

  function changed({ id, what }: DeviceChange): void {
    if (what === 'removed') {
      for (const c of [...conns]) {
        if (c.session?.device !== id) continue;
        // A phone that paired again is still let in: telling it it was removed would make it forget its key.
        const again = c.publicKey !== undefined && store.list().some((d) => samePublicKey(d.publicKey, c.publicKey as string));
        end(c, { t: 'bye', why: again ? 'replaced' : 'removed' });
      }
    } else if (what === 'permissions' || what === 'alerts') {
      for (const c of [...conns]) {
        if (c.session?.device !== id) continue;
        if (what === 'alerts') tellAlerts(c);
        else welcome(c, c.session);
      }
    }
  }

  return {
    admit(address, device) {
      if (blocked(address)) return false;
      const recent = (connects.get(address) ?? []).filter((at) => now() - at < MINUTE);
      const ok = recent.length < PHONE_LIMITS.connectsPerMinute && recentWelcomes(device).length < WELCOMES;
      if (ok) recent.push(now());
      connects.set(address, recent);
      return ok;
    },

    connect(address, link, authContext) {
      const office = deps.office();
      const c: Conn = {
        address, link, state: 'hello', nonce: randomBytes(32).toString('base64url'), office,
        openedAt: now(), version: PHONE_PROTOCOL, authContext, front: false, heardAt: now(), over: false,
        alertsAt: -Infinity, alertsDue: false, alertsN: 0
      };
      conns.add(c);
      send(c, { t: 'hello', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, office, run: deps.run, nonce: c.nonce, lang: deps.lang() });
      return {
        receive: (text) => safely(c, () => receive(c, text)),
        broke: () => safely(c, () => (c.state === 'hello' ? refuse(c) : end(c))),
        closed: () => safely(c, () => finish(c))
      };
    },

    tick() {
      const currentOffice = deps.office();
      for (const c of [...conns]) {
        if (c.state === 'hello' && now() - c.openedAt >= PHONE_LIMITS.nonceMs) end(c);
        else if (c.state === 'session' && c.office !== currentOffice) end(c, { t: 'bye', why: 'off' });
        // The phone comes back by itself after `quit`, waiting longer each time it can't connect.
        else if (c.state === 'session' && c.over) end(c, { t: 'bye', why: 'quit' });
        else if (c.alertsDue) sendAlerts(c);
      }
      for (const kind of Object.values(allowances)) {
        for (const [device, a] of kind) if (refilled(a, now()).left >= PHONE_LIMITS.messageBurst) kind.delete(device);
      }
      for (const [address, times] of connects) if (times.every((at) => now() - at >= MINUTE)) connects.delete(address);
      for (const device of welcomes.keys()) if (!recentWelcomes(device).length) welcomes.delete(device);
      for (const [address, f] of failures) if (now() - f.at >= MINUTE && f.until <= now()) failures.delete(address);
    },

    list: () => [...conns].flatMap((c) => (c.session ? [c.session] : [])),

    end(why) {
      for (const c of [...conns]) end(c, c.state === 'hello' ? undefined : { t: 'bye', why });
    },

    attach: () => store.onChange((e) => {
      try { changed(e); } catch { log('[phone] a change to the phones could not be passed on'); }
    }),

    onMessage: (cb) => listen(messageListeners, cb),
    onSessions: (cb) => listen(sessionListeners, cb)
  };
}
