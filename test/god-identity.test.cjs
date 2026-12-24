'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { defaultGodName, resolveGodName } = loadTs('src/shared/godIdentity.ts');

test('a persisted rename wins over the default', () => {
  assert.equal(resolveGodName('Savvas'), 'Savvas');
  assert.equal(resolveGodName('  Savvas  '), 'Savvas'); // trimmed, like renameAgent() trims on write
});

test('nothing persisted yet falls back to the default', () => {
  assert.equal(resolveGodName(undefined), defaultGodName());
  assert.equal(resolveGodName(null), defaultGodName());
  assert.equal(resolveGodName(''), defaultGodName());
  assert.equal(resolveGodName('   '), defaultGodName()); // whitespace-only is not a real name
});
