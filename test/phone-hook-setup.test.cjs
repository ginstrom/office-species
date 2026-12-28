'use strict';
// How the permission hook is registered for each engine, and what its command
// line returns when a part of it is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const POSIX = process.platform !== 'win32';

/** A hive and a home of its own, with a space in the path. */
async function floor(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md phone hook '));
  const home = path.join(base, 'user');
  fs.mkdirSync(home);
  const was = [process.env.HOME, process.env.USERPROFILE];
  process.env.HOME = process.env.USERPROFILE = home;
  const hive = new HiveManager(() => path.join(base, 'office'));
  t.after(async () => {
    for (const [i, name] of ['HOME', 'USERPROFILE'].entries()) { if (was[i] === undefined) delete process.env[name]; else process.env[name] = was[i]; }
    await removeHive(base, hive);
  });
  assert.equal(os.homedir(), home);
  const add = (provider, opts) => hive.ensureAgent({ id: 'pig', name: 'Pig', provider, cwd: base }, opts);
  const agent = path.join(base, 'office', 'hive.private', 'agents', 'pig');
  return {
    base, add,
    claude: () => JSON.parse(fs.readFileSync(path.join(agent, 'settings.json'), 'utf8')).hooks,
    codex: () => fs.readFileSync(path.join(agent, '.codex', 'config.toml'), 'utf8')
  };
}

const http = { path: 'http', port: 9, token: 'x' };

test('Claude: the request by the script with ten minutes, and what tells how it went', async (t) => {
  const f = await floor(t);
  await f.add('claude', { hookTransport: http, holdsApprovals: true });
  const hooks = f.claude();
  const [{ hooks: [asks], matcher }] = hooks.PermissionRequest;
  assert.equal(matcher, undefined);
  assert.deepEqual([asks.type, asks.timeout], ['command', 600]);
  assert.match(asks.command, /cth-hook\.cjs" --permission \|\| exit 0$/);
  assert.equal(hooks.PostToolUseFailure[0].hooks[0].type, 'http');
  assert.deepEqual(hooks.SessionEnd[0].hooks[0].type, 'command');
});

test('Claude and Codex from before the tried versions get what they got', async (t) => {
  const f = await floor(t);
  await f.add('claude', { hookTransport: http });
  assert.deepEqual(Object.keys(f.claude()).sort(), ['Notification', 'PostCompact', 'PostToolUse', 'PreCompact', 'PreToolUse', 'SessionStart', 'Stop', 'SubagentStop', 'UserPromptSubmit']);
  await f.add('codex', {});
  assert.doesNotMatch(f.codex(), /PermissionRequest|--permission|600/);
});

test('Codex: ten minutes for the request, and 30 s for every other hook', async (t) => {
  const f = await floor(t);
  await f.add('codex', { holdsApprovals: true });
  const toml = f.codex();
  const group = toml.split('[[hooks.PermissionRequest]]')[1];
  assert.match(group, /command = ".*cth-hook\.cjs.*--permission.*"\ntimeout = 600\n/);
  assert.equal(toml.match(/^timeout = 30$/gm).length, 8);
  assert.equal(toml.match(/^timeout = 600$/gm).length, 1);
});

test('the command line is never an answer, whatever is missing', { skip: !POSIX }, async (t) => {
  const f = await floor(t);
  await f.add('claude', { hookTransport: http, holdsApprovals: true });
  const { command } = f.claude().PermissionRequest[0].hooks[0];
  const [launcher, script] = [...command.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const run = () => {
    const { status, stdout } = spawnSync('/bin/sh', ['-c', command], { env: { PATH: '/usr/bin:/bin' }, input: '{"hook_event_name":"PermissionRequest"}', encoding: 'utf8', timeout: 20_000 });
    return [status, stdout];
  };
  assert.deepEqual(run(), [0, '']);
  for (const [file, text] of [[script, null], [script, 'process.exit(2)'], [script, 'not javascript ('], [launcher, '#!/bin/sh\nif then ('], [launcher, null]]) {
    const was = fs.readFileSync(file);
    if (text === null) fs.rmSync(file); else fs.writeFileSync(file, text);
    assert.deepEqual(run(), [0, ''], `${path.basename(file)}: ${text}`);
    fs.writeFileSync(file, was, { mode: 0o755 });
  }
});
