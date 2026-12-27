'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { readCodexAttempt, parseCodexUsageTail } = loadTs('src/main/codexUsage.ts');
const { AttemptTracker } = loadTs('src/main/attemptUsage.ts');

const context = (model, effort) => JSON.stringify({ timestamp: '2026-12-26T00:00:00Z', type: 'turn_context', payload: { model, effort } });
const usageOf = (input, cached, output, write = 0) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write, output_tokens: output });
const count = (input, cached, output, last, write = 0) => JSON.stringify({
  timestamp: '2026-12-26T00:00:01Z', type: 'event_msg',
  payload: { type: 'token_count', info: { total_token_usage: usageOf(input, cached, output, write), ...(last ? { last_token_usage: usageOf(...last) } : {}) } }
});
const noise = (bytes) => JSON.stringify({ type: 'response_item', payload: { type: 'message', text: 'x'.repeat(bytes) } });

function codexHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md attempt '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions);
  return { home, file: path.join(sessions, 'rollout-2026-a.jsonl') };
}
const write = (file, ...lines) => fs.writeFileSync(file, lines.map((l) => `${l}\n`).join(''));
const summary = (state) => [...state.tally].map(([model, v]) => [model, v.calls, [...v.efforts]]);

test('codex: model and effort from turn_context, one call for each row that raised the total', async (t) => {
  const { home, file } = codexHome(t);
  write(file, context('gpt-5.4-mini', 'low'), count(100, 40, 10), count(100, 40, 10), count(300, 140, 30), count(300, 140, 30));
  const state = await readCodexAttempt(file, home);
  assert.deepEqual(state.tokens, { input: 160, output: 30, cacheRead: 140, cacheWrite: 0 });
  assert.deepEqual(summary(state), [['gpt-5.4-mini', 2, [['low', 2]]]]);
});

test('codex: a file over 1 MiB is counted whole, and a later read goes on from the last', async (t) => {
  const { home, file } = codexHome(t);
  write(file, context('gpt-5.4-mini', 'low'), count(10, 0, 1), noise(1_500_000), count(20, 0, 2));
  const first = await readCodexAttempt(file, home);
  assert.deepEqual(summary(first), [['gpt-5.4-mini', 2, [['low', 2]]]]);
  fs.appendFileSync(file, `${count(30, 0, 3)}\n`);
  const second = await readCodexAttempt(file, home, first);
  assert.deepEqual(summary(second), [['gpt-5.4-mini', 3, [['low', 3]]]]);
  assert.equal(second.tokens.input, 30);
  assert.deepEqual(summary(first), [['gpt-5.4-mini', 2, [['low', 2]]]], 'the earlier answer is not changed');
});

test('codex: a line cut off in the middle is read once it is whole', async (t) => {
  const { home, file } = codexHome(t);
  const late = count(20, 0, 2);
  write(file, context('gpt-5.4-mini', 'low'), count(10, 0, 1));
  fs.appendFileSync(file, late.slice(0, 40));
  const first = await readCodexAttempt(file, home);
  assert.equal(first.tokens.input, 10);
  fs.appendFileSync(file, `${late.slice(40)}\n`);
  const second = await readCodexAttempt(file, home, first);
  assert.equal(second.tokens.input, 20);
  assert.deepEqual(summary(second), [['gpt-5.4-mini', 2, [['low', 2]]]]);
});

test('codex: a path outside the agent\'s sessions is not read', async (t) => {
  const { home } = codexHome(t);
  const outside = path.join(home, 'rollout-outside.jsonl');
  write(outside, context('gpt-5.4-mini', 'low'), count(10, 0, 1));
  assert.equal(await readCodexAttempt(outside, home), null);
  fs.symlinkSync(outside, path.join(home, 'sessions', 'rollout-link.jsonl'));
  assert.equal(await readCodexAttempt(path.join(home, 'sessions', 'rollout-link.jsonl'), home), null);
});

const sample = (extra) => ({
  agentId: 'a', sessionId: 's', ts: 1, input: 1_000_000, output: 100_000, cacheRead: 0, cacheCreation: 0,
  model: 'claude-sonnet-4-6', usd: 0.5, ...extra
});

function tracker(overrides = {}) {
  const clock = { now: 1000 };
  const state = { sample: null, calls: null, figuresAt: -1, home: null };
  const attempts = new AttemptTracker({
    codexHomeFor: () => state.home,
    sample: () => state.sample,
    calls: () => state.calls,
    figuresSince: (_id, since) => state.figuresAt >= since,
    now: () => clock.now,
    ...overrides
  });
  return { attempts, state, clock };
}

test('the engine\'s own cost is taken as it is', () => {
  const { attempts, state } = tracker();
  state.sample = sample({});
  state.calls = { calls: 4, model: 'claude-sonnet-4-6', effort: 'medium', models: 2 };
  assert.deepEqual(attempts.usage('a'), {
    modelUsed: 'claude-sonnet-4-6', effortUsed: 'medium', calls: 4,
    tokens: { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 }, usd: 0.5, usdFrom: 'engine'
  });
});

test('a transcript estimate is priced again from the exact model, or left unknown', () => {
  const { attempts, state } = tracker();
  state.sample = sample({ sessionId: '', usd: 99, oneModel: true });
  assert.equal(attempts.usage('a').usd, 4.5);
  assert.equal(attempts.usage('a').usdFrom, 'list-price');
  state.sample = sample({ sessionId: '', model: 'claude-nova-1', usd: 99, oneModel: true });
  assert.equal('usd' in attempts.usage('a'), false);
});

test('a transcript estimate over two models, or an unknown number, has no price', () => {
  const { attempts, state } = tracker();
  state.sample = sample({ sessionId: '', usd: 99 });
  assert.equal('usd' in attempts.usage('a'), false);
});

test('a zero cost with tokens used is not free, and two models cannot be priced from totals', () => {
  const { attempts, state } = tracker();
  state.sample = sample({ usd: 0, model: 'claude-nova-1' });
  assert.equal('usd' in attempts.usage('a'), false);
  state.sample = sample({ usd: 0 });
  state.calls = { calls: 2, model: 'claude-sonnet-4-6', models: 2 };
  assert.equal('usd' in attempts.usage('a'), false);
});

test('no figures give an empty usage', () => {
  assert.deepEqual(tracker().attempts.usage('a'), {});
});

test('a codex temp is priced on the tokens of its session files', async (t) => {
  const { home, file } = codexHome(t);
  write(file, context('gpt-5.4-mini', 'low'), count(1_000_000, 0, 0, [1_000_000, 0, 0]));
  const { attempts, state } = tracker();
  state.home = home;
  await attempts.noteTranscript('a', file);
  assert.deepEqual(attempts.usage('a'), {
    modelUsed: 'gpt-5.4-mini', effortUsed: 'low', calls: 1,
    tokens: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 0.75, usdFrom: 'list-price'
  });
  attempts.forget('a');
  assert.deepEqual(attempts.usage('a'), {});
});

test('after done, a claude temp waits for its turn to end and for figures that arrive late', () => {
  const { attempts, state, clock } = tracker();
  attempts.noteHook('a', 'PostToolUse');
  assert.equal(attempts.releaseDue('a', 'claude', 1000), false);
  state.figuresAt = 1500;
  assert.equal(attempts.releaseDue('a', 'claude', 1000), false, 'the turn goes on');
  clock.now = 2000;
  attempts.noteHook('a', 'Stop');
  assert.equal(attempts.releaseDue('a', 'claude', 1000), false, 'nothing since the turn ended');
  state.figuresAt = 4000;
  clock.now = 4000;
  assert.equal(attempts.releaseDue('a', 'claude', 1000), true);
});

test('after done, the wait ends within 10 seconds when nothing arrives', () => {
  const { attempts, clock } = tracker();
  // A tick is left over for the figures a killed temp sends as it exits.
  clock.now = 1000 + 7000;
  assert.equal(attempts.releaseDue('a', 'claude', 1000), false);
  clock.now = 1000 + 7500;
  assert.equal(attempts.releaseDue('a', 'claude', 1000), true);
});

test('an engine that reports no figures is not waited for', () => {
  assert.equal(tracker().attempts.releaseDue('a', 'antigravity', 1000), true);
});

test('after done, a codex temp is read again once its turn has ended', async (t) => {
  const { home, file } = codexHome(t);
  write(file, context('gpt-5.4-mini', 'low'), count(10, 0, 1));
  const { attempts, state, clock } = tracker();
  state.home = home;
  await attempts.noteTranscript('a', file);
  clock.now = 2000;
  attempts.noteHook('a', 'Stop');
  fs.appendFileSync(file, `${count(20, 0, 2)}\n`);
  clock.now = 3500;
  assert.equal(attempts.releaseDue('a', 'codex', 1500), false, 'the last row may still be on its way');
  clock.now = 5000;
  assert.equal(attempts.releaseDue('a', 'codex', 1500), false, 'this starts the read');
  await attempts.settled('a');
  assert.equal(attempts.releaseDue('a', 'codex', 1500), true);
  assert.equal(attempts.usage('a').calls, 2);
});

test('codex: cache writes are part of input_tokens, and are not counted twice', () => {
  const tail = parseCodexUsageTail(count(12_000, 4_000, 100, null, 7_000));
  assert.deepEqual([tail.input, tail.cacheRead, tail.cacheCreation, tail.output], [1_000, 4_000, 7_000, 100]);
});

async function codexUsageOf(t, ...lines) {
  const { home, file } = codexHome(t);
  write(file, ...lines);
  const { attempts, state } = tracker();
  state.home = home;
  await attempts.noteTranscript('a', file);
  return attempts.usage('a');
}

test('codex: each call is priced at its own prompt length', async (t) => {
  // gpt-5.5: $5/M in and $30/M out; over 272K, double in and half again out.
  const usage = await codexUsageOf(t, context('gpt-5.5', 'low'),
    count(100_000, 0, 1_000, [100_000, 0, 1_000]),
    count(400_000, 0, 2_000, [300_000, 0, 1_000]));
  assert.equal(usage.usdFrom, 'list-price');
  assert.equal(usage.usd.toFixed(3), (0.5 + 0.03 + 3 + 0.045).toFixed(3));
  assert.equal(usage.calls, 2);
});

test('codex: calls to two models are each priced with their own row', async (t) => {
  const usage = await codexUsageOf(t, context('gpt-5.4-mini', 'low'), count(1_000_000, 0, 0, [1_000_000, 0, 0]),
    context('gpt-5.4-nano', 'low'), count(2_000_000, 0, 0, [1_000_000, 0, 0]));
  // Both prompts are over no long-context limit: these models have none.
  assert.equal(usage.usd.toFixed(2), '0.95');
});

test('codex: a call that cannot be priced leaves the whole cost unknown', async (t) => {
  for (const lines of [
    [context('gpt-5.4-mini', 'low'), count(100, 0, 1)],
    [context('gpt-5.4-mini', 'low'), count(900, 0, 9, [100, 0, 1])],
    [context('gpt-nova', 'low'), count(100, 0, 1, [100, 0, 1])]
  ]) {
    const usage = await codexUsageOf(t, ...lines);
    assert.equal('usd' in usage, false);
    assert.ok(usage.tokens);
  }
});

test('a claude temp killed in mid turn is torn down once its exit has had time to send the last figures', () => {
  const { attempts, clock } = tracker();
  attempts.noteHook('a', 'PostToolUse');
  clock.now = 10_000;
  assert.equal(attempts.lastFiguresIn('a', 'claude', 10_000), false);
  clock.now = 11_199;
  assert.equal(attempts.lastFiguresIn('a', 'claude', 10_000), false);
  clock.now = 11_200;
  assert.equal(attempts.lastFiguresIn('a', 'claude', 10_000), true);
});

test('a temp whose turn ended and whose figures are in is torn down at once, as is one that reports none', () => {
  const { attempts, state, clock } = tracker();
  clock.now = 2000;
  attempts.noteHook('a', 'Stop');
  assert.equal(attempts.lastFiguresIn('a', 'claude', 2000), false, 'nothing since the turn ended');
  state.figuresAt = 2500;
  assert.equal(attempts.lastFiguresIn('a', 'claude', 2500), true);
  assert.equal(attempts.lastFiguresIn('b', 'antigravity', 2500), true);
});

test('a codex temp killed in mid turn has its session files read once more', async (t) => {
  const { home, file } = codexHome(t);
  write(file, context('gpt-5.4-mini', 'low'), count(10, 0, 1));
  const { attempts, state, clock } = tracker();
  state.home = home;
  await attempts.noteTranscript('a', file);
  fs.appendFileSync(file, `${count(20, 0, 2)}\n`);
  clock.now = 4000;
  assert.equal(attempts.lastFiguresIn('a', 'codex', 1500), false, 'this starts the read');
  await attempts.settled('a');
  assert.equal(attempts.lastFiguresIn('a', 'codex', 1500), true);
  assert.equal(attempts.usage('a').calls, 2);
});
