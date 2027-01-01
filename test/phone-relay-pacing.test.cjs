// What the desktop sends the relay: never too much in a second, and never too much waiting for one phone.
// The test is the phones and the relay, and the clock is its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const http = require('node:http');
const { WebSocket, WebSocketServer } = require('ws');
const loadTs = require('./load-ts.cjs');
const { desktop, renamed } = require('./phone-parts.cjs');

const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');

const MB = 1_000_000;
const WINDOW_MS = 200;
const office = (bytes = MB) => 'x'.repeat(bytes);
const kinds = (c) => c.messages().map((m) => m.t);

/** The desktop with its phones, all connected and about to sign in, and a fresh 200 ms. */
async function phones(t, count = PHONE_LIMITS.phones) {
  const d = await desktop(t);
  const all = Array.from({ length: count }, (_, i) => {
    const phone = d.phone(`Phone ${i}`);
    return Object.assign(phone.connect({ signIn: false }), { id: phone.id, again: () => phone.connect() });
  });
  await d.clock.advance(WINDOW_MS);
  d.sessionOf = (c) => d.sessions.list().find((s) => s.device === c.id);
  return { d, all };
}

/** They sign in, and get a small office. */
async function signedIn(t, count) {
  const { d, all } = await phones(t, count);
  for (const c of all) {
    c.say(c.auth);
    assert.deepEqual(kinds(c), ['welcome']);
  }
  await d.clock.advance(WINDOW_MS);
  return { d, all };
}

async function drain(d) {
  for (let i = 0; i < 20; i++) await d.clock.advance(WINDOW_MS);
}

test('five phones that sign in at once to a 1 MB office all get it, and three changes as large, within the relay\'s 240 frames a second', async (t) => {
  const { d, all } = await phones(t);
  d.snapshot.office.name = office();
  const windows = [];
  let before = d.sent.length;
  const step = async () => {
    windows.push(d.sent.length - before);
    before = d.sent.length;
    await d.clock.advance(WINDOW_MS);
  };

  for (const c of all) c.say(c.auth);
  for (let n = 1; n <= 3; n++) {
    for (let i = 0; i < 3; i++) await step();
    for (const c of all) d.sessionOf(c).send(renamed(n, office()));
  }
  for (let i = 0; i < 12; i++) await step();

  for (const c of all) assert.deepEqual(kinds(c), ['welcome', 'update', 'update', 'update']);
  const sent = windows.reduce((sum, n) => sum + n, 0);
  assert.ok(sent > 240, `only ${sent} frames`);
  assert.ok(Math.max(...windows) <= 32, `in 200 ms: ${windows}`);
  const seconds = windows.map((_, i) => windows.slice(i, i + 6).reduce((sum, n) => sum + n, 0));
  assert.ok(Math.max(...seconds) <= 240, `in a second: ${seconds}`);
});

test('a phone with more than two whole offices waiting is closed alone, and the other four carry on', async (t) => {
  const { d, all: [greedy, ...others] } = await signedIn(t);
  // Two go at once, two wait, and the fifth is too much.
  for (let n = 1; n <= 5; n++) d.sessionOf(greedy).send(renamed(n, office()));
  for (const c of others) d.sessionOf(c).send(renamed(1, office()));
  assert.equal(d.sessions.list().length, 4);
  const sent = d.sent.length;
  await drain(d);

  assert.equal(greedy.closed(), true);
  // What waited for it is not sent any more: four offices of 16 frames, and its close.
  assert.equal(d.sent.length - sent, 4 * 16 + 1);
  for (const c of others) {
    assert.deepEqual(kinds(c), ['update']);
    assert.equal(c.closed(), false);
    d.sessionOf(c).send(renamed(2, 'later'));
    assert.deepEqual(kinds(c), ['update']);
  }
});

test('five phones may each have two whole offices waiting, of the largest size', async (t) => {
  const { d, all } = await signedIn(t);
  const largest = office(PHONE_LIMITS.officeMessageBytes - 100);
  // The socket hasn't sent the first 32 frames yet.
  d.ws.bufferedAmount = 2 * MB;
  for (const c of all) for (let n = 1; n <= 2; n++) d.sessionOf(c).send(renamed(n, largest));
  await drain(d);
  for (const c of all) assert.deepEqual([kinds(c), c.closed()], [['update', 'update'], false]);
});

test('what the socket has not sent yet counts for the phone it is meant for, and only for that one', async (t) => {
  const { d, all: [slow, other] } = await signedIn(t, 2);
  // The network takes nothing: all of it goes to the socket, and stays there.
  d.ws.bufferedAmount = 4 * MB;
  for (let n = 1; n <= 2; n++) d.sessionOf(slow).send(renamed(n, office()));
  await drain(d);
  d.sessionOf(other).send(renamed(1, office()));
  d.sessionOf(slow).send(renamed(3, office()));
  await drain(d);
  assert.deepEqual([slow.closed(), other.closed()], [true, false]);
  assert.deepEqual(kinds(other), ['update']);
});

test('what waits for a phone that went away is not sent', async (t) => {
  const { d, all: [gone, other] } = await signedIn(t, 2);
  d.sessionOf(other).send(renamed(1, office()));
  d.sessionOf(gone).send(renamed(1, office()));
  d.sessionOf(gone).send(renamed(2, office()));
  const { channelId, connection } = d.sent.at(-1);
  const sent = d.sent.length;
  // 32 went at once: all 16 for the other phone, and the first 16 of 32 for this one.
  d.arrives({ channelId, connection, kind: 'close' });
  await drain(d);
  assert.equal(d.sent.length, sent);
  assert.deepEqual(kinds(other), ['update']);
});

test('a phone that is removed while an office waits still gets its bye, before its close and before the relay cuts it off', async (t) => {
  const { d, all: [removed, other] } = await signedIn(t, 2);
  for (const c of [other, removed]) for (let n = 1; n <= 2; n++) d.sessionOf(c).send(renamed(n, office()));
  d.store.remove(removed.id);
  await d.clock.advance(0);
  const revoked = () => d.asked.find((a) => a.path.endsWith('/revoke'));
  assert.equal(revoked(), undefined);
  await drain(d);
  const messages = removed.messages();
  assert.deepEqual(messages.map((m) => m.t), ['update', 'update', 'bye']);
  assert.equal(messages.at(-1).why, 'removed');
  assert.equal(removed.kinds().at(-1), 'close');
  assert.equal(revoked().sent, d.sent.length);
  assert.deepEqual(kinds(other), ['update', 'update']);
});

/** What the relay was asked to revoke, and after how many frames. */
const revokes = (d) => d.asked.filter((a) => a.path.endsWith('/revoke'));

test('the relay hears of a removed phone after that phone\'s own bye and close, also when another phone\'s frames were last and it left', async (t) => {
  const { d, all: [removed, other] } = await signedIn(t, 2);
  for (let n = 1; n <= 4; n++) d.sessionOf(removed).send(renamed(n, office()));
  d.store.remove(removed.id);
  d.sessionOf(other).send(renamed(1, office()));
  await d.clock.advance(0);
  const { channelId } = d.store.get(other.id);
  d.arrives({ channelId, connection: d.sent.find((f) => f.channelId === channelId).connection, kind: 'close' });
  await d.clock.advance(0);
  assert.deepEqual([removed.closed(), revokes(d)], [false, []]);
  await drain(d);
  assert.deepEqual(removed.messages().map((m) => m.why ?? m.t), ['update', 'update', 'update', 'update', 'removed']);
  assert.equal(revokes(d).length, 1);
});

test('what waits for the other phones after a removed phone\'s close doesn\'t hold up its revocation', async (t) => {
  const { d, all: [removed, ...others] } = await signedIn(t, 3);
  for (const c of others) d.sessionOf(c).send(renamed(1, office()));
  d.store.remove(removed.id);
  for (const c of others) for (let n = 2; n <= 3; n++) d.sessionOf(c).send(renamed(n, office()));
  for (let i = 0; i < 2; i++) await d.clock.advance(WINDOW_MS);
  assert.equal(removed.closed(), true);
  const sent = d.sent.length;
  assert.equal(revokes(d).length, 1);
  await drain(d);
  assert.ok(sent < d.sent.length, 'some still waited');
});

test('a removed phone is served no more at once, and revoked when the socket has sent its close, or after 5 s', async (t) => {
  const { d, all: [first, second] } = await signedIn(t, 2);
  for (const [c, sends] of [[first, true], [second, false]]) {
    d.ws.bufferedAmount = MB;
    d.store.remove(c.id);
    assert.equal(d.sessionOf(c), undefined);
    const heard = d.heard.length;
    c.say({ t: 'front', visible: true });
    assert.equal(d.heard.length, heard);
    await d.clock.advance(0);
    assert.equal(c.closed(), true);
    const before = revokes(d).length;
    for (let ms = 0; ms < 4_800; ms += WINDOW_MS) await d.clock.advance(WINDOW_MS);
    assert.equal(revokes(d).length, before, 'the socket still has its bye');
    if (sends) d.ws.bufferedAmount = 0;
    await d.clock.advance(WINDOW_MS);
    assert.equal(revokes(d).length, before + 1);
  }
});

test('what waits when the connection to the relay drops is not sent over the next one', async (t) => {
  const { d, all } = await signedIn(t, 2);
  for (const c of all) for (let n = 1; n <= 2; n++) d.sessionOf(c).send(renamed(n, office()));
  // Its bye waits too, though it has no session any more.
  d.store.remove(all[0].id);
  const sent = d.sent.length;
  d.ws.emit('close', 1006);
  await d.clock.advance(60_000);
  d.ws.emit('open');
  assert.equal(d.client.status(), 'connected');
  await drain(d);
  assert.equal(d.sent.length, sent);
  // Nor does it hold up the next one: the phone that stayed gets its office at once.
  all[1].again();
  assert.ok(d.sent.slice(sent).every((f) => f.channelId === d.sent.at(-1).channelId));
});

for (const why of ['sleep', 'quit']) {
  test(`at ${why}, each phone gets its bye even while offices wait, those with the least waiting first, and nothing comes after`, async (t) => {
    const { d, all: [busy, idle] } = await signedIn(t, 2);
    for (let n = 1; n <= 2; n++) d.sessionOf(busy).send(renamed(n, office()));
    d.sessionOf(busy).send(renamed(3, 'small'));
    const from = d.sent.length;
    await d.client.stop(why);
    assert.deepEqual(busy.messages().map((m) => m.why ?? m.t), ['update', 'update', 'update', why]);
    assert.deepEqual(idle.messages().map((m) => m.why), [why]);
    assert.deepEqual([busy.kinds().at(-1), idle.kinds().at(-1)], ['close', 'close']);
    // The idle phone's bye and close.
    assert.deepEqual(d.sent.slice(from, from + 2).map((f) => f.kind), ['data', 'close']);
    assert.equal(d.clock.running(), 0);
    const sent = d.sent.length;
    await drain(d);
    assert.equal(d.sent.length, sent);
  });
}

/** Stops with each phone told that it is removed. `done` is when the socket was closed, and after how many frames. */
function resets(d) {
  const r = { done: null, over: false };
  d.ws.close = () => { r.done = { at: d.clock.now(), sent: d.sent.length }; };
  d.ws.terminate = () => assert.fail('what the socket still has would be lost');
  r.stopped = d.client.stop('removed').then(() => { r.over = true; });
  return r;
}

test('at a full reset with much waiting, every phone hears that it is removed, within the relay\'s 240 frames a second', async (t) => {
  const { d, all } = await signedIn(t);
  const windows = [];
  let before = d.sent.length;
  const step = async () => {
    await d.clock.advance(WINDOW_MS);
    windows.push(d.sent.length - before);
    before = d.sent.length;
  };
  // 20 MB within a second. Half of it still waits at the end, which is the most that five phones may have: two offices each.
  for (let n = 1; n <= 4; n++) {
    if (n === 4) await step();
    for (const c of all) d.sessionOf(c).send(renamed(n, office()));
    if (n < 4) await step();
  }
  assert.equal(d.sessions.list().length, 5);
  const from = d.clock.now();
  const r = resets(d);
  // Nothing is served any more, though the goodbyes still wait.
  assert.deepEqual([d.client.status(), d.sessions.list().length], ['off', 0]);
  const heard = d.heard.length;
  for (const c of all) c.say({ t: 'front', visible: true });
  assert.equal(d.heard.length, heard);
  for (let i = 0; i < 15; i++) await step();

  for (const c of all) {
    assert.equal(c.messages().at(-1).why, 'removed');
    assert.equal(c.kinds().at(-1), 'close');
  }
  const seconds = windows.map((_, i) => windows.slice(i, i + 6).reduce((sum, n) => sum + n, 0));
  assert.ok(Math.max(...seconds) < 240, `in a second: ${seconds}`);
  assert.deepEqual([r.over, r.done.sent], [true, d.sent.length]);
  assert.ok(r.done.at - from <= 2_000, `took ${r.done.at - from} ms`);
  assert.equal(d.clock.running(), 0);
});

test('a full reset waits for the goodbyes that the socket still has, but for 5 s at most', async (t) => {
  for (const sends of [true, false]) {
    const { d, all } = await signedIn(t, 2);
    d.ws.bufferedAmount = MB;
    const from = d.clock.now();
    const r = resets(d);
    for (const c of all) assert.equal(c.messages().at(-1).why, 'removed');
    for (let ms = 0; ms < 4_800; ms += WINDOW_MS) await d.clock.advance(WINDOW_MS);
    assert.deepEqual([r.over, r.done], [false, null]);
    if (sends) d.ws.bufferedAmount = 0;
    await d.clock.advance(WINDOW_MS);
    assert.deepEqual([r.over, r.done.at - from], [true, 5_000]);
  }
});

test('a full reset waits no longer for goodbyes once the relay is gone', async (t) => {
  const { d } = await signedIn(t, 1);
  d.ws.bufferedAmount = MB;
  const r = resets(d);
  await d.clock.advance(WINDOW_MS);
  assert.equal(r.over, false);
  d.ws.readyState = 3;
  await d.clock.advance(WINDOW_MS);
  assert.equal(r.over, true);
});

test('quitting during a full reset sends the goodbyes that still wait at once', async (t) => {
  const { d, all: [busy] } = await signedIn(t, 1);
  for (let n = 1; n <= 4; n++) d.sessionOf(busy).send(renamed(n, office()));
  const r = resets(d);
  assert.equal(busy.closed(), false);
  await d.client.stop('quit');
  assert.equal(busy.messages().at(-1).why, 'removed');
  const { done } = r;
  assert.equal(done.sent, d.sent.length);
  await drain(d);
  assert.deepEqual([r.over, r.done], [true, done]);
});

for (const [what, removes] of [
  ['a full reset', (d) => { void d.client.stop('removed'); }],
  ['the removal of one phone', (d, c) => { d.store.remove(c.id); }]
]) {
  for (const why of ['quit', 'sleep']) {
    test(`${why} during ${what} lets the socket send the goodbyes that it still has, with nothing waiting here`, async (t) => {
      const { d, all: [c] } = await signedIn(t, 1);
      const ended = [];
      d.ws.close = () => ended.push('close');
      d.ws.terminate = () => ended.push('terminate');
      d.ws.bufferedAmount = MB;
      removes(d, c);
      assert.deepEqual([c.messages().at(-1).why, c.kinds().at(-1)], ['removed', 'close']);
      const sent = d.sent.length;
      await d.client.stop(why);
      assert.deepEqual([ended, d.sent.length], [['close'], sent]);
      await drain(d);
      assert.deepEqual(ended, ['close']);
    });
  }
}

test('quitting ends the socket at once when it has sent the goodbyes since', async (t) => {
  const { d, all: [c] } = await signedIn(t, 1);
  const ended = [];
  d.ws.close = () => ended.push('close');
  d.ws.terminate = () => ended.push('terminate');
  d.ws.bufferedAmount = MB;
  d.store.remove(c.id);
  d.ws.bufferedAmount = 0;
  await d.client.stop('quit');
  assert.deepEqual(ended, ['terminate']);
});

test('a relay that takes nothing more neither holds up quitting nor keeps the socket for good', async (t) => {
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    t.after(() => socket.destroy());
    wss.handleUpgrade(req, socket, head, (ws) => ws.pause());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const real = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  t.after(() => real.terminate());
  await once(real, 'open');

  const { d } = await signedIn(t, 1);
  Object.defineProperty(d.ws, 'bufferedAmount', { get: () => real.bufferedAmount });
  for (const does of ['send', 'close']) d.ws[does] = (...args) => real[does](...args);
  d.ws.terminate = () => assert.fail('what the socket still has would be lost');
  // More than the system takes for a peer that doesn't read.
  real.send(Buffer.alloc(12 * MB));
  void d.client.stop('removed');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // Answered without any time passing.
  await d.client.stop('quit');
  assert.equal(real.readyState, WebSocket.CLOSING);
  assert.ok(real.bufferedAmount > 0);
  const closed = once(real, 'close');
  // Its close is never answered. `ws` ends it by itself after 30 s.
  t.mock.timers.tick(30_000);
  await closed;
  assert.equal(real.readyState, WebSocket.CLOSED);
});

test('turning on again during a full reset leaves the new connection alone', async (t) => {
  const { d, all: [busy] } = await signedIn(t, 1);
  for (let n = 1; n <= 4; n++) d.sessionOf(busy).send(renamed(n, office()));
  const stopped = d.client.stop('removed');
  const ended = [];
  const next = Object.assign(new EventEmitter(), {
    readyState: 1, bufferedAmount: 0, send() {}, close: () => ended.push('close'), terminate: () => ended.push('terminate')
  });
  d.ws = next;
  await d.client.start();
  next.emit('open');
  await drain(d);
  await stopped;
  assert.deepEqual([d.client.status(), ended], ['connected', []]);
});
