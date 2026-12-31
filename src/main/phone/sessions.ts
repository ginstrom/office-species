/**
 * THE RULES OF A PHONE'S CONNECTION: hello, then a signature or a pairing code,
 * then a session. It takes messages and sends messages through a `Link`, and
 * knows nothing of sockets.
 *
 * Electron free: the store, the clock and the snapshot are handed in.
 */
import { createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import { verifyHandshakeProof } from '../../shared/phone/noise';
import {
  MIN_PHONE_PROTOCOL, PHONE_PROTOCOL, SUPPORTED_PHONE_PROTOCOL,
  negotiatePhoneVersion, readFromPhone, signedText,
  type FromOffice, type FromPhone, type Permission, type PhoneSnapshot
} from '../../shared/phone/protocol';
import { samePublicKey, type DeviceChange, type DeviceStore } from './devices';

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
  origin: () => string;
  lang: () => string;
  snapshotFor: (session: PhoneSession, can: readonly Permission[]) => { n: number; snapshot: PhoneSnapshot };
  now?: () => number;
  log?: (line: string) => void;
}

export interface Sessions {
  /** May this address open another connection? Counts it if so. */
  admit(address: string): boolean;
  connect(address: string, link: Link, authContext?: ConnectAuthContext): Connection;
  /** Deadlines and requests the desktop dropped. Call about once a second. */
  tick(): void;
  list(): PhoneSession[];
  /** Says why to every phone and closes every connection. */
  end(why: ByeWhy): void;
  /** Follow the store's changes until the returned function is called. */
  attach(): () => void;
  onMessage(cb: (s: PhoneSession, m: PhoneRequest) => void): () => void;
  onSessions(cb: () => void): () => void;
  /** A pairing request started or stopped waiting. */
  onPairing(cb: () => void): () => void;
}

/** A phone with this much unread is not reading. A snapshot is far smaller. */
const BUFFER_LIMIT = 8 * 1024 * 1024;
const MINUTE = 60_000;

interface Conn {
  address: string;
  link: Link;
  state: 'hello' | 'pairing' | 'session' | 'done';
  nonce: string;
  office: string;
  openedAt: number;
  version: number;
  authContext?: ConnectAuthContext;
  request?: string;
  publicKey?: string;
  session?: PhoneSession;
  front: boolean;
}

/** The key, if it is a P-256 public key; nothing else could ever sign. */
function readKey(publicKey: string): KeyObject | null {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' });
    return key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
  } catch {
    return null;
  }
}

export function createSessions(deps: SessionsDeps): Sessions {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(line));
  const conns = new Set<Conn>();
  const connects = new Map<string, number[]>();
  const failures = new Map<string, { count: number; until: number; at: number }>();
  const messageListeners = new Set<(s: PhoneSession, m: PhoneRequest) => void>();
  const sessionListeners = new Set<() => void>();
  const pairingListeners = new Set<() => void>();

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
    if (c.request) {
      store.decline(c.request);
      c.request = undefined;
      tell(pairingListeners);
    }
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

  function welcome(c: Conn, session: PhoneSession): boolean {
    try {
      const device = store.get(session.device);
      if (!device) return false;
      const { n, snapshot } = deps.snapshotFor(session, device.can);
      send(c, {
        t: 'welcome', v: c.version, time: now(), can: device.can, n, snapshot,
        alerts: { key: store.keys().push?.publicKey ?? '', kinds: device.alerts.kinds, stopped: device.alerts.stopped }
      });
      return c.state === 'session';
    } catch {
      log('[phone] the office could not be shown to a phone');
      end(c);
      return false;
    }
  }

  function begin(c: Conn, device: string): void {
    for (const other of [...conns]) if (other !== c && other.session?.device === device) end(other, { t: 'bye', why: 'replaced' });
    let welcomed = false;
    const session: PhoneSession = {
      device,
      can: () => (welcomed ? (store.get(device)?.can ?? []) : []),
      // Visibility is updated on actual phone transitions; edge ping/pong handles socket liveness.
      front: () => c.front,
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
    if (m.v !== undefined) {
      const negotiated = negotiatePhoneVersion({ v: m.v, minV: m.minV }, SUPPORTED_PHONE_PROTOCOL);
      if (negotiated === null) {
        failed(c.address);
        return end(c, { t: 'bye', why: 'version' });
      }
      c.version = negotiated;
    } else if (c.authContext) {
      failed(c.address);
      return end(c, { t: 'bye', why: 'version' });
    }
    if (c.authContext && m.device !== c.authContext.expectedDeviceId) {
      return refuse(c, 'auth');
    }
    const device = store.get(m.device);
    if (!device) {
      // Only a list that was read can say a phone isn't on it.
      if (store.state() !== 'ready') return refuse(c, 'auth');
      failed(c.address);
      return end(c, { t: 'bye', why: 'removed' });
    }
    const text = signedText({ office: c.office, run: deps.run, nonce: c.nonce, device: m.device, origin: deps.origin() });
    const withinTime = now() - c.openedAt <= PHONE_LIMITS.nonceMs && c.office === deps.office();
    let good = false;
    if (withinTime) {
      if (c.authContext) {
        good = verifyHandshakeProof(c.authContext.handshakeHash, text, m.sig);
      } else {
        const key = readKey(device.publicKey);
        good = key !== null &&
          verify('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m.sig, 'base64url'));
      }
    }
    if (!good) return refuse(c, 'auth');
    begin(c, m.device);
  }

  /** A request the desktop declined, or that a newer one or a new code replaced. */
  function dropStale(): void {
    const waiting = store.waiting()?.request;
    for (const c of [...conns]) if (c.state === 'pairing' && c.request !== waiting) end(c, { t: 'no', why: 'declined' });
  }

  function pair(c: Conn, m: Extract<FromPhone, { t: 'pair' }>): void {
    if (now() - c.openedAt > PHONE_LIMITS.nonceMs || !readKey(m.publicKey)) return refuse(c);
    const listed = store.list();
    if (listed.length >= PHONE_LIMITS.phones && !listed.some((d) => samePublicKey(d.publicKey, m.publicKey))) {
      return end(c, { t: 'no', why: 'full' });
    }
    const got = store.tryCode(m.code, { publicKey: m.publicKey, kind: m.platform, nonce: c.nonce });
    if (!got) return refuse(c, 'code');
    c.state = 'pairing';
    c.request = got.request;
    c.publicKey = m.publicKey;
    send(c, { t: 'pairing', check: got.check });
    dropStale();
    tell(pairingListeners);
  }

  function hasIncompatibleAuthVersion(raw: unknown): boolean {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
    const obj = raw as Record<string, unknown>;
    if (obj.t !== 'auth' || typeof obj.v !== 'number') return false;
    return negotiatePhoneVersion({ v: obj.v, minV: typeof obj.minV === 'number' ? obj.minV : undefined }, SUPPORTED_PHONE_PROTOCOL) === null;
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
      if (m?.t === 'pair') return pair(c, m);
      if (m === null && hasIncompatibleAuthVersion(parsed)) {
        failed(c.address);
        return end(c, { t: 'bye', why: 'version' });
      }
      return refuse(c);
    }
    if (!m || m.t === 'auth' || m.t === 'pair') return end(c);
    const { session } = c;
    // Visibility is updated only when the phone sends `front` on transitions.
    if (m.t === 'front') {
      if (c.front === m.visible) return;
      c.front = m.visible;
      if (session) tell(sessionListeners);
      return;
    }
    if (!session) return end(c);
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
      for (const c of [...conns]) if (c.session?.device === id) welcome(c, c.session);
    } else if (what === 'added') {
      const device = store.get(id);
      if (!device) return;
      for (const c of [...conns]) {
        if (c.state !== 'pairing' || !c.publicKey || !samePublicKey(c.publicKey, device.publicKey)) continue;
        c.request = undefined;
        send(c, { t: 'paired', device: id, name: device.name });
        begin(c, id);
        tell(pairingListeners);
      }
    }
  }

  return {
    admit(address) {
      if (blocked(address)) return false;
      const recent = (connects.get(address) ?? []).filter((at) => now() - at < MINUTE);
      const ok = recent.length < PHONE_LIMITS.connectsPerMinute;
      if (ok) recent.push(now());
      connects.set(address, recent);
      return ok;
    },

    connect(address, link, authContext) {
      const office = deps.office();
      const c: Conn = {
        address, link, state: 'hello', nonce: randomBytes(32).toString('base64url'), office,
        openedAt: now(), version: PHONE_PROTOCOL, authContext, front: false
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
      dropStale();
      const currentOffice = deps.office();
      for (const c of [...conns]) {
        if (c.state === 'hello' && now() - c.openedAt >= PHONE_LIMITS.nonceMs) end(c);
        else if (c.state === 'session' && c.office !== currentOffice) end(c, { t: 'bye', why: 'off' });
      }
      for (const [address, times] of connects) if (times.every((at) => now() - at >= MINUTE)) connects.delete(address);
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
    onSessions: (cb) => listen(sessionListeners, cb),
    onPairing: (cb) => listen(pairingListeners, cb)
  };
}
