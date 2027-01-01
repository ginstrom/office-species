'use strict';

// noise.ts against published test vectors: see fixtures/noise-vectors/README.md.

const test = require('node:test');
const assert = require('node:assert/strict');
const sodium = require('libsodium-wrappers');
const loadTs = require('./load-ts.cjs');
const { vectors } = require('./fixtures/noise-vectors/cacophony.json');

const bytes = (hex) => new Uint8Array(Buffer.from(hex, 'hex'));
const hex = (b) => Buffer.from(b).toString('hex');

// A vector fixes the ephemeral keys, which noise.ts takes from @noble's random bytes. This copy of noise.ts gets
// its random bytes from this list, and everything else in it is the real one. The app has no such switch: the
// stand-in exists only in the test loader.
const nextRandom = [];
const randomBytes = (length) => {
  const next = nextRandom.shift();
  assert.equal(next?.length, length, 'noise.ts asked for random bytes the vector does not have');
  return next;
};
const noise = loadTs('src/shared/phone/noise.ts', { '@noble/hashes/utils.js': { randomBytes } });

// libsodium makes the vectors' public keys, so that they don't come from the code under test.
test.before(() => sodium.ready);

const keyPair = (secret) => ({ secretKey: bytes(secret), publicKey: sodium.crypto_scalarmult_base(bytes(secret)) });

/** Both ends of a vector's handshake. `write(i)` has the right end write handshake message i. */
function open(vector) {
  const pattern = /^Noise_(\w+?)_25519_ChaChaPoly_BLAKE2b$/.exec(vector.protocol_name)[1];
  const end = (side) => noise.createHandshake({
    pattern,
    initiator: side === 'init',
    prologue: bytes(vector[`${side}_prologue`]),
    localStatic: keyPair(vector[`${side}_static`]),
    remoteStaticPublicKey: vector[`${side}_remote_static`] && bytes(vector[`${side}_remote_static`]),
    psk: vector[`${side}_psks`] && bytes(vector[`${side}_psks`][0])
  });
  const ends = [end('init'), end('resp')];
  const write = (i) => {
    nextRandom.push(bytes(vector[i === 0 ? 'init_ephemeral' : 'resp_ephemeral']));
    const message = ends[i].writeMessage(bytes(vector.messages[i].payload));
    assert.equal(nextRandom.length, 0, 'the ephemeral key was used');
    return message;
  };
  return { ends, write };
}

test('the vectors are for the protocols the app pairs and reconnects with', () => {
  const keys = keyPair(vectors[0].init_static);
  const common = { role: 'phone', opening: Uint8Array.of(0x4f, 0x53, 2, 2, 2), routeId: 'r', localStatic: keys, remoteStaticPublicKey: keys.publicKey };
  const used = [
    noise.createPairingHandshake({ ...common, pairingSecret: new Uint8Array(32).fill(1) }),
    noise.createSessionHandshake({ ...common, channelId: 'c' })
  ].map(({ pattern }) => `Noise_${pattern}_25519_ChaChaPoly_BLAKE2b`);
  assert.deepEqual(used, vectors.map((v) => v.protocol_name));
});

for (const vector of vectors) {
  test(`${vector.protocol_name} matches the published vector byte for byte`, () => {
    const { ends, write } = open(vector);
    for (const i of [0, 1]) {
      const message = write(i);
      assert.equal(hex(message), vector.messages[i].ciphertext, `handshake message ${i + 1}`);
      assert.equal(hex(ends[1 - i].readMessage(bytes(vector.messages[i].ciphertext))), vector.messages[i].payload);
    }

    const sessions = ends.map((end) => end.split());
    for (const session of sessions) assert.equal(hex(session.handshakeHash), vector.handshake_hash);
    const publicKeys = ['init', 'resp'].map((side) => hex(keyPair(vector[`${side}_static`]).publicKey));
    assert.deepEqual(sessions.map((s) => hex(s.remoteStaticPublicKey)), publicKeys.reverse());

    // Transport messages take turns, initiator first: two each way, so the counter is checked past 0.
    assert.equal(vector.messages.length, 6);
    vector.messages.slice(2).forEach(({ payload, ciphertext }, i) => {
      const [from, to] = [sessions[i % 2], sessions[1 - (i % 2)]];
      assert.equal(hex(from.encrypt(bytes(payload))), ciphertext, `transport message ${i + 1}`);
      assert.equal(hex(to.decrypt(bytes(ciphertext))), payload);
    });
  });

  // Tampered transport messages, a wrong prologue and a wrong static key are in phone-relay-crypto.test.cjs.
  test(`${vector.protocol_name} refuses a handshake message with any byte changed`, () => {
    for (const i of [0, 1]) {
      const good = bytes(vector.messages[i].ciphertext);
      for (let at = 0; at < good.length; at++) {
        const { ends, write } = open(vector);
        if (i === 1) ends[1].readMessage(write(0));
        write(i);
        const bad = good.slice();
        bad[at] ^= 0x01;
        assert.throws(() => ends[1 - i].readMessage(bad), /cannot be decrypted/, `message ${i + 1}, byte ${at}`);
      }
    }
  });
}

// The phone and the desktop both sign and check with this one function, so only something else can tell that it changed.
test('the auth proof is keyed BLAKE2b-512 of the text, as libsodium has it', () => {
  const hash = new Uint8Array(64).map((_, i) => i);
  for (const text of ['office-species', 'デスクの電話 é 🐻\n{"n":1}']) {
    assert.equal(hex(noise.computeHandshakeProof(hash, text)), hex(sodium.crypto_generichash(64, Buffer.from(text, 'utf8'), hash)), text);
  }
});
