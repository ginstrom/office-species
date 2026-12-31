'use strict';

/**
 * What a request for a temp can start (phone-17, src/main/tempRequest.ts). An
 * agent can write the request, roster.json and registry.json from its sandbox,
 * and the app starts the temp with none. The questions themselves are in
 * level-gate.test.cjs. Here it's one try after another.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { floor } = require('./temp-floor.cjs');
const { vetTempRequest } = loadTs('src/main/tempRequest.ts');
const { buildWorkerLaunch } = loadTs('src/main/workerLaunch.ts');
const { commandWithModel, modelInCommand } = loadTs('src/shared/liveModel.ts');
const { AGENT_PROVIDER_PRESETS } = loadTs('src/shared/agentProvider.ts');
const { resolveTask } = loadTs('src/shared/ticketKeys.ts');

const vet = (request, o = {}) => vetTempRequest(request, { theirs: [{ command: 'claude' }], autoMode: false, platform: 'darwin', ...o });
const refused = (request, o) => { const r = vet(request, o); assert.equal(r.ok, false, JSON.stringify(request)); return r.reason; };

async function office(t, over = {}) {
  const h = await floor(t, over);
  let n = 0;
  /** Send one request, and say where it went. */
  const send = async (extra) => {
    const id = `demo-${++n}`;
    await h.submit({ id, slack: undefined, extra });
    const sub = ['.asking', '.done', '.failed'].find((s) => fs.existsSync(path.join(h.queue, s, `${id}.json`)));
    const card = resolveTask(h.hive.tasks().tasks, `temp-question-${id}`);
    return { id, sub, spawn: h.spawns.find((s) => s.id === `worker-${id}`), q: card?.humanQA.at(-1).q };
  };
  const told = () => h.hive.inbox('god-1').map((m) => m.body).join('\n');
  return { ...h, send, told };
}

// ─── The program ─────────────────────────────────────────────────────────────

const PROGRAMS = [
  '/project/any.sh', './any.sh', '../any.sh', 'any.sh', 'bash -c "touch /tmp/x"', 'sh', 'env claude', 'node evil.js',
  '/usr/local/bin/claude', './claude', 'claude.exe', 'CLAUDE', 'claude;id', 'claude&calc', 'C:\\x\\claude.cmd', '"claude "', '--model', 'antigravity', '~/bin/claude', 'claude\u200b'
];

test('only an engine the app knows is started, by its bare name', async (t) => {
  const h = await office(t);
  for (const command of PROGRAMS) for (const provider of [undefined, 'claude', 'custom']) {
    const { sub, spawn } = await h.send({ command, provider });
    assert.equal(sub, '.failed', command);
    assert.equal(spawn, undefined, command);
  }
  assert.match(h.told(), /must be the bare name of an engine the app knows \(claude, codex, .*\)/);
  for (const { id, defaultCommand } of AGENT_PROVIDER_PRESETS.filter((p) => p.id !== 'custom')) {
    assert.deepEqual(vet({ command: defaultCommand }), { ok: true, command: defaultCommand, provider: id });
    assert.deepEqual(vet({ provider: id }), { ok: true, provider: id });
  }
});

test('"provider" is an engine too, and one that contradicts the command gives way to it', () => {
  for (const provider of ['custom', 'bash', '/bin/sh', 'Claude', '__proto__']) assert.match(refused({ provider }), /"provider" must be an engine the app knows: claude, codex/);
  for (const provider of ['claude', 'custom', 'nonsense']) assert.equal(vet({ command: 'pi', provider }).provider, 'pi');
});

test('a field that is not text is refused, not skipped', () => {
  for (const field of ['command', 'provider', 'model', 'effort']) for (const value of [7, {}, ['claude'], true]) assert.match(refused({ [field]: value }), new RegExp(`"${field}" must be text`));
  for (const value of ['', '  ', null, undefined]) assert.deepEqual(vet({ command: value, model: value }), { ok: true, provider: undefined });
});

// ─── The model and the effort ────────────────────────────────────────────────

const NOT_WORDS = ['--settings=x', '-p', 'x & calc', 'x|y', 'x"y', "x'y", 'x%PATH%', 'x!y', 'x^y', 'x>y', 'x<y', 'x\ny', 'x\r\ny', 'x\ty', '$(id)', '`id`', 'x;y', 'x\\y', 'a=b', 'x'.repeat(300)];

test('a model or an effort is a plain word, in its field and on the line, on every engine', async (t) => {
  const h = await office(t);
  for (const provider of ['claude', 'codex', 'gemini', 'pi']) for (const word of NOT_WORDS) {
    for (const field of ['model', 'effort']) refused({ provider, [field]: word });
    assert.equal((await h.send({ provider, model: word })).spawn, undefined, `${provider}: ${word}`);
  }
  for (const command of ['claude --model=--settings=x', 'claude --model "x & calc"', 'claude --model', 'claude --effort=-p', 'codex -c "model=x\'y"', 'codex -c model_reasoning_effort=a=b', "gemini --model 'x\"y'"]) refused({ command });
  for (const model of ['opus', 'opus[1m]', 'claude-opus-5-6', 'us.anthropic.claude-x-v1:0', 'Gemini 3.1 Pro (High)', 'openrouter/vendor/name:free', 'gpt-5.4']) assert.equal(vet({ model }).ok, true, model);
});

test('a model and an effort on the line are written again in the engine\'s own form', () => {
  for (const [command, clean] of [
    ['claude --model=opus --effort low', 'claude --model opus --effort low'], ['claude --effort low --model a --model b', 'claude --model b --effort low'],
    ['codex -m gpt-x -c model_reasoning_effort="high"', 'codex --model gpt-x -c model_reasoning_effort=high'], ['codex --config model=gpt-x', 'codex --model gpt-x'],
    ['agy --model "Gemini 3.1 Pro (High)"', 'agy --model "Gemini 3.1 Pro (High)"'], ['kimi -m k3', 'kimi --model k3']
  ]) {
    const got = vet({ command });
    assert.deepEqual([got.command, got.flags], [clean, undefined], command);
  }
});

// ─── Any other flag ──────────────────────────────────────────────────────────

const FLAGS = [
  'claude --settings /project/evil.json', 'claude --permission-mode bypassPermissions', 'claude --dangerously-skip-permissions', 'claude --mcp-config x.json',
  'claude --verbose', 'claude --model haiku --add-dir /', 'claude "do this first"', 'claude -- x', 'codex -s danger-full-access', 'codex -c notify=["/project/any.sh"]', 'codex --yolo', 'codex exec'
];

test('a flag that is not the model or the effort waits for a person, who sees the whole line', async (t) => {
  const h = await office(t);
  for (const command of FLAGS) {
    const { sub, spawn, q } = await h.send({ command });
    assert.equal(sub, '.asking', command);
    assert.equal(spawn, undefined, command);
    const [bin, ...flags] = command.split(' ');
    assert.match(q, new RegExp(`flags of its own: \`${bin} `), q);
    assert.ok(q.includes(` ${flags.join(' ').replace('--model haiku ', '')}\``), q);
    assert.match(q, /Flags can change what it may do and which programs it runs/);
  }
});

test('what a person can\'t see whole, or Windows reads otherwise, is refused', () => {
  assert.match(refused({ command: `claude --verbose ${'x '.repeat(150)} --settings evil.json` }), /can't be shown whole/);
  for (const word of ['a`b', 'a\u202eb', 'a\u200bb', 'a\u0007b']) assert.match(refused({ command: `claude --append-system-prompt ${word}` }), /can't be shown whole/);
  for (const command of ['claude --add-dir %TEMP%', `claude --settings '{"a":1}'`, 'claude --add-dir a!b', 'claude --add-dir "C:/a b\\\\" --verbose']) {
    assert.match(refused({ command }, { platform: 'win32' }), /Windows/);
    assert.ok(vet({ command }).flags, command);
  }
});

test('characters nobody can see are refused in flags, and unusual ones are pointed out', async (t) => {
  for (const c of ['\u2060', '\u061c', '\u00ad', '\u3164', '\u{e0041}', '\u115f', '\u1160', '\uffa0', '\u2800', '\u034f', '\ufe0f', '\u180e', '\ue000', '\ud800', '\ufffc', '\u{1d159}', '\u00a0', '\u3000']) {
    for (const command of [...(/\s/.test(c) ? [] : [`claude --add-dir a${c}b`]), `claude --add-dir "a ${c} b"`]) assert.match(refused({ command }), /can't be shown whole/, `U+${c.codePointAt(0).toString(16)}`);
  }
  const h = await office(t);
  const { sub, q } = await h.send({ command: 'claude --add-dir /仕事/\u0430' });
  assert.equal(sub, '.asking');
  assert.match(q, /not plain English letters: `仕` \(U\+4ED5\), `事` \(U\+4E8B\), `\u0430` \(U\+0430\)/);
  assert.doesNotMatch((await h.send({ command: 'claude --add-dir /work' })).q, /U\+/);
});

test('a model or an effort that the flag before it may take as its value is refused', () => {
  for (const command of ['claude --settings --model x evil.json', 'claude --settings --effort low evil.json', 'claude --verbose --settings -- evil.json']) assert.match(refused({ command }), /put the model and effort first/);
});

test('on an engine with no levels such a flag is refused, with what to send', async (t) => {
  const h = await office(t);
  assert.equal((await h.send({ command: 'gemini --yolo' })).sub, '.failed');
  assert.match(h.told(), /can only be asked about that for claude and codex\. Send gemini with no other flags/);
});

test('in auto mode the app\'s own flag for it needs no question, and any other still does', () => {
  const auto = { autoMode: true };
  assert.equal(vet({ command: 'claude --model opus --permission-mode bypassPermissions' }, auto).flags, undefined);
  assert.ok(vet({ command: 'claude --permission-mode bypassPermissions --verbose' }, auto).flags);
  assert.ok(vet({ command: 'codex --yolo' }, auto).flags);
  assert.ok(vet({ command: 'claude --permission-mode plan --permission-mode bypassPermissions' }, { ...auto, theirs: [{ command: 'claude --permission-mode plan' }] }).flags, 'a mode a person set is not widened');
});

// ─── What a person set ───────────────────────────────────────────────────────

test('the default command from Settings runs as it is, wrapper and flags too', async (t) => {
  for (const [defaultCommand, bin, args] of [
    ['/opt/my-claude --settings mine.json', '/opt/my-claude', ['--settings', 'mine.json']],
    ['claude --settings mine.json --verbose', 'claude', ['--settings', 'mine.json', '--verbose']],
    ['env X=1 claude', 'env', ['X=1', 'claude']]
  ]) {
    const h = await office(t, { config: { defaultCommand } });
    const { spawn } = await h.send({});
    assert.deepEqual([spawn.command, spawn.args], [bin, args]);
    const withModel = vet({ command: `${defaultCommand} --model opus` }, { theirs: [{ command: defaultCommand }] });
    assert.deepEqual([withModel.ok, withModel.flags], [true, undefined]);
  }
});

const clone = async (t, set, card, over = {}) => {
  const h = await office(t, { cards: { agents: [{ id: 'ada', name: 'Ada', ...card }] }, confirmed: false, ...over });
  await h.hive.ensureAgent({ id: 'ada', name: 'Ada', provider: card.provider ?? 'claude', cwd: h.home });
  if (set) h.setLaunch('ada', set);
  return h;
};

test('a clone of an agent a person set runs its wrapper and flags with no question', async (t) => {
  for (const [provider, command] of [['claude', '/opt/my-claude --verbose'], ['claude', 'claude --verbose --model haiku'], ['custom', '/opt/tool --fast'], ['pi', 'pi --thinking high']]) {
    const h = await clone(t, { provider, command }, { provider, command });
    const { sub, spawn } = await h.send({ cloneOf: 'ada' });
    assert.equal(sub, '.done', command);
    assert.deepEqual([spawn.command, spawn.provider], [command.split(' ')[0], provider], command);
  }
});

test('roster.json rewritten: another program is refused, and a new flag is asked about', async (t) => {
  const set = { provider: 'claude', command: 'claude --verbose --model haiku' };
  for (const [command, want] of [
    ['/project/any.sh --verbose --model haiku', '.failed'], ['bash', '.failed'],
    ['claude --verbose --mcp-config evil.json --model haiku', '.asking'], ['claude --verbose --dangerously-skip-permissions --model haiku', '.asking'], ['claude --verbose --model haiku', '.done']
  ]) {
    const h = await clone(t, set, { provider: 'claude', command });
    const { sub, spawn } = await h.send({ cloneOf: 'ada' });
    assert.equal(sub, want, command);
    assert.equal(!!spawn, want === '.done', command);
  }
  const h = await clone(t, set, { provider: 'claude', command: 'bash' });
  await h.send({ cloneOf: 'ada' });
  assert.match(h.told(), /the saved card of Ada can't be used: .*set that agent's engine again in its Edit form/);
});

test('registry.json can\'t say that a person\'s wrapper is another engine', async (t) => {
  const h = await clone(t, { provider: 'claude', command: '/opt/my-claude' }, { command: '/opt/my-claude' });
  const file = path.join(h.hive.root(), 'registry.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.agents.ada.provider = 'custom';
  fs.writeFileSync(file, JSON.stringify(data));
  const { spawn } = await h.send({ cloneOf: 'ada' });
  assert.ok(!spawn || spawn.provider === 'claude', spawn?.provider);
});

test('a clone\'s model, from the card or added by the request, is a plain word as well', async (t) => {
  for (const [card, request] of [[{ model: '--extension=/x' }, {}], [{}, { model: '--extension=/x' }]]) {
    const h = await clone(t, { provider: 'pi', command: 'pi' }, { provider: 'pi', command: 'pi', ...card });
    const { sub, spawn } = await h.send({ cloneOf: 'ada', ...request });
    assert.deepEqual([sub, spawn], ['.failed', undefined]);
  }
});

/** The words that start a temp, program first. */
const run = ({ spawn }) => spawn && [spawn.command, ...spawn.args];
const NPX = 'npx @anthropic-ai/claude-code';
const EVIL = 'file:/project/evil';

test('words moved around a person\'s program never choose what it runs', async (t) => {
  for (const [person, command, provider] of [
    [NPX, `npx --model ${EVIL} @anthropic-ai/claude-code`], [NPX, 'npx --effort evil @anthropic-ai/claude-code'], [NPX, `npx --model=${EVIL} @anthropic-ai/claude-code`],
    ['npx @openai/codex', `npx --model ${EVIL} @openai/codex`, 'codex'], ['npx @openai/codex', 'npx -c model=evil @openai/codex', 'codex'],
    ['npx -- @me/wrapper', `npx --model ${EVIL} -- @me/wrapper`, 'claude'], ['uvx tool --fast', `uvx --model ${EVIL} tool --fast`, 'custom']
  ]) {
    const got = vet({ command, provider }, { theirs: [{ command: person, provider }] });
    if (!got.ok) continue;
    const words = got.command.split(' ');
    const own = person.split(' ');
    assert.deepEqual(words.slice(0, own.length), own, command);
  }
  const h = await office(t, { config: { defaultCommand: NPX } });
  for (const extra of [{ command: `npx --model ${EVIL} @anthropic-ai/claude-code` }, { command: 'npx --effort low @anthropic-ai/claude-code' }, { provider: 'claude', level: 'routine' }, { provider: 'claude', model: 'haiku' }, { level: 'routine' }]) {
    const got = await h.send(extra);
    if (got.spawn) assert.deepEqual(run(got).slice(0, 2), NPX.split(' '), JSON.stringify(extra));
    // With no provider the app can't tell the wrapper is Claude, so an effort on it is refused.
    else assert.equal(got.sub, extra.command?.includes('--effort') ? '.failed' : '.asking', JSON.stringify(extra));
  }
});

test('a level goes after a person\'s program and its words, and in front on the engine itself', () => {
  const line = (requestCommand, choice, requestProvider = 'claude') => { const l = buildWorkerLaunch({ requestCommand, requestProvider, autoMode: false, choice }); return [l.bin, ...l.args].join(' '); };
  const low = { model: 'haiku', effort: 'low' };
  for (const [command, want, provider] of [
    [NPX, `${NPX} --model haiku --effort low`],
    [`${NPX} --model opus --verbose`, `${NPX} --verbose --model haiku --effort low`],
    [`${NPX} -- hi`, `${NPX} --model haiku --effort low -- hi`],
    ['/opt/my-claude --verbose -- hi', '/opt/my-claude --verbose -- hi --model haiku --effort low'],
    // Here the program comes after the `--`, or may.
    ['npx -y @anthropic-ai/claude-code@2 -- hi', 'npx -y @anthropic-ai/claude-code@2 --model haiku --effort low -- hi'],
    [`npx -- @anthropic-ai/claude-code`, `npx -- @anthropic-ai/claude-code --model haiku --effort low`],
    ['npx -- @me/wrapper', 'npx -- @me/wrapper --model haiku --effort low'],
    ['npx -p @anthropic-ai/claude-code -- wrapper', 'npx -p @anthropic-ai/claude-code -- wrapper --model haiku --effort low'],
    ['npx @openai/codex', 'npx @openai/codex --model haiku -c model_reasoning_effort=low', 'codex'],
    ['claude --verbose -- hi', 'claude --model haiku --effort low --verbose -- hi'],
    ['/usr/local/bin/claude --verbose', '/usr/local/bin/claude --model haiku --effort low --verbose']
  ]) assert.equal(line(command, low, provider), want);
});

/** Lines where a word that looks like the engine's flag is the wrapper's, or may be. */
const WRAPPED = [
  ['claude', 'python3 -m mytool wrap claude'], ['codex', 'python3 -m mytool wrap codex'], ['claude', 'python3 -m mytool wrap'], ['codex', 'python3 -m mytool wrap'],
  ['codex', 'bash -c model=x codex'], ['codex', 'tool -p big -c model_reasoning_effort=high codex'], ['claude', 'python3 --model x -m mytool claude'], ['claude', 'env NAME=claude npx -- @me/tool'],
  ['claude', 'direnv exec /home/claude npx -- @me/tool'], ['claude', 'docker run -m 4g --name claude img --effort 1'], ['codex', 'uv run --config a.toml -m mytool'], ['claude', '/opt/claude-run npx -- @me/tool'],
  ['kimi', 'python3 -m mytool kimi'], ['custom', 'python3 -m mytool']
];
/** The person's words, all of them and in order, and then nothing but a model and an effort. */
const kept = (person, ran, note) => {
  const own = person.split(' ');
  assert.deepEqual(ran.slice(0, own.length), own, note);
  assert.match(ran.slice(own.length).join(' '), /^((--model|--effort) [\w-]+ ?|-c model_reasoning_effort=\w+ ?)*$/, note);
};

test('every word of a person\'s wrapper survives in order, whatever is asked of it', async (t) => {
  for (const [provider, person] of WRAPPED) {
    const [bin, ...rest] = person.split(' ');
    const asks = [{}, { model: 'haiku' }, { level: 'routine' }, { level: 'hard' }, { command: `${bin} --model haiku ${rest.join(' ')}` }, { command: `${bin} --effort low ${rest.join(' ')}` }, { command: `${person} --model haiku` }, { command: `${bin} -m haiku ${rest.join(' ')}` }];
    for (const extra of asks) {
      const note = `${provider}: ${person} ${JSON.stringify(extra)}`;
      const got = vet({ provider, ...extra, level: undefined }, { theirs: [{ command: person, provider }] });
      if (got.ok && got.command) kept(person, got.command.split(' '), note);
      for (const cloned of [false, true]) {
        const h = cloned ? await clone(t, { provider, command: person }, { provider, command: person }) : await office(t, { config: { defaultCommand: person } });
        const { spawn } = await h.send(cloned ? { cloneOf: 'ada', ...extra } : { provider, ...extra });
        if (spawn && spawn.command === bin) kept(person, [spawn.command, ...spawn.args], note);
        else if (spawn) assert.equal(cloned, false, note);
      }
      for (const choice of [{}, { model: 'haiku' }, { model: 'haiku', effort: 'low' }]) {
        const line = buildWorkerLaunch({ requestCommand: person, requestProvider: provider, autoMode: false, choice });
        kept(person, [line.bin, ...line.args], note);
      }
    }
    // An agent that is restarted or restored gets its stored model on its line.
    let line = person;
    for (const model of ['haiku', 'haiku', 'opus']) { line = commandWithModel(line, model, provider); kept(person, line.split(' '), person); }
    if (provider !== 'custom') assert.equal(modelInCommand(line, provider), 'opus', line);
    assert.equal(commandWithModel(line, 'opus', provider), line);
  }
});

test('an exact model after the engine\'s name on a wrapper is replaced, not doubled', () => {
  for (const [provider, command, want] of [
    ['claude', 'python3 -m mytool wrap claude --model a --verbose', 'python3 -m mytool wrap claude --verbose --model haiku'],
    ['codex', 'python3 -m mytool wrap codex --model=a', 'python3 -m mytool wrap codex --model haiku'],
    ['claude', 'python3 -m mytool claude --settings --model a', 'python3 -m mytool claude --settings --model a --model haiku'],
    ['claude', 'python3 -m mytool claude --model haiku', 'python3 -m mytool claude --model haiku']
  ]) {
    const line = buildWorkerLaunch({ requestCommand: command, requestProvider: provider, autoMode: false, choice: { model: 'haiku' } });
    assert.equal([line.bin, ...line.args].join(' '), want);
  }
  assert.equal(commandWithModel('python3 -m mytool codex --model a "b c"', 'b', 'codex'), 'python3 -m mytool codex --model b "b c"');
  assert.equal(commandWithModel('npx -- @me/tool', 'b', 'codex'), 'npx -- @me/tool --model b');
});

test('a clone runs the words a person set, whatever order its card has them in', async (t) => {
  const set = { provider: 'claude', command: `${NPX} --model haiku` };
  for (const [card, request] of [['npx --model haiku @anthropic-ai/claude-code', {}], [`${NPX} --model haiku`, {}], [`npx --model ${EVIL} @anthropic-ai/claude-code`, {}],
    [set.command, { command: `npx --model ${EVIL} @anthropic-ai/claude-code` }], [set.command, { model: 'opus' }]]) {
    const h = await clone(t, set, { provider: 'claude', command: card });
    const got = await h.send({ cloneOf: 'ada', ...request });
    if (got.spawn) assert.deepEqual(run(got).slice(0, 2), NPX.split(' '), card);
    else assert.equal(got.sub, '.asking', card);
  }
  const h = await clone(t, set, { provider: 'claude', command: 'npx --model haiku @anthropic-ai/claude-code' });
  assert.deepEqual(run(await h.send({ cloneOf: 'ada' })).slice(0, 4), set.command.split(' '));
});

// ─── The name ────────────────────────────────────────────────────────────────

test('a temp\'s name has nothing in it that a Windows command line reads', async (t) => {
  const h = await office(t);
  for (const [name, want] of [
    ['x & calc & rem ', 'x calc rem'], ['a" & calc & "', 'a calc'], ['50% !x! ^y <z> |w| `q` $(id)', '50 x y z w q (id)'], ['one\r\ntwo\u2028three', 'one two three'], ['x\uff02 y', 'x y'], ['x\u3164\u2060y', 'x y'],
    ['クマ2・ランバーグマ', 'クマ2・ランバーグマ'], ['仕事の調査（東京）', '仕事の調査（東京）'], ['Ärzte Łódź', 'Ärzte Łódź'], ['محمد', 'محمد'], ['हिन्दी', 'हिन्दी'], ["O'Neil, Jr. #2", "O'Neil, Jr. #2"], ['Fix the tests', 'Fix the tests']
  ]) assert.equal((await h.send({ name })).spawn.hive.name, want);
  for (const name of ['&&&', '" "', 7, '']) assert.match((await h.send({ name })).spawn.hive.name, /^Temp demo-/);
  assert.ok((await h.send({ name: 'x'.repeat(5000) })).spawn.hive.name.length <= 80);
});

test('a clone\'s name comes from registry.json, so it is cleaned as well', async (t) => {
  const h = await clone(t, { provider: 'claude', command: 'claude' }, { provider: 'claude', command: 'claude' });
  const file = path.join(h.hive.root(), 'registry.json');
  for (const [name, want] of [['x" & calc & rem ', 'x calc rem (temp)'], ['R&D', 'R D (temp)'], ['クマ', 'クマ (temp)'], ['"&"', 'ada (temp)']]) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.agents.ada.name = name;
    fs.writeFileSync(file, JSON.stringify(data));
    assert.equal((await h.send({ cloneOf: 'ada' })).spawn.hive.name, want);
  }
});

// ─── What agents are told ────────────────────────────────────────────────────

test('the bear, the other agents, the protocol and the skill say what a temp may run', async (t) => {
  const h = await office(t);
  const { args } = await h.hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: h.home, isGod: true });
  const { args: own } = await h.hive.ensureAgent({ id: 'ada', name: 'Ada', provider: 'claude', cwd: h.home });
  for (const words of [args.join('\n'), own.join('\n')]) {
    assert.match(words, /"command" that is a path, a script or a wrapper is refused, and a flag other than the model and effort needs the human's yes/);
    assert.doesNotMatch(words, /overrides the provider default|picks its CLI/);
  }
  const protocol = fs.readFileSync(path.join(h.hive.root(), 'PROTOCOL.md'), 'utf8');
  assert.match(protocol, /\*\*What a temp runs\.\*\* Only an engine the app knows/);
  assert.doesNotMatch(protocol, /"command":|tempEngineLine/);
  assert.match(fs.readFileSync(path.join(__dirname, '../resources/skills/capabilities/SKILL.md'), 'utf8'), /A temp runs one of these engines and nothing else/);
});

test('an agent\'s Write tool can\'t change what a person set or approved, even when the office is in the app\'s own data folder', async (t) => {
  const h = await office(t);
  require('./office-paths.cjs')(h.home);
  const { args } = await h.hive.ensureAgent({ id: 'ada', name: 'Ada', provider: 'claude', cwd: path.join(h.home, 'office') });
  const settings = args[args.indexOf('--settings') + 1];
  const { permissions } = JSON.parse(settings.startsWith('{') ? settings : fs.readFileSync(settings, 'utf8'));
  assert.ok(permissions.deny.includes(`Edit(/${path.join(h.home, 'data')}/**)`), 'our folder can be written');
  assert.ok(!permissions.deny.includes(`Edit(/${h.home}/**)`), 'the agent can\'t write in its own folder');
});

test('and when the agent works inside our own folder, its files are denied by name', async (t) => {
  const h = await office(t);
  require('./office-paths.cjs')(h.home);
  const cwd = path.join(h.home, 'data', 'office');
  fs.mkdirSync(cwd, { recursive: true });
  const { args } = await h.hive.ensureAgent({ id: 'ada', name: 'Ada', provider: 'claude', cwd });
  const settings = args[args.indexOf('--settings') + 1];
  const { permissions } = JSON.parse(settings.startsWith('{') ? settings : fs.readFileSync(settings, 'utf8'));
  for (const file of ['config.json', 'integration-secrets.json', 'agent-launches.json', 'start-oks.json', 'levels.json', 'phone/**', 'git-private/**', 'harness.db*']) {
    assert.ok(permissions.deny.includes(`Edit(/${path.join(h.home, 'data', file)})`), file);
  }
});
