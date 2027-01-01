'use strict';
// What the phone keeps of its pairing (native-10): replacing it, storage that fails, and a phone that is locked.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { HELLO, PAIRED, RELAY, START, b64u, phone, settled, welcome } = require('./phone-parts.cjs');
const { softwareKeys } = require('./phone-keys.cjs');
const { badgeFor } = loadTs('src/shared/phoneClient/model.ts');

const paired = async (t, options = {}) => phone(t, { hardware: softwareKeys(), ...options });
const pairings = (p) => [...p.hardware.made.keys()];
const waitsForever = () => new Promise(() => {});
const refuses = async () => { throw new Error('refused'); };
const locked = async () => { throw Object.assign(new Error('locked'), { code: 'KEY_REQUIRES_AUTHENTICATION' }); };
/** Lets the phone in again, as another computer that gives out the device ID the first one gave. */
const replace = async (p, said = {}) => (await p.pair()).say({ ...PAIRED, deviceId: 'device-1', ...said });

test('what is saved of a pairing is all there, and the page is told what the keys are good for', async (t) => {
  const p = await paired(t, { paired: false, hardware: softwareKeys({ authorize: null }) });
  assert.equal(p.view().mode, null);
  await (await p.pair()).say(PAIRED);
  const { pairingId, devicePublicKey, deviceSecretKey, desktopPublicKey, protocolVersion, ...rest } = p.storage.pairing();
  for (const key of [devicePublicKey, deviceSecretKey, desktopPublicKey]) assert.match(key, /^[\w-]{43}$/);
  assert.match(pairingId, /^[\w-]{22}$/);
  assert.equal(typeof protocolVersion, 'number');
  assert.deepEqual(rest, {
    schemaVersion: 3, routeId: 'route_test_01', relayOrigin: RELAY, deviceId: 'device-2', channelId: 'channel_test_02',
    renewalToken: 'renewal_token_02', pairedAt: START, name: 'Phone', mode: 'limited'
  });
  assert.equal(p.view().mode, 'limited');
  await p.launch();
  assert.equal(p.view().mode, 'limited');
  await p.connection.forget();
  assert.deepEqual([p.view().mode, pairings(p)], [null, []], 'its keys go with it');
});

test('a computer that repeats the device ID gets nothing of the pairing it replaces, and its late view goes nowhere', async (t) => {
  const p = await paired(t);
  const old = p.storage.pairing().pairingId;
  await p.connected();
  assert.ok(p.storage.view());
  const { keep } = p.storage;
  // A view of the first office that is still being written.
  let write;
  p.storage.keep = (...args) => new Promise((resolve) => { write = () => keep(...args).then(resolve); });
  p.connection.cancelPairing();
  await p.connected();
  await replace(p);
  const made = p.storage.pairing().pairingId;
  assert.notEqual(made, old);
  assert.deepEqual([p.view().device, p.view().snapshot, p.storage.view()], ['device-1', null, null]);
  await write();
  assert.equal(p.storage.view(), null);
  assert.equal(await p.storage.forget(old), false);
  assert.deepEqual(pairings(p), [made]);
});

test('an alert of the first computer that was tapped isn\'t named to the next one', async (t) => {
  const p = await paired(t);
  await p.connected();
  p.connection.openAlert('alert-of-first');
  p.connection.cancelPairing();
  await settled();
  await replace(p);
  const desk = await p.answer();
  await desk.say(HELLO);
  await desk.say(welcome());
  assert.deepEqual(desk.messages().map((m) => m.t), ['auth', 'front']);
});

test('nor is it named to a computer whose pairing is found in storage', async (t) => {
  const p = await paired(t);
  const first = await p.connected();
  p.connection.openAlert('alert-of-first');
  const pairingId = b64u(new Uint8Array(16));
  await p.hardware.create(pairingId);
  await p.storage.save({ ...p.storage.pairing(), pairingId });
  first.socket.onclose({ code: 1006 });
  await settled();
  p.connection.online();
  const desk = await p.answer();
  await desk.say(HELLO);
  await desk.say(welcome());
  assert.deepEqual(desk.messages().map((m) => m.t), ['auth', 'front']);
});

test('another pairing found in storage under the same device ID shows nothing of the one before', async (t) => {
  const p = await paired(t);
  const desk = await p.connected();
  await p.storage.save({ ...p.storage.pairing(), pairingId: b64u(new Uint8Array(16)), name: 'Another office', mode: 'view-only' });
  desk.socket.onclose({ code: 1006 });
  await settled();
  p.connection.online();
  await settled();
  assert.deepEqual([p.view().name, p.view().mode, p.view().snapshot], ['Another office', 'view-only', null]);
});

// ── Replacing ────────────────────────────────────────────────────────────────

/** The calls of a whole replacement, in order. Each is also a place where the app can be killed. */
const CALLS = ['create', 'signIdentity', 'save', 'remove'];

test('the new pairing is saved before the keys of the old one go', async (t) => {
  const calls = [];
  const p = await paired(t, { ports: recorded(calls) });
  const old = p.storage.pairing().pairingId;
  calls.length = 0;
  await replace(p);
  const made = p.storage.pairing().pairingId;
  assert.deepEqual(calls.map((c) => c.name).slice(0, 4), CALLS);
  assert.deepEqual([calls[0].id, calls[2].id, calls[3].id], [made, made, old]);
  assert.deepEqual(pairings(p), [made]);
  await p.connected();
});

/** `{ storage, keys }` whose changes go through `calls`. `dies(name)` says 'before' or 'after' where the app is killed. */
function recorded(calls, dies = () => null) {
  return ({ storage, keys }) => {
    let dead = false;
    const wrap = (port, names) => Object.assign(Object.create(port), Object.fromEntries(names.map((name) => [name, async (...args) => {
      if (dead) return waitsForever();
      calls.push({ name, id: args[0]?.pairingId ?? args[0] });
      const when = dies(name);
      if (when) dead = true;
      if (when === 'before') return waitsForever();
      const result = await port[name](...args);
      return when ? waitsForever() : result;
    }])));
    return { storage: wrap(storage, ['save', 'forget', 'spendTicket', 'keep']), keys: wrap(keys, ['create', 'signIdentity', 'remove']) };
  };
}

for (const name of CALLS) {
  for (const when of ['before', 'after']) {
    test(`killed ${when} ${name}, a replacement leaves one pairing that works`, async (t) => {
      let armed = false;
      const p = await paired(t, { ports: recorded([], (n) => (armed && n === name ? when : null)) });
      const old = p.storage.pairing().pairingId;
      armed = true;
      await replace(p).catch(() => { /* It never gets as far as the socket or the digits. */ });
      armed = false;
      p.connection.stop();
      const isNew = name === 'remove' || (name === 'save' && when === 'after');
      assert.equal(p.storage.pairing().pairingId !== old, isNew);
      await p.launch();
      await p.connected();
      assert.ok(p.hardware.made.has(p.storage.pairing().pairingId));
    });
  }
}

test('a new pairing that can\'t be saved is over, says so, and leaves the old one at work', async (t) => {
  const p = await paired(t);
  const before = structuredClone(p.storage.pairing());
  let replaced = 0;
  p.connection.onReplaced(() => { replaced++; });
  const { save } = p.storage;
  p.storage.save = refuses;
  await replace(p);
  assert.deepEqual(p.view().pairing, { step: 'failed', why: 'storage' });
  assert.deepEqual([p.storage.pairing(), pairings(p), replaced], [before, [before.pairingId], 0]);
  await p.connected();
  assert.equal(p.view().pairing.step, 'failed', 'it is still said');
  // Nothing stands in the way of another try.
  p.storage.save = save;
  await replace(p);
  assert.deepEqual([replaced, pairings(p)], [1, [p.storage.pairing().pairingId]]);
});

test('a first pairing that can\'t be saved isn\'t used either', async (t) => {
  const p = await paired(t, { paired: false });
  p.storage.save = refuses;
  await replace(p);
  assert.deepEqual([p.view().pairing, p.view().device, pairings(p)], [{ step: 'failed', why: 'storage' }, null, []]);
  assert.equal(p.sockets.length, 1);
});

for (const [field, bad] of [
  ['renewalToken', ['', 'two words here', 'x', 7]],
  ['channelId', ['', 'a/b', 'x'.repeat(65), undefined]],
  ['deviceId', ['', 'short', 'device 2 x', undefined]],
  ['deviceName', ['', '  ', 'x'.repeat(201), undefined]]
]) {
  test(`credentials with an empty or malformed ${field} end the attempt, and the old pairing stays`, async (t) => {
    for (const value of bad) {
      const p = await paired(t);
      const before = structuredClone(p.storage.pairing());
      await replace(p, { [field]: value });
      assert.deepEqual(p.view().pairing, { step: 'failed', why: 'lost' }, String(value));
      assert.deepEqual([p.storage.pairing(), pairings(p)], [before, [before.pairingId]], String(value));
    }
  });
}

test('cancelling while the new pairing is being saved ends with whichever was saved, and its keys', async (t) => {
  for (const ends of ['saved', 'refused']) {
    const p = await paired(t);
    const old = p.storage.pairing().pairingId;
    const { save } = p.storage;
    let end;
    p.storage.save = (next) => new Promise((resolve, reject) => {
      end = ends === 'saved' ? () => save(next).then(resolve) : async () => reject(new Error('refused'));
    });
    await replace(p);
    p.connection.cancelPairing();
    await settled();
    assert.equal(pairings(p).length, 2, 'nobody knows yet which is needed');
    await end();
    await settled();
    const { pairingId } = p.storage.pairing();
    assert.equal(pairingId === old, ends === 'refused');
    assert.deepEqual([pairings(p), p.view().pairing], [[pairingId], null]);
    await p.connected();
  }
});

for (const [what, had] of [['another pairing', true], ['nothing', false]]) {
  test(`a code scanned while a pairing that replaces ${what} is being saved still asks when the save ends, by the name that is saved now`, async (t) => {
    const p = await paired(t, { paired: had });
    const { save } = p.storage;
    let end;
    p.storage.save = (next) => new Promise((resolve) => { end = () => save(next).then(resolve); });
    await replace(p);
    p.storage.save = save;
    // Scanned only: nobody has confirmed it.
    const { confirmConnect } = p.connection;
    p.connection.confirmConnect = () => {};
    await assert.rejects(p.pair());
    await end();
    await settled();
    assert.deepEqual(p.view().pairing, { step: 'confirm-replace', currentName: 'Phone' });
    const { pairingId } = p.storage.pairing();
    await p.connected();
    assert.equal(p.view().pairing.step, 'confirm-replace');
    delete p.connection.confirmConnect;
    assert.equal(p.connection.confirmConnect, confirmConnect);
    p.connection.confirmConnect();
    await settled();
    assert.equal(p.view().pairing.step, 'connecting', 'the code still works');
    assert.equal(p.storage.pairing().pairingId, pairingId);
  });
}

test('the keys of a removed phone go only after its record', async (t) => {
  const p = await paired(t);
  const { forget } = p.storage;
  p.storage.forget = refuses;
  const { pairingId } = p.storage.pairing();
  await (await p.connected()).say({ t: 'bye', why: 'removed' });
  assert.deepEqual([p.view().storage, pairings(p)], ['kept', [pairingId]], 'it has to hear it again at the next start');
  p.storage.forget = forget;
  await p.launch();
  await (await p.connected()).say({ t: 'bye', why: 'removed' });
  assert.deepEqual([p.view().link, p.storage.pairing(), pairings(p)], ['removed', null, []]);
});

// ── Storage that can't be read, and a locked phone ───────────────────────────

/** An app started while its storage can't be read. */
async function unreadable(t) {
  const p = await paired(t);
  const { load } = p.storage;
  const before = structuredClone(p.storage.pairing());
  p.storage.load = refuses;
  await p.launch();
  return { p, before, readable: () => { p.storage.load = load; } };
}

test('storage that can\'t be read is not "not paired": nothing is offered, deleted or overwritten', async (t) => {
  const { p, before } = await unreadable(t);
  const said = () => [p.view().storage, p.view().ready, p.view().device, badgeFor(p.view())];
  assert.deepEqual(said(), ['unreadable', false, null, null]);
  const sockets = p.sockets.length;
  await assert.rejects(p.pair());
  assert.deepEqual(p.view().pairing, { step: 'failed', why: 'storage' });
  p.connection.cancelPairing();
  await p.connection.forget();
  assert.deepEqual(said(), ['unreadable', false, null, null]);
  assert.deepEqual([p.sockets.length, p.storage.pairing(), pairings(p)], [sockets, before, [before.pairingId]]);
});

/** An app whose first read of its storage doesn't end by itself. */
async function loading(t) {
  const p = await paired(t);
  const { load } = p.storage;
  const before = structuredClone(p.storage.pairing());
  let end;
  p.storage.load = () => new Promise((resolve, reject) => {
    end = async (can) => { p.storage.load = load; await (can ? load().then(resolve) : reject(new Error('refused'))); await settled(); };
  });
  void p.launch();
  await settled();
  return { p, before, end: (can) => end(can) };
}

for (const [what, can] of [['can', true], ['can\'t', false]]) {
  test(`a code scanned before the storage has been read is refused, and the pairing stays, if it ${what} be read then`, async (t) => {
    const { p, before, end } = await loading(t);
    const sockets = p.sockets.length;
    const steps = [];
    p.connection.subscribe(() => steps.push(p.view().pairing?.step));
    await assert.rejects(p.pair());
    assert.deepEqual(p.view().pairing, { step: 'failed', why: 'storage' });
    await end(can);
    p.connection.confirmConnect();
    await settled();
    assert.ok(steps.every((step) => step === 'failed'), steps.join());
    assert.equal(p.sockets.length, sockets + (can ? 1 : 0), 'only the old pairing connects');
    if (!can) await p.clock.advance(10_000);
    await p.connected();
    assert.deepEqual([p.storage.pairing(), pairings(p)], [before, [before.pairingId]]);
    // Now it is known, so it asks.
    await replace(p);
    assert.notEqual(p.storage.pairing().pairingId, before.pairingId);
  });
}

for (const [what, again] of [
  ['the app comes to the front', async (p) => { p.connection.front(false); p.connection.front(true); await settled(); }],
  ['its timer runs out', (p) => p.clock.advance(10_000)]
]) {
  test(`storage that couldn't be read is read again when ${what}`, async (t) => {
    const { p, readable } = await unreadable(t);
    await again(p);
    assert.equal(p.view().storage, 'unreadable');
    p.connection.cancelPairing();
    readable();
    await again(p);
    assert.deepEqual([p.view().storage, p.view().ready, p.view().device], ['ok', true, 'device-1']);
    await p.connected();
  });
}

test('storage that can be read again and is empty says that nothing is paired', async (t) => {
  const { p, readable } = await unreadable(t);
  readable();
  await p.storage.forget();
  await p.clock.advance(10_000);
  assert.deepEqual([p.view().storage, p.view().ready, p.view().device, p.view().link], ['ok', true, null, 'idle']);
  await p.clock.advance(60_000);
  await replace(p);
  await p.connected();
});

test('a connection started again after a failed read is ready once the read works, and takes a new code', async (t) => {
  const p = await paired(t);
  const { load } = p.storage;
  p.connection.stop();
  p.storage.load = refuses;
  await p.connection.start();
  assert.equal(p.view().ready, false);
  p.storage.load = load;
  await p.clock.advance(10_000);
  await p.connected();
  assert.equal(p.view().ready, true);
  await replace(p);
});

test('a stopped app doesn\'t go on reading', async (t) => {
  const { p, readable } = await unreadable(t);
  p.connection.stop();
  readable();
  await p.clock.advance(60_000);
  assert.equal(p.view().storage, 'unreadable');
});

test('a phone that locks later goes on with the pairing it has read', async (t) => {
  const p = await paired(t);
  const desk = await p.connected();
  p.storage.load = refuses;
  desk.socket.onclose({ code: 1006 });
  await settled();
  p.connection.online();
  await p.connected();
  assert.equal(p.view().storage, 'ok');
});

test('a signature refused because the phone is locked is no refusal: it is asked again, and the pairing stays', async (t) => {
  const p = await paired(t);
  const before = structuredClone(p.storage.pairing());
  const { signIdentity } = p.hardware;
  for (const again of [
    () => p.clock.advance(60_000),
    async () => { p.connection.front(false); p.connection.front(true); await settled(); }
  ]) {
    p.hardware.signIdentity = locked;
    const desk = await p.answer();
    await desk.say(HELLO);
    assert.deepEqual([p.view().link, p.view().device, desk.socket.closed], ['connecting', 'device-1', true]);
    assert.deepEqual([p.storage.pairing(), pairings(p)], [before, [before.pairingId]]);
    p.hardware.signIdentity = signIdentity;
    await again();
    const next = await p.connected();
    next.socket.onclose({ code: 1006 });
    await settled();
    p.connection.online();
  }
});

test('what couldn\'t be deleted is no longer said to be there once the computer\'s removal deleted it', async (t) => {
  const p = await paired(t);
  await p.connected();
  const { forget } = p.storage;
  p.storage.forget = refuses;
  await p.connection.forget();
  await settled();
  assert.equal(p.view().storage, 'kept');
  p.storage.forget = forget;
  const desk = await p.connected();
  await desk.say({ t: 'bye', why: 'removed' });
  await settled();
  assert.deepEqual([p.storage.pairing(), p.view().link, p.view().storage], [null, 'removed', 'ok']);
});

test('a phone that couldn\'t save its view and is then removed doesn\'t go on warning about it', async (t) => {
  const p = await paired(t);
  p.storage.keep = refuses;
  await p.connected();
  p.connection.front(false);
  await settled();
  assert.equal(p.view().storage, 'refused');
  p.connection.front(true);
  await (await p.connected()).say({ t: 'bye', why: 'removed' });
  assert.deepEqual([p.view().link, p.view().storage], ['removed', 'ok']);
});
