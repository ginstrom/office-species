'use strict';
/** Our files are in `userData/data`, apart from Chromium's, and the logs are where each system expects them (#54). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const useOfficePaths = require('./office-paths.cjs');

const { logsFolder } = loadTs('src/core/paths.ts');
const { readConfig, writeConfig } = loadTs('src/main/config.ts');
const { claimFloorNumber } = loadTs('src/main/floorNumber.ts');
const { readStartupGraphicsMode } = loadTs('src/main/graphics.ts');

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-data-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a fresh install keeps its settings in the data folder only', (t) => {
  const user = folder(t);
  useOfficePaths(user);
  writeConfig({ language: 'en' });
  assert.deepEqual(fs.readdirSync(user), ['data']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(user, 'data', 'config.json'), 'utf8')).language, 'en');
});

test('settings an older version left beside it are neither read nor changed', (t) => {
  const user = folder(t);
  useOfficePaths(user);
  const old = JSON.stringify({ onboardingComplete: true, language: 'en', graphicsMode: 'cpu' });
  fs.writeFileSync(path.join(user, 'config.json'), old);
  assert.equal(readConfig().onboardingComplete, false);
  assert.equal(readStartupGraphicsMode(user), 'auto');
  writeConfig({ language: 'ja' });
  assert.equal(fs.readFileSync(path.join(user, 'config.json'), 'utf8'), old);
});

test('the graphics mode is read from the data folder', (t) => {
  const user = folder(t);
  useOfficePaths(user);
  writeConfig({ graphicsMode: 'cpu' });
  assert.equal(readStartupGraphicsMode(user), 'cpu');
});

test('the floors\' numbers are in the main install\'s data folder', (t) => {
  const user = folder(t);
  useOfficePaths(user);
  const floor = path.join(user, 'floors', '0123456789ab');
  assert.equal(claimFloorNumber(user, { floor: false, dataDir: user, pid: 1 }, () => true), 1);
  assert.equal(claimFloorNumber(user, { floor: true, dataDir: floor, pid: 2 }, () => true), 2);
  assert.deepEqual(fs.readdirSync(user), ['data']);
});

test('logs: a Mac has one place for them, with a folder for each floor. Elsewhere they are beside the data', () => {
  const at = { userData: '/u/floors/0123456789ab', appLogs: () => '/Library/Logs/office-species', ownFolder: false };
  assert.equal(logsFolder({ ...at, platform: 'darwin', floor: false }), '/Library/Logs/office-species');
  assert.equal(logsFolder({ ...at, platform: 'darwin', floor: true }), path.join('/Library/Logs/office-species', 'floors', '0123456789ab'));
  assert.equal(logsFolder({ ...at, platform: 'linux', floor: true }), path.join('/u/floors/0123456789ab', 'logs'));
  // A development run with a folder of its own must not write in the person's logs.
  assert.equal(logsFolder({ ...at, platform: 'darwin', floor: false, ownFolder: true }), path.join('/u/floors/0123456789ab', 'logs'));
});

test('no store asks for Chromium\'s folder', () => {
  const src = path.join(__dirname, '..', 'src');
  const found = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|cjs)$/.test(f))
    .filter((f) => /join\(\s*(app\.getPath\('userData'\)|officePaths\(\)\.userData\(\))/.test(fs.readFileSync(path.join(src, f), 'utf8')));
  assert.deepEqual(found, []);
});
