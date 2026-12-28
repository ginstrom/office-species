const test = require('node:test');
const assert = require('node:assert/strict');
const { describe, it } = test;

test('row a\nb', () => { assert.fail('first row'); });
describe('suite\nof two', () => {
  it('inside\nit', () => { assert.fail('inside'); });
});
test('writes first', (t) => { process.stdout.write('progress: '); });
describe('after text', () => {
  it('nested', () => { assert.fail('nested no'); });
});
test('last', () => { assert.fail('last one'); });
