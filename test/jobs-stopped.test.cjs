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
  const o = { said: [], told: [], gone: new Set(), clock: Date.parse('2026-12-25T00:00:00Z'), n: 0 };
  o.root = root;
  o.start = () => {
    o.jobs = new JobHistory({
      root: () => root, godId: () => 'bear', cards: () => [], personTyped: () => true, people: () => new Set(['human']), seesPickup: () => true,
      canWake: (id) => !o.gone.has(id), nameOf: (id) => ({ pig: 'Miltom' })[id],
      notify: (subject, body, job, to = 'god') => o.told.push({ to, subject, body, job }), announce: (change) => o.said.push(change), now: () => (o.clock += 1000)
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

// ── A new job behind one that waits for the person ───────────────────────────

test('a job asked while somebody is held says which one it waits behind, and only then', (t) => {
  const o = office(t);
  const ask = (id, body) => o.jobs.onMail({ id, from: 'human', to: 'bear', act: 'request', subject: 'Task', body }, ['bear']);
  ask('h1', 'Fix the login page');
  o.read('bear', 'h1');
  assert.deepEqual(o.jobs.behind(), {});
  o.start();
  ask('h2', 'Buy more milk');
  assert.deepEqual(o.jobs.behind(), { 'job-2': { job: 'job-1', agent: 'bear' } });
  assert.deepEqual(o.jobs.since().behind, o.jobs.behind());
  assert.ok(o.jobs.dismiss('job-1'));
  assert.deepEqual(o.jobs.behind(), {});
});

test('work given to somebody held waits behind their job, and nothing is said of a job others can get on with', (t) => {
  const o = busy(t);
  o.start();
  o.ask('Release it');
  // The bear was typed to, and he holds nothing up.
  assert.deepEqual(o.jobs.behind(), {});
  o.give('frog', 'Test the release', 'job-2');
  assert.deepEqual(o.jobs.behind(), { 'job-2': { job: 'job-1', agent: 'frog' } });
  o.give('kangaroo', 'Write it up', 'job-2');
  assert.deepEqual(o.jobs.behind(), {});
});

// Closing files mail unread, so only what certainly belongs to the closed job.
test('closing takes back what the person asked and what names the job, not a hand-out counted under it on a guess', (t) => {
  const o = office(t);
  o.jobs.onMail({ id: 'h1', from: 'human', to: 'bear', act: 'request', subject: 'Task', body: 'Fix it' }, ['bear']);
  o.read('bear', 'h1');
  // No job named and no thread: it is counted under the job his turn is about, and may be other work.
  const guessed = o.give('pig', 'Order the cake');
  assert.equal(o.job().pieces[0].mail[0], guessed);
  const takes = o.jobs.takenBack('job-1');
  assert.equal(takes({ id: 'h1', act: 'request' }), true);
  assert.equal(takes({ id: 'x', act: 'request', job: 'job-1' }), true);
  assert.equal(takes({ id: guessed, act: 'request' }), false);
  assert.equal(takes({ id: 'y', act: 'inform', job: 'job-1' }), false);
  assert.equal(o.jobs.takenBack('job-9')({ id: 'z', act: 'request' }), false);
});

test('closing takes back the requests of the jobs joined into it', (t) => {
  const o = office(t);
  const ask = (id, body) => o.jobs.onMail({ id, from: 'human', to: 'bear', act: 'request', subject: 'Task', body }, ['bear']);
  ask('h1', 'Fix the login page');
  ask('h2', 'And the logout page');
  ask('h3', 'And the signup page');
  const join = (job, joins) => o.jobs.onMail({ id: `j-${job}`, from: 'bear', to: 'human', act: 'note', subject: 'one job', job, joins }, []);
  join('job-3', 'job-2');
  join('job-2', 'job-1');
  const takes = o.jobs.takenBack('job-1');
  for (const id of ['h1', 'h2', 'h3']) assert.equal(takes({ id, act: 'request' }), true, id);
  assert.equal(takes({ id: 'x', act: 'request', job: 'job-3' }), true);
});

test('the job in a worker\'s way is one that holds them, not one that only still lists them', (t) => {
  const o = office(t);
  o.ask('Old thing');
  o.give('frog', 'Look at it', 'job-1');
  o.ask('Real thing');
  o.give('frog', 'Do it', 'job-2');
  o.stop();
  o.start();
  // Nothing of the frog's is left on the first job, though it still lists them.
  const file = path.join(o.root, 'jobs.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.jobs[0].pieces[0].state = 'finished';
  data.jobs[0].stopped = ['frog'];
  fs.writeFileSync(file, JSON.stringify(data));
  o.start();
  o.ask('Third thing');
  o.give('frog', 'Do that', 'job-3');
  assert.deepEqual(o.jobs.behind()['job-3'], { job: 'job-2', agent: 'frog' });
});

test('the windows are told when typing frees somebody, though no job changes', (t) => {
  const o = busy(t);
  o.start();
  o.ask('Release it');
  o.give('frog', 'Test the release', 'job-2');
  assert.deepEqual(o.said.at(-1).behind, { 'job-2': { job: 'job-1', agent: 'frog' } });
  const seq = o.jobs.since().seq;
  o.jobs.onHook('frog', 'UserPromptSubmit', 'carry on');
  assert.equal(o.jobs.since().seq, seq);
  assert.deepEqual(o.said.at(-1).behind, {});
});

test('a window takes who waits behind what from a change with no events', async (t) => {
  let push;
  const before = globalThis.window;
  t.after(() => { globalThis.window = before; });
  const start = { seq: 1, events: [], jobs: [], stamps: 0, behind: { 'job-2': { job: 'job-1', agent: 'frog' } } };
  globalThis.window = { cth: { jobsSince: async () => start, onJobsChanged: (cb) => { push = cb; } } };
  const store = loadTs('src/renderer/src/store/jobs.ts');
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const shown = () => renderToStaticMarkup(React.createElement(() => React.createElement('p', null, Object.keys(store.useBehind()).join())));
  store.onJobEvents(() => {});
  await new Promise((r) => setImmediate(r));
  assert.equal(shown(), '<p>job-2</p>');
  push({ seq: 1, events: [], jobs: [], stamps: 0, behind: {} });
  assert.equal(shown(), '<p></p>');
});
