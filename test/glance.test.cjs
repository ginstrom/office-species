'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { glance } = loadTs('src/shared/glance.ts');
const job = (state, ...pieces) => ({ id: 'job-1', state, pieces });

test('counts who is working, who is stopped, and the jobs still open', () => {
  const agents = [['a', 'working'], ['b', 'thinking'], ['c', 'idle'], ['d', 'waiting'], ['e', 'blocked'], ['f', 'sleeping']].map(([id, status]) => ({ id, status }));
  assert.deepEqual(glance(agents, [job('open'), job('delivered')]), { working: 2, needYou: 2, jobs: 1 });
});

test('a question on the board counts once, whatever its owner is doing now', () => {
  const asks = { id: 'job-1.1', owner: 'a', state: 'blocked', question: true };
  assert.deepEqual(glance([{ id: 'a', status: 'idle' }], [job('open', asks)]), { working: 0, needYou: 1, jobs: 1 });
  assert.deepEqual(glance([{ id: 'a', status: 'waiting' }], [job('open', asks)]), { working: 0, needYou: 1, jobs: 1 });
  assert.equal(glance([{ id: 'a', status: 'working' }], [job('open', asks)]).working, 0);
  assert.equal(glance([], [job('delivered', asks)]).needYou, 0);
});
