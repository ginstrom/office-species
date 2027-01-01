'use strict';
// A phone's hardware keys, in software on Node's crypto (`PhoneKeysPort`). It claims whatever levels a test names.

const { createPublicKey, generateKeyPairSync, randomBytes, sign } = require('node:crypto');
const loadTs = require('./load-ts.cjs');
const { modeOf, statement } = loadTs('src/shared/phone/phoneKeys.ts');
const { signedText } = loadTs('src/shared/phone/protocol.ts');

const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const spki = (key) => b64u(createPublicKey(key).export({ format: 'der', type: 'spki' }));
const newKey = (namedCurve = 'P-256') => generateKeyPairSync('ec', { namedCurve }).privateKey;
/** ECDSA with SHA-256, as DER: what both phones' hardware gives. */
const signWith = (key, data) => new Uint8Array(sign('sha256', data, { key, dsaEncoding: 'der' }));

/** What a phone with new keys says about them, for a test that signs nothing. */
const keySet = ({ level = 'secure-enclave', authorize = level } = {}) => ({
  identity: spki(newKey()), level, ...(authorize ? { authorize: { key: spki(newKey()), level: authorize } } : {})
});

/** `auth.sig` of a connection: the identity key's signature of what `said` names, `{ office, run, nonce, device }`. */
const signIn = (key, handshakeHash, said, purpose = 'identity') => b64u(signWith(key, statement(purpose, handshakeHash, signedText(said))));

/**
 * New keys in `hardware` for a pairing written by hand: `saved` is what the phone's record says of them, `keys` is what
 * the desktop pins, and `identity` is the private key.
 */
function pairingKeys(hardware, pairingId = b64u(randomBytes(16))) {
  const keys = hardware.make(pairingId);
  return { saved: { pairingId, mode: modeOf(keys) }, keys, identity: hardware.made.get(pairingId).identity };
}

/** `authorize: null` is a phone that has no authorization key. */
function softwareKeys({ level = 'secure-enclave', authorize = level } = {}) {
  const made = new Map();
  const hardware = {
    /** The private keys by pairing, for a test that copies or misuses them. */
    made,
    create: async (pairingId) => hardware.make(pairingId),
    /** `create` at once, for a pairing written by hand. */
    make(pairingId) {
      if (made.has(pairingId)) throw new Error('this pairing already has its keys');
      const keys = { identity: newKey(), ...(authorize ? { authorize: newKey() } : {}) };
      made.set(pairingId, keys);
      return {
        identity: spki(keys.identity), level,
        ...(authorize ? { authorize: { key: spki(keys.authorize), level: authorize } } : {})
      };
    },
    async signIdentity(pairingId, data) {
      const keys = made.get(pairingId);
      if (!keys) throw new Error('no keys for this pairing');
      return signWith(keys.identity, data);
    },
    async remove(pairingId) { made.delete(pairingId); }
  };
  return hardware;
}

module.exports = { softwareKeys, pairingKeys, signIn, keySet, newKey, signWith, spki, b64u };
