'use strict';
// What Settings → スマホ decides by itself (components/settings/phoneSteps.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  needsInviteCode,
  canShowPairQr,
  defaultReplaceId,
  replaceOptions,
  isPairingExpired,
  formatVerificationCode,
  problemOf,
  staleProblem
} = loadTs('src/renderer/src/components/settings/phoneSteps.ts');

test('invite code is required only on first enable before registration', () => {
  assert.equal(needsInviteCode({ on: false, registered: false }), true);
  assert.equal(needsInviteCode({ on: false, registered: true }), false);
  assert.equal(needsInviteCode({ on: true, registered: true }), false);
});

test('QR pairing can only show when enabled, sealed, not an extra floor, and not waiting for confirm', () => {
  assert.equal(canShowPairQr({ floor: false, sealing: 'ready', on: true, waiting: null }), true);
  assert.equal(canShowPairQr({ floor: true, sealing: 'ready', on: true, waiting: null }), false);
  assert.equal(canShowPairQr({ floor: false, sealing: 'no-sealing', on: true, waiting: null }), false);
  assert.equal(canShowPairQr({ floor: false, sealing: 'ready', on: false, waiting: null }), false);
  assert.equal(canShowPairQr({ floor: false, sealing: 'ready', on: true, waiting: { request: 'r' } }), false);
});

test('replace selector offers optional replacement below cap and requires one at the 5-phone cap', () => {
  const one = [{ id: 'p1', name: 'Phone 1' }];
  assert.equal(defaultReplaceId([], 5), '');
  assert.equal(defaultReplaceId(one, 5), '');
  assert.deepEqual(replaceOptions(one, 5), { mustReplace: false, choices: one });

  const five = Array.from({ length: 5 }, (_, i) => ({ id: `p${i + 1}`, name: `Phone ${i + 1}` }));
  assert.equal(defaultReplaceId(five, 5), 'p1');
  assert.deepEqual(replaceOptions(five, 5), { mustReplace: true, choices: five });
});

test('pairing QR expiry and verification code formatting', () => {
  assert.equal(isPairingExpired(null, 1000), false);
  assert.equal(isPairingExpired({ url: 'u', qr: 'q', until: 2000 }, 1999), false);
  assert.equal(isPairingExpired({ url: 'u', qr: 'q', until: 2000 }, 2000), true);
  assert.equal(formatVerificationCode('123456'), '123 456');
  assert.equal(formatVerificationCode('1234'), '1234');
});

test('a problem is there to show whether or not the switch is on', () => {
  assert.equal(problemOf('not-saved', { error: undefined }), 'not-saved');
  assert.equal(problemOf(null, { error: 'damaged' }), 'damaged');
  assert.equal(problemOf(null, {}), null);
});

test('an answered problem goes when the state that had it no longer does', () => {
  assert.equal(staleProblem('not-saved', 'not-saved', undefined), null);
  assert.equal(staleProblem('not-saved', 'not-saved', 'not-saved'), 'not-saved');
  // One the state never carried stays until the person does something else.
  assert.equal(staleProblem('invalid-invite', undefined, undefined), 'invalid-invite');
  assert.equal(staleProblem(null, 'damaged', undefined), null);
});
