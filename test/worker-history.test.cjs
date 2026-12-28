'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { withWorkerHistoryEntry, serializeWorkerHistory, parseWorkerHistory, chainCost } = loadTs('src/shared/workerHistory.ts');

const input = (extra = {}) => ({
  workerId: 'worker-a', reqId: 'a', name: 'Temp', job: 'Do it', baseBranch: 'main', hasSlack: false,
  spawnedAt: 1000, tokensUsed: 10, tokenCap: null, result: 'done', ...extra
});
const written = (extra) => {
  const { entry } = withWorkerHistoryEntry([], input(extra), 'id1', 2000);
  return parseWorkerHistory(serializeWorkerHistory([entry]))[0];
};

const KNOWN = {
  modelUsed: 'claude-sonnet-4-6', effortUsed: 'medium', calls: 3,
  tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, usd: 0.12, usdFrom: 'engine'
};
const PLACE = { level: 'routine', why: 'small', chain: 'c1', attempt: 2, stuck: false };

test('A14: a known price and the place survive being written and read', () => {
  const row = written({ ...KNOWN, ...PLACE });
  for (const [key, value] of Object.entries({ ...KNOWN, ...PLACE })) assert.deepEqual(row[key], value, key);
  assert.equal(row.ok, true);
  assert.deepEqual(chainCost([row]), { usd: 0.12, unknown: 0 });
});

test('A14: an unknown price has neither usd nor usdFrom, and is counted', () => {
  const { usd, usdFrom, ...rest } = KNOWN;
  const row = written(rest);
  assert.equal('usd' in row, false);
  assert.equal('usdFrom' in row, false);
  assert.deepEqual(chainCost([row]), { usd: 0, unknown: 1 });
});

test('A14: a mix adds the known and counts the unknown', () => {
  const rows = [written(KNOWN), written({}), written({ ...KNOWN, usd: 0.03, usdFrom: 'list-price' })];
  const sum = chainCost(rows);
  assert.equal(sum.usd.toFixed(2), '0.15');
  assert.equal(sum.unknown, 1);
});

test('A14: an old row loads as it was', () => {
  const old = { id: 'x', ...input(), endedAt: 2000, ok: true, worktree: null };
  const [row] = parseWorkerHistory(JSON.stringify(old));
  assert.deepEqual(row, old);
  assert.deepEqual(chainCost([row]), { usd: 0, unknown: 1 });
});

test('A14: a damaged new field is dropped and the row is kept', () => {
  const damaged = {
    id: 'x', ...input(), endedAt: 2000, ok: true, worktree: null,
    modelUsed: 7, effortUsed: null, calls: -1, tokens: { input: 1, output: 'two' }, usd: 'free', usdFrom: 'engine',
    level: 'extreme', why: {}, chain: 3, attempt: 1.5, stuck: 'yes'
  };
  const [row] = parseWorkerHistory(JSON.stringify(damaged));
  assert.ok(row);
  for (const key of ['modelUsed', 'effortUsed', 'calls', 'tokens', 'usd', 'usdFrom', 'level', 'why', 'chain', 'attempt', 'stuck']) {
    assert.equal(key in row, false, key);
  }
  assert.deepEqual(chainCost([row]), { usd: 0, unknown: 1 });
});

test('a price without its source, or a source without a price, is unknown', () => {
  assert.equal('usd' in written({ usd: 1 }), false);
  assert.equal('usdFrom' in written({ usdFrom: 'engine' }), false);
});

test('a stuck attempt is not ok, though it sent done', () => {
  assert.equal(written({ stuck: true }).ok, false);
  assert.equal(written({ stuck: false }).ok, true);
  assert.equal(written({ result: 'idle' }).ok, false);
});
