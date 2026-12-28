'use strict';
// Nobody is started while the office picker is up: the window that would draw them and type to them isn't there.
// Main once started the boss for queued mail then, and he ran with no card: never typed to, never seen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const { mayStartOnDemand, BOSS_BOOT_MS } = loadTs('src/shared/hivePicker.ts');
const index = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');

test('nobody is started for their mail until the office is open', () => {
  for (const state of ['starting', 'awaiting-hive-selection']) {
    for (const isGod of [true, false]) assert.equal(mayStartOnDemand({ state, openedAt: 0 }, 1e9, isGod), false, `${state} ${isGod}`);
  }
  assert.equal(mayStartOnDemand({ state: 'open', openedAt: 1000 }, 1000, false), true);
});

test('the boss is left to the window to start when the office has only just opened', () => {
  const floor = { state: 'open', openedAt: 1000 };
  assert.equal(mayStartOnDemand(floor, 1000, true), false);
  assert.equal(mayStartOnDemand(floor, 1000 + BOSS_BOOT_MS - 1, true), false);
  assert.equal(mayStartOnDemand(floor, 1000 + BOSS_BOOT_MS, true), true);
});

test('main asks before it starts anybody, whatever asked for the start', () => {
  const wake = index.slice(index.indexOf('function wakeDemand('), index.indexOf('function demandBeat('));
  assert.match(wake, /if \(!mayStartOnDemand\(floor, Date\.now\(\), [^)]*\)\) return;/);
  const start = index.slice(index.indexOf('const agentDemand = new AgentDemand('), index.indexOf('function wakeDemand('));
  assert.match(start, /start: async \(id\) => \{\s*(\/\/.*\s*)?if \(floor\.state !== 'open'\) throw/);
});

/** The window's bootstrap of the boss, run with a terminal for him already up. */
async function boot(rows) {
  const source = fs.readFileSync(path.join(ROOT, 'src/renderer/src/hooks/useHive.ts'), 'utf8');
  const out = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const any = () => new Proxy(function () {}, { get: (_t, k) => (k === '__esModule' || k === 'then' ? undefined : any()), apply: () => any() });
  const real = {
    './spawnedAgent': 'src/renderer/src/hooks/spawnedAgent.ts',
    './queueDelivery': 'src/renderer/src/hooks/queueDelivery.ts'
  };
  const agents = rows.map((r) => ({ ...r }));
  const state = {
    agents, selectedId: agents[0]?.id ?? null, setGodStatus() {},
    addAgent: (a, o) => { agents.push(a); state.added = o; },
    updateAgent: (id, p) => Object.assign(agents.find((a) => a.id === id), p)
  };
  const stubs = {
    react: { useEffect: (f) => effects.push(f), useRef: (current) => ({ current }), useCallback: (f) => f },
    '@/store/store': { useStore: Object.assign(() => undefined, { getState: () => state }) },
    '@/scene/office/castRoster': { OFFICE_CAST: [], DEFAULT_CHARACTER: 'gibbon' },
    '@/i18n': { default: { t: (k) => k }, __esModule: true }
  };
  const require_ = (request) => {
    if (request in stubs) return stubs[request];
    if (request in real) return loadTs(real[request]);
    if (request.startsWith('../../../shared/')) return loadTs(`src/shared/${request.slice('../../../shared/'.length)}.ts`);
    if (request.startsWith('@shared/')) return loadTs(`src/shared/${request.slice('@shared/'.length)}.ts`);
    return any();
  };
  const effects = [];
  const spawned = [];
  global.window = {
    cth: {
      listPtys: async () => [{ id: 'pty-god' }],
      hiveRegistry: async () => ({ agents: { god: { name: 'Lumbear' } } }),
      spawnPty: async (o) => { spawned.push(o); return { ok: true }; }
    }
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out)(mod, mod.exports, require_);
  mod.exports.useHive({ onboardingComplete: true, harnessHome: '/office' });
  const bootstrap = effects.filter((f) => f.toString().includes('setGodStatus'));
  assert.ok(bootstrap.length, 'the bootstrap effect');
  const timeout = global.setTimeout;
  let later;
  global.setTimeout = (f) => { later = f; return 0; };
  try { bootstrap[0](); } finally { global.setTimeout = timeout; }
  await later();
  delete global.window;
  return { agents, spawned, state };
}

test('a boss already running with no card gets one when the office opens', async () => {
  const worker = { id: 'pig', ptyId: 'pty-pig' };
  const { agents, spawned, state } = await boot([worker]);
  assert.equal(spawned.length, 0);
  const god = agents.find((a) => a.id === 'god');
  assert.ok(god, 'his card');
  assert.equal(god.isGod, true);
  assert.equal(god.ptyId, 'pty-god');
  assert.equal(god.name, 'Lumbear');
  assert.equal(god.character, 'bear');
  assert.deepEqual(state.added, { keepSelection: true });
});

test('a boss already running with his card is left as he is', async () => {
  const { agents } = await boot([{ id: 'god', ptyId: 'pty-god', isGod: true, name: 'kept' }]);
  assert.deepEqual(agents.map((a) => a.name), ['kept']);
});

/** Main's own record of the floor: the report from a window, and what a window's close does to it. */
function mainFloor() {
  const from = index.indexOf('const floor: {');
  const report = index.slice(from, index.indexOf('/** Build + write the live fleet snapshot', from));
  const code = ts.transpileModule(report, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let on;
  const told = { refresh: 0 };
  const made = new Function('ipcMain', 'isFloorState', 'hive', 'attention', 'writeFleetSnapshot', `${code}\nreturn { floor, floorWindowClosed };`)(
    { on: (_c, f) => { on = f; } }, loadTs('src/shared/hivePicker.ts').isFloorState,
    { enabled: () => false }, { refresh: () => { told.refresh++; } }, () => {});
  return { ...made, told, says: (id, state) => on({ sender: { id } }, state) };
}

test('the office is shut again when the last window showing it closes, though the app runs on', () => {
  const main = mainFloor();
  main.says(1, 'open');
  main.says(2, 'open');
  main.floorWindowClosed(1);
  assert.equal(main.floor.state, 'open');
  const before = main.told.refresh;
  main.floorWindowClosed(2);
  assert.equal(main.floor.state, 'awaiting-hive-selection');
  assert.equal(main.told.refresh, before + 1);
  main.says(3, 'open');
  assert.equal(main.floor.state, 'open');
});

test('closing a window that never reported the floor changes nothing', () => {
  const main = mainFloor();
  main.floorWindowClosed(9);
  assert.equal(main.floor.state, 'starting');
  main.says(1, 'open');
  main.floorWindowClosed(9);
  assert.equal(main.floor.state, 'open');
});

test('a window that closes is counted out', () => {
  const closed = index.slice(index.indexOf("win.on('closed', () => {"));
  assert.match(closed.slice(0, 900), /floorWindowClosed\(wcId\);/);
});
