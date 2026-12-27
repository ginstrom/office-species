'use strict';

/**
 * A floor for the temp intake: `processSpawnRequest` and what it calls, taken
 * out of src/main/index.ts by name, over a real HiveManager in a temporary
 * folder and a stand-in for the engines. Nothing is started.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');
const { HiveManager } = loadTs('src/main/hive.ts');
const workerLaunch = loadTs('src/main/workerLaunch.ts');
const hiveProjects = loadTs('src/core/hiveProjects.ts');
const { memoryContextBlock, writeMemoryIndex } = loadTs('src/main/memoryIndex.ts');
const { spawnedCard, modelFromArgs, effortFromArgs } = loadTs('src/shared/spawnedCard.ts');
const { PERSON_ENDS, RESPAWNING } = loadTs('src/shared/worktreeFate.ts');
const { cloneableIdsOf } = loadTs('src/shared/responder.ts');
const { TEMP_ID_PREFIX } = loadTs('src/shared/tempAgent.ts');
const { slackTarget } = loadTs('src/shared/slackTarget.ts');
const levelGate = loadTs('src/main/levelGate.ts');
const { inferAgentProvider } = loadTs('src/shared/agentProvider.ts');
const { LevelChains, misfit } = loadTs('src/main/levelChains.ts');
const { STUCK_RULE, attemptId, cleanRuns, earlierAttempts } = loadTs('src/shared/levelChain.ts');
const { resolveTask } = loadTs('src/shared/ticketKeys.ts');
const { slackTaskId } = loadTs('src/main/slackInbound.ts');
const { AgentLaunches } = loadTs('src/main/agentLaunches.ts');
const { vetTempRequest, plainName } = loadTs('src/main/tempRequest.ts');
const { bindHumanAnswers } = loadTs('src/main/humanAnswers.ts');

const source = ts.createSourceFile('index.ts', fs.readFileSync(path.join(__dirname, '../src/main/index.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
const statement = (starts) => {
  const node = source.statements.find((n) => n.getText(source).startsWith(starts));
  assert.ok(node, `${starts} must exist`);
  return node.getText(source);
};
function compile(extraFunctions, observed) {
  const functions = ['spawnRequestsDir', 'archiveRequest', 'informGod', 'informTempAsker', 'teardownPty',
  'tempIdFiled', 'spawnRequestId', 'cloneSourceOf', 'slackAboutOf', 'hasInboundFallback', 'sendInboundFallback',
  'processSpawnRequest', 'retrySpawnRequest', ...extraFunctions].map(name => {
  const node = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name);
  assert.ok(node, `production function ${name} must exist`);
  return node.getText(source);
}).concat(statement('const levelChains = new LevelChains(').replace('const levelChains =', 'const remake = () =>') + '\nlet levelChains = remake();', statement('hive.setQuietDone('), ...(observed ? [statement('hive.setJobObservers(')] : [])).join('\n');
  return ts.transpileModule(functions, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

// The hive asks the login shell for its PATH. The person's own would read their
// real home folder, and can take longer than the app waits (C-TESTS). This one
// reads no file.
if (process.platform !== 'win32') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md shell '));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.SHELL = path.join(dir, 'sh');
  fs.writeFileSync(process.env.SHELL, '#!/bin/sh\nPATH=/usr/bin:/bin\neval "$2"\n', { mode: 0o755 });
}

/** An engine nobody has asked: the app has no list of it either. */
const noCatalog = {
  read: async (engine) => ({ engine, source: 'app', models: [], readAt: 0 }),
  effortFlag: async () => true,
  appList: async (engine) => ({ engine, source: 'app', models: [], readAt: 0 })
};

async function floor(t, { isolate = false, killResult = { ok: true }, killThrows = false,
  disappearsOnKill = false, cleanupThrows = false, revokeThrows = false,
  config = {}, cards = null, repo = true, catalog = noCatalog, extraFunctions = [], extraDeps = {}, jobsOf,
  limits = async () => ({ office: null, usage: null }), office = async () => (await limits()).office,
  usage = async () => (await limits()).usage, confirmed = true, now } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md dispatch failure '));
  t.after(() => removeHive(home));
  t.mock.method(os, 'homedir', () => home);
  const events = [], kills = [], revoked = [], finalized = [], spawns = [];
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  const queue = path.join(hive.root(), 'spawn-requests');
  fs.mkdirSync(queue, { recursive: true });
  const liveWorkers = new Map(), sessions = new Set(), ptyToAgent = new Map();
  const worktreePaths = new Map(), worktreeOrigins = new Map();
  const tracker = { forget: () => {} };
  const levels = path.join(home, 'user-data', 'levels.json');
  // What a person set for each lasting agent. `cards` is roster.json, which agents can write.
  const newLaunches = () => new AgentLaunches({ file: () => path.join(home, 'user-data', 'agent-launches.json'), root: () => hive.root() });
  let launches = newLaunches();
  const roster = () => (typeof cards === 'function' ? cards() : cards);
  if (confirmed) for (const c of roster()?.agents ?? []) launches.set(c.id, c);
  let made;
  // With `jobs` (a JobHistory, made here because it needs the hive) the ledger hears the mail, as in the app.
  // A new one over the same file is what a restart comes to.
  const newGate = () => new levelGate.LevelGate({ file: () => levels, hive, office, usage, now, tell: (...a) => made.informTempAsker(...a) });
  let gate = newGate();
  const restart = () => { gate = newGate(); launches = newLaunches(); made.remakeChains(); };
  bindHumanAnswers({ hive, gate: { check: (item) => gate.check(item) } });
  const deps = {
    ...fs, join: path.join, basename: path.basename, isAbsolute: path.isAbsolute,
    liveWorkers, ptyToAgent, worktreePaths, worktreeOrigins, hive,
    ...workerLaunch, ...hiveProjects, memoryContextBlock, writeMemoryIndex, spawnedCard, modelFromArgs, effortFromArgs,
    PERSON_ENDS, RESPAWNING, cloneableIdsOf, TEMP_ID_PREFIX, slackTarget, ORCHESTRATOR_ASKER: 'god', INBOUND_SOURCES: ['slack', 'webhook', 'mission'],
    dirname: path.dirname, resolve: path.resolve, sep: path.sep, attemptId, resolveTask, slackTaskId,
    launchEnvReady: async () => {}, isRepo: async () => repo,
    LevelChains: class extends LevelChains { constructor(d) { super({ ...d, now }); } }, misfit, STUCK_RULE, cleanRuns, earlierAttempts,
    findTempBranch: async () => ({}), workerTokensUsed: () => 0,
    ...levelGate, inferAgentProvider, levelGate: new Proxy({}, { get: (_, k) => (...a) => gate[k](...a) }), engineCatalog: catalog, modelForRole: () => 'role-model', onTempFinished: () => {},
    roster: { read: roster }, agentLaunches: { matches: (...a) => launches.matches(...a), of: (...a) => launches.of(...a) }, vetTempRequest, plainName, recordWorkerTeardown: () => {}, noteCloneSource: () => {},
    memory: { active: () => false }, knowledge: { active: () => false, env: () => ({}) },
    plainCloneFolders: new Map(), inboundTemps: new Set(), worktreeBases: new Map(), worktreeFinalizing: new Map(),
    ptyOwners: new Map(), endedAgents: new Map(), codexDaemons: { stop: async () => {} }, agentCommands: { look: () => {} },
    loginWatcher: tracker, wakeFiling: tracker, switchClear: tracker, codexSize: tracker, askedClear: tracker, askedCompact: tracker,
    clearHistory: tracker, engineUsage: tracker, codexUsage: tracker, attempts: tracker, agyUsage: tracker, qwenUsage: tracker, liveCount: tracker,
    ledgerGate: tracker, runWatch: tracker,
    attention: { terminalGone: () => {} },
    expandTilde: p => p.trim(),
    isSafeCommandName: () => true,
    readConfig: () => ({ defaultCommand: 'claude', autoMode: false, ...config }),
    ptyManager: {
      isCommandAvailable: () => true,
      kill: id => {
        kills.push(id);
        if (killThrows) throw new Error('stop threw');
        if (killResult.ok || disappearsOnKill) sessions.delete(id);
        return killResult;
      },
      list: () => [...sessions].map(id => ({ id }))
    },
    brokerGrants: {
      release: id => { revoked.push(id); if (revokeThrows) throw new Error('broker unavailable'); }
    },
    getBranch: async () => ({ current: 'main' }),
    spawnAgentCore: async opts => {
      spawns.push(structuredClone(opts));
      await hive.ensureAgent(opts.hive);
      sessions.add(opts.id);
      ptyToAgent.set(opts.id, opts.id);
      if (isolate) {
        const wt = path.join(home, 'isolated worktree');
        fs.mkdirSync(wt, { recursive: true });
        worktreePaths.set(opts.id, wt);
        worktreeOrigins.set(opts.id, home);
        return { ok: true, worktreePath: wt };
      }
      return { ok: true };
    },
    liveWebContents: () => ({ send: (channel, value) => events.push({ channel, value }) }),
    finalizeWorkerWorktree: async (...args) => finalized.push(args),
    removeWorktree: async () => { throw new Error('must use the worker safety gate'); },
    workerWake: tracker, breaker: tracker, telemetry: { forgetAgent: () => {} },
    syncKeepAwake: () => { if (cleanupThrows) throw new Error('power API unavailable'); },
    buildAutonomousRequestProtocol: () => 'Slack task: ',
    slackReplyScriptPath: () => 'reply.js',
    console: { log: () => {}, error: () => {} },
    ...(jobsOf ? { jobs: jobsOf(hive) } : {}),
    ...extraDeps
  };
  made = new Function(...Object.keys(deps), `${compile(extraFunctions, 'jobs' in deps)}\nreturn { levelChains: () => levelChains, teardownPty, remakeChains: () => { levelChains = remake(); }, processSpawnRequest, informTempAsker${extraFunctions.map(n => `, ${n}`).join('')} };`)(...Object.values(deps));
  const isWorkerInbox = dir => path.basename(dir) === 'inbox' && path.basename(path.dirname(dir)).startsWith('worker-demo');
  const originalRename = fs.renameSync;
  let dispatchFails = false, allInboxesFail = false;
  t.mock.method(fs, 'renameSync', (...args) => {
    const target = args[1];
    if (dispatchFails && (isWorkerInbox(path.dirname(target)) || (allInboxesFail && target.includes(`${path.sep}inbox${path.sep}`)))) {
      throw Object.assign(new Error('simulated inbox disk failure'), { code: 'EACCES' });
    }
    return originalRename(...args);
  });
  async function submit({ failDispatch = false, failNotice = false, id = 'demo', slack = { channel: 'C123', thread_ts: '123.456' }, extra = {} } = {}) {
    dispatchFails = failDispatch; allInboxesFail = failNotice;
    const file = path.join(queue, `${id}.json`);
    fs.writeFileSync(file, JSON.stringify({ objective: 'Review this project', cwd: home, isolate, slack, ...extra }));
    await made.processSpawnRequest(file, 'god');
  }
  return { jobs: deps.jobs, home, hive, queue, submit, made, liveWorkers, sessions, kills, revoked, events, finalized, spawns, levels, restart, setLaunch: (...a) => launches.set(...a) };
}

module.exports = { floor, noCatalog };
