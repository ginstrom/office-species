const test = require('node:test');
const assert = require('node:assert/strict');
const { describe, it, before, beforeEach, after } = test;

describe('group', () => {
  it('adds', () => { assert.equal(1, 2); });
  it('passes', () => {});
  describe('inner', () => {
    it('deep', () => { throw new Error('boom\nsecond line'); });
  });
});

test('parent with passing children fails itself', async (t) => {
  await t.test('child ok', () => {});
  assert.fail('parent broke');
});

test('parent fails only through child', async (t) => {
  await t.test('bad child', () => { assert.ok(false, 'child broke'); });
});

describe('hooked', () => {
  before(() => { throw new Error('before hook broke'); });
  it('never one', () => {});
  it('never two', () => {});
});

describe('each hooked', () => {
  beforeEach(() => { throw new Error('beforeEach broke'); });
  it('victim', () => {});
});

describe('after hooked', () => {
  after(() => { throw new Error('after hook broke'); });
  it('fine', () => {});
});

test('slow', { timeout: 50 }, () => new Promise((r) => setTimeout(r, 500)));
test('later', { todo: true }, () => { assert.fail('todo'); });
test('later with words', { todo: 'not yet # really' }, () => { assert.fail('todo'); });
test('skipped', { skip: true }, () => {});
test('twin', () => { assert.fail('first twin'); });
test('twin', () => { assert.fail('second twin'); });
test('a > b # c "q" \'s\' \\ 日本語', () => { assert.fail('odd name'); });
test('not a todo # TODO', () => { assert.fail('hash'); });
test('coloured \x1b[31mred\x1b[0m', () => { assert.fail('colour'); });
test('logs', () => { console.log('not ok 99 - printed by a test'); console.log('✖ printed (1ms)'); });
test('object diff', () => { assert.deepEqual({ a: 1, b: [1, 2] }, { a: 2, b: [1, 3] }); });
