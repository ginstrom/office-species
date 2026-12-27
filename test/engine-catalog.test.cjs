'use strict';
// The models and efforts the installed engines offer (cost-08). The engines are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { createEngineCatalog } = loadTs('src/main/engineCatalog.ts');
const fixtures = path.join(__dirname, 'fixtures/engine-features');
const ANSWERS = { claude: 'claude-2.1.358-models.jsonl', codex: 'codex-0.180.0-models.jsonl' };
const HELP = { claude: 'claude-2.1.358-help.txt', codex: 'codex-0.180.0-help.txt' };
const skip = process.platform === 'win32';
const APP = [{ id: null, label: 'CLI default' }, { id: 'app-model', label: 'The app knows it' }];
const APP_LIST = [{ id: 'app-model', label: 'The app knows it', efforts: [] }];

/** Waits for the question, then prints the file `answer`. */
const ANSWERS_IT = 'while read -r line; do case "$line" in *model/list*|*control_request*) cat "$dir/answer";; esac; done';

/** A stand-in engine: it notes how it was asked, and `question` is what it does when asked for models. */
function engine(t, name, question = ANSWERS_IT) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-catalog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, name);
  const file = (f) => path.join(dir, f);
  fs.copyFileSync(path.join(fixtures, ANSWERS[name]), file('answer'));
  fs.copyFileSync(path.join(fixtures, HELP[name]), file('help'));
  fs.writeFileSync(file('version'), '1.0.0\n');
  fs.writeFileSync(file('asked'), '');
  const write = (q) => fs.writeFileSync(bin, `#!/bin/sh
dir="${dir}"
case "$1" in
--version) cat "$dir/version";;
--help) cat "$dir/help";;
*) echo "$*" >> "$dir/asked"; echo $$ > "$dir/pid"; pwd > "$dir/cwd"; ls -A > "$dir/held"; env > "$dir/env"
${q};;
esac
`, { mode: 0o755 });
  write(question);
  return {
    bin, write,
    set: (f, text) => fs.writeFileSync(file(f), text),
    read: (f) => fs.readFileSync(file(f), 'utf8').trim(),
    questions: () => fs.readFileSync(file('asked'), 'utf8').split('\n').filter(Boolean)
  };
}

function catalog(bins, more = {}) {
  return createEngineCatalog({
    find: (e) => bins[e] ?? null, env: () => ({ PATH: process.env.PATH }),
    appModels: async () => APP, timeoutMs: 5000, ...more
  });
}
const byId = (answer, id) => answer.models.find((m) => m.id === id);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('Claude Code: the models and efforts it lists, with its own choice marked', { skip }, async (t) => {
  const claude = engine(t, 'claude');
  const answer = await catalog({ claude: claude.bin }, { now: () => 77 }).read('claude');
  assert.equal(answer.engine, 'claude');
  assert.equal(answer.source, 'engine');
  assert.equal(answer.readAt, 77);
  // The aliases the default level rows name.
  assert.equal(byId(answer, 'haiku').resolved, 'claude-haiku-5-5');
  assert.deepEqual(byId(answer, 'opus').efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(byId(answer, 'claude-haiku-4-5-20251001').efforts, []);
  assert.deepEqual(byId(answer, 'claude-opus-4-6').efforts, ['low', 'medium', 'high', 'max']);
  // "default" is not a name `--model` takes: the model it resolves to is marked instead.
  assert.equal(byId(answer, 'default'), undefined);
  assert.deepEqual(answer.models.filter((m) => m.isDefault).map((m) => m.id), ['opus']);
});

test('Codex: the models and efforts it lists, without the hidden ones', { skip }, async (t) => {
  const codex = engine(t, 'codex');
  const data = JSON.parse(codex.read('answer')).result.data;
  data.push({ model: 'secret', displayName: 'Secret', hidden: true, supportedReasoningEfforts: [] });
  codex.set('answer', `${JSON.stringify({ id: 2, result: { data } })}\n`);
  const answer = await catalog({ codex: codex.bin }).read('codex');
  assert.equal(answer.source, 'engine');
  const astra = byId(answer, 'gpt-6.3-astra');
  assert.equal(astra.label, 'GPT-6.3-Astra');
  assert.equal(astra.isDefault, true);
  assert.equal(astra.defaultEffort, 'low');
  assert.ok(astra.efforts.includes('persistent'));
  assert.deepEqual(byId(answer, 'gpt-6-luna').efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(byId(answer, 'secret'), undefined);
});

test('the question runs in an empty folder, with project settings and hooks off, and leaves no folder', { skip }, async (t) => {
  const claude = engine(t, 'claude');
  await catalog({ claude: claude.bin }).read('claude');
  const [line] = claude.questions();
  for (const flag of ['-p', '--input-format stream-json', '--safe-mode', '--setting-sources=user ', '--settings ', '--strict-mcp-config', '--no-session-persistence', '--tools=']) {
    assert.ok(line.includes(flag), flag);
  }
  assert.equal(claude.read('held'), 'settings.json');
  assert.equal(fs.existsSync(claude.read('cwd')), false);
});

const BROKEN = {
  'prints something unreadable': 'echo "Welcome to the all-new thing!"; echo "{]"',
  'answers with an error': 'echo \'{"type":"control_response","response":{"subtype":"error","request_id":"models"}}\'; echo \'{"id":2,"error":{"code":1}}\'; exec sleep 30',
  'answers something else': 'echo \'{"type":"control_response","response":{"subtype":"success","request_id":"models","response":{"models":"no"}}}\'; echo \'{"id":2,"result":{}}\'',
  'exits at once': 'exit 1',
  'prints more than a megabyte': 'head -c 1100000 /dev/zero | tr "\\0" x; echo; cat "$dir/answer"'
};
for (const [how, question] of Object.entries(BROKEN)) {
  test(`an engine that ${how} leaves the app's own list`, { skip }, async (t) => {
    for (const name of ['claude', 'codex']) {
      const answer = await catalog({ [name]: engine(t, name, question).bin }).read(name);
      assert.equal(answer.source, 'app', name);
      assert.deepEqual(answer.models, APP_LIST, name);
    }
  });
}

test('an engine that times out leaves the app\'s list and no process', { skip }, async (t) => {
  for (const name of ['claude', 'codex']) {
    const slow = engine(t, name, 'exec sleep 30');
    const started = Date.now();
    const answer = await catalog({ [name]: slow.bin }, { timeoutMs: 1000 }).read(name);
    assert.ok(Date.now() - started < 5000);
    assert.equal(answer.source, 'app');
    const pid = Number(slow.read('pid'));
    for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(alive(pid), false);
  }
});

test('an engine that is missing is not asked, and nothing throws', async () => {
  const gone = await catalog({}).read('claude');
  assert.equal(gone.source, 'app');
  assert.deepEqual(gone.models, APP_LIST);
  const nowhere = await catalog({ codex: '/no/such/codex' }).read('codex');
  assert.equal(nowhere.source, 'app');
  const throws = () => { throw new Error('no'); };
  const worst = await catalog({}, { find: throws, appModels: async () => throws() }).read('codex');
  assert.deepEqual([worst.source, worst.models], ['app', []]);
});

test('the answer is kept for an hour, until the version changes, or until a fresh one is asked', { skip }, async (t) => {
  const claude = engine(t, 'claude');
  let now = 0;
  const kept = catalog({ claude: claude.bin }, { now: () => now });
  const asked = async (o) => { await kept.read('claude', o); return claude.questions().length; };

  await Promise.all([kept.read('claude'), kept.read('claude')]);
  assert.equal(claude.questions().length, 1, 'two calls at once share one question');
  now = 60 * 60_000 - 1;
  assert.equal(await asked(), 1);
  now += 1;
  assert.equal(await asked(), 2, 'an hour passed');
  claude.set('version', '1.0.1\n');
  assert.equal(await asked(), 3, 'the engine was upgraded');
  assert.equal(await asked(), 3);
  assert.equal(await asked({ fresh: true }), 4, 'somebody pressed Recheck');
});

test('a failed answer is kept for a minute', { skip }, async (t) => {
  const codex = engine(t, 'codex', 'exit 1');
  let now = 0;
  const kept = catalog({ codex: codex.bin }, { now: () => now });
  await kept.read('codex');
  now = 59_999;
  await kept.read('codex');
  assert.equal(codex.questions().length, 1);
  now = 60_000;
  codex.write(ANSWERS_IT);
  assert.equal((await kept.read('codex')).source, 'engine');
});

test('whether the engine takes --effort comes from the same kept answer', { skip }, async (t) => {
  const claude = engine(t, 'claude');
  const codex = engine(t, 'codex');
  const kept = catalog({ claude: claude.bin, codex: codex.bin });
  await kept.read('claude');
  assert.equal(await kept.effortFlag('claude'), true);
  assert.equal(await kept.effortFlag('codex'), false, 'Codex takes it as -c');
  assert.equal(claude.questions().length, 1);
  claude.set('help', '  -h, --help  Help\n');
  assert.equal(await kept.effortFlag('claude'), true, 'kept');
  claude.set('version', '0.9.0\n');
  assert.equal(await kept.effortFlag('claude'), false);
  assert.equal(await catalog({}).effortFlag('claude'), undefined, 'not installed, so not known');
});

test('what an engine prints is limited: odd IDs are dropped and long text is cut', { skip }, async (t) => {
  const codex = engine(t, 'codex');
  const model = (id, more = {}) => ({ model: id, displayName: id, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], ...more });
  const data = [
    null, 7, model('--yolo'), model('a b'), model('a\u0007b'), model('x'.repeat(500)), model(''),
    model('ok', { displayName: `Line\nbreak ${'y'.repeat(500)}`, supportedReasoningEfforts: [{ reasoningEffort: '-x' }, { reasoningEffort: 'high' }, null], defaultReasoningEffort: 'no way' }),
    model('ok'),
    ...Array.from({ length: 300 }, (_, i) => model(`m${i}`))
  ];
  codex.set('answer', `${JSON.stringify({ id: 2, result: { data } })}\n`);
  const { models } = await catalog({ codex: codex.bin }).read('codex');
  assert.equal(models.length, 200);
  assert.deepEqual(models.slice(0, 2).map((m) => m.id), ['ok', 'm0']);
  assert.ok(models[0].label.length <= 100);
  assert.doesNotMatch(models[0].label, /\n/);
  assert.deepEqual(models[0].efforts, ['high']);
  assert.equal(models[0].defaultEffort, undefined);
});

test('a "default" entry that matches no other model is kept under its full name', { skip }, async (t) => {
  const claude = engine(t, 'claude');
  const models = [{ value: 'default', resolvedModel: 'claude-x-1', displayName: 'Default' }, { value: 'haiku', displayName: 'Haiku' }];
  claude.set('answer', `${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'models', response: { models } } })}\n`);
  const answer = await catalog({ claude: claude.bin }).read('claude');
  assert.deepEqual(answer.models.map((m) => [m.id, !!m.isDefault]), [['claude-x-1', true], ['haiku', false]]);
});

test('an engine is asked under the login and provider settings a temp gets, and no more', { skip }, async (t) => {
  const given = {
    claude: ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_VERTEX_PROJECT_ID', 'AWS_PROFILE', 'AWS_REGION', 'CLOUD_ML_REGION',
      'GOOGLE_APPLICATION_CREDENTIALS', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY'],
    codex: ['CODEX_HOME', 'CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'HTTPS_PROXY']
  };
  const env = Object.fromEntries([...given.claude, ...given.codex, 'UNRELATED_SECRET', 'AGENT_ID'].map((n) => [n, `v-${n}`]));
  for (const name of ['claude', 'codex']) {
    const fake = engine(t, name);
    await catalog({ [name]: fake.bin }, { env: () => ({ ...env, PATH: process.env.PATH }) }).read(name);
    const got = fake.read('env').split('\n');
    for (const n of given[name]) assert.ok(got.includes(`${n}=v-${n}`), `${name} ${n}`);
    for (const n of ['UNRELATED_SECRET', 'AGENT_ID']) assert.ok(!got.includes(`${n}=v-${n}`), `${name} ${n}`);
  }
});

test('the older models Claude Code tucks away are marked', { skip }, async (t) => {
  const answer = await catalog({ claude: engine(t, 'claude').bin }).read('claude');
  assert.equal(byId(answer, 'opus').overflow, undefined);
  assert.equal(byId(answer, 'claude-opus-4-6').overflow, true);
});
