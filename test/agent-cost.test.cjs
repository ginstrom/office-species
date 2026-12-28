'use strict';
// The parts of the paid comparisons that spend money or could open the wrong
// office (tools/agent-cost.cjs). The comparisons themselves are run by hand.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FIRST_ESTIMATE, nextTemp, costOfRow, assertIsolated, suiteCommands } = require('../tools/agent-cost.cjs');

test('the first temp is counted at $0.60, and none starts that could pass the budget', () => {
  assert.equal(FIRST_ESTIMATE, 0.6);
  assert.deepEqual(nextTemp([], 0.6), { spent: 0, estimate: 0.6, start: true });
  assert.equal(nextTemp([], 0.59).start, false);
});

test('later temps are counted at the dearest one so far', () => {
  assert.deepEqual(nextTemp([0.2, 0.3, 0.1], 1), { spent: 0.6, estimate: 0.3, start: true });
  assert.equal(nextTemp([0.2, 0.3, 0.1], 0.89).start, false);
});

test('a row costs its own figure, and an unknown price counts at the dearest row', () => {
  assert.equal(costOfRow({ usd: 0.25, usdFrom: 'engine' }), 0.25);
  // claude-opus-4-1: $15 in, $75 out, $1.50 read, $18.75 written, per million.
  assert.equal(costOfRow({ tokens: { input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6 } }), 110.25);
  assert.equal(costOfRow({}), null);
  assert.equal(costOfRow(null), null);
});

test('only fresh folders under the temporary folder may be opened', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cost-test-'));
  try {
    const own = path.join(os.homedir(), 'Library', 'Application Support', 'office-species');
    assert.doesNotThrow(() => assertIsolated([path.join(root, 'data'), path.join(root, 'office')], [own]));
    assert.throws(() => assertIsolated([own], [own]), /your own/);
    assert.throws(() => assertIsolated([own], []), /not a temporary folder/);
    assert.throws(() => assertIsolated([path.join(os.homedir(), 'office')], []), /not a temporary folder/);
    assert.throws(() => assertIsolated([os.tmpdir()], []), /not a temporary folder/);
    assert.throws(() => assertIsolated([path.join(root, 'office')], [path.join(root, 'office')]), /your own/);
    // A link out of the temporary folder is followed.
    fs.symlinkSync(os.homedir(), path.join(root, 'home'));
    assert.throws(() => assertIsolated([path.join(root, 'home', 'office')], []), /not a temporary folder/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the commands that ran a suite are told apart from reading a log', () => {
  const commands = ['md-run -- node --test test/a.test.js', 'md-run show 1 --failure x', 'cat test/a.test.js', 'cd . && node --test test/a.test.js', 'runlog run -- npm test', 'grep -n "node --test" package.json'];
  assert.deepEqual(suiteCommands(commands), [commands[0], commands[3], commands[4]]);
  // Writing about a run isn't one, in a heredoc or in backticks.
  assert.deepEqual(suiteCommands(["python3 - <<'E'\nb = \"\"\"FAILED:\nnode --test test/a.test.js exited 1\"\"\"\nE", 'echo "ran\n`node --test` failed"']), []);
  assert.equal(suiteCommands(['/usr/local/bin/node --test', "cat > x <<EOF\nhi\nEOF\nnode --test"]).length, 2);
});

// ── the levels comparison (cost-14) ─────────────────────────────────────────

const { spawnSync } = require('node:child_process');
const levels = require('../tools/agent-cost-levels.cjs');

/** Run a job's suite as a temp would, with only these settings. */
function suite(job, settings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cost-job-'));
  try {
    levels.makeJob(job, root);
    // NODE_TEST_CONTEXT is this run's own, and would make the inner one report to it.
    const { NODE_TEST_CONTEXT: _mine, ...env } = process.env;
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], { cwd: root, env: { ...env, ...settings }, encoding: 'utf8' });
    const count = (name) => Number(run.stdout.match(new RegExp(`^# ${name} (\\d+)$`, 'm'))?.[1]);
    const files = (name) => fs.readFileSync(path.join(root, name), 'utf8');
    return { status: run.status, out: run.stdout, pass: count('pass'), fail: count('fail'), files: { ciEnv: job === 'env' ? files('ci.env') : '', cache: job === 'env' ? files('src/cache.js') : '' } };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const envOf = (text) => Object.fromEntries(text.trim().split('\n').map((line) => line.split('=')));

test('the counting job\'s fixed answer is what its suite reports', () => {
  const run = suite('count', {});
  assert.deepEqual(levels.JOBS.count.answer, { passed: String(run.pass), failed: String(run.fail) });
  assert.ok(run.pass > 0 && run.fail > 0);
});

test('the setting job fails under one setting only, and its message points elsewhere', () => {
  const plain = suite('env', {});
  assert.equal(plain.status, 0, plain.out);
  const ci = envOf(plain.files.ciEnv);
  const { setting, line } = levels.JOBS.env.answer;
  assert.ok(Object.keys(ci).length >= 5 && setting in ci);
  const failed = suite('env', ci);
  assert.equal(failed.fail, 1, failed.out);
  assert.match(failed.out, /tax\.js/);
  assert.doesNotMatch(failed.out, /cache\.js/);
  for (const name of Object.keys(ci)) {
    assert.equal(suite('env', { [name]: ci[name] }).status === 0, name !== setting, `${name} alone`);
  }
  const { [setting]: _off, ...rest } = ci;
  assert.equal(suite('env', rest).status, 0);
  const [file, at] = line.split(':');
  assert.equal(file, 'src/cache.js');
  assert.match(plain.files.cache.split('\n')[at - 1], /const key = /);
});

test('an answer file is checked line by line against the fixed answer', () => {
  const { grade } = levels;
  assert.equal(grade('count', 'passed=9\nfailed=3\n'), levels.JOBS.count.answer.passed === '9');
  const right = Object.entries(levels.JOBS.count.answer).map(([k, v]) => `${k} = ${v}`).join('\r\n');
  assert.equal(grade('count', right), true);
  assert.equal(grade('count', right.split('\r\n')[0]), false);
  assert.equal(grade('count', null), false);
  assert.equal(grade('env', `setting=SHOP_CACHE\nline=./${levels.JOBS.env.answer.line}`), true);
  assert.equal(grade('env', 'setting=SHOP_CACHE\nline=src/tax.js:3'), false);
  // A second guess on another line is not an answer.
  assert.equal(grade('env', `setting=SHOP_ROUNDING\nsetting=SHOP_CACHE\nline=${levels.JOBS.env.answer.line}`), false);
});

test('turns are the messages in a transcript, apart from the requests it never shows', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cost-turns-'));
  try {
    const file = path.join(root, 'a.jsonl');
    const say = (id, model) => JSON.stringify({ type: 'assistant', message: { id, model, content: [] } });
    fs.writeFileSync(file, [say('m1', 'x'), say('m1', 'x'), say('m2', 'x'), say('m3', '<synthetic>'), '{"type":"user","message":{"content":"hi"}}', 'not json'].join('\n'));
    assert.deepEqual(levels.turnsOf([file]), { turns: 2, models: ['x'] });
    assert.deepEqual(levels.turnsOf([]), { turns: 0, models: [] });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a job and arm add up every attempt, and an unknown price makes the total a floor', () => {
  const item = (success, costs, guessed) => ({ job: 'count', arm: 'routine', success, attempts: costs.map((cost) => ({ cost, ...(guessed ? { costGuessed: true } : {}) })) });
  assert.deepEqual(levels.totals([item(true, [0.01, 0.5]), item(false, [0.02]), item(true, [0.1], true), { job: 'env', arm: 'normal', success: false, attempts: [] }]), [
    { job: 'count', arm: 'routine', runs: 3, successes: 2, retries: 1, total: 0.63, median: 0.1, atLeast: true },
    { job: 'env', arm: 'normal', runs: 1, successes: 0, retries: 0, total: 0, median: 0, atLeast: false }
  ]);
});

test('a round runs every job in both arms, and the next round swaps which goes first', () => {
  assert.deepEqual(levels.schedule(2).map((i) => i.id), [
    'count-normal-1', 'count-routine-1', 'env-normal-1', 'env-routine-1',
    'count-routine-2', 'count-normal-2', 'env-routine-2', 'env-normal-2'
  ]);
  assert.deepEqual(levels.schedule(1)[1], { id: 'count-routine-1', job: 'count', arm: 'routine', round: 1, level: 'routine' });
  assert.equal('level' in levels.schedule(1)[0], false);
});

test('an attempt is counted at the higher of its row and the engine\'s own last total', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cost-state-'));
  try {
    const file = path.join(root, 'a.jsonl');
    const state = (usd) => JSON.stringify({ type: 'cost-state', totalCostUSD: usd });
    fs.writeFileSync(file, [state(0.1), 'not json', state(0.25), '{"type":"user"}'].join('\n'));
    assert.equal(levels.engineCost([file]), 0.25);
    assert.equal(levels.engineCost([]), null);
    // The row can miss a temp's last request.
    assert.equal(levels.countedCost(0.2, 0.25), 0.25);
    assert.equal(levels.countedCost(0.3, 0.25), 0.3);
    assert.equal(levels.countedCost(0.3, null), 0.3);
    assert.equal(levels.countedCost(null, 0.25), 0.25);
    assert.equal(levels.countedCost(null, null), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an attempt whose row has no price is marked as guessed, though its tokens give it one', () => {
  const tokens = { input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0 };
  assert.deepEqual(levels.attemptCost({ usd: 0.2 }, 0.25, 0.6), { cost: 0.25 });
  assert.deepEqual(levels.attemptCost({ tokens }, null, 0.6), { cost: 15, costGuessed: true });
  assert.deepEqual(levels.attemptCost({ tokens }, 0.25, 0.6), { cost: 15, costGuessed: true });
  assert.deepEqual(levels.attemptCost({}, null, 0.6), { cost: 0.6, costGuessed: true });
});
