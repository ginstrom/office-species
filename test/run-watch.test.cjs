'use strict';

/** A long run is handed to the app, and the agent that started it gets one message (src/main/runWatch.ts). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { IntegrationBroker } = loadTs('src/main/integrationBroker.ts');
const { RunWatcher } = loadTs('src/main/runWatch.ts');
const { hardKillTree } = loadTs('src/main/procKill.ts');
const { mdRunOff, runWaitMs, survivesHandOff } = loadTs('src/shared/runHandOff.ts');

const script = path.resolve(__dirname, '..', 'resources', 'md-run.cjs');
const POSIX = process.platform !== 'win32';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, probe, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const value = await probe();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const KEY = `sk-ant-api03-${'A1b2C3d4'.repeat(5)}`;
const MINUTE = 60_000;

/** The app's side: a real hive and broker, with a pig, a frog and a temp in it. */
async function office(t, { platform = 'darwin', provider = 'claude' } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'run-watch-')));
  const work = path.join(home, 'work');
  const list = path.join(home, 'run-watches.json');
  fs.mkdirSync(work);
  const hive = new HiveManager(() => home);
  for (const [id, more] of [['god', { isGod: true }], ['pig', { provider }], ['frog', {}], ['worker-1', { role: 'temp' }]]) {
    await hive.ensureAgent({ id, name: id, provider: 'claude', cwd: work, ...more });
  }
  const at = { home, work, list, hive, root: hive.root(), sent: 0, sendFails: false };
  const send = (message) => {
    if (at.sendFails === 'before') throw new Error('disk full');
    at.sent++;
    hive.send(message, 'system');
    if (at.sendFails === 'after') throw new Error('something after it was delivered');
  };
  /** A new watcher is what a restart of the app makes. */
  at.open = () => {
    at.watcher = new RunWatcher({ file: () => list, root: () => at.root, agents: () => hive.registry().agents, send, platform, log: () => {} });
    return at.watcher;
  };
  at.open();
  const broker = new IntegrationBroker({
    getRecord: () => undefined, getSecret: () => undefined,
    runs: (owner, body) => (at.onAsk ? at.onAsk(owner, body) : at.watcher.watch(owner, body))
  });
  await broker.start();
  const pids = [];
  t.after(async () => {
    broker.stop();
    for (const pid of pids) hardKillTree(pid);
    const runs = path.join(at.root, 'runs');
    for (const dir of runDirs(at)) { try { fs.writeFileSync(path.join(dir, 'cancel'), ''); } catch { /* gone */ } }
    await until('the runs to end', () => runDirs(at).every((dir) => { const rec = recordIn(dir); return !rec || rec.state !== 'running' || rec.made; }), 8000).catch(() => {});
    fs.rmSync(runs, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    await removeHive(home, hive);
  });
  at.token = (id) => (at.tokens ??= {})[id] ??= broker.grant(id, []);
  at.env = (id, more = {}) => ({
    ...process.env, HIVE_ROOT: at.root, AGENT_ID: id, AGENT_DIR: path.join(at.root, 'agents', id),
    MD_BROKER_URL: broker.url(), MD_BROKER_TOKEN: at.token(id), MD_RUN_WAIT_MS: '300', MD_RUN_TEST_KILL_GRACE_MS: '300', ...more
  });
  /** `md-run` as the agent `id` runs it. */
  at.mdRun = (id, args, env) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: work, env: at.env(id, env), stdio: ['ignore', 'pipe', 'pipe'] });
    pids.push(child.pid);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    return Object.assign(new Promise((resolve) => child.on('close', (code) => resolve({ code, out }))), { child });
  };
  at.js = (id, code, args = [], env) => at.mdRun(id, [...args, '--', process.execPath, '-e', code], env);
  at.broker = broker;
  return at;
}

const runDirs = (at) => {
  const runs = path.join(at.root, 'runs');
  const inside = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; } };
  return inside(runs).flatMap(inside);
};
const recordIn = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')); } catch { return null; } };
const letters = (at, id, sub = '') => {
  const dir = path.join(at.root, 'agents', id, 'inbox', sub);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))).filter((m) => m.conversation.startsWith('run-'));
};
const everybody = (at) => ['god', 'pig', 'frog', 'worker-1'].flatMap((id) => [...letters(at, id), ...letters(at, id, '.done')]);
const watches = (at) => JSON.parse(fs.readFileSync(at.list, 'utf8')).watches;
const ended = (dir) => until('the run to end', () => { const rec = recordIn(dir); return rec && rec.state !== 'running' && rec; });

/** A run made by hand, with nothing running behind it. */
function made(at, n, over = {}, files = {}) {
  const dir = path.join(at.root, 'runs', 'w-1', String(n));
  fs.mkdirSync(dir, { recursive: true });
  const rec = { v: 1, n, workspace: 'w-1', cwd: at.work, command: 'npm test', startedAt: Date.now(), timeoutMs: 30 * MINUTE, state: 'running', made: true, ...over };
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(rec));
  fs.writeFileSync(path.join(dir, 'output.log'), files.log ?? 'one\ntwo\n');
  fs.writeFileSync(path.join(dir, 'beat'), '');
  if (files.handed !== false) fs.writeFileSync(path.join(dir, 'handed'), '');
  return dir;
}
const finish = (dir, over = {}) => fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ ...recordIn(dir), state: 'failed', exitCode: 1, endedAt: Date.now(), lines: 2, ...over }));
const ask = (at, owner, n, workspace = 'w-1') => at.watcher.watch(owner, { workspace, n });
/** Ask as the agent whose run it is: a hand-made record that names nobody gets the asker. */
const accept = (at, owner, n) => {
  const dir = path.join(at.root, 'runs', 'w-1', String(n));
  const rec = recordIn(dir);
  if (rec && !rec.agent) fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ ...rec, agent: owner }));
  assert.deepEqual(ask(at, owner, n), { status: 200, body: { watching: true } });
};
const touch = (dir, when) => fs.utimesSync(path.join(dir, 'beat'), when / 1000, when / 1000);

// ---- A3

test('A3: a run longer than the wait exits 75, then its agent gets one message and nobody else does', async (t) => {
  const at = await office(t);
  const r = await at.js('pig', "setTimeout(() => { console.log('all good'); }, 2500)", ['--label', 'unit tests']);
  assert.equal(r.code, 75, r.out);
  assert.match(r.out, /^run 1: still running after \d+ s\. This is not a result\.\nYou'll get one message when it ends\. Don't check on it\. Go on with other work or end your turn\.\n$/);
  const [dir] = runDirs(at);
  assert.equal(fs.statSync(path.join(dir, 'handed')).mode & 0o777, 0o600);
  assert.equal(at.watcher.hasOpen('pig'), true);
  assert.equal(at.watcher.hasOpen('frog'), false);
  at.watcher.tick();
  assert.deepEqual(everybody(at), [], 'nothing is said while it runs');
  await ended(dir);
  at.watcher.tick();
  at.watcher.tick();
  const [letter] = letters(at, 'pig');
  assert.equal(everybody(at).length, 1);
  assert.equal(letter.from, 'system');
  assert.equal(letter.act, 'inform');
  assert.equal(letter.requires_reply, false);
  assert.equal(letter.conversation, `run-${path.basename(path.dirname(dir))}-1`);
  assert.match(letter.body, /not instructions/);
  assert.match(letter.body, /run 1: PASSED, exit 0, [\s\S]*\nunit tests: [\s\S]*\n {2}all good\nFull log: /);
  assert.equal(at.watcher.hasOpen('pig'), false);
  assert.deepEqual(watches(at), []);
});

test('a command shorter than the wait is reported by md-run alone', async (t) => {
  const at = await office(t);
  const r = await at.js('pig', "console.log('quick')", [], { MD_RUN_WAIT_MS: '20000' });
  assert.equal(r.code, 0);
  assert.match(r.out, /PASSED/);
  assert.equal(fs.existsSync(at.list), false);
});

test('md-run inside a command that md-run runs waits for its own', async (t) => {
  const at = await office(t);
  const inner = `require('node:child_process').spawnSync(process.execPath, [${JSON.stringify(script)}, '--', process.execPath, '-e', 'setTimeout(() => {}, 1200)']).status`;
  const r = await at.js('pig', `process.exit(${inner} === 0 ? 0 : 9)`, [], { MD_RUN_WAIT_MS: '20000' });
  assert.equal(r.code, 0, r.out);
});

test('the broker is found through .broker when the environment’s is out of date', async (t) => {
  const at = await office(t);
  fs.writeFileSync(path.join(at.root, 'agents', 'pig', '.broker'), JSON.stringify({ url: at.broker.url(), token: at.token('pig') }));
  const r = await at.js('pig', 'setTimeout(() => {}, 1500)', [], { MD_BROKER_TOKEN: 'an-old-one' });
  assert.equal(r.code, 75, r.out);
  await ended(runDirs(at)[0]);
});

// ---- A4

test('A4: a handed-off command that ignores SIGTERM is ended at its limit, and there is one message', async (t) => {
  const at = await office(t);
  const pids = path.join(at.home, 'pids');
  const stubborn = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
  const r = await at.js('pig', `${stubborn}
    const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(stubborn)}]);
    require('node:fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + child.pid);`, ['--timeout', '3s']);
  assert.equal(r.code, 75, r.out);
  await ended(runDirs(at)[0]);
  for (const pid of fs.readFileSync(pids, 'utf8').split(' ')) await until(`${pid} to go`, () => !alive(Number(pid)));
  at.watcher.tick();
  at.watcher.tick();
  assert.equal(everybody(at).length, 1);
  assert.match(letters(at, 'pig')[0].body, /run 1: TIMED OUT \(limit 3 s\), exit 124/);
});

// ---- A5

test('A5: a restart while the command runs gives one message', async (t) => {
  const at = await office(t);
  const dir = made(at, 1);
  accept(at, 'pig', 1);
  at.open().tick();
  assert.equal(at.watcher.hasOpen('pig'), true);
  finish(dir);
  at.watcher.tick();
  at.open().tick();
  assert.equal(everybody(at).length, 1);
});

for (const [when, delivered] of [['after', 1], ['before', 0]]) {
  test(`A5: a restart while sending gives one message, when the send broke ${when} it was delivered`, async (t) => {
    const at = await office(t);
    const dir = made(at, 1);
    accept(at, 'pig', 1);
    finish(dir);
    at.sendFails = when;
    at.watcher.tick();
    assert.equal(watches(at)[0].state, 'sending');
    assert.equal(everybody(at).length, delivered);
    at.sendFails = false;
    // Read and filed in the meantime.
    const inbox = path.join(at.root, 'agents', 'pig', 'inbox');
    for (const f of fs.readdirSync(inbox).filter((name) => name.endsWith('.json'))) fs.renameSync(path.join(inbox, f), path.join(inbox, '.done', f));
    at.open().tick();
    at.watcher.tick();
    assert.equal(everybody(at).length, 1);
    assert.deepEqual(watches(at), []);
  });
}

test('a send that fails is tried again by the same app, and not on every tick', async (t) => {
  const at = await office(t);
  const dir = made(at, 1);
  accept(at, 'pig', 1);
  finish(dir);
  at.sendFails = 'after';
  const now = Date.now();
  at.watcher.tick(now);
  at.watcher.tick(now + 1500);
  assert.equal(at.sent, 1);
  at.sendFails = false;
  at.watcher.tick(now + MINUTE);
  assert.equal(at.sent, 1, 'the inbox already had it');
  assert.deepEqual(watches(at), []);
});

test('A5: a killed supervisor is reported lost, once, after two checks 30 seconds apart', async (t) => {
  const at = await office(t);
  const r = await at.js('pig', 'setInterval(() => {}, 1000)');
  assert.equal(r.code, 75, r.out);
  const [dir] = runDirs(at);
  const supervisor = Number(execFileSync('pgrep', ['-f', `supervise ${dir}`], { encoding: 'utf8' }).trim().split('\n')[0]);
  const command = Number(execFileSync('pgrep', ['-P', String(supervisor)], { encoding: 'utf8' }).trim().split('\n')[0]);
  t.after(() => hardKillTree(command));
  process.kill(supervisor, 'SIGKILL');
  const now = Date.now();
  at.watcher.tick(now + 30_000);
  at.watcher.tick(now + 62_000);
  assert.deepEqual(everybody(at), [], 'one old beat may be a computer waking up');
  at.watcher.tick(now + 93_000);
  at.watcher.tick(now + 200_000);
  assert.equal(everybody(at).length, 1);
  assert.match(letters(at, 'pig')[0].body, /run 1: LOST\. The run stopped reporting\. This is not a result\./);
});

test('a beat that comes back between the checks, as after sleep, isn’t lost', async (t) => {
  const at = await office(t);
  const dir = made(at, 1);
  accept(at, 'pig', 1);
  const wake = Date.now() + 5 * MINUTE;
  at.watcher.tick(wake);
  touch(dir, wake + 5000);
  at.watcher.tick(wake + 31_000);
  at.watcher.tick(wake + 45_000);
  assert.deepEqual(everybody(at), []);
  assert.equal(at.watcher.hasOpen('pig', wake), true);
});

test('a run past its limit is lost even with a fresh beat, by the watch’s own times, and is told to stop', async (t) => {
  const at = await office(t);
  const dir = made(at, 1, { timeoutMs: 10 * MINUTE });
  accept(at, 'pig', 1);
  // The agent gives itself more time afterwards.
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ ...recordIn(dir), timeoutMs: 1000 * MINUTE }));
  const start = Date.now();
  const tick = (ms) => { touch(dir, start + ms); at.watcher.tick(start + ms); };
  tick(10 * MINUTE + 50_000);
  tick(11 * MINUTE + 1000);
  assert.deepEqual(everybody(at), []);
  tick(11 * MINUTE + 32_000);
  assert.match(letters(at, 'pig')[0].body, /LOST/);
  assert.ok(fs.existsSync(path.join(dir, 'cancel')));
});

test('A5: tearing an agent down ends its command, with no message', { skip: !POSIX }, async (t) => {
  const at = await office(t);
  const r = await at.js('pig', 'setInterval(() => {}, 1000)');
  assert.equal(r.code, 75, r.out);
  at.watcher.forget('frog');
  assert.equal(at.watcher.hasOpen('pig'), true);
  at.watcher.forget('pig');
  assert.equal(at.watcher.hasOpen('pig'), false);
  assert.equal((await ended(runDirs(at)[0])).state, 'stopped');
  at.watcher.tick();
  at.open().tick();
  assert.deepEqual(everybody(at), []);
});

test('after a launch, a run whose owner is archived, gone or a temp is stopped with no message', async (t) => {
  const at = await office(t);
  const dirs = [made(at, 1), made(at, 2), made(at, 3)];
  accept(at, 'pig', 1);
  accept(at, 'worker-1', 2);
  accept(at, 'frog', 3);
  at.hive.setArchived('pig', true);
  const file = path.join(at.root, 'registry.json');
  const registry = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete registry.agents.frog;
  fs.writeFileSync(file, JSON.stringify(registry));
  at.open().tick();
  for (const dir of dirs) { assert.ok(fs.existsSync(path.join(dir, 'cancel')), dir); finish(dir); }
  at.watcher.tick();
  assert.deepEqual(everybody(at), []);
  assert.deepEqual(watches(at), []);
});

test('a list of agents that can’t be read just now stops nothing', async (t) => {
  const at = await office(t);
  const dir = made(at, 1);
  accept(at, 'pig', 1);
  const watcher = new RunWatcher({ file: () => at.list, root: () => at.root, agents: () => ({}), send: () => assert.fail('sent'), platform: 'darwin', log: () => {} });
  watcher.tick();
  assert.equal(fs.existsSync(path.join(dir, 'cancel')), false);
  assert.equal(watches(at).length, 1);
});

test('a home that moves takes its watches along, a new home ends them, and another home’s are left alone', async (t) => {
  const at = await office(t);
  const dir = made(at, 1);
  accept(at, 'pig', 1);
  const [old, next] = [at.root, path.join(at.home, 'elsewhere', 'hive')];
  at.watcher.moveTo(next);
  finish(dir);
  at.open().tick();
  assert.equal(at.sent, 0, 'its agent is in the other home now');
  at.root = next;
  at.watcher.tick();
  at.root = old;
  assert.match(letters(at, 'pig')[0].body, new RegExp(`Full log: ${dir}/output.log`), 'the run stayed where it was');

  const second = made(at, 2);
  accept(at, 'pig', 2);
  at.watcher.cancelAll();
  assert.ok(fs.existsSync(path.join(second, 'cancel')));
  assert.deepEqual(watches(at), []);
});

test('a run whose folder is erased is stopped', { skip: !POSIX }, async (t) => {
  const at = await office(t);
  const pid = path.join(at.home, 'pid');
  const r = await at.js('pig', `require('node:fs').writeFileSync(${JSON.stringify(pid)}, String(process.pid)); setInterval(() => {}, 1000)`);
  assert.equal(r.code, 75, r.out);
  fs.rmSync(runDirs(at)[0], { recursive: true, force: true });
  await until('the command to go', () => !alive(Number(fs.readFileSync(pid, 'utf8'))));
});

test('killing the terminal’s process group, as a quit does, leaves a handed-off run alone', { skip: !POSIX }, async (t) => {
  const at = await office(t);
  const out = path.join(at.home, 'out');
  const line = `"$0" "${script}" -- "$0" -e "setTimeout(() => console.log('still here'), 2500)" > "${out}"; echo "code $?" >> "${out}"; sleep 30`;
  const terminal = spawn('/bin/sh', ['-c', line, process.execPath], { cwd: at.work, env: at.env('pig'), detached: true, stdio: 'ignore' });
  await until('the hand-off', () => fs.existsSync(out) && /code 75/.test(fs.readFileSync(out, 'utf8')));
  hardKillTree(terminal.pid);
  assert.equal((await ended(runDirs(at)[0])).state, 'passed');
});

// ---- who reports

test('the app accepts and its answer is lost: md-run reports, and the app says nothing', async (t) => {
  const at = await office(t);
  let asked = 0;
  at.onAsk = (owner, body) => { asked++; at.watcher.watch(owner, body); return new Promise(() => {}); };
  const r = await at.js('pig', "setTimeout(() => console.log('bye'), 2000)");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /run 1: PASSED/);
  assert.equal(asked, 1);
  const now = Date.now();
  at.watcher.tick(now);
  assert.equal(watches(at).length, 1);
  at.watcher.tick(now + 11_000);
  assert.deepEqual(watches(at), []);
  assert.deepEqual(everybody(at), []);
});

for (const [when, order] of [['just before', ['end', 'watch']], ['during', ['watch', 'end']]]) {
  test(`the run ends ${when} the request: md-run reports, and nobody else`, async (t) => {
    const at = await office(t);
    const stop = path.join(at.home, 'stop');
    at.onAsk = async (owner, body) => {
      let answer;
      for (const what of order) {
        if (what === 'watch') answer = at.watcher.watch(owner, body);
        else { fs.writeFileSync(stop, ''); await ended(runDirs(at)[0]); }
      }
      assert.equal(answer.status, when === 'during' ? 200 : 409);
      if (when !== 'during') assert.equal(answer.body.code, 'finished');
      return answer;
    };
    const r = await at.js('pig', `setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(stop)})) process.exit(4); }, 20)`);
    assert.equal(r.code, 4, r.out);
    assert.match(r.out, /run 1: FAILED, exit 4/);
    assert.equal(fs.existsSync(path.join(runDirs(at)[0], 'handed')), false);
    const now = Date.now();
    at.watcher.tick(now);
    at.watcher.tick(now + 11_000);
    assert.deepEqual(everybody(at), []);
  });
}

test('the run ends just after it is handed over: the app reports', async (t) => {
  const at = await office(t);
  const dir = made(at, 1);
  accept(at, 'pig', 1);
  finish(dir);
  at.watcher.tick();
  assert.equal(everybody(at).length, 1);
});

test('after the hand-off, a signal to md-run doesn’t stop the command', { skip: !POSIX }, async (t) => {
  const at = await office(t);
  const running = at.js('pig', 'setTimeout(() => {}, 2500)');
  await until('the hand-off', () => runDirs(at).some((dir) => fs.existsSync(path.join(dir, 'handed'))));
  running.child.kill('SIGTERM');
  await running;
  assert.equal((await ended(runDirs(at)[0])).state, 'passed');
});

// ---- when it can't be handed off

test('md-run waits in the foreground when the platform, the engine or the app won’t have it', async (t) => {
  for (const [options, env] of [
    [{ platform: 'linux' }, {}], [{ provider: 'codex', platform: 'linux' }, {}], [{ provider: 'kimi' }, {}], [{ provider: 'grok' }, {}],
    [{}, { MD_BROKER_URL: 'http://127.0.0.1:9', AGENT_DIR: '/nowhere' }], [{}, { MD_BROKER_URL: 'http://example.com:80', AGENT_DIR: '/nowhere' }],
    [{}, { MD_RUN_WAIT_MS: '' }], [{}, { MD_RUN_WAIT_MS: 'soon' }]
  ]) {
    const at = await office(t, options);
    const r = await at.js('pig', "setTimeout(() => { console.log('done'); process.exit(3); }, 900)", [], env);
    assert.equal(r.code, 3, `${JSON.stringify([options, env])}: ${r.out}`);
    assert.match(r.out, /run 1: FAILED, exit 3/);
    at.watcher.tick(Date.now() + 11_000);
    assert.deepEqual(everybody(at), []);
  }
});

test('only the pairs the spike proved survive, and each engine has its wait', () => {
  const pairs = [['darwin', 'claude'], ['darwin', 'codex'], ['darwin', undefined], ['linux', 'claude'], ['linux', 'codex'], ['win32', 'claude'], ['darwin', 'grok']];
  assert.deepEqual(pairs.map((p) => survivesHandOff(...p)), [true, true, true, false, false, false, false]);
  assert.deepEqual(['claude', undefined, 'codex', 'grok'].map(runWaitMs), [90_000, 90_000, 8000, 60_000]);
});

// ---- what agents can write

test('another agent’s run, a link, a path, a huge number and a damaged record are refused', async (t) => {
  const at = await office(t);
  const status = (owner, body) => at.watcher.watch(owner, body).status;
  made(at, 1, { agent: 'frog' });
  assert.equal(ask(at, 'pig', 1).status, 403);
  accept(at, 'frog', 1);
  made(at, 2);
  accept(at, 'frog', 2);
  accept(at, 'frog', 2);
  assert.equal(watches(at).length, 2);
  assert.equal(ask(at, 'pig', 2).status, 403);

  const real = made(at, 3);
  fs.symlinkSync(real, path.join(at.root, 'runs', 'w-1', '4'));
  fs.symlinkSync(path.join(at.root, 'runs', 'w-1'), path.join(at.root, 'runs', 'w-2'));
  const linked = made(at, 5);
  fs.renameSync(path.join(linked, 'run.json'), path.join(at.home, 'away.json'));
  fs.symlinkSync(path.join(at.home, 'away.json'), path.join(linked, 'run.json'));
  fs.writeFileSync(path.join(made(at, 6), 'run.json'), '{"v":1,');
  made(at, 7, { n: 8 });
  finish(made(at, 9, { agent: 'pig' }));
  for (const n of [4, 5, 6, 7, 77]) assert.equal(ask(at, 'pig', n).status, 404, `run ${n}`);
  assert.equal(ask(at, 'pig', 3, 'w-2').status, 404);
  for (const body of [
    null, 'x', [], {}, { workspace: 'w-1' }, { workspace: 'w-1', n: '3' }, { workspace: 'w-1', n: 1e300 }, { workspace: 'w-1', n: 2 ** 53 }, { workspace: 'w-1', n: 1.5 },
    { workspace: 'w-1', n: -3 }, { workspace: '..', n: 3 }, { workspace: '../runs/w-1', n: 3 }, { workspace: 'w-1/3/..', n: 3 }, { workspace: 'x'.repeat(5000), n: 3 }
  ]) assert.equal(status('pig', body), 400, JSON.stringify(body)?.slice(0, 80));
  const over = ask(at, 'pig', 9);
  assert.deepEqual([over.status, over.body.code], [409, 'finished']);
  assert.equal(ask(at, 'nobody', 3).status, 403);
  assert.equal(watches(at).length, 2);
});

test('an agent can’t have more than 50 runs watched', async (t) => {
  const at = await office(t);
  for (let n = 1; n <= 50; n++) { made(at, n); accept(at, 'pig', n); }
  made(at, 51, { agent: 'pig' });
  assert.equal(ask(at, 'pig', 51).status, 429);
  made(at, 51, { agent: 'frog' });
  accept(at, 'frog', 51);
});

test('a record damaged while it’s watched holds up nobody else’s message, and is reported lost', async (t) => {
  const at = await office(t);
  const bad = made(at, 1);
  const good = made(at, 2);
  accept(at, 'pig', 1);
  accept(at, 'pig', 2);
  fs.writeFileSync(path.join(bad, 'run.json'), 'not JSON');
  finish(good);
  const now = Date.now();
  at.watcher.tick(now);
  assert.deepEqual(letters(at, 'pig').map((m) => m.conversation), ['run-w-1-2']);
  for (const ms of [61_000, 92_000]) at.watcher.tick(now + ms);
  assert.equal(everybody(at).length, 2);
  assert.match(letters(at, 'pig').find((m) => m.conversation === 'run-w-1-1').body, /run 1: LOST[\s\S]*npm test/);
});

test('a linked `handed`, log or beat counts for nothing', async (t) => {
  const at = await office(t);
  const secret = path.join(at.home, 'secret');
  fs.writeFileSync(secret, 'the secret\n');
  const dir = made(at, 1, {}, { handed: false });
  accept(at, 'pig', 1);
  fs.symlinkSync(secret, path.join(dir, 'handed'));
  finish(dir);
  const now = Date.now();
  at.watcher.tick(now);
  at.watcher.tick(now + 11_000);
  assert.deepEqual(everybody(at), []);

  const other = made(at, 2);
  accept(at, 'pig', 2);
  fs.rmSync(path.join(other, 'output.log'));
  fs.symlinkSync(secret, path.join(other, 'output.log'));
  finish(other);
  at.watcher.tick(now);
  assert.equal(everybody(at).length, 1);
  assert.doesNotMatch(letters(at, 'pig')[0].body, /the secret/);
});

test('a damaged list of watches is read as empty, and one that can’t be saved accepts nothing', async (t) => {
  const at = await office(t);
  made(at, 1);
  for (const text of ['{', '[]', '{"watches":[null,{"owner":4}]}']) {
    fs.writeFileSync(at.list, text);
    at.open().tick();
    assert.equal(at.watcher.hasOpen('pig'), false);
  }
  accept(at, 'pig', 1);
  at.open();
  fs.rmSync(at.list);
  fs.mkdirSync(path.join(at.list, 'in-the-way'), { recursive: true });
  assert.equal(ask(at, 'pig', 1).status, 500);
  assert.equal(at.watcher.hasOpen('pig'), false);
  at.watcher.tick();
});

test('A6: keys in the output and in a hand-edited record aren’t in the message, and the hive’s history has no run', async (t) => {
  const at = await office(t);
  const dir = made(at, 1, {}, { log: `token=${KEY}\n` });
  accept(at, 'pig', 1);
  finish(dir, { command: `curl -H "Authorization: Bearer ${KEY}"`, label: KEY, signal: undefined });
  at.watcher.tick();
  const second = made(at, 2);
  accept(at, 'pig', 2);
  finish(second, { failures: [{ id: `uses ${KEY}`, at: KEY, detail: `${KEY}\n`.repeat(100), line: 1 }], totals: { tests: 1, failed: 1 } });
  at.watcher.tick();
  const all = letters(at, 'pig');
  assert.equal(all.length, 2);
  for (const letter of all) {
    assert.doesNotMatch(JSON.stringify(letter), /A1b2C3d4/);
    assert.match(letter.body, /\[redacted\]/);
    assert.ok(Buffer.byteLength(letter.body) <= 4096 + 200);
  }
  assert.doesNotMatch(fs.readFileSync(at.list, 'utf8'), /A1b2C3d4/);
  assert.equal(execFileSync('git', ['-C', at.root, 'status', '--porcelain', '--untracked-files=all', '--', 'runs'], { encoding: 'utf8' }), '');
});

// ---- the idle reaper

const index = ts.createSourceFile('index.ts', fs.readFileSync(path.join(__dirname, '../src/main/index.ts'), 'utf8'), ts.ScriptTarget.Latest, true);

/** The tick of src/main/index.ts, with one temp that has been quiet for `quietMs()`. */
function reaper(runWatch, quietMs, tokens = 0) {
  const node = index.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'ephemeralWorkerTick');
  const code = ts.transpileModule(node.getText(index), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const reaped = [];
  const deps = {
    levelChains: { first: (id) => id },
    runWatch, liveWorkers: new Map([['worker-1', { spawnedAt: 0, from: 'god' }]]),
    readConfig: () => ({ workerIdleTimeoutMinutes: 20, defaultWorkerTokenCap: 100 }), workerSignaledDone: () => null, workerTokensUsed: () => tokens,
    ptyManager: { idleFor: () => quietMs(), kill: () => {} }, informTempAsker: (_from, subject) => reaped.push(subject), onTempFinished: () => {},
    hive: {}, teardownPty: () => deps.liveWorkers.clear(), resolveMaxTempsPerAgent: () => 0, tempQueues: () => [], startAnswered: async () => {}, sendUnansweredInboundToOrchestrator: () => {}, preservedWorktrees: new Map(), console: { warn() {}, log() {}, error: assert.fail }
  };
  const tick = new Function(...Object.keys(deps), `let workerTickRunning = false;\n${code}\nreturn ephemeralWorkerTick;`)(...Object.values(deps));
  return { reaped, tick };
}

test('the reaper leaves a waiting temp alone until its run’s limit, and gives it time to read the message', async (t) => {
  const at = await office(t);
  let now = Date.now();
  const start = now;
  t.mock.method(Date, 'now', () => now);
  const dir = made(at, 1, { startedAt: now, timeoutMs: 40 * MINUTE });
  accept(at, 'worker-1', 1);
  const { reaped, tick } = reaper(at.watcher, () => now - start);
  const to = async (minutes, beat = true) => { now = start + minutes * MINUTE; if (beat) touch(dir, now); await tick(); };
  await to(25);
  await to(39.9);
  assert.deepEqual(reaped, []);
  finish(dir, { state: 'timed-out', exitCode: 124, endedAt: now });
  await to(40);
  assert.equal(letters(at, 'worker-1').length, 1);
  await to(59);
  assert.deepEqual(reaped, [], 'its quiet time counts from the message');
  await to(60.1);
  assert.deepEqual(reaped, ['[worker reaped — idle] worker-1']);
});

test('a watch that never ends holds the reaper only until the run’s limit, and the token cap still applies', async (t) => {
  const at = await office(t);
  made(at, 1, { timeoutMs: 40 * MINUTE });
  accept(at, 'worker-1', 1);
  const now = Date.now();
  assert.equal(at.watcher.idleFor('worker-1', 30 * MINUTE, now + 39 * MINUTE), 0);
  assert.equal(at.watcher.idleFor('worker-1', 30 * MINUTE, now + 43 * MINUTE), 30 * MINUTE);
  assert.equal(at.watcher.idleFor('pig', 30 * MINUTE, now), 30 * MINUTE);
  const { reaped, tick } = reaper(at.watcher, () => 0, 101);
  await tick();
  assert.deepEqual(reaped, ['[worker reaped — token cap] worker-1']);
});

test('watched runs are looked at when no temp is running and while another tick is busy', async (t) => {
  let looked = 0;
  const { tick } = reaper({ tick: () => { looked++; }, idleFor: (_id, ms) => ms }, () => 0);
  await Promise.all([tick(), tick()]);
  assert.equal(looked, 2);
});

test('a run that names nobody, or one asked for by the Voice Agent, is not watched', async (t) => {
  const at = await office(t);
  await at.hive.ensureAgent({ id: 'ryan', name: 'ryan', provider: 'claude', cwd: at.work, isAssistant: true });
  made(at, 1);
  assert.equal(ask(at, 'pig', 1).status, 403);
  made(at, 2, { agent: 'ryan' });
  const voice = ask(at, 'ryan', 2);
  assert.deepEqual([voice.status, voice.body.code], [409, 'unsupported']);
});

test('only an ending for good, of the agent’s last terminal, drops its runs', () => {
  const node = index.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'teardownPty');
  const code = ts.transpileModule(node.getText(index), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const { RESPAWNING, PERSON_ENDS } = loadTs('src/shared/worktreeFate.ts');
  const reasons = ['sleep', 'person', 'archive', 'restart', 'revive', 'exit', 'guardrail', 'sweep', 'worker'];
  const forgottenAfter = (terminals, reason) => {
    const forgotten = [];
    const none = { forget: () => {} };
    const deps = {
      loginWatcher: none, ptyOwners: new Map(), liveWorkers: new Map(), brokerGrants: { release: () => {} },
      ptyToAgent: new Map(terminals.map((id) => [id, 'pig'])), endedAgents: new Map(), RESPAWNING, PERSON_ENDS,
      agentCommands: { look: () => {} }, attention: { terminalGone: () => {} }, codexDaemons: { stop: async () => {} }, runWatch: { forget: (id) => forgotten.push(id) },
      workerWake: none, wakeFiling: none, switchClear: none, codexSize: none, askedClear: none, askedCompact: none, clearHistory: none,
      breaker: none, telemetry: { forgetAgent: () => {} }, engineUsage: none, codexUsage: none, attempts: none, agyUsage: none,
      qwenUsage: none, liveCount: none, ledgerGate: none, hive: { stopProxyBridge: () => {}, enabled: () => false },
      worktreePaths: new Map(), plainCloneFolders: new Map(), syncKeepAwake: () => {}, console: { error: assert.fail, warn: () => {}, log: () => {} }
    };
    new Function(...Object.keys(deps), `${code}\nreturn teardownPty;`)(...Object.values(deps))(terminals[0], reason);
    return forgotten;
  };
  for (const reason of reasons) {
    assert.deepEqual(forgottenAfter(['pty-a'], reason), RESPAWNING.includes(reason) ? [] : ['pig'], reason);
    assert.deepEqual(forgottenAfter(['pty-a', 'pty-b'], reason), [], `${reason}, with another terminal`);
  }
});

// ---- on every agent's PATH

test('every agent has md-run on its PATH and is told how long to wait', { skip: !POSIX }, async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'run-launcher-')));
  const hive = new HiveManager(() => home);
  t.after(() => removeHive(home, hive));
  hive.setRunScriptPath(script);
  for (const [id, provider, wait] of [['a', 'claude', '90000'], ['b', 'codex', '8000'], ['c', 'grok', '60000']]) {
    assert.equal((await hive.ensureAgent({ id, name: id, provider, cwd: home })).env.MD_RUN_WAIT_MS, wait);
  }
  const launcher = path.join(hive.runtimeBinDir(), 'md-run');
  assert.match(execFileSync(launcher, ['--', 'echo', 'hello'], { cwd: home, env: { PATH: process.env.PATH, HIVE_ROOT: hive.root() }, encoding: 'utf8' }), /PASSED[\s\S]*hello/);
  hive.setRunScriptPath(null);
  hive.ensureHive();
  assert.equal(fs.existsSync(launcher), false, 'and with MD_RUN_OFF it goes away again');
});

test('MD_RUN_OFF=1 works in a development build only', () => {
  assert.equal(mdRunOff(false, { MD_RUN_OFF: '1' }), true);
  assert.equal(mdRunOff(true, { MD_RUN_OFF: '1' }), false);
  assert.equal(mdRunOff(false, {}), false);
  assert.equal(mdRunOff(false, { MD_RUN_OFF: '0' }), false);
});

test('a package holds md-run beside md-secret', () => {
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8'), /- from: resources\/md-run\.cjs\n {4}to: md-run\.cjs\n/);
});

test('md-run gives up on an app that takes the call and never answers', async (t) => {
  const at = await office(t);
  const silent = net.createServer(() => {});
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
  t.after(() => silent.close());
  const r = await at.js('pig', 'setTimeout(() => process.exit(6), 1200)', [], { MD_BROKER_URL: `http://127.0.0.1:${silent.address().port}`, AGENT_DIR: '/nowhere' });
  assert.equal(r.code, 6, r.out);
});
