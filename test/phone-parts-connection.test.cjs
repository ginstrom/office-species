'use strict';
// Messages in parts, at both ends of a phone's connection. But for the first two tests there is no relay:
// each end gets a socket made up here, and the test speaks as the other end.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { randomBytes } = require('node:crypto');
const { setImmediate: turn, setTimeout: wait } = require('node:timers/promises');
const WebSocket = require('ws');
const loadTs = require('./load-ts.cjs');
const { opener, sealed } = require('./phone-parts.cjs');
const { pairPhone } = require('./phone-pairing.cjs');
const { createOffice } = require('../tools/phone-fixture/office.cjs');

const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { createSessions } = loadTs('src/main/phone/sessions.ts');
const { createRelayClient } = loadTs('src/main/phone/relayClient.ts');
const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { PART_BYTES } = loadTs('src/shared/phone/channel.ts');
const { PHONE_PROTOCOL, MIN_PHONE_PROTOCOL, signedText } = loadTs('src/shared/phone/protocol.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const relayProto = loadTs('src/shared/phone/relayProtocol.ts');

const ORIGIN = 'https://phone-staging.officespecies.com';
const RELAY = 'http://127.0.0.1:8787';
const WHOLE_MS = PHONE_LIMITS.wholeMessageMs;
/** The phone's limit for a handshake, up to the welcome. */
const HANDSHAKE_MS = 15_000;
const START = Date.UTC(2026, 11, 31, 12, 0, 0);

const textEncoder = new TextEncoder();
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
    async load() { return pairing && structuredClone({ pairing, ...(view ? { view } : {}) }); },
    async save(next) { pairing = structuredClone(next); view = null; },
    async keep(_, next) { view = structuredClone(next); },
    async spendTicket() { delete pairing.channelTicket; },
    async keepOpen() {},
    async forget() { pairing = null; view = null; return true; },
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
  const store = createDeviceStore({ dir, cipher: () => cipher, now: clock.now, log });
  const sessions = createSessions({
    store, office: () => 'office-1', run: 'run-1', origin: () => ORIGIN, lang: () => 'en', snapshotFor, now: clock.now, log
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
  const d = { clock, sent: [], heard: [], snapshot: snapshot(), failAt: 0 };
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
  Object.assign(d, desktopEnd(t, {
    clock,
    fetch: async (url) => (url.endsWith('/v1/register')
      ? answer({ routeId: 'route_test_01', desktopToken: 'desktop_token_01' }, 201)
      : answer({ ticket: 'ticket_test_02', expiresAt: START + 60_000, renewalToken: 'renewal_token_01' })),
    connectSocket: () => ws,
    snapshotFor: () => ({ n: 0, snapshot: d.snapshot })
  }));
  d.sessions.onMessage((s, m) => d.heard.push([s.device, m]));
  assert.ok((await d.client.register({ relayOrigin: RELAY, pwaOrigin: ORIGIN })).ok);
  await d.client.start();
  ws.emit('open');
  assert.equal(d.client.status(), 'connected');

  const { routeId, desktopPublicKey } = d.store.keys().relay;
  const remote = relayProto.decodeBase64UrlExact(desktopPublicKey, 32);
  let connections = 0;
  d.arrives = (frame) => ws.emit('message', relayProto.encodeRelayFrame(frame), true);

  /** A phone that was let in. `connect` gives it a new connection, signed in as far as `auth`. */
  d.phone = (name) => {
    const keys = noise.generateStaticKeyPair();
    const { id, channelId } = pairPhone(d.store, name, { publicKey: b64u(keys.publicKey) });
    return {
      id,
      connect({ signIn = true } = {}) {
        const connection = ++connections;
        const from = d.sent.length;
        const frames = () => d.sent.slice(from).filter((f) => f.channelId === channelId && f.connection === connection);
        const data = (payload) => d.arrives({ channelId, connection, kind: 'data', payload });
        d.arrives({ channelId, connection, kind: 'open' });
        const hs = noise.createSessionHandshake({
          role: 'phone', protocolVersion: relayProto.RELAY_PROTOCOL_VERSION, routeId, channelId, localStatic: keys, remoteStaticPublicKey: remote
        });
        data(hs.writeMessage(new Uint8Array(0)));
        hs.readMessage(frames()[0].payload);
        const session = hs.split();
        const open = opener(session);
        const hello = open(frames()[1].payload);
        let read = 2;
        const c = {
          data,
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
        const text = signedText({ office: hello.office, run: hello.run, nonce: hello.nonce, device: id, origin: ORIGIN });
        c.auth = {
          t: 'auth', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, device: id, sig: b64u(noise.computeHandshakeProof(session.handshakeHash, text))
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

/** `paired: false`: the phone hasn't been let in yet, and starts with a QR code. */
async function phone(t, { paired = true } = {}) {
  await noise.readyNoise();
  const clock = fakeClock();
  const desktopKeys = noise.generateStaticKeyPair();
  const phoneKeys = noise.generateStaticKeyPair();
  const routeId = 'route_test_01';
  const storage = memoryStorage(paired ? {
    schemaVersion: 2, routeId, desktopPublicKey: b64u(desktopKeys.publicKey), deviceId: 'device-1', channelId: 'channel_test_01',
    devicePublicKey: b64u(phoneKeys.publicKey), deviceSecretKey: b64u(phoneKeys.secretKey),
    renewalToken: 'renewal_token_01', pairedAt: START, pwaOrigin: ORIGIN, relayOrigin: RELAY, name: 'Office'
  } : null);
  const sockets = [];
  const connection = new PhoneConnection({
    socket: () => {
      const socket = {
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
      return socket;
    },
    fetch: async () => answer({ ticket: 'ticket_test_02', expiresAt: START + 3_600_000 }),
    clock, storage, origin: ORIGIN, relayOrigin: RELAY, kind: 'ios', reload: { once: () => false, done() {} },
    defaultLang: 'en', random: () => 0.5, allowInsecureLocalhost: true, isOnline: () => true
  });
  t.after(() => connection.stop());

  const p = { clock, storage, sockets, connection, view: () => connection.view() };

  /** The handshake on the phone's newest socket, answered by the desktop. */
  async function answered(hs) {
    await settled();
    const socket = sockets.at(-1);
    assert.deepEqual([socket.closed, socket.sent.length], [false, 0], 'the phone has asked for a new connection');
    socket.onopen();
    await settled();
    assert.equal(socket.sent.length, 1, 'the phone begins the handshake');
    hs.readMessage(socket.sent[0]);
    const arrives = async (data) => { socket.onmessage({ data }); await settled(); };
    await arrives(hs.writeMessage(new Uint8Array(0)));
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

  /** The desktop's side of the connection the phone has just asked for, as far as the handshake. */
  p.answer = () => answered(noise.createSessionHandshake({
    role: 'desktop', protocolVersion: relayProto.RELAY_PROTOCOL_VERSION, routeId, channelId: 'channel_test_01',
    localStatic: desktopKeys, remoteStaticPublicKey: phoneKeys.publicKey
  }));

  p.connected = async () => {
    const desk = await p.answer();
    await desk.say(HELLO);
    await desk.say(welcome());
    assert.equal(p.view().link, 'connected');
    desk.messages();
    return desk;
  };

  /** Scans a new QR code, and goes on until the digits are on the screen. */
  p.pair = async () => {
    const pairingSecret = noise.generatePairingSecret();
    const invitation = relayProto.readRelayInvitation(relayProto.encodeRelayInvitation({
      origin: ORIGIN, version: relayProto.RELAY_PROTOCOL_VERSION, routeId, pairingTicket: 'ticket_test_01',
      desktopPublicKey: desktopKeys.publicKey, pairingSecret, lang: 'en'
    }));
    connection.stageInvitation(invitation);
    connection.confirmConnect();
    const desk = await answered(noise.createPairingHandshake({
      role: 'desktop', protocolVersion: relayProto.RELAY_PROTOCOL_VERSION, routeId, localStatic: desktopKeys, pairingSecret
    }));
    assert.equal(p.view().pairing.step, 'check');
    return desk;
  };

  await connection.start();
  return p;
}

const HELLO = { t: 'hello', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, office: 'office-1', run: 'run-1', nonce: 'A'.repeat(43), lang: 'en' };
const welcome = (name) => ({
  t: 'welcome', v: PHONE_PROTOCOL, time: START, can: [], n: 0, snapshot: snapshot(name), alerts: { key: '', kinds: [], stopped: false }
});
const renamed = (n, name) => ({ t: 'update', n, change: { office: { name, lang: 'en' } } });
const PAIRED = {
  type: 'paired', channelId: 'channel_test_02', phoneTicket: 'ticket_test_03', expiresAt: START + 3_600_000, renewalToken: 'renewal_token_02',
  deviceId: 'device-2', deviceName: 'Phone', protocolVersion: relayProto.RELAY_PROTOCOL_VERSION
};
const THREE_PARTS = 2 * PART_BYTES + 1;

// ── 1. Large offices, whole, through the stand-in relay ──────────────────────

/** An office from the fixture whose view has at least `atLeast` and at most `atMost` bytes. */
async function largeOffice(t, atLeast, atMost) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-parts-office-'));
  const office = await createOffice({ home, lang: 'en' });
  t.after(async () => {
    await office.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  office.deliver();
  const jobs = office.jobs();
  const done = structuredClone(jobs.find((j) => j.state !== 'open'));
  assert.ok(done, 'the fixture has a finished job');
  const size = () => bytesOf(JSON.stringify(office.view.snapshotFor('probe', []).snapshot));
  const add = (chars) => jobs.push({ ...structuredClone(done), id: `large-${jobs.length}`, result: 'r'.repeat(chars) });
  while (size() < atLeast) add(2_000);
  const bytes = size();
  assert.ok(bytes >= atLeast && bytes <= atMost, `the view has ${bytes} bytes`);
  return office;
}

for (const [what, atLeast, atMost] of [
  ['a view of 700 KB arrives whole, with no job left out', 700_000, 720_000],
  ['an office of 1 MB arrives whole, in one welcome', 1_020_000, PHONE_LIMITS.officeMessageBytes]
]) {
  test(what, async (t) => {
    const office = await largeOffice(t, atLeast, atMost);
    const { startStandinRelay } = await import('../relay/local/standin.mjs');
    const relay = await startStandinRelay({ allowedPwaOrigin: ORIGIN });
    t.after(() => relay.close());

    const clock = fakeClock();
    let shown = null;
    const d = desktopEnd(t, {
      clock, fetch, snapshotFor: (s, can) => { shown = office.view.snapshotFor(s.device, can); return shown; }
    });
    assert.ok((await d.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: ORIGIN })).ok);
    await d.client.start();
    await until('the desktop is connected', () => d.client.status() === 'connected');

    const sockets = [];
    const connection = new PhoneConnection({
      socket: (url, protocols) => {
        const ws = new WebSocket(url, protocols, { headers: { Origin: ORIGIN } });
        const link = { frames: 0, get protocol() { return ws.protocol; }, send: (data) => ws.send(data), close: () => ws.close() };
        ws.on('open', () => link.onopen());
        ws.on('message', (data) => { link.frames++; link.onmessage({ data: new Uint8Array(data) }); });
        ws.on('close', (code) => link.onclose({ code }));
        ws.on('error', () => {});
        sockets.push(link);
        t.after(() => ws.terminate());
        return link;
      },
      fetch: (url, init) => fetch(url, { ...init, headers: { ...init.headers, Origin: ORIGIN } }),
      clock, storage: memoryStorage(), origin: ORIGIN, relayOrigin: relay.relayOrigin, kind: 'ios',
      reload: { once: () => false, done() {} }, defaultLang: 'en', random: () => 0.5, allowInsecureLocalhost: true, isOnline: () => true
    });
    t.after(() => connection.stop());
    const { url } = await d.client.createInvitation('en');
    await connection.start({ invitation: relayProto.readRelayInvitation(url, { allowInsecureLocalhost: true }) });
    connection.confirmConnect();
    const { request } = await until('the phone asks', () => d.store.waiting());
    d.store.confirm(request, 'Phone');
    await until('the phone shows the office', () => connection.view().link === 'connected');

    const got = connection.view().snapshot;
    assert.equal(got.office.left, undefined);
    assert.equal(got.jobs.length, office.jobs().length);
    assert.deepEqual(got, JSON.parse(JSON.stringify(shown.snapshot)));
    const size = bytesOf(JSON.stringify(got));
    assert.ok(size >= atLeast, `${size} bytes`);
    // One for pairing's answer and one with what it gives; then the handshake, hello, and the welcome's parts.
    assert.deepEqual(sockets.map((s) => s.frames), [2, 2 + Math.ceil(size / PART_BYTES)], 'nothing but one welcome');
  });
}

// ── 2. Messages in parts, with the test as the other end ─────────────────────

const ALERT = opened('alert-0001');

test('the desktop hears a message in two parts, once and whole', async (t) => {
  const d = await desktop(t);
  const a = d.phone('Phone A');
  const c = a.connect();
  const parts = sealed(c.session, large(ALERT));
  assert.equal(parts.length, 2);
  c.data(parts[0]);
  assert.deepEqual(d.heard, []);
  c.data(parts[1]);
  assert.deepEqual(d.heard, [[a.id, ALERT]]);
  assert.equal(c.closed(), false);
});

test('the phone hears a message in three parts, in a session and after the pairing handshake', async (t) => {
  const p = await phone(t);
  const desk = await p.connected();
  const parts = sealed(desk.session, padded(renamed(1, 'Renamed'), THREE_PARTS));
  assert.equal(parts.length, 3);
  await desk.arrives(parts[0]);
  await desk.arrives(parts[1]);
  assert.equal(p.view().snapshot.office.name, 'Office');
  await desk.arrives(parts[2]);
  assert.equal(p.view().snapshot.office.name, 'Renamed');
  assert.equal(p.view().link, 'connected');

  const fresh = await phone(t, { paired: false });
  const pairing = await fresh.pair();
  await pairing.say(padded(PAIRED, THREE_PARTS));
  assert.equal(fresh.storage.pairing().deviceId, 'device-2');
});

// ── 3. The 30 seconds a message in parts may take ────────────────────────────

test('the desktop closes a phone whose message isn\'t whole 30 seconds after its first part, and no other phone', async (t) => {
  const d = await desktop(t);
  const [a, b] = [d.phone('Phone A'), d.phone('Phone B')];
  const [c, other] = [a.connect(), b.connect()];
  const [first, last] = sealed(c.session, large(ALERT));
  c.data(first);
  await d.clock.advance(WHOLE_MS - 1);
  other.say(ALERT);
  assert.equal(c.closed(), false);
  await d.clock.advance(1);
  assert.equal(c.closed(), true);
  c.data(last);
  other.say(large(ALERT));
  assert.deepEqual(d.heard, [[b.id, ALERT], [b.id, ALERT]], 'nothing from the phone that was closed');
  assert.equal(other.closed(), false);
});

// So there is no message a phone could keep unfinished by sending more of it.
test('the desktop closes a phone at once when a second part says that more follow', async (t) => {
  const d = await desktop(t);
  const c = d.phone('Phone A').connect();
  const parts = sealed(c.session, padded(ALERT, THREE_PARTS));
  c.data(parts[0]);
  assert.equal(c.closed(), false);
  c.data(parts[1]);
  assert.equal(c.closed(), true);
  assert.deepEqual(d.heard, []);
});

test('the desktop gives each message its own 30 seconds', async (t) => {
  const d = await desktop(t);
  const c = d.phone('Phone A').connect();
  const [first, last] = sealed(c.session, large(ALERT));
  c.data(first);
  await d.clock.advance(WHOLE_MS - 1);
  c.data(last);
  assert.equal(d.heard.length, 1);
  await d.clock.advance(WHOLE_MS);
  assert.equal(c.closed(), false, 'a whole message leaves no limit behind');
  c.data(sealed(c.session, large(ALERT))[0]);
  await d.clock.advance(WHOLE_MS - 1);
  assert.equal(c.closed(), false);
  await d.clock.advance(1);
  assert.equal(c.closed(), true);
});

for (const [how, end] of [
  ['its 30 seconds ran out', (d) => d.clock.advance(WHOLE_MS)],
  ['the phone connected again', (d) => d.clock.advance(WHOLE_MS / 2)]
]) {
  test(`the desktop keeps nothing of an unfinished message for the phone's next connection: ${how}`, async (t) => {
    const d = await desktop(t);
    const a = d.phone('Phone A');
    const before = a.connect();
    before.data(sealed(before.session, large(ALERT))[0]);
    await end(d);
    // Its first message, the sign-in, has to be read for what it is.
    const c = a.connect();
    c.say(ALERT);
    assert.deepEqual(d.heard, [[a.id, ALERT]]);
    await d.clock.advance(WHOLE_MS - 1);
    assert.equal(c.closed(), false, 'the limit of the message before is gone too');
    c.say(large(ALERT));
    assert.equal(d.heard.length, 2);
  });
}

/** The two times the phone hears messages. `up`: the connection goes on. `ended`: the phone gave up on it. */
const PHONE_TIMES = [
  {
    when: 'in a session',
    begin: async (t) => { const p = await phone(t); return { p, desk: await p.connected() }; },
    again: async (p) => { await p.clock.advance(PHONE_LIMITS.relayFirstWaitMaxMs); return p.connected(); },
    message: renamed(1, 'Renamed'),
    up: (p) => p.view().link === 'connected',
    unheard: (p) => p.view().snapshot.office.name === 'Office',
    heard: (p) => p.view().snapshot.office.name === 'Renamed',
    ended: (p) => p.view().link === 'desktop-unavailable'
  },
  {
    when: 'after the pairing handshake',
    begin: async (t) => { const p = await phone(t, { paired: false }); return { p, desk: await p.pair() }; },
    again: (p) => p.pair(),
    message: PAIRED,
    up: (p) => p.view().pairing?.step === 'check',
    unheard: (p) => p.storage.pairing() === null,
    heard: (p) => p.storage.pairing()?.deviceId === PAIRED.deviceId,
    ended: (p) => p.view().pairing?.step === 'failed' && p.view().pairing.why === 'lost'
  }
];

for (const { when, begin, again, message, up, unheard, heard, ended } of PHONE_TIMES) {
  test(`the phone gives up 30 seconds after the first part, though more keep coming: ${when}`, async (t) => {
    const { p, desk } = await begin(t);
    const parts = sealed(desk.session, padded(message, 8 * PART_BYTES));
    await desk.arrives(parts[0]);
    for (const part of parts.slice(1, 6)) {
      await p.clock.advance(5_000);
      await desk.arrives(part);
    }
    await p.clock.advance(4_999);
    assert.ok(up(p));
    assert.equal(desk.socket.closed, false);
    await p.clock.advance(1);
    assert.ok(ended(p));
    assert.equal(desk.socket.closed, true);
    await desk.arrives(parts[6]);
    await desk.arrives(parts[7]);
    assert.ok(unheard(p));
  });

  test(`the phone keeps nothing of an unfinished message for its next connection: ${when}`, async (t) => {
    const { p, desk } = await begin(t);
    await desk.arrives(sealed(desk.session, padded(message, THREE_PARTS))[0]);
    await p.clock.advance(WHOLE_MS / 2);
    desk.socket.onclose({ code: 1006 });
    await settled();
    assert.ok(!up(p));

    const second = await again(p);
    await second.arrives(sealed(second.session, padded(message, THREE_PARTS))[0]);
    await p.clock.advance(WHOLE_MS - 1);
    assert.ok(up(p), 'the limit of the message before is gone too');
    await p.clock.advance(1);
    assert.ok(ended(p));

    assert.ok(unheard(p));
    const third = await again(p);
    await third.say(padded(message, THREE_PARTS));
    assert.ok(heard(p));
  });
}

test('the phone gives each message its own 30 seconds', async (t) => {
  const p = await phone(t);
  const desk = await p.connected();
  const parts = sealed(desk.session, padded(renamed(1, 'Renamed'), THREE_PARTS));
  await desk.arrives(parts[0]);
  await desk.arrives(parts[1]);
  await p.clock.advance(WHOLE_MS - 1);
  await desk.arrives(parts[2]);
  assert.equal(p.view().snapshot.office.name, 'Renamed');
  await p.clock.advance(WHOLE_MS);
  assert.equal(p.view().link, 'connected', 'a whole message leaves no limit behind');
  await desk.arrives(sealed(desk.session, padded(renamed(2, 'Again'), THREE_PARTS))[0]);
  await p.clock.advance(WHOLE_MS - 1);
  assert.equal(p.view().link, 'connected');
  await p.clock.advance(1);
  assert.equal(p.view().link, 'desktop-unavailable');
});

// ── 4. Forged parts ──────────────────────────────────────────────────────────

/** What a relay could make of a message's parts. `foreign` is the same message, encrypted for another channel. */
const FORGED = {
  'a part twice': ([first, ...rest]) => [first, first, ...rest],
  'a missing part': (parts) => parts.slice(1),
  'two parts swapped': ([first, second, ...rest]) => [second, first, ...rest],
  'a part from another channel': ([first, , ...rest], foreign) => [first, foreign[1], ...rest]
};

for (const [what, forge] of Object.entries(FORGED)) {
  test(`the desktop closes a phone and hears nothing from it: ${what}`, async (t) => {
    const d = await desktop(t);
    const [a, b] = [d.phone('Phone A'), d.phone('Phone B')];
    const [c, other] = [a.connect(), b.connect()];
    // Both have said as much so far, so a part from the other one differs in nothing but its channel.
    const foreign = sealed(other.session, large(ALERT));
    const frames = forge(sealed(c.session, large(ALERT)), foreign);
    for (const frame of frames) c.data(frame);
    assert.equal(c.closed(), true);
    assert.deepEqual(d.heard, []);
    assert.equal(other.closed(), false);
    for (const frame of foreign) other.data(frame);
    assert.deepEqual(d.heard, [[b.id, ALERT]], 'the other phone is still heard');
  });

  for (const { when, begin, again, message, unheard, heard, ended } of PHONE_TIMES) {
    test(`the phone gives up on the connection and uses nothing: ${what}, ${when}`, async (t) => {
      const { p, desk } = await begin(t);
      const text = padded(message, THREE_PARTS);
      const stranger = otherSession();
      // The desktop says two messages before this one in a session, and none after the pairing handshake.
      if (when === 'in a session') for (const m of [HELLO, welcome()]) sealed(stranger, m);
      for (const frame of forge(sealed(desk.session, text), sealed(stranger, text))) await desk.arrives(frame);
      assert.ok(ended(p));
      assert.equal(desk.socket.closed, true);
      assert.ok(unheard(p));
      const next = await again(p);
      await next.say(text);
      assert.ok(heard(p), 'the next connection is fine');
    });
  }
}

/** The desktop's side of a session with some other phone. */
function otherSession() {
  const [desktopKeys, phoneKeys] = [noise.generateStaticKeyPair(), noise.generateStaticKeyPair()];
  const both = { protocolVersion: relayProto.RELAY_PROTOCOL_VERSION, routeId: 'route_test_01', channelId: 'channel_test_03' };
  const asPhone = noise.createSessionHandshake({
    role: 'phone', ...both, localStatic: phoneKeys, remoteStaticPublicKey: desktopKeys.publicKey
  });
  const asDesktop = noise.createSessionHandshake({
    role: 'desktop', ...both, localStatic: desktopKeys, remoteStaticPublicKey: phoneKeys.publicKey
  });
  asDesktop.readMessage(asPhone.writeMessage(new Uint8Array(0)));
  asPhone.readMessage(asDesktop.writeMessage(new Uint8Array(0)));
  return asDesktop.split();
}

// ── 5. How much a phone may say ──────────────────────────────────────────────

test('a message in two parts counts as one: 30 at once, then 2 a second', async (t) => {
  const d = await desktop(t);
  const a = d.phone('Phone A');
  const c = a.connect();
  for (let i = 0; i < PHONE_LIMITS.messageBurst; i++) c.say(large(ALERT));
  assert.equal(d.heard.length, 30);
  await d.clock.advance(1_000);
  for (let i = 0; i < PHONE_LIMITS.messagesPerSecond; i++) c.say(large(ALERT));
  assert.equal(d.heard.length, 32);
  d.sessions.tick();
  assert.equal(c.closed(), false);
  c.say(large(ALERT));
  assert.equal(d.heard.length, 32, 'one more is too much');
  d.sessions.tick();
  assert.equal(c.closed(), true);
});

test('the desktop hears a phone\'s message of 64 KB, and closes the phone at one byte more', async (t) => {
  const d = await desktop(t);
  const c = d.phone('Phone A').connect();
  c.say(padded(ALERT, PHONE_LIMITS.fromPhoneBytes));
  assert.equal(d.heard.length, 1);
  assert.equal(c.closed(), false);
  c.say(padded(ALERT, PHONE_LIMITS.fromPhoneBytes + 1));
  assert.equal(d.heard.length, 1);
  assert.equal(c.closed(), true);
});

test('the desktop closes a phone that is let in and sends something that isn\'t JSON', async (t) => {
  const d = await desktop(t);
  const c = d.phone('Phone A').connect();
  c.say('{');
  assert.equal(c.closed(), true);
  assert.deepEqual(d.heard, []);
});

// ── 6. Messages that can't be sent ───────────────────────────────────────────

test('the desktop closes a phone when a part can\'t be sent, and sends none of the parts after it', async (t) => {
  const d = await desktop(t);
  const [a, b] = [d.phone('Phone A'), d.phone('Phone B')];
  const other = b.connect();
  d.snapshot = snapshot('x'.repeat(THREE_PARTS));
  const c = a.connect({ signIn: false });
  assert.deepEqual(c.kinds(), ['data', 'data'], 'the handshake and hello');
  d.failAt = 2;
  c.say(c.auth);
  assert.deepEqual(c.kinds(), ['data', 'data', 'data', 'close'], 'the first part of the welcome, and no third');
  assert.deepEqual(d.sessions.list().map((s) => s.device), [b.id]);
  assert.equal(other.closed(), false);
  assert.deepEqual(a.connect().messages(), [], 'it can connect again');
});

test('the desktop sends a message of 1 MB, and closes the phone at one byte more', async (t) => {
  const d = await desktop(t);
  const a = d.phone('Phone A');
  const signedIn = () => { const c = a.connect({ signIn: false }); c.say(c.auth); return c; };
  d.snapshot = snapshot('');
  const [empty] = signedIn().messages();
  const room = PHONE_LIMITS.officeMessageBytes - bytesOf(JSON.stringify(empty));

  d.snapshot = snapshot('x'.repeat(room));
  const full = signedIn();
  assert.deepEqual(full.messages().map((m) => m.snapshot.office.name.length), [room]);
  assert.equal(full.closed(), false);

  d.snapshot = snapshot('x'.repeat(room + 1));
  assert.deepEqual(signedIn().kinds(), ['data', 'data', 'close'], 'nothing of it is sent');
});

test('the phone gives up on the connection when a part can\'t be sent, and sends none of the parts after it', async (t) => {
  const p = await phone(t);
  const desk = await p.connected();
  const sent = desk.socket.sent.length;
  desk.socket.failAt = 2;
  // No command is this long: it only has to take three parts.
  assert.equal(p.connection.send({ t: 'ask', ids: ['x'.repeat(THREE_PARTS)] }), false);
  assert.equal(desk.socket.sent.length, sent + 1, 'the first part, and no third');
  assert.equal(p.view().link, 'desktop-unavailable');
  assert.equal(desk.socket.closed, true);

  await p.clock.advance(PHONE_LIMITS.relayFirstWaitMaxMs);
  const next = await p.connected();
  const ask = { t: 'ask', ids: ['question-1'] };
  assert.equal(p.connection.send(ask), true);
  assert.deepEqual(next.messages(), [ask]);
});

// ── 7. The phone's timing ────────────────────────────────────────────────────

/** Bytes that a browser takes a while to read. */
function slowBytes(bytes) {
  let done;
  const read = new Promise((resolve) => { done = resolve; });
  return {
    data: { arrayBuffer: () => read },
    async ready() { done(Uint8Array.from(bytes).buffer); await settled(); }
  };
}

for (const { when, begin, again, message, up, unheard, heard } of PHONE_TIMES) {
  test(`bytes the phone was still reading when their connection ended don't touch the next one: ${when}`, async (t) => {
    const { p, desk } = await begin(t);
    const slow = slowBytes(sealed(desk.session, message)[0]);
    await desk.arrives(slow.data);
    // Quiet for too long, or the person cancels.
    if (when === 'in a session') {
      await p.clock.advance(60_000);
      await p.clock.advance(10_000);
      assert.equal(p.view().link, 'desktop-unavailable');
    } else {
      p.connection.cancelPairing();
    }
    const next = await again(p);
    assert.ok(up(p), 'it doesn\'t wait for them');
    await slow.ready();
    assert.ok(up(p));
    assert.equal(next.socket.closed, false);
    assert.ok(unheard(p));
    await next.say(message);
    assert.ok(heard(p));
  });
}

test('a pairing that was cancelled while its answer was being read saves nothing', async (t) => {
  const p = await phone(t, { paired: false });
  const desk = await p.pair();
  const slow = slowBytes(sealed(desk.session, PAIRED)[0]);
  await desk.arrives(slow.data);
  p.connection.cancelPairing();
  await slow.ready();
  assert.equal(p.storage.pairing(), null);
  assert.equal(p.view().pairing, null);
  assert.equal(p.sockets.length, 1, 'and connects to nothing');
});

test('a pairing that is cancelled just as its answer has been read saves nothing either', async (t) => {
  const saved = [];
  // However far the bytes have come, from just read to used.
  for (let steps = 0; steps < 12; steps++) {
    const p = await phone(t, { paired: false });
    const desk = await p.pair();
    const slow = slowBytes(sealed(desk.session, PAIRED)[0]);
    await desk.arrives(slow.data);
    void slow.ready();
    for (let i = 0; i < steps; i++) await null;
    const before = p.storage.pairing();
    p.connection.cancelPairing();
    await settled();
    if (!before) assert.equal(p.storage.pairing(), null, `cancelled after ${steps} steps`);
    saved.push(before !== null);
  }
  assert.deepEqual([saved[0], saved.at(-1)], [false, true], 'the steps go from before it is used to after');
});

test('after a message in parts the handshake has only the time it had left', async (t) => {
  const p = await phone(t);
  const desk = await p.answer();
  const parts = sealed(desk.session, padded(HELLO, THREE_PARTS));
  await p.clock.advance(HANDSHAKE_MS - 5_000);
  await desk.arrives(parts[0]);
  await p.clock.advance(WHOLE_MS - 1);
  assert.equal(p.view().link, 'connecting', 'the handshake doesn\'t run out while a message arrives');
  await desk.arrives(parts[1]);
  await desk.arrives(parts[2]);
  assert.deepEqual(desk.messages().map((m) => m.t), ['auth']);
  await p.clock.advance(4_999);
  assert.equal(p.view().link, 'connecting');
  await p.clock.advance(1);
  assert.equal(p.view().link, 'desktop-unavailable');
  assert.equal(desk.socket.closed, true);
});
