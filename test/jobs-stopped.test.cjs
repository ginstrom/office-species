'use strict';
// The app closes in the middle of a job. Nobody goes on, or does it twice, until the person says so.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { JobHistory } = loadTs('src/main/jobHistory.ts');
const { inboxNudgeText } = loadTs('src/shared/hiveNudge.ts');

function office(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-stopped-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const o = { told: [], gone: new Set(), clock: Date.parse('2026-12-25T00:00:00Z'), n: 0 };
  o.start = () => {
    o.jobs = new JobHistory({
      root: () => root, godId: () => 'bear', cards: () => [], personTyped: () => true, people: () => new Set(['human']), seesPickup: () => true,
      canWake: (id) => !o.gone.has(id), nameOf: (id) => ({ pig: 'Miltom' })[id],
      notify: (subject, body, job, to = 'god') => o.told.push({ to, subject, body, job }), announce() {}, now: () => (o.clock += 1000)
    });
  };
  o.start();
  o.ask = (words) => o.jobs.onHook('bear', 'UserPromptSubmit', words);
  o.stop = () => o.jobs.onHook('bear', 'Stop');
  o.give = (to, subject, job) => { const id = `m${++o.n}`; o.jobs.onMail({ id, from: 'bear', to, act: 'request', subject, job }, [to]); return id; };
  o.read = (who, id) => o.jobs.onHook(who, 'UserPromptSubmit', inboxNudgeText([{ id, from: 'god', to: who, act: 'request', subject: 'x', body: '' }], '/inbox', {}));
  o.job = (id = 'job-1') => o.jobs.since().jobs.find((j) => j.id === id);
  o.kinds = (id) => o.job(id).events.map((e) => e.kind);
  return o;
}
/** The pig has started, the frog hasn't, and the bear's turn is over. */
function busy(t) {
  const o = office(t);
  o.ask('Fix the login page');
  const mail = o.give('pig', 'Fix the form', 'job-1');
  o.give('frog', 'Test the form', 'job-1');
  o.stop();
  o.read('pig', mail);
  assert.equal(o.job().pieces[0].state, 'working');
  o.jobs.onHook('pig', 'PostToolUse', undefined, undefined, 'Bash');
  return o;
}

test('unfinished work waits after a restart, and mail wakes nobody who has it', (t) => {
  const o = busy(t);
  assert.equal(o.jobs.holds('pig'), false);
  o.start();
  assert.deepEqual(o.job().stopped, ['pig', 'frog']);
  assert.equal(o.job().pieces[0].seen.tool, 'Bash');
  assert.deepEqual(['pig', 'frog', 'bear', 'kangaroo'].map((id) => o.jobs.holds(id)), [true, true, false, false]);
  assert.match(o.jobs.onHook('bear', 'SessionStart'), /\[STOPPED JOBS\] job-1/);
  // Starting again and again says it once.
  o.start(); o.start();
  assert.equal(o.kinds().filter((k) => k === 'stopped').length, 1);
  assert.deepEqual(o.told, []);
});

test('going on tells those who had started, once, and lets the mail wake the rest', (t) => {
  const o = busy(t);
  o.start();
  assert.equal(o.jobs.carryOn('job-1'), true);
  assert.equal(o.jobs.carryOn('job-1'), false, 'a second click');
  assert.deepEqual(o.told.map((m) => m.to), ['pig']);
  assert.match(o.told[0].body, /Fix the form[\s\S]*Bash[\s\S]*check that it did not already happen/);
  assert.deepEqual(['pig', 'frog'].map((id) => o.jobs.holds(id)), [false, false]);
  assert.equal(o.kinds().at(-1), 'continued');
  assert.equal(o.job().pieces[0].attempt, 1);
});

test('work whose owner has left goes back to the bear', (t) => {
  const o = busy(t);
  o.gone.add('pig');
  o.start();
  o.jobs.carryOn('job-1');
  assert.deepEqual(o.told.map((m) => m.to), ['god']);
  assert.match(o.told[0].body, /"Fix the form" \(Miltom\)/);
});

test('the bear waits too, if it was cut off in the middle of his turn', (t) => {
  const o = office(t);
  o.ask('Fix the login page');
  o.start();
  assert.deepEqual(o.job().stopped, ['bear']);
  assert.equal(o.jobs.holds('bear'), true);
  o.jobs.carryOn('job-1');
  assert.deepEqual(o.told.map((m) => m.to), ['god']);
  assert.equal(o.jobs.holds('bear'), false);
  // His turn was over, so there's nothing to go on with.
  o.stop(); o.start();
  assert.equal(o.job().stopped, undefined);
});

test('a session the CLI then refuses puts the work back to waiting', (t) => {
  const o = busy(t);
  o.start();
  o.jobs.carryOn('job-1');
  assert.equal(o.jobs.holdAgain('pig'), true);
  assert.deepEqual(o.job().stopped, ['pig']);
  assert.equal(o.jobs.holds('pig'), true);
  assert.equal(o.jobs.holdAgain('kangaroo'), false);
  assert.equal(o.jobs.carryOn('job-1', new Set(['pig'])), true);
  assert.match(o.told.at(-1).body, /new session/);
});

test('where the files stood is saved at once, however recently a step was', (t) => {
  const o = office(t);
  let commit = 'a';
  const start = o.start;
  o.start = () => { start(); o.jobs.deps.place = () => ({ path: '/work', commit }); };
  o.start();
  o.ask('Fix the login page');
  const mail = o.give('pig', 'Fix the form', 'job-1');
  o.stop();
  o.read('pig', mail);
  o.jobs.onHook('pig', 'PostToolUse', undefined, undefined, 'Edit');
  commit = 'b';
  o.jobs.onHook('pig', 'PostToolUse', undefined, undefined, 'Bash');
  o.start();
  assert.deepEqual(o.jobs.begun('job-1'), [{ agent: 'pig', place: { path: '/work', commit: 'b' } }]);
  assert.equal(o.jobs.begun('job-2'), null);
});

/** The pig has started on two jobs, and the app was cut off in the middle of both. */
function two(t) {
  const o = office(t);
  o.ask('Fix the login page');
  const first = o.give('pig', 'Fix the form', 'job-1');
  o.stop();
  o.ask('Write the notes');
  const second = o.give('pig', 'Draft the notes', 'job-2');
  const third = o.give('frog', 'Check the notes', 'job-2');
  o.stop();
  o.read('pig', first); o.read('pig', second);
  o.start();
  return { ...o, first, second, third, o };
}

test('going on with one of two jobs lets them work on that one, and only its mail reaches them', (t) => {
  const { o, first, second } = two(t);
  o.jobs.carryOn('job-1');
  assert.equal(o.jobs.holds('pig'), false, 'nothing would wake them for the job the person let go');
  const waits = (m) => o.jobs.mailWaits('pig', m);
  assert.deepEqual([waits({ id: first }), waits({ id: 'letter', job: 'job-1' }), waits({ id: 'other' })], [false, false, false]);
  assert.deepEqual([waits({ id: second }), waits({ id: 'x', job: 'job-2' })], [true, true]);
  assert.match(o.told.at(-1).body, /also have work that was cut off on job-2/);
  assert.deepEqual(o.job('job-2').stopped, ['pig', 'frog']);
  assert.equal(o.jobs.holds('frog'), true);
  o.jobs.carryOn('job-2');
  assert.equal(waits({ id: second }), false);
  assert.doesNotMatch(o.told.at(-1).body, /also have work/);
});

test('one of two jobs waits again with the other, if the session is refused', (t) => {
  const { o } = two(t);
  o.jobs.carryOn('job-1');
  o.jobs.holdAgain('pig');
  assert.equal(o.jobs.holds('pig'), true);
  assert.deepEqual(o.job('job-1').stopped, ['pig']);
});

test('what they do for one job moves where the other one stands, but not how far it got', (t) => {
  const { o } = two(t);
  o.jobs.onHook('pig', 'PostToolUse', undefined, undefined, 'Read');
  o.jobs.carryOn('job-1');
  o.jobs.deps.place = () => ({ path: '/work', commit: 'theirs' });
  o.jobs.onHook('pig', 'PostToolUse', undefined, undefined, 'Edit');
  assert.equal(o.job('job-2').pieces[0].place.commit, 'theirs', 'or their own commit looks like somebody else’s');
  assert.equal(o.job('job-2').pieces[0].seen, undefined);
  assert.equal(o.job('job-1').pieces[0].seen.tool, 'Edit');
});

test('somebody who had only started on another job is checked before mail can start them', (t) => {
  const o = office(t);
  o.ask('Fix the login page');
  o.give('pig', 'Fix the form', 'job-1');
  o.stop();
  o.ask('Write the notes');
  const second = o.give('pig', 'Draft the notes', 'job-2');
  o.stop();
  o.read('pig', second);
  o.start();
  assert.deepEqual(o.jobs.begun('job-1').map((b) => b.agent), ['pig']);
  assert.deepEqual(o.jobs.begunBy('pig').length, 1);
  o.jobs.carryOn('job-1');
  assert.deepEqual(o.jobs.begun('job-1'), null);
});

test('a new session is told so, whoever started it', (t) => {
  const o = busy(t);
  o.start();
  o.jobs.deps.newSession = (id) => id === 'pig';
  o.jobs.carryOn('job-1');
  assert.match(o.told[0].body, /new session/);

  const p = busy(t);
  p.start();
  p.jobs.deps.newSession = () => true;
  assert.match(p.jobs.onHook('pig', 'UserPromptSubmit', 'Carry on'), /new session[\s\S]*job-1/);
  assert.doesNotMatch(p.jobs.onHook('pig', 'UserPromptSubmit', 'And then?') ?? '', /new session/);
});

test('typing to them yourself is as good as the button', (t) => {
  const o = busy(t);
  o.start();
  o.jobs.onHook('pig', 'UserPromptSubmit', 'Carry on');
  assert.deepEqual(o.job().stopped, ['frog']);
  assert.equal(o.jobs.holds('pig'), false);
});

test('finished, blocked and closed work is not waiting for anybody', (t) => {
  const o = busy(t);
  o.start();
  o.jobs.onMail({ id: 'd1', from: 'pig', to: 'god', act: 'done', subject: 'fixed', job: 'job-1' }, ['bear']);
  assert.deepEqual(o.job().stopped, ['frog'], 'the pig had finished after all');
  o.give('kangaroo', 'Test the form', 'job-1');
  o.jobs.dismiss('job-1');
  assert.equal(o.job().stopped, undefined);
  assert.equal(o.jobs.holds('frog'), false);
  o.start();
  assert.equal(o.job().stopped, undefined);
});
