'use strict';
// Lets a phone in the way the relay does, without a relay: an invitation, the phone's key, and the desktop's yes.

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const loadTs = require('./load-ts.cjs');
const { readInvitation } = loadTs('src/shared/phone/relayProtocol.ts');
const { keySet } = require('./phone-keys.cjs');

const newPhoneKey = () => randomBytes(32).toString('base64url');

/** A phone that asks to be let in, waiting for the desktop. The store's keys are left as they were. */
function askToPair(store, { publicKey = newPhoneKey(), kind = 'ios', check = '042918', keys: hardware = keySet() } = {}) {
  const keys = store.keys();
  if (!keys.relay) {
    store.setKeys({
      ...keys,
      relay: {
        version: 3, routeId: 'route_test_01', desktopPublicKey: newPhoneKey(), desktopSecretKey: newPhoneKey(),
        desktopToken: 'desktop_token_01', relayOrigin: 'http://127.0.0.1:8787'
      }
    });
  }
  store.newInvitation('ticket_test_01', 'en');
  if (!keys.relay) store.setKeys(keys);
  return store.beginCandidate({ publicKey, kind, verificationCode: check, keys: hardware });
}

/** A phone already let in. */
const pairPhone = (store, name = 'Phone', phone = {}) => store.confirm(askToPair(store, phone).request, name);

/** What a phone's scanner reads in the QR code of a desktop on a relay on this computer. */
function scan(text) {
  const read = readInvitation(text, 'd');
  assert.equal(read.ok, true, read.why);
  return read.value;
}

module.exports = { askToPair, pairPhone, newPhoneKey, scan };
