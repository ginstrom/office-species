'use strict';
// The opening on each handshake message, at both ends of a phone's connection, and a relay that changes one.
// There is no relay here: each end gets a socket made up in phone-parts.cjs, and the test speaks as the other end.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { HELLO, PAIRED, START, desktop, phone, renamed } = require('./phone-parts.cjs');

const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { versionsRepeated } = loadTs('src/shared/phone/channel.ts');

/** What both ends state: 'O', 'S', use, min, max. */
const OPENING = [0x4f, 0x53, 2, 2, 2];
const stating = (...versions) => (bytes) => Uint8Array.from([0x4f, 0x53, ...versions, ...bytes.slice(OPENING.length)]);

/** What a relay can make of a handshake message. */
const CHANGED = {
  'a lower min': stating(2, 1, 2),
  'a higher min': stating(2, 3, 2),
  'a higher max': stating(2, 2, 3),
  'a lower max': stating(2, 2, 1),
  'a wider range': stating(2, 1, 255),
  'a version of 0': stating(2, 0, 2),
  'no opening': (bytes) => bytes.slice(OPENING.length),
  'half an opening': (bytes) => bytes.slice(3),
  'the first half of an opening, alone': (bytes) => bytes.slice(0, 3),
  'the opening alone': (bytes) => bytes.slice(0, OPENING.length),
  'nothing at all': () => new Uint8Array(0)
};
const UNSUPPORTED = {
  'a use that is too old': stating(1, 1, 1),
  'a use that is too new': stating(3, 3, 3),
  'only another use': stating(3, 2, 2),
  'an opening alone with a newer use': (bytes) => stating(3, 3, 3)(bytes).slice(0, OPENING.length)
};
const FORGED = { ...CHANGED, ...UNSUPPORTED };

const shown = (frames) => frames.map((f) => [f.kind, ...(f.payload ? [[...f.payload]] : [])]);

// ── 1. What is stated ────────────────────────────────────────────────────────

test('the phone states its versions in front of both handshakes, and the one it speaks is its pairing record\'s', async (t) => {
  const old = await phone(t);
  const session = await old.connected();
  assert.deepEqual([...session.socket.sent[0].slice(0, 5)], OPENING, 'a record without a version is one of version 2');
  const pairing = await old.pair();
  assert.deepEqual([...pairing.socket.sent[0].slice(0, 5)], OPENING);

  const other = await phone(t, { protocolVersion: 1 });
  const { socket } = await other.answer();
  assert.deepEqual([...socket.sent[0].slice(0, 5)], [0x4f, 0x53, 1, 2, 2]);
});

test('the desktop states its versions in front of both handshakes', async (t) => {
  const d = await desktop(t);
  const pairing = await d.pairs();
  const [answer] = pairing.frames();
  assert.deepEqual([...answer.payload.slice(0, 5)], OPENING);
  pairing.hs.readMessage(answer.payload);
  const a = d.phone('Phone A');
  a.connect();
  const handshakes = d.sent.filter((f) => f.channelId !== 'pair' && f.kind === 'data');
  assert.deepEqual([...handshakes[0].payload.slice(0, 5)], OPENING);
});

test('only a payload with the same min and max repeats an opening', () => {
  const repeated = (text) => versionsRepeated(new TextEncoder().encode(text), { use: 2, min: 2, max: 3 });
  assert.equal(repeated('{"min":2,"max":3}'), true);
  for (const text of ['', 'null', '[]', '{}', 'no JSON', '{"min":2}', '{"max":3}', '{"min":1,"max":3}', '{"min":2,"max":2}', '{"min":"2","max":"3"}']) {
    assert.equal(repeated(text), false, text);
  }
});

test('pairing saves the version from the QR code', async (t) => {
  const p = await phone(t, { paired: false });
  const desk = await p.pair();
  await desk.say(PAIRED);
  assert.equal(p.storage.pairing().protocolVersion, 2);
});

// ── 2. The phone's message, changed on its way to the desktop ────────────────

for (const [what, forge] of Object.entries(FORGED)) {
  const answer = what in UNSUPPORTED ? [['data', OPENING], ['close']] : [['close']];

  test(`session, the phone's message with ${what}: the desktop closes, and the next connection works`, async (t) => {
    const d = await desktop(t);
    const a = d.phone('Phone A');
    const before = structuredClone(d.store.list());
    assert.deepEqual(shown(a.connect({ forge }).frames()), answer);
    assert.deepEqual(d.store.list(), before);
    assert.deepEqual(d.heard, []);
    a.connect();
  });

  test(`pairing, the phone's message with ${what}: the desktop closes and lets nobody in, and the next pairing works`, async (t) => {
    const d = await desktop(t);
    const bad = await d.pairs({ forge });
    assert.deepEqual(shown(bad.frames()), answer);
    assert.equal(d.store.waiting(), null);
    assert.deepEqual(d.store.list(), []);
    // An opening alone proves nothing, so the QR code on the screen still works after one that was refused for its version.
    const next = await d.pairs(what in UNSUPPORTED ? { url: bad.url } : {});
    next.hs.readMessage(next.frames()[0].payload);
    assert.ok(d.store.waiting());
  });
}

// ── 3. The desktop's message, changed on its way to the phone ────────────────

for (const [what, forge] of Object.entries(FORGED)) {
  test(`session, the desktop's message with ${what}: the phone ends it, keeps its pairing, and the next connection works`, async (t) => {
    const p = await phone(t);
    const before = structuredClone(p.storage.pairing());
    const bad = await p.answer(forge);
    assert.equal(bad.socket.closed, true);
    await bad.say(HELLO);
    assert.equal(bad.socket.sent.length, 1, 'the phone says nothing more');
    assert.notEqual(p.view().link, 'connected');
    assert.deepEqual(p.storage.pairing(), before);
    if (p.sockets.at(-1) === bad.socket) await p.clock.advance(p.view().update ? PHONE_LIMITS.relayBackoffMaxMs : PHONE_LIMITS.relayFirstWaitMaxMs);
    await p.connected();
    assert.deepEqual(p.storage.pairing(), before);
  });

  test(`pairing, the desktop's message with ${what}: the phone ends it, keeps the pairing it has, and the next one works`, async (t) => {
    const p = await phone(t);
    await p.connected();
    const before = structuredClone(p.storage.pairing());
    const bad = await p.pair(forge);
    assert.equal(bad.socket.closed, true);
    assert.equal(p.view().pairing.step, 'failed');
    await bad.say(PAIRED);
    assert.deepEqual(p.storage.pairing(), before);
    const desk = await p.pair();
    await desk.say(PAIRED);
    assert.equal(p.storage.pairing().deviceId, 'device-2');
  });
}

// ── 4. Which end is too old ──────────────────────────────────────────────────

const MINUTE = PHONE_LIMITS.relayBackoffMaxMs;
const alone = (...versions) => () => Uint8Array.from([0x4f, 0x53, ...versions]);
const between = (v, minV) => ({ ...HELLO, v, minV });
const { v: PHONE } = HELLO;

/** What a phone in session hears from a desktop it has no version in common with, or that says so. */
const TOLD = {
  'an opening alone with a higher lowest version': [alone(4, 3, 4), [], 'app'],
  'an opening alone with a lower highest version': [alone(1, 1, 1), [], 'computer'],
  'an encrypted hello with a higher lowest version, and bye: version': [undefined, [between(PHONE + 2, PHONE + 1), { t: 'bye', why: 'version' }], 'app'],
  'an encrypted hello with a lower highest version, and bye: version': [undefined, [between(PHONE - 1, PHONE - 1), { t: 'bye', why: 'version' }], 'computer'],
  'an opening alone with the same versions': [alone(2, 2, 2), [], null],
  'an opening alone with its lowest version above its highest': [alone(3, 255, 1), [], null],
  'bye: version alone': [undefined, [{ t: 'bye', why: 'version' }], null],
  'bye: version from a desktop that stated the same versions': [undefined, [HELLO, { t: 'bye', why: 'version' }], null]
};

for (const [what, [forge, messages, update]] of Object.entries(TOLD)) {
  test(`session, ${what}: the phone shows ${update ?? 'no claim'}, keeps its pairing and tries again`, async (t) => {
    const p = await phone(t);
    const first = await p.connected();
    await first.say(renamed(1, 'Seen before'));
    assert.equal(p.view().update, null);
    const before = structuredClone(p.storage.pairing());
    first.socket.onclose({ code: 1006 });
    await p.clock.advance(0);
    await p.clock.advance(PHONE_LIMITS.relayFirstWaitMaxMs);
    const desk = await p.answer(forge);
    for (const m of messages) await desk.say(m);
    desk.socket.onclose({ code: 1000 });
    await p.clock.advance(0);

    const { link, can, snapshot, device, pairing } = p.view();
    assert.deepEqual(
      { update: p.view().update, link, can, device, pairing, office: snapshot.office.name },
      { update, link: 'desktop-unavailable', can: [], device: 'device-1', pairing: null, office: 'Seen before' }
    );
    assert.equal(desk.socket.closed, true);
    assert.deepEqual(p.storage.pairing(), before);

    // An opening that claims nothing is a lost connection like any other. The rest is tried once a minute.
    const wait = update || messages.length ? MINUTE : PHONE_LIMITS.relayFirstWaitMaxMs;
    const tries = p.sockets.length;
    if (wait === MINUTE) {
      await p.clock.advance(MINUTE - 1);
      assert.equal(p.sockets.length, tries, 'not before a minute is over');
      await p.clock.advance(1);
    } else {
      await p.clock.advance(wait);
    }
    assert.equal(p.sockets.length, tries + 1);
    assert.equal(p.view().update, update, 'it stays until a connection works');
    await p.connected();
    assert.equal(p.view().update, null);
    assert.deepEqual(p.storage.pairing(), before);
  });
}

for (const [what, versions, update] of [
  ['a higher lowest version', [3, 3, 3], 'app'], ['a lower highest version', [1, 1, 1], 'computer'], ['the same versions', [2, 2, 2], null]
]) {
  test(`pairing, an opening alone with ${what}: the phone shows ${update ?? 'no claim'}, and the next pairing clears it`, async (t) => {
    const p = await phone(t, { paired: false });
    await p.pair(alone(...versions));
    assert.deepEqual([p.view().pairing, p.view().update], [{ step: 'failed', why: 'code' }, update]);
    assert.equal(p.storage.pairing(), null);
    const desk = await p.pair();
    assert.equal(p.view().update, null);
    await desk.say(PAIRED);
    assert.equal(p.storage.pairing().deviceId, 'device-2');
  });
}

test('what one computer\'s opening said isn\'t said of the computer the phone goes back to', async (t) => {
  const p = await phone(t);
  await p.connected();
  await p.pair(alone(1, 1, 1));
  assert.equal(p.view().update, 'computer');
  p.connection.cancelPairing();
  assert.equal(p.view().update, null);
  await p.connected();
});

test('a forged opening every minute never ends the retries', async (t) => {
  const p = await phone(t);
  const before = structuredClone(p.storage.pairing());
  for (let i = 0; i < 5; i++) {
    await p.answer(alone(3, 3, 3));
    assert.equal(p.view().update, 'app');
    await p.clock.advance(MINUTE);
  }
  await p.connected();
  assert.deepEqual(p.storage.pairing(), before);
});

test('a phone that was told a version is too old still follows its screen and network, and can give up a pairing', async (t) => {
  const p = await phone(t);
  const told = async () => {
    await p.answer(alone(3, 3, 3));
    assert.equal(p.view().update, 'app');
    return p.sockets.length;
  };

  let tries = await told();
  p.connection.front(false);
  p.connection.front(true);
  await p.clock.advance(0);
  assert.equal(p.sockets.length, tries + 1, 'front');

  tries = await told();
  p.connection.online();
  await p.clock.advance(0);
  assert.equal(p.sockets.length, tries + 1, 'online');

  await told();
  p.connection.offline();
  assert.equal(p.view().link, 'offline');
  p.connection.online();
  await p.clock.advance(0);

  tries = await told();
  p.connection.cancelPairing();
  await p.clock.advance(0);
  assert.equal(p.sockets.length, tries + 1, 'cancelPairing');
  await p.connected();
});

// ── 5. A phone with the desktop's relay version, but another PHONE_PROTOCOL ──

const speaking = (v, minV = v) => ({ type: 'hello', innerProtocol: v, minInnerProtocol: minV });
const COMMAND = { t: 'command', id: 'command-1', expires: START + 25_000, do: { a: 'tell-bear', text: 'hi' } };
const OTHER_PHONES = { older: PHONE - 1, newer: PHONE + 1 };

for (const [what, v] of Object.entries(OTHER_PHONES)) {
  test(`${what} phone: it hears the desktop's versions, and is refused when it signs in`, async (t) => {
    const d = await desktop(t);
    const a = d.phone('Phone A');
    const before = structuredClone(d.store.list());
    const c = a.connect({ signIn: false, first: speaking(v) });
    assert.deepEqual([c.hello.t, c.hello.v, c.hello.minV], ['hello', HELLO.v, HELLO.minV]);
    assert.deepEqual(c.messages(), [], 'nothing but that before it signs in');

    c.say({ ...c.auth, v, minV: v });
    assert.deepEqual(c.messages(), [{ t: 'bye', why: 'version' }]);
    assert.equal(c.closed(), true);
    c.say({ t: 'front', visible: true });
    c.say(COMMAND);
    assert.deepEqual(c.messages(), []);
    assert.deepEqual([d.heard, d.sessions.list()], [[], []]);
    assert.deepEqual(d.store.list(), before);
    a.connect({ first: speaking(PHONE) });
  });

  test(`${what} phone: without signing in it can do nothing`, async (t) => {
    const d = await desktop(t);
    const a = d.phone('Phone A');
    for (const message of [{ t: 'front', visible: true }, COMMAND, { t: 'opened', alert: 'alert-12345678' }]) {
      const c = a.connect({ signIn: false, first: speaking(v) });
      c.say(message);
      assert.equal(c.closed(), true);
      assert.ok(c.messages().every((m) => m.t === 'bye'));
      assert.deepEqual(d.heard, []);
    }
  });
}

test('a first message whose versions make no sense still ends the connection', async (t) => {
  const d = await desktop(t);
  const a = d.phone('Phone A');
  for (const first of [speaking(PHONE, PHONE + 1), speaking('6'), speaking(PHONE, '6'), speaking(0), speaking(5.5)]) {
    const c = d.sent.length;
    assert.throws(() => a.connect({ first }));
    assert.deepEqual(d.sent.slice(c).map((f) => f.kind), ['close']);
  }
  assert.equal(d.client.oldPhoneTried(), false);
  a.connect({ first: speaking(PHONE) });
});

// ── 6. The desktop remembers that an old phone tried ─────────────────────────

const TRIED = {
  'an opening with a lower highest version': [{ forge: stating(1, 1, 1) }, true],
  'an opening with a higher lowest version': [{ forge: stating(3, 3, 3) }, false],
  'an opening with another use, but the same versions': [{ forge: stating(3, 2, 2) }, false],
  'an opening with its lowest version above its highest': [{ forge: stating(1, 2, 1) }, false]
};

for (const [what, [how, old]] of Object.entries(TRIED)) {
  for (const where of ['session', 'pairing']) {
    test(`${where}, ${what}: the desktop remembers ${old ? 'an old phone' : 'nothing'}`, async (t) => {
      const d = await desktop(t);
      const a = d.phone('Phone A');
      assert.equal(d.client.oldPhoneTried(), false);
      const told = [];
      d.client.onStatus((status) => told.push(status));
      d.client.onPairing(() => told.push('pairing'));
      const before = structuredClone([d.store.list(), d.store.keys()]);
      if (where === 'session') a.connect(how);
      else await d.pairs(how);
      assert.equal(d.client.oldPhoneTried(), old);
      if (where === 'session') assert.deepEqual([told, [d.store.list(), d.store.keys()]], [[], before], 'nothing else comes of it');
      a.connect();
      assert.equal(d.client.status(), 'connected');
    });
  }
}

test('the desktop remembers an older phone that got as far as the handshake, and not a newer one', async (t) => {
  const d = await desktop(t);
  const a = d.phone('Phone A');
  a.connect({ first: speaking(PHONE) });
  a.connect({ signIn: false, first: speaking(OTHER_PHONES.newer) });
  assert.equal(d.client.oldPhoneTried(), false);
  a.connect({ signIn: false, first: speaking(OTHER_PHONES.older) });
  assert.equal(d.client.oldPhoneTried(), true);
});
