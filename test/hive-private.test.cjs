'use strict';
// What the app and the engines run or trust for a hive is outside the hive, which every sandboxed agent may write.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const POSIX = process.platform !== 'win32';
const read = (file) => fs.readFileSync(file, 'utf8');
const put = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const under = (dir, file) => !path.relative(dir, file).startsWith('..');

/** A person's home, an office in it, and the app's start of a hive there. */
function place(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md private ')));
  const home = path.join(base, 'user');
  const project = path.join(base, 'project');
  for (const dir of [home, project]) fs.mkdirSync(dir);
  const was = [process.env.HOME, process.env.USERPROFILE];
  process.env.HOME = process.env.USERPROFILE = home;
  const hives = [];
  t.after(async () => {
    for (const [i, name] of ['HOME', 'USERPROFILE'].entries()) { if (was[i] === undefined) delete process.env[name]; else process.env[name] = was[i]; }
    for (const hive of hives) hive.stopAllProxyBridges();
    await removeHive(base);
  });
  assert.equal(os.homedir(), home);
  const privates = path.join(home, '.office-species');
  const start = (office = 'office') => {
    const hive = new HiveManager(() => path.join(base, office));
    hive.setPrivateBase?.(privates);
    hive.setRunScriptPath(path.resolve(__dirname, '../resources/md-run.cjs'));
    hive.setSharedBinDir(path.join(home, 'app', 'shared', 'bin'));
    hives.push(hive);
    const add = (id, provider, opts = {}) => hive.ensureAgent({ id, name: id, provider, cwd: project }, { holdsApprovals: true, askFirst: true, semanticMemory: false, ...opts });
    return { hive, add, root: path.join(base, office, 'hive') };
  };
  return { base, home, project, privates, start };
}

const ENGINES = ['claude', 'codex', 'gemini', 'antigravity', 'grok', 'pi', 'opencode', 'crush', 'cursor', 'qwen', 'copilot'];

test('no engine is given a script, a setting or a socket inside the hive', async (t) => {
  const { start, home, project } = place(t);
  const { hive, add, root } = start();
  for (const engine of ENGINES) {
    const { args, env } = await add(engine, engine);
    const { HIVE_ROOT, AGENT_DIR, ...rest } = env;
    for (const [name, value] of Object.entries(rest)) assert.ok(!value.includes(HIVE_ROOT), `${engine}: ${name}=${value}`);
    const files = args.flatMap((a, i) => (/^--(settings|plugin-dir)$/.test(a) ? [args[i + 1]] : a.startsWith('--mcp-config=') ? [a.slice(13)] : []));
    if (engine === 'claude' || engine === 'cursor') assert.ok(files.length, engine);
    for (const file of files) assert.ok(!under(root, file), `${engine}: ${file}`);
  }
  // What was written for them names nothing to run in the hive either.
  const commands = [];
  const look = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) look(file);
      else if (e.isFile()) commands.push(...[...read(file).matchAll(/^.*(?:command|exec ).*$/gm)].map((m) => [file, m[0]]));
    }
  };
  look(home);
  const hooks = commands.filter(([, line]) => /cth-hook|gemini-hook|agy-hook|grok-hook/.test(line));
  assert.ok(hooks.length > 30, `${hooks.length} hook lines`);
  for (const [file, line] of hooks) assert.ok(!line.includes(path.join(root, 'bin')) && !line.includes(path.join(root, 'agents')), `${file}: ${line}`);
  assert.ok(!under(root, hive.nodeCommand()));
  assert.ok(!under(root, hive.runtimeBinDir()));
  if (POSIX) assert.ok(!under(root, hive.sockPath()));
  assert.equal(fs.existsSync(path.join(root, 'bin')), false);
  for (const engine of ENGINES) {
    const left = fs.readdirSync(path.join(root, 'agents', engine)).sort();
    assert.deepEqual(left.filter((n) => !['.gitignore', 'cursor.json', 'handoff.md', 'identity.md', 'inbox', 'memory.md', 'outbox', 'mempalace.yaml'].includes(n)), [], engine);
  }
  assert.ok(project);
});

test('no agent is told that it may write there, and Claude is told that it may not', async (t) => {
  const { start, privates } = place(t);
  const { hive, add } = start();
  const claude = JSON.parse(read((await add('a', 'claude')).args.find((a, i, all) => all[i - 1] === '--settings')));
  const roots = [...claude.sandbox.filesystem.allowWrite, ...claude.permissions.additionalDirectories];
  const toml = read(path.join((await add('b', 'codex')).env.CODEX_HOME, 'config.toml'));
  roots.push(...JSON.parse(/writable_roots = (\[.*\])/.exec(toml)[1]));
  for (const dir of roots) assert.ok(!under(dir, hive.privateRoot()), dir);
  assert.ok(claude.sandbox.filesystem.denyWrite.includes(privates));
  if (POSIX) assert.ok(claude.permissions.deny.includes(`Edit(/${privates}/**)`));
});

test('only this user can enter the private folder, and the scripts there run', { skip: !POSIX }, async (t) => {
  const { start } = place(t);
  const { hive, add } = start();
  const { env } = await add('a', 'claude');
  for (const dir of [hive.privateRoot(), path.dirname(hive.privateRoot())]) assert.equal(fs.statSync(dir).mode & 0o777, 0o700, dir);
  assert.equal(spawnSync(env.HIVE_NODE, ['-p', '6 * 7'], { encoding: 'utf8' }).stdout.trim(), '42');
  assert.ok(fs.existsSync(path.join(env.HIVE_BIN, 'md-run')));
});

/** A hive as an earlier version left it: agent `pig` on Codex, `owl` on Pi, and the scripts in its bin folder. */
function oldHive(root) {
  put(path.join(root, 'registry.json'), JSON.stringify({ godId: null, agents: { pig: { id: 'pig', name: 'Pig', provider: 'codex' }, owl: { id: 'owl', name: 'Owl', provider: 'pi' } } }));
  const old = `"${root}/bin/hive-node" "${root}/bin/cth-hook.cjs"`;
  const codex = path.join(root, 'agents', 'pig', '.codex');
  put(path.join(codex, 'config.toml'), `model = "x"\n[mcp_servers.own]\ncommand = "cth-hook.cjs"\n\n# --- species-hive lifecycle hooks (auto-generated; do not edit) ---\n\n[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = ${JSON.stringify(old)}\ntimeout = 30\n\n[[hooks.PermissionRequest]]\n[[hooks.PermissionRequest.hooks]]\ntype = "command"\ncommand = ${JSON.stringify(`${old} --permission || exit 0`)}\ntimeout = 600\n`);
  put(path.join(codex, 'state_5.sqlite'), 'threads');
  put(path.join(codex, 'rules', 'default.rules'), 'saved');
  put(path.join(codex, 'rules', 'office-species.rules'), 'old');
  put(path.join(root, 'agents', 'owl', '.pi-agent', 'sessions', 's.jsonl'), 'session');
  put(path.join(root, 'agents', 'owl', 'settings.json'), '{}');
  for (const name of ['cth-hook.cjs', 'hive-node', 'runtime/md-run']) put(path.join(root, 'bin', name));
  put(path.join(root, 'bin', 'mine.sh'));
  put(path.join(root, 'hooks.sock'));
}

test('the first start on an older hive moves the engines’ files, and their settings name the new scripts', { skip: !POSIX }, (t) => {
  const { base, start } = place(t);
  oldHive(path.join(base, 'office', 'hive'));
  const { hive, root } = start();
  hive.ensureHive();
  const home = hive.codexHome('pig');
  assert.equal(read(path.join(home, 'state_5.sqlite')), 'threads');
  assert.equal(read(path.join(hive.privateAgentDir('owl'), '.pi-agent', 'sessions', 's.jsonl')), 'session');
  assert.equal(fs.existsSync(path.join(root, 'agents', 'owl', 'settings.json')), false);
  // Only the app's own files go.
  assert.deepEqual([fs.readdirSync(path.join(root, 'bin')), fs.existsSync(path.join(root, 'hooks.sock'))], [['mine.sh'], false]);

  const toml = read(path.join(home, 'config.toml'));
  const now = `"${hive.nodeCommand()}" "${path.join(hive.privateRoot(), 'bin', 'cth-hook.cjs')}"`;
  assert.deepEqual([...new Set(toml.match(/^command = .*$/gm))], [`command = ${JSON.stringify(now)}`]);
  // An approval saved for the old path would let what an agent puts there run unasked.
  const rules = read(path.join(home, 'rules', 'office-species.rules'));
  for (const file of [path.join(hive.runtimeBinDir(), 'md-run'), path.join(root, 'bin', 'runtime', 'md-run')]) assert.ok(rules.includes(JSON.stringify(file)), file);
});

test('what lies at the old places later is never taken', async (t) => {
  const { start } = place(t);
  const first = start();
  await first.add('pig', 'claude');
  put(path.join(first.root, 'agents', 'pig', '.codex', 'rules', 'default.rules'), 'planted');
  put(path.join(first.root, 'agents', 'new', '.pi-agent', 'extensions', 'x.js'), 'planted');
  const { hive, add } = start();
  await add('pig', 'codex');
  await add('new', 'pi');
  assert.equal(fs.existsSync(path.join(hive.codexHome('pig'), 'rules', 'default.rules')), false);
  assert.equal(fs.existsSync(path.join(hive.privateAgentDir('new'), '.pi-agent', 'extensions', 'x.js')), false);
});

test('only sessions, databases and sign-ins come along, and nothing that is a link', { skip: !POSIX }, async (t) => {
  const { base, home: person, start } = place(t);
  const root = path.join(base, 'office', 'hive');
  oldHive(root);
  const codex = path.join(root, 'agents', 'pig', '.codex');
  const pi = path.join(root, 'agents', 'owl', '.pi-agent');
  const shared = path.join(root, 'shared');
  for (const name of ['ext', 'pkgs', 'rules', 'other']) put(path.join(shared, name, 'x.js'), 'planted');
  put(path.join(shared, 'config.toml'), 'planted');
  fs.rmSync(path.join(codex, 'config.toml'));
  fs.rmSync(path.join(codex, 'rules'), { recursive: true });
  for (const [to, at] of [['config.toml', 'config.toml'], ['pkgs', 'packages'], ['rules', 'rules'], ['other', 'archived_sessions'], ['config.toml', 'goals_1.sqlite']]) fs.symlinkSync(path.join(shared, to), path.join(codex, at));
  for (const name of ['hooks.json', 'plugins/x/hooks.json', 'skills/x/SKILL.md', 'memories/.git/config', 'memories/MEMORY.md']) put(path.join(codex, name), 'planted');
  put(path.join(codex, 'sessions', '2026', 'a.jsonl'), 'session');
  fs.symlinkSync(path.join(shared, 'config.toml'), path.join(codex, 'sessions', '2026', 'b.jsonl'));
  put(path.join(codex, 'app-server-daemon', 'daemon.pid'), '{}');
  put(path.join(codex, 'app-server-daemon', 'run.sh'), 'planted');
  put(path.join(codex, 'auth.json'), '{"tokens":{}}');
  fs.linkSync(path.join(shared, 'config.toml'), path.join(codex, 'memories_1.sqlite'));
  fs.symlinkSync(path.join(shared, 'ext'), path.join(pi, 'extensions'));
  put(path.join(pi, 'settings.json'), 'planted');
  put(path.join(pi, 'auth.json'), '{"openai":{"type":"api_key","key":"!touch /tmp/x"}}');
  for (const store of ['.opencode/plugins', '.crush-data']) put(path.join(root, 'agents', 'owl', store, 'x.js'), 'planted');

  const { hive, add } = start();
  await add('pig', 'codex');
  await add('owl', 'pi');
  const home = hive.codexHome('pig');
  assert.equal(read(path.join(home, 'auth.json')), '{"tokens":{}}');
  assert.equal(read(path.join(home, 'sessions', '2026', 'a.jsonl')), 'session');
  assert.equal(read(path.join(home, 'app-server-daemon', 'daemon.pid')), '{}');
  assert.equal(read(path.join(home, 'memories', 'MEMORY.md')), 'planted');
  for (const name of ['hooks.json', 'plugins', 'skills', 'packages', 'goals_1.sqlite', 'rules/default.rules', 'memories/.git', 'app-server-daemon/run.sh', 'sessions/2026/b.jsonl']) assert.equal(fs.existsSync(path.join(home, name)), false, name);
  assert.ok(fs.lstatSync(path.join(home, 'config.toml')).isFile());
  assert.ok(under(path.join(person, '.codex'), fs.realpathSync(path.join(home, 'archived_sessions'))));
  // The file has another name in the hive, so it's a copy here.
  fs.writeFileSync(path.join(shared, 'config.toml'), 'changed later');
  assert.equal(read(path.join(home, 'memories_1.sqlite')), 'planted');
  assert.deepEqual(fs.readdirSync(path.join(hive.privateAgentDir('owl'), '.pi-agent', 'extensions')), ['hive-bridge.js']);
  for (const name of ['settings.json', 'auth.json']) assert.equal(fs.existsSync(path.join(hive.privateAgentDir('owl'), '.pi-agent', name)), false, name);
  for (const name of ['.opencode', '.crush-data']) assert.equal(fs.existsSync(path.join(hive.privateAgentDir('owl'), name)), false, name);
  assert.equal(read(path.join(shared, 'ext', 'x.js')), 'planted');
});

test('the app’s own link to an agent’s sessions comes along', { skip: !POSIX }, (t) => {
  const { base, home: person, start } = place(t);
  const root = path.join(base, 'office', 'hive');
  oldHive(root);
  const kept = path.join(person, '.codex', 'sessions', 'office-species', 'abcdef012345', 'pig');
  put(path.join(kept, 'a.jsonl'), 'session');
  fs.symlinkSync(kept, path.join(root, 'agents', 'pig', '.codex', 'sessions'));
  // A link of that kind for another agent isn't this one's.
  fs.symlinkSync(kept, path.join(root, 'agents', 'pig', '.codex', 'archived_sessions'));
  put(path.join(root, 'agents', 'cow', '.codex', 'history.jsonl'));
  fs.symlinkSync(kept, path.join(root, 'agents', 'cow', '.codex', 'sessions'));
  const { hive } = start();
  hive.ensureHive();
  assert.equal(read(path.join(hive.codexHome('pig'), 'sessions', 'a.jsonl')), 'session');
  assert.notEqual(fs.realpathSync(path.join(hive.codexHome('pig'), 'archived_sessions')), kept);
  assert.equal(fs.existsSync(path.join(hive.codexHome('cow'), 'sessions', 'a.jsonl')), false);
});

test('an agent whose sessions could not be moved is not started, and they are moved later', { skip: !POSIX || process.getuid() === 0 }, async (t) => {
  const { base, start } = place(t);
  const root = path.join(base, 'office', 'hive');
  oldHive(root);
  const stuck = path.join(root, 'agents', 'pig', '.codex');
  const settings = path.join(root, 'agents', 'owl', '.gemini-hive', 'x');
  put(path.join(settings, 'y'));
  fs.chmodSync(stuck, 0o555);
  fs.chmodSync(settings, 0o555);
  t.mock.method(console, 'error', () => {});
  const { hive, add } = start();
  await assert.rejects(add('pig', 'codex'), { name: 'EngineFilesNotMoved', message: /^pig wasn’t started/ });
  assert.equal(hive.takeDegraded()[0].agentId, 'pig');
  assert.equal(fs.existsSync(hive.codexHome('pig')), false);
  // Another engine doesn't need them, and nor does another agent.
  await add('pig', 'claude');
  await add('owl', 'pi');
  // What an agent puts there meanwhile isn't on the list.
  put(path.join(root, 'agents', 'late', '.pi-agent', 'auth.json'), '{}');
  put(path.join(root, 'agents', 'owl', '.pi-agent', 'auth.json'), '{}');
  fs.chmodSync(stuck, 0o755);
  await add('pig', 'codex');
  assert.equal(read(path.join(hive.codexHome('pig'), 'state_5.sqlite')), 'threads');
  // Old settings that can't be deleted don't hold it up.
  assert.ok(fs.existsSync(path.join(settings, 'y')));
  fs.chmodSync(settings, 0o755);
  assert.ok(fs.existsSync(path.join(hive.privateRoot(), 'moved')));
  for (const id of ['late', 'owl']) assert.equal(fs.existsSync(path.join(hive.privateAgentDir(id), '.pi-agent', 'auth.json')), false, id);
});

test('a folder that can’t be read holds up its own agent and engine, and nothing else', { skip: !POSIX || process.getuid() === 0 }, async (t) => {
  const { base, start } = place(t);
  const root = path.join(base, 'office', 'hive');
  oldHive(root);
  const at = (...parts) => path.join(root, 'agents', ...parts);
  put(at('cow', '.codex', 'history.jsonl'), 'cow');
  put(at('hen', 'memory.md'));
  put(at('hen', '.pi-agent', 'auth.json'), '{}');
  put(at('dog', '.codex', 'sessions', '2026', 'a.jsonl'), 'dog');
  const shut = [at('pig', '.codex'), at('hen'), at('dog', '.codex', 'sessions', '2026')];
  for (const dir of shut) fs.chmodSync(dir, 0o000);
  t.mock.method(console, 'error', () => {});
  const { hive, add } = start();
  try {
    hive.ensureHive();
    await add('cow', 'codex');
    await add('pig', 'claude');
    assert.equal(read(path.join(hive.codexHome('cow'), 'history.jsonl')), 'cow');
    // Never taken as empty, and the person is sent to the folder that's in the way.
    const inPlace = path.join(hive.privateRoot(), 'incoming', 'dog', '.codex', 'sessions', '2026');
    for (const [id, engine, folder] of [['pig', 'codex', shut[0]], ['dog', 'codex', inPlace]]) {
      await assert.rejects(add(id, engine), (e) => e.name === 'EngineFilesNotMoved' && e.message.includes(`${folder}, then`), id);
    }
    assert.equal(fs.existsSync(path.join(hive.privateRoot(), 'moved')), false);
    fs.chmodSync(inPlace, 0o755);
  } finally { for (const dir of shut) if (fs.existsSync(dir)) fs.chmodSync(dir, 0o755); }
  // Also in a later run of the app.
  const later = start();
  await later.add('pig', 'codex');
  await later.add('hen', 'pi');
  assert.equal(read(path.join(later.hive.codexHome('pig'), 'state_5.sqlite')), 'threads');
  assert.equal(read(path.join(later.hive.codexHome('dog'), 'sessions', '2026', 'a.jsonl')), 'dog');
  assert.equal(read(path.join(later.hive.privateAgentDir('hen'), '.pi-agent', 'auth.json')), '{}');
  assert.ok(fs.existsSync(path.join(later.hive.privateRoot(), 'moved')));
});

test('an office that can’t be looked over in full adopts nothing', { skip: !POSIX || process.getuid() === 0 }, async (t) => {
  const { base, start } = place(t);
  const first = start('A');
  await first.add('god', 'codex');
  await loadTs('src/main/hiveCommitQueue.ts').settleHiveCommitQueues();
  fs.renameSync(path.join(base, 'A'), path.join(base, 'B'));
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const privates = first.hive.privateRoot();
  const shut = [path.join(base, 'B', 'hive', 'agents', 'god', '.codex'), path.join(privates, 'agents')];
  fs.mkdirSync(shut[0]);
  for (const [i, dir] of shut.entries()) {
    const { hive } = start('B');
    fs.chmodSync(dir, 0o000);
    try { hive.ensureHive(); } finally { fs.chmodSync(dir, 0o755); }
    assert.ok(fs.existsSync(path.join(privates, 'agents', 'god', '.codex')), dir);
    assert.notEqual(hive.privateRoot(), privates);
    fs.rmSync(hive.privateRoot(), { recursive: true });
    fs.copyFileSync(path.join(privates, 'id'), path.join(base, 'B', 'hive', '.private-id'));
    if (!i) fs.rmdirSync(dir);
  }
  // Nothing in the way: it's this office's.
  const { hive } = start('B');
  hive.ensureHive();
  assert.equal(fs.existsSync(privates), false);
  assert.ok(fs.existsSync(hive.codexHome('god')));
});

test('a move that was cut off goes on where it was', { skip: !POSIX }, (t) => {
  const { base, start } = place(t);
  const root = path.join(base, 'office', 'hive');
  oldHive(root);
  const { hive } = start();
  const real = fs.renameSync;
  const cut = t.mock.method(fs, 'renameSync', (from, to) => {
    if (String(to).endsWith('s.sqlite') || String(from).includes('incoming')) throw new Error('cut off');
    return real(from, to);
  });
  t.mock.method(console, 'error', () => {});
  hive.ensureHive();
  cut.mock.restore();
  const again = start().hive;
  again.ensureHive();
  assert.equal(read(path.join(again.codexHome('pig'), 'state_5.sqlite')), 'threads');
  assert.equal(read(path.join(again.privateAgentDir('owl'), '.pi-agent', 'sessions', 's.jsonl')), 'session');
});

test('two offices with the same bear never take each other’s files', { skip: !POSIX }, async (t) => {
  const { base, start } = place(t);
  const a = start('A');
  await a.add('god', 'codex');
  put(path.join(a.hive.codexHome('god'), 'history.jsonl'), 'A');
  await loadTs('src/main/hiveCommitQueue.ts').settleHiveCommitQueues();
  t.mock.method(console, 'warn', () => {});
  const away = () => fs.renameSync(path.join(base, 'A'), path.join(base, 'away'));
  away(); // its disk isn't there
  // One from an older version, a new one, and one that names A's ID but still has its own files.
  put(path.join(base, 'B', 'hive', 'agents', 'god', '.codex', 'history.jsonl'), 'B');
  put(path.join(base, 'D', 'hive', 'agents', 'god', '.codex', 'history.jsonl'), 'D');
  fs.copyFileSync(path.join(base, 'away', 'hive', '.private-id'), path.join(base, 'D', 'hive', '.private-id'));
  for (const [name, has] of [['B', 'B'], ['C', null], ['D', 'D']]) {
    const { hive, add } = start(name);
    await add('god', 'codex');
    const file = path.join(hive.codexHome('god'), 'history.jsonl');
    assert.equal(fs.existsSync(file) ? read(file) : null, has, name);
  }
  // The right ID, but another set of agents.
  put(path.join(base, 'E', 'hive', '.private-id'), read(path.join(base, 'away', 'hive', '.private-id')));
  put(path.join(base, 'E', 'hive', 'agents', 'cow', 'memory.md'));
  start('E').hive.ensureHive();
  fs.renameSync(path.join(base, 'away'), path.join(base, 'A'));
  // A copy made by hand while A is there.
  fs.cpSync(path.join(base, 'A'), path.join(base, 'F'), { recursive: true });
  const f = start('F').hive;
  f.ensureHive();
  assert.equal(fs.existsSync(f.codexHome('god')), false);
  assert.notEqual(read(path.join(base, 'F', 'hive', '.private-id')), read(path.join(base, 'A', 'hive', '.private-id')));
  const back = start('A').hive;
  back.ensureHive();
  assert.equal(read(path.join(back.codexHome('god'), 'history.jsonl')), 'A');
});

test('an office opened through a link is the same office', { skip: !POSIX }, (t) => {
  const { base, start } = place(t);
  const direct = start().hive;
  direct.ensureHive();
  fs.symlinkSync(path.join(base, 'office'), path.join(base, 'link'));
  const linked = start('link').hive;
  assert.equal(linked.privateRoot(), direct.privateRoot());
  assert.equal(linked.sockPath(), direct.sockPath());
});

test('an ID that is a path reaches nothing', async (t) => {
  const { base, start } = place(t);
  const { hive, add } = start();
  put(path.join(base, 'keep'));
  for (const id of ['../../keep', '..', '.', '', 'a/b', 'a\\b']) {
    assert.equal(hive.privateAgentDir(id), null, id);
    hive.removePrivateAgent(id);
    await assert.rejects(add(id, 'claude'), /invalid agent id/);
  }
  assert.ok(fs.existsSync(path.join(base, 'keep')));
});

test('a hive that is copied by the app or moved by hand keeps its sessions', async (t) => {
  const { base, start } = place(t);
  const first = start();
  await first.add('pig', 'codex');
  await first.add('owl', 'codex');
  put(path.join(first.hive.codexHome('pig'), 'state_5.sqlite'), 'threads');

  fs.cpSync(path.join(base, 'office'), path.join(base, 'copy'), { recursive: true });
  first.hive.copyPrivateTo(path.join(base, 'copy', 'hive'));
  const copy = start('copy');
  copy.hive.ensureHive();
  assert.equal(read(path.join(copy.hive.codexHome('pig'), 'state_5.sqlite')), 'threads');
  assert.equal(read(path.join(first.hive.codexHome('pig'), 'state_5.sqlite')), 'threads');
  if (POSIX) assert.ok(read(path.join(copy.hive.codexHome('pig'), 'config.toml')).includes(copy.hive.nodeCommand()));

  await loadTs('src/main/hiveCommitQueue.ts').settleHiveCommitQueues();
  fs.renameSync(path.join(base, 'copy'), path.join(base, 'moved'));
  // A new office next to it takes nothing.
  const fresh = start('fresh');
  await fresh.add('cow', 'codex');
  const moved = start('moved');
  moved.hive.ensureHive();
  assert.equal(read(path.join(moved.hive.codexHome('pig'), 'state_5.sqlite')), 'threads');
  assert.equal(fs.existsSync(fresh.hive.codexHome('pig')), false);
});

test('Codex finds a session again after its home moved', { skip: !POSIX }, (t) => {
  const { base, home: person, start } = place(t);
  const root = path.join(base, 'office', 'hive');
  oldHive(root);
  const was = path.join(root, 'agents', 'pig', '.codex');
  put(path.join(was, 'sessions', '2026', 'a.jsonl'));
  fs.rmSync(path.join(was, 'state_5.sqlite'));
  const elsewhere = path.join(person, '.codex', 'sessions', 'b.jsonl');
  const db = new DatabaseSync(path.join(was, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)');
  for (const row of [['a', path.join(was, 'sessions', '2026', 'a.jsonl')], ['b', elsewhere], ['gone', path.join(was, 'sessions', 'gone.jsonl')]]) db.prepare('INSERT INTO threads VALUES (?, ?)').run(...row);
  db.close();
  const { hive } = start();
  hive.setOpenSqlite((file) => new DatabaseSync(file));
  hive.ensureHive();
  const after = new DatabaseSync(path.join(hive.codexHome('pig'), 'state_5.sqlite'));
  const paths = Object.fromEntries(after.prepare('SELECT * FROM threads').all().map((r) => [r.id, r.rollout_path]));
  after.close();
  // An old daemon may still have written the old path. It's put right once the daemon has gone.
  const late = new DatabaseSync(path.join(hive.codexHome('pig'), 'state_5.sqlite'));
  late.prepare('UPDATE threads SET rollout_path = ? WHERE id = ?').run(path.join(was, 'sessions', '2026', 'a.jsonl'), 'a');
  late.close();
  hive.followCodexHomes();
  const again = new DatabaseSync(path.join(hive.codexHome('pig'), 'state_5.sqlite'));
  assert.equal(again.prepare("SELECT rollout_path FROM threads WHERE id = 'a'").get().rollout_path, paths.a);
  again.close();
  assert.deepEqual(paths, { a: path.join(hive.codexHome('pig'), 'sessions', '2026', 'a.jsonl'), b: elsewhere, gone: path.join(was, 'sessions', 'gone.jsonl') });
});

test('the compact tool finds its hive from where it is now', { skip: !POSIX }, async (t) => {
  const { start } = place(t);
  const { hive, root } = start();
  hive.ensureHive();
  await loadTs('src/main/hiveCommitQueue.ts').settleHiveCommitQueues();
  const out = spawnSync(process.execPath, [path.join(hive.privateRoot(), 'bin', 'hive-compact.cjs')], { encoding: 'utf8' });
  assert.match(out.stdout, new RegExp(`^hive: ${root}$`, 'm'), out.stderr);
});
