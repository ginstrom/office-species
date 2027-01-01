'use strict';
// The phone's hardware keys: the messages and statements both ends share (src/shared/phone/phoneKeys.ts) and the
// desktop's signature check (src/main/phone/signatures.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const loadTs = require('./load-ts.cjs');
const { softwareKeys, newKey, signWith, spki, b64u } = require('./phone-keys.cjs');

const { readKeysMessage, statement, keysText, modeOf, isPhoneKey, isPhoneSignature } = loadTs('src/shared/phone/phoneKeys.ts');
const { signedBy } = loadTs('src/main/phone/signatures.ts');

const HASH = Uint8Array.from({ length: 64 }, (_, i) => i);
const PAIRING = 'pairing_1';

/** A phone's keys message, signed as it should be. */
async function keysMessage(claims) {
  const port = softwareKeys(claims);
  const keys = await port.create(PAIRING);
  const sig = b64u(await port.signIdentity(PAIRING, statement('pair', HASH, keysText(keys))));
  return { t: 'keys', ...keys, sig };
}

test('a keys message is read whole, with and without an authorization key, and its signature holds', async () => {
  for (const claims of [{}, { level: 'strongbox', authorize: 'trusted-environment' }, { level: 'software', authorize: null }]) {
    const message = await keysMessage(claims);
    const read = readKeysMessage(JSON.parse(JSON.stringify(message)));
    assert.deepEqual(read, message);
    assert.equal(signedBy(read.identity, statement('pair', HASH, keysText(read)), read.sig), true);
  }
});

test('a keys message with anything unknown, missing or of another form is refused', async () => {
  const good = await keysMessage();
  const without = (key) => Object.fromEntries(Object.entries(good).filter(([k]) => k !== key));
  const key = Buffer.from(good.identity, 'base64url');
  const changed = (at, value) => { const copy = Buffer.from(key); copy[at] = value; return b64u(copy); };
  const bad = {
    null: null, text: 'keys', list: [good],
    'another type': { ...good, t: 'auth' },
    'no type': without('t'), 'no identity key': without('identity'), 'no level': without('level'), 'no signature': without('sig'),
    'an unknown field': { ...good, extra: 1 },
    'an unknown field of the authorization key': { ...good, authorize: { ...good.authorize, extra: 1 } },
    'an unknown level': { ...good, level: 'tee' },
    'an inherited name as a level': { ...good, level: 'toString' },
    'an unknown authorization level': { ...good, authorize: { ...good.authorize, level: 'hardware' } },
    'an authorization key without a level': { ...good, authorize: { key: good.authorize.key } },
    'an authorization key that is null': { ...good, authorize: null },
    'an authorization key of another form': { ...good, authorize: { ...good.authorize, key: 'AAAA' } },
    'a short key': { ...good, identity: b64u(key.subarray(0, 90)) },
    'a long key': { ...good, identity: b64u(Buffer.concat([key, Buffer.alloc(1)])) },
    'a compressed point': { ...good, identity: changed(26, 2) },
    'a key on another curve': { ...good, identity: spki(newKey('P-384')) },
    'a key of the right size with another curve\'s name': { ...good, identity: changed(22, 6) },
    'a key with padding': { ...good, identity: `${good.identity}==` },
    'a key in plain base64': { ...good, identity: `+${good.identity.slice(1)}` },
    'a signature that isn\'t DER': { ...good, sig: b64u(Buffer.alloc(64, 1)) },
    'an empty signature': { ...good, sig: '' }
  };
  for (const [what, message] of Object.entries(bad)) assert.equal(readKeysMessage(message), null, what);
});

test('base64url with other trailing bits is refused, for a key and for a signature', () => {
  // 91 bytes leave a last character that carries 2 bits. Any other one decodes to the same bytes.
  const key = spki(newKey());
  assert.equal(isPhoneKey(key), true);
  const last = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const other = (text) => text.slice(0, -1) + last[last.indexOf(text.at(-1)) + 1];
  assert.deepEqual(Buffer.from(other(key), 'base64url'), Buffer.from(key, 'base64url'));
  assert.equal(isPhoneKey(other(key)), false);
  const sig = b64u(Buffer.from('3006020101020101', 'hex'));
  assert.equal(isPhoneSignature(sig), true);
  assert.equal(isPhoneSignature(other(sig)), false);
});

test('a signature is two positive whole numbers in the shortest DER, and nothing after them', () => {
  const is = (hex) => isPhoneSignature(b64u(Buffer.from(hex, 'hex')));
  const full = '7f'.repeat(32);
  const high = `00${'ff'.repeat(32)}`;
  assert.equal(is(`3044${`0220${full}`.repeat(2)}`), true);
  assert.equal(is(`3046${`0221${high}`.repeat(2)}`), true);
  for (const [what, hex] of Object.entries({
    'not a sequence': '3106020101020101', 'a wrong length': '3007020101020101', 'one number': '3003020101',
    'a third number': '3009020101020101020101', 'bytes at the end': '300602010102010100', 'not a number': '3006020101040101',
    zero: '3006020100020101', negative: '3006020181020101', 'a needless zero': '300702020001020101', 'no bytes': '30050200020101',
    'a number that runs over the end': '3006020101020201', 'a length in two bytes': '308106020101020101',
    'a number of 33 bytes': `304502217f${'ff'.repeat(32)}0220${full}`
  })) assert.equal(is(hex), false, what);
});

test('a statement is its purpose, the handshake hash and the text, byte for byte', () => {
  const expected = (purpose) => Buffer.concat([Buffer.from(`office-species-${purpose}-v1\n`), HASH, Buffer.from('\nテキスト')]);
  for (const purpose of ['pair', 'identity']) assert.deepEqual(Buffer.from(statement(purpose, HASH, 'テキスト')), expected(purpose));
  for (const size of [0, 32, 63, 65]) assert.throws(() => statement('pair', new Uint8Array(size), ''), /64/);
});

test('the keys\' text names both keys and levels', () => {
  assert.equal(keysText({ identity: 'I', level: 'strongbox', authorize: { key: 'A', level: 'software' } }), 'I\nstrongbox\nA\nsoftware');
  assert.equal(keysText({ identity: 'I', level: 'software' }), 'I\nsoftware\n-\n-');
});

test('a phone\'s mode follows from where its keys are', () => {
  const hardware = ['strongbox', 'secure-enclave', 'trusted-environment'];
  const mode = (level, authorize) => modeOf({ identity: 'I', level, ...(authorize ? { authorize: { key: 'A', level: authorize } } : {}) });
  for (const level of hardware) {
    for (const authorize of hardware) assert.equal(mode(level, authorize), 'full');
    assert.equal(mode(level, 'software'), 'limited');
    assert.equal(mode(level), 'limited');
  }
  for (const authorize of [...hardware, 'software', undefined]) assert.equal(mode('software', authorize), 'view-only');
});

test('a signature counts only for its key, its statement, its session and its purpose', async () => {
  const key = newKey();
  const data = statement('pair', HASH, 'text');
  const sig = b64u(signWith(key, data));
  assert.equal(signedBy(spki(key), data, sig), true);
  assert.equal(signedBy(spki(newKey()), data, sig), false, 'another key');
  assert.equal(signedBy(spki(key), statement('pair', HASH, 'texts'), sig), false, 'another text');
  assert.equal(signedBy(spki(key), statement('pair', HASH.map((b) => b ^ 1), 'text'), sig), false, 'another session');
  assert.equal(signedBy(spki(key), statement('identity', HASH, 'text'), sig), false, 'another purpose');
});

test('a good signature on another curve, by RSA, with another hash or not in DER is refused', () => {
  const data = statement('pair', HASH, 'text');
  for (const curve of ['P-384', 'secp256k1']) {
    const key = newKey(curve);
    assert.equal(signedBy(spki(key), data, b64u(signWith(key, data))), false, curve);
  }
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  assert.equal(signedBy(spki(rsa), data, b64u(sign('sha256', data, rsa))), false, 'RSA');
  const key = newKey();
  assert.equal(signedBy(spki(key), data, b64u(sign('sha384', data, key))), false, 'SHA-384');
  assert.equal(signedBy(spki(key), data, b64u(sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' }))), false, 'not DER');
});

test('a malformed key or signature is refused without an error', () => {
  const key = newKey();
  const data = statement('pair', HASH, 'text');
  const sig = b64u(signWith(key, data));
  const der = Buffer.from(spki(key), 'base64url');
  const offCurve = Buffer.from(der);
  offCurve[90] ^= 1;
  for (const bad of ['', 'AAAA', 'not base64!', b64u(der.subarray(0, 60)), b64u(offCurve), `${spki(key)}=`]) {
    assert.equal(signedBy(bad, data, sig), false, 'the key');
  }
  for (const bad of ['', 'AAAA', 'not base64!', `${sig}=`, b64u(Buffer.alloc(70))]) assert.equal(signedBy(spki(key), data, bad), false, 'the signature');
});

test('the software phone makes keys once for a pairing and signs for no other', async () => {
  const port = softwareKeys();
  await port.create('a');
  await assert.rejects(port.create('a'));
  await assert.rejects(port.signIdentity('b', HASH));
  await port.remove('a');
  await assert.rejects(port.signIdentity('a', HASH));
});
