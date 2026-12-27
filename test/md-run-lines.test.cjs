'use strict';

/** What agents are told about md-run (src/shared/mdRunText.ts), by engine and platform, and only while it is on. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { memoryFilesOf, syncMineStage, MINE_STAGE_DIR } = loadTs('src/main/palaceScope.ts');
const { mdRunOff } = loadTs('src/shared/runHandOff.ts');

const resources = path.resolve(__dirname, '..', 'resources');
const SCRIPT = path.join(resources, 'md-run.cjs');
const PEOPLE = [['god', { isGod: true }], ['pig', {}], ['worker-1', { role: 'temp' }]];
const ENGINES = ['claude', 'codex', 'gemini'];

async function office(t, { platform = 'darwin', script = SCRIPT } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lines-')));
  const hive = new HiveManager(() => home);
  t.after(() => removeHive(home, hive));
  hive.setRunScriptPath(script, platform);
  hive.ensureHive();
  const root = hive.root();
  const join = async (id, more = {}) => {
    const meta = { id, name: id, provider: 'claude', cwd: home, ...more };
    await hive.ensureAgent(meta, { skillsDir: path.join(resources, 'skills') });
    const dir = path.join(root, 'agents', id);
    return {
      brief: hive.injectedPrompt(meta, dir, root, false, false),
      skill: fs.readFileSync(path.join(dir, '.claude', 'skills', 'capabilities', 'SKILL.md'), 'utf8')
    };
  };
  const protocol = () => fs.readFileSync(path.join(root, 'PROTOCOL.md'), 'utf8');
  return { hive, root, join, protocol };
}
const lineOf = (brief) => brief.split('\n').filter((line) => line.startsWith('TESTS: '));

for (const platform of ['darwin', 'linux']) {
  for (const provider of ENGINES) {
    test(`${provider} on ${platform}: the bear, a lasting agent and a temp get one line that says the right thing`, async (t) => {
      const at = await office(t, { platform });
      const handsOff = platform === 'darwin' && provider !== 'gemini';
      for (const [id, more] of PEOPLE) {
        const { brief, skill } = await at.join(id, { ...more, provider });
        const lines = lineOf(brief);
        assert.equal(lines.length, 1, id);
        assert.match(lines[0], /run tests with `md-run -- <command>`/);
        assert.match(lines[0], /run numbers, not pasted logs/);
        assert.match(lines[0], /don't poll/i);
        assert.equal(/message/.test(lines[0]), handsOff, lines[0]);
        assert.equal(/background command/.test(lines[0]), !handsOff && provider === 'claude', lines[0]);
        assert.equal(/yield_time_ms of 10000 or more/.test(lines[0]), provider === 'codex', lines[0]);
        assert.ok(lines[0].length + 1 <= 400, `${lines[0].length} characters`);

        const section = skill.match(/^## 4\. Running tests[\s\S]*?(?=^## )/m)?.[0];
        assert.ok(section, 'the skill has the section');
        assert.equal(/message/.test(section), handsOff, section);
        assert.equal(/background command/.test(section), !handsOff && provider === 'claude');
        assert.equal(/yield_time_ms/.test(section), provider === 'codex');
        assert.deepEqual(skill.match(/^## \d/gm), ['## 1', '## 2', '## 3', '## 4', '## 5', '## 6', '## 7']);
      }
    });
  }
}

test('PROTOCOL.md has the section: the commands, the pipe, ask-first, and a message only where one comes', async (t) => {
  for (const platform of ['darwin', 'linux']) {
    const doc = (await office(t, { platform })).protocol();
    const section = doc.match(/^## Running tests: `md-run`[\s\S]*?(?=^## )/m)?.[0];
    assert.ok(section, platform);
    for (const words of ['md-run [--timeout 30m] [--label "unit tests"] -- <command>', 'md-run show <n>', 'md-run list', "-- sh -c '", 'ask-first', 'yield_time_ms of 10000 or more']) {
      assert.ok(section.includes(words), `${platform}: ${words}`);
    }
    assert.equal(section.includes('75'), platform === 'darwin');
    assert.equal(section.includes('Run 13: failed'), platform === 'darwin');
    assert.equal(/background command/.test(section), platform === 'linux');
    assert.ok(doc.indexOf('## Running tests') < doc.indexOf('## Usage limits'));
  }
});

test('whoever may start a temp is told of the levels, and to use md-run in place of a temp', async (t) => {
  const at = await office(t);
  const doc = at.protocol();
  for (const [id, more] of PEOPLE) {
    const { brief, skill } = await at.join(id, more);
    const lines = brief.split('\n').filter((line) => line.includes('"routine"'));
    assert.equal(lines.length, more.role === 'temp' ? 0 : 1, id);
    for (const words of ['"normal"', '"hard"', '"why"', 'ASK ME', 'use `md-run` and start no temp']) if (lines[0]) assert.ok(lines[0].includes(words), `${id}: ${words}`);
    if (id === 'god') assert.match(lines[0], /don't ask in chat as well/);
    assert.match(skill, /- If a job is only running a command, use `md-run` and start no temp\./);
    assert.match(skill, /`hard`[\s\S]*ASK ME/);
  }
  assert.match(doc, /\*\*Levels\.\*\*[\s\S]*`hard`[\s\S]*\.asking\/[\s\S]*use `md-run` and start no temp/);
  assert.doesNotMatch(doc, /<!-- temp-levels/);
});

test('with md-run off nothing mentions it, and a packaged build ignores MD_RUN_OFF', async (t) => {
  assert.equal(mdRunOff(true, { MD_RUN_OFF: '1' }), false);
  const at = await office(t, { script: null });
  for (const [id, more] of PEOPLE) {
    const { brief, skill } = await at.join(id, more);
    assert.equal(brief.includes('md-run'), false, id);
    assert.equal(skill.includes('md-run'), false, id);
    assert.equal(brief.includes('"routine"'), more.role !== 'temp', id);
    assert.deepEqual(skill.match(/^## \d/gm), ['## 1', '## 2', '## 3', '## 4', '## 5', '## 6']);
  }
  assert.equal(at.protocol().includes('md-run'), false);
});

test('the Voice Agent reads no mail, so it is promised no message', async (t) => {
  const at = await office(t);
  const { brief } = await at.join('ryan', { isAssistant: true });
  assert.doesNotMatch(lineOf(brief)[0], /message/);
});

test('nothing under runs/ reaches the MemPalace staging folder', async (t) => {
  const at = await office(t);
  await at.join('pig');
  const run = path.join(at.root, 'runs', 'w-1', '1');
  fs.mkdirSync(run, { recursive: true });
  for (const dir of [run, path.dirname(run), path.dirname(path.dirname(run))]) fs.writeFileSync(path.join(dir, 'memory.md'), 'SECRET from a log\n');
  const agents = path.join(at.root, 'agents');
  const stage = path.join(at.root, MINE_STAGE_DIR);
  for (const id of fs.readdirSync(agents)) syncMineStage(path.join(agents, id), path.join(stage, id), memoryFilesOf(path.join(agents, id)));
  const staged = fs.readdirSync(stage, { recursive: true }).map(String);
  assert.ok(staged.some((f) => f.endsWith('memory.md')), 'the pig’s memory is staged');
  for (const file of staged) {
    const full = path.join(stage, file);
    if (fs.statSync(full).isFile()) assert.doesNotMatch(fs.readFileSync(full, 'utf8'), /SECRET/);
  }
});
