'use strict';
// The server phones talk to: the session's rules without a socket, then HTTPS, WebSocket and the setup page on loopback.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateKeyPairSync, randomBytes, sign } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { PHONE_PROTOCOL, MIN_PHONE_PROTOCOL, signedText, readFromOffice } = loadTs('src/shared/phone/protocol.ts');
const { createSessions } = loadTs('src/main/phone/sessions.ts');

const ORIGIN = 'https://127.0.0.1:47820';
const snapshot = () => ({
  office: { name: 'Office', lang: 'en' }, people: 0, needs: [], questions: [], approvals: [], jobs: [], agents: [], controls: [],
  features: { claude: null, codex: null }
});

function makeStore(t, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-server-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inner = createKeyCipher(randomBytes(32));
  env.sealing = true;
  const cipher = { available: () => env.sealing, encrypt: (x) => inner.encrypt(x), decrypt: (b) => inner.decrypt(b) };
  return createDeviceStore({ dir, cipher: () => cipher, now: () => env.time, log: (line) => env.lines.push(line) });
}

/** A phone's key, and what it signs with it. */
function phoneKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    signature: (o) => sign('sha256', Buffer.from(signedText(o)), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  };
}

/** A phone already let in. */
function pairDirect(store, key = phoneKey()) {
  const { code } = store.newCode();
  const got = store.tryCode(code, { publicKey: key.publicKey, kind: 'ios', nonce: randomBytes(32).toString('base64url') });
  const device = store.confirm(got.request, 'Phone');
  return { ...key, id: device.id };
}

const authFor = (phone, hello, over = {}) => ({
  t: 'auth', device: phone.id,
  sig: phone.signature({ office: hello.office, run: hello.run, nonce: hello.nonce, device: phone.id, origin: ORIGIN, ...over })
});

// ── The session's rules ──────────────────────────────────────────────────────

function room(t) {
  const env = { time: 1_000_000, lines: [], messages: [], changes: 0, pairings: 0 };
  env.store = makeStore(t, env);
  let n = 0;
  env.sessions = createSessions({
    store: env.store, office: () => 'office-1', run: 'run-1', origin: () => ORIGIN, lang: () => 'ja',
    snapshotFor: () => ({ n: ++n, snapshot: snapshot() }), now: () => env.time, log: (line) => env.lines.push(line)
  });
  t.after(env.sessions.attach());
  env.sessions.onMessage((s, m) => env.messages.push([s.device, m]));
  env.sessions.onSessions(() => env.changes++);
  env.sessions.onPairing(() => env.pairings++);
  env.connect = (address = '10.0.0.2') => {
    const link = { out: [], ended: false, dropped: false, waiting: 0,
      send: (text) => link.out.push(JSON.parse(text)), end: () => { link.ended = true; }, drop: () => { link.dropped = true; }, buffered: () => link.waiting };
    const conn = env.sessions.connect(address, link);
    const phone = { link, conn, hello: link.out[0], say: (m) => conn.receive(JSON.stringify(m)), types: () => link.out.map((m) => m.t), last: () => link.out.at(-1) };
    return phone;
  };
  env.signIn = (who, address) => {
    const phone = env.connect(address);
    phone.say(authFor(who, phone.hello));
    return phone;
  };
  return env;
}

test('the office speaks first, with a nonce that is new each time', (t) => {
  const env = room(t);
  const a = env.connect().hello;
  const b = env.connect().hello;
  assert.deepEqual({ t: a.t, v: a.v, minV: a.minV, office: a.office, run: a.run, lang: a.lang }, { t: 'hello', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, office: 'office-1', run: 'run-1', lang: 'ja' });
  assert.equal(Buffer.from(a.nonce, 'base64url').length, 32);
  assert.notEqual(a.nonce, b.nonce);
});

test('a paired phone that signs gets a welcome the phone can read', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  assert.deepEqual(phone.types(), ['hello', 'welcome']);
  assert.deepEqual(readFromOffice(phone.last()), phone.last());
  assert.equal(phone.last().v, PHONE_PROTOCOL);
  assert.deepEqual(phone.last().can, []);
  assert.equal(phone.last().n, 1);
  assert.deepEqual(env.sessions.list().map((s) => [s.device, s.front(), s.can()]), [[who.id, false, []]]);
  assert.equal(env.store.get(who.id).lastSeen, env.time);
});

for (const [what, over] of [
  ['another office', { office: 'office-2' }], ['another run', { run: 'run-2' }], ['another origin', { origin: 'https://10.0.0.9:47820' }],
  ['another nonce', { nonce: randomBytes(32).toString('base64url') }]
]) {
  test(`a signature for ${what} is refused`, (t) => {
    const env = room(t);
    const who = pairDirect(env.store);
    const phone = env.connect();
    phone.say(authFor(who, phone.hello, over));
    assert.deepEqual(phone.last(), { t: 'no', why: 'auth' });
    assert.ok(phone.link.ended);
    assert.deepEqual(env.sessions.list(), []);
  });
}

test('a signature by another key is refused', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.connect();
  phone.say(authFor({ ...phoneKey(), id: who.id }, phone.hello));
  assert.deepEqual(phone.last(), { t: 'no', why: 'auth' });
});

test('a nonce answers once, and not after 30 seconds', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const first = env.signIn(who);
  const sent = authFor(who, first.hello);
  const again = env.connect();
  again.say(sent);
  assert.deepEqual(again.last(), { t: 'no', why: 'auth' }, 'a signature used again');
  first.say(sent);
  assert.ok(first.link.ended, 'a second answer on the same connection');

  const late = env.connect();
  env.time += PHONE_LIMITS.nonceMs + 1;
  late.say(authFor(who, late.hello));
  assert.deepEqual(late.last(), { t: 'no', why: 'auth' });
});

test('a phone that never answers is closed after 30 seconds', (t) => {
  const env = room(t);
  const phone = env.connect();
  env.time += PHONE_LIMITS.nonceMs - 1;
  env.sessions.tick();
  assert.equal(phone.link.ended, false);
  env.time += 1;
  env.sessions.tick();
  assert.ok(phone.link.ended);
  assert.deepEqual(phone.types(), ['hello']);
});

test('before it proves itself a phone can only answer hello, and junk ends it', (t) => {
  const env = room(t);
  for (const raw of ['{', '"auth"', JSON.stringify({ t: 'front', visible: true }), JSON.stringify({ t: 'command' })]) {
    const phone = env.connect();
    phone.conn.receive(raw);
    assert.ok(phone.link.ended, raw);
    assert.deepEqual(phone.types(), ['hello']);
    env.time += PHONE_LIMITS.failedWaitMs;
  }
  assert.deepEqual(env.messages, []);
});

// Visibility is updated on transitions and persists while idle without a beat loop (C-HIBERNATION).
test('front tracks visibility transitions and holds while idle until changed or closed', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  phone.say({ t: 'front', visible: true });
  env.time += PHONE_LIMITS.staleMs * 4;
  env.sessions.tick();
  assert.equal(env.sessions.list()[0].front(), true);
  phone.say({ t: 'front', visible: false });
  assert.equal(env.sessions.list()[0].front(), false);
});

test('a change to a phone\'s alerts sends it a welcome that says so', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  env.store.setAlerts(who.id, { kinds: ['delivery'], subscription: null, stopped: true });
  assert.equal(phone.last().t, 'welcome');
  assert.deepEqual(phone.last().alerts, { key: '', kinds: ['delivery'], stopped: true });
});

test('a newer connection replaces the older one', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const old = env.signIn(who);
  const next = env.signIn(who);
  assert.deepEqual(old.last(), { t: 'bye', why: 'replaced' });
  assert.ok(old.link.ended);
  assert.equal(env.sessions.list().length, 1);
  old.say({ t: 'opened', alert: 'alert-0001' });
  old.conn.closed();
  assert.equal(env.sessions.list().length, 1);
  assert.deepEqual(env.messages, []);
  assert.equal(next.link.ended, false);
});

test('commands, questions, alert settings and opened alerts are passed on; front is remembered', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  const before = env.changes;
  const sent = [
    { t: 'command', id: 'command-1', expires: 2_000_000, do: { a: 'tell-bear', text: 'hi' } },
    { t: 'ask', ids: ['command-1'] }, { t: 'alerts', kinds: ['decision'], subscription: null }, { t: 'opened', alert: 'alert-0001' }
  ];
  for (const m of sent) phone.say(m);
  assert.deepEqual(env.messages, sent.map((m) => [who.id, m]));
  phone.say({ t: 'front', visible: true });
  assert.equal(env.sessions.list()[0].front(), true);
  assert.equal(env.changes, before + 1);
  phone.conn.closed();
  assert.deepEqual(env.sessions.list(), []);
  assert.equal(env.changes, before + 2);
});

test('a listener that throws is logged and the session goes on', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  env.sessions.onMessage(() => { throw new Error('secret text'); });
  phone.say({ t: 'opened', alert: 'alert-0001' });
  assert.equal(phone.link.ended, false);
  assert.ok(!env.lines.join('\n').includes('secret text'));
});

test('hibernation safety: idle connected session sends zero beat frames over 60 seconds', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  for (let i = 0; i < 60; i++) {
    env.time += 1_000;
    env.sessions.tick();
  }
  assert.deepEqual(phone.types(), ['hello', 'welcome']);
  assert.equal(phone.link.ended, false);
});

test('protocol version negotiation rejects downgraded or disjoint auth versions with bye version', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);

  const downgraded = env.connect();
  downgraded.say({ ...authFor(who, downgraded.hello), v: MIN_PHONE_PROTOCOL - 1 });
  assert.deepEqual(downgraded.last(), { t: 'bye', why: 'version' });
  assert.ok(downgraded.link.ended);

  const futureOnly = env.connect();
  futureOnly.say({ ...authFor(who, futureOnly.hello), v: PHONE_PROTOCOL + 2, minV: PHONE_PROTOCOL + 1 });
  assert.deepEqual(futureOnly.last(), { t: 'bye', why: 'version' });
  assert.ok(futureOnly.link.ended);

  const compatible = env.connect();
  compatible.say({ ...authFor(who, compatible.hello), v: PHONE_PROTOCOL + 1, minV: MIN_PHONE_PROTOCOL });
  assert.equal(compatible.last().t, 'welcome');
  assert.equal(compatible.last().v, PHONE_PROTOCOL);
});

test('a phone that does not read is dropped once too much is waiting', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  phone.link.waiting = 64 * 1024 * 1024;
  env.sessions.list()[0].send({ t: 'beat', time: 1 });
  assert.ok(phone.link.dropped);
  assert.equal(phone.last().t, 'welcome');
  assert.deepEqual(env.sessions.list(), []);
});

test('a changed permission sends a new welcome on the same connection', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  env.store.permit(who.id, ['command']);
  assert.deepEqual(phone.types(), ['hello', 'welcome', 'welcome']);
  assert.deepEqual(phone.last().can, ['command']);
  assert.equal(phone.link.ended, false);
});

test('a removed phone is closed at once, and hears only that when it comes back', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  env.store.remove(who.id);
  assert.deepEqual(phone.last(), { t: 'bye', why: 'removed' });
  assert.ok(phone.link.ended);
  assert.deepEqual(env.sessions.list(), []);
  const back = env.signIn(who);
  assert.deepEqual(back.types(), ['hello', 'bye']);
  assert.equal(back.last().why, 'removed');
  assert.ok(back.link.ended);
});

test('when nothing can be opened an unknown phone is not told it was removed', (t) => {
  const env = room(t);
  env.sealing = false;
  const phone = env.signIn({ ...phoneKey(), id: 'unknown-device' });
  assert.deepEqual(phone.last(), { t: 'no', why: 'auth' });
});

// ── Pairing ──────────────────────────────────────────────────────────────────

const pairMessage = (code, key = phoneKey()) => ({ t: 'pair', code, publicKey: key.publicKey, platform: 'android' });

test('a phone with the code waits for the desktop, then is paired and welcomed', (t) => {
  const env = room(t);
  const key = phoneKey();
  const phone = env.connect();
  phone.say(pairMessage(env.store.newCode().code, key));
  const waiting = env.store.waiting();
  assert.deepEqual(phone.last(), { t: 'pairing', check: waiting.check });
  assert.equal(env.pairings, 1);
  env.time += PHONE_LIMITS.nonceMs * 2;
  env.sessions.tick();
  assert.equal(phone.link.ended, false);
  assert.equal(phone.last().t, 'pairing');
  assert.deepEqual(env.sessions.list(), []);

  const device = env.store.confirm(waiting.request, 'My phone');
  assert.deepEqual(phone.types().slice(-2), ['paired', 'welcome']);
  assert.deepEqual(phone.link.out.at(-2), { t: 'paired', device: device.id, name: 'My phone' });
  assert.deepEqual(env.sessions.list().map((s) => s.device), [device.id]);
  assert.equal(env.pairings, 2);
});

test('switching away while waiting for the desktop keeps the request', (t) => {
  const env = room(t);
  const phone = env.connect();
  const key = phoneKey();
  const { code } = env.store.newCode();
  phone.say(pairMessage(code, key));
  phone.say({ t: 'front', visible: false });
  phone.say({ t: 'front', visible: true });
  assert.equal(phone.link.ended, false);
  env.store.confirm(env.store.waiting().request, 'My phone');
  assert.equal(env.sessions.list()[0].front(), true);
  const lines = env.lines.join('\n');
  for (const secret of [code, key.publicKey]) assert.ok(!lines.includes(secret));
});

test('a wrong code is answered and counted', (t) => {
  const env = room(t);
  const { code } = env.store.newCode();
  const phone = env.connect();
  phone.say(pairMessage(code === '00000000' ? '00000001' : '00000000'));
  assert.deepEqual(phone.last(), { t: 'no', why: 'code' });
  assert.ok(phone.link.ended);
});

test('a key that is not a P-256 public key never reaches the code', (t) => {
  const env = room(t);
  const { code } = env.store.newCode();
  const phone = env.connect();
  phone.say({ t: 'pair', code, publicKey: randomBytes(91).toString('base64url'), platform: 'ios' });
  assert.ok(phone.link.ended);
  assert.equal(env.store.waiting(), null);
});

test('a sixth phone hears the office is full, and the code is not spent', (t) => {
  const env = room(t);
  const phones = Array.from({ length: PHONE_LIMITS.phones }, () => pairDirect(env.store));
  const { code } = env.store.newCode();
  const sixth = env.connect();
  sixth.say(pairMessage(code));
  assert.deepEqual(sixth.last(), { t: 'no', why: 'full' });
  assert.ok(sixth.link.ended);
  // One of the five pairs again, with the same code.
  const again = env.connect();
  again.say(pairMessage(code, phones[0]));
  assert.equal(again.last().t, 'pairing');
});

test('a declined request is answered, and so is one a new code replaced', (t) => {
  const env = room(t);
  const first = env.connect();
  first.say(pairMessage(env.store.newCode().code));
  env.store.decline(env.store.waiting().request);
  env.sessions.tick();
  assert.deepEqual(first.last(), { t: 'no', why: 'declined' });
  assert.ok(first.link.ended);

  const second = env.connect();
  second.say(pairMessage(env.store.newCode().code));
  const key = phoneKey();
  const third = env.connect();
  third.say(pairMessage(env.store.newCode().code, key));
  assert.deepEqual(second.last(), { t: 'no', why: 'declined' });
  assert.equal(third.last().t, 'pairing');
});

test('a connection that closes while waiting takes its request with it', (t) => {
  const env = room(t);
  const phone = env.connect();
  phone.say(pairMessage(env.store.newCode().code));
  phone.conn.closed();
  assert.equal(env.store.waiting(), null);
  assert.equal(env.pairings, 2);
});

// ── Limits ───────────────────────────────────────────────────────────────────

test('an address gets 20 new connections a minute', (t) => {
  const env = room(t);
  for (let i = 0; i < PHONE_LIMITS.connectsPerMinute; i++) assert.equal(env.sessions.admit('10.0.0.2'), true);
  assert.equal(env.sessions.admit('10.0.0.2'), false);
  assert.equal(env.sessions.admit('10.0.0.3'), true);
  env.time += 60_000;
  assert.equal(env.sessions.admit('10.0.0.2'), true);
});

test('after 5 failed tries an address waits a minute', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const held = env.connect();
  for (let i = 0; i < PHONE_LIMITS.failedTries; i++) {
    assert.equal(env.sessions.admit('10.0.0.2'), true);
    const phone = env.connect();
    phone.say(authFor({ ...phoneKey(), id: who.id }, phone.hello));
  }
  assert.equal(env.sessions.admit('10.0.0.2'), false);
  held.say(authFor(who, held.hello));
  assert.deepEqual(held.types(), ['hello'], 'a connection opened before the wait gets no try either');
  assert.ok(held.link.ended);
  assert.equal(env.sessions.admit('10.0.0.3'), true);
  env.time += PHONE_LIMITS.failedWaitMs;
  assert.equal(env.sessions.admit('10.0.0.2'), true);
});

test('failed tries are forgotten after a minute', (t) => {
  const env = room(t);
  const fail = () => env.connect().conn.receive('junk');
  for (let i = 1; i < PHONE_LIMITS.failedTries; i++) fail();
  env.time += 60_000;
  env.sessions.tick();
  fail();
  assert.equal(env.sessions.admit('10.0.0.2'), true);
  // Also without a tick between.
  for (let i = 2; i < PHONE_LIMITS.failedTries; i++) fail();
  env.time += 60_000;
  fail();
  assert.equal(env.sessions.admit('10.0.0.2'), true);
});

test('a phone that pairs again with its key replaces its old connection, not removes it', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const old = env.signIn(who);
  const next = env.connect();
  next.say(pairMessage(env.store.newCode().code, who));
  env.store.confirm(env.store.waiting().request, 'Again');
  assert.deepEqual(old.last(), { t: 'bye', why: 'replaced' });
  assert.ok(old.link.ended);
  assert.equal(next.last().t, 'welcome');
});

test('ending says why to everyone, paired or waiting', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  const pairing = env.connect();
  pairing.say(pairMessage(env.store.newCode().code));
  const silent = env.connect();
  env.sessions.end('sleep');
  for (const p of [phone, pairing]) assert.deepEqual(p.last(), { t: 'bye', why: 'sleep' });
  for (const p of [phone, pairing, silent]) assert.ok(p.link.ended);
  assert.equal(env.store.waiting(), null);
});

// ── Addresses ────────────────────────────────────────────────────────────────

test('private addresses are offered, VPN ones first, and never a public one', () => {
  const { listAddresses } = loadTs('src/main/phone/addresses.ts');
  const at = (...addresses) => addresses.map((address) => ({ address, family: address.includes(':') ? 'IPv6' : 'IPv4' }));
  assert.deepEqual(listAddresses({
    lo0: at('127.0.0.1', '::1'), en0: at('192.168.1.5', 'fe80::1', '8.8.8.8', '2001:4860::1', '172.32.0.1'),
    utun4: at('100.64.0.9', 'fd00::2'), wt0: at('10.0.0.2'), eth1: at('172.16.0.1', '169.254.1.1')
  }), [
    { address: '100.64.0.9', name: 'utun4', vpn: true }, { address: 'fd00::2', name: 'utun4', vpn: true },
    { address: '10.0.0.2', name: 'wt0', vpn: true }, { address: '192.168.1.5', name: 'en0', vpn: false },
    { address: '172.16.0.1', name: 'eth1', vpn: false }
  ]);
});

// ── The server, on loopback ──────────────────────────────────────────────────

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');
const WebSocket = require('ws');

const { createPhoneServer } = loadTs('src/main/phone/server.ts');
const { makeChain, renewServer, fingerprint } = loadTs('src/main/phone/cert.ts');

const DAY = 86_400_000;
const lo = (over = {}) => ({ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0', mac: '', cidr: '127.0.0.1/8', ...over });
const pem = (der) => new X509Certificate(Buffer.from(der)).toString();

let sharedChain;
/** One chain for the whole file: making one is the slow part, and it names no time the tests move. */
const chain = () => (sharedChain ??= makeChain('127.0.0.1', Date.now()));
const keysFor = (made) => ({ chain: { address: '127.0.0.1', ...made, root: Buffer.from(made.root).toString('base64') } });

function appFolder(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-app-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'app');
  fs.mkdirSync(path.join(app, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(root, 'outside.txt'), 'outside');
  fs.writeFileSync(path.join(app, 'index.html'), '<!doctype html><title>phone</title>');
  fs.writeFileSync(path.join(app, 'sw.js'), '// worker');
  fs.writeFileSync(path.join(app, 'manifest.webmanifest'), '{}');
  fs.writeFileSync(path.join(app, 'assets', 'index-Ab3dE_9x.js'), '// app');
  if (process.platform !== 'win32') fs.symlinkSync(path.join(root, 'outside.txt'), path.join(app, 'link.txt'));
  return app;
}

async function office(t, over = {}) {
  const env = { time: Date.now(), lines: [], addresses: { lo0: [lo()] } };
  env.store = makeStore(t, env);
  env.store.setKeys(over.keys ?? keysFor(await chain()));
  env.files = appFolder(t);
  env.server = createPhoneServer({
    store: env.store, office: () => 'office-1', files: env.files, lang: () => 'en', text: (key) => `<${key}>`,
    snapshotFor: () => ({ n: 1, snapshot: snapshot() }), interfaces: () => env.addresses,
    now: () => env.time, log: (line) => env.lines.push(line), setupPort: 0, ...over.deps
  });
  t.after(() => env.server.stop('off'));
  if (over.start === false) return env;
  const started = await env.server.start({ address: '127.0.0.1', port: 0, ...over.start });
  assert.ok(started.port, JSON.stringify(started));
  env.port = started.port;
  env.host = `127.0.0.1:${env.port}`;
  env.origin = `https://${env.host}`;
  env.ca = pem(Buffer.from(env.store.keys().chain?.root ?? '', 'base64'));
  return env;
}

/** A request exactly as written: no client tidies the path. */
function request(env, target, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port: env.port, path: target, method, ca: env.ca, agent: false, headers: { host: env.host, ...headers },
      // The certificate is checked for the address, whatever Host says.
      checkServerIdentity: (_, cert) => tls.checkServerIdentity('127.0.0.1', cert) }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body, cert: res.socket.getPeerCertificate?.() }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** A phone's socket. `next()` gives the messages in order; `gone` the close. */
function socket(t, env, { path: target = '/office', origin = env.origin, headers, ...more } = {}) {
  const ws = new WebSocket(`wss://127.0.0.1:${env.port}${target}`, { ca: env.ca, origin: origin ?? undefined, headers, ...more });
  t.after(() => ws.terminate());
  const got = [];
  const wanting = [];
  ws.on('message', (data) => {
    const m = JSON.parse(data.toString());
    const want = wanting.shift();
    if (want) want(m);
    else got.push(m);
  });
  ws.on('error', () => {});
  return {
    ws,
    next: () => new Promise((resolve) => (got.length ? resolve(got.shift()) : wanting.push(resolve))),
    say: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    gone: new Promise((resolve) => ws.on('close', (code) => resolve(code))),
    refused: new Promise((resolve) => ws.on('unexpected-response', (req, res) => { res.resume(); resolve(res.statusCode); }))
  };
}

async function signIn(t, env, who) {
  const phone = socket(t, env);
  const hello = await phone.next();
  phone.say({ t: 'auth', device: who.id, sig: who.signature({ office: hello.office, run: hello.run, nonce: hello.nonce, device: who.id, origin: env.origin }) });
  phone.welcome = await phone.next();
  return phone;
}

const reach = (host, port) => new Promise((resolve) => {
  const s = net.connect({ host, port });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});

test('no port when off, and none after stop', async (t) => {
  const env = await office(t, { start: false });
  assert.deepEqual(env.server.status(), { state: 'off' });
  assert.deepEqual(env.server.sessions(), []);
  const { port } = await env.server.start({ address: '127.0.0.1', port: 0 });
  assert.deepEqual(env.server.status(), { state: 'on', url: `https://127.0.0.1:${port}` });
  assert.equal(await reach('127.0.0.1', port), true);
  await env.server.stop('off');
  assert.deepEqual(env.server.status(), { state: 'off' });
  assert.equal(await reach('127.0.0.1', port), false);
});

test('it listens on the chosen address only', async (t) => {
  const listen = t.mock.method(net.Server.prototype, 'listen');
  const env = await office(t);
  assert.deepEqual(listen.mock.calls.map((c) => c.this.address()?.address), ['127.0.0.1']);
  assert.equal(await reach('::1', env.port), false);
});

test('it never listens on every address, nor on a public one', async (t) => {
  const env = await office(t, { start: false });
  for (const address of ['0.0.0.0', '::', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0', '', 'localhost', '8.8.8.8', '2001:4860:4860::8888']) {
    env.addresses = { utun1: [lo({ address })] };
    assert.deepEqual(await env.server.start({ address, port: 0 }), { error: 'no-address' }, address);
    assert.equal(env.server.status().state, 'error');
    assert.deepEqual(await env.server.start({ address: '127.0.0.1', bind: address, port: 0 }), { error: 'no-address' }, address);
  }
});

test('the next free port when the usual one is taken, and only the kept one afterwards', async (t) => {
  const other = net.createServer();
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  t.after(() => other.close());
  const taken = other.address().port;
  const env = await office(t, { start: false, deps: { firstPort: taken } });
  const { port } = await env.server.start({ address: '127.0.0.1' });
  assert.ok(port > taken && port < taken + 20, `${port}`);
  await env.server.stop('off');
  assert.deepEqual(await env.server.start({ address: '127.0.0.1', port: taken }), { error: 'port' });
  assert.equal(env.server.status().state, 'error');
});

test('it waits for an address that goes away, and for one that is not there yet', async (t) => {
  const env = await office(t);
  const phone = await signIn(t, env, pairDirect(env.store));
  env.addresses = {};
  await env.server.check();
  assert.equal(env.server.status().state, 'waiting-for-address');
  await phone.gone;
  assert.equal(await reach('127.0.0.1', env.port), false);
  env.addresses = { lo0: [lo()] };
  await env.server.check();
  assert.equal(env.server.status().state, 'on');
  assert.equal(await reach('127.0.0.1', env.port), true);

  env.addresses = {};
  assert.deepEqual(await env.server.start({ address: '127.0.0.1', port: env.port }), { error: 'no-address' });
  assert.equal(env.server.status().state, 'waiting-for-address');
  env.addresses = { lo0: [lo()] };
  await env.server.check();
  assert.equal(await reach('127.0.0.1', env.port), true);
});

test('TLS 1.3 only, with the server certificate and its issuer', async (t) => {
  const env = await office(t);
  const join = (more) => new Promise((resolve) => {
    const s = tls.connect({ host: '127.0.0.1', port: env.port, ca: env.ca, ...more }, () => { const p = s.getProtocol(); s.destroy(); resolve(p); });
    s.on('error', () => resolve('refused'));
  });
  assert.equal(await join({}), 'TLSv1.3');
  assert.equal(await join({ maxVersion: 'TLSv1.2' }), 'refused');
});

test('GET serves the app\'s files, with a strict policy', async (t) => {
  const env = await office(t);
  const page = await request(env, '/');
  assert.equal(page.status, 200);
  assert.match(page.body, /<title>phone/);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(page.headers['cache-control'], 'no-cache');
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['permissions-policy'], 'camera=(self), microphone=(), geolocation=()');
  const csp = page.headers['content-security-policy'];
  for (const part of ["default-src 'none'", "script-src 'self';", "frame-ancestors 'none'", `connect-src 'self' wss://${env.host};`]) assert.ok(csp.includes(part), part);
  assert.ok(!csp.includes('unsafe'), csp);
  for (const [target, cache] of [['/index.html', 'no-cache'], ['/sw.js', 'no-cache'], ['/manifest.webmanifest', 'no-cache'],
    ['/assets/index-Ab3dE_9x.js', 'public, max-age=31536000, immutable'], ['/?from=home', 'no-cache']]) {
    const got = await request(env, target);
    assert.deepEqual([got.status, got.headers['cache-control']], [200, cache], target);
  }
});

test('anything else is 404', async (t) => {
  const env = await office(t);
  for (const target of ['/nope', '/office', '/assets', '/assets/', '/../outside.txt', '/assets/../../outside.txt', '/%2e%2e/outside.txt',
    '/..%2foutside.txt', '/assets%2findex-Ab3dE_9x.js', '//etc/passwd', '/etc/passwd', '/link.txt', '/constructor', `${env.origin}/index.html`]) {
    const got = await request(env, target);
    assert.equal(got.status, 404, target);
    assert.ok(!got.body.includes('outside'), target);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) assert.equal((await request(env, '/index.html', { method })).status, 404, method);
});

test('a wrong Host or Origin is turned away', async (t) => {
  const env = await office(t);
  for (const host of ['localhost', `localhost:${env.port}`, '127.0.0.1', 'evil.example', `127.0.0.1:${env.port + 1}`]) {
    assert.equal((await request(env, '/', { headers: { host } })).status, 404, host);
  }
  assert.equal((await request(env, '/', { headers: { origin: 'https://evil.example' } })).status, 404);
  for (const origin of [null, 'null', 'https://evil.example', `http://${env.host}`]) {
    assert.equal(await socket(t, env, { origin }).refused, 404, String(origin));
  }
  assert.equal(await socket(t, env, { headers: { Host: 'evil.example' } }).refused, 404);
  assert.equal(await socket(t, env, { path: '/other' }).refused, 404);
});

test('plain HTTP on the TLS port gets nothing', async (t) => {
  const env = await office(t);
  const answer = await new Promise((resolve) => {
    let body = '';
    const s = net.connect({ host: '127.0.0.1', port: env.port }, () => s.write(`GET / HTTP/1.1\r\nHost: ${env.host}\r\n\r\n`));
    s.on('data', (d) => { body += d.toString('latin1'); });
    s.on('error', () => {});
    s.on('close', () => resolve(body));
  });
  assert.ok(!answer.includes('200') && !answer.includes('phone'), answer);
});

test('a paired phone signs in over the socket, and a removed one is closed', async (t) => {
  const env = await office(t);
  const who = pairDirect(env.store);
  const phone = await signIn(t, env, who);
  assert.equal(phone.welcome.t, 'welcome');
  assert.equal(env.server.sessions().length, 1);
  env.time += PHONE_LIMITS.beatMs;
  await env.server.check();
  env.store.remove(who.id);
  assert.deepEqual(await phone.next(), { t: 'bye', why: 'removed' });
  await phone.gone;
  assert.equal(env.server.sessions().length, 0);
});

test('64 KB plus one byte, a binary frame and a broken frame close the connection', async (t) => {
  const env = await office(t);
  const who = pairDirect(env.store);
  const heard = [];
  env.server.onMessage((s, m) => heard.push(m));
  const phone = await signIn(t, env, who);
  const fits = JSON.stringify({ t: 'opened', alert: 'alert-0001', pad: '' });
  phone.say(fits.replace('"pad":""', `"pad":"${'x'.repeat(PHONE_LIMITS.fromPhoneBytes - fits.length)}"`));
  phone.say('x'.repeat(PHONE_LIMITS.fromPhoneBytes + 1));
  assert.equal(await phone.gone, 1009);
  assert.equal(heard.length, 1);

  const binary = socket(t, env);
  await binary.next();
  binary.ws.send(Buffer.from('{}'));
  await binary.gone;

  const broken = socket(t, env);
  await broken.next();
  broken.ws._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
  await broken.gone;
  assert.equal((await request(env, '/')).status, 200);
});

test('over the socket, too many connections or failed tries are turned away', async (t) => {
  const env = await office(t);
  for (let i = 0; i < PHONE_LIMITS.failedTries; i++) {
    const phone = socket(t, env);
    await phone.next();
    phone.say('junk');
    await phone.gone;
  }
  assert.equal(await socket(t, env).refused, 429);
  env.time += PHONE_LIMITS.failedWaitMs;
  for (let i = 0; i < PHONE_LIMITS.connectsPerMinute; i++) await socket(t, env).next();
  assert.equal(await socket(t, env).refused, 429);
});

/** A TLS connection that stays half open whatever the server does, as a hostile one would. */
function raw(t, env) {
  const s = tls.connect({ host: '127.0.0.1', port: env.port, ca: env.ca, allowHalfOpen: true });
  s.on('error', () => {});
  t.after(() => s.destroy());
  return s;
}
const upgradeLines = (env, target) => [`GET ${target} HTTP/1.1`, `Host: ${env.host}`, `Origin: ${env.origin}`, 'Connection: Upgrade', 'Upgrade: websocket',
  'Sec-WebSocket-Version: 13', `Sec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}`, '', ''].join('\r\n');

test('refused connections that are held open lock nobody out', async (t) => {
  const env = await office(t);
  for (let i = 0; i < 100; i++) {
    const s = raw(t, env);
    s.write(upgradeLines(env, '/x'));
    await new Promise((resolve) => { s.once('data', resolve); s.once('close', resolve); });
  }
  const phone = socket(t, env);
  const answer = await Promise.race([phone.next(), phone.gone.then(() => ({ t: 'turned away' })), new Promise((r) => setTimeout(r, 2000, { t: 'nothing' }))]);
  assert.equal(answer.t, 'hello');
});

test('one address holds 32 connections at most', async (t) => {
  const env = await office(t);
  const open = () => new Promise((resolve) => {
    const s = raw(t, env);
    s.once('secureConnect', () => {
      // The server's refusal comes just after the handshake.
      const timer = setTimeout(() => resolve(s), 100);
      s.once('close', () => { clearTimeout(timer); resolve(null); });
    });
    s.once('close', () => resolve(null));
  });
  const held = [];
  for (let i = 0; i < 32; i++) held.push(await open());
  assert.ok(held.every(Boolean), 'the first 32');
  assert.equal(await open(), null);
  held[0].destroy();
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(await open(), 'room again');
});

test('a ping ends the connection and gets no answer, before and after signing in', async (t) => {
  const env = await office(t);
  const stranger = socket(t, env);
  await stranger.next();
  const signed = await signIn(t, env, pairDirect(env.store));
  for (const phone of [stranger, signed]) {
    let pongs = 0;
    phone.ws.on('pong', () => pongs++);
    phone.ws.ping();
    const ended = await Promise.race([phone.gone.then(() => true), new Promise((r) => setTimeout(r, 500, false))]);
    assert.deepEqual([ended, pongs], [true, 0]);
  }
});

test('no phone gets in once it is stopping', async (t) => {
  const env = await office(t);
  const s = raw(t, env);
  let answer = '';
  s.on('data', (d) => { answer += d.toString('latin1'); });
  await new Promise((r) => s.once('secureConnect', r));
  const request = upgradeLines(env, '/office');
  s.write(request.slice(0, 20));
  await new Promise((r) => setTimeout(r, 50));
  const stopped = env.server.stop('quit');
  s.write(request.slice(20));
  await stopped;
  assert.ok(!answer.includes(' 101 '), answer.slice(0, 40));
});

test('stop says why before closing, and is done within a second when a phone hangs', async (t) => {
  const env = await office(t);
  const phone = await signIn(t, env, pairDirect(env.store));
  const hung = await signIn(t, env, pairDirect(env.store));
  hung.ws.pause();
  // And a connection that never gets past TLS.
  const idle = net.connect({ host: '127.0.0.1', port: env.port });
  idle.on('error', () => {});
  t.after(() => idle.destroy());
  await new Promise((r) => idle.once('connect', r));
  const before = Date.now();
  const stopped = env.server.stop('quit');
  assert.deepEqual(await phone.next(), { t: 'bye', why: 'quit' });
  await stopped;
  assert.ok(Date.now() - before < 1000, `${Date.now() - before} ms`);
  assert.equal(await reach('127.0.0.1', env.port), false);
});

test('stop while it is still starting opens nothing', async (t) => {
  const env = await office(t, { start: false, keys: {} });
  const starting = env.server.start({ address: '127.0.0.1', port: 0 });
  await env.server.stop('off');
  assert.ok('error' in await starting);
  assert.deepEqual(env.server.status(), { state: 'off' });
});

// ── Certificates ─────────────────────────────────────────────────────────────

test('it makes a chain when there is none or the address is new, and keeps it', async (t) => {
  const env = await office(t, { keys: {} });
  const first = env.store.keys().chain;
  assert.equal(first.address, '127.0.0.1');
  assert.equal((await request(env, '/')).status, 200);
  await env.server.stop('off');
  await env.server.start({ address: '127.0.0.1', port: 0 });
  assert.deepEqual(env.store.keys().chain, first);
});

test('a chain made for another address is replaced', async (t) => {
  const made = await chain();
  const env = await office(t, { keys: { chain: { ...keysFor(made).chain, address: '10.1.2.3' } } });
  assert.equal(env.store.keys().chain.address, '127.0.0.1');
  assert.notEqual(env.store.keys().chain.root, Buffer.from(made.root).toString('base64'));
});

test('no certificate when the keys cannot be kept, and no port', async (t) => {
  const env = await office(t, { keys: {}, start: false });
  env.sealing = false;
  assert.deepEqual(await env.server.start({ address: '127.0.0.1', port: 0 }), { error: 'certificate' });
  assert.equal(env.server.status().state, 'error');
});

test('the server certificate is renewed under 30 days without dropping anyone', async (t) => {
  // Made 61 days ago, so that the renewed one is valid by the real clock that TLS goes by.
  const made = Date.now() - 61 * DAY;
  const env = await office(t, { keys: keysFor(await makeChain('127.0.0.1', made)), start: false });
  env.time = made;
  const { port } = await env.server.start({ address: '127.0.0.1', port: 0 });
  Object.assign(env, { port, host: `127.0.0.1:${port}`, origin: `https://127.0.0.1:${port}`, ca: pem(Buffer.from(env.store.keys().chain.root, 'base64')) });
  const phone = await signIn(t, env, pairDirect(env.store));
  const before = env.store.keys().chain;
  const serial = async () => (await request(env, '/')).cert.serialNumber;
  const first = await serial();
  env.time = made + 59 * DAY;
  await env.server.check();
  assert.equal(await serial(), first, 'more than 30 days left');
  env.time = made + 61 * DAY;
  await env.server.check();
  assert.notEqual(await serial(), first);
  assert.equal(env.store.keys().chain.root, before.root);
  assert.notEqual(env.store.keys().chain.server, before.server);
  assert.equal(phone.ws.readyState, WebSocket.OPEN);
  const old = await new Promise((resolve) => {
    const c = tls.connect({ host: '127.0.0.1', port: env.port, ca: env.ca, maxVersion: 'TLSv1.2' }, () => { c.destroy(); resolve('joined'); });
    c.on('error', () => resolve('refused'));
  });
  assert.equal(old, 'refused', 'still TLS 1.3 only');
});

test('your own certificate is served under its name, and read again when its files change', async (t) => {
  const made = await chain();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-own-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const own = { name: '127.0.0.1', chainFile: path.join(dir, 'chain.pem'), keyFile: path.join(dir, 'key.pem') };
  const write = (server, serverKey) => {
    fs.writeFileSync(own.chainFile, server + made.intermediate);
    fs.writeFileSync(own.keyFile, serverKey);
  };
  write(made.server, made.serverKey);
  const env = await office(t, { keys: {}, start: false });
  env.ca = pem(made.root);
  const { port } = await env.server.start({ address: '127.0.0.1', port: 0, own });
  Object.assign(env, { port, host: `127.0.0.1:${port}` });
  const serial = async () => (await request(env, '/')).cert.serialNumber;
  const first = await serial();
  assert.equal(env.store.keys().chain, undefined);
  assert.equal(await env.server.setup(true), null, 'there is nothing for the phone to trust');

  const next = await renewServer(made, '127.0.0.1', Date.now());
  write(next.server, made.serverKey);
  await env.server.check();
  assert.equal(await serial(), first, 'a key that does not match is not taken');
  write(next.server, next.serverKey);
  await env.server.check();
  assert.notEqual(await serial(), first);

  await env.server.stop('off');
  fs.rmSync(own.keyFile);
  assert.deepEqual(await env.server.start({ address: '127.0.0.1', port: 0, own }), { error: 'certificate' });
});

const unrenewable = async (age) => {
  const made = await makeChain('127.0.0.1', Date.now() - age * DAY);
  return { made, keys: { chain: { ...keysFor(made).chain, intermediateKey: 'broken' } } };
};
const renewFailures = (env) => env.lines.filter((line) => line.includes('could not be renewed')).length;

test('a failed renewal keeps a certificate that still works, and is tried again an hour later', async (t) => {
  const { made, keys } = await unrenewable(80);
  const env = await office(t, { keys });
  assert.equal(env.store.keys().chain.root, Buffer.from(made.root).toString('base64'));
  assert.equal((await request(env, '/')).status, 200);
  assert.equal(renewFailures(env), 1);
  env.time += 3_599_000;
  await env.server.check();
  assert.equal(renewFailures(env), 1);
  env.time += 1000;
  await env.server.check();
  assert.equal(renewFailures(env), 2);
  assert.equal(env.store.keys().chain.server, made.server);
});

test('an expired certificate that cannot be renewed gets a new chain', async (t) => {
  const { made, keys } = await unrenewable(100);
  const env = await office(t, { keys });
  assert.notEqual(env.store.keys().chain.root, Buffer.from(made.root).toString('base64'));
  assert.equal((await request(env, '/')).status, 200);
});

// Counted in this process, since other programs listen on ports too.
const listening = () => process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap').length;

test('a check while it is starting does not open a second port', async (t) => {
  // With 0 the system picks a free port each time, so a second one would open too. As the timer might, a check is
  // asked for while another is at the interfaces, just before it opens the port.
  let asked = 0;
  const env = await office(t, { start: false, deps: { firstPort: 0, interfaces: () => {
    if (asked++ < 3) void env.server.check();
    return { lo0: [lo()] };
  } } });
  const before = listening();
  const { port } = await env.server.start({ address: '127.0.0.1' });
  await env.server.check();
  assert.ok(asked > 1);
  assert.equal(listening(), before + 1);
  await env.server.stop('off');
  // A closed server's handle goes a little later.
  for (let i = 0; i < 200 && listening() > before; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(listening(), before, `nothing left open (kept ${port})`);
});

// ── The setup page ───────────────────────────────────────────────────────────

const get = (url, headers = {}) => new Promise((resolve, reject) => {
  http.get(url, { agent: false, headers }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(parts), body: Buffer.concat(parts).toString() }));
  }).on('error', reject);
});

async function setupOffice(t) {
  const env = await office(t);
  env.addresses = { utun4: [lo()] };
  return env;
}

/** A port nothing is on, just now. */
async function freePort() {
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

test('the setup page has a port of its own that stays the same, next to the usual one', async (t) => {
  assert.equal(PHONE_LIMITS.setupPort, PHONE_LIMITS.port + 1);
  const wanted = await freePort();
  const env = await office(t, { deps: { setupPort: wanted } });
  env.addresses = { utun4: [lo()] };
  for (const _ of [1, 2]) {
    const open = await env.server.setup(true);
    assert.equal(new URL(open.url).port, String(wanted));
    assert.equal(open.movedTo, undefined);
    await env.server.setup(false);
  }
  const usual = await office(t, { deps: { setupPort: undefined } });
  usual.addresses = { utun4: [lo()] };
  const open = await usual.server.setup(true);
  // Unless something on this computer has it.
  if (open.movedTo === undefined) assert.equal(new URL(open.url).port, String(PHONE_LIMITS.setupPort));
});

test('a setup port that is taken: the next one, and it says which', async (t) => {
  const other = net.createServer();
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  t.after(() => other.close());
  const taken = other.address().port;
  const env = await office(t, { deps: { setupPort: taken } });
  env.addresses = { utun4: [lo()] };
  const open = await env.server.setup(true);
  const port = Number(new URL(open.url).port);
  assert.ok(port > taken && port < taken + 20, `${port}`);
  assert.equal(open.movedTo, port);
  assert.equal((await get(open.url)).status, 200);
});

test('the setup page is only on a VPN address', async (t) => {
  const env = await office(t);
  for (const name of ['lo0', 'en0', 'bridge0']) {
    env.addresses = { [name]: [lo()] };
    assert.equal(await env.server.setup(true), null, name);
  }
  for (const name of ['utun3', 'wt0', 'wg0', 'tun0', 'tailscale0']) {
    env.addresses = { [name]: [lo()] };
    assert.ok(await env.server.setup(true), name);
    assert.equal(await env.server.setup(false), null);
  }
});

test('the setup page has the certificate and the steps for the phone that asks, and nothing else', async (t) => {
  const env = await setupOffice(t);
  const open = await env.server.setup(true);
  assert.equal(open.until, env.time + PHONE_LIMITS.setupMs);
  assert.notEqual(new URL(open.url).port, String(env.port));
  assert.deepEqual(await env.server.setup(true), open);

  const ios = await get(open.url, { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
  const android = await get(open.url, { 'user-agent': 'Mozilla/5.0 (Linux; Android 15)' });
  const shownFingerprint = fingerprint(Buffer.from(env.store.keys().chain.root, 'base64'));
  for (const [page, platform, other] of [[ios, 'ios', 'android'], [android, 'android', 'ios']]) {
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(`&lt;steps.${platform}.download&gt;`), platform);
    assert.ok(!page.body.includes(`steps.${other}.`), 'one platform at a time');
    assert.ok(page.body.includes(`href="/${other}"`));
    assert.ok(page.body.includes(shownFingerprint));
    assert.ok(!/<script/i.test(page.body));
    assert.ok(page.headers['content-security-policy'].includes("default-src 'none'"));
  }
  assert.ok((await get(`${open.url}ios`, { 'user-agent': 'Android' })).body.includes('steps.ios.'), 'the link to the other');
  const root = Buffer.from(env.store.keys().chain.root, 'base64');
  for (const trust of ['ios', 'android'].map((p) => loadTs(`src/shared/phone/trust-${p}.ts`)[`${p}Trust`])) {
    const file = await get(open.url + trust.file.name);
    assert.equal(file.headers['content-type'], trust.file.type);
    assert.deepEqual(file.bytes, Buffer.from(trust.file.body(root)));
    // The certificate inside is the one whose fingerprint the page shows. A profile carries it in <data>.
    const certificate = trust.file.name.endsWith('.mobileconfig') ? Buffer.from(/<data>([^<]+)<\/data>/.exec(file.body)[1], 'base64') : file.bytes;
    assert.equal(fingerprint(certificate), shownFingerprint, trust.file.name);
  }
  for (const target of ['index.html', 'office', 'sw.js', '..%2foutside.txt', 'secrets.json']) assert.equal((await get(open.url + target)).status, 404, target);
  assert.equal((await get(open.url, { host: 'evil.example' })).status, 404);
});

test('the setup page closes after 10 minutes, after pairing, and with the server', async (t) => {
  const env = await setupOffice(t);
  const closed = (url) => assert.rejects(get(url), /ECONNREFUSED/);

  let open = await env.server.setup(true);
  env.time += PHONE_LIMITS.setupMs - 1;
  await env.server.check();
  assert.equal((await get(open.url)).status, 200);
  env.time += 1;
  await env.server.check();
  await closed(open.url);

  open = await env.server.setup(true);
  pairDirect(env.store);
  await env.server.check();
  await closed(open.url);

  open = await env.server.setup(true);
  await env.server.stop('off');
  await closed(open.url);
  assert.equal(await env.server.setup(true), null);
});

test('a setup page that failed to open is tried again', async (t) => {
  const env = await setupOffice(t);
  t.mock.method(net.Server.prototype, 'listen', function () {
    process.nextTick(() => this.emit('error', new Error('no')));
    return this;
  }, { times: 1 });
  assert.equal(await env.server.setup(true), null);
  const open = await env.server.setup(true);
  assert.equal((await get(open.url)).status, 200);
});

test('start and setup do not reject when the interfaces cannot be read', async (t) => {
  let broken = true;
  const env = await office(t, { start: false, deps: { interfaces: () => { if (broken) throw new Error('no'); return { utun4: [lo()] }; } } });
  assert.deepEqual(await env.server.start({ address: '127.0.0.1', port: 0 }), { error: 'no-address' });
  assert.equal(env.server.status().state, 'waiting-for-address');
  await env.server.check();
  assert.equal(env.lines.filter((line) => line.includes('interfaces')).length, 1, 'said once, not every second');
  broken = false;
  await env.server.check();
  assert.equal(env.server.status().state, 'on');
  broken = true;
  assert.equal(await env.server.setup(true), null);
  await env.server.check();
  assert.equal(env.server.status().state, 'on', 'not knowing is not the address going away');
});

test('setup does not reject over a certificate that cannot be read', async (t) => {
  const env = await setupOffice(t);
  env.store.setKeys({ chain: { ...env.store.keys().chain, root: 'bm90IGEgY2VydGlmaWNhdGU' } });
  assert.equal(await env.server.setup(true), null);
});
