'use strict';

/**
 * A spawn request that names a level, from the file in the queue to the
 * engine's arguments and the temp's saved history row (cost-10).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { floor, noCatalog } = require('./temp-floor.cjs');
const { withWorkerHistoryEntry } = loadTs('src/shared/workerHistory.ts');
const { tempNormalModel, resolveTempLevel, CATALOG_WAIT_MS } = loadTs('src/main/levelGate.ts');
const { floorModel } = loadTs('src/main/workerLaunch.ts');

const model = (id, efforts, over = {}) => ({ id, label: id, efforts, ...over });
const MODELS = {
  claude: [model('haiku', ['low', 'medium']), model('opus', ['low', 'medium', 'high', 'xhigh'], { isDefault: true }), model('sonnet', ['low', 'high'])],
  codex: [model('gpt-x', ['low', 'medium', 'high', 'xhigh'], { isDefault: true })]
};
const answer = (engine, source) => ({ engine, source, models: source === 'engine' ? MODELS[engine] : [], readAt: 0 });
const catalog = (over = {}) => ({
  read: async (engine) => answer(engine, 'engine'),
  effortFlag: async () => true,
  appList: async (engine) => answer(engine, 'app'),
  ...over
});

const HISTORY = ['recordWorkerTeardown', 'notifyWorkerHistoryUpdated'];

/** A floor, with what it saved to the temp history. */
async function office(t, over = {}) {
  const rows = [];
  const h = await floor(t, {
    catalog: catalog(), extraFunctions: HISTORY, ...over,
    extraDeps: {
      workerTokensUsed: () => 0, attempts: { usage: () => ({}), forget: () => {} },
      appendWorkerHistory: (input) => rows.push(withWorkerHistoryEntry([], input, 'row', 1).entry)
    }
  });
  const run = async (extra = {}, id = 'demo') => {
    await h.submit({ id, slack: undefined, extra });
    return h.spawns.at(-1);
  };
  const asked = (id = 'demo') => fs.existsSync(path.join(h.queue, '.asking', `${id}.json`)) && h.hive.tasks().tasks.find((c) => c.alias === `temp-question-${id}`)?.humanQA[0].q;
  const notice = () => h.hive.inbox('god-1')[0];
  const row = (id = 'demo') => { h.made.recordWorkerTeardown(h.liveWorkers.get(`worker-${id}`)); return rows.at(-1); };
  return { ...h, run, asked, notice, row };
}

test('a routine request starts Haiku, and the level and reason are saved', async t => {
  const h = await office(t);
  const spawn = await h.run({ level: 'routine', why: 'only runs\nthe suite\u001b[31m' });
  assert.deepEqual(spawn.args, ['--model', 'haiku']);
  const rec = h.liveWorkers.get('worker-demo');
  assert.equal(rec.level, 'routine');
  assert.equal(rec.why, 'only runs the suite [31m');
  assert.equal(rec.levelReason, 'level');
  assert.deepEqual(rec.levelNotes, []);
  assert.equal(rec.model, 'haiku');
  assert.equal(h.row().level, 'routine');
  assert.equal(h.row().why, 'only runs the suite [31m');
});

test('a long "why" is cut to 200 characters, and one that is not text is dropped', async t => {
  const h = await office(t);
  await h.run({ level: 'routine', why: 'x'.repeat(500) });
  assert.equal(h.liveWorkers.get('worker-demo').why.length, 200);
  await h.run({ level: 'routine', why: { a: 1 } }, 'demo-2');
  assert.equal(h.liveWorkers.get('worker-demo-2').why, undefined);
});

test('a routine Codex request lowers its effort and names no model', async t => {
  const h = await office(t, { config: { defaultCommand: 'codex' } });
  const spawn = await h.run({ level: 'routine' });
  assert.deepEqual(spawn.args, ['-c', 'model_reasoning_effort=low']);
  assert.equal(spawn.engineModel, true);
  assert.equal(h.liveWorkers.get('worker-demo').effort, 'low');
});

test('a level above the allowed one is asked about, and leaves no folder behind', async t => {
  const h = await office(t, { config: { registeredRepos: [] } });
  await h.run({ level: 'hard', cwd: '' });
  assert.equal(h.spawns.length, 0);
  assert.match(h.asked(), /as level `hard`/);
  assert.equal(fs.existsSync(path.join(h.hive.root(), 'projects', 'worker-demo')), false);
});

test('a clone of an agent outside git has no folder made for it while its question waits', async t => {
  const h = await office(t, { repo: false });
  await h.hive.ensureAgent({ id: 'ada', name: 'Ada', provider: 'claude', cwd: h.home });
  await h.run({ level: 'hard', cloneOf: 'ada' });
  assert.ok(h.asked());
  assert.equal(fs.existsSync(path.join(h.hive.root(), 'worktrees', 'worker-demo')), false);
});

test('once hard is allowed it starts Opus at xhigh', async t => {
  const h = await office(t, { config: { levels: { allowed: 'hard' } } });
  assert.deepEqual((await h.run({ level: 'hard' })).args, ['--model', 'opus', '--effort', 'xhigh']);
});

test('an effort the model lacks is lowered, and with no --effort in the help it is left off', async t => {
  const config = { levels: { allowed: 'hard', claude: { hard: { model: 'sonnet', effort: 'xhigh' } } } };
  const h = await office(t, { config });
  assert.deepEqual((await h.run({ level: 'hard' })).args, ['--model', 'sonnet', '--effort', 'high']);
  assert.deepEqual(h.liveWorkers.get('worker-demo').levelNotes, ['effort-lowered']);
  const old = await office(t, { config, catalog: catalog({ effortFlag: async () => false }) });
  assert.deepEqual((await old.run({ level: 'hard' })).args, ['--model', 'sonnet']);
  assert.deepEqual(old.liveWorkers.get('worker-demo').levelNotes, ['no-effort-flag']);
});

test('an override in the fields and in "command" is used when an allowed level covers it', async t => {
  const h = await office(t, { config: { levels: { claude: { routine: { model: 'haiku', effort: 'low' } } } } });
  assert.deepEqual((await h.run({ model: 'haiku', effort: 'low' })).args, ['--model', 'haiku', '--effort', 'low']);
  assert.equal(h.liveWorkers.get('worker-demo').levelReason, 'override');
  assert.deepEqual((await h.run({ command: 'claude --model=haiku --effort low' }, 'demo-2')).args,
    ['--model', 'haiku', '--effort', 'low']);
});

test('an override no allowed level covers is asked about, in a field or in "command"', async t => {
  const h = await office(t);
  await h.run({ model: 'fable' });
  await h.run({ command: 'claude --model fable' }, 'demo-2');
  await h.run({ command: 'claude --settings x.json' }, 'demo-3');
  assert.equal(h.spawns.length, 0);
  for (const id of ['demo', 'demo-2']) assert.match(h.asked(id), /`fable`[\s\S]*doesn't list this model/);
  assert.match(h.asked('demo-3'), /can choose a model without naming it/);
});

test('a level that is not one of the three is rejected with the ones that are', async t => {
  const h = await office(t);
  await h.run({ level: 'extreme' });
  assert.equal(h.spawns.length, 0);
  assert.match(h.notice().body, /"level" must be "routine", "normal" or "hard"/);
});

test('A12: a clone with a model keeps it, whatever the request asks', async t => {
  const cards = { agents: [{ id: 'ada', command: 'claude --model sonnet', provider: 'claude' }] };
  const h = await office(t, { cards });
  await h.hive.ensureAgent({ id: 'ada', name: 'Ada', provider: 'claude', cwd: h.home });
  assert.deepEqual((await h.run({ cloneOf: 'ada', level: 'routine' })).args, ['--model', 'sonnet']);
  assert.equal(h.liveWorkers.get('worker-demo').levelReason, 'pinned');
  assert.equal(h.liveWorkers.get('worker-demo').level, 'routine');
  assert.deepEqual((await h.run({ cloneOf: 'ada', model: 'fable' }, 'demo-2')).args, ['--model', 'sonnet']);
  // A request that names its engine is not pinned by the clone.
  assert.deepEqual((await h.run({ cloneOf: 'ada', provider: 'claude', level: 'routine' }, 'demo-3')).args, ['--model', 'haiku']);
});

test('a clone whose card names its model in the field alone is pinned too', async t => {
  const h = await office(t, { cards: { agents: [{ id: 'ada', model: 'sonnet', provider: 'claude' }] } });
  await h.hive.ensureAgent({ id: 'ada', name: 'Ada', provider: 'claude', cwd: h.home });
  assert.deepEqual((await h.run({ cloneOf: 'ada', level: 'routine' })).args, ['--model', 'sonnet']);
});

test('a model in the default command is a pin, until the request brings its own command', async t => {
  const h = await office(t, { config: { defaultCommand: 'claude --model sonnet' } });
  assert.deepEqual((await h.run({ level: 'routine' })).args, ['--model', 'sonnet']);
  assert.equal(h.liveWorkers.get('worker-demo').levelReason, 'pinned');
  assert.deepEqual((await h.run({ level: 'routine', command: 'claude' }, 'demo-2')).args, ['--model', 'haiku']);
});

test('a damaged "levels" in the config reads as the defaults', async t => {
  for (const levels of ['nonsense', [], { allowed: 'everything', claude: 7 }, { claude: { routine: { model: '--dangerous' } } }]) {
    const h = await office(t, { config: { levels } });
    await h.run({ level: 'routine' });
    assert.equal(h.spawns.length, 1, JSON.stringify(levels));
    await h.run({ level: 'hard' }, 'demo-2');
    assert.ok(h.asked('demo-2'), JSON.stringify(levels));
  }
});

test('an engine that has no levels starts as today, and the engines are not asked', async t => {
  const h = await office(t, {
    config: { defaultCommand: 'gemini' },
    catalog: catalog({ read: async () => assert.fail('asked'), effortFlag: async () => assert.fail('asked') })
  });
  const spawn = await h.run({ level: 'hard' });
  assert.deepEqual(spawn.args, []);
  assert.equal(spawn.engineModel, undefined);
  const rec = h.liveWorkers.get('worker-demo');
  assert.equal(rec.levelReason, 'no-levels');
  assert.equal(rec.level, undefined);
});

test('a catalog that is not ready in time gives way to the app\'s own list', async t => {
  const never = () => new Promise(() => {});
  const gate = await resolveTempLevel({
    request: { level: 'routine' }, engine: {}, cloneCard: null, config: { defaultCommand: 'claude', autoMode: false },
    forRole: () => undefined, catalog: catalog({ read: never, effortFlag: never }), waitMs: 5
  });
  assert.equal(gate.ok, true);
  assert.deepEqual(gate.launch.args, ['--model', 'haiku']);
  assert.equal(CATALOG_WAIT_MS, 2000);
});

test('a catalog that fails altogether still starts the temp', async t => {
  const fails = async () => { throw new Error('no'); };
  const h = await office(t, { catalog: catalog({ read: fails, effortFlag: fails, appList: fails }) });
  assert.deepEqual((await h.run({ level: 'routine' })).args, ['--model', 'haiku']);
});

// ─── A request with no level starts as it did ────────────────────────────────

// The arguments are what the code before levels passed (commit 500a3fa).
const TODAY = [
  ['a plain request', {}, {}, []],
  ['subAgentDefaultModel set', {}, { subAgentDefaultModel: 'sonnet' }, ['--model', 'sonnet']],
  ['a model field', { model: 'opus' }, {}, ['--model', 'opus']],
  ['a model in the command', { command: 'claude --model opus' }, {}, ['--model', 'opus']],
  ['a model for the command', { command: 'claude', model: 'opus' }, { autoMode: true }, ['--permission-mode', 'bypassPermissions', '--model', 'opus']],
  ['a pinned default command', {}, { defaultCommand: 'claude --model fable --verbose' }, ['--model', 'fable', '--verbose']],
  ['a pinned default command with an effort', {}, { defaultCommand: 'claude --model sonnet --effort high' }, ['--model', 'sonnet', '--effort', 'high']],
  ['a pinned default command and subAgentDefaultModel', {}, { defaultCommand: 'claude --model=fable --verbose', subAgentDefaultModel: 'fable' }, ['--model=fable', '--verbose']],
  ['Codex', {}, { defaultCommand: 'codex' }, []],
  ['Codex by provider', { provider: 'codex' }, { subAgentDefaultModel: 'sonnet' }, []],
  ['Codex, pinned', {}, { defaultCommand: 'codex -m gpt-x -c model_reasoning_effort=high' }, ['-m', 'gpt-x', '-c', 'model_reasoning_effort=high']],
  ['a clone', { cloneOf: 'ada' }, {}, ['--verbose']],
  ['a clone of a pinned agent', { cloneOf: 'pia' }, {}, ['--model', 'sonnet']],
  ['auto mode', {}, { autoMode: true }, ['--permission-mode', 'bypassPermissions']],
  ['auto mode, Codex', {}, { autoMode: true, defaultCommand: 'codex' }, ['-a', 'never', '-s', 'workspace-write']]
];
const CARDS = { agents: [{ id: 'ada', command: 'claude --verbose', provider: 'claude' }, { id: 'pia', command: 'claude --model sonnet', provider: 'claude' }] };

test('a request with no level gets the arguments it got before levels', async t => {
  for (const [name, request, over, args] of TODAY) {
    const config = { defaultCommand: 'claude', autoMode: false, defaultModel: 'opus', ...over };
    const h = await office(t, { config, cards: CARDS });
    for (const id of ['ada', 'pia']) await h.hive.ensureAgent({ id, name: id, provider: 'claude', cwd: h.home });
    const spawn = await h.run(request);
    assert.ok(spawn, `${name}: started`);
    assert.deepEqual(spawn.args, args, name);
    assert.equal(spawn.engineModel, undefined, name);
  }
});

test('a saved "normal" row is what a request with no level gets', async t => {
  const h = await office(t, { config: { levels: { claude: { normal: { model: 'sonnet', effort: 'low' } } }, subAgentDefaultModel: 'opus' } });
  assert.deepEqual((await h.run()).args, ['--model', 'sonnet', '--effort', 'low']);
});

test('a row saved as the engine\'s own adds no model, and says so to the spawn', async t => {
  const h = await office(t, { config: { levels: { claude: { normal: {} } }, subAgentDefaultModel: 'opus' } });
  const spawn = await h.run();
  assert.deepEqual(spawn.args, []);
  assert.equal(spawn.engineModel, true);
});

test('the model a temp with no level gets is the one the spawn path adds', () => {
  const forRole = () => 'role';
  assert.equal(tempNormalModel('claude', { subAgentDefaultModel: ' sonnet ', defaultModel: 'opus' }, forRole), 'sonnet');
  for (const defaultModel of ['opus', undefined]) {
    assert.equal(tempNormalModel('claude', { defaultModel }, forRole), floorModel({}, defaultModel, forRole));
  }
  assert.equal(tempNormalModel('codex', { subAgentDefaultModel: 'sonnet', defaultModel: 'opus' }, forRole), undefined);
  const spawnPath = fs.readFileSync(path.join(__dirname, '../src/core/spawnAgent.ts'), 'utf8');
  assert.match(spawnPath, /floorModel\(hive, cfg\.defaultModel,/);
});

test('an engine nobody has asked leaves a level\'s model as it is', async t => {
  const h = await office(t, { catalog: noCatalog });
  assert.deepEqual((await h.run({ level: 'routine' })).args, ['--model', 'haiku']);
});

// ─── A "provider" that contradicts the line ──────────────────────────────────

test('a "provider" cannot turn levels off for a line that runs claude or codex itself', async t => {
  const h = await office(t);
  await h.run({ provider: 'gemini', command: 'claude --model fable' });
  await h.run({ provider: 'custom', command: 'claude --model fable' }, 'demo-2');
  // Codex's config key, which Claude's parser would read as --continue.
  await h.run({ provider: 'claude', command: 'codex -c model=fable' }, 'demo-4');
  assert.equal(h.spawns.length, 0);
  for (const id of ['demo', 'demo-2', 'demo-4']) assert.ok(h.asked(id), id);
});

test('such a line starts as the engine it runs, with that engine\'s flags', async t => {
  const h = await office(t, { config: { autoMode: true } });
  const spawn = await h.run({ provider: 'claude', command: 'codex', level: 'routine' });
  assert.equal(spawn.provider, 'codex');
  assert.deepEqual(spawn.args, ['-c', 'model_reasoning_effort=low', '-a', 'never', '-s', 'workspace-write']);
});

test('a "provider" still says what the person\'s own wrapper runs', async t => {
  const h = await office(t, { config: { defaultCommand: 'my-claude' } });
  for (const [id, request] of [['demo', { provider: 'claude' }], ['demo-2', { provider: 'claude', command: 'my-claude' }]]) {
    const spawn = await h.run({ ...request, level: 'routine' }, id);
    assert.equal(spawn.provider, 'claude');
    assert.deepEqual(spawn.args, ['--model', 'haiku']);
  }
});

// ─── Lists that are not read in time ─────────────────────────────────────────

test('a slow catalog leaves an effort already on a line as it was written', async t => {
  const never = () => new Promise(() => {});
  const slow = catalog({
    read: never, effortFlag: never,
    // The app's own list names models and no efforts.
    appList: async (engine) => ({ engine, source: 'app', models: [model('sonnet', []), model('gpt-x', [])], readAt: 0 })
  });
  for (const [command, args] of [
    ['claude --model sonnet --effort high', ['--model', 'sonnet', '--effort', 'high']],
    ['codex -m gpt-x -c model_reasoning_effort=high', ['-m', 'gpt-x', '-c', 'model_reasoning_effort=high']]
  ]) {
    const h = await office(t, { config: { defaultCommand: command }, catalog: slow });
    assert.deepEqual((await h.run()).args, args, command);
    assert.deepEqual(h.liveWorkers.get('worker-demo').levelNotes, [], command);
  }
});

test('a pinned effort still comes off where the help was read and lacks --effort', async t => {
  const h = await office(t, { config: { defaultCommand: 'claude --model sonnet --effort high' }, catalog: catalog({ effortFlag: async () => false }) });
  assert.deepEqual((await h.run()).args, ['--model', 'sonnet']);
});

test('a subAgentDefaultModel that is not text is ignored', async t => {
  for (const subAgentDefaultModel of [7, {}, ['x'], true]) {
    const h = await office(t, { config: { subAgentDefaultModel, defaultModel: 'opus' } });
    await h.run({ level: 'routine' });
    assert.deepEqual(h.spawns.at(-1)?.args, ['--model', 'haiku'], JSON.stringify(subAgentDefaultModel));
    assert.deepEqual((await h.run({}, 'demo-2')).args, [], JSON.stringify(subAgentDefaultModel));
  }
});
