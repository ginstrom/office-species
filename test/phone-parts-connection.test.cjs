'use strict';
// Messages in parts, at both ends of a phone's connection. But for the first two tests there is no relay:
// each end gets a socket made up here, and the test speaks as the other end.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const WebSocket = require('ws');
const loadTs = require('./load-ts.cjs');
const { softwareKeys } = require('./phone-keys.cjs');
/** The secure chip of every phone here: keys go by pairing, so they never meet. */
const HARDWARE = softwareKeys();
const { scan } = require('./phone-pairing.cjs');
const {
  ORIGIN, HELLO, PAIRED, answer, bytesOf, desktop, desktopEnd, fakeClock, large, memoryStorage, opened, padded, phone, renamed, sealed, sessionHandshake, settled, snapshot, until, welcome
} = require('./phone-parts.cjs');
const { createOffice } = require('../tools/phone-fixture/office.cjs');

const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { PART_BYTES } = loadTs('src/shared/phone/channel.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const relayProto = loadTs('src/shared/phone/relayProtocol.ts');

const WHOLE_MS = PHONE_LIMITS.wholeMessageMs;
/** The phone's limit for a handshake, up to the welcome. */
const HANDSHAKE_MS = 15_000;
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
    assert.ok((await d.client.register({ relayOrigin: relay.relayOrigin })).ok);
    await d.client.start();
    await until('the desktop is connected', () => d.client.status() === 'connected');

    const sockets = [];
    const connection = new PhoneConnection({
      keys: HARDWARE,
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
      clock, storage: memoryStorage(), relayOrigin: relay.relayOrigin, kind: 'ios', defaultLang: 'en', random: () => 0.5, isOnline: () => true
    });
    t.after(() => connection.stop());
    const { url } = await d.client.createInvitation('en');
    await connection.start({ invitation: scan(url) });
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
  const both = { routeId: 'route_test_01', channelId: 'channel_test_03' };
  const asPhone = sessionHandshake({
    role: 'phone', ...both, localStatic: phoneKeys, remoteStaticPublicKey: desktopKeys.publicKey
  });
  const asDesktop = sessionHandshake({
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
      await p.clock.advance(90_000);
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

test('a slow message that starts just before the phone asks is heard to its end, and so is the answer behind it', async (t) => {
  const p = await phone(t);
  const desk = await p.connected();
  const parts = sealed(desk.session, padded(renamed(1, 'After a slow message'), THREE_PARTS));
  await p.clock.advance(90_000 - 1_000);
  await desk.arrives(parts[0]);
  await p.clock.advance(1_000);
  const [question, ...more] = desk.messages();
  assert.deepEqual([question.t, more], ['opened', []]);
  const askedAt = p.clock.now();
  // In steps, so that the first wait for the answer runs out.
  await p.clock.advance(10_000);
  await p.clock.advance(WHOLE_MS - 11_001);
  assert.equal(p.view().link, 'connected');
  await desk.arrives(parts[1]);
  await desk.arrives(parts[2]);
  assert.equal(p.view().snapshot.office.name, 'After a slow message');
  assert.notEqual(p.view().lastContact, askedAt, 'the message is no answer');
  await p.clock.advance(5_000);
  await desk.say({ t: 'open', alert: question.alert });
  assert.equal(p.view().lastContact, askedAt);
  assert.equal(p.view().link, 'connected');
  assert.equal(p.sockets.length, 1);
});

test('a pairing slot that is opened and stays silent is closed after 15 seconds, and is free again', async (t) => {
  const d = await desktop(t);
  const { url } = await d.client.createInvitation('en');
  const before = d.sent.length;
  d.arrives({ channelId: 'pair', connection: 1_000, kind: 'open' });
  await d.clock.advance(HANDSHAKE_MS - 1);
  assert.deepEqual(d.sent.slice(before), []);
  await d.clock.advance(1);
  assert.deepEqual(d.sent.slice(before).map(({ channelId, connection, kind }) => [channelId, connection, kind]), [['pair', 1_000, 'close']]);

  const phone = await d.pairs({ url });
  assert.equal(phone.frames()[0].kind, 'data', 'the QR code still works');
});

// ── What a phone can make the desktop send ───────────────────────────────────

/** The relay closes the desktop's connection, and with it every phone's, over this many frames a second. */
const RELAY_FRAMES = 120;

/** An office whose welcome is 1 MB or a little less. */
const fullOffice = () => snapshot('x'.repeat(PHONE_LIMITS.officeMessageBytes - 1_000));

test('30 changes of a phone\'s alerts stay within a few frames, however large the office', async (t) => {
  const d = await desktop(t);
  d.snapshot = fullOffice();
  const a = d.phone('Phone A');
  const c = a.connect();
  // What the app does with them: src/main/phone/index.ts.
  d.sessions.onMessage((s, m) => d.store.setAlerts(s.device, { kinds: m.kinds, subscription: null, stopped: false }));
  const before = c.kinds().length;
  for (let i = 0; i < 30; i++) c.say({ t: 'alerts', n: i + 1, kinds: i % 2 ? [] : ['decision'], subscription: null });
  d.sessions.tick();
  assert.equal(d.heard.length, 30);
  assert.ok(c.kinds().length - before <= 3, `${c.kinds().length - before} frames`);
  assert.deepEqual(c.messages().at(-1), { t: 'alerts', alerts: { key: '', kinds: [], stopped: false, n: 30 } });
  assert.equal(c.closed(), false);
});

test('a phone that connects again and again stays within the relay\'s limit, however large the office', async (t) => {
  const d = await desktop(t);
  d.snapshot = fullOffice();
  const a = d.phone('Phone A');
  const before = d.sent.length;
  let welcomes = 0;
  for (let i = 0; i < PHONE_LIMITS.connectsPerMinute; i++) {
    const from = d.sent.length;
    if (welcomes < 4) {
      a.connect();
      welcomes++;
      // The desktop sends at most 32 frames in this time.
      await d.clock.advance(200);
      continue;
    }
    // Refused before the handshake.
    a.connect({ forge: (bytes) => bytes });
    assert.ok(d.sent.slice(from).every((f) => f.kind === 'close'));
  }
  assert.ok(d.sent.length - before <= RELAY_FRAMES, `${d.sent.length - before} frames`);
  await d.clock.advance(PHONE_LIMITS.codeMs);
  a.connect();
});

test('the phone takes the answer to its alert settings, and keeps the office it shows', async (t) => {
  const p = await phone(t);
  const desk = await p.connected();
  const shown = p.view().snapshot;
  const alerts = { key: 'k', kinds: ['failure'], stopped: false, n: 1 };
  await desk.say({ t: 'alerts', alerts });
  assert.deepEqual(p.view().alerts, alerts);
  assert.equal(p.view().snapshot, shown);
  await desk.say(renamed(1, 'Next'));
  assert.equal(p.view().snapshot.office.name, 'Next', 'it takes no number from the updates');
  assert.equal(p.sockets.length, 1);
});

test('the phone hears each of the outcomes that come in one message', async (t) => {
  const p = await phone(t);
  const desk = await p.connected();
  const heard = [];
  p.connection.onOutcome((m) => heard.push([m.id, m.stage, m.reason]));
  await desk.say({ t: 'outcomes', outcomes: [{ id: 'command-1', stage: 'applied' }, { id: 'command-2', stage: 'refused', reason: 'gone' }] });
  await desk.say({ t: 'outcome', id: 'command-3', stage: 'unknown' });
  assert.deepEqual(heard, [['command-1', 'applied', undefined], ['command-2', 'refused', 'gone'], ['command-3', 'unknown', undefined]]);
  assert.equal(p.sockets.length, 1);
});
