'use strict';
// A phone's hardware keys, in software on Node's crypto (`PhoneKeysPort`). It claims whatever levels a test names.

const { createPublicKey, generateKeyPairSync, sign } = require('node:crypto');

const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const spki = (key) => b64u(createPublicKey(key).export({ format: 'der', type: 'spki' }));
const newKey = (namedCurve = 'P-256') => generateKeyPairSync('ec', { namedCurve }).privateKey;
/** ECDSA with SHA-256, as DER: what both phones' hardware gives. */
const signWith = (key, data) => new Uint8Array(sign('sha256', data, { key, dsaEncoding: 'der' }));

/** `authorize: null` is a phone that has no authorization key. */
function softwareKeys({ level = 'secure-enclave', authorize = level } = {}) {
  const made = new Map();
  return {
    /** The private keys by pairing, for a test that copies or misuses them. */
    made,
    async create(pairingId) {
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
}

module.exports = { softwareKeys, newKey, signWith, spki, b64u };
