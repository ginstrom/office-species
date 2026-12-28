'use strict';

/** The rules for which model and effort a temp gets (src/shared/levels.ts). */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const levels = loadTs('src/shared/levels.ts');
const { tokenizeCommand } = loadTs('src/shared/commandLine.ts');
const { normalizeLevels, choiceFor, resolveLevel } = levels;

test('normalizeLevels survives a damaged or hand-edited file', () => {
  for (const bad of [undefined, null, 7, 'x', [], {}, { allowed: 'max' }]) {
    assert.deepEqual(normalizeLevels(bad), { allowed: 'normal' }, JSON.stringify(bad));
  }
  assert.deepEqual(normalizeLevels({
    allowed: 'hard',
    extra: 1,
    gemini: { hard: { model: 'x' } },
    claude: {
      routine: { model: '  haiku  ', effort: ' low ', temperature: 1 },
      normal: {},
      hard: { model: '--dangerously-skip-permissions', effort: '-x' },
      huge: { model: 'x' }
    },
    codex: { routine: 'haiku', normal: null, hard: { model: 7, effort: 'x'.repeat(500) } }
  }), {
    allowed: 'hard',
    claude: { routine: { model: 'haiku', effort: 'low' }, normal: {}, hard: {} },
    codex: { hard: { effort: 'x'.repeat(200) } }
  });
  assert.deepEqual(normalizeLevels({ allowed: 'routine', claude: [], codex: 'x' }), { allowed: 'routine' });
});

test('choiceFor: a missing row takes the default, a saved row replaces it', () => {
  const none = { allowed: 'normal' };
  const table = [
    ['claude', 'routine', { model: 'haiku' }],
    ['claude', 'normal', { model: 'opus-today' }],
    ['claude', 'hard', { model: 'opus', effort: 'xhigh' }],
    ['codex', 'routine', { effort: 'low' }],
    ['codex', 'normal', { model: 'opus-today' }],
    ['codex', 'hard', { effort: 'xhigh' }]
  ];
  for (const [engine, level, want] of table) {
    assert.deepEqual(choiceFor(engine, level, none, 'opus-today'), want, `${engine} ${level}`);
    const empty = { allowed: 'normal', [engine]: { [level]: {} } };
    assert.deepEqual(choiceFor(engine, level, empty, 'opus-today'), {}, `${engine} ${level} empty row`);
    const set = { allowed: 'normal', [engine]: { [level]: { model: 'mine' } } };
    assert.deepEqual(choiceFor(engine, level, set, 'opus-today'), { model: 'mine' }, `${engine} ${level} saved row`);
  }
  assert.deepEqual(choiceFor('claude', 'normal', none), {});
});

test('readModelLine: every way a command line can choose a model or effort', () => {
  const table = [
    ['claude', 'claude', {}],
    ['claude', 'claude --model fable', { model: 'fable' }],
    ['claude', 'claude --model=fable', { model: 'fable' }],
    ['claude', 'claude --model="fable"', { model: 'fable' }],
    ['claude', 'claude -m fable', { model: 'fable' }],
    ['claude', 'claude -mfable', { model: 'fable' }],
    ['claude', 'claude --effort max', { effort: 'max' }],
    ['claude', 'claude --effort=max', { effort: 'max' }],
    ['codex', 'codex -c model=fable', { model: 'fable' }],
    ['codex', 'codex -c model="fable"', { model: 'fable' }],
    ['codex', 'codex -c "model = \'fable\'"', { model: 'fable' }],
    ['codex', 'codex -cmodel=fable', { model: 'fable' }],
    ['codex', 'codex --config model=fable', { model: 'fable' }],
    ['codex', 'codex --config=model=fable', { model: 'fable' }],
    ['codex', 'codex -c model_reasoning_effort="xhigh"', { effort: 'xhigh' }],
    ['codex', 'codex --config=model_reasoning_effort=xhigh', { effort: 'xhigh' }],
    // The last one wins.
    ['claude', 'claude --model sonnet --model=fable --effort low --effort max', { model: 'fable', effort: 'max' }],
    ['codex', 'codex -m a -c model=b --effort low -c model_reasoning_effort=high', { model: 'b', effort: 'high' }],
    // Not choices.
    ['claude', 'claude --model', {}],
    ['claude', 'claude --model --verbose', {}],
    ['claude', 'claude -- --model fable', {}],
    ['claude', 'claude -c --mcp-config x.json -p hi', {}],
    ['codex', 'codex -c sandbox_mode=read-only', {}],
    // Flags that can choose a model without naming it.
    ['claude', 'claude --settings s.json', { opaque: true }],
    ['claude', 'claude --settings={}', { opaque: true }],
    ['claude', 'claude --agent reviewer', { opaque: true }],
    ['claude', 'claude --agents {}', { opaque: true }],
    ['claude', 'claude --fallback-model fable', { opaque: true }],
    ['claude', 'claude --profile big', { opaque: true }],
    ['codex', 'codex --profile=big', { opaque: true }],
    ['codex', 'codex -p big', { opaque: true }],
    ['codex', 'codex -pbig', { opaque: true }],
    ['codex', 'codex -c profile=big', { opaque: true }],
    ['codex', 'codex -c model_provider=other', { opaque: true }],
    ['codex', 'codex --config=profiles.x.model=fable', { opaque: true }],
    ['codex', 'codex --oss', { opaque: true }],
    ['codex', 'codex --local-provider ollama', { opaque: true }]
  ];
  for (const [engine, command, want] of table) {
    assert.deepEqual(levels.readModelLine(tokenizeCommand(command), engine), want, `${engine}: ${command}`);
  }
});

const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];
const model = (id, over = {}) => ({ id, label: id, efforts: ALL, ...over });
const catalog = (engine, models, source = 'engine') => ({ engine, source, models, readAt: 1 });
const CLAUDE = catalog('claude', [
  model('default', { resolved: 'claude-opus-5-6[1m]', isDefault: true, defaultEffort: 'high' }),
  model('opus', { resolved: 'claude-opus-5-6', defaultEffort: 'high' }),
  model('sonnet', { resolved: 'claude-sonnet-5-6', defaultEffort: 'high' }),
  model('haiku', { resolved: 'claude-haiku-5-5', efforts: [] }),
  model('fable', { resolved: 'claude-fable-5-1' })
]);
const CODEX = catalog('codex', [
  model('gpt-main', { isDefault: true, defaultEffort: 'medium' }),
  model('gpt-small', { efforts: ['low', 'medium'], defaultEffort: 'medium' })
]);

/** A request with nothing in it, on an engine that answers. */
function input(over = {}) {
  const engine = over.engine ?? 'claude';
  return {
    engine,
    request: {},
    line: {},
    config: { allowed: 'normal' },
    normalModel: engine === 'claude' ? 'opus' : undefined,
    catalog: engine === 'codex' ? CODEX : CLAUDE,
    effortFlag: true,
    ...over
  };
}

/** Only the parts a row names, with `notes` defaulting to none. */
function check(over, want, name) {
  const got = resolveLevel(input(over));
  const full = { notes: [], model: undefined, effort: undefined, ...want };
  const picked = Object.fromEntries(Object.keys(full).map((k) => [k, got[k]]));
  assert.deepEqual(picked, full, name ?? JSON.stringify(over));
}

test('each level on each engine gives its flags and reason', () => {
  const at = (engine, level, want) =>
    check({ engine, request: { level } }, { reason: 'level', level, climbs: true, ...want }, `${engine} ${level}`);
  at('claude', 'routine', { verdict: 'start', model: 'haiku' });
  at('claude', 'normal', { verdict: 'start', model: 'opus' });
  at('claude', 'hard', { verdict: 'ask', model: 'opus', effort: 'xhigh' });
  at('codex', 'routine', { verdict: 'start', effort: 'low' });
  at('codex', 'normal', { verdict: 'start' });
  at('codex', 'hard', { verdict: 'ask', effort: 'xhigh' });
});

test('allowed decides which levels start without a question', () => {
  const rows = { routine: ['start', 'ask', 'ask'], normal: ['start', 'start', 'ask'], hard: ['start', 'start', 'start'] };
  for (const [allowed, verdicts] of Object.entries(rows)) {
    ['routine', 'normal', 'hard'].forEach((level, i) => {
      const got = resolveLevel(input({ request: { level }, config: { allowed } }));
      assert.equal(got.verdict, verdicts[i], `${level} when ${allowed} is allowed`);
    });
  }
  check({ config: { allowed: 'routine' } }, { verdict: 'ask', reason: 'default', level: 'normal', model: 'opus', climbs: true });
});

test('no level asked and no saved levels: what a temp gets today', () => {
  const want = { verdict: 'start', reason: 'default', level: 'normal', model: 'opus', climbs: true };
  check({ config: normalizeLevels(undefined) }, want);
  check({ config: normalizeLevels(undefined), catalog: null }, want);
  check({ request: { level: 'huge' } }, want);
});

test('an engine other than Claude Code and Codex has no levels', () => {
  check({ engine: 'gemini', request: { level: 'hard', model: 'x' }, line: { opaque: true } },
    { verdict: 'start', reason: 'no-levels', climbs: false });
});

test('an effort the model does not list becomes the nearest lower one', () => {
  const row = (engine, choice, catalogNow) =>
    ({ engine, request: { level: 'routine' }, config: { allowed: 'normal', [engine]: { routine: choice } }, ...(catalogNow ? { catalog: catalogNow } : {}) });
  const base = { verdict: 'start', reason: 'level', level: 'routine', climbs: true };
  check(row('codex', { model: 'gpt-small', effort: 'max' }), { ...base, model: 'gpt-small', effort: 'medium', notes: ['effort-lowered'] });
  // The engine's own model is the one the catalog marks as default.
  check(row('codex', { effort: 'ultra' }), { ...base, effort: 'max', notes: ['effort-lowered'] });
  // Nothing lower, none at all, or an effort with no place in the order: the engine's own.
  check(row('codex', { model: 'gpt-main', effort: 'turbo' }), { ...base, model: 'gpt-main', notes: ['effort-lowered'] });
  check(row('claude', { model: 'haiku', effort: 'medium' }), { ...base, model: 'haiku', notes: ['effort-lowered'] });
  // Nothing is known about an unlisted model or without a catalog.
  check(row('claude', { model: 'haiku', effort: 'medium' }, catalog('claude', [])), { ...base, model: 'haiku', effort: 'medium' });
});

test('with no --effort flag the effort is left out', () => {
  check({ request: { level: 'hard' }, config: { allowed: 'hard' }, effortFlag: false },
    { verdict: 'start', reason: 'level', level: 'hard', model: 'opus', notes: ['no-effort-flag'], climbs: true });
  check({ request: { level: 'routine' }, effortFlag: false },
    { verdict: 'start', reason: 'level', level: 'routine', model: 'haiku', climbs: true });
});

test('a level model the engine no longer lists is a request for normal', () => {
  const gone = { allowed: 'normal', claude: { hard: { model: 'opus-old', effort: 'xhigh' }, routine: { model: 'haiku-old' } } };
  const base = { reason: 'level', level: 'normal', model: 'opus', notes: ['level-model-gone'], climbs: true };
  check({ request: { level: 'hard' }, config: gone }, { verdict: 'start', ...base });
  check({ request: { level: 'routine' }, config: gone }, { verdict: 'start', ...base });
  check({ request: { level: 'routine' }, config: { ...gone, allowed: 'routine' } }, { verdict: 'ask', ...base });
  // A saved normal row that has gone falls back to what temps get today.
  check({ config: { allowed: 'normal', claude: { normal: { model: 'opus-old', effort: 'low' } } } },
    { verdict: 'start', ...base, reason: 'default' });
  // Only the engine's own list can say a model is gone.
  for (const list of [null, catalog('claude', []), catalog('claude', CLAUDE.models, 'app')]) {
    const got = resolveLevel(input({ request: { level: 'routine' }, config: gone, catalog: list }));
    assert.equal(got.model, 'haiku-old');
    assert.deepEqual(got.notes, []);
  }
});

test('an override starts when it matches an allowed level, and is asked about otherwise', () => {
  const base = { reason: 'override', climbs: false };
  const start = { verdict: 'start', ...base };
  const ask = { verdict: 'ask', ...base };
  // The same model as normal (opus), by alias, full ID and suffix.
  check({ request: { model: 'opus' } }, { ...start, model: 'opus' });
  check({ request: { model: 'claude-opus-5-6' } }, { ...start, model: 'claude-opus-5-6' });
  check({ line: { model: 'opus[1m]' } }, { ...start, model: 'opus[1m]' });
  check({ line: { model: 'default' } }, { ...start, model: 'default' });
  // Without a catalog only the text is compared.
  check({ request: { model: 'opus[1m]' }, catalog: null }, { ...start, model: 'opus[1m]' });
  check({ request: { model: 'claude-opus-5-6' }, catalog: null }, { ...ask, model: 'claude-opus-5-6' });
  // Another model, and one the engine doesn't list.
  check({ request: { model: 'fable' } }, { ...ask, model: 'fable' });
  check({ line: { model: 'claude-next' } }, { ...ask, model: 'claude-next', notes: ['unlisted'] });
  check({ normalModel: 'mine', request: { model: 'mine' } }, { ...ask, model: 'mine', notes: ['unlisted'] });
  // Effort: at the level's or lower. The command line beats the field.
  check({ request: { model: 'opus', effort: 'medium' } }, { ...start, model: 'opus', effort: 'medium' });
  check({ request: { model: 'opus', effort: 'max' } }, { ...ask, model: 'opus', effort: 'max' });
  check({ request: { model: 'fable', effort: 'max' }, line: { model: 'opus', effort: 'low' } }, { ...start, model: 'opus', effort: 'low' });
  check({ request: { model: 'opus', effort: 'turbo' } }, { ...ask, model: 'opus', effort: undefined, notes: ['effort-lowered'] });
  // No effort: the model's own default is compared with the level's effort.
  const low = { allowed: 'normal', claude: { normal: { model: 'opus', effort: 'low' } } };
  check({ config: low, request: { model: 'opus' } }, { ...ask, model: 'opus' });
  check({ config: low, request: { model: 'opus' }, catalog: null }, { ...ask, model: 'opus' });
  // hard allowed: the pair in its row starts.
  check({ config: { allowed: 'hard' }, request: { model: 'opus', effort: 'xhigh' } }, { ...start, model: 'opus', effort: 'xhigh' });
  check({ config: { allowed: 'hard' }, request: { model: 'haiku' } }, { ...start, model: 'haiku' });
});

test('an override of the effort alone takes the model of the asked level', () => {
  const base = { reason: 'override', climbs: false };
  check({ request: { effort: 'medium' } }, { ...base, verdict: 'start', model: 'opus', effort: 'medium' });
  check({ request: { effort: 'max' } }, { ...base, verdict: 'ask', model: 'opus', effort: 'max' });
  check({ request: { level: 'hard', effort: 'low' } }, { ...base, verdict: 'start', level: 'hard', model: 'opus', effort: 'low' });
  const fable = { allowed: 'normal', claude: { hard: { model: 'fable' } } };
  check({ config: fable, request: { level: 'hard', effort: 'low' } }, { ...base, verdict: 'ask', level: 'hard', model: 'fable', effort: 'low' });
  check({ engine: 'codex', request: { effort: 'low' } }, { ...base, verdict: 'start', effort: 'low' });
  // What effort the engine's own model runs at by itself isn't known.
  check({ engine: 'codex', request: { effort: 'high' } }, { ...base, verdict: 'ask', effort: 'high' });
});

test('a level with a model or effort is still an override and keeps the level', () => {
  check({ request: { level: 'routine', model: 'fable' } },
    { verdict: 'ask', reason: 'override', level: 'routine', model: 'fable', climbs: false });
});

test('an opaque command line is always asked about', () => {
  check({ line: { opaque: true } }, { verdict: 'ask', reason: 'override', climbs: false });
  check({ config: { allowed: 'hard' }, line: { opaque: true, model: 'opus' } },
    { verdict: 'ask', reason: 'override', model: 'opus', climbs: false });
  check({ line: { opaque: true }, pinned: { model: 'sonnet', from: 'clone' } },
    { verdict: 'ask', reason: 'pinned', model: 'sonnet', climbs: false });
});

test('a pinned model is used, with or without a level, and never climbs', () => {
  for (const from of ['clone', 'default-command']) {
    for (const request of [{}, { level: 'hard' }, { level: 'routine', model: 'fable', effort: 'max' }]) {
      check({ request, pinned: { model: 'fable', from } },
        { verdict: 'start', reason: 'pinned', model: 'fable', level: request.level, climbs: false });
    }
  }
  check({ pinned: { model: 'haiku', effort: 'high', from: 'default-command' } },
    { verdict: 'start', reason: 'pinned', model: 'haiku', notes: ['effort-lowered'], climbs: false });
});

test('nextAttempt climbs one level at a time and stops at hard', () => {
  const next = (used, over = {}) =>
    levels.nextAttempt({ engine: 'claude', used, config: { allowed: 'normal' }, normalModel: 'opus', ...over });
  assert.equal(next(['routine']), 'normal');
  assert.equal(next(['routine', 'normal']), 'hard');
  assert.equal(next(['routine', 'normal', 'hard']), null);
  assert.equal(next(['normal']), 'hard');
  assert.equal(next(['hard']), null);
  assert.equal(next([]), null);
  assert.equal(next(['routine'], { engine: 'codex', normalModel: undefined }), 'normal');
});

test('nextAttempt skips a level that would repeat the last attempt', () => {
  const next = (used, claude, normalModel = 'opus') =>
    levels.nextAttempt({ engine: 'claude', used, config: { allowed: 'normal', claude }, normalModel });
  assert.equal(next(['routine'], { normal: { model: 'haiku' } }), 'hard');
  assert.equal(next(['normal'], { hard: { model: 'opus' } }), null);
  assert.equal(next(['routine'], { normal: { model: 'haiku' }, hard: { model: 'haiku[1m]' } }), null);
  // Every row set to the engine's default: no climb, as before levels.
  assert.equal(next(['routine'], { routine: {}, normal: {}, hard: {} }), null);
});

test('a Claude option can swallow the next model flag or `--`, so that line is asked about', () => {
  const read = (command) => levels.readModelLine(tokenizeCommand(command), 'claude');
  for (const command of [
    'claude --model fable --append-system-prompt --model=opus',
    'claude --append-system-prompt -- --model fable',
    'claude --system-prompt --model opus',
    'claude -n --effort=low',
    'claude --some-new-flag -mopus',
    'claude -cn -- --model fable'
  ]) {
    assert.equal(read(command).opaque, true, command);
    assert.equal(resolveLevel(input({ line: read(command) })).verdict, 'ask', command);
  }
  // Flags that take no value, and values that are attached or separate, swallow nothing.
  for (const command of [
    'claude --dangerously-skip-permissions --model opus',
    'claude --verbose --effort low -- hi',
    'claude -c --model=opus',
    'claude --permission-mode auto --model opus',
    'claude --append-system-prompt=x --model opus',
    'claude --verbose -- --model fable'
  ]) {
    assert.equal(read(command).opaque, undefined, command);
  }
});

test('an override does not match a fallback to a level above the allowed one', () => {
  const config = { allowed: 'routine', claude: { routine: { model: 'haiku-old' } } };
  for (const request of [{ level: 'normal' }, { level: 'routine' }, { model: 'opus' }, { effort: 'low' }]) {
    assert.equal(resolveLevel(input({ config, request })).verdict, 'ask', JSON.stringify(request));
  }
});

test('an override whose effort is dropped is compared again without it', () => {
  const low = { allowed: 'normal', claude: { normal: { model: 'opus', effort: 'low' } } };
  check({ config: low, request: { model: 'opus', effort: 'low' }, effortFlag: false },
    { verdict: 'ask', reason: 'override', model: 'opus', notes: ['no-effort-flag'], climbs: false });
  // The model lists nothing lower, so it would run at its own, higher, default.
  const high = catalog('claude', [model('opus', { efforts: ['high', 'xhigh'], defaultEffort: 'high' })]);
  check({ config: low, catalog: high, request: { model: 'opus', effort: 'low' } },
    { verdict: 'ask', reason: 'override', model: 'opus', notes: ['effort-lowered'], climbs: false });
  // Where the model's own effort fits, dropping it changes nothing.
  check({ request: { model: 'opus', effort: 'medium' }, effortFlag: false },
    { verdict: 'start', reason: 'override', model: 'opus', notes: ['no-effort-flag'], climbs: false });
});

test('Codex takes effort as a config key, so a missing --effort flag does not drop it', () => {
  check({ engine: 'codex', request: { level: 'routine' }, effortFlag: false },
    { verdict: 'start', reason: 'level', level: 'routine', effort: 'low', climbs: true });
});
