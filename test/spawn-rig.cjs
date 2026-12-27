'use strict';
// The real spawn path (src/core/spawnAgent.ts) with nothing real behind it: what would be started is kept in
// `started`, and no process, config or home folder is touched.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { createSpawnAgent } = loadTs('src/core/spawnAgent.ts');

function spawnRig(t, { deps = {}, hive = {}, config = {} } = {}) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-spawn-')));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'log', () => {});
  const nothing = () => {};
  const started = [];
  const trusted = [];
  const known = {
    launchEnvReady: async () => {},
    worktreeFinalizing: new Map(), ptyToAgent: new Map(), ptyOwners: new Map(), pendingCliMissing: new Map(),
    pendingCliSetup: new Map(), pendingInstallRelaunch: new Map(), worktreePaths: new Map(), worktreeOrigins: new Map(),
    worktreeBases: new Map(), agentRuns: new Map(),
    ptyManager: { isCommandAvailable: () => true, commandPath: (c) => c, childEnv: (e) => e, spawn: (o) => { started.push({ ...o, args: [...(o.args ?? [])] }); return { ok: true }; } },
    memory: { active: () => false, bin: nothing, env: () => ({}) }, knowledge: { active: () => false, env: () => ({}) },
    hive: { enabled: () => true, ensureAgent: async () => ({ args: [], env: {} }), resumeCandidates: () => [], ...hive },
    readConfig: () => config,
    integrations: { listSecretRefs: () => [], getSecret: () => undefined },
    brokerGrants: { grant: () => ({}), release: nothing },
    enableCodexRemoteForSpawn: async () => false,
    ensureClaudePermissionsAccepted: (folder) => { trusted.push(folder); },
    workerWake: { noteSpawn: nothing }, loginWatcher: { track: nothing },
    codexHold: undefined, startGate: undefined,
    ...deps
  };
  const spawn = createSpawnAgent(new Proxy(known, { get: (all, key) => (key in all ? all[key] : nothing) }));
  const start = (opts, owner = null) => spawn({
    id: 'pty-dev-1', cwd, args: [], noAutoInstall: true, ...opts,
    hive: { id: 'dev-1', name: 'Dev', cwd, ...opts.hive }
  }, owner);
  return { cwd, started, trusted, start, deps: known };
}

module.exports = { spawnRig };
