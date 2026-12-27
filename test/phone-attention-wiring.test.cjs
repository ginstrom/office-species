'use strict';
// How main's parts reach core/attention.ts (phone-03): src/main/attention.ts, with stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { startAttention } = loadTs('src/main/attention.ts');

function app(t) {
  const sent = [];
  const lines = [];
  const on = {};
  const handle = {};
  t.mock.timers.enable({ apis: ['setInterval'] });
  const attention = startAttention({
    ipcMain: { on: (c, f) => { on[c] = f; }, handle: (c, f) => { handle[c] = f; } },
    hive: { registry: () => ({ agents: { pig: { provider: 'claude' } } }), tasks: () => ({ tasks: [] }) },
    jobs: () => [],
    lastOutputAt: () => undefined,
    send: (channel, now) => sent.push([channel, now.people]),
    tray: (line) => lines.push(line)
  });
  attention.noteTerminal('pig', true);
  return { attention, sent, lines, screen: (...a) => on['attention:screen']({}, ...a), now: () => handle['attention:now']() };
}
const PERMISSION = { notificationType: 'permission_prompt' };

test('only a known screen reading from the window is taken, and the tray and windows hear', (t) => {
  const a = app(t);
  for (const bad of [[1, 'waiting'], ['pig', 'looping'], ['pig', 7], [undefined, undefined]]) a.screen(...bad);
  assert.equal(a.now().people, 0);
  a.screen('pig', 'waiting');
  assert.equal(a.now().people, 1);
  assert.deepEqual(a.lines.at(-1), { working: 0, needYou: 1, jobs: 0 });
  assert.deepEqual(a.sent.at(-1), ['attention:changed', 1]);
});

test("only the queue's message that went counts as delivered", (t) => {
  const a = app(t);
  const typed = (source, result) => a.attention.typed('pig', source, 'Do it', result);
  typed('seed', { outcome: 'submitted' });
  for (const outcome of ['held', 'stuck', 'gone']) typed('queue', { outcome });
  typed('queue', { outcome: 'unconfirmed', moved: true });
  a.attention.typed(undefined, 'queue', 'Do it', { outcome: 'submitted' });
  assert.equal(a.now().agents.pig, 'idle');
  typed('queue', { outcome: 'unconfirmed' });
  assert.equal(a.now().agents.pig, 'working');
});

test('a torn down terminal, unless another one still runs the agent', (t) => {
  const a = app(t);
  a.attention.terminalGone('pig', ['pig']);
  assert.equal(a.now().agents.pig, 'idle');
  a.attention.noteBreaker('pig', 'stopped');
  a.attention.terminalGone('pig', []);
  assert.equal(a.now().agents.pig, 'gone');
  assert.equal(a.now().people, 1, 'a guardrail stop still needs somebody');
  a.attention.noteExit('pig');
  assert.equal(a.now().people, 0, "the process's own end doesn't");
});

test('a window that loads again starts over, a move inside the page does not', (t) => {
  const a = app(t);
  a.attention.noteHook('pig', 'Notification', PERMISSION);
  a.attention.navigated({ isMainFrame: false, isSameDocument: false });
  a.attention.navigated({ isMainFrame: true, isSameDocument: true });
  assert.equal(a.now().people, 1);
  a.attention.navigated({ isMainFrame: true, isSameDocument: false });
  assert.equal(a.now().people, 0);
});
