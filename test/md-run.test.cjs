'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const shared = loadTs('src/shared/runReceipt.ts');

const record = (over = {}) => ({
  v: 1, n: 12, workspace: 'office-species-3f9a1c', cwd: '/work', command: 'npm run test:focused',
  startedAt: 1000, endedAt: 42_000, timeoutMs: 1_800_000, state: 'failed', exitCode: 1,
  lines: 20113, bytes: 900_000, ...over
});
const logPath = '/hive/runs/office-species-3f9a1c/12/output.log';
const numbered = (count) => Array.from({ length: count }, (_, i) => `line ${i + 1}`);

// ---- src/shared/runReceipt.ts ----

test('a receipt for an unknown format gives the status, time, line count, last lines and the log', () => {
  assert.equal(shared.receiptText(record(), { logPath, tail: ['boom', 'bye'] }), [
    'run 12: FAILED, exit 1, 41 s, 20,113 lines',
    'npm run test:focused',
    'Last 2 lines:',
    '  boom',
    '  bye',
    `Full log: ${logPath}`,
    'More: md-run show 12 --lines 1-200'
  ].join('\n'));
});

test('the first line names every outcome', () => {
  const first = (over, outcome) => shared.receiptText(record(over), { logPath, outcome }).split('\n')[0];
  assert.equal(first({ state: 'passed', exitCode: 0, lines: 1, endedAt: 1200 }), 'run 12: PASSED, exit 0, <1 s, 1 line');
  assert.equal(first({ state: 'timed-out', exitCode: 124, timeoutMs: 1_800_000 }), 'run 12: TIMED OUT (limit 30 m), exit 124, 41 s, 20,113 lines');
  assert.equal(first({ state: 'stopped', exitCode: 143, signal: 'SIGTERM' }), 'run 12: STOPPED by SIGTERM, exit 143, 41 s, 20,113 lines');
  assert.equal(first({ state: 'running', endedAt: undefined, exitCode: undefined }), 'run 12: still running. This is not a result.');
  assert.equal(first({ state: 'running', endedAt: undefined, exitCode: undefined }, 'lost'), 'run 12: LOST. The run stopped reporting. This is not a result.');
});

test('a label leads the command line', () => {
  assert.equal(shared.receiptText(record({ label: 'unit tests' }), { logPath }).split('\n')[1], 'unit tests: npm run test:focused');
});

test('a receipt stays within its size, keeping the newest lines', () => {
  const tail = Array.from({ length: 20 }, (_, i) => `${i + 1} ${'é'.repeat(5000)}`);
  const text = shared.receiptText(record({ command: 'x'.repeat(10_000), label: 'y'.repeat(10_000) }), { logPath, tail });
  assert.ok(Buffer.byteLength(text) <= 4096, `${Buffer.byteLength(text)} bytes`);
  assert.match(text, /\n  20 é/);
  assert.doesNotMatch(text, /\n  1 é/);
  assert.match(text, /More: md-run show 12/);
});

test('a passing run’s receipt is under 1 KB', () => {
  const tail = numbered(20).map((l) => `${l} ${'-'.repeat(150)}`);
  const text = shared.receiptText(record({ state: 'passed', exitCode: 0 }), { logPath, tail });
  assert.ok(Buffer.byteLength(text) <= 1024, `${Buffer.byteLength(text)} bytes`);
  assert.match(text, /line 20 /);
});

test('tailOf gives the last 20 lines, cleaned and redacted even when a key began above them', () => {
  assert.deepEqual(shared.tailOf(numbered(30).join('\n') + '\n'), numbered(30).slice(10));
  assert.deepEqual(shared.tailOf('\x1b[31mred\x1b[0m\r\nprogress 1\rprogress 2\n'), ['red', 'progress 2']);
  const pem = ['-----BEGIN PRIVATE KEY-----', ...Array.from({ length: 30 }, () => 'MIIEvQIBADANBgkqhkiG9w0'), '-----END PRIVATE KEY-----'];
  assert.doesNotMatch(shared.tailOf(pem.join('\n')).join('\n'), /MIIE/);
  assert.deepEqual(shared.tailOf('half a line\nwhole\n', true), ['whole']);
  assert.deepEqual(shared.tailOf('only the end of one huge line', true), ['(a line too long to show)']);
});

test('isRunRecord takes a good record and refuses wrong types and names that are paths', () => {
  assert.equal(shared.isRunRecord(record()), true);
  assert.equal(shared.isRunRecord(record({ format: 'node-test', totals: { tests: 2, failed: 1 }, failures: [{ id: 'a > b', detail: 'no', line: 3 }] })), true);
  for (const bad of [
    null, 'run', {}, record({ v: 2 }), record({ n: '12' }), record({ n: 0 }), record({ workspace: '../x' }), record({ workspace: '..' }),
    record({ state: 'done' }), record({ startedAt: 'now' }), record({ command: 'x'.repeat(100_000) }), record({ exitCode: 1.5 }),
    record({ label: 4 }), record({ lines: -1 }), record({ failures: [{ id: 1 }] }), record({ format: 'tap' })
  ]) assert.equal(shared.isRunRecord(bad), false, JSON.stringify(bad)?.slice(0, 200));
});

test('the limits are those of the design', () => {
  assert.deepEqual({ ...shared.RUN_LIMITS }, {
    receiptBytes: 4096, failures: 30, detailed: 3, detailLines: 12, tailLines: 20,
    showLines: 200, showBytes: 16384, beatMs: 10_000, killGraceMs: 10_000,
    lostMs: 60_000, lostRecheckMs: 30_000, defaultTimeoutMs: 1_800_000, maxTimeoutMs: 14_400_000
  });
});

// ---- resources/md-run.cjs ----

const script = path.resolve(__dirname, '..', 'resources', 'md-run.cjs');
const made = [];

function tmp(prefix = 'md-run-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
}
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

/** An agent's place: a hive and a folder to work in, both thrown away afterwards. */
function office() {
  return { hive: tmp('md-run-hive-'), cwd: tmp('md-run-work-') };
}

function start(at, args, env = {}) {
  const clean = { ...process.env, HIVE_ROOT: at.hive, ...env };
  if (clean.HIVE_ROOT === null) delete clean.HIVE_ROOT;
  const child = spawn(process.execPath, [script, ...args], { cwd: at.cwd, env: clean, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, out, err })));
  return { child, done };
}
const run = (at, args, env) => start(at, args, env).done;
/** `md-run [options] -- node -e <code>` */
const runJs = (at, code, options = [], env = {}) => run(at, [...options, '--', process.execPath, '-e', code], env);

const workspaces = (at) => fs.readdirSync(path.join(at.hive, 'runs'));
const runDir = (at, n = 1) => path.join(at.hive, 'runs', workspaces(at)[0], String(n));
const readRecord = (at, n = 1) => JSON.parse(fs.readFileSync(path.join(runDir(at, n), 'run.json'), 'utf8'));
const readLog = (at, n = 1) => fs.readFileSync(path.join(runDir(at, n), 'output.log'), 'utf8');

test('A1: a passing command gives exit 0, a receipt under 1 KB and a complete log', async () => {
  const at = office();
  const r = await runJs(at, "for (let i = 1; i <= 500; i++) console.log('ok ' + i); console.error('warned')");
  assert.equal(r.code, 0, r.err);
  assert.ok(Buffer.byteLength(r.out) < 1024, `${Buffer.byteLength(r.out)} bytes`);
  assert.match(r.out, /^run 1: PASSED, exit 0, .*501 lines\n/);
  assert.ok(r.out.includes(path.join(runDir(at), 'output.log')));
  const log = readLog(at);
  assert.equal(log.split('\n').filter((l) => l.startsWith('ok ')).length, 500);
  assert.match(log, /^warned$/m);
  const rec = readRecord(at);
  assert.equal(shared.isRunRecord(rec), true);
  assert.equal(rec.state, 'passed');
  assert.equal(rec.lines, 501);
  assert.equal(rec.cwd, at.cwd);
});

test('A7: an unknown format gives the exit status, time, line count and last 20 lines', async () => {
  const at = office();
  const r = await runJs(at, "for (let i = 1; i <= 100; i++) console.log('row ' + i); process.exitCode = 3");
  assert.equal(r.code, 3);
  assert.match(r.out, /^run 1: FAILED, exit 3, (<1|\d+) s, 100 lines\n/);
  assert.match(r.out, /Last 20 lines:\n {2}row 81\n/);
  assert.match(r.out, /\n {2}row 100\nFull log: /);
  assert.equal(readRecord(at).format, undefined);
});

test('the store is private to this user, and numbers are never used again', async () => {
  const at = office();
  await runJs(at, '0');
  const dir = runDir(at);
  for (const folder of [path.join(at.hive, 'runs'), path.dirname(dir), dir]) assert.equal(fs.statSync(folder).mode & 0o777, 0o700, folder);
  for (const file of fs.readdirSync(dir)) assert.equal(fs.statSync(path.join(dir, file)).mode & 0o777, 0o600, file);
  assert.ok(fs.existsSync(path.join(dir, 'beat')));
  fs.rmSync(dir, { recursive: true });
  const r = await runJs(at, '0');
  assert.match(r.out, /^run 2: /);
  assert.equal(fs.readFileSync(path.join(path.dirname(dir), 'last'), 'utf8').trim(), '2');
});

test('arguments arrive as given, without a shell', async () => {
  const at = office();
  const r = await run(at, ['--', process.execPath, '-e', 'console.log(JSON.stringify(process.argv.slice(1)))', 'a b', '$HOME', '*', '--', '--timeout']);
  assert.equal(r.code, 0, r.err);
  assert.equal(readLog(at), '["a b","$HOME","*","--","--timeout"]\n');
});

test('a command that can’t be found has failed with 127', async () => {
  const at = office();
  const r = await run(at, ['--', 'no-such-command-here']);
  assert.equal(r.code, 127);
  assert.match(r.out, /^run 1: FAILED, exit 127, /);
  assert.match(r.out, /no-such-command-here/);
});

test('the command’s environment has no ELECTRON_RUN_AS_NODE', async () => {
  const at = office();
  await runJs(at, "console.log('as-node=' + process.env.ELECTRON_RUN_AS_NODE)", [], { ELECTRON_RUN_AS_NODE: '1' });
  assert.equal(readLog(at), 'as-node=undefined\n');
});

test('bad use exits 2 with one line and makes no run', async () => {
  const at = office();
  for (const args of [[], ['npm', 'test'], ['--'], ['--nope', '--', 'ls'], ['--timeout', 'soon', '--', 'ls'], ['--timeout', '5h', '--', 'ls'], ['--timeout', '0s', '--', 'ls'], ['--label', '--', 'ls'], ['show'], ['show', '../1'], ['show', '1', '--lines', 'x'], ['show', '1', '--grep'], ['show', '1', '--grep', '('], ['list', 'all']]) {
    const r = await run(at, args);
    assert.equal(r.code, 2, args.join(' '));
    assert.equal(r.err.trim().split('\n').length, 1, r.err);
    assert.equal(r.out, '');
  }
  const outside = await run(at, ['--', 'ls'], { HIVE_ROOT: null });
  assert.equal(outside.code, 2);
  assert.match(outside.err, /^md-run: .*agent started by the app.*\n$/);
  assert.equal(fs.existsSync(path.join(at.hive, 'runs')), false);
});

test('a linked store is refused', async () => {
  const at = office();
  const elsewhere = tmp();
  fs.symlinkSync(elsewhere, path.join(at.hive, 'runs'));
  const r = await runJs(at, '0');
  assert.equal(r.code, 1);
  assert.match(r.err, /link/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('two runs at once get their own numbers', async () => {
  const at = office();
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => runJs(at, `console.log('me ${i}')`)));
  const numbers = results.map((r) => Number(/^run (\d+):/.exec(r.out)[1]));
  assert.deepEqual([...numbers].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  numbers.forEach((n, i) => assert.equal(readLog(at, n), `me ${i}\n`));
});

test('two worktrees of one repository share a workspace, and another folder has its own', async () => {
  const at = office();
  const repo = path.join(tmp(), 'my repo!');
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const worktree = path.join(tmp(), 'elsewhere');
  git('worktree', 'add', '-q', worktree);
  await runJs({ hive: at.hive, cwd: path.join(repo, 'sub') }, '0');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'x');
  await runJs({ hive: at.hive, cwd: repo }, '0');
  await runJs({ hive: at.hive, cwd: worktree }, '0');
  assert.equal(workspaces(at).length, 1);
  const id = createHash('sha256').update(fs.realpathSync(path.join(repo, '.git'))).digest('hex').slice(0, 6);
  assert.equal(workspaces(at)[0], `myrepo-${id}`);
  const head = git('rev-parse', 'HEAD').trim();
  assert.ok(head.startsWith(readRecord(at, 1).commit));
  assert.equal(readRecord(at, 1).dirty, false);
  assert.equal(readRecord(at, 2).dirty, true);

  const plain = office();
  await runJs(plain, '0');
  const own = createHash('sha256').update(plain.cwd).digest('hex').slice(0, 6);
  assert.deepEqual(workspaces(plain), [`${path.basename(plain.cwd)}-${own}`]);
  assert.equal(readRecord(plain).commit, undefined);
  assert.equal(readRecord(plain).dirty, undefined);
});

const noisy = "const out = []; for (let i = 1; i <= 20000; i++) out.push(i === 12 ? 'connect ECONNRESET 10.0.0.1' : 'line ' + i); console.log(out.join('\\n')); process.exitCode = 1";

test('20,000 lines: a small receipt, the command’s exit code, and ranges and matches from show', async () => {
  const at = office();
  const r = await runJs(at, noisy);
  assert.equal(r.code, 1);
  assert.ok(Buffer.byteLength(r.out) < 4096);
  assert.match(r.out, /20,000 lines/);
  assert.match(r.out, /\n {2}line 20000\n/);

  const range = await run(at, ['show', '1', '--lines', '11-13']);
  assert.equal(range.code, 0, range.err);
  assert.equal(range.out, '11: line 11\n12: connect ECONNRESET 10.0.0.1\n13: line 13\n');
  assert.equal((await run(at, ['show', '1', '--lines', '19999-30000'])).out, '19999: line 19999\n20000: line 20000\n');
  assert.equal((await run(at, ['show', '1', '--lines', '7'])).out, '7: line 7\n');

  const first = await run(at, ['show', '1', '--lines', '1-20000']);
  const lines = first.out.trimEnd().split('\n');
  assert.equal(lines.length, 201);
  assert.equal(lines[199], '200: line 200');
  assert.equal(lines[200], 'More: md-run show 1 --lines 201-400');

  assert.equal((await run(at, ['show', '1', '--grep', 'ECONN'])).out, '12: connect ECONNRESET 10.0.0.1\n');
  assert.equal((await run(at, ['show', '1', '--grep', 'line 1999[89]$'])).out, '19998: line 19998\n19999: line 19999\n');
  const many = (await run(at, ['show', '1', '--grep', '^line'])).out.trimEnd().split('\n');
  assert.equal(many.length, 201);
  assert.equal(many[200], "More: md-run show 1 --grep '^line' --lines 202-");
  assert.match((await run(at, ['show', '1', '--grep', '^line', '--lines', '202-'])).out, /^202: line 202\n/);
  assert.equal((await run(at, ['show', '1', '--grep', 'nowhere'])).out, 'No lines match.\n');
});

test('show stops at 16 KB, and cuts a very long line', async () => {
  const at = office();
  await runJs(at, "for (let i = 0; i < 100; i++) console.log('w'.repeat(1000)); console.log('x'.repeat(3_000_000) + 'END')");
  const some = await run(at, ['show', '1', '--lines', '1-100']);
  assert.ok(Buffer.byteLength(some.out) <= 16384 + 100, `${Buffer.byteLength(some.out)} bytes`);
  assert.match(some.out, /\nMore: md-run show 1 --lines \d+-\d+\n$/);
  const long = await run(at, ['show', '1', '--lines', '101']);
  assert.ok(Buffer.byteLength(long.out) < 3000, `${Buffer.byteLength(long.out)} bytes`);
  assert.match(long.out, /^101: x+…\n$/);
  const found = await run(at, ['show', '1', '--grep', 'x{5}']);
  assert.ok(Buffer.byteLength(found.out) < 3000);
});

test('show finds the middle of a long line', async () => {
  const at = office();
  await runJs(at, "console.log('a '.repeat(5000) + 'NEEDLE here ' + 'b '.repeat(5000))");
  const found = await run(at, ['show', '1', '--grep', 'NEEDLE']);
  assert.match(found.out, /^1: ….*NEEDLE here.*…\n$/);
});

test('a slow pattern gives up', async () => {
  const at = office();
  await runJs(at, "console.log('a'.repeat(40) + '!')");
  const before = Date.now();
  const r = await run(at, ['show', '1', '--grep', '^(a+)+$'], { MD_RUN_TEST_GREP_MS: '500' });
  assert.equal(r.code, 1);
  assert.match(r.err, /too long/);
  assert.ok(Date.now() - before < 10_000);
});

test('show with no range prints the receipt; a missing run says so', async () => {
  const at = office();
  const r = await runJs(at, "console.log('hello')");
  const again = await run(at, ['show', '1']);
  assert.equal(again.out, r.out);
  assert.equal(again.code, 0);
  const none = await run(at, ['show', '9']);
  assert.equal(none.code, 1);
  assert.match(none.err, /no run 9/);
});

test('show and list refuse a linked log or record', async () => {
  const at = office();
  await runJs(at, '0');
  const secret = path.join(tmp(), 'private');
  fs.writeFileSync(secret, 'not for you\n');
  fs.rmSync(path.join(runDir(at), 'output.log'));
  fs.symlinkSync(secret, path.join(runDir(at), 'output.log'));
  const log = await run(at, ['show', '1', '--lines', '1']);
  assert.equal(log.code, 1);
  assert.doesNotMatch(log.out + log.err, /not for you/);
  fs.rmSync(path.join(runDir(at), 'run.json'));
  fs.symlinkSync(secret, path.join(runDir(at), 'run.json'));
  assert.equal((await run(at, ['show', '1'])).code, 1);
});

test('list prints the newest 20 runs of this workspace, one line each', async () => {
  const at = office();
  assert.equal((await run(at, ['list'])).out, 'No runs in this workspace yet.\n');
  await runJs(at, 'process.exitCode = 1', ['--label', 'unit tests']);
  const folder = path.dirname(runDir(at));
  for (let n = 2; n <= 25; n++) {
    fs.mkdirSync(path.join(folder, String(n)));
    fs.writeFileSync(path.join(folder, String(n), 'run.json'), JSON.stringify({ ...readRecord(at), n }));
  }
  const r = await run(at, ['list']);
  const lines = r.out.trimEnd().split('\n');
  assert.equal(lines.length, 20);
  assert.match(lines[0], /^run 25: FAILED, exit 1, .*unit tests: /);
  assert.match(lines[19], /^run 6: /);
  assert.equal((await run({ ...at, cwd: tmp() }, ['list'])).out, 'No runs in this workspace yet.\n');
});

// ---- ending a run

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check) {
  for (let i = 0; i < 400; i++) {
    const value = check();
    if (value) return value;
    await sleep(25);
  }
  assert.fail(`never: ${what}`);
}
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const started = [];
test.after(() => {
  for (const pid of started) if (alive(pid)) process.kill(pid, 'SIGKILL');
});

/** A command that stays until it's ended, with a child of its own, and says who they are. */
function stubborn(at, { ignore = true } = {}) {
  const pids = path.join(at.cwd, 'pids.json');
  const hold = `${ignore ? "process.on('SIGTERM', () => {});" : ''} setInterval(() => {}, 1000);`;
  const code = `
    const { spawn } = require('node:child_process');
    ${hold}
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(`${hold} console.log('child up')`)}], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.once('data', () => require('node:fs').writeFileSync(${JSON.stringify(pids)},
      JSON.stringify([process.pid, child.pid, process.ppid])));`;
  const ready = async () => {
    const found = await until('the command started', () => fs.existsSync(pids) && JSON.parse(fs.readFileSync(pids, 'utf8') || 'null'));
    started.push(...found);
    return { command: found[0], child: found[1], supervisor: found[2] };
  };
  return { code, ready };
}

const gone = (pids) => until('processes gone', () => !alive(pids.command) && !alive(pids.child));
const finalRecord = (at) => until('a final record', () => {
  const rec = readRecord(at);
  return rec.state !== 'running' && rec;
});
const FAST = { MD_RUN_TEST_KILL_GRACE_MS: '300' };

test('A4: a command and child that ignore SIGTERM are both ended at the timeout', async () => {
  const at = office();
  const job = stubborn(at);
  const running = runJs(at, job.code, ['--timeout', '2s'], FAST);
  const pids = await job.ready();
  const r = await running;
  assert.equal(r.code, 124, r.err);
  assert.match(r.out, /^run 1: TIMED OUT \(limit 2 s\), exit 124, /);
  assert.equal(alive(pids.command), false);
  assert.equal(alive(pids.child), false);
  assert.equal(readRecord(at).state, 'timed-out');
});

test('a command killed by a signal is stopped, with 128 + the signal', async () => {
  const at = office();
  const r = await runJs(at, "process.kill(process.pid, 'SIGKILL')");
  assert.equal(r.code, 137);
  assert.match(r.out, /^run 1: STOPPED by SIGKILL, exit 137, /);
  assert.equal(readRecord(at).state, 'stopped');
});

test('a cancel file stops the command', async () => {
  const at = office();
  const job = stubborn(at);
  const running = runJs(at, job.code, [], FAST);
  const pids = await job.ready();
  fs.writeFileSync(path.join(runDir(at), 'cancel'), '');
  const r = await running;
  assert.equal(r.code, 143);
  assert.match(r.out, /^run 1: STOPPED by SIGTERM, exit 143, /);
  await gone(pids);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} to md-run cancels the run and leaves at once`, async () => {
    const at = office();
    const job = stubborn(at);
    const front = start(at, ['--', process.execPath, '-e', job.code], FAST);
    const pids = await job.ready();
    front.child.kill(signal);
    const r = await front.done;
    assert.equal(r.code, 128 + os.constants.signals[signal]);
    assert.ok(fs.existsSync(path.join(runDir(at), 'cancel')));
    await gone(pids);
    assert.equal((await finalRecord(at)).state, 'stopped');
  });
}

test('a run nobody waits for is stopped', async () => {
  const at = office();
  const job = stubborn(at);
  const front = start(at, ['--', process.execPath, '-e', job.code], FAST);
  const pids = await job.ready();
  front.child.kill('SIGKILL');
  await gone(pids);
  const rec = await finalRecord(at);
  assert.equal(rec.state, 'stopped');
  assert.equal(rec.exitCode, 143);
});

test('a handed-off run goes on after its front process has gone', async () => {
  const at = office();
  const front = start(at, ['--', process.execPath, '-e', "setTimeout(() => console.log('finished'), 1500)"]);
  await until('the run', () => fs.existsSync(path.join(at.hive, 'runs')) && workspaces(at).length
    && fs.existsSync(path.join(runDir(at), 'run.json')));
  fs.writeFileSync(path.join(runDir(at), 'handed'), '', { mode: 0o600 });
  front.child.kill('SIGKILL');
  assert.equal((await finalRecord(at)).state, 'passed');
  assert.equal(readLog(at), 'finished\n');
});

test('a supervisor that is ended stops its command', async () => {
  const at = office();
  const job = stubborn(at);
  const running = runJs(at, job.code, [], FAST);
  const pids = await job.ready();
  process.kill(pids.supervisor, 'SIGTERM');
  assert.equal((await running).code, 143);
  await gone(pids);
});

test('a supervisor that dies makes the run lost, and md-run does not wait for ever', async () => {
  const at = office();
  const job = stubborn(at);
  const env = { MD_RUN_TEST_BEAT_MS: '100', MD_RUN_TEST_LOST_MS: '1000', MD_RUN_TEST_LOST_RECHECK_MS: '300' };
  const running = runJs(at, job.code, [], env);
  const pids = await job.ready();
  process.kill(pids.supervisor, 'SIGKILL');
  const before = Date.now();
  const r = await running;
  assert.equal(r.code, 1);
  assert.match(r.out, /^run 1: LOST\. /);
  assert.ok(Date.now() - before >= 1000, 'it gave up too early');
  assert.match((await run(at, ['list'], env)).out, /^run 1: LOST\. /);
  assert.match((await run(at, ['show', '1'], env)).out, /^run 1: LOST\. /);
});

test('a background process left by the command doesn’t hold the run open', async () => {
  const at = office();
  const code = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit', detached: true });
    c.unref(); console.log(c.pid);`;
  const before = Date.now();
  const r = await runJs(at, code);
  started.push(Number(readLog(at)));
  assert.equal(r.code, 0);
  assert.ok(Date.now() - before < 20_000);
});

// ---- redaction, and the two copies

const KEY = `sk-ant-api03-${'A1b2C3d4'.repeat(5)}`;
const BEARER = 'zzTOKENzz.0123456789abcdef';

test('A6: a key and a bearer token are absent from everything printed, and kept in the private log', async () => {
  const at = office();
  const code = `console.log('key ${KEY}'); console.log('Authorization: Bearer ${BEARER}');`;
  const r = await runJs(at, code, ['--label', `with ${KEY} and Bearer ${BEARER}`]);
  const printed = [
    r.out, r.err,
    (await run(at, ['show', '1'])).out,
    (await run(at, ['show', '1', '--lines', '1-9'])).out,
    (await run(at, ['show', '1', '--grep', 'sk-|Bearer'])).out,
    (await run(at, ['list'])).out,
    fs.readFileSync(path.join(runDir(at), 'run.json'), 'utf8')
  ].join('\n');
  assert.doesNotMatch(printed, /A1b2C3d4|zzTOKENzz/);
  assert.match(printed, /\[redacted\]/);
  assert.ok(readLog(at).includes(KEY) && readLog(at).includes(BEARER));
  assert.equal(fs.statSync(path.join(runDir(at), 'output.log')).mode & 0o777, 0o600);
  assert.equal((await run(at, ['show', '1', '--grep', 'A1b2'])).out, 'No lines match.\n');
});

test('a key split over lines of a range doesn’t show, wherever the range starts', async () => {
  const at = office();
  const lines = [
    'start', `export KEY=${KEY.slice(0, 20)}`, KEY.slice(20), 'token:', 'hunter2hunter2', 'Authorization: Bearer', BEARER,
    '-----BEGIN RSA PRIVATE KEY-----', ...Array.from({ length: 40 }, () => 'MIIEowIBAAKCAQEA'), '-----END RSA PRIVATE KEY-----', 'done'
  ];
  await runJs(at, `console.log(${JSON.stringify(lines.join('\n'))})`);
  for (const range of ['1-60', '2-3', '3', '4-5', '5', '7', '20-30', '40-60']) {
    const r = await run(at, ['show', '1', '--lines', range]);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.out, /A1b2|C3d4|hunter2|zzTOKEN|MIIE/, `--lines ${range}: ${r.out}`);
  }
  assert.match((await run(at, ['show', '1', '--lines', '50'])).out, /^50: done\n$/);
  assert.doesNotMatch((await run(at, ['show', '1', '--grep', '.'])).out, /A1b2|C3d4|hunter2|zzTOKEN|MIIE/);
});

test('the script and the app redact the same, and write the same receipt', () => {
  const copy = require(script);
  const app = loadTs('src/shared/redactSecrets.ts');
  const inputs = [
    '', 'ordinary prose, a1b2c3d4e5f6 and /tmp/a/b', `key ${KEY} here`, `Authorization: bearer ${BEARER}`,
    'aws_secret_access_key=abcdefgh12345678', '{"token":"abcdefgh12345678"}', 'PASSWORD: hunter2hunter2',
    'eyJhbGciOi.eyJzdWIiOi.SflKxwRJSM', 'ghp_' + 'a'.repeat(36), 'AKIAABCDEFGHIJKLMNOP', 'xoxb-1234567890-abc', 'cut off sk-ant-abcd',
    '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----', 'token:\nabcdefgh12345678', `AIza${'b'.repeat(30)}`, 'task-1234'
  ];
  for (const input of inputs) assert.equal(copy.redactSecrets(input), app.redactSecrets(input), input);
  for (const input of [null, undefined, 4]) assert.equal(copy.redactSecrets(input), app.redactSecrets(input));

  const text = inputs.join('\n');
  assert.deepEqual(copy.tailOf(text), shared.tailOf(text));
  assert.deepEqual(copy.tailOf(text, true), shared.tailOf(text, true));
  assert.deepEqual(copy.tailOf(`${text}\n\x1b[1mbold\x1b[0m\r\n`), shared.tailOf(`${text}\n\x1b[1mbold\x1b[0m\r\n`));

  const records = [
    record(), record({ state: 'passed', exitCode: 0, lines: 1, endedAt: 1500 }), record({ state: 'timed-out', exitCode: 124, timeoutMs: 90_000 }),
    record({ state: 'stopped', signal: 'SIGKILL', exitCode: 137 }), record({ state: 'stopped', endedAt: undefined, lines: 0, timeoutMs: 500 }),
    record({ state: 'running', label: `l ${KEY}`, command: `curl -H 'Authorization: Bearer ${BEARER}'\nnext` }),
    record({ label: 'é'.repeat(500), command: '😀'.repeat(500), timeoutMs: 7_200_000, state: 'timed-out' }),
    record({ format: 'node-test', totals: { tests: 412, failed: 1 }, failures: [{ id: 'group > adds', at: 'test/a.test.cjs:2', detail: `1 == 2\n${KEY}`, line: 12 }] })
  ];
  const tails = [undefined, [], ['one'], inputs, ['a-'.repeat(3000)], Array.from({ length: 40 }, () => '😀'.repeat(300))];
  for (const rec of records) {
    for (const tail of tails) {
      for (const outcome of [undefined, 'lost']) {
        assert.equal(copy.receiptText(rec, { logPath, tail, outcome }), shared.receiptText(rec, { logPath, tail, outcome }));
      }
    }
    assert.equal(copy.isRunRecord(rec), shared.isRunRecord(rec));
  }
  for (const bad of [null, {}, record({ v: 2 }), record({ workspace: '..' }), record({ totals: { tests: 1 } })]) {
    assert.equal(copy.isRunRecord(bad), shared.isRunRecord(bad));
  }
  assert.deepEqual({ ...copy.RUN_LIMITS }, { ...shared.RUN_LIMITS });
});

// Codex's sandbox on Linux with the network off refuses sockets, and Node's pipes are sockets (#59). A preload stands
// in for it: `process.stdin` ends at once, a child's piped output never comes, and `spawnSync` can't pipe any input.
test('a run is reported where Node\u2019s pipes don\u2019t work', async () => {
  const at = office();
  execFileSync('git', ['init', '-q', at.cwd]);
  const preload = path.join(tmp(), 'no-pipes.cjs');
  fs.writeFileSync(preload, `
    const cp = require('node:child_process');
    const { Readable } = require('node:stream');
    if (process.argv.includes('--supervise')) Object.defineProperty(process, 'stdin', { get: () => Readable.from([]) });
    const { spawn, spawnSync } = cp;
    const pipes = (o) => !o?.stdio || (Array.isArray(o.stdio) ? o.stdio.slice(1).includes('pipe') : o.stdio === 'pipe');
    cp.spawn = (file, args, o) => {
      const child = spawn(file, args, o);
      if (pipes(o)) { child.stdout?.destroy(); child.stderr?.destroy(); }
      return child;
    };
    cp.spawnSync = (file, args, o) => (!o?.stdio || o.stdio === 'pipe' || o.stdio[0] === 'pipe' ? { status: 0, stdout: '', error: Object.assign(new Error('EPERM'), { code: 'EPERM' }) } : spawnSync(file, args, o));
  `);
  const env = { NODE_OPTIONS: `--require ${preload}`, MD_RUN_TEST_NAMED_PIPE: '1', MD_RUN_TEST_LOST_MS: '3000', MD_RUN_TEST_LOST_RECHECK_MS: '500' };
  const { code, out } = await runJs(at, 'console.log("one"); console.error("two"); process.exit(3)', [], env);
  assert.equal(code, 3, out);
  assert.match(out, /^run 1: FAILED, exit 3, .*, 2 lines\n/);
  assert.deepEqual(readLog(at).trim().split('\n').sort(), ['one', 'two']);
  // The same workspace as a run that has pipes, and git was asked.
  assert.equal(readRecord(at).dirty, false);
  await runJs(at, '');
  assert.equal(workspaces(at).length, 1);

  const sh = (script, options = []) => run(at, [...options, '--', '/bin/sh', '-c', script], env);
  // Opening /dev/stderr again must not empty the log, and output that comes a little late is still taken.
  const late = await sh('echo one; echo warn > /dev/stderr; echo two; (sleep 0.3; echo late) & exit 0');
  assert.match(late.out, /PASSED, exit 0, .*, 4 lines\n/, late.out);
  // A process left behind that never stops writing doesn't hold the run open, nor does one that must be ended.
  const noisy = await sh('(while :; do echo y; done) & echo $! > left.pid; sleep 0.3; exit 0');
  const left = Number(fs.readFileSync(path.join(at.cwd, 'left.pid'), 'utf8'));
  started.push(left);
  assert.match(noisy.out, /PASSED, exit 0/, noisy.out);
  // Nobody reads what it writes now, so it ends, and doesn't fill the disk.
  for (const until = Date.now() + 5000; alive(left) && Date.now() < until;) await sleep(50);
  assert.equal(alive(left), false);
  // With nobody left to write, the run ends with the command. The best of a few, as the computer may be busy.
  const waits = [];
  for (let i = 0; i < 4 && !(Math.min(...waits) < 800); i++) {
    const quick = await sh(`${JSON.stringify(process.execPath)} -e 'require("fs").writeFileSync("ended", String(Date.now()))'`);
    const n = /^run (\d+): PASSED/.exec(quick.out)?.[1];
    assert.ok(n, quick.out);
    const record = readRecord(at, n);
    waits.push(record.endedAt - Number(fs.readFileSync(path.join(at.cwd, 'ended'), 'utf8')));
  }
  assert.ok(Math.min(...waits) < 800, waits.join(' '));
  const slow = await sh('while :; do echo y; done', ['--timeout', '1s']);
  assert.equal(slow.code, 124, slow.out);
});

// Codex's sandboxes on Linux each count pids from 1, so runs at the same time can share one.
test('no two writes share a temporary file, whatever the pid', async () => {
  const at = office();
  const names = path.join(tmp(), 'names');
  const preload = path.join(tmp(), 'names.cjs');
  fs.writeFileSync(preload, `
    const fs = require('node:fs');
    const { renameSync } = fs;
    fs.renameSync = (from, to) => { fs.appendFileSync(${JSON.stringify(names)}, from + '\\n'); return renameSync(from, to); };
  `);
  assert.equal((await run(at, ['--', '/bin/sh', '-c', 'exit 0'], { NODE_OPTIONS: `--require ${preload}` })).code, 0);
  const used = fs.readFileSync(names, 'utf8').trim().split('\n');
  // `last`, a beat, and the record at the start and at the end.
  assert.ok(used.length >= 4, used.join(' '));
  assert.equal(new Set(used).size, used.length, used.join(' '));
});

test('a supervisor that fails leaves, so its run is seen as lost', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'output.log'), 'in the way');
  const child = spawn(process.execPath, [script, '--supervise', dir], { cwd: dir, stdio: ['pipe', 'ignore', 'ignore'] });
  started.push(child.pid);
  const exit = new Promise((resolve) => child.on('exit', resolve));
  child.stdin.write(`${JSON.stringify({ argv: ['true'], n: 1, workspace: 'w', timeoutMs: 1000 })}\n`);
  assert.equal(await Promise.race([exit, sleep(10_000).then(() => 'still running')]), 1);
  child.stdin.destroy();
});

test('one very long unbroken word doesn’t stall the receipt or show', async () => {
  const at = office();
  const before = Date.now();
  const r = await runJs(at, "console.log('a-'.repeat(40000))");
  assert.equal(r.code, 0, r.err);
  assert.equal((await run(at, ['show', '1', '--grep', 'a-a'])).code, 0);
  assert.ok(Date.now() - before < 10_000, `${Date.now() - before} ms`);
});

// ---- review round 1

test('a linked beat is replaced, and the file it points at is left alone', async () => {
  const at = office();
  const precious = path.join(tmp(), 'precious');
  fs.writeFileSync(precious, 'precious');
  const past = new Date(2000, 0, 1);
  fs.utimesSync(precious, past, past);
  const code = `const fs = require('node:fs'), path = require('node:path');
    const runs = path.join(process.env.HIVE_ROOT, 'runs');
    const beat = path.join(runs, fs.readdirSync(runs)[0], '1', 'beat');
    fs.rmSync(beat); fs.symlinkSync(${JSON.stringify(precious)}, beat);
    setTimeout(() => {}, 800);`;
  const r = await runJs(at, code, [], { MD_RUN_TEST_BEAT_MS: '100' });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(fs.readFileSync(precious, 'utf8'), 'precious');
  assert.equal(fs.statSync(precious).mtimeMs, past.getTime());
  assert.ok(fs.lstatSync(path.join(runDir(at), 'beat')).isFile());
});

test('a link standing in for a beat doesn’t keep a dead run alive', async () => {
  const at = office();
  await runJs(at, '0');
  fs.writeFileSync(path.join(runDir(at), 'run.json'), JSON.stringify({ ...readRecord(at), state: 'running', startedAt: 1000 }));
  const busy = path.join(tmp(), 'busy');
  fs.writeFileSync(busy, 'x');
  fs.rmSync(path.join(runDir(at), 'beat'));
  fs.symlinkSync(busy, path.join(runDir(at), 'beat'));
  assert.match((await run(at, ['list'])).out, /^run 1: LOST\. /);
});

test('a run folder swapped for a link gets nothing written through it', async () => {
  const at = office();
  const victim = tmp();
  for (const name of ['run.json', 'beat']) fs.writeFileSync(path.join(victim, name), 'precious');
  const code = `const fs = require('node:fs'), path = require('node:path');
    const runs = path.join(process.env.HIVE_ROOT, 'runs');
    const dir = path.join(runs, fs.readdirSync(runs)[0], '1');
    fs.renameSync(dir, dir + '.moved'); fs.symlinkSync(${JSON.stringify(victim)}, dir);
    setTimeout(() => {}, 800);`;
  const env = { MD_RUN_TEST_BEAT_MS: '100', MD_RUN_TEST_LOST_MS: '1500', MD_RUN_TEST_LOST_RECHECK_MS: '300' };
  const r = await runJs(at, code, [], env);
  assert.equal(r.code, 1, r.out + r.err);
  for (const name of ['run.json', 'beat']) assert.equal(fs.readFileSync(path.join(victim, name), 'utf8'), 'precious', name);
  assert.deepEqual(fs.readdirSync(victim).sort(), ['beat', 'run.json']);
});

test('a key block beginning where another ends stays hidden', async () => {
  const begin = '-----BEGIN PRIVATE KEY-----';
  const end = '-----END PRIVATE KEY-----';
  const oneLine = [`${begin} a ${end} ${begin}`, 'MIIEvQIBADANBg', 'end'];
  const inside = [begin, 'MIIEvQIBADANBg', `${end}${begin}`, 'MIIEowIBAAKCAQ', end, 'after'];
  for (const lines of [oneLine, inside]) {
    assert.doesNotMatch(shared.tailOf(lines.join('\n')).join('\n'), /MIIE/);
    const at = office();
    await runJs(at, `console.log(${JSON.stringify(lines.join('\n'))})`);
    assert.doesNotMatch((await run(at, ['show', '1', '--lines', '1-9'])).out, /MIIE/);
    assert.deepEqual(require(script).tailOf(lines.join('\n')), shared.tailOf(lines.join('\n')));
  }
  assert.equal(shared.tailOf(inside.join('\n')).at(-1), 'after');
});

test('a web token with a very long part is still redacted', async () => {
  const token = `eyJ${'A'.repeat(10)}.eyJ${'B'.repeat(5000)}.SIGNATUREsignature12345`;
  assert.doesNotMatch(shared.tailOf(token).join('\n'), /SIGNATURE|eyJ/);
  const at = office();
  await runJs(at, `console.log(${JSON.stringify(token)})`);
  assert.doesNotMatch((await run(at, ['show', '1', '--grep', '.'])).out, /SIGNATURE|eyJ/);
});

test('a `last` that isn’t a sensible number is ignored', async () => {
  for (const bad of ['Infinity', '9007199254740993', '1e300', '-5', '2.5']) {
    const at = office();
    await runJs(at, '0');
    const folder = path.dirname(runDir(at));
    fs.writeFileSync(path.join(folder, 'last'), `${bad}\n`);
    const front = start(at, ['--', process.execPath, '-e', '0']);
    const stuck = setTimeout(() => front.child.kill('SIGKILL'), 15_000);
    const r = await front.done;
    clearTimeout(stuck);
    assert.equal(r.code, 0, `${bad}: ${r.out}${r.err}`);
    assert.match(r.out, /^run 2: PASSED/, bad);
  }
});

test('a passing receipt stays under 1 KB with a long label and command in Japanese', () => {
  const rec = record({ state: 'passed', exitCode: 0, label: 'あ'.repeat(80), command: 'い'.repeat(300) });
  for (const receipt of [shared.receiptText, require(script).receiptText]) {
    const text = receipt(rec, { logPath, tail: ['ok'] });
    assert.ok(Buffer.byteLength(text) <= 1024, `${Buffer.byteLength(text)} bytes`);
    assert.match(text, /あ+…: い+…/);
  }
  assert.equal(require(script).receiptText(rec, { logPath }), shared.receiptText(rec, { logPath }));
});

test('the script’s redaction rules are the app’s, line for line', () => {
  const code = (fn) => fn.toString().replace(/^\s*\/\/.*$/gm, '').replace(/\s+/g, '');
  assert.equal(code(require(script).redactSecrets), code(loadTs('src/shared/redactSecrets.ts').redactSecrets));
});

test('a supervisor given a linked run folder writes nothing into it', async () => {
  const victim = tmp();
  const dir = path.join(tmp(), '1');
  fs.symlinkSync(victim, dir);
  const child = spawn(process.execPath, [script, '--supervise', dir], { cwd: victim, stdio: ['pipe', 'ignore', 'ignore'] });
  started.push(child.pid);
  const exit = new Promise((resolve) => child.on('exit', resolve));
  child.stdin.write(`${JSON.stringify({ argv: ['true'], n: 1, workspace: 'w', timeoutMs: 1000 })}\n`);
  assert.equal(await Promise.race([exit, sleep(10_000).then(() => 'still running')]), 1);
  assert.deepEqual(fs.readdirSync(victim), []);
  child.stdin.destroy();
});
