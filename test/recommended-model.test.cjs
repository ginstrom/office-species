'use strict';
// Setup suggests what the installed CLI would pick, and never a name typed in here (#17).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { agyModel, codexDefaultModel, suggestedEngine, withModel } = loadTs('src/shared/recommendedModel.ts');
const { askRecommendedModel } = loadTs('src/main/recommendedModel.ts');
const { providerPreset } = loadTs('src/shared/agentProvider.ts');
const { modelForRole } = loadTs('src/main/config.ts');
const { modelsForProvider } = loadTs('src/renderer/src/store/config.ts');
const { modelNames } = require('../tools/check-locales.cjs');

test('Claude Code is recommended by an alias, which follows its releases', () => {
  const id = providerPreset('claude').recommendedOrchestratorModel;
  assert.match(id, /^[a-z]+$/);
  assert.ok(modelsForProvider('claude').some((m) => m.id === id));
});

test('Codex and Antigravity have no model typed in, so an unset one stays with the CLI', () => {
  for (const godProvider of ['codex', 'antigravity']) assert.equal(modelForRole({ isGod: true }, { godProvider }), undefined);
  assert.equal(modelForRole({ isGod: true }, { godProvider: 'codex', godModel: 'mine' }), 'mine');
});

test('Codex: the model it marks as the default', () => {
  const data = [{ id: 'a', model: 'a-1', displayName: 'A' }, { id: 'b', model: 'b-2', displayName: 'B 2', isDefault: true }];
  assert.deepEqual(codexDefaultModel({ data }), { id: 'b-2', label: 'B 2' });
  for (const odd of [null, {}, { data: 'x' }, { data: [] }, { data: [null, data[0]] }, { data: [{ model: 'x; rm -rf ~', isDefault: true }] }, { data: [{ model: '--yolo', isDefault: true }] }]) {
    assert.equal(codexDefaultModel(odd), null);
  }
});

test('Antigravity: Pro at High effort, from the newest generation', () => {
  const list = (...names) => names.map((name) => `${name.toLowerCase().replace(/[()]/g, '').replace(/ /g, '-')}\t${name}`).join('\n');
  assert.equal(agyModel(list('Gemini 3.1 Pro (High)', 'Gemini 3.10 Pro (High)', 'Gemini 3.10 Pro (Low)', 'Gemini 3.8 Flash (High)', 'Claude Opus 5.5 (Max)')).id, 'Gemini 3.10 Pro (High)');
  // What agy 1.6.3 lists: generation 4 has no Pro, and the name alone doesn't say it's 4.
  assert.equal(agyModel('gemini-4-carbon-high\tGemini Carbon (High)\ngemini-3.1-pro-high\tGemini 3.1 Pro (High)\n'), null);
  // An older agy prints the names alone.
  assert.equal(agyModel('Gemini 3.1 Pro (Low)\r\nGemini 3.1 Pro (High)\r\n').id, 'Gemini 3.1 Pro (High)');
  assert.equal(agyModel(''), null);
});

test('the engine suggested is one that is installed', () => {
  const engines = ['claude', 'codex', 'antigravity'];
  const found = (...ids) => engines.map((id) => ({ id: `engine:${id}`, found: ids.includes(id) }));
  assert.equal(suggestedEngine(found('codex'), engines), 'codex');
  assert.equal(suggestedEngine(found('antigravity', 'claude'), engines), 'claude');
  assert.equal(suggestedEngine(found(), engines), 'claude');
  assert.equal(suggestedEngine(undefined, engines), 'claude');
});

test('a model the picker has not heard of is added once', () => {
  const list = [{ label: 'CLI default' }, { id: 'old', label: 'Old' }];
  assert.deepEqual(withModel(list, { id: 'new', label: 'New' }).map((m) => m.id), [undefined, 'new', 'old']);
  assert.deepEqual(withModel(list, { id: 'old', label: 'Again' }), list);
  assert.deepEqual(withModel(list, null), list);
});

test('a model name in a translation is caught, and an engine name is not', () => {
  for (const text of ['Claude CodeのOpus 4.8（1M）です', 'on GPT-5.6', 'Gemini 3.1 Pro', 'claude-sonnet-5']) assert.equal(modelNames({ a: { b: text } }, 'app:').length, 1, text);
  assert.deepEqual(modelNames({ a: 'Claude Code, Codex, Gemini CLI and Qwen', b: ['Slack 2'] }), []);
});

/** A stand-in CLI: a shell script that sees its arguments. */
function cli(t, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-model-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'cli');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${dir}/asked"\n${script}\n`, { mode: 0o755 });
  return { ask: (provider, ms = 5000) => askRecommendedModel(provider, bin, { PATH: process.env.PATH }, dir, ms), asked: () => fs.readFileSync(path.join(dir, 'asked'), 'utf8') };
}
/** Codex, signed in or not, that answers model/list with this. */
const codex = (answer, signedIn = true) => `if [ "$1" = login ]; then ${signedIn ? 'exit 0' : 'echo "Not logged in" >&2; exit 1'}; fi
while read -r line; do case "$line" in *model/list*) echo '${JSON.stringify({ id: 2, ...answer })}';; esac; done`;
const NEW = { result: { data: [{ model: 'gpt-99', displayName: 'GPT-99', isDefault: true }] } };
const skip = process.platform === 'win32';

test('a stand-in Codex: a new default, no list, an error, signed out and a timeout', { skip }, async (t) => {
  assert.deepEqual(await cli(t, codex(NEW)).ask('codex'), { id: 'gpt-99', label: 'GPT-99' });
  assert.equal(await cli(t, codex({ result: {} })).ask('codex'), null);
  assert.equal(await cli(t, codex({ error: { code: -32601, message: 'unknown method' } })).ask('codex'), null);
  assert.equal(await cli(t, codex(NEW, false)).ask('codex'), null, 'signed out');
  assert.equal(await cli(t, 'exit 1').ask('codex'), null, 'too old to have an app-server');
  const started = Date.now();
  assert.equal(await cli(t, 'exec sleep 30').ask('codex', 300), null);
  assert.ok(Date.now() - started < 5000);
});

test('a stand-in Antigravity: a new model, no list, signed out and a timeout', { skip }, async (t) => {
  const good = cli(t, "printf 'gemini-9-pro-high\\tGemini 9 Pro (High)\\n'");
  assert.equal((await good.ask('antigravity')).id, 'Gemini 9 Pro (High)');
  assert.equal(good.asked(), 'models\n', 'nothing else is asked, so no sign-in page opens');
  assert.equal(await cli(t, 'exit 0').ask('antigravity'), null);
  assert.equal(await cli(t, "echo 'Gemini 9 Pro (High)'; exit 1").ask('antigravity'), null);
  assert.equal(await cli(t, 'exec sleep 30').ask('antigravity', 300), null);
});

test('a CLI that is missing is not asked', async () => {
  assert.equal(await askRecommendedModel('codex', null, {}, '/'), null);
  assert.equal(await askRecommendedModel('codex', '/no/such/codex', {}, os.tmpdir()), null);
});
