'use strict';

/** `levels` in config.json goes through normalizeLevels both ways (cost-10). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

// config.ts resolves its file through Electron's app.getPath(). Point it at a
// throwaway folder.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'md-levels-config-'));
const electron = require.resolve('electron');
require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { app: { getPath: () => userData } } };
require('./office-paths.cjs')(userData);
const { readConfig, writeConfig } = loadTs('src/main/config.ts');

test.after(() => fs.rmSync(userData, { recursive: true, force: true }));

const saved = () => JSON.parse(fs.readFileSync(path.join(userData, 'data', 'config.json'), 'utf8'));

test('levels are cleaned when written', () => {
  writeConfig({ levels: { allowed: 'everything', claude: { routine: { model: '--x', effort: 'low' } }, other: 1 } });
  assert.deepEqual(saved().levels, { allowed: 'normal', claude: { routine: { effort: 'low' } } });
});

test('a damaged "levels" edited by hand is cleaned when read', () => {
  writeConfig({});
  fs.writeFileSync(path.join(userData, 'data', 'config.json'), JSON.stringify({ ...saved(), levels: 'nonsense' }));
  assert.deepEqual(readConfig().levels, { allowed: 'normal' });
});

test('a config with no levels gets none', () => {
  const rest = { ...saved() };
  delete rest.levels;
  fs.writeFileSync(path.join(userData, 'data', 'config.json'), JSON.stringify(rest));
  assert.equal(readConfig().levels, undefined);
});
