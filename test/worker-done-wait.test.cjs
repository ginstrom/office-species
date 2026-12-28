'use strict';

// The tick that ends temps, taken out of index.ts by name, with the real AttemptTracker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const { AttemptTracker } = loadTs('src/main/attemptUsage.ts');

const source = ts.createSourceFile('index.ts', fs.readFileSync(path.join(__dirname, '../src/main/index.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
const node = source.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'ephemeralWorkerTick');
assert.ok(node, 'production function ephemeralWorkerTick must exist');
const output = ts.transpileModule(node.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function floor(t, { provider = 'claude' } = {}) {
  let now = 100_000;
  let figuresAt = -1;
  t.mock.method(Date, 'now', () => now);
  const rec = { workerId: 'worker-a', reqId: 'a', from: 'god', provider, spawnedAt: 1, tokenCap: 1 };
  const liveWorkers = new Map([[rec.workerId, rec]]);
  const attempts = new AttemptTracker({
    codexHomeFor: () => null, sample: () => null, calls: () => null,
    figuresSince: (_id, since) => figuresAt >= since
  });
  const counts = { finished: 0, settled: 0, kills: 0, rows: [] };
  let done = { body: 'All done', at: 1 };
  const deps = {
    workerTickRunning: false, liveWorkers, attempts,
    levelChains: { done: () => false, first: (id) => id, climbing: () => false, folds: () => false, stop: () => {}, tornDown: () => {}, settled: () => {} },
    runWatch: { tick: () => {}, idleFor: (_id, quietMs) => quietMs },
    readConfig: () => ({ orchestratorMaySpawn: false }),
    workerSignaledDone: () => done,
    onTempFinished: () => { counts.finished += 1; }, hive: { noteFinished: () => {}, settleInbox: () => { counts.settled += 1; return { moved: 0, kept: 0, unanswered: [] }; } },
    worktreePaths: new Map(), noteCloneSource: () => {}, informTempAsker: () => {},
    workerTokensUsed: () => 1_000_000,
    ptyManager: { kill: () => { counts.kills += 1; }, idleFor: () => 60 * 60_000 },
    teardownPty: (id) => { counts.rows.push(liveWorkers.get(id).result); liveWorkers.delete(id); },
    resolveMaxTempsPerAgent: () => 0, tempQueues: () => [], startAnswered: async () => {}, sendUnansweredInboundToOrchestrator: () => {}, preservedWorktrees: new Map(),
    lastGcSweepAt: 0, GC_SWEEP_MS: 60_000, gcPreservedWorktrees: async () => {},
    console: { log: () => {}, warn: () => {}, error: (...args) => assert.fail(args.join(' ')) }
  };
  const tick = new Function(...Object.keys(deps), `${output}\nreturn ephemeralWorkerTick;`)(...Object.values(deps));
  return {
    tick, rec, liveWorkers, attempts, counts,
    at: (ms) => { now = ms; },
    figures: (ms) => { figuresAt = ms; },
    quiet: () => { done = null; }
  };
}

test('a finished temp is kept for late figures: not idle, not over its cap, its done handled once', async (t) => {
  const f = floor(t);
  await f.tick();
  assert.equal(f.counts.kills, 0);
  f.at(101_500);
  f.attempts.noteHook('worker-a', 'Stop');
  await f.tick();
  assert.equal(f.counts.kills, 0);
  assert.equal(f.rec.releasing, undefined, 'a person\'s Stop still works');
  f.figures(103_000);
  f.at(103_000);
  await f.tick();
  assert.deepEqual(f.counts, { finished: 1, settled: 1, kills: 1, rows: ['done'] });
  assert.equal(f.liveWorkers.size, 0);
});

test('with nothing arriving the wait ends within 10 seconds and the slot is freed', async (t) => {
  const f = floor(t);
  for (let ms = 100_000; ms <= 110_000; ms += 1500) { f.at(ms); await f.tick(); }
  assert.deepEqual(f.counts.rows, ['done']);
  assert.equal(f.liveWorkers.size, 0);
});

test('an engine that reports no figures is stopped at once', async (t) => {
  const f = floor(t, { provider: 'antigravity' });
  await f.tick();
  assert.deepEqual(f.counts, { finished: 1, settled: 1, kills: 1, rows: ['done'] });
});
