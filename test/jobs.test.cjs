'use strict';
// The history of each request, through the real router, board and outboxes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { JobHistory, BRIEF_MARK } = loadTs('src/main/jobHistory.ts');
const { JobBook, jobTitle, JOBS_KEPT } = loadTs('src/shared/jobs.ts');
const { inboxNudgeText } = loadTs('src/shared/hiveNudge.ts');

async function office(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'office-jobs-'));
  t.after(() => removeHive(home));
  const root = path.join(home, 'hive');
  const o = { home, root, announced: [], typed: true, clock: Date.parse('2026-12-24T00:00:00Z') };
  /** Start the app, or start it again. */
  o.start = () => {
    const hive = new HiveManager(() => home);
    const jobs = new JobHistory({
      root: () => hive.root(),
      godId: () => 'bear',
      cards: () => { const { stamp, tasks } = hive.tasksSince(''); return stamp === 'empty' ? null : tasks.tasks; },
      personTyped: () => o.typed,
      nameOf: (id) => ({ bear: 'ランバーグマ', pig: 'ミル豚' })[id],
      people: () => new Set(['human', 'slack']),
      seesPickup: () => true,
      notify: (subject, body, job, to = 'god') => hive.send({ to, act: 'inform', subject, body, job: job ?? undefined }, 'system'),
      announce: (change) => o.announced.push(...change.events),
      now: () => (o.clock += 5000)
    });
    hive.setJobObservers((msg, delivered) => jobs.onMail(msg, delivered), () => jobs.tick(), (msg) => jobs.isDirect(msg));
    Object.assign(o, { hive, jobs });
  };
  o.start();
  for (const id of ['bear', 'pig', 'frog']) await o.hive.ensureAgent({ id, name: id, provider: 'claude', cwd: home, ...(id === 'bear' ? { isGod: true } : {}) });
  o.hive.routeOnce();
  let n = 0;
  o.say = (from, msg) => { fs.writeFileSync(path.join(root, 'agents', from, 'outbox', `${++n}.json`), JSON.stringify(msg)); o.hive.routeOnce(); };
  o.cards = (...cards) => { fs.writeFileSync(path.join(root, 'tasks.json'), JSON.stringify({ tasks: cards.map((c) => ({ title: c.id, status: 'todo', dependsOn: [], priority: 1, createdAt: '2026-12-24T00:00:00Z', ...c })) })); o.hive.routeOnce(); };
  o.ask = (prompt) => { const context = o.jobs.onHook('bear', 'UserPromptSubmit', prompt); return context; };
  o.stop = () => o.jobs.onHook('bear', 'Stop');
  /** The agent reads everything waiting in its inbox. */
  o.wake = (id) => { const mail = o.hive.inbox(id); const text = o.jobs.onHook(id, 'UserPromptSubmit', inboxNudgeText(mail, o.hive.inboxPath(id), {})); o.hive.settleInbox(id); return { mail, text }; };
  o.job = (id) => o.jobs.since().jobs.find((j) => j.id === id);
  o.kinds = (id) => o.job(id).events.map((e) => e.kind);
  return o;
}
const count = (list, kind) => list.filter((k) => k === kind).length;

test('two jobs at once, a retry, a repeated done and a restart: one result each', async (t) => {
  const o = await office(t);
  assert.match(o.ask('Fix the login page'), /job-1/);
  o.say('bear', { to: 'pig', act: 'request', subject: 'Fix the login form', job: 'job-1' });
  o.stop();
  assert.match(o.ask('Write the release notes'), /job-2[\s\S]*job-1/);
  o.say('bear', { to: 'frog', act: 'request', subject: 'Draft the notes', job: 'job-2' });
  o.stop();
  assert.deepEqual(o.kinds('job-1'), ['requested', 'assigned']);

  // Handing it out and picking it up are two things.
  const first = o.wake('pig').mail[0];
  o.wake('frog');
  assert.deepEqual(o.kinds('job-1'), ['requested', 'assigned', 'taken']);

  o.say('pig', { to: 'god', act: 'done', subject: 'fixed', in_reply_to: first.id });
  o.say('bear', { to: 'pig', act: 'request', subject: 'It still fails on Safari', job: 'job-1', conversation: first.conversation });
  assert.equal(o.job('job-1').pieces.length, 1);
  assert.equal(o.job('job-1').pieces[0].attempt, 2);
  // The first try's message again, before and after the second try starts.
  o.say('pig', { to: 'god', act: 'done', subject: 'fixed' });
  o.say('pig', { to: 'god', act: 'done', subject: 'fixed', in_reply_to: first.id });
  assert.equal(o.job('job-1').pieces[0].state, 'assigned');
  o.wake('pig');
  o.say('pig', { to: 'god', act: 'done', subject: 'fixed', in_reply_to: first.id });
  assert.equal(o.job('job-1').pieces[0].state, 'working');

  o.say('pig', { to: 'god', act: 'done', subject: 'fixed properly' });
  o.say('pig', { to: 'god', act: 'done', subject: 'fixed properly' });
  o.say('frog', { to: 'god', act: 'done', subject: 'notes written' });
  assert.equal(count(o.kinds('job-1'), 'finished'), 2, 'once for each try');
  assert.equal(o.job('job-1').state, 'open');
  assert.equal(o.job('job-2').state, 'open');

  const before = o.jobs.since();
  o.start();
  assert.deepEqual(o.jobs.since(), before, 'the restart kept everything');
  assert.deepEqual(o.jobs.since(before.seq).events, [], 'and has nothing new to show');
  const announced = o.announced.length;
  o.hive.routeOnce();
  assert.match(o.jobs.onHook('bear', 'SessionStart'), /job-1[\s\S]*job-2/);
  assert.equal(o.announced.length, announced);

  for (const job of ['job-1', 'job-1', 'job-2', 'job-1']) o.say('bear', { to: 'human', act: 'done', job, subject: `${job} is ready` });
  for (const id of ['job-1', 'job-2']) {
    assert.equal(o.job(id).state, 'delivered');
    assert.equal(o.job(id).result, `${id} is ready`);
    assert.equal(count(o.kinds(id), 'delivered'), 1);
    assert.equal(count(o.announced.filter((e) => e.job === id).map((e) => e.kind), 'delivered'), 1);
  }
  assert.equal(new Set(o.announced.map((e) => e.seq)).size, o.announced.length, 'no event was announced twice');
});

test('a card and a message about the same work count once', async (t) => {
  const o = await office(t);
  o.ask('Fix the login page');
  o.cards({ id: 'T-1', assignee: 'pig', job: 'job-1' });
  o.say('bear', { to: 'pig', act: 'request', subject: 'Fix it', work: 'T-1' });
  assert.equal(o.job('job-1').pieces.length, 1);
  o.wake('pig');
  o.cards({ id: 'T-1', assignee: 'pig', job: 'job-1', status: 'doing' });
  o.say('pig', { to: 'god', act: 'done', subject: 'fixed' });
  o.cards({ id: 'T-1', assignee: 'pig', job: 'job-1', status: 'done' });
  assert.deepEqual(o.kinds('job-1'), ['requested', 'assigned', 'taken', 'finished']);
  // Sent back, by the board this time.
  o.cards({ id: 'T-1', assignee: 'pig', job: 'job-1', status: 'doing' });
  o.cards({ id: 'T-1', assignee: 'pig', job: 'job-1', status: 'done' });
  assert.deepEqual(o.kinds('job-1').slice(4), ['retried', 'taken', 'finished']);
});

test('work with no job named belongs to the turn it was made in', async (t) => {
  const o = await office(t);
  o.cards({ id: 'OLD', assignee: 'frog' });
  o.ask('Fix the login page');
  o.cards({ id: 'OLD', assignee: 'frog', status: 'doing' }, { id: 'T-1', assignee: 'pig' });
  assert.deepEqual(o.job('job-1').pieces.map((p) => p.title), ['T-1']);
  o.stop();
  // Two prompts in one turn: nobody can tell which one a card is for.
  o.ask('And the docs');
  o.ask('And the tests');
  o.cards({ id: 'OLD', assignee: 'frog', status: 'doing' }, { id: 'T-1', assignee: 'pig' }, { id: 'T-2', assignee: 'pig' });
  assert.deepEqual(['job-2', 'job-3'].flatMap((id) => o.job(id).pieces), []);
});

test('which job the bear\'s turn is about, while it lasts', async (t) => {
  const o = await office(t);
  assert.equal(o.jobs.turn(), undefined);
  o.ask('Fix the login page');
  assert.equal(o.jobs.turn(), 'job-1');
  o.stop();
  assert.equal(o.jobs.turn(), undefined);
});

test('asked in the middle of a turn, the bear may be on either job: it names neither', async (t) => {
  const o = await office(t);
  o.ask('Fix the login page');
  o.ask('Buy a domain');
  assert.equal(o.jobs.turn(), undefined);
  o.stop();
  o.ask('Summarise the README');
  assert.equal(o.jobs.turn(), 'job-3');
});

test('blocked, and waiting for an answer', async (t) => {
  const o = await office(t);
  o.ask('Buy a domain');
  const card = { id: 'T-1', assignee: 'pig', job: 'job-1' };
  o.cards({ ...card, status: 'doing' });
  o.cards({ ...card, status: 'blocked' });
  o.cards({ ...card, status: 'blocked', humanQA: [{ q: 'Which name?' }] });
  assert.equal(o.job('job-1').pieces[0].question, true);
  o.cards({ ...card, status: 'doing', humanQA: [{ q: 'Which name?', a: 'office.example' }] });
  assert.equal(o.job('job-1').pieces[0].state, 'working');
  assert.deepEqual(o.kinds('job-1'), ['requested', 'assigned', 'taken', 'blocked', 'question', 'unblocked']);
});

test('the bear works alone, and idle or empty is not delivered', async (t) => {
  const o = await office(t);
  o.ask('Summarise the README');
  o.stop();
  o.cards();
  assert.equal(o.job('job-1').state, 'open');
  o.say('bear', { to: 'human', act: 'note', subject: 'half way', job: 'job-1' });
  assert.equal(o.job('job-1').state, 'open');
  o.say('bear', { to: 'human', act: 'done', subject: 'It is an office of animals', job: 'job-1' });
  // His turn ended without a "done", so for a while it waited for the person.
  assert.deepEqual(o.kinds('job-1'), ['requested', 'asks', 'delivered']);
});

test('the bear cannot deliver while work is open, unless he says to drop it', async (t) => {
  const o = await office(t);
  o.ask('Fix the login page');
  o.say('bear', { to: 'pig', act: 'request', subject: 'Fix it' });
  o.hive.settleInbox('bear');
  o.say('bear', { to: 'human', act: 'done', subject: 'all done', job: 'job-1' });
  assert.equal(o.job('job-1').state, 'open');
  assert.match(o.hive.inbox('bear')[0].body, /pig, assigned/);
  o.say('bear', { to: 'human', act: 'done', subject: 'did without', job: 'job-1', final: true });
  assert.deepEqual(o.kinds('job-1').slice(-2), ['dropped', 'delivered']);
  // Late, and no longer wanted.
  o.say('pig', { to: 'god', act: 'done', subject: 'fixed' });
  assert.equal(count(o.kinds('job-1'), 'finished'), 0);
});

test('work handed on stays with its job, and a refusal is not a finish', async (t) => {
  const o = await office(t);
  o.ask('Fix the login page');
  o.say('bear', { to: 'pig', act: 'request', subject: 'Fix it' });
  o.say('pig', { to: 'frog', act: 'request', subject: 'Test it for me' });
  const [mine, his] = o.job('job-1').pieces;
  assert.deepEqual([mine.owner, his.owner], ['pig', 'frog']);
  o.say('frog', { to: 'pig', act: 'refuse', subject: 'busy' });
  assert.equal(o.job('job-1').pieces[1].state, 'returned');
  o.say('bear', { to: 'nobody', act: 'request', subject: 'lost in the post' });
  assert.equal(o.job('job-1').pieces.length, 2, 'mail nobody received gives nobody work');
});

test('what opens a job, and what does not', async (t) => {
  const o = await office(t);
  for (const prompt of ['/compact', '<task-notification>x</task-notification>', `You are the bear. ${BRIEF_MARK}`]) o.ask(prompt);
  o.typed = false;
  o.ask('Heartbeat standup');
  o.typed = true;
  assert.equal(o.jobs.since().jobs.length, 0);
  o.stop();
  // Sent from the monitor, then read.
  const sent = o.hive.send({ to: 'god', act: 'request', subject: 'TASK', body: 'Fix the login page' }, 'human');
  o.hive.send({ to: 'god', act: 'inform', subject: 'HUMAN ANSWER', body: 'yes' }, 'human');
  assert.equal(o.jobs.since().jobs.length, 1);
  assert.equal(o.job('job-1').title, 'Fix the login page');
  assert.match(o.wake('bear').text, /about job-1/);
  o.say('bear', { to: 'pig', act: 'request', subject: 'Fix it' });
  assert.equal(o.job('job-1').pieces.length, 1);
  assert.equal(o.job('job-1').mail, sent.id);
  // The CLI reports one prompt twice.
  const book = new JobBook(undefined, () => 1000);
  assert.equal(book.request('hello'), book.request('hello'));
});

test('small talk lapses, and more of the same joins', async (t) => {
  const o = await office(t);
  o.ask('Hello');
  o.stop();
  o.ask('Fix the login page');
  o.say('bear', { to: 'pig', act: 'request', subject: 'Fix it' });
  o.stop();
  assert.equal(o.job('job-1').state, 'lapsed');
  o.ask('In TypeScript, please');
  o.say('bear', { to: 'frog', act: 'request', subject: 'Check the types' });
  o.say('bear', { to: 'human', act: 'note', job: 'job-3', joins: 'job-2' });
  assert.equal(o.job('job-3').state, 'joined');
  assert.deepEqual(o.job('job-2').pieces.map((p) => [p.id, p.owner]), [['job-2.1', 'pig'], ['job-2.2', 'frog']]);
  // Its old ID still works.
  o.say('bear', { to: 'human', act: 'done', job: 'job-3', subject: 'typed', final: true });
  assert.equal(o.job('job-2').state, 'delivered');
});

test('the name the app starts remote control with is not a request', async (t) => {
  const o = await office(t);
  o.ask('ランバーグマ');
  assert.equal(o.jobs.since().jobs.length, 0);
});

test('a worker asked directly has a job of its own, and finishes it', async (t) => {
  const o = await office(t);
  const pig = (event, prompt) => o.jobs.onHook('pig', event, prompt);
  assert.match(pig('UserPromptSubmit', 'Sort my todos'), /asked you this directly[\s\S]*job-1/);
  assert.deepEqual(o.kinds('job-1'), ['requested'], 'talking is not working');
  pig('PreToolUse');
  pig('PreToolUse');
  assert.deepEqual(o.kinds('job-1'), ['requested', 'taken']);
  pig('Stop');
  assert.equal(o.job('job-1').state, 'open', 'going quiet is not finishing');
  // More of the same.
  assert.match(pig('UserPromptSubmit', 'yes'), /job-1/);
  assert.equal(o.jobs.since().jobs.length, 1);
  // The bear neither sees it as his nor can lose it.
  assert.doesNotMatch(o.ask('Fix the login page'), /job-1/);
  for (let i = 0; i < 2; i++) o.say('pig', { to: 'human', act: 'done', job: 'job-1', subject: 'sorted' });
  assert.deepEqual(o.kinds('job-1'), ['requested', 'taken', 'finished', 'delivered']);
  assert.equal(o.job('job-1').result, 'sorted');
  assert.equal(o.job('job-2').state, 'open');
  assert.equal(o.hive.inbox('bear').length, 0, 'the bear is not woken for it');
  // The bear's own work still reaches him.
  o.say('pig', { to: 'human', act: 'done', job: 'job-2', subject: 'fixed' });
  assert.equal(o.hive.inbox('bear').length, 1);
});

test('typing to a worker about work the bear gave it opens nothing', async (t) => {
  const o = await office(t);
  o.ask('Fix the login page');
  o.say('bear', { to: 'pig', act: 'request', subject: 'Fix it' });
  o.wake('pig');
  assert.equal(o.jobs.onHook('pig', 'UserPromptSubmit', 'use the new form'), null);
  o.typed = false;
  assert.equal(o.jobs.onHook('frog', 'UserPromptSubmit', 'You are a frog'), null);
  assert.equal(o.jobs.since().jobs.length, 1);
});

test('an answer can go back to the request it was about', async (t) => {
  const o = await office(t);
  o.ask('Sort my todos');
  o.stop();
  assert.match(o.ask('Yes, by date'), /about job-1 "Sort my todos"[\s\S]*"joins":"job-1"/);
  o.say('bear', { to: 'human', act: 'note', job: 'job-2', joins: 'job-1' });
  o.say('bear', { to: 'human', act: 'done', job: 'job-2', subject: 'sorted' });
  assert.equal(o.job('job-1').state, 'delivered');
  assert.equal(o.job('job-2').state, 'joined');
});

test('a board that cannot be read drops nothing, and a deleted card does', async (t) => {
  const o = await office(t);
  o.ask('Fix the login page');
  o.cards({ id: 'T-1', assignee: 'pig', job: 'job-1' });
  o.start();
  fs.writeFileSync(path.join(o.root, 'tasks.json'), '{"tasks": [');
  o.hive.routeOnce();
  assert.equal(o.job('job-1').pieces[0].state, 'assigned');
  o.cards();
  assert.equal(o.job('job-1').pieces[0].state, 'dropped');
  assert.equal(o.job('job-1').state, 'open');
});

test('a damaged history is kept, and its numbers are not used again', async (t) => {
  const o = await office(t);
  o.ask('One');
  o.ask('Two');
  fs.writeFileSync(path.join(o.root, 'jobs.json'), '{"jobs":[{"id":"job-1"},{"id":"job-2"');
  o.start();
  assert.match(o.ask('Three'), /job-3/);
  assert.ok(fs.readdirSync(o.root).some((f) => f.startsWith('jobs.json.damaged-')));
});

test('titles are short and hold no secrets, and old jobs are forgotten', () => {
  assert.equal(jobTitle('\n\n  Fix   it \nplease'), 'Fix it');
  assert.equal([...jobTitle('あ'.repeat(300))].length, 120);
  assert.doesNotMatch(jobTitle('use sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'), /abcdefghij/);
  let now = 0;
  const book = new JobBook(undefined, () => (now += 10_000));
  const kept = book.request('keep me', 'm1');
  for (let i = 0; i < JOBS_KEPT + 20; i++) book.request(`ask ${i}`);
  assert.equal(book.data.jobs.length, JOBS_KEPT);
  assert.ok(book.data.jobs.includes(kept), 'an open one stays');
});

test('a reply to a job that waits reaches the bear through the hive, about that job', async (t) => {
  const o = await office(t);
  o.ask('Make the release');
  o.jobs.onHook('bear', 'Stop', undefined, undefined, undefined, { said: 'Cancel, or run it again?' });
  // Two beats: the moment before it's said to wait has to pass.
  o.hive.routeOnce();
  o.hive.routeOnce();
  assert.equal(o.job('job-1').asks.text, 'Cancel, or run it again?');
  o.hive.send({ to: 'god', act: 'inform', subject: 'Answer about job-1', body: 'Run it again', job: 'job-1' }, 'human');
  assert.equal(o.job('job-1').asks, undefined);
  assert.equal(o.jobs.since().jobs.length, 1);
  const { mail, text } = o.wake('bear');
  assert.equal(mail[0].body, 'Run it again');
  assert.match(text, /This turn is about job-1\b/);
  o.say('bear', { to: 'human', act: 'done', subject: 'Released', job: 'job-1' });
  assert.equal(o.job('job-1').state, 'delivered');
});

test('the bear can say through his outbox that what was typed is a new request', async (t) => {
  const o = await office(t);
  o.ask('Make the release');
  o.jobs.onHook('bear', 'Stop', undefined, undefined, undefined, { said: 'Which branch?' });
  // Two beats: the moment before it's said to wait has to pass.
  o.hive.routeOnce();
  o.hive.routeOnce();
  o.ask('Also write the changelog');
  o.say('bear', { to: 'human', act: 'note', job: 'job-1', new_job: true, subject: 'Write the changelog' });
  assert.equal(o.job('job-2').title, 'Write the changelog');
  assert.equal(o.job('job-1').asks.text, 'Which branch?');
});
