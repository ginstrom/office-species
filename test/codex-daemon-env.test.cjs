'use strict';

// A fresh Codex agent's commands run in its app-server daemon, not under its terminal, and the daemon
// keeps the environment it was started with. So it has to be started with the agent's own.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const codexRemote = loadTs('src/shared/codexRemote.ts');
const { CodexDaemons } = loadTs('src/main/codexDaemons.ts');
const { createSpawnAgent } = loadTs('src/core/spawnAgent.ts');
const { PtyManager } = loadTs('src/main/pty.ts');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
const source = ts.createSourceFile('index.ts', read('main/index.ts'), ts.ScriptTarget.Latest, true);
const node = source.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'enableCodexRemoteForSpawn');
const output = ts.transpileModule(node.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const skip = process.platform === 'win32' ? 'no Codex daemon on Windows' : false;
const STARTED = 'Sat Dec 26 15:30:10 2026';
const START = 'app-server daemon start';

/** `enableCodexRemoteForSpawn` as index.ts has it, over a hive of one Codex agent and made-up processes. */
function floor(t, { terminals = [['pty-1', 'dev-1']], fail = '', unkillable = false, codexHomeIn } = {}) {
  const hive = fs.mkdtempSync(path.join(os.tmpdir(), 'md-daemon-'));
  t.after(() => fs.rmSync(hive, { recursive: true, force: true }));
  const runtime = path.join(hive, 'bin', 'runtime');
  const codexHome = codexHomeIn ? path.join(hive, codexHomeIn) : path.join(hive, 'dev-1', '.codex');
  fs.mkdirSync(runtime, { recursive: true });
  fs.mkdirSync(path.join(codexHome, 'app-server-daemon'), { recursive: true });
  fs.writeFileSync(path.join(runtime, 'md-run'), '#!/bin/sh\n', { mode: 0o755 });
  const alias = codexRemote.codexRemoteAliasPath(codexHome, 'dev-1', path.join(hive, 'c'));
  t.after(() => fs.rmSync(alias, { force: true }));

  const events = [];
  let rows = [];
  const sys = {
    read: async () => rows,
    signal: (pid, signal) => { if (signal === 'SIGKILL' && !unkillable) { events.push(`killed ${pid}`); rows = rows.filter((p) => p.pid !== pid); } },
    alive: (pid) => rows.some((p) => p.pid === pid),
    wait: async () => {}
  };
  const run = async (_executable, args, env) => {
    events.push(args.join(' '));
    return args.join(' ').endsWith(fail || ' never') ? { ok: false, error: 'no' } : { ok: true, env };
  };
  let env;
  const codexDaemons = new CodexDaemons({ run, sys, platform: 'darwin' });
  const deps = {
    ...codexRemote, ...fs, ...path,
    codexRemoteSocketFits: () => true, // the temp folder's own name is long
    codexAliasRoot: path.join(hive, 'c'), hive: { codexHome: (id) => path.join(hive, id, '.codex') },
    ptyManager: new PtyManager(), ptyToAgent: new Map(terminals), codexDaemons,
    resolveCliCommand: (command) => command,
    runCodexDaemonCommand: async (executable, args, e) => { if (args.join(' ') === START) env = e; return run(executable, args, e); },
    console: { log: () => {}, warn: () => {} }
  };
  const enable = new Function(...Object.keys(deps), `${output}\nreturn enableCodexRemoteForSpawn;`)(...Object.values(deps));
  return {
    hive, runtime, alias, events, codexDaemons,
    env: () => env,
    /** A daemon an earlier start of this agent left running, as its pid file names it. */
    oldDaemon(pid = 4242) {
      fs.writeFileSync(path.join(codexHome, 'app-server-daemon', 'daemon.pid'), JSON.stringify({ pid, processStartTime: STARTED }));
      rows = [{ pid, ppid: 1, pgid: pid, startedAt: STARTED, command: 'codex' }];
    },
    opts: { id: 'pty-1', command: 'codex', args: [], env: { CODEX_HOME: codexHome, HIVE_BIN: runtime, MD_BROKER_TOKEN: 't' } },
    async start() { return enable(this.opts, 'dev-1'); }
  };
}

test('a Codex daemon is started with the PATH its agent gets, so md-run is found there', { skip }, async (t) => {
  const f = floor(t);
  await f.start();
  const env = f.env();
  assert.equal(env.CODEX_HOME, f.alias);
  assert.equal(env.MD_BROKER_TOKEN, 't');
  // As Codex runs a command: the login shell, on the daemon's environment.
  const shell = fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh';
  const found = execFileSync(shell, ['-lc', 'command -v md-run || true'], { env, encoding: 'utf8' });
  assert.equal(found.trim().split('\n').pop(), path.join(f.runtime, 'md-run'));
});

test('a fresh start replaces the daemon an earlier one left, so none keeps an old environment', { skip }, async (t) => {
  const f = floor(t);
  f.oldDaemon();
  await f.start();
  assert.deepEqual(f.events.slice(0, 2), ['killed 4242', START]);
});

test('a daemon that another terminal of the same agent uses is left running', { skip }, async (t) => {
  const f = floor(t, { terminals: [['pty-1', 'dev-1'], ['pty-2', 'dev-1']] });
  f.oldDaemon();
  await f.start();
  assert.equal(f.events[0], START);
});

test('a CODEX_HOME that is not the agent\'s own keeps its daemon', { skip }, async (t) => {
  const f = floor(t, { codexHomeIn: 'someone-elses/.codex' });
  f.oldDaemon();
  await f.start();
  assert.equal(f.events[0], START);
});

test('an old daemon that will not stop is not joined', { skip }, async (t) => {
  const f = floor(t, { unkillable: true });
  f.oldDaemon();
  assert.equal(await f.start(), false);
  assert.deepEqual(f.events, []);
  assert.ok(f.opts.args.includes('--no-daemon'));
});

test('a daemon that started but could not be enabled is still stopped with its agent', { skip }, async (t) => {
  const f = floor(t, { fail: 'enable-remote-control' });
  await f.start();
  assert.ok(f.codexDaemons.has('dev-1'));
});

test('an agent has its broker grant before its Codex daemon is started', { skip }, async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'md-spawn-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  let daemonEnv;
  const nothing = () => {};
  const some = {
    launchEnvReady: async () => {},
    startGate: undefined, worktreeFinalizing: new Map(), ptyToAgent: new Map(), ptyOwners: new Map(), pendingCliMissing: new Map(), pendingCliSetup: new Map(), pendingInstallRelaunch: new Map(), worktreePaths: new Map(),
    ptyManager: { isCommandAvailable: () => true, spawn: () => ({ ok: true }), commandPath: () => null },
    hive: { enabled: () => false },
    readConfig: () => ({}),
    integrations: { listSecretRefs: () => [], getSecret: () => undefined },
    brokerGrants: { grant: () => ({ MD_BROKER_TOKEN: 'granted' }), release: nothing },
    enableCodexRemoteForSpawn: async (opts) => { daemonEnv = { ...opts.env }; return false; },
    workerWake: { noteSpawn: nothing },
    agentRuns: new Proxy({}, { get: () => nothing }), loginWatcher: new Proxy({}, { get: () => nothing })
  };
  const spawn = createSpawnAgent(new Proxy(some, { get: (all, key) => key in all ? all[key] : nothing }));
  const res = await spawn({ id: 'pty-1', cwd, command: 'codex', args: [], noAutoInstall: true, hive: { id: 'dev-1', name: 'Dev', cwd } }, null);
  assert.equal(res.ok, true, res.error);
  assert.equal(daemonEnv.MD_BROKER_TOKEN, 'granted');
});

test('an agent whose sessions are still in the hive is not started, and the person is told why', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'md-spawn-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const { EngineFilesNotMoved } = loadTs('src/main/hivePrivate.ts');
  const nothing = () => {};
  let started = 0;
  const some = {
    launchEnvReady: async () => {},
    startGate: undefined, worktreeFinalizing: new Map(), ptyToAgent: new Map(), ptyOwners: new Map(), pendingCliMissing: new Map(), pendingCliSetup: new Map(), pendingInstallRelaunch: new Map(), worktreePaths: new Map(),
    ptyManager: { isCommandAvailable: () => true, spawn: () => { started += 1; return { ok: true }; }, commandPath: () => null },
    codexHold: undefined, memory: { active: () => false, bin: nothing, env: () => ({}) }, knowledge: { active: () => false, env: () => ({}) },
    hive: { enabled: () => true, ensureAgent: async () => { throw new EngineFilesNotMoved('Dev wasn’t started'); } },
    readConfig: () => ({}),
    agentRuns: new Proxy({}, { get: () => nothing }), loginWatcher: new Proxy({}, { get: () => nothing })
  };
  const spawn = createSpawnAgent(new Proxy(some, { get: (all, key) => key in all ? all[key] : nothing }));
  t.mock.method(console, 'error', nothing);
  const res = await spawn({ id: 'pty-1', cwd, command: 'codex', args: [], noAutoInstall: true, hive: { id: 'dev-1', name: 'Dev', cwd } }, null);
  assert.deepEqual([res.ok, res.error, started], [false, 'Dev wasn’t started', 0]);
});
