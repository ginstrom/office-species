'use strict';
// Lets a phone in the way the relay does, without a relay: an invitation, the phone's key, and the desktop's yes.

const { randomBytes } = require('node:crypto');

const newPhoneKey = () => randomBytes(32).toString('base64url');

/** A phone that asks to be let in, waiting for the desktop. The store's keys are left as they were. */
function askToPair(store, { publicKey = newPhoneKey(), kind = 'ios', check = '042918' } = {}) {
  const keys = store.keys();
  if (!keys.relay) {
    store.setKeys({
      ...keys,
      relay: {
        version: 2, routeId: 'route_test_01', desktopPublicKey: newPhoneKey(), desktopSecretKey: newPhoneKey(),
        desktopToken: 'desktop_token_01', relayOrigin: 'http://127.0.0.1:8787', pwaOrigin: 'http://127.0.0.1:8788'
      }
    });
  }
  store.newInvitation('ticket_test_01', 'en');
  if (!keys.relay) store.setKeys(keys);
  return store.beginCandidate({ publicKey, kind, verificationCode: check });
}

/** A phone already let in. */
const pairPhone = (store, name = 'Phone', phone = {}) => store.confirm(askToPair(store, phone).request, name);

module.exports = { askToPair, pairPhone, newPhoneKey };
