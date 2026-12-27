'use strict';

/**
 * The rules behind the level table, the Temps tab and the Finished list
 * (cost-13, src/shared/tempScreens.ts).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { levelRow, withRow, withModel, withEffort, loadChoices, finishedGroups, costLine, ranOn, resultKey, totalTokens, sameModelName } = loadTs('src/shared/tempScreens.ts');

const model = (id, efforts, more = {}) => ({ id, label: id.toUpperCase(), efforts, ...more });
const engine = (models) => ({ engine: 'claude', source: 'engine', models, readAt: 0 });
const CLAUDE = engine([model('opus', ['low', 'high', 'xhigh'], { resolved: 'claude-opus-5-6' }), model('sonnet', ['low', 'high'], { isDefault: true }), model('haiku', [])]);
const row = (level, config = {}, catalog = CLAUDE, engineName = 'claude', normal = 'opus') => levelRow(engineName, level, { allowed: 'normal', ...config }, normal, catalog);

// ─── The table ───────────────────────────────────────────────────────────────

test('with no saved row: the defaults, and Claude\'s normal is today\'s', () => {
  assert.deepEqual(row('routine'), { saved: false, model: 'haiku', effort: '', efforts: [], unlisted: false });
  assert.deepEqual(row('hard'), { saved: false, model: 'opus', effort: 'xhigh', efforts: ['low', 'high', 'xhigh'], unlisted: false });
  assert.deepEqual(row('normal'), { saved: false, sameAsNow: true, model: 'opus', effort: '', efforts: ['low', 'high', 'xhigh'], unlisted: false });
  // Codex's normal is the engine's own, which is today's.
  assert.deepEqual(row('normal', {}, null, 'codex', undefined), { saved: false, model: '', effort: '', efforts: [], unlisted: false });
});

test('a saved empty row is the engine\'s own, with the efforts of its default model', () => {
  assert.deepEqual(row('normal', { claude: { normal: {} } }), { saved: true, model: '', effort: '', efforts: ['low', 'high'], unlisted: false });
});

test('an effort the model does not take shows the one that will be used', () => {
  assert.deepEqual(row('hard', { claude: { hard: { model: 'sonnet', effort: 'xhigh' } } }),
    { saved: true, model: 'sonnet', effort: 'high', savedEffort: 'xhigh', efforts: ['low', 'high'], unlisted: false });
  // None lower: the model's own.
  assert.equal(row('hard', { claude: { hard: { model: 'haiku', effort: 'xhigh' } } }).effort, '');
});

test('a saved model is shown by the ID in the list, and one that isn\'t listed stays, marked', () => {
  assert.equal(row('hard', { claude: { hard: { model: 'claude-opus-5-6' } } }).model, 'opus');
  assert.deepEqual(row('hard', { claude: { hard: { model: 'fable', effort: 'high' } } }),
    { saved: true, model: 'fable', effort: 'high', efforts: ['high'], unlisted: true });
});

test('when the engine could not be checked: only its own effort, and a saved one stays', () => {
  const app = { engine: 'claude', source: 'app', models: [model('opus', [])], readAt: 0 };
  assert.deepEqual(row('routine', {}, app).efforts, []);
  assert.deepEqual(row('hard', {}, app), { saved: false, model: 'opus', effort: 'xhigh', efforts: ['xhigh'], unlisted: false });
});

test('a row is saved, or removed to go back to its default', () => {
  const saved = withRow({ allowed: 'hard' }, 'codex', 'hard', { model: 'gpt-x', effort: '' });
  assert.deepEqual(saved, { allowed: 'hard', codex: { hard: { model: 'gpt-x' } } });
  assert.deepEqual(withRow(saved, 'codex', 'hard', {}), { allowed: 'hard', codex: { hard: {} } });
  assert.deepEqual(withRow(saved, 'codex', 'hard', null), { allowed: 'hard' });
});

test('changing only the effort keeps the model as it was saved', () => {
  for (const saved of ['claude-opus-5-6', 'opus[1m]', 'not-listed']) {
    const config = { allowed: 'normal', claude: { hard: { model: saved, effort: 'high' } } };
    assert.deepEqual(withEffort(config, 'claude', 'hard', 'opus', 'low').claude.hard, { model: saved, effort: 'low' });
    assert.deepEqual(withEffort(config, 'claude', 'hard', 'opus', '').claude.hard, { model: saved });
  }
  // With no saved row, the model the row shows is the one saved.
  assert.deepEqual(withEffort({ allowed: 'normal' }, 'claude', 'normal', 'claude-opus-5-6[1m]', 'low').claude.normal, { model: 'claude-opus-5-6[1m]', effort: 'low' });
  assert.deepEqual(withEffort({ allowed: 'normal' }, 'codex', 'hard', undefined, 'low').codex.hard, { effort: 'low' });
});

test('changing the model keeps the saved effort, also one the model does not take', () => {
  const config = { allowed: 'normal', claude: { hard: { model: 'opus', effort: 'xhigh' } } };
  assert.deepEqual(withModel(config, 'claude', 'hard', 'opus', 'sonnet').claude.hard, { model: 'sonnet', effort: 'xhigh' });
});

test('a list that cannot be fetched is one that could not be checked, not one still coming', async () => {
  const fails = async () => { throw new Error('no handler'); };
  assert.deepEqual(await loadChoices(fails, fails), { catalogs: [], tools: undefined });
  assert.deepEqual(await loadChoices(async () => [CLAUDE], fails), { catalogs: [CLAUDE], tools: undefined });
  assert.deepEqual(await loadChoices(fails, async () => []), { catalogs: [], tools: [] });
});

// ─── Finished temps ──────────────────────────────────────────────────────────

const done = (id, more = {}) => ({ id, workerId: `worker-${id}`, result: 'done', spawnedAt: 0, endedAt: 1000, tokensUsed: 0, job: id, ...more });

test('newest first, attempts at a job together and in order, with other rows between them', () => {
  const rows = [done('c-a2', { chain: 'c', attempt: 2 }), done('x'), done('c', { chain: 'c', attempt: 1 }), done('pinned')];
  const { groups, more } = finishedGroups(rows, 50);
  assert.deepEqual(groups.map((g) => g.map((r) => r.id)), [['c', 'c-a2'], ['x'], ['pinned']]);
  assert.equal(more, false);
});

test('a later job under an ID used before is its own group', () => {
  const rows = [done('new', { chain: 'c', attempt: 1 }), done('old2', { chain: 'c', attempt: 2 }), done('old1', { chain: 'c', attempt: 1 })];
  assert.deepEqual(finishedGroups(rows, 50).groups.map((g) => g.map((r) => r.id)), [['new'], ['old1', 'old2']]);
});

test('50 jobs at a time, and a chain is never cut', () => {
  const rows = [done('a'), done('b2', { chain: 'b', attempt: 2 }), done('c'), done('b1', { chain: 'b', attempt: 1 })];
  const some = finishedGroups(rows, 2);
  assert.deepEqual(some.groups.map((g) => g.map((r) => r.id)), [['a'], ['b1', 'b2']]);
  assert.equal(some.more, true);
});

test('the cost: known, under a cent, unknown, and mixed', () => {
  const cost = (...usd) => costLine(usd.map((u) => (u === undefined ? {} : { usd: u })));
  assert.deepEqual(cost(0.1, 0.02), { kind: 'exact', usd: 0.12000000000000001, unknown: 0 });
  assert.equal(cost(0.004).kind, 'under');
  assert.equal(cost(0).kind, 'under');
  assert.deepEqual(cost(undefined), { kind: 'unknown', usd: 0, unknown: 1 });
  assert.equal(cost(undefined, undefined).kind, 'unknown');
  assert.deepEqual(cost(0.12, undefined), { kind: 'atLeast', usd: 0.12, unknown: 1 });
  assert.equal(cost(0.001, undefined, undefined).kind, 'atLeastUnder');
});

test('what a finished temp ran on, and what was asked for when that differs', () => {
  assert.deepEqual(ranOn({ model: 'haiku', effort: 'medium', modelUsed: 'claude-haiku-5-5-20261001', effortUsed: 'medium' }),
    { model: 'claude-haiku-5-5-20261001', effort: 'medium' });
  assert.deepEqual(ranOn({ model: 'opus', effort: 'xhigh', modelUsed: 'claude-sonnet-5-6', effortUsed: 'high' }),
    { model: 'claude-sonnet-5-6', effort: 'high', askedModel: 'opus', askedEffort: 'xhigh' });
  // An old row has only what was asked for, and an older one nothing.
  assert.deepEqual(ranOn({ model: 'opus' }), { model: 'opus' });
  assert.deepEqual(ranOn({}), {});
});

test('one model under its alias, its ID and its long context', () => {
  assert.ok(sameModelName('opus', 'claude-opus-5-6'));
  assert.ok(sameModelName('opus[1m]', 'claude-opus-5-6[1m]'));
  assert.ok(sameModelName('claude-haiku-5-5', 'claude-haiku-5-5-20261001'));
  assert.ok(!sameModelName('gpt-6', 'gpt-6-astra'));
  assert.ok(!sameModelName('claude-opus-5', 'claude-opus-5-6'));
});

test('the result in one word, and the tokens of an old row', () => {
  assert.equal(resultKey(done('a', { stuck: true })), 'stuck');
  assert.equal(resultKey(done('a', { result: 'token-cap' })), 'tokenCap');
  assert.equal(resultKey(done('a', { result: 'exited' })), 'exited');
  assert.equal(totalTokens(done('a', { tokensUsed: 12 })), 12);
  assert.equal(totalTokens(done('a', { tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } })), 10);
});
