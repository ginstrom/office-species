'use strict';
// For tests of a phone's connection. Some speak as one end of it themselves: the openings and the messages in parts, as
// both ends send them. `desktop` and `phone` are the real ends, each with the test as the other one and no relay.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { randomBytes } = require('node:crypto');
const { setImmediate: turn, setTimeout: wait } = require('node:timers/promises');
const loadTs = require('./load-ts.cjs');
const { pairingKeys, signIn: signedIn, softwareKeys } = require('./phone-keys.cjs');
/** The secure chip of every phone here: keys go by pairing, so they never meet. */
const { statement, keysText } = loadTs('src/shared/phone/phoneKeys.ts');
const HARDWARE = softwareKeys();
const { pairPhone, scan } = require('./phone-pairing.cjs');

const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { createSessions } = loadTs('src/main/phone/sessions.ts');
const { createRelayClient } = loadTs('src/main/phone/relayClient.ts');
const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const {
  OPENING_BYTES, createJoiner, ownVersions, readOpening, repeatVersions, splitMessage, versionsRepeated, writeOpening
} = loadTs('src/shared/phone/channel.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { PHONE_PROTOCOL, MIN_PHONE_PROTOCOL } = loadTs('src/shared/phone/protocol.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const relayProto = loadTs('src/shared/phone/relayProtocol.ts');

const ORIGIN = 'https://phone-staging.officespecies.com';
const RELAY = 'http://127.0.0.1:8787';
const START = Date.UTC(2026, 11, 31, 12, 0, 0);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

/** The encrypted frames of one message. Text goes as it is, anything else as JSON. */
const sealed = (session, message) =>
  splitMessage(textEncoder.encode(typeof message === 'string' ? message : JSON.stringify(message))).map((part) => session.encrypt(part));

/** Takes one connection's frames, and returns a message that's whole, or else null. */
function opener(session, maxBytes = PHONE_LIMITS.officeMessageBytes) {
  const joiner = createJoiner(maxBytes);
  return (frame) => {
    const whole = joiner.push(session.decrypt(frame));
    return whole && JSON.parse(textDecoder.decode(whole));
  };
}

/** A handshake with the openings on it. The desktop's begins when the phone's message is read. */
function handshake(create, opts) {
  if (opts.role === 'phone') {
    const versions = ownVersions(relayProto.RELAY_PROTOCOL_VERSION);
    const hs = create({ ...opts, opening: writeOpening(versions) });
    return {
      writeMessage: (payload = new Uint8Array(0)) => writeOpening(versions, hs.writeMessage(payload)),
      readMessage(bytes) {
        const opening = readOpening(bytes);
        assert.ok(versionsRepeated(hs.readMessage(opening.handshake), opening.versions));
      },
      split: () => hs.split(),
      destroy: () => hs.destroy()
    };
  }
  let hs = null;
  let versions;
  return {
    readMessage(bytes) {
      const opening = readOpening(bytes);
      versions = ownVersions(opening.versions.use);
      hs = create({ ...opts, opening: bytes.slice(0, OPENING_BYTES) });
      return hs.readMessage(opening.handshake);
    },
    writeMessage: () => writeOpening(versions, hs.writeMessage(repeatVersions(versions))),
    split: () => hs.split(),
    destroy: () => hs?.destroy()
  };
}
const sessionHandshake = (opts) => handshake(noise.createSessionHandshake, opts);
const pairingHandshake = (opts) => handshake(noise.createPairingHandshake, opts);

const b64u = relayProto.encodeBase64Url;
const bytesOf = (text) => Buffer.byteLength(text);

/** As JSON of this many bytes: spaces at the end change nothing about what it says. */
function padded(message, bytes) {
  const text = JSON.stringify(message);
  assert.ok(bytesOf(text) <= bytes);
  return text + ' '.repeat(bytes - bytesOf(text));
}

async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = check();
    if (got) return got;
    assert.ok(Date.now() < end, `never happened: ${what}`);
    await wait(5);
  }
}

/** Lets everything that waits for no clock and no network happen. */
async function settled() {
  for (let i = 0; i < 5; i++) await turn();
}

function fakeClock() {
  let now = START;
  let next = 0;
  const timers = new Map();
  return {
    now: () => now,
    /** How many timers are running. */
    running: () => timers.size,
    setTimeout: (cb, ms) => { timers.set(++next, { cb, at: now + ms }); return next; },
    clearTimeout: (id) => { timers.delete(id); },
    async advance(ms) {
      now += ms;
      for (const [id, x] of [...timers]) if (x.at <= now && timers.delete(id)) x.cb();
      await settled();
    }
  };
}

function memoryStorage(pairing = null) {
  let view = null;
  return {
    pairing: () => pairing,
    view: () => view,
    async load() { return pairing && structuredClone({ pairing, ...(view ? { view } : {}) }); },
    async save(next) { pairing = structuredClone(next); view = null; },
    async keep(pairingId, next) { if (pairing?.pairingId === pairingId) view = structuredClone(next); },
    async spendTicket(pairingId) { if (pairing?.pairingId === pairingId) { delete pairing.channelTicket; delete pairing.channelTicketExpiresAt; } },
    async keepOpen() {},
    async forget(pairingId) {
      if (pairingId !== undefined && pairing && pairing.pairingId !== pairingId) return false;
      pairing = null; view = null;
      return true;
    },
    async loadPrefs() { return {}; },
    async savePrefs() {}
  };
}

const snapshot = (name = 'Office') => ({
  office: { name, lang: 'en' }, people: 1, needs: [], questions: [], approvals: [], jobs: [], agents: [], controls: [],
  features: { claude: null, codex: null }
});

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });

// ── The desktop, with the test as its phones ─────────────────────────────────

function desktopEnd(t, { clock, fetch: fetchFn, connectSocket, snapshotFor }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-parts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cipher = { available: () => true, ...createKeyCipher(randomBytes(32)) };
  const log = () => {};
  const store = createDeviceStore({ dir, cipher: () => cipher, now: clock.now, log, remoteInstructions: true });
  const sessions = createSessions({
    store, office: () => 'office-1', run: 'run-1', lang: () => 'en', snapshotFor, now: clock.now, log
  });
  t.after(sessions.attach());
  const client = createRelayClient({
    store, sessions, fetch: fetchFn, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    random: () => 0.5, log, pingIntervalMs: 0, ...(connectSocket ? { connectSocket } : {})
  });
  t.after(() => client.stop('off'));
  return { store, sessions, client };
}

async function desktop(t) {
  await noise.readyNoise();
  const clock = fakeClock();
  const d = { clock, sent: [], heard: [], asked: [], snapshot: snapshot(), failAt: 0 };
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    bufferedAmount: 0,
    send(data) {
      if (d.failAt && --d.failAt === 0) throw new Error('not sent');
      d.sent.push(relayProto.decodeRelayFrame(new Uint8Array(data)));
    },
    close() {},
    terminate() {}
  });
  d.ws = ws;
  Object.assign(d, desktopEnd(t, {
    clock,
    fetch: async (url) => {
      // What the relay was asked, and how many frames it had been sent by then.
      d.asked.push({ path: new URL(url).pathname, sent: d.sent.length });
      return url.endsWith('/v1/register')
        ? answer({ routeId: 'route_test_01', desktopToken: 'desktop_token_01' }, 201)
        : answer({ ticket: 'ticket_test_02', expiresAt: START + 60_000, renewalToken: 'renewal_token_01' });
    },
    // A test may put another one here for the next connection.
    connectSocket: () => d.ws,
    snapshotFor: () => ({ n: 0, snapshot: d.snapshot })
  }));
  d.sessions.onMessage((s, m) => d.heard.push([s.device, m]));
  assert.ok((await d.client.register({ relayOrigin: RELAY })).ok);
  await d.client.start();
  ws.emit('open');
  assert.equal(d.client.status(), 'connected');

  const { routeId, desktopPublicKey } = d.store.keys().relay;
  const remote = relayProto.decodeBase64UrlExact(desktopPublicKey, 32);
  let connections = 0;
  d.arrives = (frame) => ws.emit('message', relayProto.encodeRelayFrame(frame), true);

  /**
   * A phone that isn't let in yet, as far as its handshake message. `forge` is what the relay makes of that.
   * It scans a new QR code, or `url`.
   */
  d.pairs = async ({ forge = (bytes) => bytes, url } = {}) => {
    url ??= (await d.client.createInvitation('en')).url;
    const invitation = scan(url);
    const connection = ++connections;
    const from = d.sent.length;
    const hs = pairingHandshake({
      role: 'phone', routeId, localStatic: noise.generateStaticKeyPair(), remoteStaticPublicKey: remote,
      pairingSecret: invitation.pairingSecret
    });
    d.arrives({ channelId: 'pair', connection, kind: 'open' });
    d.arrives({ channelId: 'pair', connection, kind: 'data', payload: forge(hs.writeMessage(textEncoder.encode('{"type":"pair-hello","platform":"ios"}'))) });
    const frames = () => d.sent.slice(from).filter((f) => f.channelId === 'pair' && f.connection === connection);
    let session = null;
    const shake = () => {
      if (!session) {
        hs.readMessage(frames()[0].payload);
        session = hs.split();
      }
      return session;
    };
    return {
      url, hs, frames, shake,
      say: (message) => { for (const part of sealed(shake(), message)) d.arrives({ channelId: 'pair', connection, kind: 'data', payload: part }); },
      /** Its first message: new keys, signed as `edit` leaves them. */
      async keys(edit = (x) => x) {
        const hardware = softwareKeys();
        const keys = await hardware.create('p');
        const sig = b64u(await hardware.signIdentity('p', statement('pair', shake().handshakeHash, keysText(keys))));
        return edit({ t: 'keys', ...keys, sig });
      },
      closed: () => frames().some((f) => f.kind === 'close')
    };
  };

  /** A phone that was let in. `connect` gives it a new connection, signed in as far as `auth`. */
  d.phone = (name) => {
    const keys = noise.generateStaticKeyPair();
    const { keys: pinned, identity } = pairingKeys(HARDWARE);
    const { id, channelId } = pairPhone(d.store, name, { publicKey: b64u(keys.publicKey), keys: pinned });
    return {
      id,
      /** The private half of its identity key. */
      identity,
      /**
       * With `forge`, which is what the relay makes of the handshake message, it goes no further than that.
       * `first` is what it says in that message, encrypted.
       */
      connect({ signIn = true, forge = null, first = null } = {}) {
        const connection = ++connections;
        const from = d.sent.length;
        const frames = () => d.sent.slice(from).filter((f) => f.channelId === channelId && f.connection === connection);
        const data = (payload) => d.arrives({ channelId, connection, kind: 'data', payload });
        d.arrives({ channelId, connection, kind: 'open' });
        const hs = sessionHandshake({
          role: 'phone', routeId, channelId, localStatic: keys, remoteStaticPublicKey: remote
        });
        data((forge ?? ((bytes) => bytes))(first ? hs.writeMessage(textEncoder.encode(JSON.stringify(first))) : hs.writeMessage()));
        if (forge) return { data, frames };
        hs.readMessage(frames()[0].payload);
        const session = hs.split();
        const open = opener(session);
        const hello = open(frames()[1].payload);
        let read = 2;
        const c = {
          data,
          hello,
          session,
          say: (message) => { for (const part of sealed(session, message)) data(part); },
          /** The office's messages since the last look. */
          messages: () => {
            const payloads = frames().filter((f) => f.kind === 'data').map((f) => f.payload);
            return payloads.slice(read, read = payloads.length).map(open).filter(Boolean);
          },
          kinds: () => frames().map((f) => f.kind),
          closed: () => frames().some((f) => f.kind === 'close')
        };
        c.auth = {
          t: 'auth', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, device: id, sig: signedIn(identity, session.handshakeHash, { ...hello, device: id })
        };
        if (signIn) {
          c.say(c.auth);
          assert.deepEqual(c.messages().map((m) => m.t), ['welcome']);
        }
        return c;
      }
    };
  };
  return d;
}

const opened = (alert) => ({ t: 'opened', alert });
/** Two parts: the most a phone may say. */
const large = (message) => padded(message, PHONE_LIMITS.fromPhoneBytes);

// ── The phone, with the test as its desktop ──────────────────────────────────

/**
 * `paired: false`: the phone hasn't been let in yet, and starts with a QR code. `ports` is what the app gets for
 * `{ storage, keys }`, for a test that breaks them or ends the app at one of their calls. A relay between this and the
 * real desktop gives `clock` and `fetch`, and hears of every socket (test/phone-hostile.cjs).
 */
async function phone(t, {
  paired = true, protocolVersion = 2, hardware = HARDWARE, ports = (x) => x, clock = fakeClock(), onSocket = () => {},
  fetch: fetchFn = async () => answer({ ticket: 'ticket_test_02', expiresAt: START + 3_600_000 })
} = {}) {
  await noise.readyNoise();
  const desktopKeys = noise.generateStaticKeyPair();
  const phoneKeys = noise.generateStaticKeyPair();
  const routeId = 'route_test_01';
  const storage = memoryStorage(paired ? {
    schemaVersion: 3, ...pairingKeys(hardware).saved, protocolVersion, routeId, desktopPublicKey: b64u(desktopKeys.publicKey), deviceId: 'device-1', channelId: 'channel_test_01',
    devicePublicKey: b64u(phoneKeys.publicKey), deviceSecretKey: b64u(phoneKeys.secretKey),
    renewalToken: 'renewal_token_01', pairedAt: START, relayOrigin: RELAY, name: 'Office'
  } : null);
  const sockets = [];
  const p = { clock, storage, sockets, noSocket: false, fetch: fetchFn };
  /** The app, started again each time with what the phone has kept. */
  const launch = () => new PhoneConnection({
    socket: (url, protocols) => {
      // As a browser does: a subprotocol has to be a token.
      if (p.noSocket || protocols.some((x) => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(x))) throw new SyntaxError('invalid subprotocol');
      const socket = {
        protocols,
        protocol: relayProto.RELAY_SUBPROTOCOL,
        sent: [],
        failAt: 0,
        closed: false,
        send(data) {
          if (socket.failAt && --socket.failAt === 0) throw new Error('not sent');
          socket.sent.push(data);
        },
        close() { socket.closed = true; }
      };
      sockets.push(socket);
      onSocket(socket, url);
      return socket;
    },
    // What the relay answers. A test may put another one here.
    fetch: (...args) => p.fetch(...args),
    clock, ...ports({ storage, keys: hardware }), relayOrigin: RELAY, kind: 'ios',
    defaultLang: 'en', random: () => 0.5, isOnline: () => true
  });
  const launched = [];
  t.after(() => { for (const one of launched) one.stop(); });
  Object.assign(p, { hardware, view: () => p.connection.view() });
  p.launch = async () => {
    launched.push(p.connection = launch());
    await p.connection.start();
    await settled();
  };

  /** The handshake on the phone's newest socket, answered by the desktop. `forge` is what the relay makes of the answer. */
  async function answered(hs, forge = (bytes) => bytes) {
    await settled();
    const socket = sockets.at(-1);
    assert.deepEqual([socket.closed, socket.sent.length], [false, 0], 'the phone has asked for a new connection');
    socket.onopen();
    await settled();
    assert.equal(socket.sent.length, 1, 'the phone begins the handshake');
    hs.readMessage(socket.sent[0]);
    const arrives = async (data) => { socket.onmessage({ data }); await settled(); };
    await arrives(forge(hs.writeMessage()));
    const session = hs.split();
    const open = opener(session, PHONE_LIMITS.fromPhoneBytes);
    let read = 1;
    return {
      socket,
      session,
      arrives,
      say: async (message) => { for (const part of sealed(session, message)) await arrives(part); },
      messages: () => socket.sent.slice(read, read = socket.sent.length).map(open).filter(Boolean)
    };
  }

  /** The desktop's side of the connection the phone has just asked for, as far as the handshake, with the pairing it has saved. */
  p.answer = (forge) => {
    const { channelId, devicePublicKey } = storage.pairing();
    return answered(sessionHandshake({
      role: 'desktop', routeId, channelId, localStatic: desktopKeys, remoteStaticPublicKey: new Uint8Array(Buffer.from(devicePublicKey, 'base64url'))
    }), forge);
  };

  p.connected = async () => {
    const desk = await p.answer();
    await desk.say(HELLO);
    await desk.say(welcome());
    assert.equal(p.view().link, 'connected');
    desk.messages();
    return desk;
  };

  /** Scans a new QR code, and goes on until the digits are on the screen. */
  p.pair = async (forge) => {
    const pairingSecret = noise.generatePairingSecret();
    const invitation = scan(relayProto.writeInvitation({
      tag: 'd', routeId, pairingTicket: 'ticket_test_01',
      desktopPublicKey: relayProto.encodeBase64Url(desktopKeys.publicKey), pairingSecret, lang: 'en'
    }));
    p.connection.stageInvitation(invitation);
    p.connection.confirmConnect();
    const desk = await answered(pairingHandshake({
      role: 'desktop', routeId, localStatic: desktopKeys, pairingSecret
    }), forge);
    if (forge) return desk;
    assert.equal(p.view().pairing.step, 'check');
    return desk;
  };

  await p.launch();
  return p;
}

const HELLO = { t: 'hello', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, office: 'office-1', run: 'run-1', nonce: 'A'.repeat(43), lang: 'en' };
const welcome = (name) => ({
  t: 'welcome', v: PHONE_PROTOCOL, time: START, can: [], n: 0, snapshot: snapshot(name), alerts: { key: '', kinds: [], stopped: false, n: 0 }
});
const renamed = (n, name) => ({ t: 'update', n, change: { office: { name, lang: 'en' } } });
const PAIRED = {
  type: 'paired', channelId: 'channel_test_02', phoneTicket: 'ticket_test_03', expiresAt: START + 3_600_000, renewalToken: 'renewal_token_02',
  deviceId: 'device-2', deviceName: 'Phone'
};

module.exports = {
  ORIGIN, RELAY, START, HELLO, PAIRED, answer, b64u, bytesOf, desktop, desktopEnd, fakeClock, large,
  memoryStorage, opened, opener, padded, pairingHandshake, phone, renamed, sealed, sessionHandshake, settled, snapshot, until, welcome
};
