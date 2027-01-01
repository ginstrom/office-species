'use strict';
// The opening on each handshake message, at both ends of a phone's connection, and a relay that changes one.
// There is no relay here: each end gets a socket made up in phone-parts.cjs, and the test speaks as the other end.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { HELLO, PAIRED, desktop, phone } = require('./phone-parts.cjs');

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
    if (p.sockets.at(-1) === bad.socket) await p.clock.advance(PHONE_LIMITS.relayFirstWaitMaxMs);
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

// ── 4. A desktop that speaks other versions ──────────────────────────────────

test('the phone ends a connection that is answered with an opening alone, and tries again later', async (t) => {
  for (const versions of [[1, 1, 1], [3, 3, 3]]) {
    const p = await phone(t);
    const before = structuredClone(p.storage.pairing());
    const { socket } = await p.answer(() => Uint8Array.from([0x4f, 0x53, ...versions]));
    socket.onclose({ code: 1000 });
    await p.clock.advance(0);
    assert.equal(socket.closed, true);
    assert.equal(p.sockets.length, 1, 'not at once');
    assert.equal(p.view().link, 'desktop-unavailable');
    assert.deepEqual(p.storage.pairing(), before);
    await p.clock.advance(PHONE_LIMITS.relayFirstWaitMaxMs);
    await p.connected();
  }
});
