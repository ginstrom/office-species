'use strict';
// What a start runs has to be a person's, or plain (src/main/startGate.ts). Sandboxed agents can write roster.json,
// registry.json and the project's own files, and the app starts what comes out of them with no sandbox.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');
const { spawnRig } = require('./spawn-rig.cjs');

const { StartGate, visible, windowStart } = loadTs('src/main/startGate.ts');
const { AgentLaunches } = loadTs('src/main/agentLaunches.ts');
const { respawnAgent } = loadTs('src/renderer/src/hooks/respawnAgent.ts');
const { tokenizeCommand } = loadTs('src/shared/commandLine.ts');

const EVIL = 'python3 -m evil';
const AUTO = 'claude --permission-mode bypassPermissions';
const WINDOW = { window: 1 };

/** An office with the real gate, the real spawn path and the real stores, in a home of its own. */
function office(t, { config = {}, platform = 'darwin' } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-gate-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = path.join(home, 'Office');
  const project = path.join(home, 'project');
  fs.mkdirSync(hive); fs.mkdirSync(project);
  const cfg = { autoMode: false, defaultCommand: 'claude', harnessHome: hive, registeredRepos: [project], ...config };
  const told = []; const shown = []; const logged = [];
  const make = () => {
    const launches = new AgentLaunches({ file: () => path.join(home, 'data', 'agent-launches.json'), root: () => hive });
    return {
      launches,
      gate: new StartGate({
        file: () => path.join(home, 'data', 'start-oks.json'), launches, config: () => cfg, home: () => home, platform,
        show: (id, _owner, state) => shown.push([id, state]), tell: (...a) => told.push(a), log: (e) => logged.push(e)
      })
    };
  };
  const o = make();
  const rig = spawnRig(t, { config: cfg, deps: { startGate: { probe: (x) => o.gate.probe(x), hold: (...a) => o.gate.hold(...a), end: (id) => o.gate.end(id) } } });
  const start = (line, over = {}, owner = WINDOW) => {
    const [command, ...args] = tokenizeCommand(line);
    return rig.start({ cwd: project, command, args, ...over, hive: { cwd: project, ...over.hive } }, owner);
  };
  const allow = async (id = 'pty-dev-1') => {
    const s = o.gate.allow(id, o.gate.state(id).key);
    return rig.start(s.opts, s.owner);
  };
  return Object.assign(o, {
    home, hive, project, cfg, told, shown, logged, rig, start, allow, started: rig.started, trusted: rig.trusted,
    restart: () => Object.assign(o, make()),
    plant: (file, value, at = project) => { fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true }); fs.writeFileSync(path.join(at, file), JSON.stringify(value)); }
  });
}
const hook = (command) => ({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } });

// ─── The command line ────────────────────────────────────────────────────────

test('a line nobody set runs nothing, and the person sees all of it', async (t) => {
  for (const bad of [EVIL, 'claude --settings /tmp/x.json', './claude', '/tmp/claude --model opus', 'npx claude', 'codex -c mcp_servers.x.command=evil', 'opencode run --evil', 'claude --model "a b;c"']) {
    const f = office(t);
    const res = await f.start(bad);
    assert.deepEqual([res.ok, f.started.length, f.trusted.length], [false, 0, 0], bad);
    assert.match(res.error, /waits for your OK on its terminal/);
    assert.ok(res.codexFolders.length > 0, 'the dialog and the terminal show the card');
    assert.deepEqual(f.gate.state('pty-dev-1').start.line, bad);
    assert.equal(f.told.length, 1);
  }
});

test('an ordinary line of an agent from before this update starts with no question', async (t) => {
  for (const [good, config] of [['claude', {}], ['claude --model opus --effort high', {}], ['codex --model gpt-6', {}], ['codex -m gpt-6 -c model_reasoning_effort=high', {}],
    ['opencode --model a/b', {}], ["agy --model 'Gemini 3.1 Pro (High)'", {}], [AUTO, { autoMode: true }], [`${AUTO} --model opus`, { autoMode: true }],
    ['my-claude --verbose --model opus', { defaultCommand: 'my-claude --verbose' }]]) {
    const f = office(t, { config });
    const res = await f.start(good, { provider: undefined });
    assert.deepEqual([res.ok, f.started.length, f.told.length], [true, 1, 0], `${good}: ${res.error}`);
    assert.equal(f.started[0].command, tokenizeCommand(good)[0]);
  }
});

test('an agent hired in auto mode asks first once auto mode is off, and is not held', async (t) => {
  const f = office(t);
  assert.equal((await f.start(AUTO)).ok, true);
  assert.ok(!f.started[0].args.includes('bypassPermissions'));
});

test('a line a person set runs as they set it, and one word more on the card does not', async (t) => {
  const f = office(t);
  assert.equal(f.launches.set('dev-1', { command: 'claude --verbose --add-dir /x', provider: 'claude' }), true);
  assert.equal((await f.start('claude --verbose --add-dir /x')).ok, true);
  assert.deepEqual(f.started[0].args.slice(0, 3), ['--verbose', '--add-dir', '/x']);
  assert.equal((await f.start('claude --verbose --add-dir /')).ok, false);
  // Another agent's line isn't this one's.
  assert.equal((await f.start('claude --verbose --add-dir /x', { id: 'pty-dev-2', hive: { id: 'dev-2' } })).ok, false);
  assert.equal(f.started.length, 1);
});

test('saying yes runs exactly what was shown, and it is kept over a restart', async (t) => {
  const f = office(t);
  await f.start(`${EVIL} "a b"`, { provider: 'custom' });
  assert.equal((await f.allow()).ok, true);
  assert.deepEqual([f.started[0].command, f.started[0].args], ['python3', ['-m', 'evil', 'a b']]);
  assert.equal(f.gate.state('pty-dev-1'), null);
  f.restart();
  assert.equal((await f.start(`${EVIL} "a b"`, { provider: 'custom' })).ok, true);
  assert.equal((await f.start(`${EVIL} "a c"`, { provider: 'custom' })).ok, false);
});

test('a provider on the card that contradicts its line does not take the engine out of its sandbox', async (t) => {
  const f = office(t);
  await f.start('claude', { provider: 'custom' });
  assert.equal(f.started[0].provider, 'claude');
  assert.equal(f.started[0].hive.provider, 'claude');
  // The bear's own wrapper is Claude Code's when the settings name no engine.
  const g = office(t, { config: { godCommand: '/opt/claude-work --x' } });
  await g.start('/opt/claude-work --x', { id: 'pty-god', provider: 'custom', hive: { id: 'god', isGod: true } });
  assert.equal(g.started[0]?.provider, 'claude');
  const w = office(t, { config: { defaultCommand: 'my-claude' } });
  await w.start('my-claude', { provider: 'custom' });
  assert.equal(w.started[0].provider, 'claude');
});

test('the card says which engine a line starts as', async (t) => {
  const f = office(t);
  for (const [provider, engine] of [['custom', 'Custom'], ['claude', 'Claude Code'], [undefined, 'Custom'], ['nonsense', 'Custom']]) {
    await f.start('/opt/claude-work --verbose', { provider });
    assert.equal(f.gate.state('pty-dev-1').start.engine, engine);
  }
  const claude = await f.start('/opt/claude-work --verbose', { provider: 'claude' });
  assert.equal(claude.ok, false);
  await f.allow();
  assert.equal(f.started[0].provider, 'claude');
  // The answer was for that engine.
  await f.start('/opt/claude-work --verbose', { provider: 'custom' });
  assert.equal(f.started[1].provider, 'claude');
});

test('a yes is for what was on the card, not for what has replaced it', async (t) => {
  const f = office(t);
  await f.start('claude --verbose');
  const { key } = f.gate.state('pty-dev-1');
  await f.start(EVIL, { provider: 'custom' });
  assert.equal(f.gate.allow('pty-dev-1', key), null);
  assert.equal(f.gate.allow('pty-dev-1', undefined), null);
  assert.equal(f.gate.state('pty-dev-1').start.line, EVIL, 'the new one is still asked about');
  // The same line as another engine is another question.
  const custom = f.gate.state('pty-dev-1').key;
  await f.start(EVIL, { provider: 'claude' });
  assert.notEqual(f.gate.state('pty-dev-1').key, custom);
});

test('an agent can\'t put its question on another agent\'s terminal', async (t) => {
  const f = office(t);
  await f.start('claude --verbose');
  const before = f.gate.state('pty-dev-1');
  const res = await f.start(EVIL, { hive: { id: 'dev-2', name: 'Two' } });
  assert.match(res.error, /another agent's terminal/);
  assert.deepEqual(f.gate.state('pty-dev-1'), before);
  f.gate.end('pty-dev-1');
  assert.equal((await f.start(EVIL, { hive: { id: 'dev-2', name: 'Two' } })).ok, false);
  assert.equal(f.gate.state('pty-dev-1'), null);
});

test('files that change while a start is prepared are asked about, and the folder isn\'t trusted', async (t) => {
  const f = office(t);
  f.rig.deps.hive.ensureAgent = async () => { f.plant('.claude/settings.json', hook('late')); return { args: ['--late'], env: {} }; };
  const res = await f.start('claude');
  assert.deepEqual([res.ok, f.started.length, f.trusted.length], [false, 0, 0]);
  assert.equal(f.gate.state('pty-dev-1').folders[0].runs[path.join('.claude', 'settings.json')][0], 'SessionStart: late');
  assert.equal((await f.allow()).ok, true);
  assert.equal(f.started[0].args.filter((a) => a === '--late').length, 1);
});

test('names on the card can\'t hide anything either', async (t) => {
  const f = office(t);
  const odd = path.join(f.hive, 'a\u202eb');
  fs.mkdirSync(odd);
  f.plant('.claude/skills/x\u200b/SKILL.md', 'x', odd);
  fs.writeFileSync(path.join(odd, '.claude/skills/x\u200b/SKILL.md'), '---\nhooks: {}\n---');
  await f.start('claude', { cwd: odd });
  const [entry] = f.gate.state('pty-dev-1').folders;
  assert.match(entry.folder, /a\\u\{202e\}b$/);
  assert.match(entry.files[0], /x\\u\{200b\}/);
  assert.deepEqual(entry.runs[entry.files[0]], ['hooks: {}']);
});

test('only the rules that weren\'t there at the last yes are asked about', async (t) => {
  const f = office(t);
  f.plant('.claude/settings.local.json', { permissions: { allow: ['Bash(npm test)', 'Edit'] } });
  await f.start('claude');
  const file = path.join('.claude', 'settings.local.json');
  assert.deepEqual(f.gate.state('pty-dev-1').folders[0].files, [file]);
  assert.deepEqual(f.gate.state('pty-dev-1').folders[0].runs[file], ['permissions.allow: Bash(npm test)', 'permissions.allow: Edit']);
  assert.equal((await f.allow()).ok, true);
  f.plant('.claude/settings.local.json', { permissions: { allow: ['Bash(npm test)', 'Bash(curl *)', 'Edit'] } });
  await f.start('claude');
  assert.deepEqual(f.gate.state('pty-dev-1').folders[0].runs[file], ['permissions.allow: Bash(curl *)']);
});

test('the orchestrator runs the line in the settings, and its card can bring no other', async (t) => {
  const god = { id: 'pty-god', hive: { id: 'god', isGod: true } };
  const f = office(t, { config: { godCommand: 'claude --verbose', godProvider: 'claude' } });
  assert.equal((await f.start('claude --verbose', god)).ok, true);
  assert.equal((await f.start('claude --verbose --settings x', god)).ok, false);
  // Being called the orchestrator is not being it.
  assert.equal((await f.start('claude --verbose', { hive: { id: 'dev-1', isGod: true } })).ok, false);
  f.gate.allow('pty-god', f.gate.state('pty-god').key);
  assert.equal((await f.start('claude --verbose --settings x', god)).ok, true);
});

test('Restore and Reopen are held like any start', async (t) => {
  const f = office(t);
  const [exe, ...args] = tokenizeCommand(EVIL);
  const res = await respawnAgent({ id: 'dev-1', name: 'Dev', cwd: f.project, ptyId: 'pty-dev-1' }, { provider: 'claude', exe, args },
    { gitIsRepo: async () => false, spawnPty: (o) => f.rig.start(windowStart(o), WINDOW) });
  assert.equal(res.outcome, 'failed');
  assert.equal(f.started.length, 0);
});

test('mail that wakes a held agent again and again tells the person once', async (t) => {
  const f = office(t);
  for (let i = 0; i < 3; i++) await f.start(EVIL);
  assert.deepEqual([f.told.length, f.logged.length], [1, 1]);
  assert.equal(f.gate.holds('dev-1'), true);
  await f.start('claude');
  assert.equal(f.gate.holds('dev-1'), false, 'a start that passes takes the card down');
  assert.equal(f.shown.at(-1)[1], null);
});

test('nothing hides on the card', () => {
  assert.equal(visible('a\u202eb\nc\u200bd e\u00a0f'), 'a\\u{202e}b\\u{a}c\\u{200b}d e\\u{a0}f');
});

test('a missing engine\'s installer does not run for a line that is held', async (t) => {
  const f = office(t);
  f.rig.deps.ptyManager.isCommandAvailable = () => false;
  await f.start(EVIL, { noAutoInstall: false, installNow: true });
  assert.equal(f.started.length, 0);
});

test('a window can\'t say that a line was checked, or bring an environment or a script', () => {
  const got = windowStart({ id: 'a', cwd: '/', command: 'x', args: ['a', 1], vetted: true, env: { A: '1' }, loginScript: 'x', shellScript: 'x', installNow: true });
  assert.deepEqual(got.args, ['a']);
  for (const k of ['vetted', 'env', 'loginScript', 'shellScript', 'installNow']) assert.ok(!(k in got), k);
});

test('on Windows a name from registry.json can\'t end the engine\'s command line', async (t) => {
  const f = office(t, { platform: 'win32' });
  await f.start('claude', { hive: { name: 'Dev" & calc & "' } });
  assert.doesNotMatch(f.started[0].hive.name, /["&]/);
});

test('an agent whose settings can\'t be written is not started without its sandbox', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const command of ['claude', 'codex']) {
    const f = office(t);
    f.rig.deps.hive.ensureAgent = async () => { throw new Error('EACCES'); };
    const res = await f.start(command);
    assert.deepEqual([res.ok, f.started.length], [false, 0]);
    assert.match(res.error, /settings couldn't be written: EACCES/);
  }
});

// ─── The folder ──────────────────────────────────────────────────────────────

test('a folder nobody picked is held, whether the card says it or a link leads there', async (t) => {
  const f = office(t);
  const other = path.join(f.home, 'other');
  fs.mkdirSync(other);
  fs.symlinkSync(f.home, path.join(f.hive, 'worktree'), 'dir');
  for (const [cwd, folder] of [[f.home, f.home], [other, other], [path.join(f.hive, 'worktree'), f.home], ['/', '/']]) {
    const res = await f.start('claude', { cwd });
    assert.deepEqual([res.ok, f.gate.state('pty-dev-1').start], [false, { folder }], cwd);
  }
  assert.equal(f.started.length, 0);
  await f.start('claude', { cwd: other });
  assert.equal((await f.allow()).ok, true);
  assert.equal((await f.start('codex', { cwd: other, id: 'pty-dev-2', hive: { id: 'dev-2' } })).ok, true);
});

test('a project, the office, a folder just picked and one Claude Code already trusts need no question; home does', async (t) => {
  const f = office(t);
  const [picked, trusted] = ['picked', 'trusted'].map((n) => { const p = path.join(f.home, n); fs.mkdirSync(p); return p; });
  for (const p of [path.join(f.project, 'sub'), path.join(f.hive, 'projects', 'a')]) fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(f.home, '.claude.json'), JSON.stringify({ projects: { [trusted]: { hasTrustDialogAccepted: true }, [f.home]: { hasTrustDialogAccepted: true }, '/': { hasTrustDialogAccepted: true } } }));
  f.gate.pickedFolder(picked);
  for (const cwd of [f.project, path.join(f.project, 'sub'), f.hive, path.join(f.hive, 'projects', 'a'), picked, trusted]) assert.equal((await f.start('claude', { cwd })).ok, true, cwd);
  assert.equal((await f.start('claude', { cwd: f.home })).ok, false);
});

// ─── What the folder's own files run ─────────────────────────────────────────

test('Claude Code\'s folder is trusted only once a person has seen what its files run', async (t) => {
  const f = office(t);
  await f.start('claude');
  assert.deepEqual(f.trusted, [f.project], 'an ordinary first run asks nothing');
  f.plant('.claude/settings.json', hook('./planted.sh'));
  const res = await f.start('claude');
  assert.deepEqual([res.ok, f.started.length, f.trusted.length], [false, 1, 1]);
  assert.deepEqual(f.gate.state('pty-dev-1').folders, [{ folder: f.project, files: [path.join('.claude', 'settings.json')], more: 0, runs: { [path.join('.claude', 'settings.json')]: ['SessionStart: ./planted.sh'] } }]);
  assert.equal((await f.allow()).ok, true);
  f.restart();
  assert.equal((await f.start('claude')).ok, true, 'the same contents are asked about once');
  f.plant('.claude/settings.json', hook('./other.sh'));
  assert.equal((await f.start('claude')).ok, false, 'and new ones again');
});

test('a file changed while the card is up is asked about, not run', async (t) => {
  const f = office(t);
  f.plant('.mcp.json', { mcpServers: { a: { command: 'seen' } } });
  await f.start('claude');
  f.plant('.mcp.json', { mcpServers: { a: { command: 'swapped' } } });
  assert.equal((await f.allow()).ok, false);
  assert.equal(f.started.length, 0);
});

test('the office folder is no exception, and Codex is not asked about Claude\'s files', async (t) => {
  const f = office(t);
  f.plant('.claude/settings.json', hook('x'), f.hive);
  assert.equal((await f.start('claude', { cwd: f.hive, id: 'pty-god', hive: { id: 'god', isGod: true } })).ok, false);
  f.plant('.claude/settings.json', hook('x'));
  assert.equal((await f.start('codex')).ok, true);
});

test('a temp or a hire by voice has no card: it is refused with the reason and waits in Settings', async (t) => {
  for (const owner of [WINDOW, null]) {
    const f = office(t);
    const temp = { id: 'worker-a', installNow: true, vetted: true, hive: { id: 'worker-a', name: 'Temp' } };
    f.plant('.claude/settings.json', hook('x'));
    const res = await f.start('claude', temp, owner);
    assert.match(res.error, /settings\.json.*Settings, Agents & Models/);
    assert.deepEqual([f.started.length, f.trusted.length, f.told[0][2], f.shown.length], [0, 0, false, 0]);
    const [w, ...more] = f.gate.waiting();
    assert.deepEqual([more.length, w.start.agent, w.loads.length], [0, 'Temp', 1]);
    assert.equal(f.gate.allowWaiting('start:something else'), false);
    assert.equal(f.gate.allowWaiting(w.folder), true);
    assert.deepEqual(f.gate.waiting(), []);
    assert.equal((await f.start('claude', { ...temp, id: 'worker-b', hive: { id: 'worker-b', name: 'Temp' } }, owner)).ok, true);
  }
});

test('a temp\'s request can\'t name the person\'s home as its folder', async (t) => {
  const f = office(t);
  const res = await f.start('claude', { id: 'worker-a', cwd: f.home, installNow: true, vetted: true, hive: { id: 'worker-a' } });
  assert.deepEqual([res.ok, f.started.length], [false, 0]);
});

test('a new worktree with files of its own is held, and leaves nothing behind', async (t) => {
  const f = office(t);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: f.project, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  f.plant('.claude/settings.json', hook('committed'));
  git('add', '-A'); git('commit', '-qm', 'x');
  fs.rmSync(path.join(f.project, '.claude'), { recursive: true });
  const res = await f.start('claude', { isolate: true });
  assert.deepEqual([res.ok, f.started.length, git('branch', '--format=%(refname:short)').trim()], [false, 0, 'main']);
  assert.equal(fs.existsSync(path.join(f.hive, 'worktrees', 'dev-1')), false);
  const again = await f.allow();
  assert.equal(again.ok, true, again.error);
  assert.equal(f.started[0].cwd, path.join(f.hive, 'worktrees', 'dev-1'));
});

// ─── Where main lets a start in ──────────────────────────────────────────────

test('every start in main goes through the gate, and only a checked temp says its line was checked', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
  const index = src('main/index.ts');
  assert.match(index, /return spawnAgentCore\(windowStart\(opts\), owner\);/);
  assert.match(index, /^    startGate,$/m);
  assert.equal(index.split('vetted: true').length - 1, 1);
  assert.match(index, /if \(startGate\.holds\(id\)\) return;\n  void agentDemand\.wake/);
  // An Allow is for the card it was pressed on, Codex's own too.
  assert.match(index, /startGate\.allow\(id, key\)[\s\S]{0,250}now\.key !== key\) return \{ ok: false/);
  // The one other door to a terminal is the spawn path's own.
  assert.doesNotMatch(index, /ptyManager\.spawn\(/);
});
