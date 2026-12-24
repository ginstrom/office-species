'use strict';
// The office map has to hold everything that the scene looks up by name or place.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const map = JSON.parse(read('assets/maps/office.tmj'));
const tiles = JSON.parse(read('assets/tiles/office.tiles.json')).sprites;
const tileset = JSON.parse(read('assets/tiles/office.tsj'));

/** Load floor.ts as the bundler would, with its asset imports resolved. */
function loadFloor() {
  const js = ts.transpileModule(read('src/renderer/src/theme/floor.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'exports', js)((request) => {
    const [, file, query] = request.match(/^@assets\/([^?]+)(?:\?(\w+))?$/);
    if (query === 'url') return { __esModule: true, default: file };
    const text = read(`assets/${file}`);
    return { __esModule: true, default: query === 'raw' ? text : JSON.parse(text) };
  }, module.exports);
  return module.exports;
}
const floor = loadFloor();
const registry = read('src/renderer/src/scene/office/themeRegistry.ts');
const names = (key) => {
  // From the key to the next key at the same depth.
  const list = registry.slice(registry.indexOf(`\n  ${key}: [`) + 1).split(/\n  (?=\w)/)[0];
  return [...list.matchAll(/'((?:desk|pc|cafe)-[^']+)'/g)].map((m) => m[1]);
};
const SEATS = [...names('primarySeatNames'), ...floor.BASEMENT_SEATS];
const CAFE = [...names('cafeSeatNames'), ...names('cafeStands')];

const layer = (name) => map.layers.find((l) => l.name === name);
const at = (name, x, y) => layer(name).data[y * map.width + x];
const spawn = new Map(layer('spawn-points').objects.map((o) => [o.name, { x: o.x / 16, y: o.y / 16 }]));

// As TiledMapRenderer does it: a desk seat can be walked onto, whatever is under it.
const seats = new Set([...spawn].filter(([n]) => /^(desk-|pc-|warroom-|entrance)/.test(n)).map(([, p]) => `${p.x},${p.y}`));
const walkable = (x, y) => x >= 0 && y >= 0 && x < map.width && y < map.height && (seats.has(`${x},${y}`) || at('collision', x, y) === 0);

const reached = new Set();
for (const queue = [spawn.get('entrance')]; queue.length;) {
  const { x, y } = queue.pop();
  if (reached.has(`${x},${y}`) || !walkable(x, y)) continue;
  reached.add(`${x},${y}`);
  queue.push({ x: x + 1, y }, { x: x - 1, y }, { x, y: y + 1 }, { x, y: y - 1 });
}

test('it is the size that the scene frames, and drawn only with our tiles', () => {
  assert.deepEqual([map.width, map.height, map.tilewidth, map.tileheight], [34, 22, 16, 16]);
  assert.deepEqual(map.tilesets, [{ firstgid: 1, source: '../tiles/office.tsj' }]);
  for (const l of map.layers.filter((each) => each.data)) {
    assert.equal(l.data.length, map.width * map.height, l.name);
    assert.ok(l.data.every((gid) => gid >= 0 && gid <= tileset.tilecount), l.name);
  }
});

test('everyone can walk from the door to every desk, seat and errand', () => {
  assert.equal(SEATS.length, 19);
  assert.equal(CAFE.length, 6);
  const { trayStand, machineStand, sinkStand } = floor.FLOOR_COFFEE;
  const places = [
    ...[...SEATS, ...CAFE].map((name) => [name, spawn.get(name)]),
    ...floor.FLOOR_ERRANDS.map((e) => [`${e.kind} errand`, e.stand]),
    ['tray', trayStand], ['machine', machineStand], ['sink', sinkStand],
    // OfficeFloor.tsx: PIN_STAND, TAKE_STAND and ARCHIVE_STAND.
    ['pin', { x: 8, y: 11 }], ['take', { x: 9, y: 11 }], ['archive', { x: 12, y: 11 }]
  ];
  assert.deepEqual(places.filter(([, p]) => !p || !reached.has(`${p.x},${p.y}`)).map(([name]) => name), []);
});

test('every desk has a monitor that can switch on', () => {
  const [tl] = floor.FLOOR_MONITOR.onGids;
  assert.equal(floor.FLOOR_MONITOR.offTopLeftGid, 1 + tiles.desk_off.frames.main[0][0]);
  assert.deepEqual(tl, [1 + tiles.desk_on.frames.main[0][0], 0, 0]);
  assert.equal(floor.FLOOR_MONITOR.onGids.length, 4);
  for (const name of SEATS) {
    const seat = spawn.get(name);
    assert.equal(at('furniture-above', seat.x, seat.y - 2), floor.FLOOR_MONITOR.offTopLeftGid, name);
    assert.equal(walkable(seat.x, seat.y - 1), false, `${name} faces its desk`);
  }
});

test('an errand faces the thing it is about', () => {
  const step = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  for (const { kind, stand, facing } of floor.FLOOR_ERRANDS) {
    const [dx, dy] = step[facing];
    assert.equal(walkable(stand.x + dx, stand.y + dy), false, `${kind} at ${stand.x},${stand.y}`);
  }
});

test('the boardroom and the cafeteria are marked', () => {
  assert.deepEqual(layer('zones').objects.map((o) => o.name).sort(), ['boardroom', 'cafeteria']);
});
