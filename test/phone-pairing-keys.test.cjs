'use strict';
// The phone's hardware keys at pairing (native-10): what the desktop pins, and what it refuses before anyone is asked.

const test = require('node:test');
const assert = require('node:assert/strict');
const { sign } = require('node:crypto');
const loadTs = require('./load-ts.cjs');
const { desktop, phone, settled, PAIRED, b64u } = require('./phone-parts.cjs');
const { newKey, spki, signWith } = require('./phone-keys.cjs');
const { statement, keysText } = loadTs('src/shared/phone/phoneKeys.ts');
const { signedBy } = loadTs('src/main/phone/signatures.ts');

const WAIT_MS = 15_000;
const keysOf = ({ t: _, sig: __, ...keys }) => keys;
const refused = (d, pairing) => {
  assert.deepEqual([d.store.waiting(), pairing.closed(), d.store.list()], [null, true, []]);
};

test('the digits are shown once the keys are checked, and confirming pins exactly those keys', async (t) => {
  const d = await desktop(t);
  const pairing = await d.pairs();
  assert.equal(d.store.waiting(), null, 'nobody is asked before the keys came');
  const message = await pairing.keys();
  pairing.say(message);
  const { request, check } = d.store.waiting();
  assert.equal(check, pairing.shake().verificationCode());
  assert.deepEqual(d.store.confirm(request, 'Phone').keys, keysOf(message));
});

for (const [what, edit] of [
  ['another key', (m, hash) => ({ ...m, sig: b64u(signWith(newKey(), statement('pair', hash, keysText(keysOf(m))))) })],
  ['another identity key than the one that signed', (m) => ({ ...m, identity: spki(newKey()) })],
  ['a changed level', (m) => ({ ...m, level: 'strongbox' })],
  ['a changed level of the other key', (m) => ({ ...m, authorize: { ...m.authorize, level: 'strongbox' } })],
  ['no authorization key where one was signed', ({ authorize: _, ...m }) => m],
  ['no signature', ({ sig: _, ...m }) => m],
  ['something else than keys', () => ({ t: 'front', visible: true })]
]) {
  test(`refused at pairing: ${what}`, async (t) => {
    const d = await desktop(t);
    const pairing = await d.pairs();
    pairing.say(edit(await pairing.keys(), pairing.shake().handshakeHash));
    refused(d, pairing);
  });
}

test('refused at pairing: keys signed over another session', async (t) => {
  const d = await desktop(t);
  const first = await d.pairs();
  const message = await first.keys();
  const second = await d.pairs();
  second.say(message);
  refused(d, second);
});

test('refused at pairing: a key on another curve, and an authorization key that is no point on the curve', async (t) => {
  const d = await desktop(t);
  for (const bad of ['secp256k1', 'P-384', null]) {
    const pairing = await d.pairs();
    const message = await pairing.keys();
    const key = newKey(bad ?? 'P-256');
    const keys = keysOf(message);
    if (bad) keys.identity = spki(key);
    else {
      const off = Buffer.from(keys.authorize.key, 'base64url');
      off[off.length - 1] ^= 1;
      keys.identity = spki(key);
      keys.authorize = { ...keys.authorize, key: b64u(off) };
    }
    const data = statement('pair', pairing.shake().handshakeHash, keysText(keys));
    pairing.say({ t: 'keys', ...keys, sig: b64u(sign('sha256', data, key)) });
    refused(d, pairing);
  }
});

test('a second message after the keys ends the pairing', async (t) => {
  const d = await desktop(t);
  const pairing = await d.pairs();
  const message = await pairing.keys();
  pairing.say(message);
  assert.ok(d.store.waiting());
  pairing.say(message);
  refused(d, pairing);
});

test('no keys within 15 seconds ends the pairing, and keys that come later are for nothing', async (t) => {
  const d = await desktop(t);
  const pairing = await d.pairs();
  const message = await pairing.keys();
  await d.clock.advance(WAIT_MS - 1);
  assert.equal(pairing.closed(), false);
  await d.clock.advance(1);
  assert.equal(pairing.closed(), true);
  pairing.say(message);
  refused(d, pairing);
});

test('a new QR code ends a pairing that still waits for its keys', async (t) => {
  const d = await desktop(t);
  const first = await d.pairs();
  const message = await first.keys();
  await d.client.createInvitation('en');
  first.say(message);
  assert.equal(d.store.waiting(), null);
});

// ── A code that is used up, and nobody waits ─────────────────────────────────

const PAIR = (connection, rest) => ({ channelId: 'pair', connection, ...rest });
/** What Settings hears of it. */
function losses(d) {
  const heard = [];
  d.client.onPairingFailed((replaced, codeUsed) => heard.push([replaced, codeUsed]));
  return heard;
}

for (const [what, ends] of [
  ['its keys are refused', async (d, pairing) => pairing.say({ t: 'front', visible: true })],
  ['its keys don\'t come', (d) => d.clock.advance(WAIT_MS)],
  ['its connection ends', async (d) => d.arrives(PAIR(1, { kind: 'close' }))],
  ['another phone connects', async (d) => d.arrives(PAIR(2, { kind: 'open' }))],
  ['the relay\'s connection ends', async (d) => d.ws.emit('close', 1006)]
]) {
  test(`a code is given up, and said to be used, when a phone has used it and ${what}`, async (t) => {
    const d = await desktop(t);
    const heard = losses(d);
    let ended = 0;
    const { endCode } = d.store;
    d.store.endCode = () => { ended++; endCode(); };
    const pairing = await d.pairs();
    const message = await pairing.keys();
    assert.deepEqual([heard, ended], [[], 0]);
    await ends(d, pairing);
    assert.deepEqual([heard, ended], [[[[], true]], 1]);
    const late = { publicKey: 'A'.repeat(43), kind: 'ios', verificationCode: '123456', keys: keysOf(message) };
    assert.equal(d.store.beginCandidate(late), null, 'the store has no code left');
  });
}

for (const [what, forge] of [
  ['fails on a wrong secret', (bytes) => { const out = bytes.slice(); out[out.length - 1] ^= 1; return out; }],
  ['is nothing of the kind', () => new Uint8Array([1])]
]) {
  test(`a handshake that ${what} uses the code up too, and that is said`, async (t) => {
    const d = await desktop(t);
    const heard = losses(d);
    await d.pairs({ forge });
    assert.deepEqual(heard, [[[], true]]);
  });
}

test('an answer that can\'t be sent uses the code up too, and that is said', async (t) => {
  const d = await desktop(t);
  const heard = losses(d);
  const { url } = await d.client.createInvitation('en');
  d.failAt = 1;
  await d.pairs({ url });
  assert.deepEqual(heard, [[[], true]]);
});

for (const [what, ends] of [
  ['nothing comes', (d) => d.clock.advance(WAIT_MS)],
  ['the connection ends', async (d) => d.arrives(PAIR(1_000, { kind: 'close' }))],
  ['another phone connects', async (d) => d.arrives(PAIR(1_001, { kind: 'open' }))]
]) {
  test(`a phone that connects and doesn't use the code changes nothing when ${what}`, async (t) => {
    const d = await desktop(t);
    const heard = losses(d);
    const { url } = await d.client.createInvitation('en');
    d.arrives(PAIR(1_000, { kind: 'open' }));
    await ends(d);
    if (what === 'another phone connects') d.arrives(PAIR(1_001, { kind: 'close' }));
    assert.deepEqual(heard, []);
    const pairing = await d.pairs({ url });
    pairing.say(await pairing.keys());
    assert.ok(d.store.waiting(), 'the code still works');
  });
}

for (const [what, ends] of [
  ['asks for a new code', (d) => d.client.createInvitation('en')],
  ['closes the code', async (d) => d.client.cancelInvitation()],
  ['turns phone access off', (d) => d.client.stop('off')]
]) {
  test(`nothing is said to have failed when the person ${what} while a phone pairs`, async (t) => {
    const d = await desktop(t);
    const heard = losses(d);
    const pairing = await d.pairs();
    pairing.shake();
    await ends(d);
    assert.deepEqual(heard, []);
  });
}

test('the phone sends its keys, signed, before it shows the digits, and keeps what they are good for', async (t) => {
  const p = await phone(t, { paired: false });
  const desk = await p.pair();
  const [message] = desk.messages();
  assert.ok(signedBy(message.identity, statement('pair', desk.session.handshakeHash, keysText(keysOf(message))), message.sig));
  await desk.say(PAIRED);
  assert.equal(p.storage.pairing().mode, 'full');
  assert.ok(p.hardware.made.has(p.storage.pairing().pairingId));
});

test('a phone whose chip refuses, or that gives up, keeps no keys of that attempt', async (t) => {
  for (const how of ['create', 'signIdentity', 'cancel']) {
    const p = await phone(t, { paired: false });
    const before = new Set(p.hardware.made.keys());
    const works = p.hardware[how];
    if (works) p.hardware[how] = async () => { throw new Error('refused'); };
    try {
      await assert.doesNotReject(async () => {
        if (how === 'create') {
          await assert.rejects(p.pair());
          assert.equal(p.sockets.length, 0, 'no socket is opened without keys');
        } else if (how === 'signIdentity') await assert.rejects(p.pair());
        else {
          await p.pair();
          p.connection.cancelPairing();
        }
      });
      await settled();
      assert.deepEqual([p.view().pairing?.step, p.storage.pairing()], [how === 'cancel' ? undefined : 'failed', null]);
      assert.deepEqual([...p.hardware.made.keys()].filter((id) => !before.has(id)), []);
    } finally {
      if (works) p.hardware[how] = works;
    }
  }
});

/** From now on `what` of the chip answers only when the test says so. */
function slowChip(t, p, what) {
  const works = p.hardware[what];
  t.after(() => { p.hardware[what] = works; });
  const asked = [];
  p.hardware[what] = (...args) => new Promise((resolve, reject) => {
    asked.push(async () => { await works(...args).then(resolve, reject); await settled(); });
  });
  return asked;
}
/** Scans and shakes hands, and doesn't ask for the digits yet. */
const begins = (p) => p.pair((bytes) => bytes);

test('a slow signature shows no digits before it is there, and then pairs', async (t) => {
  const p = await phone(t, { paired: false });
  const asked = slowChip(t, p, 'signIdentity');
  const desk = await begins(p);
  await p.clock.advance(14_000);
  assert.deepEqual([asked.length, p.view().pairing.step, desk.messages()], [1, 'connecting', []]);
  await asked[0]();
  assert.equal(p.view().pairing.step, 'check');
  assert.deepEqual(desk.messages().map((m) => m.t), ['keys']);
  await desk.say(PAIRED);
  assert.equal(p.storage.pairing().deviceId, PAIRED.deviceId);
});

test('a pairing that ends during signing fails at once, and the chip\'s late answer changes nothing', async (t) => {
  const p = await phone(t, { paired: false });
  const before = [...p.hardware.made.keys()];
  const asked = slowChip(t, p, 'signIdentity');
  for (const ends of [(desk) => desk.socket.onclose({ code: 1006 }), () => p.clock.advance(15_000)]) {
    const first = await begins(p);
    const late = asked.pop();
    await ends(first);
    await settled();
    assert.deepEqual(p.view().pairing, { step: 'failed', why: 'lost' });
    assert.deepEqual([...p.hardware.made.keys()], before, 'its keys are gone');
    await late();
    assert.deepEqual([first.messages(), p.view().pairing.step, p.storage.pairing()], [[], 'failed', null]);
  }
});

test('a late signature of an abandoned pairing is not sent in the next one', async (t) => {
  const p = await phone(t, { paired: false });
  const { signIdentity } = p.hardware;
  const asked = [];
  t.after(() => { p.hardware.signIdentity = signIdentity; });
  // The chip has signed before the keys go, and is slow to say so.
  p.hardware.signIdentity = async (...args) => {
    const sig = await signIdentity(...args);
    await new Promise((resolve) => { asked.push(resolve); });
    return sig;
  };
  const first = await begins(p);
  p.connection.cancelPairing();
  const second = await begins(p);
  asked[0]();
  await settled();
  assert.deepEqual([first.messages(), second.messages(), p.view().pairing.step], [[], [], 'connecting']);
  asked[1]();
  await settled();
  assert.deepEqual([second.messages().map((m) => m.t), p.view().pairing.step], [['keys'], 'check']);
});

test('cancelling while the keys are being made opens no connection, and the keys go once they are there', async (t) => {
  const p = await phone(t, { paired: false });
  const before = [...p.hardware.made.keys()];
  const asked = slowChip(t, p, 'create');
  await assert.rejects(p.pair(), 'there is no connection yet');
  assert.equal(asked.length, 1);
  p.connection.cancelPairing();
  await asked[0]();
  assert.deepEqual([p.sockets.length, p.view().pairing, p.storage.pairing()], [0, null, null]);
  assert.deepEqual([...p.hardware.made.keys()], before);
});
