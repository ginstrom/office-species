'use strict';
// A phone's session with the office: its rules, without a connection.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const loadTs = require('./load-ts.cjs');
const { pairPhone } = require('./phone-pairing.cjs');
const { newKey, pairingKeys, signIn, softwareKeys } = require('./phone-keys.cjs');

const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { PHONE_PROTOCOL, MIN_PHONE_PROTOCOL, readFromOffice } = loadTs('src/shared/phone/protocol.ts');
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
  return createDeviceStore({ dir, cipher: () => cipher, now: () => env.time, log: (line) => env.lines.push(line), remoteInstructions: true });
}

/** A phone already let in. */
const pairDirect = (store, phone) => {
  const { keys, identity } = pairingKeys(softwareKeys());
  const { id, publicKey } = pairPhone(store, 'Phone', { ...phone, keys });
  return { id, publicKey, identity };
};

/** What a phone answers on its connection: its identity key's signature, bound to that connection's handshake. */
const authFor = (who, { hello, handshakeHash }, over = {}) => ({
  t: 'auth', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, device: who.id,
  sig: signIn(who.identity ?? newKey(), handshakeHash, { ...hello, device: who.id, ...over })
});

// ── The session's rules ──────────────────────────────────────────────────────

function room(t) {
  const env = { time: 1_000_000, office: 'office-1', lines: [], messages: [], changes: 0 };
  env.store = makeStore(t, env);
  let n = 0;
  env.sessions = createSessions({
    store: env.store, office: () => env.office, run: 'run-1', lang: () => 'ja',
    snapshotFor: () => ({ n: ++n, snapshot: snapshot() }), now: () => env.time, log: (line) => env.lines.push(line)
  });
  t.after(env.sessions.attach());
  env.sessions.onMessage((s, m) => env.messages.push([s.device, m]));
  env.sessions.onSessions(() => env.changes++);
  /** The relay has already said which phone it is. */
  env.connect = (who = { id: 'device-01' }, address = '10.0.0.2') => {
    const handshakeHash = new Uint8Array(randomBytes(64));
    const link = { out: [], ended: false, dropped: false, waiting: 0,
      send: (text) => link.out.push(JSON.parse(text)), end: () => { link.ended = true; }, drop: () => { link.dropped = true; }, buffered: () => link.waiting };
    const conn = env.sessions.connect(address, link, { handshakeHash, expectedDeviceId: who.id });
    const phone = { link, conn, handshakeHash, hello: link.out[0], say: (m) => conn.receive(JSON.stringify(m)), types: () => link.out.map((m) => m.t), last: () => link.out.at(-1) };
    return phone;
  };
  env.signIn = (who, address) => {
    const phone = env.connect(who, address);
    phone.say(authFor(who, phone));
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
  ['another office', { office: 'office-2' }], ['another run', { run: 'run-2' }],
  ['another nonce', { nonce: randomBytes(32).toString('base64url') }]
]) {
  test(`a signature for ${what} is refused`, (t) => {
    const env = room(t);
    const who = pairDirect(env.store);
    const phone = env.connect(who);
    phone.say(authFor(who, phone, over));
    assert.deepEqual(phone.last(), { t: 'no', why: 'auth' });
    assert.ok(phone.link.ended);
    assert.deepEqual(env.sessions.list(), []);
  });
}

test('a signature from another handshake is refused', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.connect(who);
  phone.say(authFor(who, { ...phone, handshakeHash: randomBytes(64) }));
  assert.deepEqual(phone.last(), { t: 'no', why: 'auth' });
});

test('a nonce answers once, and not after 30 seconds', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const first = env.signIn(who);
  const sent = authFor(who, first);
  const again = env.connect(who);
  again.say(sent);
  assert.deepEqual(again.last(), { t: 'no', why: 'auth' }, 'a signature used again');
  first.say(sent);
  assert.ok(first.link.ended, 'a second answer on the same connection');

  const late = env.connect(who);
  env.time += PHONE_LIMITS.nonceMs + 1;
  late.say(authFor(who, late));
  assert.deepEqual(late.last(), { t: 'no', why: 'auth' });
});

test('a signature is no longer good once the desktop opens another office', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.connect(who);
  env.office = 'office-2';
  phone.say(authFor(who, phone));
  assert.deepEqual(phone.types(), ['hello', 'no']);
  assert.ok(phone.link.ended);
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

// Visibility is updated on transitions, without a beat loop (C-HIBERNATION).
test('front tracks visibility transitions and holds between two questions of a quiet phone', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  phone.say({ t: 'front', visible: true });
  env.time += 90_000;
  env.sessions.tick();
  assert.equal(env.sessions.list()[0].front(), true);
  phone.say({ t: 'front', visible: false });
  assert.equal(env.sessions.list()[0].front(), false);
});

test('a change to a phone\'s alerts is confirmed without the office', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  env.store.setAlerts(who.id, { kinds: ['delivery'], subscription: null, stopped: true });
  assert.deepEqual(phone.types(), ['hello', 'welcome', 'alerts']);
  assert.deepEqual(phone.last(), { t: 'alerts', alerts: { key: '', kinds: ['delivery'], stopped: true, n: 0 } });
  assert.deepEqual(readFromOffice(phone.last()), phone.last());
});

test('quick changes to a phone\'s alerts are confirmed together, and the last one counts', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  const change = (...kinds) => env.store.setAlerts(who.id, { kinds, subscription: null, stopped: false });
  const confirmed = () => phone.link.out.filter((m) => m.t === 'alerts').map((m) => m.alerts.kinds);
  change('decision');
  change();
  change('failure');
  assert.deepEqual(confirmed(), [['decision']], 'the first at once');
  env.sessions.tick();
  assert.deepEqual(confirmed(), [['decision'], ['failure']]);
  env.sessions.tick();
  env.time += 1_000;
  change('delivery');
  assert.deepEqual(confirmed(), [['decision'], ['failure'], ['delivery']], 'nothing twice, and no wait after a second');
  change();
  assert.equal(env.store.permit(who.id, ['command']), true);
  assert.deepEqual([phone.last().t, phone.last().alerts.kinds], ['welcome', []]);
  env.sessions.tick();
  assert.equal(confirmed().length, 3, 'the welcome said it already');
  change('failure');
  phone.conn.closed();
  env.sessions.tick();
  assert.equal(confirmed().length, 3, 'nothing after the connection');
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

test('a phone that vanished while in front counts as in front for two minutes, and again once it is heard', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  const [session] = env.sessions.list();
  phone.say({ t: 'front', visible: true });
  // A visible phone asks every 90 seconds.
  for (let i = 0; i < 5; i++) {
    env.time += 90_000;
    env.sessions.tick();
    assert.equal(session.front(), true);
    phone.say({ t: 'opened', alert: `still-there-${i}` });
  }
  env.time += 120_000;
  env.sessions.tick();
  assert.equal(session.front(), false);
  assert.equal(phone.link.ended, false);
  phone.say({ t: 'opened', alert: 'still-there-9' });
  assert.equal(session.front(), true);
});

test('commands, questions, alert settings and opened alerts are passed on; front is remembered', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  const before = env.changes;
  const sent = [
    { t: 'command', id: 'command-1', expires: 2_000_000, do: { a: 'tell-bear', text: 'hi' } },
    { t: 'ask', ids: ['command-1'] }, { t: 'alerts', n: 1, kinds: ['decision'], subscription: null }, { t: 'opened', alert: 'alert-0001' }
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

  const downgraded = env.connect(who);
  downgraded.say({ ...authFor(who, downgraded), v: MIN_PHONE_PROTOCOL - 1 });
  assert.deepEqual(downgraded.last(), { t: 'bye', why: 'version' });
  assert.ok(downgraded.link.ended);

  const futureOnly = env.connect(who);
  futureOnly.say({ ...authFor(who, futureOnly), v: PHONE_PROTOCOL + 2, minV: PHONE_PROTOCOL + 1 });
  assert.deepEqual(futureOnly.last(), { t: 'bye', why: 'version' });
  assert.ok(futureOnly.link.ended);

  const compatible = env.connect(who);
  compatible.say({ ...authFor(who, compatible), v: PHONE_PROTOCOL + 1, minV: MIN_PHONE_PROTOCOL });
  assert.equal(compatible.last().t, 'welcome');
  assert.equal(compatible.last().v, PHONE_PROTOCOL);
});

test('a sign-in without a version is told so, however good its proof', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.connect(who);
  const { v: _v, minV: _minV, ...unversioned } = authFor(who, phone);
  phone.say(unversioned);
  assert.deepEqual(phone.link.out.slice(1), [{ t: 'bye', why: 'version' }]);
  assert.ok(phone.link.ended);
  assert.equal(env.sessions.list().length, 0);
  // The version was all that was wrong with it.
  assert.equal(env.signIn(who).last().t, 'welcome');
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
  const phone = env.signIn({ id: 'unknown-device' });
  assert.deepEqual(phone.last(), { t: 'no', why: 'auth' });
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

test('a phone gets the whole office 4 times in 2 seconds, and isn\'t let in again before', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const other = pairDirect(env.store);
  for (let i = 0; i < 4; i++) {
    assert.equal(env.sessions.admit('10.0.0.2', who.id), true);
    assert.equal(env.signIn(who).last().t, 'welcome');
  }
  env.time += 1_999;
  env.sessions.tick();
  assert.equal(env.sessions.admit('10.0.0.2', who.id), false);
  assert.equal(env.sessions.admit('10.0.0.2', other.id), true);
  env.time += 1;
  env.sessions.tick();
  assert.equal(env.sessions.admit('10.0.0.2', who.id), true);
});

test('after 5 failed tries an address waits a minute', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const held = env.connect(who);
  for (let i = 0; i < PHONE_LIMITS.failedTries; i++) {
    assert.equal(env.sessions.admit('10.0.0.2'), true);
    const phone = env.connect(who);
    phone.say(authFor(who, { ...phone, handshakeHash: randomBytes(64) }));
  }
  assert.equal(env.sessions.admit('10.0.0.2'), false);
  held.say(authFor(who, held));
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
  pairDirect(env.store, who);
  assert.deepEqual(old.last(), { t: 'bye', why: 'replaced' });
  assert.ok(old.link.ended);
});

test('ending says why to every phone that signed in', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  const silent = env.connect();
  env.sessions.end('sleep');
  assert.deepEqual(phone.last(), { t: 'bye', why: 'sleep' });
  assert.deepEqual(silent.types(), ['hello']);
  for (const p of [phone, silent]) assert.ok(p.link.ended);
});

// ── How much a phone may say ─────────────────────────────────────────────────

const stop = (i) => ({ t: 'command', id: `stop-${String(i).padStart(4, '0')}`, expires: 2_000_000, do: { a: 'stop', agent: 'pig', start: 'start-1' } });
const ask = { t: 'ask', ids: ['command-1'] };
const flood = (phone, count, m = ask) => { for (let i = 0; i < count; i++) phone.say(m); };

test('a phone gets 30 messages at once and 2 a second after that', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  flood(phone, 30);
  assert.equal(env.messages.length, 30);
  env.time += 1000;
  flood(phone, 2);
  assert.equal(env.messages.length, 32);
  env.sessions.tick();
  assert.equal(phone.link.ended, false);
  phone.say(ask);
  assert.equal(env.messages.length, 32, 'the one too many is dropped');
  assert.equal(phone.link.ended, false, 'and the connection waits for the tick');
  env.sessions.tick();
  assert.deepEqual(phone.last(), { t: 'bye', why: 'quit' });
  assert.ok(phone.link.ended);
});

test('a phone over the limit can still stop somebody, and nothing else, until it is closed', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  flood(phone, 31);
  env.messages.length = 0;
  env.time += 900;
  phone.say(ask);
  phone.say({ t: 'front', visible: true });
  phone.say(stop(1));
  assert.deepEqual(env.messages.map(([, m]) => m), [stop(1)]);
  assert.equal(env.sessions.list()[0].front(), false);
  env.sessions.tick();
  phone.say(stop(2));
  assert.equal(env.messages.length, 1);
});

test('stops have a limit of the same size, and take nothing from the other messages', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  for (let i = 0; i < 30; i++) phone.say(stop(i));
  flood(phone, 30);
  assert.equal(env.messages.length, 60);
  env.sessions.tick();
  assert.equal(phone.link.ended, false);
  phone.say(stop(30));
  assert.equal(env.messages.length, 60);
  env.sessions.tick();
  assert.deepEqual(phone.last(), { t: 'bye', why: 'quit' });
});

test('visibility counts towards the limit too', (t) => {
  const env = room(t);
  const phone = env.signIn(pairDirect(env.store));
  for (let i = 0; i < 31; i++) phone.say({ t: 'front', visible: i % 2 === 0 });
  env.sessions.tick();
  assert.deepEqual(phone.last(), { t: 'bye', why: 'quit' });
});

test('connecting again does not give a phone a new allowance, and another phone has its own', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const other = pairDirect(env.store);
  const first = env.signIn(who);
  flood(first, 30);
  first.conn.closed();
  env.sessions.tick();
  const again = env.signIn(who);
  const second = env.signIn(other, '10.0.0.3');
  again.say(ask);
  second.say(ask);
  assert.deepEqual(env.messages.slice(30).map(([device]) => device), [other.id]);
  env.sessions.tick();
  assert.deepEqual(again.last(), { t: 'bye', why: 'quit' });
  assert.equal(second.link.ended, false);
  // Once it has waited it has all of it back, and no more.
  env.time += 15_000;
  env.sessions.tick();
  env.messages.length = 0;
  const later = env.signIn(who);
  flood(later, 31);
  assert.equal(env.messages.length, 30);
});

test('a start and three quick reconnects stay far under the limit', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  // All that a phone says of itself each time it connects: src/shared/phoneClient/connection.ts, commands.ts and alerts.ts.
  const start = [
    { t: 'front', visible: true }, { t: 'opened', alert: 'alert-0001' }, { t: 'ask', ids: ['command-1'] },
    { t: 'alerts', n: 1, kinds: ['decision'], subscription: null }
  ];
  let phone;
  for (let i = 0; i < 4; i++) {
    phone = env.signIn(who);
    for (const m of start) phone.say(m);
    env.sessions.tick();
    assert.equal(phone.link.ended, false);
  }
  assert.equal(env.messages.length, 12, 'all but `front`');
  // Nearly half is left, though no time passed at all.
  flood(phone, 14);
  env.sessions.tick();
  assert.equal(phone.link.ended, false);
  assert.equal(env.messages.length, 26);
});

// ── Alert settings that change nothing ───────────────────────────────────────

const place = (endpoint = 'https://web.push.apple.com/one') => ({ endpoint, expirationTime: null, keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) } });

test('alert settings that would change nothing are not passed on', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  const say = (kinds, subscription) => {
    env.messages.length = 0;
    phone.say({ t: 'alerts', n: 1, kinds, subscription });
    return env.messages.length;
  };
  assert.equal(say([], null), 0, 'none, as before');
  env.store.setAlerts(who.id, { kinds: ['decision', 'delivery'], subscription: place(), stopped: false });
  assert.equal(say(['decision', 'delivery'], place()), 0);
  assert.equal(say(['delivery', 'decision', 'delivery'], place()), 0, 'the same kinds in another order');
  assert.equal(say(['decision'], place()), 1, 'other kinds');
  assert.equal(say(['decision', 'delivery'], place('https://web.push.apple.com/two')), 1, 'another address');
  assert.equal(say(['decision', 'delivery'], { ...place(), keys: { ...place().keys, auth: 'C'.repeat(22) } }), 1, 'other keys');
  assert.equal(say(['decision', 'delivery'], null), 1, 'no address');
  env.store.setAlerts(who.id, { kinds: ['decision'], subscription: place(), stopped: true });
  assert.equal(say(['decision'], place()), 1, 'the same address starts stopped alerts again');
  env.store.setAlerts(who.id, { kinds: ['decision'], subscription: null, stopped: true });
  assert.equal(say(['decision'], null), 0, 'still stopped');
  // A refused address is stored as none, so the phone still hears that nothing is on.
  env.store.setAlerts(who.id, { kinds: [], subscription: null, stopped: false });
  assert.equal(say([], place('https://refused.example/one')), 1);
});

test('every answer repeats the number of the last alert settings, also when they change nothing or are not stored', (t) => {
  const env = room(t);
  const who = pairDirect(env.store);
  const phone = env.signIn(who);
  let store = true;
  env.sessions.onMessage((s, m) => { if (store) env.store.setAlerts(s.device, { kinds: m.kinds, subscription: null, stopped: false }); });
  const say = (n, ...kinds) => phone.say({ t: 'alerts', n, kinds, subscription: null });
  const answers = () => phone.link.out.filter((m) => m.t === 'alerts').map((m) => [m.alerts.n, m.alerts.kinds]);
  assert.equal(phone.last().alerts.n, 0, 'nothing heard yet');
  say(1);
  assert.deepEqual(answers(), [[1, []]], 'nothing changed, and it is said');
  say(2);
  say(3, 'failure');
  say(4, 'failure');
  assert.equal(answers().length, 1, 'one answer a second');
  env.sessions.tick();
  assert.deepEqual(answers().slice(1), [[4, ['failure']]]);
  say(5, 'decision');
  env.store.permit(who.id, ['command']);
  assert.deepEqual([phone.last().t, phone.last().alerts.n, phone.last().alerts.kinds], ['welcome', 5, ['decision']]);
  store = false;
  env.time += 1_000;
  say(6, 'delivery');
  env.sessions.tick();
  assert.deepEqual(answers().slice(2), [[6, ['decision']]]);
  assert.equal(env.signIn(who).last().alerts.n, 0, 'a new connection begins again');
});
