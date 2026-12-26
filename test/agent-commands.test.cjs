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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unix = { skip: process.platform === 'win32' };
const P = (pid, ppid, over = {}) => ({ pid, ppid, pgid: pid, startedAt: `s${pid}`, command: 'x', ...over });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'office-commands-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

/** A stand-in agent whose command runs in a process group of its own, as Codex's do. */
async function agent(t, dir, command) {
  const out = path.join(dir, 'late.txt');
  const child = spawn(process.execPath, ['-e', `
    const c = require('node:child_process').spawn('/bin/sh', ['-c', ${JSON.stringify(command(out))}], { detached: true, stdio: 'ignore' });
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
  const real = path.join(dir, 'hive', 'agents', 'frog', 'codex-home');
  fs.mkdirSync(path.join(real, 'app-server-daemon'), { recursive: true });
  fs.writeFileSync(path.join(real, 'app-server-daemon', 'daemon.pid'), JSON.stringify({ pid: 4242, processStartTime: 's4242' }));
  const { codexRemoteAliasPath } = loadTs('src/shared/codexRemote.ts');
  const aliasRoot = path.join(dir, 'a');
  fs.mkdirSync(aliasRoot);
  fs.symlinkSync(real, codexRemoteAliasPath(real, 'frog', aliasRoot));
  const sys = { read: async () => [P(4242, 1, { command: 'codex' })], signal() {}, alive: () => true, wait: async () => {} };
  const d = new CodexDaemons({ run: async () => ({ ok: true }), sys, platform: 'darwin' });
  await d.sweep({ hiveRoot: path.join(dir, 'hive'), live: new Set(), aliasRoot });
  assert.deepEqual([d.leftover('frog'), d.leftover('pig')], [4242, null]);
});
