'use strict';
// What each installed engine can do, read from what real versions print (#8).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { readEngineFeatures, helpHasOption, helpHasCommand, ENGINE_FEATURES } = loadTs('src/shared/engineFeatures.ts');
const { createEngineModels } = loadTs('src/core/engineModels.ts');
const { probeEngineFeatures } = loadTs('src/main/engineFeatures.ts');
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures/engine-features', name), 'utf8');
const mac = { signedIn: 'signed-in', platform: 'darwin', osVersion: '15.6' };
const claude = { ...mac, version: '2.1.358 (Claude Code)', help: fixture('claude-2.1.358-help.txt') };
const codex = { ...mac, version: 'codex-cli 0.180.0', help: fixture('codex-0.180.0-help.txt'), flags: fixture('codex-0.180.0-features.txt') };
const states = (engine, probe) => Object.fromEntries(Object.entries(readEngineFeatures(engine, probe).features).map(([k, v]) => [k, v.state]));

test('the current Claude Code', () => {
  assert.equal(readEngineFeatures('claude', claude).version, '2.1.358');
  assert.deepEqual(states('claude', claude), { resume: 'available', background: 'available', computer: 'needs-setup', approvals: 'available', stop: 'available' });
});

test('the current Codex, with what nobody documents left unknown', () => {
  assert.equal(readEngineFeatures('codex', codex).version, '0.180.0');
  assert.deepEqual(states('codex', codex), { resume: 'available', background: 'unknown', computer: 'unknown', approvals: 'available', stop: 'available' });
});

test('an old Claude Code has no background sessions, even if its help mentions them', () => {
  const help = 'Options:\n  -h, --help          Display help\n  -r, --resume [id]   Resume, but not with --background\n  --settings <file>   Settings\n';
  assert.deepEqual(readEngineFeatures('claude', { ...claude, version: '2.0.1', help }).features.background, { state: 'unavailable', reason: 'not-offered' });
  assert.equal(states('claude', { ...claude, help }).resume, 'available');
});

test('an unrecognized version, or no answer, is unknown and not unavailable', () => {
  for (const help of [null, '', 'Welcome to the all-new thing!']) {
    for (const [engine, probe] of [['claude', claude], ['codex', codex]]) {
      const s = states(engine, { ...probe, version: null, help, flags: null });
      for (const f of ['resume', 'background', 'approvals', 'stop']) assert.equal(s[f], 'unknown', `${engine} ${f}`);
    }
  }
});

test('signed out, it says to sign in', () => {
  const { features } = readEngineFeatures('codex', { ...codex, signedIn: 'signed-out' });
  assert.deepEqual(features.resume, { state: 'needs-setup', reason: 'sign-in' });
  assert.equal(features.background.state, 'unknown');
  assert.equal(states('claude', { ...claude, signedIn: 'unknown' }).resume, 'available');
});

test('computer use depends on the system, and on a flag Codex can turn off', () => {
  assert.deepEqual(readEngineFeatures('claude', { ...claude, platform: 'linux' }).features.computer, { state: 'unavailable', reason: 'os' });
  assert.deepEqual(readEngineFeatures('claude', { ...claude, osVersion: '13.7' }).features.computer, { state: 'unavailable', reason: 'os-version' });
  assert.equal(states('claude', { ...claude, osVersion: undefined }).computer, 'unknown');
  assert.equal(states('codex', { ...codex, platform: 'linux' }).computer, 'unavailable');
  assert.deepEqual(readEngineFeatures('codex', { ...codex, flags: 'computer_use  stable  false\nhooks  removed  true\n' }).features, {
    ...readEngineFeatures('codex', codex).features,
    computer: { state: 'unavailable', reason: 'turned-off' },
    approvals: { state: 'unknown', reason: 'no-answer' }, stop: { state: 'unknown', reason: 'no-answer' }
  });
});

test('options and commands are read from where they are defined', () => {
  assert.equal(helpHasOption(claude.help, '--bg'), true);
  assert.equal(helpHasOption(claude.help, '--nonsense'), false);
  assert.equal(helpHasCommand(claude.help, 'kill'), true);
  assert.equal(helpHasCommand(codex.help, 'interactive'), false);
});

test('the probe asks real programs, and one that hangs or is missing hurts nobody', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-features-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'claude');
  const write = (version, more) => fs.writeFileSync(bin, `#!/bin/sh\ncase "$1" in\n--version) echo "${version} (Claude Code)";;\n--help) ${more};;\nauth) exit 0;;\nesac\n`, { mode: 0o755 });
  const ask = (timeoutMs = 10_000) => probeEngineFeatures({ find: (e) => (e === 'claude' ? bin : null), env: process.env, cwd: dir, platform: 'darwin', osVersion: '15.6', timeoutMs });

  write('2.0.1', "printf '  -h, --help  Help\\n  --resume  Resume\\n'");
  let [first, second] = await ask();
  assert.equal(first.version, '2.0.1');
  assert.equal(first.features.background.state, 'unavailable');
  assert.equal(second.installed, false);

  write('2.1.358', "printf '  -h, --help  Help\\n  --bg, --background  Go\\n'");
  [first] = await ask();
  assert.equal(first.features.background.state, 'available', 'an upgrade shows the next time');

  write('2.1.358', 'exec sleep 30');
  [first] = await ask(1500);
  assert.equal(first.installed, true);
  assert.equal(first.features.resume.state, 'unknown');
  assert.deepEqual(Object.keys(first.features), [...ENGINE_FEATURES]);
});

const models = (features, more = {}) => createEngineModels({
  where: 'this computer', appVersion: '', command: () => '', installed: (program) => ['claude', 'codex'].includes(program),
  signedIn: async () => 'unknown', features, ...more
});
const row = (answer, provider) => answer.engines.find((e) => e.provider === provider);
const line = (answer, provider) => answer.text.split('\n').find((l) => l.includes(`"provider": "${provider}"`));

test('md-models tells the bear what each engine can do, and what a person has to set up', async () => {
  const answer = await models(async () => [readEngineFeatures('claude', claude), readEngineFeatures('codex', codex)]).read();
  assert.equal(row(answer, 'claude').features.computer.state, 'needs-setup');
  assert.match(line(answer, 'claude'), /Can: resume an earlier session, work without a window, .*Needs setup to: use the computer \(the human .*\/mcp\)\./);
  assert.match(line(answer, 'codex'), /Not known if it can: work without a window \(.*\), use the computer/);
  assert.equal(row(answer, 'grok').features, undefined);
});

test('md-models sees a new sign-in at once, and asks for it once', async () => {
  let signedIn = 'signed-out';
  const asked = [];
  const reader = models(async () => [readEngineFeatures('claude', { ...claude, signedIn })], { signedIn: async (p) => { asked.push(p); return 'unknown'; } });
  assert.equal(row(await reader.read(), 'claude').signedIn, 'signed-out');
  signedIn = 'signed-in';
  assert.equal(row(await reader.read(), 'claude').signedIn, 'signed-in');
  assert.deepEqual(asked, ['codex']);
});

test('md-models still lists the engines when the features fail', async () => {
  const answer = await models(async () => { throw new Error('no'); }).read();
  assert.equal(row(answer, 'claude').installed, true);
  assert.equal(row(answer, 'claude').features, undefined);
  assert.doesNotMatch(answer.text, /Can: /);
});

const list = (engine, models, source = 'engine') => ({ engine, source, models, readAt: 1 });
const LIVE = {
  claude: list('claude', [
    { id: 'opus', resolved: 'claude-opus-x', label: 'Opus X', efforts: ['low', 'high'], isDefault: true },
    { id: 'claude-small-1', resolved: 'claude-small-1', label: 'Small 1', efforts: [] }
  ]),
  codex: list('codex', [{ id: 'gpt-x', label: 'GPT-X', efforts: ['low', 'xhigh'], defaultEffort: 'low' }])
};
const NOT_CHECKED = /the app's own list: its own couldn't be checked/;

test('md-models lists the models the engines offer, with their efforts said once', async () => {
  const efforts = ['low', 'high'];
  const claude = list('claude', [
    ...LIVE.claude.models,
    { id: 'sonnet', resolved: 'claude-sonnet-x', label: 'Sonnet X', efforts },
    { id: 'claude-old-1', label: 'Old 1', efforts, overflow: true },
    { id: 'claude-old-2', label: 'Old 2', efforts, overflow: true }
  ]);
  const codex = list('codex', [
    { id: 'gpt-a', label: 'A', efforts: ['low', 'xhigh'] }, { id: 'gpt-b', label: 'B', efforts: ['low'] }, { id: 'gpt-c', label: 'C', efforts: ['low', 'xhigh'] }
  ]);
  const answer = await models(undefined, { live: async (engine) => (engine === 'claude' ? claude : codex) }).read();
  assert.match(line(answer, 'claude'), /Models, with efforts low\/high unless in brackets: default \(leave "model" out\), opus \(Opus X\), claude-small-1 \[no efforts\], sonnet \(Sonnet X\) \(2 older ones in --json\)\./);
  assert.match(line(answer, 'codex'), /Models, with efforts low\/xhigh unless in brackets: default \(leave "model" out\), gpt-a, gpt-b \[low\], gpt-c\./);
  assert.doesNotMatch(answer.text, /claude-old/);
  assert.doesNotMatch(answer.text, NOT_CHECKED);
  assert.deepEqual(row(answer, 'claude').models.map((m) => m.id), [null, 'opus', 'claude-small-1', 'sonnet', 'claude-old-1', 'claude-old-2']);
  assert.deepEqual(row(answer, 'claude').models[1], { id: 'opus', label: 'Opus X', resolved: 'claude-opus-x', efforts });
  assert.deepEqual(row(answer, 'claude').models.at(-1), { id: 'claude-old-2', label: 'Old 2', efforts, overflow: true });
  assert.equal(row(answer, 'claude').modelsFrom, 'engine');
  assert.equal(row(answer, 'grok').modelsFrom, undefined);
});

test('md-models says when a list is the app\'s own, and doesn\'t wait for a slow engine', async () => {
  const plain = row(await models().read(), 'claude').models;
  for (const live of [
    async (engine) => list(engine, [{ id: 'other', label: 'Other', efforts: [] }], 'app'),
    async () => { throw new Error('no'); },
    () => new Promise(() => {})
  ]) {
    const answer = await models(undefined, { live, liveWaitMs: 50 }).read();
    assert.deepEqual(row(answer, 'claude').models, plain);
    assert.equal(row(answer, 'claude').modelsFrom, 'app');
    assert.match(line(answer, 'claude'), NOT_CHECKED);
    assert.doesNotMatch(answer.text, /efforts/);
    assert.doesNotMatch(line(answer, 'grok') ?? '', NOT_CHECKED);
  }
});

test('md-models asks no engine that isn\'t installed', async () => {
  const asked = [];
  await models(undefined, { installed: (program) => program === 'codex', live: async (engine) => { asked.push(engine); return LIVE[engine]; } }).read();
  assert.deepEqual(asked, ['codex']);
});
