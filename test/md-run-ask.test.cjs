'use strict';

/**
 * An agent that asks first asks about every `md-run -- <command>`, also after a
 * person answered "don't ask again" for md-run, since that would let any
 * command through. An "ask" rule wins over a saved "allow" in both engines.
 * Whether they still do is checked by hand: docs/releasing.md, step 3.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const electron = require.resolve('electron');
require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { Notification: class { show() {} static isSupported() { return false; } } } };
const { HiveManager } = loadTs('src/main/hive.ts');
const { asksFirst } = loadTs('src/shared/askFirst.ts');

function office(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md run ask '));
  t.after(() => removeHive(home));
  t.mock.method(os, 'homedir', () => home);
  const hive = new HiveManager(() => home);
  hive.setRunScriptPath(path.join(__dirname, '../resources/md-run.cjs'));
  const start = async (provider, askFirst, id = 'ada') => {
    const { args } = await hive.ensureAgent({ id, name: id, provider, cwd: home }, { askFirst });
    const settings = args.includes('--settings') ? JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8')) : undefined;
    const rules = path.join(home, 'hive.private/agents', id, '.codex/rules');
    return { settings, rules: { folder: rules, text: fs.existsSync(path.join(rules, 'office-species.rules')) ? fs.readFileSync(path.join(rules, 'office-species.rules'), 'utf8') : undefined } };
  };
  return { home, hive, start };
}

test('Claude Code: an agent that asks first has an ask rule for md-run, and no allow rule', async (t) => {
  const { permissions } = (await office(t).start('claude', true)).settings;
  assert.deepEqual(permissions.ask, ['Bash(md-run --*)']);
  assert.equal(permissions.allow, undefined);
});

test('Claude Code: in auto mode there is no rule, since it would stop an agent nobody watches', async (t) => {
  const { start } = office(t);
  for (const askFirst of [false, undefined]) assert.equal((await start('claude', askFirst)).settings.permissions.ask, undefined);
});

test('Codex: the rule is in the agent\'s own home, beside what a person saved, and goes away with auto mode', async (t) => {
  const { hive, start } = office(t);
  const { rules } = await start('codex', true);
  assert.match(rules.text, /^prefix_rule\(pattern=\["md-run", \["--", "--timeout", "--label"\]\], decision="prompt"\)$/m);
  const launcher = path.join(hive.runtimeBinDir(), process.platform === 'win32' ? 'md-run.cmd' : 'md-run');
  assert.ok(rules.text.includes(`prefix_rule(pattern=[${JSON.stringify(launcher)}, ["--", "--timeout", "--label"]], decision="prompt")\n`), 'the launcher by its full path too');
  assert.doesNotMatch(rules.text, /allow/);
  assert.deepEqual(fs.readdirSync(rules.folder), ['office-species.rules'], 'no temporary file is left');
  const saved = path.join(rules.folder, 'default.rules');
  fs.writeFileSync(saved, 'prefix_rule(pattern=["md-run"], decision="allow")\n');
  assert.ok((await start('codex', true)).rules.text);
  assert.equal((await start('codex', false)).rules.text, undefined);
  assert.ok(fs.existsSync(saved), 'the person\'s own file is left alone');
});

test('Codex: a link in place of the rules folder or file is refused, and nothing behind it changes', { skip: process.platform === 'win32' }, async (t) => {
  const { home, start } = office(t);
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
  const { rules } = await start('codex', true);
  const file = path.join(rules.folder, 'office-species.rules');
  const outside = path.join(home, 'outside');
  fs.mkdirSync(outside);
  const theirs = path.join(outside, 'office-species.rules');
  fs.writeFileSync(theirs, 'theirs');
  fs.rmSync(file);
  fs.symlinkSync(theirs, file);
  for (const askFirst of [true, false]) await start('codex', askFirst);
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  fs.rmSync(rules.folder, { recursive: true });
  fs.symlinkSync(outside, rules.folder);
  for (const askFirst of [true, false]) await start('codex', askFirst);
  assert.equal(fs.readFileSync(theirs, 'utf8'), 'theirs');
  assert.deepEqual(fs.readdirSync(outside), ['office-species.rules']);
  assert.equal(errors.filter((e) => /md-run rule for Codex could not be set/.test(e)).length, 4);
});

test('with no md-run there is nothing to ask about', async (t) => {
  const { hive, start } = office(t);
  hive.setRunScriptPath(null);
  assert.equal((await start('claude', true)).settings.permissions.ask, undefined);
  assert.equal((await start('codex', true, 'bo')).rules.text, undefined);
});

test('which arguments ask first', () => {
  assert.equal(asksFirst(['--model', 'm', '--permission-mode', 'default'], 'claude'), true);
  assert.equal(asksFirst(['-a', 'on-request', '-s', 'read-only'], 'codex'), true);
  for (const [args, engine] of [[['--permission-mode', 'bypassPermissions'], 'claude'], [['--permission-mode', 'default', '--dangerously-skip-permissions'], 'claude'],
    [[], 'claude'], [['-a', 'never', '-s', 'workspace-write'], 'codex'], [['-a', 'on-request', '-s', 'read-only'], 'grok']]) assert.equal(asksFirst(args, engine), false, args.join(' '));
  assert.match(fs.readFileSync(path.join(__dirname, '../src/core/spawnAgent.ts'), 'utf8'), /askFirst: asksFirst\(opts\.args \?\? \[\], provider\)/);
});
