'use strict';
// A new install asks before it acts. Upstream's starts in auto mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'office-ask-first-'));
const real = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
process.env.HOME = process.env.USERPROFILE = home;
assert.equal(os.homedir(), home, 'refusing to run against the real home');
const electron = require.resolve('electron');
require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { app: { getPath: () => path.join(home, 'data') } } };
test.after(() => {
  for (const [name, value] of Object.entries(real)) value === undefined ? delete process.env[name] : (process.env[name] = value);
  fs.rmSync(home, { recursive: true, force: true });
});

require('./office-paths.cjs')(path.join(home, 'data'));
const { readConfig, ensureClaudePermissionsAccepted } = loadTs('src/main/config.ts');
const { buildWorkerLaunch } = loadTs('src/main/workerLaunch.ts');
const source = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
const claudeSettings = path.join(home, '.claude', 'settings.json');

test('with no config on file, auto mode is off', () => {
  assert.equal(readConfig().autoMode, false);
});

test('first-run setup starts with it off, and Settings reads a missing value as off', () => {
  assert.match(source('renderer/src/components/OnboardingWizard.tsx'), /\[autoMode, setAutoMode\] = useState<boolean>\(false\)/);
  assert.match(source('renderer/src/components/SettingsModal.tsx'), /useState<boolean>\(cfgX\.autoMode === true\)/);
});

test('a worker started that way gets no bypass flag', () => {
  const { args = [], command = '' } = buildWorkerLaunch({ requestProvider: 'claude', defaultCommand: 'claude', autoMode: readConfig().autoMode });
  assert.doesNotMatch([command, ...args].join(' '), /bypass|dangerously/i);
});

test("asking first leaves the warning in the user's own Claude settings alone, and still trusts the folder", () => {
  ensureClaudePermissionsAccepted('/w', false);
  assert.equal(fs.existsSync(claudeSettings), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).projects['/w'].hasTrustDialogAccepted, true);
  ensureClaudePermissionsAccepted('/w', true);
  assert.equal(JSON.parse(fs.readFileSync(claudeSettings, 'utf8')).skipDangerousModePermissionPrompt, true);
  assert.match(source('core/spawnAgent.ts'), /ensureClaudePermissionsAccepted\(opts\.cwd, readConfig\(\)\.autoMode === true\)/);
});

test('Claude and Codex are told to ask, because neither does so by default', () => {
  const { argsWithAskFirstFlag: ask } = loadTs('src/shared/askFirst.ts');
  assert.deepEqual(ask(['--model', 'm'], false, 'claude'), ['--model', 'm', '--permission-mode', 'default']);
  assert.deepEqual(ask([], false, 'codex'), ['-a', 'on-request', '-s', 'read-only']);
  assert.deepEqual(ask([], true, 'claude'), []);
  assert.deepEqual(ask([], false, 'grok'), []);
  // A choice the user typed is kept.
  for (const [args, engine] of [[['--permission-mode', 'plan'], 'claude'], [['--dangerously-skip-permissions'], 'claude'], [['--full-auto'], 'codex'], [['--yolo'], 'codex'], [['--approve-for-me'], 'codex']]) {
    assert.deepEqual(ask(args, false, engine), args);
  }
  assert.match(source('core/spawnAgent.ts'), /opts\.args = argsWithAskFirstFlag\(/);
});

test('the orchestrator is told that approval prompts are for the human', async () => {
  const { APPROVALS_BRIEF } = loadTs('src/shared/askFirst.ts');
  const { HiveManager } = loadTs('src/main/hive.ts');
  const hive = new HiveManager(() => path.join(home, 'office'));
  const { args } = await hive.ensureAgent({ id: 'god', name: 'Bear', provider: 'claude', cwd: home, isGod: true });
  assert.ok(args.join('\n').includes(APPROVALS_BRIEF));
  assert.doesNotMatch(args.join('\n'), /no approval queue/i);
  const boot = source('renderer/src/hooks/useHive.ts');
  assert.match(boot, /keep everyone unblocked\. \$\{APPROVALS_BRIEF\}/);
  assert.doesNotMatch(boot, /no approval queue/i);
});
