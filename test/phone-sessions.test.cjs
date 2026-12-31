'use strict';
// A phone's session with the office: its rules, without a connection.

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

const ORIGIN = 'https://phone.example';
const snapshot = () => ({
  office: { name: 'Office', lang: 'en' }, people: 0, needs: [], questions: [], approvals: [], jobs: [], agents: [], controls: [],
  features: { claude: null, codex: null }
});

function makeStore(t, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-sessions-'));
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
  ['another office', { office: 'office-2' }], ['another run', { run: 'run-2' }], ['another origin', { origin: 'https://other.example' }],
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
