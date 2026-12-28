'use strict';
// The bear ends his turn with a job still open and nothing else to move it. The job waits for the person.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { JobHistory, ASKS_AFTER_MS } = loadTs('src/main/jobHistory.ts');
const { stageOf } = loadTs('src/shared/jobShow.ts');
const { inboxNudgeText } = loadTs('src/shared/hiveNudge.ts');

const QUESTION = 'You said no to that. Cancel, or run it again?';

function office(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-asks-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const o = { root, said: [], told: [], clock: Date.parse('2026-12-28T13:00:00Z'), n: 0, resting: true };
  o.start = () => {
    o.jobs = new JobHistory({
      root: () => root, godId: () => 'bear', cards: () => [], personTyped: () => true, people: () => new Set(['human']), seesPickup: () => true,
      resting: () => o.resting,
      maySpawn: () => o.maySpawn !== false,
      notify: (subject, body, job, to = 'god') => o.told.push({ to, subject, body, job }), announce: (change) => o.said.push(change), now: () => o.clock
    });
  };
  o.start();
  o.ask = (words) => { o.clock += 4000; return o.jobs.onHook('bear', 'UserPromptSubmit', words); };
  o.stop = (end = { said: QUESTION }) => o.jobs.onHook('bear', 'Stop', undefined, undefined, undefined, end);
  o.later = (ms = ASKS_AFTER_MS) => { o.clock += ms; o.jobs.tick(); };
  o.mail = (from, to, act, more = {}) => { const id = `m${++o.n}`; o.jobs.onMail({ id, from, to, act, subject: 'x', ...more }, [to === 'human' || to === 'god' ? 'bear' : to]); return id; };
  o.wake = (id) => o.jobs.onHook('bear', 'UserPromptSubmit', inboxNudgeText([{ id, from: 'human', to: 'god', act: 'inform', subject: 'x', body: '' }], '/inbox', {}));
  o.job = (id = 'job-1') => o.jobs.since().jobs.find((j) => j.id === id);
  o.kinds = (id) => o.job(id).events.map((e) => e.kind);
  return o;
}

/** Job-1 typed, and the bear has stopped at a question about it. */
function asking(t, end) {
  const o = office(t);
  o.ask('Make the release');
  o.stop(end);
  o.later();
  return o;
}

test('a turn that ends with the job still open waits for the person, after a moment', (t) => {
  const o = office(t);
  o.ask('Make the release');
  o.stop();
  o.later(ASKS_AFTER_MS - 1);
  assert.equal(o.job().asks, undefined);
  o.said.length = 0;
  o.later(1);
  assert.deepEqual({ by: o.job().asks.by, text: o.job().asks.text }, { by: 'bear', text: QUESTION });
  assert.equal(stageOf(o.job()), 'reply');
  assert.deepEqual(o.said.flatMap((c) => c.events.map((e) => e.kind)), ['asks']);
  o.later(60_000);
  assert.equal(o.kinds().filter((k) => k === 'asks').length, 1);
});

test('a "done" routed after the Stop delivers the job, and it never waits', (t) => {
  const o = office(t);
  o.ask('Make the release');
  o.stop();
  o.later(1500);
  o.mail('bear', 'human', 'done', { job: 'job-1' });
  o.later();
  assert.equal(o.job().state, 'delivered');
  assert.ok(!o.kinds().includes('asks'));
});

test('nothing waits while something else will move the job', (t) => {
  // Work given out.
  let o = office(t);
  o.ask('Make the release');
  o.mail('bear', 'pig', 'request', { job: 'job-1' });
  o.stop(); o.later();
  assert.equal(o.job().asks, undefined);
  // A background task or a scheduled wake of the bear's own.
  o = asking(t, { said: 'Waiting for the tests.', waits: true });
  assert.equal(o.job().asks, undefined);
  // A turn that failed, not one he ended.
  o = office(t);
  o.ask('Make the release');
  o.jobs.onHook('bear', 'StopFailure'); o.later();
  assert.equal(o.job().asks, undefined);
  // Back at work before the moment is over.
  o = office(t);
  o.ask('Make the release');
  o.stop(); o.later(1000);
  o.jobs.onHook('bear', 'PreToolUse', undefined, undefined, 'Bash');
  o.later();
  assert.equal(o.job().asks, undefined);
});

test('it waits for as long as the bear has mail or a sub agent to get to, and shows once he has none', (t) => {
  const o = office(t);
  o.ask('Make the release');
  o.resting = false;
  o.stop(); o.later();
  assert.equal(o.job().asks, undefined);
  o.resting = true;
  o.later(1500);
  assert.equal(o.job().asks.text, QUESTION);
});

test('after a background task, the turn it ends with is still about the same job', (t) => {
  const o = office(t);
  o.ask('Make the release');
  o.stop({ said: 'Running the tests.', waits: true });
  o.jobs.onHook('bear', 'UserPromptSubmit', '<task-notification>done</task-notification>');
  o.stop(); o.later();
  assert.equal(o.job().asks.text, QUESTION);
});

test('a reply sent as mail goes to the bear as an answer to that job, not as a new one', (t) => {
  const o = asking(t);
  const id = o.mail('human', 'god', 'inform', { job: 'job-1', body: 'Run it again' });
  assert.equal(o.job().asks, undefined);
  assert.equal(o.jobs.since().jobs.length, 1);
  assert.equal(o.kinds().at(-1), 'resumed');
  assert.match(o.wake(id), /This turn is about job-1\b/);
  // He can ask again, and can deliver.
  o.stop({ said: 'Which branch?' }); o.later();
  assert.equal(o.job().asks.text, 'Which branch?');
  o.mail('bear', 'human', 'done', { job: 'job-1' });
  assert.equal(o.job().state, 'delivered');
  assert.equal(o.job().asks, undefined);
});

test('typing at the terminal answers it too, and opens no new job', (t) => {
  const o = asking(t);
  const told = o.ask('Run it again');
  assert.equal(o.jobs.since().jobs.length, 1);
  assert.equal(o.job().asks, undefined);
  assert.equal(o.jobs.turn(), 'job-1');
  assert.match(told, /This turn is about job-1\b/);
  assert.match(told, /\[ANSWER\][\s\S]*job-1[\s\S]*"new_job":true/);
  o.mail('bear', 'human', 'done', { job: 'job-1' });
  assert.equal(o.job().state, 'delivered');
});

test('what was typed can turn out to be a new request, and the question still waits', (t) => {
  const o = asking(t);
  o.ask('Also write the changelog');
  o.mail('bear', 'human', 'note', { job: 'job-1', new_job: true, subject: 'Write the changelog' });
  assert.equal(o.job('job-2').title, 'Write the changelog');
  assert.equal(o.job().asks.text, QUESTION);
  assert.equal(o.jobs.turn(), 'job-2');
  // No job ID needed: what follows is the new one's, and nobody is woken to be told.
  assert.deepEqual(o.told, []);
  o.mail('bear', 'pig', 'request', { subject: 'Draft it' });
  assert.equal(o.job('job-2').pieces[0].owner, 'pig');
  o.mail('bear', 'human', 'done', { final: true });
  assert.equal(o.job('job-2').state, 'delivered');
});

test('it survives a restart, and a job that was cut off is not waiting for an answer', (t) => {
  const o = asking(t);
  o.start();
  assert.equal(o.job().asks.text, QUESTION);
  assert.equal(o.job().stopped, undefined);
  o.ask('Run it again');
  o.start();
  assert.deepEqual(o.job().stopped, ['bear']);
  assert.equal(o.job().asks, undefined);
});

test('what he said is kept short, from the end, with secrets taken out', (t) => {
  const secret = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  const o = asking(t, { said: `${'x'.repeat(5000)}\nThe token is ${secret}.\nShall I go on?` });
  const { text } = o.job().asks;
  assert.ok(text.length <= 1500);
  assert.match(text, /^…[\s\S]*Shall I go on\?$/);
  assert.ok(!text.includes(secret));
});

test('an engine that says nothing at Stop still shows the job waiting', (t) => {
  const o = asking(t, {});
  assert.equal(o.job().asks.text, undefined);
  assert.equal(o.job().asks.by, 'bear');
});

test('a Stop hook says what the bear said, and whether something of his own will start him again', () => {
  const { HookServer } = loadTs('src/core/hookServer.ts');
  const server = new HookServer({ appendLog() {}, registry: () => ({ agents: {} }) }, () => null, () => ({ notifications: false }));
  const ends = [];
  server.setJobs((_agent, _event, _prompt, _source, _tool, end) => { ends.push(end); return null; });
  const stop = (more) => server.handle({ hook_event_name: 'Stop', agent_id: 'bear', ...more });
  stop({ last_assistant_message: 'Shall I?', background_tasks: [], session_crons: [] });
  stop({ last_assistant_message: 'Waiting.', background_tasks: [{ id: 't', type: 'shell', status: 'running' }] });
  stop({ session_crons: [{ id: 'c' }] });
  // Codex says neither list.
  stop({ last_assistant_message: null });
  assert.deepEqual(ends, [
    { said: 'Shall I?', waits: false }, { said: 'Waiting.', waits: true }, { said: undefined, waits: true }, { said: undefined, waits: false }
  ]);
});

test('a question about the new request waits on the new job', (t) => {
  const o = asking(t);
  o.ask('Also write the changelog');
  o.mail('bear', 'human', 'note', { job: 'job-1', new_job: true, subject: 'Write the changelog' });
  o.stop({ said: 'What should it cover?' }); o.later();
  assert.equal(o.job('job-2').asks.text, 'What should it cover?');
});

test('mail about something else that he reads first does not lose the question', (t) => {
  const o = office(t);
  o.ask('Make the release');
  o.resting = false;
  o.stop(); o.later();
  // Woken for a note about no job, he reads it, and says so.
  o.jobs.onHook('bear', 'UserPromptSubmit', inboxNudgeText([{ id: 'note-1', from: 'system', to: 'god', act: 'inform', subject: 'x', body: '' }], '/inbox', {}));
  o.resting = true;
  o.jobs.onHook('bear', 'PreToolUse', undefined, undefined, 'Read');
  o.later();
  assert.equal(o.job().asks, undefined, 'not in the middle of a turn');
  o.stop({ said: 'Noted.' }); o.later();
  assert.equal(o.job().asks.text, QUESTION);
});

test('after a stop that asked nothing, what is typed is a new request, as it always was', (t) => {
  const o = asking(t, { said: 'It is an office of animals.' });
  const told = o.ask('Fix the login page');
  assert.equal(o.job('job-2').title, 'Fix the login page');
  assert.equal(o.job().state, 'lapsed');
  assert.equal(o.job().asks, undefined);
  // He can still say it was about the one before.
  assert.match(told, /"joins":"job-1"/);
});

test('a job he joins another into has stopped waiting', (t) => {
  const o = office(t);
  o.ask('Make the release');
  o.mail('bear', 'pig', 'request', { job: 'job-1' });
  o.mail('pig', 'god', 'done', { in_reply_to: 'm1' });
  o.stop({ said: 'Ready when you are.' }); o.later();
  assert.equal(o.job().asks.text, 'Ready when you are.');
  o.ask('go');
  o.mail('bear', 'human', 'note', { job: 'job-2', joins: 'job-1' });
  assert.equal(o.job().asks, undefined);
});

test('it is the end of what he said that says whether he asked', (t) => {
  const o = asking(t, { said: 'どちらにしますか？' });
  o.ask('税込で');
  assert.equal(o.jobs.since().jobs.length, 1);
});

test('a new request named after the turn is over still gets the "done", and the question keeps its time', (t) => {
  const o = asking(t);
  const { at } = o.job().asks;
  o.ask('Also write the changelog');
  o.stop({ said: 'Done.' });
  // His outbox is routed on the next beat, after the hook.
  o.mail('bear', 'human', 'note', { job: 'job-1', new_job: true, subject: 'Write the changelog' });
  o.mail('bear', 'human', 'done', { subject: 'written' });
  o.later();
  assert.equal(o.job('job-2').state, 'delivered');
  assert.equal(o.job('job-1').state, 'open');
  assert.deepEqual({ ...o.job('job-1').asks }, { at, by: 'bear', text: QUESTION });
});

test('split off after the turn, the new request is what waits for what he said last', (t) => {
  const o = asking(t);
  const { at } = o.job().asks;
  o.ask('Also write the changelog');
  o.stop({ said: 'What should it cover?' });
  o.mail('bear', 'human', 'note', { job: 'job-1', new_job: true, subject: 'Write the changelog' });
  o.later();
  assert.equal(o.job('job-2').asks.text, 'What should it cover?');
  assert.equal(o.job('job-1').asks.at, at);
});

test('a temp that is still to start for the job keeps it from waiting', (t) => {
  for (const sub of ['', '.asking']) {
    const o = office(t);
    const dir = path.join(o.root, 'spawn-requests', sub);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'helper.json');
    fs.writeFileSync(file, JSON.stringify({ objective: 'Test it', cwd: '/repo', job: 'job-1' }));
    o.ask('Make the release');
    o.stop({ said: 'A temp is on its way.' }); o.later();
    assert.equal(o.job().asks, undefined, sub);
    fs.rmSync(file);
    o.later(1500);
    assert.equal(o.job().asks.text, 'A temp is on its way.', sub);
  }
});

test('one that names no job does too, and one for another job or a person\'s message does not', (t) => {
  for (const [request, waits] of [[{}, false], [{ job: 'job-9' }, true], [{ origin: 'slack' }, true], [{ origin: 'inbound' }, true]]) {
    const o = office(t);
    fs.mkdirSync(path.join(o.root, 'spawn-requests'));
    fs.writeFileSync(path.join(o.root, 'spawn-requests', 'a.json'), JSON.stringify(request));
    o.ask('Make the release');
    o.stop(); o.later();
    assert.equal(!!o.job().asks, waits, JSON.stringify(request));
  }
});

test('an old question takes no typed request, and can still be replied to', (t) => {
  const o = asking(t, { said: 'Anything else?' });
  o.clock += 31 * 60_000;
  o.ask('Fix the login page');
  assert.equal(o.job('job-2').title, 'Fix the login page');
  const u = asking(t, { said: 'Anything else?' });
  u.clock += 31 * 60_000;
  u.mail('human', 'god', 'inform', { job: 'job-1', body: 'Yes, tag it' });
  assert.equal(u.job().asks, undefined);
  assert.equal(u.jobs.since().jobs.length, 1);
});

test('nor does one that another request has come after', (t) => {
  const o = asking(t);
  o.mail('human', 'god', 'request', { body: 'Write the changelog' });
  o.ask('Run it again');
  assert.equal(o.jobs.since().jobs.length, 3);
});

test('quitting before it was said to wait does not lose the question', (t) => {
  for (const resting of [true, false]) {
    const o = office(t);
    o.ask('Make the release');
    o.resting = resting;
    o.stop();
    if (!resting) o.later(60_000);
    o.start();
    o.resting = true;
    o.later();
    assert.equal(o.job().asks?.text, QUESTION, `resting: ${resting}`);
    assert.equal(o.job().stopped, undefined);
  }
});

test('with temps switched off, a queued one does not hide that the job waits; one held for an answer still does', (t) => {
  for (const [sub, waits] of [['', true], ['.asking', false]]) {
    const o = office(t);
    const dir = path.join(o.root, 'spawn-requests', sub);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'helper.json'), JSON.stringify({ job: 'job-1' }));
    o.maySpawn = false;
    o.ask('Make the release');
    o.stop(); o.later();
    assert.equal(!!o.job().asks, waits, sub);
  }
});

test('a person\'s message that the bear has not got to is named: his job, or the one replied to', (t) => {
  const o = office(t);
  const job = () => o.jobs.untaken(() => o.unread)?.id;
  o.unread = [];
  o.mail('human', 'god', 'request', { id: 'm-1', body: 'Run date' });
  assert.equal(job(), undefined);
  o.unread = [{ id: 'm-1', from: 'human' }];
  assert.equal(job(), 'job-1');
  o.wake('m-1');
  assert.equal(job(), undefined, 'his turn is on it');
});

test('a reply to a waiting job that sits unread is named too', (t) => {
  const o = asking(t);
  o.unread = [{ id: o.mail('human', 'god', 'inform', { job: 'job-1', body: 'Yes' }), from: 'human' }];
  assert.equal(o.jobs.untaken(() => o.unread)?.id, 'job-1');
});

test('a worker\'s unread report is not a message of the person\'s', (t) => {
  const o = office(t);
  o.mail('human', 'god', 'request', { id: 'm-1', body: 'Run date' });
  o.mail('bear', 'pig', 'request', { job: 'job-1' });
  const id = o.mail('pig', 'god', 'done', { job: 'job-1' });
  assert.ok(o.job().replies.includes(id));
  assert.equal(o.jobs.untaken(() => [{ id, from: 'pig' }]), undefined);
});
