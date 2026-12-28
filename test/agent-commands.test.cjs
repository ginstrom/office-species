'use strict';
// Commands an agent started must not outlive it unseen: a second copy may only
// start once the first is stopped, or the person has been told about it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const loadTs = require('./load-ts.cjs');
const { AgentCommands, parseProcesses, readProcesses, stopProcesses, treeOf } = loadTs('src/main/agentCommands.ts');
const { CodexDaemons, stopCodexDaemon } = loadTs('src/main/codexDaemons.ts');
const { sweepStaleAgents } = loadTs('src/main/staleAgents.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unix = { skip: process.platform === 'win32' };
const P = (pid, ppid, over = {}) => ({ pid, ppid, pgid: pid, startedAt: `s${pid}`, command: 'x', ...over });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'office-commands-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

/** Made-up processes, which end when they're killed. */
function table(rows) {
  const s = { rows, killed: [], read: async () => s.rows.filter((p) => !s.killed.includes(p.pid)), signal: (pid, sig) => { if (sig === 'SIGKILL') s.killed.push(pid); }, alive: () => true, wait: async () => {} };
  return s;
}

/** A Codex home whose pid file names this process. */
function codexHome(dir, pid, processStartTime) {
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, 'app-server-daemon'), { recursive: true });
  fs.writeFileSync(path.join(home, 'app-server-daemon', 'daemon.pid'), JSON.stringify({ pid, processStartTime }));
  return home;
}

/** A stand-in agent whose command runs in a process group of its own, as Codex's do. */
async function agent(t, dir, command, sh = '/bin/sh') {
  const out = path.join(dir, 'late.txt');
  const child = spawn(process.execPath, ['-e', `
    const c = require('node:child_process').spawn(${JSON.stringify(sh)}, ['-c', ${JSON.stringify(command(out))}], { detached: true, stdio: 'ignore' });
    console.log(c.pid); setInterval(() => {}, 1000);`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const shell = Number(await new Promise((r) => child.stdout.once('data', (d) => r(String(d)))));
  t.after(() => { for (const pid of [-shell, -child.pid]) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } });
  return { pid: child.pid, shell, out };
}

test('one line of ps', () => {
  const [p] = parseProcesses('  20149     1 20149 Ss   Sat Dec 26 12:01:52 2026 /Applications/A B/x\n 7 1 7 Z Sat Dec  6 12:01:52 2026 <defunct>\n');
  assert.deepEqual(p, { pid: 20149, ppid: 1, pgid: 20149, startedAt: 'Sat Dec 26 12:01:52 2026', command: '/Applications/A B/x' });
});

test('a tree is what it started, and whoever is in a group it leads', () => {
  const all = [P(10, 1), P(11, 10), P(12, 11), P(13, 1, { pgid: 11 }), P(20, 1), P(21, 20)];
  assert.deepEqual(treeOf(all, [all[0]]).map((p) => p.pid), [10, 11, 12, 13]);
});

test('a command is stopped with everything it would do next, and never a stranger with its number', unix, async (t) => {
  const a = await agent(t, temp(t), (out) => `sleep 1; echo late > ${out}`);
  const shell = (await readProcesses()).find((p) => p.pid === a.shell);
  assert.deepEqual(await stopProcesses([{ ...shell, startedAt: 'another time' }]), { stopped: [], left: [] });
  assert.equal(alive(a.shell), true);
  const { stopped, left } = await stopProcesses([shell]);
  assert.ok(stopped.includes(a.shell));
  assert.deepEqual(left, []);
  await sleep(1300);
  assert.equal(fs.existsSync(a.out), false, 'its next step ran');
});

test('what can’t be looked up or stopped is reported', async () => {
  const row = { pid: 5, startedAt: 's5', command: 'x' };
  assert.deepEqual((await stopProcesses([row], { read: async () => null, signal() {}, alive: () => true, wait: async () => {} })).left, [row]);
  assert.deepEqual((await stopProcesses([row], { read: async () => [P(5, 1)], signal() {}, alive: () => true, wait: async () => {} })).left.map((p) => p.pid), [5]);
});

test('after a crash the next launch stops the command, though the agent that started it has gone', unix, async (t) => {
  const dir = temp(t);
  const file = path.join(dir, 'commands.json');
  const a = await agent(t, dir, (out) => `sleep 60; echo late > ${out}`);
  const first = new AgentCommands(file, { roots: () => new Map([['pig', [a.pid]]]) });
  await first.scan();
  process.kill(a.pid, 'SIGKILL');
  await sleep(100);
  assert.equal(alive(a.shell), true, 'the command outlived the agent');
  const next = new AgentCommands(file, { roots: () => new Map() });
  await next.sweep();
  assert.equal(await next.leftover('pig'), null);
  assert.equal(alive(a.shell), false);
});

test('a command left by an agent that had ended by itself is not stopped, but it is reported', unix, async (t) => {
  const dir = temp(t);
  const file = path.join(dir, 'commands.json');
  const a = await agent(t, dir, () => 'sleep 60');
  let roots = new Map([['pig', [a.pid]]]);
  const first = new AgentCommands(file, { roots: () => roots });
  await first.scan();
  process.kill(a.pid, 'SIGKILL');
  roots = new Map();
  await first.scan();
  const next = new AgentCommands(file, { roots: () => roots });
  await next.sweep();
  await next.scan();
  assert.equal(await next.leftover('pig'), a.shell);
  assert.equal(await next.leftover('frog'), null);
  process.kill(-a.shell, 'SIGKILL');
  await sleep(100);
  assert.equal(await next.leftover('pig'), null);
});

test('something it set going on its own while it was alive isn’t its command any more', async (t) => {
  let all = [P(10, 1), P(11, 10)];
  const c = new AgentCommands(path.join(temp(t), 'c.json'), { roots: () => new Map([['pig', [10]]]), sys: { read: async () => all, signal() {}, alive: () => true, wait: async () => {} } });
  await c.scan();
  assert.deepEqual(c.recorded().map((r) => r.pid), [11]);
  all = [P(10, 1), P(11, 1)];
  await c.scan();
  assert.deepEqual(c.recorded(), []);
});

test('it looks while somebody is in a turn, and stops looking after', async (t) => {
  let reads = 0;
  const c = new AgentCommands(path.join(temp(t), 'c.json'), { every: 5, roots: () => new Map([['pig', [10]]]), sys: { read: async () => { reads++; return []; }, signal() {}, alive: () => true, wait: async () => {} } });
  c.noteHook('pig', 'UserPromptSubmit');
  await sleep(30);
  assert.equal(reads, 0, 'no tool, no look');
  c.noteHook('pig', 'PreToolUse');
  await sleep(80);
  assert.ok(reads > 1);
  c.noteHook('pig', 'Stop');
  await sleep(30);
  const now = reads;
  await sleep(40);
  assert.equal(reads, now);
});

test('the launch sweep stops a Codex daemon together with the command it is running', unix, async (t) => {
  const dir = temp(t);
  const a = await agent(t, dir, (out) => `sleep 1; echo late > ${out}`);
  const live = (await readProcesses()).find((p) => p.pid === a.pid);
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, 'app-server-daemon'), { recursive: true });
  fs.writeFileSync(path.join(home, 'app-server-daemon', 'daemon.pid'), JSON.stringify({ pid: a.pid, processStartTime: live.startedAt }));
  // The stand-in is node, so say it's codex, as ps would.
  const read = async () => (await readProcesses()).map((p) => (p.pid === a.pid ? { ...p, command: '/usr/local/bin/codex' } : p));
  const sys = { read, signal: (pid, s) => { try { process.kill(pid, s); } catch { /* gone */ } }, alive, wait: sleep };
  const run = async () => { throw new Error('codex is not asked: the turn would go on while it answers'); };
  const r = await stopCodexDaemon({ home, executable: 'codex', env: {} }, { run, sys }, { now: true });
  assert.equal(r.ran, true);
  assert.deepEqual(r.left, []);
  assert.deepEqual([alive(a.pid), alive(a.shell)], [false, false]);
  await sleep(1300);
  assert.equal(fs.existsSync(a.out), false);
});

test('a daemon the launch sweep can’t stop is reported for its agent', async (t) => {
  const dir = temp(t);
  const real = path.join(dir, 'private', 'frog', '.codex');
  fs.mkdirSync(path.join(real, 'app-server-daemon'), { recursive: true });
  fs.writeFileSync(path.join(real, 'app-server-daemon', 'daemon.pid'), JSON.stringify({ pid: 4242, processStartTime: 's4242' }));
  const { codexRemoteAliasPath } = loadTs('src/shared/codexRemote.ts');
  const aliasRoot = path.join(dir, 'a');
  fs.mkdirSync(aliasRoot);
  fs.symlinkSync(real, codexRemoteAliasPath(real, 'frog', aliasRoot));
  const sys = { read: async () => [P(4242, 1, { command: 'codex' })], signal() {}, alive: () => true, wait: async () => {} };
  const d = new CodexDaemons({ run: async () => ({ ok: true }), sys, platform: 'darwin' });
  await d.sweep({ agentsDir: path.join(dir, 'private'), live: new Set(), aliasRoot });
  assert.deepEqual([d.leftover('frog'), d.leftover('pig')], [4242, null]);
});

test('a daemon an older version left is found by its old link, though its home was moved out of the hive', unix, async (t) => {
  const dir = temp(t);
  const { codexRemoteAliasPath } = loadTs('src/shared/codexRemote.ts');
  const [oldAgents, agentsDir, oldLinks] = ['hive/agents', 'private', 'mdc'].map((d) => path.join(dir, d));
  const pids = path.join(agentsDir, 'frog', '.codex', 'app-server-daemon');
  fs.mkdirSync(pids, { recursive: true });
  fs.mkdirSync(oldLinks);
  fs.writeFileSync(path.join(pids, 'daemon.pid'), JSON.stringify({ pid: 4242, processStartTime: 's4242' }));
  const was = path.join(oldAgents, 'frog', '.codex');
  fs.symlinkSync(was, codexRemoteAliasPath(was, 'frog', oldLinks));
  let rows = [P(4242, 1, { command: 'codex' })];
  const sys = { read: async () => rows, signal() { rows = []; }, alive: () => rows.length > 0, wait: async () => {} };
  const d = new CodexDaemons({ run: async () => ({ ok: true }), sys, platform: 'darwin' });
  // What waits for the daemons to be gone is done before anybody is started.
  const order = [];
  const swept = d.sweep({ agentsDir, live: new Set(), aliasRoot: path.join(dir, 'none'), old: { agentsDir: oldAgents, aliasRoot: oldLinks }, after: () => order.push(`after, ${rows.length} left`) });
  await d.settled(5000).then(() => order.push('settled'));
  assert.deepEqual([await swept, order], [['frog'], ['after, 0 left', 'settled']]);
});

test('an old Codex pid file whose number is somebody else’s now leads to nothing', unix, async (t) => {
  const dir = temp(t);
  const a = await agent(t, dir, () => 'sleep 60; true');
  const daemons = new CodexDaemons({ run: async () => ({ ok: true }) });
  daemons.remember('frog', { home: codexHome(dir, a.pid, 'Mon Jan  5 01:01:01 2026'), executable: 'codex', env: {} });
  const c = new AgentCommands(path.join(dir, 'c.json'), { roots: () => new Map([['frog', [...daemons.pids('frog')]]]) });
  await c.scan();
  assert.deepEqual(c.recorded(), []);
  await c.quit();
  assert.equal(alive(a.shell), true);
});

test('what a Codex daemon has running is recorded only while the number, the time and the name are the daemon’s', async (t) => {
  const dir = temp(t);
  const daemons = new CodexDaemons({ run: async () => ({ ok: true }) });
  daemons.remember('frog', { home: codexHome(dir, 10, 'Mon Jan  5 01:01:01 2026'), executable: 'codex', env: {} });
  const sys = table([]);
  const c = new AgentCommands(path.join(dir, 'c.json'), { roots: () => new Map([['frog', daemons.pids('frog')]]), sys });
  const daemon = { startedAt: 'Mon Jan 5 01:01:01 2026', command: '/usr/local/bin/codex' };
  for (const [over, want] of [[{ command: '/bin/zsh' }, []], [{ startedAt: 'Mon Jan 5 01:01:02 2026' }, []], [{}, [11]]]) {
    sys.rows = [P(10, 1, { ...daemon, ...over }), P(11, 10)];
    await c.scan();
    assert.deepEqual(c.recorded().map((r) => r.pid), want);
  }
});

test('a shell that became its own last command is reported, and not stopped', unix, async (t) => {
  const dir = temp(t);
  const file = path.join(dir, 'c.json');
  const a = await agent(t, dir, () => 'sleep 1; exec sleep 60');
  const first = new AgentCommands(file, { roots: () => new Map([['pig', [a.pid]]]) });
  await first.scan();
  const was = first.recorded().find((r) => r.pid === a.shell).command;
  process.kill(a.pid, 'SIGKILL');
  for (let i = 0; i < 50 && (await readProcesses()).find((p) => p.pid === a.shell).command === was; i++) await sleep(100);
  const next = new AgentCommands(file, { roots: () => new Map() });
  await next.sweep();
  assert.equal(alive(a.shell), true, 'its name isn’t the one that was recorded');
  assert.equal(await next.leftover('pig'), a.shell);
  assert.equal(await new AgentCommands(file, { roots: () => new Map() }).leftover('pig'), a.shell, 'and it’s still known at the launch after');
});

test('a look under way when the app quits doesn’t save the commands from being stopped', async (t) => {
  const sys = table([P(900001, 1), P(900002, 900001)]);
  let roots = new Map([['pig', [900001]]]);
  const c = new AgentCommands(path.join(temp(t), 'c.json'), { roots: () => roots, sys, every: 1 });
  await c.scan();
  const read = sys.read;
  let release;
  sys.read = async () => { sys.read = read; await new Promise((r) => { release = r; }); return read(); };
  const look = c.scan();
  await sleep(5);
  // quit() reads the real processes, where these aren't, so put back what it would have found.
  const rows = c.recorded();
  const quit = c.quit();
  c.rows = rows;
  roots = new Map(); // the agents are stopped at once after it
  c.look();
  c.noteHook('pig', 'PreToolUse');
  release();
  await Promise.all([look, quit]);
  assert.deepEqual(sys.killed, [900002]);
  let reads = 0;
  sys.read = async () => { reads++; return []; };
  await sleep(30);
  assert.equal(reads, 0, 'nor is there another look');
});

test('quitting during the launch sweep still stops what the agents have running now', async (t) => {
  const file = path.join(temp(t), 'c.json');
  const row = (pid) => ({ agent: 'pig', root: 1000, pid, startedAt: `s${pid}`, command: 'x' });
  fs.writeFileSync(file, JSON.stringify([row(900002)]));
  const sys = table([P(900002, 1), P(900003, 1)]);
  const c = new AgentCommands(file, { roots: () => new Map(), sys });
  const read = sys.read;
  let release;
  sys.read = async () => { sys.read = read; await new Promise((r) => { release = r; }); return read(); };
  const sweep = c.sweep();
  await sleep(5);
  const quit = c.quit();
  c.rows = [row(900002), row(900003)]; // what quit() would have found
  release();
  await Promise.all([sweep, quit]);
  assert.deepEqual(sys.killed, [900002, 900003]);
});

test('an agent left by an earlier run whose number changes hands before its turn comes is spared', unix, async (t) => {
  // Both are ours when the sweep checks. By the time it has stopped the first, the second is a stranger's.
  const pids = [];
  for (let i = 0; i < 2; i++) {
    const child = spawn('sleep', ['60'], { stdio: 'ignore' });
    t.after(() => child.kill('SIGKILL'));
    pids.push(child.pid);
  }
  const [a, b] = pids;
  const sys = table([P(a, 1), P(b, 1)]);
  const signal = sys.signal;
  sys.signal = (pid, sig) => { signal(pid, sig); if (pid === a && sig === 'SIGKILL') sys.rows = [P(b, 1, { startedAt: 'later' }), P(77, b)]; };
  const rows = pids.map((pid) => ({ id: `t${pid}`, pid, startedAt: 'then', command: 'codex' }));
  const r = await sweepStaleAgents(rows, () => {}, async (ids) => new Map(ids.map((pid) => [pid, { startedAt: 'then', command: 'codex' }])), sys);
  assert.deepEqual(sys.killed, [a]);
  assert.deepEqual([r.killed.map((e) => e.pid), r.spared.map((e) => e.pid)], [[a], [b]]);
});
