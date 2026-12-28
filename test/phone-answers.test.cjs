'use strict';
// A person's answer, from the desktop or a phone: what lands on the card and
// what the agent that asked is told. The expected values are what the window
// produced when it saved and sent the notice itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { openQuestion } = loadTs('src/shared/humanAsk.ts');

const AT = '2026-12-26T09:00:00.000Z';
const ASKED = '2026-12-26T08:00:00.000Z';

const { answerAsPerson, answerHumanQuestions, bindHumanAnswers } = loadTs('src/main/humanAnswers.ts');
const { rawChosen } = loadTs('src/shared/humanQuestion.ts');

/** As a surface calls it: the entry it showed, and its picks as stored positions. */
function answer(hive, task, text, shown) {
  const open = openQuestion(task);
  const raw = rawChosen(open, shown);
  return answerAsPerson({
    taskId: task.id,
    ref: { q: open.q, ...(open.askedAt ? { askedAt: open.askedAt } : { nth: 0 }) },
    change: { a: text, answeredAt: AT, ...(raw.length ? { chosen: raw } : {}) }
  });
}

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-phone-answer-'));
  const hive = new HiveManager(() => home);
  t.after(() => removeHive(home, hive));
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'worker-jim', name: 'Jim', provider: 'claude', cwd: home });
  bindHumanAnswers({ hive, noticeSent: () => sent.push(1) });
  sent.length = 0;
  return hive;
}
const sent = [];

function ask(hive, humanQA, extra = {}) {
  hive.writeTasks([{ id: 'ship', title: 'Ship it', status: 'blocked', dependsOn: [], priority: 3, createdAt: ASKED, humanQA, ...extra }]);
  return structuredClone(hive.tasks().tasks[0]);
}

const card = (hive) => hive.tasks().tasks[0];
const notices = (hive, id) => hive.inbox(id).map(({ from, to, act, subject, body }) => ({ from, to, act, subject, body }));

const notice = (task, to, lines) => ({
  from: 'human', to, act: 'inform', subject: 'HUMAN ANSWER on task "Ship it"',
  body: [
    `The human answered the open question on task ${task.id} ("Ship it"):`,
    ...lines,
    'The answer is also recorded in the card\'s humanQA. Act on it, unblock the card, and continue the work.'
  ].join('\n')
});

/** A blank option first, so shown positions differ from stored ones. */
const OPTIONS = [{ label: '' }, { label: 'Ship  now' }, { label: 'Wait', detail: 'a week' }];

test('a choice: the card keeps raw positions and the asker named on it is told', async (t) => {
  const hive = await floor(t);
  const task = ask(hive, [{ q: 'When?', askedAt: ASKED, from: 'Jim', options: OPTIONS, multi: true }]);

  await answer(hive, task, 'Ship  now; Wait', [1, 0]);

  assert.deepEqual(card(hive).humanQA[0], {
    q: 'When?', askedAt: ASKED, from: 'Jim', options: OPTIONS, multi: true,
    a: 'Ship  now; Wait', answeredAt: AT, chosen: [1, 2]
  });
  assert.deepEqual(notices(hive, 'worker-jim'), [notice(task, 'worker-jim', [
    'Q: When?', 'CHOSE: #1 "Ship now", #2 "Wait"', 'A: Ship  now; Wait'
  ])]);
  assert.deepEqual(notices(hive, 'god-1'), []);
});

test('text: trimmed, and told to the assignee when the question names nobody', async (t) => {
  const hive = await floor(t);
  const task = ask(hive, [{ q: 'Which colour?' }], { assignee: 'worker-jim' });

  await answer(hive, task, '  Blue  ');

  assert.deepEqual(card(hive).humanQA[0], { q: 'Which colour?', a: 'Blue', answeredAt: AT });
  assert.deepEqual(notices(hive, 'worker-jim'), [notice(task, 'worker-jim', ['Q: Which colour?', 'A: Blue'])]);
});

test('a choice with a note', async (t) => {
  const hive = await floor(t);
  const task = ask(hive, [{ q: 'When?', askedAt: ASKED, from: 'worker-jim', options: OPTIONS }]);

  await answer(hive, task, 'Wait\n\nNote: after Friday', [1]);

  assert.deepEqual(card(hive).humanQA[0].chosen, [2]);
  assert.deepEqual(notices(hive, 'worker-jim'), [notice(task, 'worker-jim', [
    'Q: When?', 'CHOSE: #2 "Wait"', 'A: Wait\n\nNote: after Friday'
  ])]);
});

for (const [what, from] of [['renamed', 'Jimbo'], ['missing', 'worker-ghost']]) {
  test(`an asker who is ${what} leaves the notice to the orchestrator`, async (t) => {
    const hive = await floor(t);
    const task = ask(hive, [{ q: 'Still there?', askedAt: ASKED, from }]);

    await answer(hive, task, 'Yes');

    assert.equal(card(hive).humanQA[0].a, 'Yes');
    assert.deepEqual(notices(hive, 'god-1'), [notice(task, 'god', ['Q: Still there?', 'A: Yes'])]);
    assert.deepEqual(notices(hive, 'worker-jim'), []);
  });
}

test('a second answer is gone and sends no notice', async (t) => {
  const hive = await floor(t);
  const task = ask(hive, [{ q: 'Which colour?', askedAt: ASKED, from: 'worker-jim' }]);

  assert.deepEqual(answer(hive, task, 'Blue'), { ok: true, told: 'worker-jim' });
  assert.deepEqual(answer(hive, task, 'Red'), { ok: false, error: 'gone' });

  assert.equal(card(hive).humanQA[0].a, 'Blue');
  assert.equal(hive.inbox('worker-jim').length, 1);
  assert.equal(sent.length, 1, 'one message from a person is counted');
});

test('a notice that fails still leaves the answer standing', async (t) => {
  const hive = await floor(t);
  const task = ask(hive, [{ q: 'Which colour?', from: 'worker-jim' }]);
  t.mock.method(hive, 'send', () => { throw new Error('disk full'); });
  const logged = t.mock.method(console, 'error', () => {});

  assert.deepEqual(answer(hive, task, 'Blue'), { ok: true, told: 'worker-jim' });

  assert.equal(card(hive).humanQA[0].a, 'Blue');
  assert.equal(logged.mock.callCount(), 1);
  assert.doesNotMatch(String(logged.mock.calls[0].arguments.join(' ')), /Blue/, 'the answer is never logged');
  assert.equal(sent.length, 0);
});

test('the older of two open questions is answered in its own words', async (t) => {
  const hive = await floor(t);
  const task = ask(hive, [{ q: 'First?', askedAt: ASKED }, { q: 'Second?', askedAt: ASKED }]);

  answerAsPerson({ taskId: task.id, ref: { q: 'First?', askedAt: ASKED }, change: { a: 'One', answeredAt: AT } });

  assert.deepEqual(notices(hive, 'god-1'), [notice(task, 'god', ['Q: First?', 'A: One'])]);
});

test('what is not an answer is invalid and writes nothing', async (t) => {
  const hive = await floor(t);
  const task = ask(hive, [{ q: 'Which colour?' }]);
  const ref = { q: 'Which colour?' };
  const bad = [
    { taskId: task.id, ref, change: { a: '  ', answeredAt: AT } },
    { taskId: task.id, ref, change: { dismissedAt: AT } },
    { taskId: task.id, ref, change: { a: 'Blue' } },
    { taskId: task.id, ref, change: { a: 'Blue', answeredAt: AT, chosen: 'all' } },
    { taskId: task.id, ref: null, change: { a: 'Blue', answeredAt: AT } },
    { taskId: 7, ref, change: { a: 'Blue', answeredAt: AT } }
  ];
  for (const o of bad) assert.deepEqual(answerAsPerson(o), { ok: false, error: 'invalid' });
  assert.equal(card(hive).humanQA[0].a, undefined);
  assert.equal(hive.inbox('god-1').length, 0);
});

test('with no hive to write to, every item is gone', () => {
  bindHumanAnswers({ hive: new HiveManager(() => '') });
  const item = { taskId: 'ship', ref: { q: 'Which colour?' }, change: { dismissedAt: AT } };
  assert.deepEqual(answerHumanQuestions([item]), [{ taskId: 'ship', ok: false, error: 'gone' }]);
  assert.deepEqual(answerAsPerson({ ...item, change: { a: 'Blue', answeredAt: AT } }), { ok: false, error: 'gone' });
});

for (const [which, humanQA] of [
  ['a later one was added by somebody else', [{ q: 'First?', askedAt: ASKED, from: 'worker-jim' }, { q: 'Second?', askedAt: AT, from: 'worker-pam' }]],
  ['the later one names nobody', [{ q: 'First?', askedAt: ASKED, from: 'worker-jim' }, { q: 'Second?', askedAt: AT }]]
]) {
  test(`the notice goes to who asked the answered question, though ${which}`, async (t) => {
    const hive = await floor(t);
    await hive.ensureAgent({ id: 'worker-pam', name: 'Pam', provider: 'claude', cwd: hive.root() });
    const task = ask(hive, humanQA, { assignee: 'worker-pam' });

    const told = answerAsPerson({ taskId: task.id, ref: { q: 'First?', askedAt: ASKED }, change: { a: 'One', answeredAt: AT } });

    assert.deepEqual(told, { ok: true, told: 'worker-jim' });
    assert.deepEqual(notices(hive, 'worker-jim'), [notice(task, 'worker-jim', ['Q: First?', 'A: One'])]);
    assert.deepEqual(notices(hive, 'worker-pam'), []);
  });
}

test('an entry that is no question doesn\'t lose the notice', async (t) => {
  const hive = await floor(t);
  const task = ask(hive, [null, 'note', { q: 'Which colour?', from: 'worker-jim' }]);

  const told = answerAsPerson({ taskId: task.id, ref: { q: 'Which colour?' }, change: { a: 'Blue', answeredAt: AT } });

  assert.deepEqual(told, { ok: true, told: 'worker-jim' });
  assert.deepEqual(notices(hive, 'worker-jim'), [notice(task, 'worker-jim', ['Q: Which colour?', 'A: Blue'])]);
});

test('a card without a title is called untitled, as the window called it', async (t) => {
  const hive = await floor(t);
  const task = ask(hive, [{ q: 'Which colour?' }], { title: undefined });

  answer(hive, task, 'Blue');

  const [sent] = notices(hive, 'god-1');
  assert.equal(sent.subject, 'HUMAN ANSWER on task "(untitled)"');
  assert.match(sent.body, /\("\(untitled\)"\):/);
});
