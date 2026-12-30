'use strict';

// From a temp's `done` to its history row: the tick, teardownPty, recordWorkerTeardown and a
// person's Stop taken out of index.ts, with the real AttemptTracker, collector and row builder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const { AttemptTracker } = loadTs('src/main/attemptUsage.ts');
const { TelemetryCollector } = loadTs('src/main/telemetry.ts');
const { withWorkerHistoryEntry } = loadTs('src/shared/workerHistory.ts');
const { PERSON_ENDS, RESPAWNING } = loadTs('src/shared/worktreeFate.ts');

const text = fs.readFileSync(path.join(__dirname, '../src/main/index.ts'), 'utf8');
const source = ts.createSourceFile('index.ts', text, ts.ScriptTarget.Latest, true);
const declared = (name) => {
  const node = source.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name);
  assert.ok(node, `production function ${name} must exist`);
  return node.getText(source);
};
const stopHandler = source.statements
  .map((n) => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) ? n.expression : null)
  .find((c) => c?.arguments[0]?.getText(source) === '\'workers:stop\'').arguments[1].getText(source);
const quitHandler = source.statements
  .map((n) => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) ? n.expression : null)
  .find((c) => c?.arguments[0]?.getText(source) === '\'will-quit\'' && c.arguments[1].getText(source).includes('analyticsFlushed'))
  .arguments[1].getText(source);
const code = ['ephemeralWorkerTick', 'teardownPty', 'recordWorkerTeardown', 'endFinishedTemps'].map(declared).join('\n')
  + `\nconst stopWorker = ${stopHandler};\nlet analyticsFlushed = false;\nconst willQuit = ${quitHandler};`;
const output = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const attr = (key, value) => ({ key, value: { stringValue: value } });
const resource = { attributes: [attr('agent.id', 'worker-a')] };

function floor(t) {
  let now = 100_000;
  t.mock.method(Date, 'now', () => now);
  const telemetry = new TelemetryCollector();
  const attempts = new AttemptTracker({
    codexHomeFor: () => null,
    sample: (id) => telemetry.getAgentUsage(id),
    calls: (id) => telemetry.getAgentCalls(id),
    figuresSince: (id, since) => telemetry.figuresSince(id, since)
  });
  const rec = { workerId: 'worker-a', reqId: 'a', name: 'Temp', job: 'Do it', from: 'god', provider: 'claude', baseBranch: 'main', spawnedAt: 1 };
  const liveWorkers = new Map([[rec.workerId, rec]]);
  const rows = [], kills = [], finished = new Set(), quit = {};
  const forget = { forget: () => {} };
  const deps = {
    workerTickRunning: false, liveWorkers, attempts, telemetry, PERSON_ENDS, RESPAWNING,
    levelChains: { done: () => false, first: (id) => id, climbing: () => false, folds: () => false, stop: () => {}, tornDown: () => {}, settled: () => {} },
    readConfig: () => ({ orchestratorMaySpawn: false }),
    workerSignaledDone: () => ({ body: 'All done', at: 1 }),
    onTempFinished: () => {}, noteCloneSource: () => {}, informTempAsker: () => {},
    hive: {
      settleInbox: () => ({ moved: 0, kept: 0, unanswered: [] }), noteFinished: (id) => finished.add(id),
      enabled: () => false, stopProxyBridge: () => {},
      drainCommitsForQuit: async () => { quit.rowsAtDrain = rows.length; return true; }, appendLog: () => {}
    },
    exitWhenGone: async () => {}, analytics: { endSession: async () => {} }, commandsStopped: Promise.resolve(),
    worktreePaths: new Map(), worktreeOrigins: new Map(), plainCloneFolders: new Map(),
    ptyToAgent: new Map([['worker-a', 'worker-a']]), ptyOwners: new Map(), endedAgents: new Map(),
    codexDaemons: { stop: async () => {}, stopAll: async () => {} }, phone: { stop: async () => {} }, brokerGrants: { release: () => {} },
    loginWatcher: forget, workerWake: forget, wakeFiling: forget, switchClear: forget, codexSize: forget, askedClear: forget,
    askedCompact: forget, clearHistory: forget, breaker: forget, engineUsage: forget, codexUsage: forget, agyUsage: forget,
    qwenUsage: forget, liveCount: forget, ledgerGate: forget, attention: { terminalGone: () => {} },
    agentCommands: { look: () => {} },
    runWatch: { tick: () => {}, idleFor: (_id, quietMs) => quietMs, forget: () => {} },
    syncKeepAwake: () => {}, liveWebContents: () => null, notifyWorkerHistoryUpdated: () => {},
    appendWorkerHistory: (input) => { rows.push(withWorkerHistoryEntry([], input, 'id', Date.now()).entry); },
    workerTokensUsed: () => 0,
    ptyManager: { kill: (id) => { kills.push(id); return { ok: true }; }, idleFor: () => 0 },
    resolveMaxTempsPerAgent: () => 0, tempQueues: () => [], startAnswered: async () => {}, sendUnansweredInboundToOrchestrator: () => {}, preservedWorktrees: new Map(),
    lastGcSweepAt: 0, GC_SWEEP_MS: 60_000, gcPreservedWorktrees: async () => {},
    console: { log: () => {}, warn: () => {}, error: (...args) => assert.fail(args.join(' ')) }
  };
  const main = new Function(...Object.keys(deps), `${output}\nreturn { tick: ephemeralWorkerTick, endFinishedTemps, stopWorker, willQuit };`)(...Object.values(deps));
  /** The figures of the last call, as Claude Code sends them after its turn. */
  const figures = () => {
    telemetry.ingestLogs({ resourceLogs: [{ resource, scopeLogs: [{ logRecords: [{ attributes: [
      attr('event.name', 'api_request'), attr('session.id', 's'), attr('model', 'claude-sonnet-4-6'), attr('effort', 'low')] }] }] }] });
    const point = (asDouble, extra) => ({ asDouble, attributes: [attr('session.id', 's'), attr('model', 'claude-sonnet-4-6'), ...extra] });
    telemetry.ingestMetrics({ resourceMetrics: [{ resource, scopeMetrics: [{ metrics: [
      { name: 'claude_code.token.usage', sum: { dataPoints: [point(1000, [attr('type', 'input')]), point(20, [attr('type', 'output')])] } },
      { name: 'claude_code.cost.usage', sum: { dataPoints: [point(0.0033, [])] } }] }] }] });
  };
  return { ...main, attempts, rec, liveWorkers, rows, kills, finished, quit, figures, at: (ms) => { now = ms; } };
}

const FIGURES = {
  modelUsed: 'claude-sonnet-4-6', effortUsed: 'low', calls: 1,
  tokens: { input: 1000, output: 20, cacheRead: 0, cacheWrite: 0 }, usd: 0.0033, usdFrom: 'engine'
};
const picked = (row) => Object.fromEntries(Object.keys(FIGURES).map((k) => [k, row[k]]));

test('figures that arrive after done are in the history row', async (t) => {
  const f = floor(t);
  await f.tick();
  assert.equal(f.rows.length, 0);
  assert.deepEqual([...f.finished], ['worker-a'], 'mail to it is answered as to one who is gone');
  f.at(101_000);
  f.attempts.noteHook('worker-a', 'Stop');
  f.figures();
  await f.tick();
  assert.equal(f.rows.length, 1);
  assert.deepEqual(picked(f.rows[0]), FIGURES);
  assert.equal(f.rows[0].result, 'done');
});

test('a person\'s Stop during the wait ends it at once, and it stays done', async (t) => {
  const f = floor(t);
  await f.tick();
  f.figures();
  assert.deepEqual(f.stopWorker(null, 'worker-a'), { ok: true });
  assert.deepEqual(f.kills, ['worker-a']);
  assert.equal(f.rows[0].result, 'done');
  assert.equal(f.rows[0].ok, true);
  assert.equal(f.rows[0].calls, 1);
});

test('quitting during the wait writes the finished temp\'s row, and leaves a working temp alone', async (t) => {
  const f = floor(t);
  await f.tick();
  f.figures();
  f.liveWorkers.set('worker-b', { workerId: 'worker-b' });
  f.endFinishedTemps();
  assert.deepEqual(f.kills, ['worker-a']);
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].result, 'done');
  assert.deepEqual([...f.liveWorkers.keys()], ['worker-b']);
});

// With no other terminal open the quit is let through without teardownAndQuit, so only will-quit is left.
test('a quit with no terminals left still writes the finished temp\'s row, before the last commit', async (t) => {
  const f = floor(t);
  await f.tick();
  f.figures();
  f.willQuit({ preventDefault: () => {} });
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].result, 'done');
  assert.equal(f.quit.rowsAtDrain, 1);
});

test('every path that quits or relaunches ends finished temps before it kills the terminals', () => {
  for (const tag of ['[quit]', '[graphics]', '[changeHome]']) {
    const kill = text.indexOf(`console.error('${tag} killAll:'`);
    assert.ok(kill !== -1, tag);
    const call = text.lastIndexOf('endFinishedTemps();', kill);
    assert.ok(call !== -1 && text.slice(call, kill).split('killAll(').length === 2, tag);
  }
});
