'use strict';
// The cast is animals, each has every picture the scene asks for, and the bear
// runs the office.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const { SPECIES, SPECIES_INFO, ORCHESTRATOR, DEFAULT_SPECIES, isSpecies, speciesOf } = loadTs('src/shared/species.ts');
const { DEFAULT_GOD_NAME } = loadTs('src/shared/godIdentity.ts');
const { agentFromSpawned } = loadTs('src/renderer/src/hooks/spawnedAgent.ts');
const sprites = JSON.parse(read('assets/sprites/sprites.json'));
const look = read('src/renderer/src/theme/cast.ts');

const CAST = SPECIES.map((name) => ({ name, displayName: SPECIES_INFO[name].displayName }));
const spawned = (rec) => agentFromSpawned({ ptyId: 'p', cwd: '/w', command: 'claude', ...rec }, CAST, DEFAULT_SPECIES, 'god', 1);

test('every species has a standing and two walking pictures, front and back, at the size the scene expects', () => {
  const [w, h] = ['SPRITE_W', 'SPRITE_H'].map((name) => Number(look.match(new RegExp(`${name} = (\\d+)`))[1]));
  for (const id of SPECIES) {
    assert.deepEqual(sprites[id]?.size, [w, h], id);
    for (const frame of ['front_0', 'front_1', 'front_2', 'back_0', 'back_1', 'back_2']) {
      assert.ok(fs.existsSync(path.join(ROOT, 'assets/sprites', `${id}__${frame}.png`)), `${id} ${frame}`);
    }
  }
});

test('names are all different, because a typed name picks a character', () => {
  assert.equal(new Set(CAST.map((c) => c.displayName.toLowerCase())).size, SPECIES.length);
});

test('the bear runs the office, under his own name', () => {
  assert.equal(ORCHESTRATOR, 'bear');
  assert.equal(DEFAULT_GOD_NAME, SPECIES_INFO.bear.displayName);
  assert.match(read('src/renderer/src/scene/office/castRoster.ts'), /HIREABLE_CAST = OFFICE_CAST\.filter\(\(c\) => c\.name !== ORCHESTRATOR\)/);
});

test('the orchestrator is a bear even after being renamed', () => {
  assert.equal(spawned({ id: 'god', name: 'Hamilton' }).character, 'bear');
});

test('a worker is drawn as the character asked for, then the one it is named after, then the default', () => {
  assert.equal(spawned({ id: 'w', name: 'Hamilton', character: 'frog' }).character, 'frog');
  assert.equal(spawned({ id: 'w', name: 'Hamilton' }).character, 'pig');
  assert.equal(spawned({ id: 'w', name: 'Zed', character: 'pam' }).character, DEFAULT_SPECIES);
});

test('a character from upstream is not a species, but its boss on file becomes the bear', () => {
  for (const id of ['jim', 'custom:abc', 'preset:3', '', 'toString']) assert.equal(speciesOf(id), undefined, id);
  assert.equal(isSpecies('michael'), false);
  assert.equal(speciesOf('michael'), 'bear');
});

test('saying "Michael" means Michael Colton, and "bear" means the boss', async () => {
  const { voiceAction, voiceCancel } = loadTs('src/main/realtimeActions.ts');
  const agents = { god: { name: DEFAULT_GOD_NAME, isGod: true }, 'colt-1': { name: SPECIES_INFO.colt.displayName } };
  const deps = { hiveEnabled: () => true, hiveLog: () => {}, hiveRegistry: () => ({ godId: 'god', agents }) };
  for (const [target, id] of [['Michael', 'colt-1'], ['bear', 'god']]) {
    const { needsConfirm, spoken } = await voiceAction(deps, { verb: 'ping', target, message: 'hi' });
    await voiceCancel();
    assert.equal(needsConfirm, true);
    assert.ok(spoken.includes(agents[id].name), spoken);
  }
});

test('the picker offers no avatars drawn from human parts', () => {
  assert.doesNotMatch(read('src/renderer/src/components/CharacterPicker.tsx'), /presetAvatarId|customAvatarId|s\.avatars/);
});

test('the floor never says the name of a line that has not been written', () => {
  // Only the lines that exist may be passed to t() directly.
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  const spoken = [...read('src/renderer/src/scene/office/OfficeFloor.tsx').matchAll(/showThought\(t\(([^)]*)\)/g)].map((m) => m[1]);
  const fixed = spoken.filter((arg) => arg.startsWith("'")).map((arg) => arg.slice(1, -1));
  assert.ok(fixed.length > 0);
  for (const key of fixed) assert.equal(typeof key.split('.').reduce((o, k) => o?.[k], en), 'string', key);
  assert.deepEqual(spoken.filter((arg) => !arg.startsWith("'")), ['key, vars ?? {}'], 'use say()');
});
