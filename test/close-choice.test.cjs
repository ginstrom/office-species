'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { closeChoice, canHide } = loadTs('src/shared/closeChoice.ts');
const ask = (over) => closeChoice({ intent: 'close', running: 2, canAsk: true, canHide: true, always: false, ...over });

test('closing the window asks, unless the person said to always keep working', () => {
  assert.equal(ask(), 'ask');
  assert.equal(ask({ always: true }), 'hide');
});

test('quitting asks whatever was chosen for closing', () => {
  assert.equal(ask({ intent: 'quit' }), 'ask');
  assert.equal(ask({ intent: 'quit', always: true }), 'ask');
});

test('a window that could not be brought back is never hidden', () => {
  assert.equal(ask({ always: true, canHide: false }), 'ask');
  assert.equal(canHide('linux', true), false);
  assert.equal(canHide('win32', true), false);
  assert.equal(canHide('linux', false), true);
  assert.equal(canHide('darwin', true), true);
});

test('nothing is held open with nobody working, or no window to ask in', () => {
  assert.equal(ask({ running: 0, always: true }), 'go');
  assert.equal(ask({ canAsk: false }), 'go');
  assert.equal(ask({ canAsk: false, always: true }), 'go');
});
