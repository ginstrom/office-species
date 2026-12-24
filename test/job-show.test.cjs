'use strict';
// What the office acts out, and when it doesn't.
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { actFor, stageOf } = loadTs('src/shared/jobShow.ts');
const { ACT_SECONDS, poseAt, pictureAt, drawAct } = loadTs('src/renderer/src/scene/office/jobActs.ts');
const { SPECIES } = loadTs('src/shared/species.ts');

const piece = (id, state, more = {}) => ({ id, title: `piece ${id}`, state, attempt: 1, mail: [], oldMail: [], ...more });
const job = (events = [], pieces = [piece('p', 'working')], state = 'open') => ({ id: 'job-1', title: 'The job', state, openedAt: '', replies: [], pieces, events: events.map((e, i) => ({ seq: i + 1, at: '', job: 'job-1', ...e })) });
const acts = (j) => j.events.map((e) => actFor(e, j, 'bear')).filter(Boolean).map((a) => `${a.agent} ${a.kind}`);

test('only work taken, finished and delivered is acted out', () => {
  const j = job([
    { kind: 'requested' }, { kind: 'assigned', piece: 'p', agent: 'pig', from: 'bear' }, { kind: 'assigned', piece: 'p', agent: 'frog', from: 'bear' },
    { kind: 'taken', piece: 'p', agent: 'pig' }, { kind: 'blocked', piece: 'p', agent: 'pig' }, { kind: 'question', piece: 'p', agent: 'pig' }, { kind: 'unblocked', piece: 'p', agent: 'pig' },
    { kind: 'returned', piece: 'p', agent: 'pig' }, { kind: 'retried', piece: 'p', agent: 'pig' }, { kind: 'dropped', piece: 'p' },
    { kind: 'finished', piece: 'p', agent: 'pig' }, { kind: 'delivered', agent: 'bear' }, { kind: 'dismissed' }, { kind: 'joined' }, { kind: 'lapsed' }
  ]);
  assert.deepEqual(acts(j), ['bear handout', 'pig pickup', 'pig finish', 'bear deliver']);
});

test('each act names the work, and passing work along is not the bear handing it out', () => {
  const j = job([{ kind: 'assigned', piece: 'p', agent: 'frog', from: 'pig' }, { kind: 'finished', piece: 'p', agent: 'frog' }]);
  assert.deepEqual(acts(j), ['frog finish']);
  assert.equal(actFor(j.events[1], j, 'bear').title, 'piece p');
  assert.equal(actFor(j.events[1], undefined, 'bear'), null);
});

test('a worker asked directly celebrates once', () => {
  const j = { ...job([{ kind: 'requested' }, { kind: 'taken', piece: 'p', agent: 'pig' }, { kind: 'finished', piece: 'p', agent: 'pig' }, { kind: 'delivered', agent: 'pig' }]), by: 'pig' };
  assert.deepEqual(acts(j), ['pig pickup', 'pig finish']);
  assert.deepEqual(acts({ ...job([{ kind: 'requested' }, { kind: 'delivered', agent: 'pig' }], []), by: 'pig' }), ['pig finish']);
});

test('a job says what needs attention first', () => {
  const stage = (...states) => stageOf(job([], states.map((s, i) => piece(String(i), ...[].concat(s)))));
  assert.equal(stage(), 'asked');
  assert.equal(stage('working', 'finished'), 'working');
  assert.equal(stage('working', 'blocked'), 'blocked');
  assert.equal(stageOf(job([], [piece('a', 'blocked'), piece('b', 'blocked', { question: true })])), 'question');
  assert.equal(stage('assigned', 'finished'), 'waiting');
  // Finished pieces aren't a delivered job.
  assert.equal(stage('finished', 'finished', 'dropped'), 'finishing');
  assert.equal(stageOf(job([], [piece('a', 'working')], 'delivered')), 'delivered');
});

test('every act ends as it began, and a still one draws the same thing throughout', () => {
  const record = (...args) => {
    const calls = [];
    const g = new Proxy({}, { get: (_, name) => (...a) => { if (name !== 'clear') calls.push([name, ...a]); return g; } });
    drawAct(g, ...args);
    return JSON.stringify(calls);
  };
  const shapes = new Set();
  for (const id of SPECIES) for (const kind of Object.keys(ACT_SECONDS)) {
    assert.deepEqual(poseAt(id, kind, ACT_SECONDS[kind]), { up: 0, wide: 1, tall: 1, lean: 0 });
    assert.equal(record(id, kind, ACT_SECONDS[kind]), '[]');
    assert.equal(record(id, kind, 0.2, true), record(id, kind, 1.1, true));
    assert.notEqual(record(id, kind, 0.2, true), '[]');
    if (id === 'bear' || id === 'pig') shapes.add(record(id, kind, 0.7, true));
  }
  // Handing out, delivering, finishing, and two ways to take work.
  assert.equal(shapes.size, 5);
});

test('the bear and the pig have every picture their acts ask for', () => {
  const { existsSync } = require('node:fs');
  for (const id of ['bear', 'pig']) for (const kind of Object.keys(ACT_SECONDS)) {
    for (const still of [false, true]) for (let t = 0; t < ACT_SECONDS[kind]; t += 0.05) {
      const file = `assets/sprites/${id}_act__${pictureAt(id, kind, t, still)}.png`;
      assert.ok(existsSync(file), `${kind} at ${t}: ${file}`);
    }
    assert.equal(pictureAt(id, kind, ACT_SECONDS[kind]), null);
  }
  assert.equal(pictureAt('frog', 'finish', 0.5), null);
  assert.equal(pictureAt('pig', 'pickup', 0.2, true), pictureAt('pig', 'pickup', 1.5, true));
});
