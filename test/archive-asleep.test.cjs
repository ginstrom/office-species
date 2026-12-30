'use strict';
// An agent archived while it is asleep has no terminal to end, so nothing told the registry, and the bear
// went on seeing it as available (#69).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { writeFleet } = loadTs('src/core/fleet.ts');
const { archivedOnlyByCard } = loadTs('src/shared/agentLive.ts');

async function office(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-asleep-'));
  const hive = new HiveManager(() => home);
  t.after(() => removeHive(home, hive));
  await hive.ensureAgent({ id: 'god', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  for (const id of ['pig', 'frog']) await hive.ensureAgent({ id, name: id, provider: 'claude', cwd: home });
  const listed = () => {
    writeFleet({
      hive, telemetry: { snapshot: () => ({ usage: [], spans: {} }) }, costTotals: { refresh() {}, usdFor: () => 0 },
      breaker: { levelFor: () => 'ok' }, hookHealth: () => null, contextFor: () => undefined, floor: () => 'started'
    });
    return JSON.parse(fs.readFileSync(path.join(hive.root(), 'fleet.json'), 'utf8')).agents.map((a) => a.id);
  };
  return { home, hive, listed };
}

test('the bear is shown who sleeps, and nobody who is archived, asleep or not', async (t) => {
  const { hive, home, listed } = await office(t);
  hive.setSleeping('pig', true);
  hive.setSleeping('frog', true);
  assert.deepEqual(listed(), ['god', 'pig', 'frog']);
  hive.setArchived('pig', true);
  assert.deepEqual(listed(), ['god', 'frog']);
  hive.send({ to: 'pig', act: 'request', subject: 'Work', body: 'go' }, 'god');
  assert.match(hive.inbox('god')[0].subject, /no one is there to answer/, 'a request to it is answered at once');
  // Reopened: it starts again under its own id.
  await hive.ensureAgent({ id: 'pig', name: 'pig', provider: 'claude', cwd: home });
  assert.deepEqual(listed(), ['god', 'pig', 'frog']);
  assert.deepEqual([hive.registry().agents.pig.archived, hive.registry().agents.pig.sleeping], [false, false]);
});

test('who was archived by the card alone: not the bear, not one reopened, not one the registry has right or never had', () => {
  const agents = { god: { archived: false }, left: { archived: false }, right: { archived: true }, back: { archived: false }, waits: {}, floor: {} };
  const card = (id) => ({ id });
  const roster = {
    agents: [card('god'), card('back'), card('floor')], restorable: [card('waits')],
    archived: [card('god'), card('left'), card('left'), card('right'), card('back'), card('waits'), card('unknown'), card('constructor'), null, { id: 5 }]
  };
  assert.deepEqual(archivedOnlyByCard(agents, 'god', roster), ['left']);
  for (const none of [null, {}, { archived: 'no' }]) assert.deepEqual(archivedOnlyByCard(agents, 'god', none), []);
});

function archiving(over = {}) {
  const did = [];
  const cth = {
    killPty: async (id) => { did.push(['kill', id]); return { ok: true }; },
    hiveSetArchived: async (id, on) => { did.push(['registry', id, on]); return { ok: true }; }, ...over
  };
  const { endAndArchive } = loadTs('src/renderer/src/hooks/archiveAgent.ts', {
    '@/components/terminalPool': { disposeTerminal: (id) => did.push(['dispose', id]) },
    '@/store/store': { useStore: { getState: () => ({ archiveAgent: (id) => did.push(['card', id]) }) } }
  });
  globalThis.window = { cth };
  return { did, endAndArchive };
}

test('archiving tells the registry, with a terminal or without one', async (t) => {
  t.after(() => { delete globalThis.window; });
  const awake = archiving();
  await awake.endAndArchive({ id: 'pig', ptyId: 'pty-pig' });
  assert.deepEqual(awake.did, [['kill', 'pty-pig'], ['dispose', 'pty-pig'], ['registry', 'pig', true], ['card', 'pig']]);
  const none = archiving();
  await none.endAndArchive({ id: 'pig' });
  assert.deepEqual(none.did, [['registry', 'pig', true], ['card', 'pig']]);
});

test('a registry that can\'t be told doesn\'t keep the card on the floor', async (t) => {
  t.after(() => { delete globalThis.window; });
  t.mock.method(console, 'error', () => {});
  const { did, endAndArchive } = archiving({ hiveSetArchived: async () => { throw new Error('no'); } });
  await endAndArchive({ id: 'pig' });
  assert.deepEqual(did, [['card', 'pig']]);
});
