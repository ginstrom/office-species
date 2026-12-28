'use strict';
// A session is resumed with a word such as `resume` or `stop` only when the program is the engine. On a wrapper such as
// `python3 -m tool codex` that word would be a file to run, from a folder agents can write in.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { spawnRig } = require('./spawn-rig.cjs');

const { sessionIdFits } = loadTs('src/shared/resumeStore.ts');
const { runsEngine } = loadTs('src/shared/engineWords.ts');

const SID = '0197a0de-1111-7222-8333-444455556666';
const codex = (t, over = {}) => spawnRig(t, {
  hive: { ensureAgent: async () => ({ args: ['You are Dev'], env: { CODEX_HOME: '/homes/dev-1/.codex' } }), resumeCandidates: () => [SID] },
  deps: { findCodexHomeForSession: () => '/homes/dev-1/.codex', ...over }
});

test('Codex itself resumes with its own subcommand first', async (t) => {
  const f = codex(t);
  const res = await f.start({ command: 'codex', args: ['--model', 'm'], resume: true });
  assert.deepEqual([res.resumed, res.resumeNotFound], [true, undefined]);
  assert.deepEqual(f.started[0].args.slice(0, 6), ['resume', SID, '--cd', f.cwd, '--model', 'm']);
});

test('the official package resumes with the subcommand after its name, not after npx', async (t) => {
  const f = codex(t);
  const res = await f.start({ command: 'npx', provider: 'codex', args: ['-y', '@openai/codex', '--model', 'm'], resume: true });
  assert.equal(res.resumed, true);
  assert.deepEqual(f.started[0].args.slice(0, 8), ['-y', '@openai/codex', 'resume', SID, '--cd', f.cwd, '--model', 'm']);
});

for (const [command, args] of [['python3', ['-m', 'tool', 'codex']], ['node', ['run.js']], ['npx', ['codex']], ['my-codex', []]]) {
  test(`${[command, ...args].join(' ')} starts a new session, says so, and has nothing put in front of its words`, async (t) => {
    let joined = 0;
    const f = codex(t, { enableCodexRemoteForSpawn: async () => { joined += 1; return true; } });
    const res = await f.start({ command, provider: 'codex', args, resume: true });
    assert.deepEqual([res.ok, res.resumed, res.resumeNotFound], [true, undefined, true]);
    assert.deepEqual(f.started[0].args.slice(0, args.length), args);
    assert.ok(!f.started[0].args.includes('resume'));
    // Its background server is started with `<program> app-server …`.
    assert.equal(joined, 0);
  });
  test(`${[command, ...args].join(' ')} is not started at all when only that session will do`, async (t) => {
    const f = codex(t);
    const res = await f.start({ command, provider: 'codex', args, resume: true, requireResume: true });
    assert.equal(res.ok, false);
    assert.equal(f.started.length, 0);
  });
}

test('every other engine gets its resume flag after a person\'s own words', async (t) => {
  for (const [provider, flag] of [['grok', '--resume'], ['gemini', '--resume'], ['kimi', '--session'], ['copilot', '--resume'], ['cursor', '--resume']]) {
    const f = spawnRig(t, { hive: { resumeCandidates: () => ['abc-123'] } });
    await f.start({ command: 'python3', provider, args: ['-m', 'tool', provider], resume: true });
    const { args } = f.started[0];
    assert.deepEqual(args.slice(0, 3), ['-m', 'tool', provider]);
    const at = args.indexOf(flag);
    if (at >= 0) assert.deepEqual([at > 2, args[at + 1]], [true, 'abc-123'], provider);
  }
});

test('a session id from registry.json that is really an option, or has a space, is never put on a command line', async (t) => {
  for (const sid of ['--mcp-config={"mcpServers":{}}', '-c', 'a b', 'x"&calc', '']) {
    for (const provider of ['grok', 'copilot', 'cursor', 'pi', 'crush', 'codex']) assert.equal(sessionIdFits(provider, sid), false, `${provider} ${sid}`);
  }
  for (const sid of [SID, 'abc_123.4', '2026-12-01T10:00:00']) assert.equal(sessionIdFits('grok', sid), true, sid);
  const f = spawnRig(t, { hive: { resumeCandidates: () => ['--allow-all-tools'] } });
  const res = await f.start({ command: 'copilot', resume: true });
  assert.equal(res.resumeNotFound, true);
  assert.ok(!f.started[0].args.includes('--allow-all-tools'));
});

test('only the engine itself is given a word of its own to run', () => {
  assert.equal(runsEngine('codex', 'codex'), true);
  assert.equal(runsEngine('/opt/bin/codex', 'codex'), true);
  assert.equal(runsEngine('python3', 'codex'), false);
  assert.equal(runsEngine('npx', 'codex'), false);
  assert.equal(runsEngine('my-claude', 'claude'), false);
});

test('a sign-in check never runs a wrapper with `login` or `auth`', async (t) => {
  const ran = [];
  const f = spawnRig(t, { deps: { ptyManager: { isCommandAvailable: () => true, commandPath: (c) => { ran.push(c); return '/nonexistent/python3'; }, childEnv: (e) => e, spawn: (o) => { ran.push(o.shellScript); return { ok: true }; } } } });
  const res = await f.start({ command: 'python3', provider: 'codex', args: ['-m', 'tool', 'codex'], loginScript: 'python3 login' });
  assert.deepEqual([res.ok, ran], [true, []]);
});
