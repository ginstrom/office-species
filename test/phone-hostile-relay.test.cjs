'use strict';
// A relay under an attacker's control, between the real desktop client and real phone clients (test/phone-hostile.cjs).
// Each attack says what both ends show afterwards, and then the relay turns honest and both go on.
// One end alone, with the test as the other, is in: phone-openings (every version an opening can state),
// phone-parts-connection (the limits of messages in parts), phone-pairing-keys and phone-connecting-keys (signatures).

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { answer, pairingHandshake, sessionHandshake, settled, snapshot } = require('./phone-parts.cjs');
const { MINUTE, world } = require('./phone-hostile.cjs');
const { scan } = require('./phone-pairing.cjs');
const { softwareKeys } = require('./phone-keys.cjs');
const noise = loadTs('src/shared/phone/noise.ts');
const { writeOpening } = loadTs('src/shared/phone/channel.ts');

const flipped = (bytes, at = bytes.length - 1) => bytes.map((b, i) => (i === at ? b ^ 1 : b));
const changed = (frame, payload) => ({ ...frame, payload });
const isData = (frame) => frame.kind === 'data';
const FAILED = { step: 'failed' };

/** What goes one way is kept back from now on, in the list this returns. */
function held(w, way) {
  const list = [];
  w.relay[way] = (frame) => (isData(frame) ? (list.push(frame), []) : [frame]);
  return list;
}

// ── Frames of a session ──────────────────────────────────────────────────────

// Two things are said, A and then B. `heard` is what gets through of them, and `over` whether the connection ends.
const FRAMES = [
  ['drops the first', ([, b]) => [b], { heard: [], over: true }],
  ['drops both', () => [], { heard: [], over: false }],
  ['delays both', (both) => both, { heard: ['A', 'B'], over: false }],
  ['repeats the first', ([a, b]) => [a, a, b], { heard: ['A'], over: true }],
  ['swaps them', ([a, b]) => [b, a], { heard: [], over: true }],
  ['changes one bit of the first', ([a, b]) => [changed(a, flipped(a.payload)), b], { heard: [], over: true }],
  ['cuts the end off the first', ([a, b]) => [changed(a, a.payload.slice(0, -1)), b], { heard: [], over: true }],
  ['joins them into one', ([a, b]) => [changed(a, Buffer.concat([a.payload, b.payload]))], { heard: [], over: true }],
  ['puts an empty one in front', ([a, b]) => [changed(a, new Uint8Array(0)), a, b], { heard: [], over: true }],
  ['puts a forged "bye: removed" in front', ([a, b]) => [changed(a, Buffer.from('{"t":"bye","why":"removed"}')), a, b], { heard: [], over: true }]
];

for (const [what, attack, { heard, over }] of FRAMES) {
  test(`to the phone, the relay ${what}`, async (t) => {
    const w = await world(t);
    const p = await w.phone();
    const record = p.record();
    const both = held(w, 'down');
    await w.update('A');
    await w.update('B');
    assert.equal(both.length, 2);
    const seen = [];
    p.connection.subscribe(() => { const name = p.view().snapshot?.office.name; if (name !== seen.at(-1)) seen.push(name); });
    for (const frame of attack(both)) w.relay.toPhone(frame);
    await settled();
    assert.deepEqual(seen.filter((x) => x === 'A' || x === 'B'), heard);
    assert.deepEqual(p.shows(), [over ? 'desktop-unavailable' : 'connected', heard.at(-1) ?? 'Office 0']);
    assert.deepEqual(w.inSession(), over ? [] : [p.id]);
    assert.deepEqual(p.record(), record, 'the pairing is as it was');
    // A quiet loss shows when the phone asks whether the desktop is still there, or at the next message.
    if (what === 'drops both') {
      w.relay.honest();
      await w.update('C');
      assert.deepEqual(p.shows(), ['desktop-unavailable', 'Office 0']);
    }
    await w.recovers(p);
  });

  test(`to the desktop, the relay ${what}`, async (t) => {
    const w = await world(t);
    const p = await w.phone();
    const both = held(w, 'up');
    await p.say(['decision']);
    await p.say(['failure']);
    assert.equal(both.length, 2);
    for (const frame of attack(both)) w.relay.toDesktop(frame);
    await settled();
    assert.deepEqual(w.heard.map(([device, m]) => [device, m.kinds[0]]), heard.map((x) => [p.id, { A: 'decision', B: 'failure' }[x]]));
    assert.deepEqual(w.inSession(), over ? [] : [p.id]);
    assert.deepEqual(p.shows(), [over ? 'desktop-unavailable' : 'connected', 'Office 0']);
    assert.deepEqual(w.store.list().map((d) => d.id), [p.id], 'the phone is still paired');
    if (what === 'drops both') {
      w.relay.honest();
      await p.say();
      assert.deepEqual([w.heard, w.inSession()], [[], []]);
    }
    await w.recovers(p);
  });
}

// ── Two phones ───────────────────────────────────────────────────────────────

test('the relay gives each of two phones what is meant for the other, in running sessions', async (t) => {
  const w = await world(t);
  const [p, q] = [await w.phone('P'), await w.phone('Q')];
  const other = (frame) => {
    const line = w.relay.line(w.relay.line(p).connection === frame.connection ? q : p);
    return { ...frame, channelId: line.channelId, connection: line.connection };
  };
  w.relay.down = (frame) => (isData(frame) ? [other(frame)] : [frame]);
  await w.update('A');
  for (const x of [p, q]) assert.deepEqual(x.shows(), ['desktop-unavailable', 'Office 0']);
  assert.deepEqual(w.inSession(), []);
  await w.recovers(p, q);

  w.heard.length = 0;
  w.relay.up = (frame) => (isData(frame) ? [other(frame)] : [frame]);
  await p.say(['decision']);
  assert.deepEqual([w.heard, w.inSession()], [[], [p.id]], 'nothing is heard as Q, whose connection ends');
  assert.deepEqual([p.view().link, q.view().link], ['connected', 'desktop-unavailable']);
  await q.clock.advance(0);
  w.relay.honest();
  await p.say(['decision']);
  assert.deepEqual(w.heard, [], 'P has lost a message, so its next one ends its connection');
  await w.recovers(p, q);
});

test('the relay connects each of two phones as the other', async (t) => {
  const w = await world(t);
  const [p, q] = [await w.phone('P'), await w.phone('Q')];
  const channels = [p.record().channelId, q.record().channelId];
  w.relay.http = (path, body, good) => (path === '/v1/tickets' && body.role === 'phone'
    ? answer({ ticket: w.relay.ticket(channels.find((x) => x !== body.channelId)), expiresAt: w.clock.now() + MINUTE })
    : good());
  for (const x of [p, q]) w.relay.hangUp(w.relay.line(x), 1006);
  for (let s = 0; s < 30; s++) await w.clock.advance(1000);
  for (const x of [p, q]) assert.deepEqual(x.shows(), ['desktop-unavailable', 'Office 0']);
  assert.deepEqual(w.inSession(), []);
  assert.equal(w.store.list().length, 2);
  await w.recovers(p, q);
});

// ── Everything from before, again ────────────────────────────────────────────

/** All frames that went `way` on a connection, as if they belonged to another one. */
const again = (frames, line) => frames.filter(isData).map((f) => ({ ...f, channelId: line.channelId, connection: line.connection }));

test('the relay replays a whole earlier session, to the desktop and to the phone', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  await p.say(['decision']);
  await w.update('A');
  const old = w.relay.line(p);
  const [up, down] = [w.relay.sent('up', old), w.relay.sent('down', old)];
  w.relay.hangUp(old, 1006);
  w.heard.length = 0;

  const line = { channelId: old.channelId, connection: 1000 };
  w.relay.toDesktop({ ...line, kind: 'open' });
  const from = w.relay.frames.length;
  for (const frame of again(up, line)) w.relay.toDesktop(frame);
  await settled();
  assert.deepEqual([w.heard, w.inSession()], [[], []]);
  // The phone's first message may come again: the answer is good for nothing without its key.
  const kinds = w.relay.frames.slice(from).filter((f) => f.connection === 1000).map((f) => f.kind);
  assert.deepEqual([kinds.slice(0, 3), kinds.slice(3).filter((x) => x !== 'close')], [['data', 'data', 'close'], []]);

  // The phone connects, and hears only what the desktop said last time.
  w.relay.up = (frame) => (frame.kind === 'open' ? (queueMicrotask(() => again(down, frame).forEach(w.relay.toPhone)), []) : []);
  for (let s = 0; s < 10; s++) await w.clock.advance(1000);
  assert.ok(w.relay.line(p) !== old, 'the phone tried again');
  assert.deepEqual(p.shows(), ['desktop-unavailable', 'A']);
  await w.recovers(p);
});

test('the relay replays a whole pairing, to the desktop and to the phone', async (t) => {
  const w = await world(t);
  const p = await w.app();
  await w.scans(p);
  const old = w.relay.line(p);
  w.store.confirm(w.store.waiting().request, 'Phone');
  await settled();
  await settled();
  p.id = w.store.list()[0].id;
  const record = p.record();
  const [up, down] = [w.relay.sent('up', old), w.relay.sent('down', old)];
  assert.deepEqual([up.filter(isData).length, down.filter(isData).length], [2, 2], 'the handshake, the keys and the pairing');

  // To the desktop: with no code on its screen, and with a new one.
  for (const invited of [false, true]) {
    if (invited) await w.client.createInvitation('en');
    const line = { channelId: 'pair', connection: 1000 + Number(invited) };
    w.relay.toDesktop({ ...line, kind: 'open' });
    for (const frame of again(up, line)) w.relay.toDesktop(frame);
    await settled();
    assert.equal(w.store.waiting(), null, 'nobody is waiting to be let in');
    assert.deepEqual(w.store.list().map((d) => d.id), [p.id]);
  }

  // To another phone, which has scanned a code of its own.
  const q = await w.app();
  w.relay.up = (frame) => (frame.kind === 'open' ? (queueMicrotask(() => again(down, frame).forEach(w.relay.toPhone)), []) : []);
  assert.deepEqual(await w.scans(q), { ...FAILED, why: 'code' });
  assert.equal(q.record(), null);
  // And to the same phone, pairing again: it goes on with the pairing it has.
  w.relay.honest();
  p.connection.stageInvitation(scan((await w.client.createInvitation('en')).url));
  w.relay.up = (frame) => (frame.channelId !== 'pair' ? [frame]
    : frame.kind === 'open' ? (queueMicrotask(() => again(down, frame).forEach(w.relay.toPhone)), []) : []);
  p.connection.confirmConnect();
  await settled();
  assert.deepEqual(p.view().pairing, { ...FAILED, why: 'code' });
  assert.deepEqual(p.record().pairingId, record.pairingId);
  w.relay.honest();
  await w.pairs(q, 'Q');
  p.connection.cancelPairing();
  await w.recovers(p, q);
});

// ── The frames of a pairing ──────────────────────────────────────────────────

// `n` counts the data frames one way: to the desktop the handshake and the keys, to the phone the handshake and the pairing.
const PAIRING = [
  ['drops', () => []],
  ['repeats', (f) => [f, f]],
  ['changes', (f) => [changed(f, flipped(f.payload))]],
  ['cuts short', (f) => [changed(f, f.payload.slice(0, -1))]],
  ['gives another connection number to', (f) => [{ ...f, connection: f.connection + 500 }]]
];
for (const [way, n, name] of [['up', 1, 'handshake'], ['up', 2, 'keys'], ['down', 1, 'answer'], ['down', 2, 'pairing']]) {
  for (const [what, attack] of PAIRING) {
    // The pairing is the last thing said, and the phone is done with the connection when it has it.
    if (name === 'pairing' && what === 'repeats') continue;
    test(`while pairing, the relay ${what} the ${name}`, async (t) => {
      const w = await world(t);
      const p = await w.app();
      let count = 0;
      w.relay[way] = (frame) => (isData(frame) && ++count === n ? attack(frame) : [frame]);
      await w.scans(p);
      const waiting = w.store.waiting();
      if (name === 'pairing') {
        assert.ok(waiting, 'the person says yes');
        w.store.confirm(waiting.request, 'Phone');
      }
      for (let s = 0; s < 130; s++) await w.clock.advance(1000);
      assert.equal(p.view().pairing.step, 'failed');
      assert.equal(p.record(), null, 'the phone has no pairing');
      assert.deepEqual([w.store.waiting(), w.inSession()], [null, []], 'the desktop waits for nobody');
      // The desktop can't know that its last message was lost: it lists a phone that never comes, as the person allowed.
      assert.equal(w.store.list().length, name === 'pairing' ? 1 : 0);
      w.relay.honest();
      await w.pairs(p);
      await w.recovers(p);
    });
  }
}

// ── A message in parts ───────────────────────────────────────────────────────

for (const [what, cut, link] of [
  ['leaves out the middle', ([a, , ...rest]) => [a, ...rest], 'desktop-unavailable'],
  ['never sends the end', (parts) => parts.slice(0, -1), 'connecting'],
  ['ends the connection in the middle', ([a]) => [a], 'desktop-unavailable']
]) {
  test(`of a message in parts, the relay ${what}`, async (t) => {
    const w = await world(t);
    const p = await w.phone();
    w.relay.hangUp(w.relay.line(p), 1006);
    w.office = { ...w.office, jobs: Array.from({ length: 200 }, (_, i) => ({
      id: `j${i}`, title: 'x'.repeat(900), state: 'open', stage: 'working', openedAt: '2026-12-31T12:00:00Z', pieces: [], events: []
    })) };
    const parts = [];
    let count = 0;
    // After the handshake and the `hello`.
    w.relay.down = (frame) => (isData(frame) && ++count > 2 ? (parts.push(frame), []) : [frame]);
    for (let s = 0; s < 10 && !parts.length; s++) await w.clock.advance(1000);
    assert.ok(parts.length >= 3, `the office is in ${parts.length} parts`);
    for (const frame of cut(parts)) w.relay.toPhone(frame);
    await settled();
    if (what.startsWith('ends')) w.relay.hangUp(w.relay.line(p), 1006);
    await settled();
    assert.deepEqual(p.shows(), [link, 'Office 0'], 'no part of it is shown');
    for (let s = 0; s < 31; s++) await w.clock.advance(1000);
    assert.notEqual(p.view().link, 'connected');
    await w.recovers(p);
    assert.equal(p.view().snapshot.jobs.length, 200);
  });
}

// ── Openings, connection numbers, close codes and answers ────────────────────

test('the relay forges each byte of both openings', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  for (const way of ['up', 'down']) {
    for (let at = 0; at < 5; at++) {
      const record = p.record();
      let count = 0;
      w.relay[way] = (frame) => (isData(frame) && ++count ? [changed(frame, flipped(frame.payload, at))] : [frame]);
      w.relay.hangUp(w.relay.line(p), 1006);
      for (let s = 0; s < 10; s++) await w.clock.advance(1000);
      assert.ok(count > 0);
      assert.deepEqual([p.view().link, w.inSession()], ['desktop-unavailable', []], `${way} ${at}`);
      assert.equal(p.record().protocolVersion, record.protocolVersion);
      assert.equal(p.record().pairingId, record.pairingId);
      await w.recovers(p);
      assert.equal(p.view().update ?? null, null, 'it no longer asks for an update');
    }
  }
});

test('the relay forges connection numbers', async (t) => {
  const w = await world(t);
  const [p, q] = [await w.phone('P'), await w.phone('Q')];
  const [a, b] = [w.relay.line(p), w.relay.line(q)];
  const frames = held(w, 'up');
  await p.say(['decision']);
  // Numbers nobody has, another phone's, and a close of one that is over: nothing is heard, and nobody is cut off.
  for (const connection of [0, a.connection + 500, b.connection]) {
    w.relay.toDesktop({ ...frames[0], connection });
    w.relay.toDesktop({ channelId: a.channelId, connection, kind: 'close' });
  }
  assert.deepEqual([w.heard, w.inSession()], [[], [p.id, q.id]]);
  w.relay.toDesktop(frames[0]);
  assert.deepEqual(w.heard.map(([device]) => device), [p.id], 'under its own number it is heard');
  // The same channel opened again under a used number: the connection is a new one, and the old keys are no good in it.
  w.relay.toDesktop({ channelId: a.channelId, connection: a.connection, kind: 'open' });
  w.relay.toDesktop(frames[0]);
  await settled();
  assert.deepEqual([w.heard.length, w.inSession()], [1, [q.id]]);
  assert.deepEqual([p.view().link, q.view().link], ['desktop-unavailable', 'connected']);
  await w.recovers(p, q);
});

const CODES = [1000, 1001, 1006, 1008, 1011, 1013, 4000, 4003, 4004, 4999, undefined];

test('the relay ends the phone\'s connection with every code, before and after the handshake', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  for (const after of [true, false]) {
    for (const code of CODES) {
      const record = p.record();
      if (!after) {
        // It lets nothing through, and hangs up when the phone has begun.
        w.relay.up = (frame) => {
          if (isData(frame)) queueMicrotask(() => w.relay.hangUp(w.relay.line(p), code));
          return [];
        };
        w.relay.hangUp(w.relay.line(p), 1006);
        for (let s = 0; s < 10; s++) await w.clock.advance(1000);
      } else {
        w.relay.hangUp(w.relay.line(p), code);
        await settled();
      }
      const link = { 4003: 'refused', 4004: 'refused' }[code] ?? 'desktop-unavailable';
      assert.equal(p.view().link, link, `${code}`);
      assert.deepEqual([p.view().can, w.inSession()], [[], []]);
      assert.equal(p.record().pairingId, record.pairingId, 'it is still paired');
      await w.recovers(p);
    }
  }
});

test('the relay ends the desktop\'s connection with every code: no phone is forgotten', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  for (const code of CODES) {
    w.relay.desktop.terminate(code);
    await settled();
    assert.deepEqual([w.inSession(), w.store.list().map((d) => d.id)], [[], [p.id]], `${code}`);
    assert.notEqual(w.client.status(), 'connected');
    for (const line of w.relay.lines) w.relay.hangUp(line, 1006);
    await settled();
    assert.equal(p.view().link, 'desktop-unavailable');
    // "Your installation was reset" stops the desktop until somebody asks it to connect again. Only service is lost.
    if (code === 4004) {
      assert.equal(w.client.status(), 'error');
      w.client.reconnectNow();
    }
    for (let s = 0; s < 60 && w.client.status() !== 'connected'; s++) await w.clock.advance(1000);
    await w.recovers(p);
  }
});

for (const [what, give, link] of [
  ...[401, 403, 404].map((status) => [`${status}`, () => answer({}, status), 'refused']),
  ['429', () => answer({}, 429), 'quota-exceeded'],
  ['500', () => answer({}, 500), 'relay-unavailable'],
  ['no JSON', () => new Response('<html>'), 'relay-unavailable'],
  ['"removed"', () => answer({ t: 'bye', why: 'removed' }), 'relay-unavailable'],
  ['a ticket that is no token', () => answer({ ticket: 'a b, c\r\nd', expiresAt: 9e15 }), 'relay-unavailable'],
  ['a ticket that opens nothing', () => answer({ ticket: 'ticket_forged_01', expiresAt: 9e15 }), 'relay-unavailable'],
  ['another relay\'s address', () => new Response(null, { status: 302, headers: { Location: 'https://example.com/' } }), 'relay-unavailable']
]) {
  test(`the relay answers a phone that asks for a ticket with ${what}`, async (t) => {
    const w = await world(t);
    const p = await w.phone();
    const record = p.record();
    w.relay.http = (path, body, good) => (path === '/v1/tickets' && body.role === 'phone' ? give() : good());
    w.relay.hangUp(w.relay.line(p), 1006);
    for (let s = 0; s < 5; s++) await w.clock.advance(1000);
    assert.deepEqual(p.shows(), [link, 'Office 0']);
    assert.deepEqual([p.record().pairingId, p.record().relayOrigin], [record.pairingId, record.relayOrigin]);
    assert.deepEqual(w.inSession(), []);
    await w.recovers(p);
  });
}

test('the relay keeps a removed phone\'s socket open and tells it nothing', async (t) => {
  const w = await world(t);
  const [p, q] = [await w.phone('P'), await w.phone('Q')];
  const line = w.relay.line(p);
  w.relay.http = (path, _body, good) => (path.endsWith('/revoke') ? answer({}, 500) : good());
  w.relay.down = (frame) => (frame.connection === line.connection ? [] : [frame]);
  w.store.remove(p.id);
  await settled();
  assert.deepEqual([w.inSession(), line.closed], [[q.id], false]);
  await w.update('After');
  await p.say(['decision']);
  assert.deepEqual(w.heard, [], 'the desktop hears nothing of it');
  assert.deepEqual([p.shows(), q.shows()], [['connected', 'Office 0'], ['connected', 'After']], 'it still shows the office as it was');
  const said = w.relay.sent('down', line).length;
  for (let s = 0; s < 120; s++) await w.clock.advance(1000);
  assert.notEqual(p.view().link, 'connected', 'it notices that nobody answers');
  assert.equal(p.view().snapshot.office.name, 'Office 0');
  assert.ok(p.record(), 'nobody has told it that it was removed');
  assert.ok(w.relay.sent('down', line).slice(said).every((f) => f.kind === 'close'), 'the desktop says nothing more to it');
  await w.recovers(q);
  assert.notEqual(p.view().link, 'connected');
  await w.pairs(p, 'P again');
  await w.recovers(p, q);
});
