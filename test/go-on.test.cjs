'use strict';
// What's checked before somebody goes on with work the app cut off.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');
const { GoOn } = loadTs('src/main/goOn.ts');
const { placeOf } = loadTs('src/core/workPlace.ts');

const was = { path: '/work', repo: '/work/.git', branch: 'main', commit: 'a'.repeat(40) };
function office(over = {}) {
  const o = { started: [], went: [], places: [] };
  o.goOn = new GoOn({
    begun: () => [{ agent: 'pig', place: { ...was } }],
    setPlace: (_job, agent, place) => o.places.push([agent, place]),
    carryOn: (job, fresh) => { o.went.push([job, [...fresh]]); return true; },
    running: () => false, leftover: async () => null, placeOf: (p) => ({ ...was, path: p }),
    start: async (agent, how) => { o.started.push([agent, how]); return { ok: true }; },
    ...over
  });
  return o;
}
const kinds = (a) => a.problems.map((p) => p.kind);

test('with everything as it was, they go on with the same session in the same folder', async () => {
  const o = office();
  assert.deepEqual(await o.goOn.go('job-1'), { ok: true, problems: [] });
  assert.deepEqual(o.started, [['pig', { cwd: '/work', fresh: false }]]);
  assert.deepEqual(o.went, [['job-1', []]]);
});

test('two clicks start one', async () => {
  const o = office();
  await Promise.all([o.goOn.go('job-1'), o.goOn.go('job-1')]);
  assert.equal(o.started.length, 1);
  assert.equal(o.went.length, 1);
});

test('nobody starts over an earlier copy, in a changed folder, or in one that has gone', async () => {
  for (const [over, kind] of [
    [{ leftover: async () => 42 }, 'running'],
    [{ placeOf: () => null }, 'gone'],
    [{ placeOf: () => ({ ...was, commit: 'b'.repeat(40) }) }, 'changed'],
    [{ placeOf: () => ({ ...was, branch: 'other' }) }, 'changed']
  ]) {
    const o = office(over);
    const answer = await o.goOn.go('job-1');
    assert.equal(answer.ok, false);
    assert.deepEqual(kinds(answer), [kind]);
    assert.deepEqual([o.started, o.went], [[], []], kind);
  }
});

test('somebody already at work is never started again', async () => {
  const o = office({ running: () => true, leftover: async () => { throw new Error('not asked'); } });
  assert.equal((await o.goOn.go('job-1')).ok, true);
  assert.deepEqual(o.started, []);
});

test('one person’s problem starts nobody else', async () => {
  const o = office({ begun: () => [{ agent: 'pig', place: was }, { agent: 'frog', place: { path: '/gone' } }], placeOf: (p) => (p === '/gone' ? null : was) });
  assert.deepEqual(kinds(await o.goOn.go('job-1')), ['gone']);
  assert.deepEqual(o.started, []);
});

test('a lost session is only replaced when the person says so', async () => {
  let opens = false;
  const o = office({ start: async (_agent, how) => (how.fresh || opens ? { ok: true } : { ok: false, noSession: true, error: 'x' }) });
  assert.deepEqual(kinds(await o.goOn.go('job-1')), ['session']);
  assert.deepEqual(o.went, []);
  assert.equal((await o.goOn.go('job-1', { fresh: ['pig'] })).ok, true);
  assert.deepEqual(o.went, [['job-1', ['pig']]]);
});

test('waking them yourself is checked like going on, and starts nobody new unless you say so', async () => {
  const asks = (over) => office({ begunBy: () => [{ ...was }], ...over });
  let o = asks();
  assert.deepEqual(await o.goOn.wake('pig'), { ok: true, problems: [] });
  assert.deepEqual(o.started, [['pig', { cwd: '/work', fresh: false }]]);
  assert.deepEqual(o.went, [], 'it wakes them, and the job still waits');
  o = asks({ leftover: async () => 42 });
  assert.deepEqual(kinds(await o.goOn.wake('pig', true)), ['running'], 'a new session is a second copy too');
  assert.deepEqual(o.started, []);
  o = asks({ placeOf: () => ({ ...was, commit: 'b'.repeat(40) }) });
  assert.deepEqual(kinds(await o.goOn.wake('pig')), ['changed']);
  o = asks({ start: async (_a, how) => (how.fresh ? { ok: true } : { ok: false, noSession: true, error: 'x' }) });
  assert.deepEqual(kinds(await o.goOn.wake('pig')), ['session']);
  assert.equal((await o.goOn.wake('pig', true)).ok, true);
  // They had never started, so there's no session to lose.
  o = asks({ begunBy: () => [] });
  await o.goOn.wake('pig');
  assert.deepEqual(o.started, [['pig', { fresh: false, unbegun: true }]]);
});

test('choosing a folder takes it as it is, but it has to be there', async () => {
  const o = office({ placeOf: (p) => (p === '/new' ? { path: '/new' } : null) });
  assert.deepEqual(kinds(await o.goOn.go('job-1', { folders: { pig: '/nowhere' } })), ['gone']);
  assert.equal((await o.goOn.go('job-1', { folders: { pig: '/new' } })).ok, true);
  assert.equal(o.started[0][1].cwd, '/new');
  assert.deepEqual(o.places, [['pig', { path: '/new' }]]);
});

test('where the files stand: a branch, a packed branch, a worktree, no branch, and no repository', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-place-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const repo = path.join(home, 'repo');
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  fs.mkdirSync(repo);
  assert.deepEqual(placeOf(repo), { path: repo });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const one = git('rev-parse', 'HEAD');
  assert.deepEqual(placeOf(repo), { path: repo, repo: path.join(repo, '.git'), branch: 'main', commit: one });
  // Files that aren't committed are the agent's own work.
  fs.writeFileSync(path.join(repo, 'a'), 'x');
  assert.equal(placeOf(repo).commit, one);
  git('pack-refs', '--all');
  assert.equal(placeOf(repo).commit, one);
  git('worktree', 'add', '-q', '-b', 'agent/pig', path.join(home, 'tree'));
  assert.deepEqual([placeOf(path.join(home, 'tree')).branch, placeOf(path.join(home, 'tree')).commit], ['agent/pig', one]);
  git('checkout', '-q', '--detach');
  assert.deepEqual([placeOf(repo).branch, placeOf(repo).commit], [undefined, one]);
  assert.equal(placeOf(path.join(home, 'nowhere')), null);
});
