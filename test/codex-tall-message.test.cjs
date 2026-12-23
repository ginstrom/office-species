'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { codexScreenVerdict, codexStillPending } = loadTs('src/shared/codexScreen.ts');

// Codex 0.179.0 in a 56x21 terminal: the message fills the screen, its first
// rows and the status line are both scrolled off.
const tall = [
  '', '› thread: conv-965aeb', '  subject: Build wc.js', '  body:', '  > Build it. I handle cards.', '',
  '  Act autonomously; only message god if', '  you genuinely need a decision.', ''
];
const text = 'subject: Build wc.js\nbody:\n> Build it. I handle cards.\n\nAct autonomously; only message god if you genuinely need a decision.';

test('a message taller than the terminal may be sent', () => {
  assert.deepEqual(codexScreenVerdict(tall, 'press', text), { ok: true, reason: 'prompt' });
  assert.equal(codexStillPending(tall, text), true);
});

test('a tall message with something typed after it is still held', () => {
  const more = [...tall.slice(0, -1), '  wait, one more thing', ''];
  assert.equal(codexScreenVerdict(more, 'press', text).ok, false);
});

test('a tall message of someone else is still held, and never typed over', () => {
  assert.equal(codexScreenVerdict(tall, 'press', 'Handle the existing task only').ok, false);
  assert.equal(codexScreenVerdict(tall, 'type').ok, false);
});
