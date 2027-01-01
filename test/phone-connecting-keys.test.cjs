'use strict';
// The phone's identity key at every connection (native-10): without it a copied pairing record opens nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { desktop, phone, settled, HELLO, welcome } = require('./phone-parts.cjs');
const { newKey, signIn, spki } = require('./phone-keys.cjs');
const { statement } = loadTs('src/shared/phone/phoneKeys.ts');
const { signedText } = loadTs('src/shared/phone/protocol.ts');
const { signedBy } = loadTs('src/main/phone/signatures.ts');

// ── What the desktop refuses ─────────────────────────────────────────────────

/** The same answer whatever was wrong, and nothing of the office. */
const refused = (d, c) => {
  assert.deepEqual(c.messages(), [{ t: 'no', why: 'auth' }]);
  assert.ok(c.closed());
  assert.deepEqual(d.sessions.list(), []);
};

/** Another signature for the message a phone would have sent. `hash` and `said` are this connection's. */
for (const [what, forge] of [
  ['a copied record, with a key of its own', ({ hash, said }) => signIn(newKey(), hash, said)],
  ['the signature of another paired phone', ({ hash, said, other }) => signIn(other.identity, hash, said)],
  ['a signature for another office', ({ key, hash, said }) => signIn(key, hash, { ...said, office: 'office-2' })],
  ['a signature for another run', ({ key, hash, said }) => signIn(key, hash, { ...said, run: 'run-2' })],
  ['a signature for another nonce', ({ key, hash, said }) => signIn(key, hash, { ...said, nonce: HELLO.nonce })],
  ['a signature for another device', ({ key, hash, said, other }) => signIn(key, hash, { ...said, device: other.id })],
  ['a signature for another handshake', ({ key, said }) => signIn(key, new Uint8Array(64), said)],
  ['a pairing signature', ({ key, hash, said }) => signIn(key, hash, said, 'pair')],
  ['the proof of an older app', () => 'A'.repeat(86)],
  ['a signature that is no DER', () => 'AAAA']
]) {
  test(`refused at connecting: ${what}`, async (t) => {
    const d = await desktop(t);
    const mine = d.phone('Mine');
    const other = d.phone('Other');
    const c = mine.connect({ signIn: false });
    const said = { office: c.hello.office, run: c.hello.run, nonce: c.hello.nonce, device: mine.id };
    c.say({ ...c.auth, sig: forge({ key: mine.identity, hash: c.session.handshakeHash, said, other }) });
    refused(d, c);
    // That was all that was wrong with it.
    mine.connect();
  });
}

test('refused at connecting: yesterday\'s signature', async (t) => {
  const d = await desktop(t);
  const mine = d.phone('Mine');
  const { auth } = mine.connect();
  await d.clock.advance(24 * 3_600_000);
  const c = mine.connect({ signIn: false });
  c.say(auth);
  assert.deepEqual(c.messages(), [{ t: 'no', why: 'auth' }]);
  assert.ok(c.closed());
});

test('refused at connecting: another phone\'s device and signature on this phone\'s channel', async (t) => {
  const d = await desktop(t);
  const other = d.phone('Other');
  const c = d.phone('Mine').connect({ signIn: false });
  c.say({ ...c.auth, device: other.id, sig: signIn(other.identity, c.session.handshakeHash, { ...c.hello, device: other.id }) });
  refused(d, c);
});

test('before the signature is checked a phone hears only what it has to sign', async (t) => {
  const d = await desktop(t);
  const c = d.phone('Mine').connect({ signIn: false });
  assert.deepEqual(Object.keys(c.hello).sort(), ['lang', 'minV', 'nonce', 'office', 'run', 't', 'v']);
  assert.deepEqual(c.messages(), []);
  c.say({ t: 'front', visible: true });
  assert.deepEqual(c.messages(), []);
  assert.ok(c.closed());
});

// ── What the phone signs ─────────────────────────────────────────────────────

/** From now on the chip answers only when the test says so. One entry for each signature asked for. */
function slowChip(t, p) {
  const { signIdentity } = p.hardware;
  t.after(() => { p.hardware.signIdentity = signIdentity; });
  const asked = [];
  p.hardware.signIdentity = (pairingId, data) => new Promise((resolve, reject) => {
    asked.push({
      async signs() { resolve(await signIdentity(pairingId, data)); await settled(); },
      async refuses() { reject(new Error('refused')); await settled(); }
    });
  });
  return asked;
}

test('the phone signs what the desktop said, over this handshake, with its identity key', async (t) => {
  const p = await phone(t);
  const { pairingId, deviceId } = p.storage.pairing();
  const desk = await p.answer();
  await desk.say(HELLO);
  const [auth, ...rest] = desk.messages();
  assert.deepEqual([auth.t, auth.device, rest], ['auth', deviceId, []]);
  const data = statement('identity', desk.session.handshakeHash, signedText({ ...HELLO, device: deviceId }));
  const key = spki(p.hardware.made.get(pairingId).identity);
  assert.ok(signedBy(key, data, auth.sig));
});

test('a slow signature holds up nothing else, and still connects', async (t) => {
  const p = await phone(t);
  const asked = slowChip(t, p);
  const desk = await p.answer();
  await desk.say({ ...HELLO, lang: 'ja' });
  assert.deepEqual([asked.length, desk.messages()], [1, []]);
  await p.clock.advance(5_000);
  await desk.say({ t: 'alerts', alerts: { key: 'key-meanwhile', kinds: [], stopped: false, n: 0 } });
  assert.equal(p.view().alerts?.key, 'key-meanwhile', 'what the desktop says meanwhile is heard');
  await asked[0].signs();
  const signedInAt = p.clock.now();
  await p.clock.advance(3_000);
  assert.deepEqual(desk.messages().map((m) => m.t), ['auth']);
  await desk.say(welcome());
  assert.equal(p.view().link, 'connected');
  assert.equal(p.view().lastContact, signedInAt, 'the view is no older than that, and may not be newer');
});

for (const late of ['signs', 'refuses']) {
  test(`a connection that ends during signing is noticed, and a chip that ${late} late changes nothing`, async (t) => {
    const p = await phone(t);
    const asked = slowChip(t, p);
    const first = await p.answer();
    await first.say(HELLO);
    first.socket.onclose({ code: 1006 });
    await settled();
    assert.equal(p.view().link, 'desktop-unavailable', 'noticed while the chip is still busy');
    await p.clock.advance(60_000);

    const second = await p.answer();
    await second.say(HELLO);
    await asked[0][late]();
    assert.deepEqual([first.messages(), second.messages()], [[], []], 'it goes nowhere');
    assert.equal(second.socket.closed, false);
    await asked[1].signs();
    assert.deepEqual(second.messages().map((m) => m.t), ['auth']);
    await second.say(welcome());
    assert.equal(p.view().link, 'connected');
    assert.ok(p.storage.pairing());
  });
}

test('a chip that never answers ends the connection in time, and the next try asks it again', async (t) => {
  const p = await phone(t);
  const asked = slowChip(t, p);
  const desk = await p.answer();
  await desk.say(HELLO);
  await p.clock.advance(15_000);
  assert.deepEqual([p.view().link, desk.socket.closed], ['desktop-unavailable', true]);
  await p.clock.advance(60_000);
  await (await p.answer()).say(HELLO);
  assert.equal(asked.length, 2);
  assert.ok(p.storage.pairing());
});

test('a chip that refuses keeps the pairing, and is asked again a minute later', async (t) => {
  const p = await phone(t);
  const saved = p.storage.pairing();
  const asked = slowChip(t, p);
  const desk = await p.answer();
  await desk.say(HELLO);
  await asked[0].refuses();
  assert.deepEqual([p.view().link, desk.socket.closed, desk.messages()], ['refused', true, []]);
  assert.deepEqual(p.storage.pairing(), saved);
  assert.ok(p.hardware.made.has(saved.pairingId));
  await p.clock.advance(59_999);
  assert.equal(p.sockets.length, 1);
  await p.clock.advance(1);
  const again = await p.answer();
  await again.say(HELLO);
  await asked[1].signs();
  await again.say(welcome());
  assert.equal(p.view().link, 'connected');
});
