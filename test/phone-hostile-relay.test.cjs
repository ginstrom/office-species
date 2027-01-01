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

// ── What is left of an attack once the relay is honest again ─────────────────

test('the relay opens 2,000 channels nobody has: an honest relay isn\'t flooded with what the desktop owes for them', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  let honest = false;
  let asked = 0;
  w.relay.http = (path, _body, good) => {
    if (!path.includes('/revoke')) return good();
    if (!honest) return new Promise(() => {});
    asked++;
    return good();
  };
  for (let i = 0; i < 2_000; i++) w.relay.toDesktop({ channelId: `invented_${i}`, connection: 1_000 + i, kind: 'open' });
  await settled();
  honest = true;
  // The call that hangs runs out after 15 seconds, and the desktop sends what waits at its own pace.
  for (let ms = 0; ms < 15_000; ms += 200) await w.clock.advance(200);
  for (let i = 0; i < 400; i++) await settled();
  assert.ok(asked <= 40, `${asked} calls`);
  await w.recovers(p);
});

const falseRefusals = [
  ...[401, 403, 404].map((status) => [`answers its ticket with ${status}`, async (w) => {
    w.relay.http = (path, body, good) => (path === '/v1/tickets' && body.role === 'desktop' ? answer({}, status) : good());
    w.relay.desktop.terminate(1006);
    for (let s = 0; s < 10; s++) await w.clock.advance(1000);
  }]),
  ['closes it with 4004', async (w) => { w.relay.desktop.terminate(4004); }]
];
for (const [what, attack] of falseRefusals) {
  test(`the relay refuses the desktop once (it ${what}): the desktop comes back by itself after 5 minutes`, async (t) => {
    const w = await world(t);
    const p = await w.phone();
    await attack(w);
    await settled();
    assert.equal(w.client.status(), 'error');
    assert.deepEqual(w.store.list().map((d) => d.id), [p.id], 'no phone is forgotten');
    w.relay.honest();
    for (let s = 0; s < 300 && w.client.status() !== 'connected'; s++) await w.clock.advance(1000);
    assert.equal(w.client.status(), 'connected');
    await w.recovers(p);
  });
}

// ── An old office for the current one ────────────────────────────────────────

/** How old the view can get while the phone still says "connected": it asks every 90 seconds, and waits 40 at most. */
const OLDEST_MS = 130_000;

test('the relay says again and again that somebody is on channels nobody has: it is told of 20 a minute at most', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const told = [];
  w.relay.http = (path, _body, good) => { if (path.includes('/revoke')) told.push(w.clock.now()); return good(); };
  const from = w.clock.now();
  for (let s = 0; s < 300; s++) {
    for (let i = 0; i < 5; i++) w.relay.toDesktop({ channelId: `invented_${s}_${i}`, connection: 10_000 + s * 5 + i, kind: 'open' });
    await w.clock.advance(1000);
    w.client.tick();
    await settled();
  }
  for (let m = 0; m < 5; m++) {
    const n = told.filter((at) => at >= from + m * MINUTE && at < from + (m + 1) * MINUTE).length;
    assert.ok(n > 0 && n <= 21, `${n} in minute ${m}`);
  }
  assert.ok(told.length <= 101, `${told.length} in all`);
  await w.recovers(p);
});

test('a refusal that is real costs one request every 5 minutes, and nothing is given up for it', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const before = w.store.keys().relay;
  const statuses = [];
  let asked = 0;
  w.relay.http = (path, body, good) => {
    if (path !== '/v1/tickets' || body.role !== 'desktop') return good();
    asked++;
    return answer({}, 404);
  };
  w.relay.desktop.terminate(4004);
  await settled();
  w.client.onStatus((s) => statuses.push(s));
  for (let s = 0; s < 3600; s++) await w.clock.advance(1000);
  assert.equal(asked, 12);
  assert.deepEqual([w.client.status(), statuses], ['error', []], 'what it says doesn\'t come and go');
  assert.deepEqual(w.store.list().map((d) => d.id), [p.id]);
  assert.deepEqual(w.store.keys().relay, before);

  // Off and on again doesn't wait.
  w.relay.honest();
  await w.client.stop();
  await w.client.start();
  await settled();
  assert.equal(w.client.status(), 'connected');
  const running = w.relay.desktop;
  for (let s = 0; s < 301; s++) await w.clock.advance(1000);
  assert.equal(w.relay.desktop, running, 'and the wait from before doesn\'t end the new connection');
  await w.recovers(p);
});

for (const [what, fill] of [['the office is busy', 'x'], ['each update comes in parts', 'x'.repeat(70_000)]]) {
  test(`the relay keeps the updates and lets the oldest through every 50 seconds, and ${what}`, async (t) => {
    const w = await world(t);
    const p = await w.phone();
    const madeAt = [w.clock.now()];
    const hoard = held(w, 'down');
    const perUpdate = fill.length > 1 ? 2 : 1;
    let over = false;
    for (let i = 1; i <= 300 && !over; i++) {
      await w.clock.advance(10_000);
      // The office was as the phone shows it until the next update was made.
      const shown = Number(p.view().snapshot.office.name.split(' ')[1]);
      over = p.view().link !== 'connected';
      if (!over) assert.ok(w.clock.now() - (madeAt[shown + 1] ?? w.clock.now()) <= OLDEST_MS, `update ${i}, and the view is of ${shown}`);
      madeAt.push(w.clock.now());
      await w.update(`Office ${i} ${fill}`);
      if (i % 5 === 0) for (const frame of hoard.splice(0, perUpdate)) w.relay.toPhone(frame);
      await settled();
    }
    assert.ok(over, 'the phone noticed');
    assert.ok(w.clock.now() - p.view().lastContact <= OLDEST_MS + 10_000);
    assert.notEqual(p.view().link, 'connected');
    assert.ok(p.view().lastContact <= madeAt[1], 'and says when it last knew: no update was let through as news');
    await w.recovers(p);
  });
}

test('only the answer to its latest question shows the phone that the desktop is there', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const from = p.view().lastContact;
  const late = held(w, 'down');
  await w.clock.advance(90_000);
  assert.equal(late.length, 1);
  await w.clock.advance(9_000);
  w.relay.toPhone(late.shift());
  await settled();
  assert.equal(p.view().lastContact, from + 90_000, 'it was there when it was asked, and nothing says it still is');
  // The next question is 90 seconds after the last, and not after its answer.
  await w.clock.advance(81_000);
  assert.equal(late.length, 1);
  await w.clock.advance(10_000);
  assert.deepEqual(p.shows(), ['desktop-unavailable', 'Office 0']);
  assert.equal(p.view().lastContact, from + 90_000);
  await w.recovers(p);
});

test('a phone that stays open all day asks all day, and uses less than two thirds of its 3,500 frames', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const line = w.relay.line(p);
  const before = w.relay.frames.length;
  for (let i = 1; i <= 200; i++) {
    // In steps, or the phone would ask only once in each.
    for (let s = 0; s < 24 * 60 * 60 / 200; s += 24) await w.clock.advance(24_000);
    await w.update(`Office ${i}`);
  }
  const used = w.relay.frames.slice(before).filter((f) => isData(f) && f.channelId === line.channelId).length;
  assert.deepEqual(p.shows(), ['connected', 'Office 200']);
  assert.ok(used > 1_900 && used <= 3_500 * 2 / 3, `${used} frames`);
});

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

const CODES = [1000, 1001, 1006, 1008, 1011, 1013, 4000, 4001, 4003, 4004, 4999, undefined];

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
      const link = { 4001: 'replaced', 4003: 'refused', 4004: 'refused' }[code] ?? 'desktop-unavailable';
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
    // "Your installation was reset" may be a lie: the desktop says so, and tries again after 5 minutes. Only service is lost.
    if (code === 4004) assert.equal(w.client.status(), 'error');
    for (let s = 0; s < (code === 4004 ? 300 : 60) && w.client.status() !== 'connected'; s++) await w.clock.advance(1000);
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

// ── "Replaced" ───────────────────────────────────────────────────────────────

/** The seconds until `check` is true, or null after `limit`. */
async function secondsUntil(w, check, limit = 180) {
  for (let s = 0; s <= limit; s++) {
    if (check()) return s;
    await w.clock.advance(1000);
  }
  return null;
}

for (const after of [true, false]) {
  test(`4001 on the relay's word alone, ${after ? 'after' : 'before'} the handshake: the phone tries again after 60 seconds, and connects`, async (t) => {
    const w = await world(t);
    const p = await w.phone();
    if (!after) {
      w.relay.up = (frame) => {
        if (isData(frame)) queueMicrotask(() => w.relay.hangUp(w.relay.line(p), 4001));
        return [];
      };
      w.relay.hangUp(w.relay.line(p), 1006);
      assert.notEqual(await secondsUntil(w, () => p.view().link === 'replaced'), null);
      w.relay.honest();
    } else {
      w.relay.hangUp(w.relay.line(p), 4001);
      await settled();
    }
    assert.deepEqual(p.shows(), ['replaced', 'Office 0']);
    const opened = w.relay.lines.length;
    // Neither the network nor another 4001 makes it sooner.
    p.connection.offline();
    p.connection.online();
    await w.clock.advance(59_000);
    assert.deepEqual([p.view().link, w.relay.lines.length], ['replaced', opened]);
    await w.clock.advance(1000);
    assert.deepEqual([p.view().link, w.relay.lines.length], ['connected', opened + 1]);
    await w.recovers(p);
  });
}

test('after the desktop\'s encrypted "bye: replaced" the phone doesn\'t try again until its person does', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  w.sessions.list()[0].send({ t: 'bye', why: 'replaced' });
  await settled();
  const opened = w.relay.lines.length;
  p.connection.offline();
  p.connection.online();
  for (let s = 0; s < 600; s++) await w.clock.advance(1000);
  assert.deepEqual([p.view().link, w.relay.lines.length], ['replaced', opened]);
  p.connection.front(true);
  await settled();
  await w.recovers(p);
});

test('two apps with one pairing take turns, once a minute and no faster', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const opened = w.relay.lines.length;
  const twin = await w.app({ record: p.record(), hardware: p.hardware });
  assert.deepEqual([p.view().link, twin.view().link], ['replaced', 'connected']);
  for (let s = 0; s < 600; s++) await w.clock.advance(1000);
  assert.equal(w.relay.lines.length - opened, 11, 'one to begin with, and then one a minute');
  assert.deepEqual([p.view().link, twin.view().link].sort(), ['connected', 'replaced']);
  twin.connection.stop();
  await w.recovers(p);
});

// ── It pretends to be one end ────────────────────────────────────────────────

const desktopKey = (w) => new Uint8Array(Buffer.from(w.store.keys().relay.desktopPublicKey, 'base64url'));
const ROUTE = { routeId: 'route_test_01' };

test('the relay pretends to be the desktop toward a phone that is paired', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const { channelId, devicePublicKey, deviceSecretKey, pairingId } = p.record();
  const bytes = (x) => new Uint8Array(Buffer.from(x, 'base64url'));
  const own = noise.generateStaticKeyPair();
  const recorded = w.relay.sent('down').filter(isData);
  // It has both public keys, which it shouldn't even have, and then the phone's stolen session key as well.
  const guesses = [own, { publicKey: desktopKey(w), secretKey: own.secretKey }, { publicKey: desktopKey(w), secretKey: bytes(deviceSecretKey) }];
  const answers = [
    ...guesses.map((localStatic) => (first) => {
      const hs = sessionHandshake({ role: 'desktop', ...ROUTE, channelId, localStatic, remoteStaticPublicKey: bytes(devicePublicKey) });
      assert.throws(() => hs.readMessage(first), 'it can\'t read the phone\'s first message');
      // A well-made answer to a phone of its own, with its own key.
      const phone = sessionHandshake({ role: 'phone', ...ROUTE, channelId, localStatic: own, remoteStaticPublicKey: own.publicKey });
      const mine = sessionHandshake({ role: 'desktop', ...ROUTE, channelId, localStatic: own, remoteStaticPublicKey: own.publicKey });
      mine.readMessage(phone.writeMessage());
      return [mine.writeMessage()];
    }),
    () => ['{"t":"bye","why":"removed"}', '{"t":"no","why":"auth"}'].map((x) => Buffer.from(x)),
    () => [writeOpening({ use: 2, min: 2, max: 2 })],
    () => recorded.map((f) => f.payload),
    () => recorded.map((f) => f.payload).reverse()
  ];
  for (const [i, give] of answers.entries()) {
    w.relay.up = (frame) => {
      if (isData(frame)) queueMicrotask(() => give(frame.payload).forEach((payload) => w.relay.toPhone(changed(frame, payload))));
      return [];
    };
    w.relay.hangUp(w.relay.line(p), 1006);
    for (let s = 0; s < 5; s++) await w.clock.advance(1000);
    assert.deepEqual([p.view().link, p.record().pairingId, w.inSession()], ['desktop-unavailable', pairingId, []], `answer ${i}`);
    await w.recovers(p);
  }
});

test('the relay pretends to be the desktop toward a phone that scans its code', async (t) => {
  const w = await world(t);
  const p = await w.app();
  const own = noise.generateStaticKeyPair();
  for (const localStatic of [own, { publicKey: desktopKey(w), secretKey: own.secretKey }]) {
    w.relay.up = (frame) => {
      if (isData(frame)) {
        queueMicrotask(() => {
          const make = () => pairingHandshake({ role: 'desktop', ...ROUTE, localStatic: own, pairingSecret });
          const pairingSecret = noise.generatePairingSecret();
          assert.throws(() => pairingHandshake({ role: 'desktop', ...ROUTE, localStatic, pairingSecret }).readMessage(frame.payload));
          const mine = make();
          mine.readMessage(pairingHandshake({
            role: 'phone', ...ROUTE, localStatic: own, remoteStaticPublicKey: own.publicKey, pairingSecret
          }).writeMessage());
          w.relay.toPhone(changed(frame, mine.writeMessage()));
        });
      }
      return [];
    };
    assert.deepEqual(await w.scans(p), { ...FAILED, why: 'code' });
    assert.deepEqual([p.record(), w.store.waiting(), w.store.list()], [null, null, []]);
  }
  w.relay.honest();
  await w.pairs(p);
  await w.recovers(p);
});

test('the relay pretends to be a phone toward the desktop, with its own keys and with a code that is over', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const { channelId } = p.record();
  const own = noise.generateStaticKeyPair();
  const remoteStaticPublicKey = desktopKey(w);
  let connection = 1000;
  const says = async (channel, payload) => {
    const line = { channelId: channel, connection: ++connection };
    const from = w.relay.frames.length;
    w.relay.toDesktop({ ...line, kind: 'open' });
    w.relay.toDesktop({ ...line, kind: 'data', payload });
    await settled();
    return w.relay.frames.slice(from).filter((f) => f.connection === line.connection).map((f) => f.kind);
  };
  const session = (channel) => sessionHandshake({ role: 'phone', ...ROUTE, channelId: channel, localStatic: own, remoteStaticPublicKey });
  for (const channel of [channelId, 'channel_forged_01']) {
    const kinds = await says(channel, session(channel).writeMessage());
    assert.ok(kinds.length && kinds.every((x) => x === 'close'), 'the desktop answers nothing');
    assert.deepEqual(w.inSession(), []);
  }
  // A photograph of the code that was used, and a secret it made up, while a new code is on the screen.
  for (const pairingSecret of [scan(p.qr).pairingSecret, noise.generatePairingSecret()]) {
    await w.client.createInvitation('en');
    const kinds = await says('pair', pairingHandshake({ role: 'phone', ...ROUTE, localStatic: own, remoteStaticPublicKey, pairingSecret })
      .writeMessage(Buffer.from('{"type":"pair-hello","platform":"ios"}')));
    assert.ok(kinds.length && kinds.every((x) => x === 'close'), 'the desktop answers nothing');
    assert.equal(w.store.waiting(), null);
  }
  assert.deepEqual(w.store.list().map((d) => d.id), [p.id]);
  w.relay.hangUp(w.relay.line(p), 1006);
  await w.recovers(p);
  await w.recovers(p, await w.phone('Q'));
});

// ── A stolen copy of the phone's record ──────────────────────────────────────

/** An app with everything the phone has saved, on a phone with a chip of its own. */
async function thiefOf(w, p) {
  const hardware = softwareKeys();
  hardware.make(p.record().pairingId);
  const from = w.relay.lines.length;
  const thief = await w.app({ record: p.record(), hardware });
  /** What the desktop sent it on all its connections. */
  thief.got = () => w.relay.lines.slice(from).filter((x) => thief.sockets.includes(x.socket)).map((x) => w.relay.sent('down', x).map((f) => f.kind));
  /** One more try, at once. */
  thief.tries = async () => { thief.connection.online(); await settled(); };
  return thief;
}

test('a stolen record without the phone\'s chip: it sees nothing and is never in', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const thief = await thiefOf(w, p);
  assert.deepEqual(thief.got(), [['data', 'data', 'data', 'close']], 'the handshake, the `hello` and "no"');
  assert.deepEqual(thief.shows(), ['desktop-unavailable', null]);
  assert.deepEqual([w.inSession(), w.heard], [[], []]);
  // The real phone was pushed off by the newer connection.
  assert.deepEqual(p.shows(), ['replaced', 'Office 0']);
  thief.connection.stop();
  await w.recovers(p);

  // One whose chip refuses says nothing at all.
  const silent = await w.app({ record: p.record(), hardware: softwareKeys() });
  assert.deepEqual([silent.view().snapshot, w.inSession()], [null, []]);
  silent.connection.stop();
  await w.recovers(p);
});

test('what a stolen record costs the real phone: a minute for one try, longer for five, and nearly all the time if it goes on', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const back = () => secondsUntil(w, () => p.view().link === 'connected', 600);
  const thief = await thiefOf(w, p);
  thief.connection.offline();
  const one = await back();

  // Its fifth failure within a minute of each other closes the channel to everybody for 60 seconds from then.
  for (let i = 0; i < 5; i++) {
    await thief.tries();
    thief.connection.offline();
    if (i < 4) for (let s = 0; s < 14; s++) await w.clock.advance(1000);
  }
  const five = 56 + await back();

  // One try whenever the real phone is in.
  let tries = 0;
  let inside = 0;
  for (let s = 0; s < 600; s++) {
    if (p.view().link === 'connected') {
      inside++;
      tries++;
      await thief.tries();
      thief.connection.offline();
    }
    await w.clock.advance(1000);
  }
  t.diagnostic(`out after one try: ${one} s; after five: ${five} s; in ten minutes ${tries} tries leave it ${inside} s`);
  assert.equal(one, 60);
  assert.ok(five >= 116 && five <= 180, `${five}`);
  assert.deepEqual([tries <= 11, inside <= 11], [true, true]);
  assert.equal(thief.view().snapshot, null);
  thief.connection.stop();
  await w.clock.advance(MINUTE);
  await w.recovers(p);
});

test('removing the phone and pairing it again cures a stolen record, though the relay helps the thief', async (t) => {
  const w = await world(t);
  const p = await w.phone();
  const thief = await thiefOf(w, p);
  w.store.remove(p.id);
  await settled();
  await w.pairs(p, 'Phone again');
  const opened = w.relay.lines.filter((x) => p.sockets.includes(x.socket)).length;
  for (let s = 0; s < 300; s++) {
    await thief.tries();
    await w.clock.advance(1000);
    assert.equal(p.view().link, 'connected');
  }
  assert.equal(w.relay.lines.filter((x) => p.sockets.includes(x.socket)).length, opened, 'the phone never lost its connection');
  assert.ok(thief.got().slice(1).every((kinds) => kinds.every((x) => x === 'close')), 'the thief isn\'t even answered');
  assert.equal(thief.view().snapshot, null);
  assert.deepEqual(w.inSession(), [p.id]);
  await w.recovers(p);
});

// ── Nothing readable ─────────────────────────────────────────────────────────

/** Every form `needle` could have inside something larger. In base64 that depends on where it begins. */
function forms(needle) {
  const bytes = Buffer.from(needle);
  const all = { plain: bytes, hex: bytes.toString('hex'), HEX: bytes.toString('hex').toUpperCase(), utf16: Buffer.from(bytes.toString('utf8'), 'utf16le') };
  for (let at = 0; at < 3; at++) {
    const text = Buffer.concat([Buffer.alloc(at), bytes]).toString('base64');
    const whole = text.slice(Math.ceil((at * 8) / 6), Math.floor(((at + bytes.length) * 8) / 6));
    all[`base64 ${at}`] = whole;
    all[`base64url ${at}`] = whole.replaceAll('+', '-').replaceAll('/', '_');
  }
  if (typeof needle === 'string') {
    const json = JSON.stringify(needle).slice(1, -1);
    all.json = json;
    all['json, escaped'] = json.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    all.url = encodeURIComponent(needle);
  }
  return Object.entries(all);
}

/** Where any of the named secrets is in what the relay has seen: each frame, each connection's frames in a row, and all texts. */
function found(relay, secrets) {
  const rows = new Map();
  for (const f of relay.frames) {
    const key = `${f.way} ${f.connection} ${f.channelId}`;
    rows.set(key, [...(rows.get(key) ?? [Buffer.from(f.channelId)]), Buffer.from(f.payload ?? [])]);
  }
  const places = [...[...rows.values()].map((x) => Buffer.concat(x)), ...relay.texts.map((x) => Buffer.from(x))];
  return Object.entries(secrets).flatMap(([name, needle]) =>
    forms(needle).filter(([, form]) => places.some((place) => place.includes(form))).map(([form]) => `${name}: ${form}`));
}

test('nothing the relay sees says anything of the office, the phones or their keys', async (t) => {
  const words = { office: 'Marzipan "Ateliér" 7', title: 'Repaint the periwinkle lighthouse', person: 'Quillfeather', later: 'Saffron Observatory', device: 'Tangerine handset' };
  const office = { ...snapshot(words.office), jobs: [{
    id: 'job-1', title: words.title, state: 'open', stage: 'working', openedAt: '2026-12-31T12:00:00Z', pieces: [], events: [], by: words.person
  }] };
  const w = await world(t, { office });
  const p = await w.phone(words.device);
  const pairings = [p.record()];
  const invitations = [scan(p.qr)];
  await w.update(words.later);
  await p.say();
  // A reconnection, a phone that is removed, and a pairing again.
  w.relay.hangUp(w.relay.line(p), 1006);
  await w.recovers(p);
  assert.equal(p.view().snapshot.jobs[0].title, words.title, 'the phone has the whole office');
  const [device] = w.store.list();
  w.store.remove(p.id);
  await settled();
  assert.equal(p.view().link, 'removed');
  await w.pairs(p, words.device);
  pairings.push(p.record());
  invitations.push(scan(p.qr));

  const { desktopPublicKey, desktopSecretKey } = w.store.keys().relay;
  const raw = (x) => Buffer.from(x, 'base64url');
  const secrets = {
    ...words,
    'desktop key': raw(desktopPublicKey), 'desktop secret': raw(desktopSecretKey),
    ...Object.fromEntries([device, ...w.store.list()].flatMap((d, i) => [
      [`device ID ${i}`, d.id], [`identity key ${i}`, raw(d.keys.identity)], [`authorization key ${i}`, raw(d.keys.authorize.key)]
    ])),
    ...Object.fromEntries(pairings.flatMap((x, i) => [
      [`pairing ID ${i}`, x.pairingId], [`phone key ${i}`, raw(x.devicePublicKey)], [`phone secret ${i}`, raw(x.deviceSecretKey)]
    ])),
    ...Object.fromEntries(invitations.map((x, i) => [`pairing secret ${i}`, Buffer.from(x.pairingSecret)]))
  };
  assert.ok(w.relay.frames.length > 20 && w.relay.texts.length > 20);
  for (const [name, x] of Object.entries(secrets)) assert.ok(x?.length >= 8, name);
  assert.deepEqual(found(w.relay, secrets), []);

  // The search finds each of them, in each form, in a frame, over two frames and in an address.
  const line = { way: 'down', channelId: 'pair', connection: 5000 };
  for (const [name, needle] of Object.entries(secrets)) {
    for (const [form, bytes] of forms(needle)) {
      const leak = Buffer.concat([Buffer.from('xy'), Buffer.from(bytes), Buffer.from('z')]);
      const hits = [
        { frames: [{ ...line, payload: leak }], texts: [] },
        { frames: [{ ...line, payload: leak.subarray(0, 6) }, { ...line, payload: leak.subarray(6) }], texts: [] },
        ...(form === 'plain' || form === 'utf16' ? [] : [{ frames: [], texts: [`https://relay.example/?q=${leak}`] }])
      ];
      for (const seen of hits) assert.ok(found(seen, { [name]: needle }).includes(`${name}: ${form}`), `${name} as ${form}`);
    }
  }
  // And when the desktop itself says one on purpose, inside something else.
  w.relay.frames.push({ ...line, kind: 'data', payload: Buffer.from(Buffer.from(JSON.stringify({ t: 'welcome', office })).toString('base64')) });
  assert.ok(found(w.relay, words).some((x) => x.startsWith('title: base64')));
  w.relay.frames.pop();
  await w.recovers(p);
});
