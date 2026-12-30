'use strict';
// A quit or a close while the page is still loading (src/main/closeQuestion.ts, issue #72).
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { CloseQuestion, PAGE_WAIT_MS } = loadTs('src/main/closeQuestion.ts');

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = {};
  const asked = [];
  const q = new CloseQuestion();
  return { q, page, asked, hold: (what = 'quit') => q.hold(page, () => asked.push(what)), wait: (ms) => t.mock.timers.tick(ms) };
}

test('a page that listens is asked at once', (t) => {
  const { q, page, asked, hold, wait } = setup(t);
  q.heard(page, true);
  assert.equal(hold(), false);
  wait(PAGE_WAIT_MS * 2);
  assert.deepEqual(asked, []);
  assert.equal(q.canAnswer(page), true);
});

test('a quit after a crash waits for the new page, and is asked once', (t) => {
  const { q, page, asked, hold, wait } = setup(t);
  q.heard(page, true);
  q.lost(page);
  assert.equal(hold(), true);
  wait(PAGE_WAIT_MS - 1);
  assert.deepEqual(asked, []);
  q.heard(page, true);
  assert.deepEqual(asked, ['quit']);
  assert.equal(hold(), false, 'the page is listening by then');
  wait(PAGE_WAIT_MS * 2);
  assert.deepEqual(asked, ['quit']);
  assert.equal(q.canAnswer(page), true);
});

test('a page that never listens does not hold the app open', (t) => {
  const { q, page, asked, hold, wait } = setup(t);
  hold();
  wait(PAGE_WAIT_MS - 1);
  assert.equal(q.canAnswer(page), true);
  wait(1);
  assert.deepEqual(asked, ['quit']);
  assert.equal(q.canAnswer(page), false);
  q.heard(page, true);
  assert.equal(q.canAnswer(page), true, 'it came back after all');
  assert.deepEqual(asked, ['quit']);
});

test('asked twice, the last one counts, and the wait is no longer', (t) => {
  const { asked, hold, wait } = setup(t);
  hold('close');
  wait(PAGE_WAIT_MS - 1);
  hold('quit');
  wait(1);
  assert.deepEqual(asked, ['quit']);
});

test('a second crash keeps the question, and a page that stopped listening is not asked', (t) => {
  const { q, page, asked, hold } = setup(t);
  q.heard(page, true);
  q.heard(page, false);
  assert.equal(hold(), true);
  q.lost(page);
  q.heard(page, true);
  assert.deepEqual(asked, ['quit']);
});

test('a page that is up but cannot ask is told apart from one that is loading', (t) => {
  const { q, page } = setup(t);
  assert.equal(q.isMute(page), false);
  q.heard(page, true);
  q.heard(page, false);
  assert.equal(q.isMute(page), true);
  q.lost(page);
  assert.equal(q.isMute(page), false, 'another page is on its way');
  q.heard(page, false);
  q.heard(page, true);
  assert.equal(q.isMute(page), false);
});

test('a closed window is asked nothing more, and one page says nothing for another', (t) => {
  const { q, page, asked, hold, wait } = setup(t);
  hold();
  q.heard({}, true);
  assert.deepEqual(asked, []);
  q.forget(page);
  wait(PAGE_WAIT_MS);
  assert.deepEqual(asked, []);
});
