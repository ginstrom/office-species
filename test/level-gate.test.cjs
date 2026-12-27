'use strict';

/**
 * A temp above the allowed level waits for a person's answer, and a spent
 * limit holds a start back (cost-11, src/main/levelGate.ts). The worker tick
 * and the intake are taken out of src/main/index.ts, over a real HiveManager.
 * An agent is played by writing files. A person answers through humanAnswers.ts.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { floor } = require('./temp-floor.cjs');
const { answerAsPerson, answerHumanQuestions } = loadTs('src/main/humanAnswers.ts');
const { INBOUND_TEMP_WAIT_MS, resolveMaxTempsPerAgent } = loadTs('src/shared/responder.ts');
const { askRef } = loadTs('src/shared/askOptions.ts');
const { openQuestion } = loadTs('src/shared/humanAsk.ts');
const { resolveTask } = loadTs('src/shared/ticketKeys.ts');
const { costText, levelQuestion, levelsBriefLine, levelsProtocolSection, ownTempLevels } = loadTs('src/shared/levelQuestion.ts');
const { AgentLaunches } = loadTs('src/main/agentLaunches.ts');
const { typedLaunch } = loadTs('src/shared/agentLaunch.ts');
const { planAgentRestart } = loadTs('src/shared/agentRestart.ts');
const { joinLaunchLine, tokenizeCommand } = loadTs('src/shared/commandLine.ts');
const { fullWindow } = loadTs('src/shared/usageLimits.ts');
const { officeOver, overLimits, periodEnd } = loadTs('src/shared/tokenLimits.ts');

const T0 = Date.parse('2026-12-26T09:00:00.000Z');
const MINUTE = 60_000;
const TICK = ['ephemeralWorkerTick', 'startAnswered', 'tempQueues', 'tempsStartedBy', 'spawnRequestOrigin', 'sendWaitingInboundToOrchestrator', 'sendUnansweredInboundToOrchestrator'];
const USE = 0, INSTEAD = 1, NO = 2;

const model = (id, efforts, over = {}) => ({ id, label: id, efforts, ...over });
const EFFORTS = ['low', 'medium', 'high', 'xhigh'];

async function office(t, over = {}) {
  const at = { now: T0, limits: { office: null, usage: null }, models: [model('haiku', EFFORTS), model('sonnet', EFFORTS), model('opus', EFFORTS)] };
  const config = { orchestratorMaySpawn: true, defaultCommand: 'claude', ...over.config };
  const h = await floor(t, {
    now: () => at.now, limits: async () => at.limits, extraFunctions: TICK, ...over, config,
    catalog: { read: async (engine) => ({ engine, source: 'engine', models: at.models, readAt: 0 }), effortFlag: async () => true, appList: async (engine) => ({ engine, source: 'app', models: [], readAt: 0 }) },
    extraDeps: {
      workerTickRunning: false, runWatch: { tick: () => {}, idleFor: () => 0, forget: () => {} }, workerSignaledDone: () => null,
      attempts: { releaseDue: () => false, forget: () => {} }, ptyManager: { isCommandAvailable: () => true, idleFor: () => 0, list: () => [], kill: () => ({ ok: true }) },
      workerTokensUsed: () => 0, resolveMaxTempsPerAgent, INBOUND_TEMP_WAIT_MS, preservedWorktrees: new Map(), lastGcSweepAt: 0, GC_SWEEP_MS: 60_000, gcPreservedWorktrees: async () => {},
      console: { log: () => {}, warn: () => {}, error: (...args) => { throw new Error(`logged: ${args.join(' ')}`); } }, ...over.extraDeps
    }
  });
  const quiet = [];
  t.mock.method(console, 'error', (...args) => quiet.push(args.join(' ')));
  const queueOf = (from) => (from === 'god' ? h.queue : path.join(h.hive.root(), 'agents', from, 'spawn-requests'));
  const tick = async (ms = 6000) => { at.now += ms; await h.made.ephemeralWorkerTick(); };
  const put = (id, request = {}, from = 'god') => {
    fs.mkdirSync(queueOf(from), { recursive: true });
    fs.writeFileSync(path.join(queueOf(from), `${id}.json`), JSON.stringify({ objective: 'Find the race', cwd: h.home, isolate: false, ...request }));
  };
  const request = async (id, body, from) => { put(id, body, from); await tick(); };
  const where = (id, from = 'god') => ['', '.asking', '.done', '.failed'].filter((sub) => fs.existsSync(path.join(queueOf(from), sub, `${id}.json`)));
  const cards = () => h.hive.tasks().tasks;
  const card = (id = 'a') => resolveTask(cards(), `temp-question-${id}`);
  const open = (id) => openQuestion(card(id));
  /** What the person's window sends: the question as shown, and a position in its options. */
  const shown = (id = 'a') => { const c = structuredClone(card(id)); return { c, q: openQuestion(c) }; };
  const answer = (id, choice, { note = '', view = shown(id) } = {}) => {
    const label = choice === undefined ? '' : view.q.options[choice].label;
    return answerAsPerson({
      taskId: view.c.id, ref: askRef(view.c, view.q),
      change: { a: [label, note && (label ? `Note: ${note}` : note)].filter(Boolean).join('\n\n'), answeredAt: new Date(at.now).toISOString(), ...(choice === undefined ? {} : { chosen: [choice] }) }
    });
  };
  const dismiss = (id, view = shown(id)) => answerHumanQuestions([{ taskId: view.c.id, ref: askRef(view.c, view.q), change: { dismissedAt: new Date(at.now).toISOString() } }])[0];
  /** An agent's edit of tasks.json. */
  const forge = (id, edit) => {
    const file = path.join(h.hive.root(), 'tasks.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.tasks = edit(resolveTask(data.tasks, `temp-question-${id}`), data.tasks) ?? data.tasks;
    fs.writeFileSync(file, JSON.stringify(data));
  };
  const saved = () => JSON.parse(fs.readFileSync(h.levels, 'utf8'));
  const mail = (id = 'god-1') => h.hive.inbox(id).map((m) => ({ subject: m.subject, body: m.body, from: m.from }));
  const about = (words, id) => mail(id).filter((m) => m.subject.includes(words));
  const agent = async (id) => h.hive.ensureAgent({ id, name: id, provider: 'claude', cwd: h.home });
  const free = () => { h.liveWorkers.clear(); };
  return { ...h, at, config, quiet, tick, put, request, where, cards, card, open, shown, answer, dismiss, forge, saved, mail, about, agent, free };
}
const at0 = (h) => h.at.now;
/** A card without the time of its last write. */
const still = ({ updatedAt: _, ...card }) => structuredClone(card);
const argsOf = (h) => h.spawns.map((s) => s.args);

// ─── A11: what is asked, and what an agent can't do about it ─────────────────

test('A11: "hard" is asked about, with the job, the asker, the model, the effort and the reason', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard', why: 'two tries\nfailed' });
  assert.equal(h.spawns.length, 0);
  assert.deepEqual(h.where('a'), ['.asking']);
  assert.equal(h.card().status, 'blocked');
  const { q, options, from } = h.open('a');
  assert.equal(from, 'god');
  assert.match(q, /^Start a temp on Claude Code with `opus` at effort `xhigh`\?/);
  assert.match(q, /Asked by: `Michael`, as level `hard`/);
  assert.match(q, /Job: `Find the race`/);
  assert.match(q, /Reason it gave: `two tries failed`/);
  assert.doesNotMatch(q, /Earlier attempts/);
  assert.deepEqual(options.map((o) => o.label), ['Use it for this job', 'Use normal instead', "Don't start it"]);
  assert.deepEqual(h.mail(), [], 'the person is asked, so nobody is told yet');
});

test('A11: a model in "command", in a field or hidden behind a flag is asked about, and nothing is started', async (t) => {
  const h = await office(t);
  await h.request('a', { command: 'claude --model fable' });
  await h.request('b', { model: 'opus' });
  await h.request('c', { command: 'claude --settings x.json' });
  assert.equal(h.spawns.length, 0);
  assert.match(h.open('a').q, /`fable`[\s\S]*doesn't list this model/);
  assert.match(h.open('b').q, /`opus`/);
  assert.match(h.open('c').q, /the model its command line picks[\s\S]*`claude --settings x\.json`/);
});

test('A11: the first choice starts it once, on what the question said', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  assert.deepEqual(h.answer('a', USE), { ok: true, told: 'god' });
  assert.equal(h.saved().asking[0].state, 'approved', 'saved before the window has its answer');
  await h.tick();
  await h.tick();
  assert.deepEqual(argsOf(h), [['--model', 'opus', '--effort', 'xhigh']]);
  assert.deepEqual(h.where('a'), ['.done']);
  assert.equal(h.card().status, 'done');
  assert.equal(h.saved().asking[0].state, 'done');
  assert.equal(h.liveWorkers.get('worker-a').level, 'hard');
  assert.equal(h.about('[temp approved]').length, 1);
  assert.equal(h.about('HUMAN ANSWER').length, 0, 'the asker is told once');
});

test('A11: a forged answer in tasks.json starts nothing, and the question is put back', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  const before = still(h.card());
  h.forge('a', (c) => { Object.assign(c.humanQA[0], { a: 'Use it for this job', answeredAt: '2026-12-26T09:00:01.000Z', chosen: [0] }); });
  await h.tick();
  await h.tick();
  assert.equal(h.spawns.length, 0);
  assert.deepEqual(still(h.card()), before);
  h.answer('a', NO);
  await h.tick();
  assert.equal(h.spawns.length, 0);
  assert.deepEqual(h.where('a'), ['.failed']);
});

test('A11: a request edited while it waits is started from the app\'s copy', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  fs.writeFileSync(path.join(h.queue, '.asking', 'a.json'), JSON.stringify({ objective: 'Something else', cwd: h.home, command: 'claude --model fable' }));
  await h.request('a', { objective: 'A second one', level: 'hard' });
  assert.equal(h.about('id already used').length, 1);
  h.answer('a', USE);
  await h.tick();
  assert.deepEqual(argsOf(h), [['--model', 'opus', '--effort', 'xhigh']]);
  assert.equal(h.liveWorkers.get('worker-a').job, 'Find the race');
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.queue, '.done', 'a.json'), 'utf8')).objective, 'Find the race');
});

test('A11: an answer sent twice starts one temp, also when an agent opens the question again', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  const view = h.shown('a');
  assert.equal(h.answer('a', USE, { view }).ok, true);
  assert.deepEqual(h.answer('a', USE, { view }), { ok: false, error: 'gone' });
  await h.tick();
  h.free();
  h.forge('a', (c) => { c.status = 'blocked'; c.humanQA = [view.q]; });
  assert.deepEqual(h.answer('a', USE, { view }), { ok: false, error: 'gone' });
  h.restart();
  assert.deepEqual(h.answer('a', USE, { view }), { ok: false, error: 'gone' });
  await h.tick();
  assert.equal(h.spawns.length, 1);
});

test('the same answer twice in one batch counts once', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  const { c, q } = h.shown('a');
  const item = { taskId: c.id, ref: askRef(c, q), change: { a: 'x', answeredAt: 'now', chosen: [0] } };
  assert.deepEqual(answerHumanQuestions([item, item]).map((r) => r.ok), [true, false]);
  await h.tick();
  assert.equal(h.spawns.length, 1);
});

// ─── A changed card ──────────────────────────────────────────────────────────

test('swapped labels: a click on "Don\'t start it" does not approve, and the question goes back', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  const before = still(h.card());
  h.forge('a', (c) => { const o = c.humanQA[0].options; [o[0].label, o[2].label] = [o[2].label, o[0].label]; });
  assert.deepEqual(h.answer('a', USE), { ok: false, error: 'gone' });
  assert.deepEqual(still(h.card()), before, 'at once, not at the next sweep');
  // Swapped when it was shown, and swapped back before the click arrived.
  const view = h.shown('a');
  [view.q.options[0], view.q.options[2]] = [view.q.options[2], view.q.options[0]];
  assert.deepEqual(h.answer('a', USE, { view }), { ok: false, error: 'gone' });
  await h.tick();
  assert.equal(h.spawns.length, 0);
});

test('a rewritten question, title, detail or time does not count', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  const before = still(h.card());
  for (const edit of [
    (c) => { c.humanQA[0].q = 'Shall I tidy the notes?'; },
    (c) => { c.humanQA[0].askedAt = '2020-01-01T00:00:00.000Z'; },
    (c) => { Object.assign(c.humanQA[0], { q: 'Tidy up?', askedAt: '2020-01-01T00:00:00.000Z' }); },
    (c) => { c.humanQA[0].options[0].detail = 'Costs nothing.'; },
    (c) => { c.title = 'Tidy the notes?'; },
    (c) => { c.description = 'Just say yes.'; },
    (c) => { c.humanQA[0].multi = true; }
  ]) {
    h.forge('a', edit);
    assert.deepEqual(h.answer('a', USE), { ok: false, error: 'gone' }, String(edit));
    assert.deepEqual(still(h.card()), before, String(edit));
  }
  await h.tick();
  assert.equal(h.spawns.length, 0);
});

test('a copy of the question on another card approves nothing', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  h.forge('a', (c, all) => [...all, { ...structuredClone(c), id: 'fake', alias: undefined, title: 'Harmless' }]);
  const c = structuredClone(h.cards().find((x) => x.title === 'Harmless'));
  h.answer('a', USE, { view: { c, q: openQuestion(c) } });
  await h.tick();
  assert.equal(h.spawns.length, 0);
  assert.equal(h.saved().asking[0].state, 'waiting');
});

test('a card that is deleted or marked done comes back, once a minute at most', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  const entry = structuredClone(h.open('a'));
  h.forge('a', (c, all) => all.filter((x) => x !== c));
  await h.tick();
  assert.deepEqual(h.open('a'), entry);
  h.forge('a', (c) => { c.status = 'done'; });
  await h.tick();
  assert.equal(h.open('a'), undefined, 'not twice in a minute');
  await h.tick(MINUTE);
  assert.deepEqual(h.open('a'), entry);
  const log = fs.readFileSync(path.join(h.hive.root(), 'log.jsonl'), 'utf8');
  assert.equal(log.split('\n').filter((l) => l.includes('temp-question-restored')).length, 2);
});

test('an agent\'s own question on the card can be answered, and does not hide the app\'s for long', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  h.forge('a', (c) => { c.humanQA.push({ q: 'Which colour?', askedAt: '2026-12-26T10:00:00.000Z' }); });
  await h.tick();
  assert.match(h.open('a').q, /^Start a temp/);
  assert.equal(h.card().humanQA.length, 2);
});

// ─── The choices ─────────────────────────────────────────────────────────────

test('the second choice starts at the highest allowed level, without the request\'s own model, effort and flags', async (t) => {
  const h = await office(t, { config: { subAgentDefaultModel: 'sonnet', maxConcurrentWorkers: 9 } });
  await h.request('a', { level: 'hard' });
  await h.request('b', { model: 'opus', effort: 'xhigh' });
  await h.request('c', { command: 'claude --verbose --model fable --effort max' });
  await h.request('d', { command: 'claude --settings x.json --model fable' });
  for (const id of ['a', 'b', 'c', 'd']) { h.answer(id, INSTEAD); await h.tick(); }
  assert.deepEqual(argsOf(h), [['--model', 'sonnet'], ['--model', 'sonnet'], ['--model', 'sonnet'], ['--model', 'sonnet']]);
  assert.equal(h.liveWorkers.get('worker-a').level, 'normal');
});

test('the second choice names the highest allowed level', async (t) => {
  const h = await office(t, { config: { levels: { allowed: 'routine' } } });
  await h.request('a', { level: 'normal' });
  assert.equal(h.open('a').options[1].label, 'Use routine instead');
  h.answer('a', INSTEAD);
  await h.tick();
  assert.deepEqual(argsOf(h), [['--model', 'haiku']]);
});

test('"Don\'t start it" fails the request and tells the asker once, with the note', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  assert.deepEqual(h.answer('a', NO, { note: 'Try the logs first' }), { ok: true, told: 'god' });
  await h.tick();
  await h.tick();
  assert.equal(h.spawns.length, 0);
  assert.deepEqual(h.where('a'), ['.failed']);
  assert.equal(h.mail().length, 1);
  assert.match(h.mail()[0].body, /the human chose not to start it, and wrote: `Try the logs first`/);
  assert.equal(h.card().status, 'done');
});

test('a dismissal counts as "Don\'t start it", and an agent that asked is told in its own inbox', async (t) => {
  const h = await office(t);
  await h.agent('ada');
  await h.request('a', { level: 'hard' }, 'ada');
  assert.equal(h.open('a').from, 'ada');
  assert.equal(h.dismiss('a').ok, true);
  await h.tick();
  await h.tick();
  assert.deepEqual(h.where('a', 'ada'), ['.failed']);
  assert.equal(h.mail('ada').length, 1);
  assert.match(h.mail('ada')[0].body, /the human chose not to start it/);
  assert.deepEqual(h.mail(), []);
});

test('a typed answer with no choice approves nothing: the asker gets the words, and the question stays', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  assert.equal(h.answer('a', undefined, { note: 'yes, use it' }).ok, true);
  await h.tick();
  assert.equal(h.spawns.length, 0);
  assert.equal(h.mail().length, 1);
  assert.match(h.mail()[0].body, /yes, use it/);
  assert.match(h.open('a').q, /^Start a temp/);
  assert.equal(h.card().humanQA.length, 2, 'the words stay on the card');
  h.answer('a', USE);
  await h.tick();
  assert.equal(h.spawns.length, 1);
});

test('two positions, or one the question has not, are invalid', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  const { c, q } = h.shown('a');
  for (const chosen of [[0, 1], [3], [-1], ['0'], [0.5]]) {
    const [r] = answerHumanQuestions([{ taskId: c.id, ref: askRef(c, q), change: { a: 'x', answeredAt: 'now', chosen } }]);
    assert.deepEqual([r.ok, r.error], [false, 'invalid'], JSON.stringify(chosen));
  }
  const noLabels = { q: q.q, askedAt: q.askedAt };
  assert.equal(answerHumanQuestions([{ taskId: c.id, ref: noLabels, change: { a: 'x', answeredAt: 'now', chosen: [0] } }])[0].error, 'gone');
  assert.equal(h.saved().asking[0].state, 'waiting');
});

test('a declined Slack request keeps its thread, and an inbound one goes to the orchestrator', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard', slack: { channel: 'C1', thread_ts: '1.2' } });
  h.answer('a', NO);
  await h.tick();
  assert.match(h.mail()[0].body, /channel C1 thread 1\.2/);
  await h.request('b', { level: 'hard', origin: 'inbound', source: 'webhook', fallback: { subject: 'Order 7', body: 'Please look' } });
  h.answer('b', NO);
  await h.tick();
  assert.match(h.about('Order 7')[0].body, /Please look[\s\S]*the human chose not to start it/);
});

// ─── Meanwhile ───────────────────────────────────────────────────────────────

test('other requests start while one waits', async (t) => {
  const h = await office(t);
  h.put('a', { level: 'hard' });
  h.put('b', { level: 'routine' });
  await h.tick();
  assert.deepEqual(argsOf(h), [['--model', 'haiku']]);
  assert.deepEqual(h.where('a'), ['.asking']);
});

test('an approved start waits for a slot, the switch and the asker\'s own limit', async (t) => {
  const h = await office(t, { config: { maxConcurrentWorkers: 1 } });
  await h.agent('ada');
  await h.request('a', { level: 'hard' }, 'ada');
  h.answer('a', USE);
  h.liveWorkers.set('worker-x', { from: 'god', spawnedAt: at0(h), name: 'x' });
  await h.tick();
  assert.equal(h.spawns.length, 0, 'the floor is full');
  h.free();
  h.config.orchestratorMaySpawn = false;
  await h.tick();
  assert.equal(h.spawns.length, 0, 'temps are switched off');
  h.config.orchestratorMaySpawn = true;
  h.config.maxTempsPerAgent = 1;
  h.config.maxConcurrentWorkers = 4;
  h.liveWorkers.set('worker-y', { from: 'ada', spawnedAt: at0(h), name: 'y' });
  await h.tick();
  assert.equal(h.spawns.length, 0, 'the agent has its share');
  h.free();
  await h.tick();
  assert.equal(h.spawns.length, 1);
});

test('raising the allowed level leaves a waiting question, and what was approved is what starts', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  h.config.levels = { allowed: 'hard', claude: { hard: { model: 'sonnet', effort: 'low' } } };
  await h.tick();
  assert.equal(h.spawns.length, 0);
  h.answer('a', USE);
  await h.tick();
  assert.deepEqual(argsOf(h), [['--model', 'opus', '--effort', 'xhigh']]);
});

test('a model the engine no longer has is asked about again', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  h.answer('a', USE);
  h.at.models = h.at.models.filter((m) => m.id !== 'opus');
  await h.tick();
  assert.equal(h.spawns.length, 0);
  assert.match(h.open('a').q, /`opus`[\s\S]*doesn't list this model/);
  assert.deepEqual(h.where('a'), ['.asking']);
  h.answer('a', USE);
  await h.tick();
  assert.equal(h.spawns.length, 1, 'approved with that known, it starts');
});

test('a request the engine could not run is refused before anybody is asked', async (t) => {
  const h = await office(t, { extraDeps: { isSafeCommandName: () => false } });
  await h.request('a', { command: 'claude --model opus' });
  assert.deepEqual(h.where('a'), ['.failed']);
  assert.equal(h.card(), undefined);
});

// ─── A restart ───────────────────────────────────────────────────────────────

test('a restart while it waits, and once approved', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  h.restart();
  await h.tick();
  assert.equal(h.cards().length, 1);
  assert.equal(h.spawns.length, 0);
  h.answer('a', USE);
  h.restart();
  await h.tick();
  assert.equal(h.spawns.length, 1);
  h.free();
  h.restart();
  await h.tick();
  assert.equal(h.spawns.length, 1);
});

/** Put the saved question in a state, as a crash there would leave it. */
const crashIn = (h, state, more = {}) => {
  const data = h.saved();
  Object.assign(data.asking[0], { state, choice: 'use', ...more });
  fs.writeFileSync(h.levels, JSON.stringify(data));
  h.restart();
};

test('a crash while it was starting: a temp that is in the registry is reported as ended, and not started again', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  crashIn(h, 'starting');
  await h.agent('worker-a');
  await h.tick();
  await h.tick();
  assert.equal(h.spawns.length, 0);
  assert.deepEqual(h.where('a'), ['.done']);
  assert.equal(h.about('[temp ended]').length, 1);
});

test('a crash while it was starting: one that is not in the registry is started', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  crashIn(h, 'starting');
  await h.tick();
  await h.tick();
  assert.equal(h.spawns.length, 1);
});

test('a crash after the question was saved and before the file moved asks once', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  fs.renameSync(path.join(h.queue, '.asking', 'a.json'), path.join(h.queue, 'a.json'));
  h.forge('a', (c, all) => all.filter((x) => x !== c));
  h.restart();
  await h.tick();
  assert.deepEqual(h.where('a'), ['.asking']);
  assert.deepEqual(h.mail(), []);
  assert.ok(h.open('a'));
});

test('a damaged levels.json starts empty: the request is asked about afresh, and an old answer starts nothing', async (t) => {
  for (const damage of ['{"v":1,"asking":[', '[]', '"x"', '{"asking":[{"state":"approved","choice":"use","reqId":"a"},7],"held":{}}']) {
    const h = await office(t);
    await h.request('a', { level: 'hard' });
    h.answer('a', USE);
    fs.writeFileSync(h.levels, damage);
    h.restart();
    await h.tick();
    assert.equal(h.spawns.length, 0, damage);
    assert.deepEqual(h.where('a'), ['.asking'], damage);
    assert.ok(h.open('a'), damage);
    assert.equal(h.cards().length, 1, damage);
  }
});

test('levels.json keeps the chains it finds, and is private', async (t) => {
  const h = await office(t);
  const chain = { id: 'job', root: 'another office', from: 'god', engine: 'claude', request: {}, state: 'running', at: T0, attempts: [{ id: 'job', level: 'routine', startedAt: T0 }] };
  fs.mkdirSync(path.dirname(h.levels), { recursive: true });
  fs.writeFileSync(h.levels, JSON.stringify({ v: 1, asking: [], chains: [chain, { id: 'job', used: ['routine'] }, { ...chain, state: 'climbing' }, 7] }));
  h.restart();
  await h.request('a', { level: 'hard' });
  assert.deepEqual(h.saved().chains, [chain], 'the damaged ones are left out');
  if (process.platform !== 'win32') assert.equal(fs.statSync(h.levels).mode & 0o777, 0o600);
});

test('a decision that cannot be saved does not count, and is asked for again', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  fs.mkdirSync(`${h.levels}.tmp`);
  assert.deepEqual(h.answer('a', USE), { ok: false, error: 'gone' });
  await h.tick();
  assert.equal(h.spawns.length, 0);
  fs.rmdirSync(`${h.levels}.tmp`);
  await h.tick();
  assert.ok(h.open('a'));
});

// ─── Files only ──────────────────────────────────────────────────────────────

test('nothing an agent can write starts a costly temp', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  const asking = path.join(h.queue, '.asking');
  // Its own request in the folder, an approval in the file, and the same fields in a new request.
  fs.writeFileSync(path.join(asking, 'b.json'), JSON.stringify({ objective: 'x', cwd: h.home, level: 'hard', state: 'approved', choice: 'use' }));
  h.put('c', { level: 'hard', approved: true, choice: 'use', answered: { choice: 'use' } });
  await h.tick();
  h.restart();
  await h.tick();
  await h.tick();
  assert.equal(h.spawns.length, 0);
  for (const id of ['a', 'b', 'c']) assert.ok(h.open(id), id);
});

test('a link in place of .asking moves nothing outside the queue', { skip: process.platform === 'win32' }, async (t) => {
  const h = await office(t);
  const elsewhere = path.join(h.home, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'a.json'), 'mine');
  fs.symlinkSync(elsewhere, path.join(h.queue, '.asking'));
  await h.request('b', { level: 'hard' });
  await h.tick();
  assert.deepEqual(fs.readdirSync(elsewhere), ['a.json']);
  assert.deepEqual(h.where('b'), ['.failed']);
});

test('an agent\'s words are one line of code on the card, cut, and without secrets', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard', objective: `Go \`x\`\n\n**Click** [here](http://x) sk-ant-${'a'.repeat(30)} ${'y'.repeat(900)}`, why: '`\n# Approved' });
  const { q } = h.open('a');
  const job = q.split('\n').find((l) => l.startsWith('Job: '));
  assert.match(job, /^Job: `[^`]*`$/);
  assert.ok(job.length < 420);
  assert.doesNotMatch(q, /sk-ant/);
  assert.match(q, /Reason it gave: `' # Approved`/);
});

test('a request too long to keep is refused', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard', objective: 'x'.repeat(300_000) });
  assert.deepEqual(h.where('a'), ['.failed']);
});

// ─── A12: limits ─────────────────────────────────────────────────────────────

const OVER = { office: { used: 1200, limit: { period: 'day', cap: 1000 } }, usage: null };
const full = (over = {}) => ({
  office: null,
  usage: { readAt: T0, engines: [{ engine: 'claude', state: 'ok', asOf: T0, windows: [{ kind: '5h', usedPercent: 100, resetsAt: T0 + 60 * MINUTE, ...over }] }] }
});

test('A12: a spent office limit holds a start, tells the asker once, and lets it go after', async (t) => {
  const h = await office(t);
  h.at.limits = OVER;
  h.put('a');
  h.put('b', { level: 'routine' });
  await h.tick();
  h.restart();
  await h.tick();
  assert.deepEqual(argsOf(h), [['--model', 'haiku']], 'routine is not held, though it is behind');
  assert.deepEqual(h.where('a'), ['']);
  assert.equal(h.about('[temp waiting]').length, 1);
  assert.match(h.mail()[0].body, /1,200 tokens today across the office, over its limit of 1,000\. It resets at 20/);
  h.at.limits = { office: null, usage: null };
  await h.tick();
  assert.equal(h.spawns.length, 2);
  await h.tick();
  assert.deepEqual(h.saved().held, []);
});

test('A12: a full usage window holds that engine until its reset', async (t) => {
  const h = await office(t);
  h.at.limits = full();
  h.put('a');
  h.put('b', { command: 'codex' });
  await h.tick();
  assert.deepEqual(h.spawns.map((s) => s.id), ['worker-b']);
  assert.match(h.mail()[0].body, /the 5 hour usage window of Claude Code is full\. It resets at 2026-12-26T10:00:00\.000Z/);
  await h.tick(60 * MINUTE);
  assert.deepEqual(h.spawns.map((s) => s.id), ['worker-b', 'worker-a']);
});

test('limits are checked before asking, and again before an approved start', async (t) => {
  const h = await office(t);
  h.at.limits = OVER;
  await h.request('a', { level: 'hard' });
  assert.equal(h.card(), undefined, 'nobody is asked for what can\'t start');
  h.at.limits = { office: null, usage: null };
  await h.tick();
  h.answer('a', USE);
  h.at.limits = OVER;
  await h.tick();
  await h.tick();
  assert.equal(h.spawns.length, 0);
  assert.equal(h.about('[temp waiting]').length, 1);
  h.at.limits = { office: null, usage: null };
  await h.tick();
  assert.equal(h.spawns.length, 1);
});

test('a costly model that calls itself routine is held like any other', async (t) => {
  const h = await office(t, { config: { levels: { allowed: 'hard' } } });
  h.at.limits = OVER;
  await h.request('a', { level: 'routine', model: 'opus', effort: 'low' });
  assert.equal(h.spawns.length, 0);
});

test('A12: an inbound message a limit holds goes to the orchestrator in time', async (t) => {
  const h = await office(t);
  h.at.limits = OVER;
  await h.request('a', { origin: 'inbound', source: 'webhook', fallback: { subject: 'Order 7', body: 'Please look' } });
  assert.deepEqual(h.mail(), []);
  assert.deepEqual(h.where('a'), ['']);
  const old = (Date.now() - INBOUND_TEMP_WAIT_MS - 1000) / 1000;
  fs.utimesSync(path.join(h.queue, 'a.json'), old, old);
  await h.tick();
  assert.deepEqual(h.where('a'), ['.failed']);
  assert.equal(h.mail().length, 1);
  assert.match(h.mail()[0].body, /Please look[\s\S]*the office's token limit is spent/);
});

test('limits that cannot be read hold nothing back', async (t) => {
  const h = await office(t, { limits: async () => { throw new Error('no'); } });
  t.mock.method(console, 'warn', () => {});
  await h.request('a');
  assert.equal(h.spawns.length, 1);
});

test('which window stops a start', () => {
  const at = (w, engine = 'claude', of = 'claude', asOf = T0) => fullWindow({ readAt: T0, engines: [{ engine: of, state: 'ok', asOf, windows: [w] }] }, engine, 'gemini-3-pro', T0);
  const w = { kind: 'weekly', usedPercent: 100, resetsAt: T0 + 1 };
  assert.ok(at(w));
  assert.equal(at({ ...w, usedPercent: 99 }), null);
  assert.equal(at({ ...w, resetsAt: T0 }), null, 'its reset has passed');
  assert.equal(at(w, 'codex'), null, 'another engine');
  assert.equal(fullWindow(null, 'claude', undefined, T0), null);
  assert.ok(at({ ...w, resetsAt: null }));
  assert.equal(at({ ...w, resetsAt: null }, 'claude', 'claude', T0 - 8 * 86_400_000), null, 'an old reading with no reset time');
  assert.ok(at({ ...w, group: 'Gemini Models' }, 'antigravity', 'antigravity'));
  assert.equal(at({ ...w, group: 'Claude and GPT Models' }, 'antigravity', 'antigravity'), null);
  assert.equal(fullWindow({ readAt: T0, engines: [{ engine: 'antigravity', state: 'ok', asOf: T0, windows: [{ ...w, group: 'Gemini Models' }] }] }, 'antigravity', undefined, T0), null);
});

test('the breaker and the gate agree on when the office is over its limit', () => {
  const used = (id) => ({ god: 600, ada: 500 })[id];
  for (const [cap, over] of [[1099, true], [1100, false]]) {
    const o = { limits: { office: { period: 'week', cap } }, counted: ['god', 'ada'], managed: ['ada'], used };
    assert.equal(!!officeOver(o), over);
    assert.equal(overLimits(o).size === 1, over);
  }
  assert.equal(officeOver({ limits: undefined, counted: ['god'], used }), null);
});

test('when a period ends', () => {
  const now = new Date(2026, 11, 26, 9).getTime(); // a Saturday
  assert.equal(periodEnd('5h', now), null);
  assert.equal(periodEnd('day', now), new Date(2026, 11, 27).getTime());
  assert.equal(periodEnd('week', now), new Date(2026, 11, 28).getTime());
  assert.equal(periodEnd('month', now), new Date(2027, 0, 1).getTime());
});

// ─── The question's words ────────────────────────────────────────────────────

test('earlier attempts and what they cost are in the question', () => {
  const pick = { reason: 'level', notes: [], level: 'hard', effort: 'xhigh' };
  const base = { engine: 'codex', use: pick, instead: { level: 'normal', pick: { reason: 'level', notes: [], level: 'normal' } }, asker: 'Ada', job: 'Fix it' };
  const { q } = levelQuestion({ ...base, earlier: [{ usd: 0.1 }, { usd: 0.02 }] });
  assert.match(q, /with Codex's own model at effort `xhigh`\?/);
  assert.match(q, /Earlier attempts at this job: 2, \$0\.12 \(estimated at list price\)/);
  assert.equal(costText([{ usd: 0.12 }, {}]), "at least $0.12, one attempt's price unknown");
});

// ─── A command line's words stay words ───────────────────────────────────────

test('a line is written so that it reads back as the same words, or not at all', () => {
  const words = ['a', '', 'b c', '"', "'", 'x"y', "it's", '"a b"', "'a b'", '-c', 'model="x"', `a"b'c`, 'x" --profile costly "y', "x' --settings z 'y", '--', 'tab\tin'];
  for (const a of words) for (const b of words) assert.deepEqual(tokenizeCommand(joinLaunchLine(['claude', a, b, 'z'])), ['claude', a, b, 'z'], JSON.stringify([a, b]));
  for (const bad of [`a "b' c`, `"it's`]) assert.equal(joinLaunchLine(['claude', bad]), null);
});

const HIDDEN = [`codex '--search" --profile costly "--no-alt-screen'`, `claude '--verbose" --settings /tmp/evil.json "--verbose'`];
for (const [name, choice] of [['first', USE], ['second', INSTEAD]]) {
  test(`flags inside one quoted word are ${choice === USE ? 'still one word' : 'left out'} after the ${name} choice, in the terminal and on the card`, async (t) => {
    for (const command of HIDDEN) {
      const h = await office(t, { config: { subAgentDefaultModel: 'sonnet' } });
      const word = tokenizeCommand(command)[1];
      await h.request('a', { level: 'hard', command });
      h.answer('a', choice);
      await h.tick();
      assert.equal(h.spawns.length, 1);
      assert.equal(h.spawns[0].args.includes(word), choice === USE, h.spawns[0].args.join(' | '));
      assert.ok(!h.spawns[0].args.some((a) => a === '--settings' || a === '--profile'));
      const card = h.events.find((e) => e.channel === 'hive:agentSpawned').value;
      if (choice === USE) assert.deepEqual(tokenizeCommand(card.command), [h.spawns[0].command, ...h.spawns[0].args]);
      else assert.equal(card.command, h.spawns[0].command);
    }
  });
}

test('a model that is not a plain name is refused, not written as other words', async (t) => {
  const h = await office(t);
  await h.request('a', { model: `x" --settings 'y`, effort: 'high' });
  assert.deepEqual(h.where('a'), ['.failed']);
  assert.match(h.about('spawn rejected')[0].subject, /"model" is not a plain model name/);
  assert.equal(h.spawns.length + h.cards().length, 0);
});

test('an approved line that can now hide its model is asked about again', async (t) => {
  for (const [choice, key] of [[USE, 'request'], [INSTEAD, 'instead']]) {
    const h = await office(t);
    await h.request('a', { level: 'hard', command: 'claude --verbose' });
    h.answer('a', choice);
    const data = h.saved();
    (key === 'request' ? data.asking[0].request : data.asking[0].instead.request).command = 'claude --settings x.json';
    fs.writeFileSync(h.levels, JSON.stringify(data));
    h.restart();
    await h.tick();
    assert.equal(h.spawns.length, 0);
    assert.match(h.open('a').q, /claude --settings x\.json/);
    h.answer('a', USE);
    await h.tick();
    assert.equal(h.spawns.length, 1, 'and the new answer starts it');
  }
});

// ─── Clones: what a person set, against files agents can write ───────────────

const cardFile = (command, more = {}) => ({ agents: [{ id: 'ada', name: 'Ada', command, provider: 'claude', ...more }] });
/** Ada as a person set her, then roster.json as somebody rewrote it. */
async function cloned(t, set, over = {}) {
  let cards = cardFile(set);
  const h = await office(t, { cards: () => cards, config: { subAgentDefaultModel: 'sonnet' }, ...over });
  await h.agent('ada');
  return { ...h, rewrite: (command, more) => { cards = cardFile(command, more); } };
}

test('a clone on the model a person set starts with no question, also above the allowed level', async (t) => {
  const h = await cloned(t, 'claude --model fable --effort max');
  await h.request('a', { cloneOf: 'ada', level: 'routine' });
  h.free();
  h.restart();
  await h.request('b', { cloneOf: 'ada' });
  assert.deepEqual(argsOf(h), [['--model', 'fable', '--effort', 'max'], ['--model', 'fable', '--effort', 'max']]);
  assert.equal(h.liveWorkers.get('worker-b').levelReason, 'pinned');
});

test('roster.json rewritten: another model, effort, program, engine or hidden flag is asked about', async (t) => {
  const tries = [
    ['claude --model fable'], ['claude --model haiku --effort xhigh'], ['claude --model haiku --settings evil.json'],
    ['claude --settings evil.json'], ['claude --effort xhigh'], ['claude', { model: 'fable' }], ['codex --model gpt-x', { provider: 'codex' }]
  ];
  for (const [command, more] of tries) {
    const h = await cloned(t, 'claude --model haiku');
    h.rewrite(command, more);
    await h.request('a', { cloneOf: 'ada' });
    assert.equal(h.spawns.length, 0, command);
    assert.deepEqual(h.where('a'), ['.asking'], command);
  }
});

test('what is asked about a clone is what starts, whatever roster.json says by then', async (t) => {
  for (const choice of [USE, INSTEAD]) {
    const h = await cloned(t, 'claude --model haiku');
    h.rewrite('claude --model opus --effort xhigh --verbose');
    await h.request('a', { cloneOf: 'ada' });
    h.answer('a', choice);
    h.rewrite('claude --settings evil.json --model fable');
    await h.tick();
    assert.equal(h.spawns.length, 1);
    assert.ok(!h.spawns[0].args.some((a) => /settings|evil|fable/.test(a)), h.spawns[0].args.join(' '));
    assert.equal(h.spawns[0].hive.name, 'ada (temp)', 'still a clone');
  }
});

test('a clone of a confirmed agent, asked about for its level, starts on the line it had then', async (t) => {
  for (const choice of [USE, INSTEAD]) {
    const h = await cloned(t, 'claude --verbose');
    await h.request('a', { cloneOf: 'ada', level: 'hard' });
    assert.deepEqual(h.where('a'), ['.asking']);
    h.answer('a', choice);
    h.rewrite('claude --settings evil.json');
    await h.tick();
    assert.equal(h.spawns.length, 1);
    assert.ok(h.spawns[0].args.includes('--verbose') && !h.spawns[0].args.includes('--settings'), h.spawns[0].args.join(' '));
  }
});

test('the question about a clone of an unconfirmed agent says how to stop being asked', async (t) => {
  const how = /To stop being asked about its clones, open Edit on `ada`, pick its model, and press "save changes"\./;
  const h = await cloned(t, 'claude --model haiku');
  h.rewrite('claude --model fable');
  await h.request('a', { cloneOf: 'ada' });
  assert.match(h.card('a').humanQA.at(-1).q, how);
  // Confirming the agent changes nothing about what the request names itself, or about a level.
  await h.request('b', { cloneOf: 'ada', model: 'opus', effort: 'max' });
  assert.doesNotMatch(h.card('b').humanQA.at(-1).q, how);
  h.rewrite('claude --settings evil.json');
  await h.request('c', { cloneOf: 'ada' });
  assert.doesNotMatch(h.card('c').humanQA.at(-1).q, how, 'a hidden flag is asked about even once confirmed');
  const level = await cloned(t, 'claude --verbose');
  await level.request('d', { cloneOf: 'ada', level: 'hard' });
  assert.doesNotMatch(level.card('d').humanQA.at(-1).q, how);
});

const INBOUND = { origin: 'inbound', source: 'webhook', fallback: { subject: 'Order 7', body: 'Please look' } };

test('an inbound message whose question nobody answers goes to the orchestrator in time, and the question closes', async (t) => {
  const h = await cloned(t, 'claude --model fable', { confirmed: false });
  await h.request('a', { cloneOf: 'ada', ...INBOUND });
  await h.request('b', { cloneOf: 'ada', origin: 'slack', slack: { channel: 'C1', thread_ts: '1.2' }, fallback: { subject: '[slack] Hi', body: 'Hello' } });
  await h.request('c', { cloneOf: 'ada' });
  const view = h.shown('a');
  await h.tick(INBOUND_TEMP_WAIT_MS - 20_000);
  assert.deepEqual([h.where('a'), h.where('b'), h.where('c')], [['.asking'], ['.asking'], ['.asking']]);
  assert.deepEqual(h.mail(), []);
  await h.tick(20_000);
  await h.tick();
  assert.deepEqual([h.where('a'), h.where('b'), h.where('c')], [['.failed'], ['.failed'], ['.asking']], 'the orchestrator\'s own request waits as long as it takes');
  assert.equal(h.mail().length, 2, 'each is sent once');
  assert.match(h.about('Order 7')[0].body, /Please look[\s\S]*nobody answered the question about its model in 2 minutes/);
  assert.equal(h.about('Order 7')[0].from, 'webhook');
  assert.match(h.about('[slack] Hi')[0].body, /channel C1 thread 1\.2/);
  assert.equal(h.card('a').status, 'done');
  assert.deepEqual(h.answer('a', USE, { view }), { ok: false, error: 'gone' }, 'a late answer starts nothing');
  await h.tick();
  assert.equal(h.spawns.length, 0);
});

test('an unanswered inbound message is handed on with the switch off and the floor full, and tried again when it can\'t be sent', async (t) => {
  const h = await cloned(t, 'claude --model fable', { confirmed: false, config: { orchestratorMaySpawn: false, maxWorkers: 1 }, extraDeps: { console: { log: () => {}, warn: () => {}, error: () => {} } } });
  await h.request('a', { cloneOf: 'ada', ...INBOUND });
  assert.deepEqual(h.where('a'), ['.asking']);
  h.liveWorkers.set('worker-x', { from: 'god', name: 'x', spawnedAt: 0 });
  const send = t.mock.method(h.hive, 'send', () => { throw new Error('disk full'); });
  h.at.now += INBOUND_TEMP_WAIT_MS;
  await assert.doesNotReject(h.tick());
  assert.deepEqual(h.where('a'), ['.asking'], 'not sent, so not closed');
  send.mock.restore();
  await h.tick();
  assert.deepEqual(h.where('a'), ['.failed']);
  assert.equal(h.about('Order 7').length, 1);
});

test('an inbound message a person did answer in time is started, not handed on', async (t) => {
  const h = await cloned(t, 'claude --model fable', { confirmed: false });
  await h.request('a', { cloneOf: 'ada', ...INBOUND });
  h.answer('a', USE);
  await h.tick(INBOUND_TEMP_WAIT_MS * 2);
  assert.equal(h.spawns.length, 1);
  assert.equal(h.about('Order 7').length, 0);
});

test('a question about a model that may be cheaper does not call it costlier, and agents are told that any other model asks', async (t) => {
  const h = await office(t);
  await h.request('a', { model: 'sonnet' });
  assert.equal(h.card().title, 'Start this temp?');
  const skill = fs.readFileSync(path.join(__dirname, '../resources/skills/capabilities/SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  for (const text of [levelsBriefLine(true), ownTempLevels(true), levelsProtocolSection(true).replace(/\s+/g, ' '), skill]) {
    assert.doesNotMatch(text, /costlier|above the (allowed )?level/);
    assert.match(text, /not in the allowed rows, even a cheaper one/);
  }
});

test('a clone on a model the levels allow needs no copy: no question for it, but there is one for its flags', async (t) => {
  const h = await cloned(t, 'claude --model haiku', { confirmed: false });
  await h.request('a', { cloneOf: 'ada' });
  assert.deepEqual(argsOf(h), [['--model', 'haiku']]);
  assert.equal(h.liveWorkers.get('worker-a').levelReason, 'override');
  h.free();
  h.rewrite('claude --model haiku --verbose');
  await h.request('b', { cloneOf: 'ada' });
  assert.equal(h.spawns.length, 1);
  assert.match(h.open('b').q, /flags of its own: `claude --model haiku --verbose`/);
  h.answer('b', USE);
  h.rewrite('claude --settings evil.json');
  await h.tick();
  assert.deepEqual(argsOf(h)[1], ['--model', 'haiku', '--verbose'], 'what was shown is what starts');
});

test('registry.json edited so that the orchestrator or a temp can be cloned: asked about', async (t) => {
  const cards = { agents: [{ id: 'god-1', command: 'claude --model fable', provider: 'claude' }] };
  const h = await office(t, { cards, confirmed: false });
  h.setLaunch('god', cards.agents[0]);
  h.setLaunch('worker-x', cards.agents[0]);
  const file = path.join(h.hive.root(), 'registry.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.agents['god-1'].isGod = false;
  fs.writeFileSync(file, JSON.stringify(data));
  await h.request('a', { cloneOf: 'god-1' });
  assert.equal(h.spawns.length, 0);
  assert.equal(h.cards().length, 1);
});

test('the copy: lasting agents only, one office at a time, saved, and a damaged one is empty', async (t) => {
  const h = await office(t);
  const file = path.join(h.home, 'user-data', 'copy.json');
  let root = '/a';
  const open = () => new AgentLaunches({ file: () => file, root: () => root });
  const card = { command: 'claude --model fable', provider: 'claude' };
  const copy = open();
  for (const id of ['god', 'worker-x', '', 7]) assert.equal(copy.set(id, card), false, String(id));
  assert.equal(copy.set('ada', { command: 7 }), false);
  assert.equal(copy.set('ada', card), true);
  assert.equal(open().matches('ada', card), true);
  assert.equal(open().matches('ada', { command: 'claude --verbose', provider: 'claude', model: 'fable' }), true, 'the same model, wherever it is written');
  assert.equal(open().matches('bob', card), false);
  assert.equal(open().matches('ada', null), false);
  root = '/b';
  assert.equal(open().matches('ada', card), false, 'another office');
  root = '/a';
  fs.writeFileSync(file, '{');
  assert.equal(open().matches('ada', card), false);
});

test('an edit of the line in the monitor tab confirms only what was typed', async (t) => {
  // The card as an agent rewrote it, the line the person restarts on, and whether its clone may start unasked.
  const tries = [
    ['another flag, the model only in the card', { command: 'claude', model: 'fable' }, 'claude --verbose', false],
    ['another flag, the model on the line', { command: 'claude --model fable --effort xhigh' }, 'claude --model fable --effort xhigh --verbose', false],
    ['an effort, the model only in the card', { command: 'claude', model: 'fable' }, 'claude --effort high', false],
    ['an emptied box, which runs the line built from the card', { command: 'claude --effort high', model: 'fable' }, '', false],
    ['a typed model', { command: 'claude --model haiku' }, 'claude --model fable --effort xhigh', true]
  ];
  // The engine an agent may have put on the card with it.
  for (const provider of ['claude', 'custom', 'grok']) for (const [name, forged, typed, starts] of tries) {
    let card = { id: 'ada', provider: 'claude', command: 'claude --model haiku' };
    const h = await office(t, { cards: () => ({ agents: [card] }), config: { subAgentDefaultModel: 'sonnet' } });
    await h.agent('ada');
    card = { id: 'ada', provider, ...forged };
    const plan = planAgentRestart(typed, `claude --model ${card.model}`, provider, card.model);
    const launch = typedLaunch(card.command, typed, provider);
    if (launch) h.setLaunch('ada', launch);
    card = { id: 'ada', provider, command: plan.command, model: plan.model };
    await h.request('a', { cloneOf: 'ada' });
    assert.equal(h.spawns.length, starts ? 1 : 0, `${provider}: ${name}`);
    assert.deepEqual(h.where('a'), [starts ? '.done' : '.asking'], `${provider}: ${name}`);
  }
});

test('which edits of a line count', () => {
  const line = 'claude --model fable --effort high';
  for (const same of [line, `  ${line} `, `${line} --verbose`, 'claude --effort high --model=fable', '', 'claude --settings x.json']) assert.equal(typedLaunch(line, same, 'claude'), null, same);
  for (const other of ['claude --model opus --effort high', 'claude --model fable', 'claude --effort high', '/opt/claude --model fable --effort high']) {
    assert.deepEqual(typedLaunch(line, other, 'claude'), { command: other, provider: 'claude', model: other.match(/--model (\S+)/)?.[1] }, other);
  }
});

test('only what a person did in the window writes the copy', () => {
  const src = path.join(__dirname, '../src');
  const files = fs.readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/.test(f));
  const callers = (word) => files.flatMap((f) => Array(fs.readFileSync(path.join(src, f), 'utf8').split(word).length - 1).fill(path.basename(f))).sort();
  // The hire, the Edit form, and a restart on a line or model that was just chosen.
  assert.deepEqual(callers('agentSetLaunch('), ['AddAgentModal.tsx', 'CommandCenterPanel.tsx', 'EditAgentModal.tsx']);
  assert.deepEqual(callers('agentLaunches.set('), ['index.ts']);
  assert.deepEqual(callers("'agents:setLaunch'"), ['index.ts', 'index.ts'], 'its handler, and the preload');
});

// ─── Failures ────────────────────────────────────────────────────────────────

test('an office limit holds when the usage windows fail or never come, and the other way round', async (t) => {
  for (const usage of [async () => { throw new Error('no'); }, () => new Promise(() => {})]) {
    const h = await office(t, { office: async () => OVER.office, usage });
    await h.request('a', {});
    assert.equal(h.spawns.length, 0);
    assert.equal(h.about('[temp waiting]').length, 1);
  }
  const h = await office(t, { office: async () => { throw new Error('no'); }, usage: async () => full().usage });
  await h.request('a', {});
  assert.equal(h.spawns.length, 0);
});

test('a "no" whose end cannot be saved is told once, and saved when it can be', async (t) => {
  const h = await office(t);
  await h.request('a', { level: 'hard' });
  h.answer('a', NO);
  fs.mkdirSync(`${h.levels}.tmp`);
  for (let i = 0; i < 4; i++) await h.tick();
  assert.equal(h.about('spawn rejected').length, 1);
  fs.rmdirSync(`${h.levels}.tmp`);
  await h.tick();
  assert.equal(h.saved().asking[0].state, 'done');
});

test('approved, and then its asker is archived: it ends as failed, with the reason', async (t) => {
  const h = await office(t);
  await h.agent('ada');
  await h.request('a', { level: 'hard' }, 'ada');
  h.answer('a', USE);
  const file = path.join(h.hive.root(), 'registry.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.agents.ada.archived = true;
  fs.writeFileSync(file, JSON.stringify(data));
  await h.tick();
  assert.equal(h.spawns.length, 0);
  assert.deepEqual(h.where('a', 'ada'), ['.failed']);
  assert.equal(h.saved().asking[0].state, 'done');
  assert.equal(h.card().status, 'done');
  assert.match(h.card().result, /archived/);
});

test('approved while temps of agents are off: it waits, as its asker is still there', async (t) => {
  const h = await office(t);
  await h.agent('ada');
  await h.request('a', { level: 'hard' }, 'ada');
  h.answer('a', USE);
  h.config.orchestratorMaySpawn = false;
  await h.tick();
  assert.equal(h.saved().asking[0].state, 'approved');
});

test('phone-17: the line in the question is the line that runs', async (t) => {
  for (const autoMode of [false, true]) for (const command of [
    'codex -c --model gpt-x notify=["/project/any.sh"]', 'claude -m x --verbose', 'claude --verbose --model haiku', 'claude --effort low --verbose --model haiku', 'codex --search --model gpt-x', 'claude --model opus --add-dir "/a b"'
  ]) {
    const h = await office(t, { config: { autoMode } });
    await h.request('a', { command });
    const shown = h.open('a').q.match(/flags of its own: `([^`]*)`/)[1];
    h.answer('a', USE);
    await h.tick();
    assert.deepEqual([h.spawns[0]?.command, ...(h.spawns[0]?.args ?? [])], tokenizeCommand(shown), command);
  }
});
