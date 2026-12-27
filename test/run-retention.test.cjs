'use strict';

/** Old run logs are removed: by age, by count in each workspace and by size in all (src/main/retention.ts). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { runRetention } = loadTs('src/main/retention.ts');
const { RETENTION_POLICIES, planRuns } = loadTs('src/shared/retention.ts');
const { RunWatcher } = loadTs('src/main/runWatch.ts');

const NOW = Date.parse('2026-12-26T12:00:00Z');
const MINUTE = 60_000;
const DAY = 86_400_000;

function office(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'run-retention-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = path.join(home, 'hive');
  fs.mkdirSync(path.join(hive, 'runs'), { recursive: true });
  const at = { home, hive };
  at.dir = (workspace, n) => path.join(hive, 'runs', workspace, String(n));
  /** An ended run, `age` old. `over` replaces fields of its record. */
  at.run = (workspace, n, age = MINUTE, over = {}) => {
    const dir = at.dir(workspace, n);
    fs.mkdirSync(dir, { recursive: true });
    const startedAt = NOW - age;
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ v: 1, n, workspace, cwd: home, command: 'npm test', startedAt, endedAt: startedAt, timeoutMs: 30 * MINUTE, state: 'passed', ...over }));
    fs.writeFileSync(path.join(dir, 'output.log'), 'line\n');
    return dir;
  };
  at.beat = (dir, age) => {
    fs.writeFileSync(path.join(dir, 'beat'), '');
    fs.utimesSync(path.join(dir, 'beat'), (NOW - age) / 1000, (NOW - age) / 1000);
  };
  at.left = (workspace) => fs.readdirSync(path.join(hive, 'runs', workspace)).filter((f) => /^\d+$/.test(f)).map(Number).sort((a, b) => a - b);
  at.sweep = async (watchedRuns) => (await runRetention({ hiveRoot: hive, harnessHome: home, ...(watchedRuns ? { watchedRuns } : {}) }, NOW)).find((o) => o.id === 'runLogs');
  return at;
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test('A7: the 60th run keeps the newest 50, a 15-day-old run goes, and each workspace has its own count', async (t) => {
  const at = office(t);
  for (let n = 1; n <= 60; n++) at.run('one', n, (61 - n) * MINUTE);
  for (let n = 1; n <= 3; n++) at.run('two', n, n === 1 ? 15 * DAY : 13 * DAY);
  fs.writeFileSync(path.join(at.hive, 'runs', 'one', 'last'), '60');
  const stat = await at.sweep();
  assert.deepEqual(at.left('one'), range(11, 60));
  assert.deepEqual(at.left('two'), [2, 3]);
  assert.equal(stat.removed, 11);
  assert.ok(stat.freedBytes > 0);
  assert.equal(fs.readFileSync(path.join(at.hive, 'runs', 'one', 'last'), 'utf8'), '60');
});

test('over the size limit, the oldest go first, whichever workspace they are in', () => {
  const policy = { ...RETENTION_POLICIES.runLogs, maxTotalBytes: 250 };
  const runs = [['one', 1, 4], ['two', 1, 3], ['one', 2, 2], ['two', 2, 1]]
    .map(([workspace, n, days]) => ({ workspace, n, at: NOW - days * DAY, bytes: 100, running: false }));
  assert.deepEqual(planRuns(runs, policy, NOW).map((r) => `${r.workspace}/${r.n}`), ['one/1', 'two/1']);
  assert.equal(RETENTION_POLICIES.runLogs.max, 50);
  assert.equal(RETENTION_POLICIES.runLogs.maxAgeMs, 14 * DAY);
  assert.equal(RETENTION_POLICIES.runLogs.maxTotalBytes, 500 * 1024 * 1024);
});

test('a running run and a watched run stay, and count towards the size', async (t) => {
  const at = office(t);
  const running = at.run('one', 1, 20 * DAY, { state: 'running', endedAt: undefined, timeoutMs: 30 * DAY });
  at.beat(running, 5_000);
  const watched = at.run('one', 2, 20 * DAY);
  at.run('one', 3, 20 * DAY);
  await at.sweep(() => [watched]);
  assert.deepEqual(at.left('one'), [1, 2]);
  const kept = planRuns([{ workspace: 'w', n: 1, at: NOW - DAY, bytes: 300, running: true }, { workspace: 'w', n: 2, at: NOW, bytes: 1, running: false }],
    { ...RETENTION_POLICIES.runLogs, maxTotalBytes: 250 }, NOW);
  assert.deepEqual(kept.map((r) => r.n), [2]);
});

test('a run that says it is running, with an old beat or long past its limit, goes', async (t) => {
  const at = office(t);
  const over = { state: 'running', endedAt: undefined };
  at.beat(at.run('one', 1, 15 * DAY, { ...over, timeoutMs: 30 * DAY }), 2 * MINUTE);
  at.beat(at.run('one', 2, 15 * DAY, over), 5_000);
  at.run('one', 3, 15 * DAY, { ...over, timeoutMs: 30 * DAY });
  await at.sweep();
  assert.deepEqual(at.left('one'), []);
});

test('the watcher names the folders of its open watches', (t) => {
  const at = office(t);
  const dir = at.run('one', 1, MINUTE, { state: 'running', endedAt: undefined, agent: 'pig' });
  const watcher = new RunWatcher({
    file: () => path.join(at.home, 'watches.json'), root: () => at.hive, agents: () => ({ pig: {} }), send: () => {}, platform: 'darwin'
  });
  assert.deepEqual(watcher.openFolders(), []);
  assert.equal(watcher.watch('pig', { workspace: 'one', n: 1 }, NOW).status, 200);
  assert.deepEqual(watcher.openFolders(), [dir]);
});

test('links and odd names are left alone', async (t) => {
  const at = office(t);
  const away = path.join(at.home, 'away');
  fs.mkdirSync(path.join(away, '1'), { recursive: true });
  fs.writeFileSync(path.join(away, '1', 'keep'), 'mine');
  const runs = path.join(at.hive, 'runs');
  fs.symlinkSync(away, path.join(runs, 'linked-workspace'));
  fs.mkdirSync(path.join(runs, 'one', 'notes'), { recursive: true });
  fs.mkdirSync(path.join(runs, 'one', '007'));
  fs.mkdirSync(path.join(runs, 'odd name', '1'), { recursive: true });
  fs.symlinkSync(path.join(away, '1'), path.join(runs, 'one', '2'));
  fs.writeFileSync(path.join(runs, 'one', '3'), 'a file');
  for (const p of [path.join(runs, 'one', 'notes'), path.join(runs, 'one', '007'), path.join(runs, 'odd name', '1')]) fs.utimesSync(p, (NOW - 20 * DAY) / 1000, (NOW - 20 * DAY) / 1000);
  // A linked record counts for nothing, and what it leads to is not read or removed.
  const linked = at.run('one', 4, 20 * DAY);
  fs.renameSync(path.join(linked, 'run.json'), path.join(away, 'record.json'));
  fs.symlinkSync(path.join(away, 'record.json'), path.join(linked, 'run.json'));
  fs.symlinkSync(path.join(away, '1'), path.join(linked, 'inside'));
  fs.utimesSync(linked, (NOW - 20 * DAY) / 1000, (NOW - 20 * DAY) / 1000);
  await at.sweep();
  assert.deepEqual(fs.readdirSync(path.join(runs, 'one')).sort(), ['007', '2', '3', 'notes']);
  assert.ok(fs.existsSync(path.join(runs, 'odd name', '1')));
  assert.equal(fs.readFileSync(path.join(away, '1', 'keep'), 'utf8'), 'mine');
  assert.ok(fs.existsSync(path.join(away, 'record.json')));
});

test('a linked runs folder is refused', async (t) => {
  const at = office(t);
  const away = path.join(at.home, 'away');
  fs.mkdirSync(path.join(away, 'one', '1'), { recursive: true });
  fs.rmSync(path.join(at.hive, 'runs'), { recursive: true });
  fs.symlinkSync(away, path.join(at.hive, 'runs'));
  assert.match((await at.sweep()).refused, /plain/);
  assert.ok(fs.existsSync(path.join(away, 'one', '1')));
});
