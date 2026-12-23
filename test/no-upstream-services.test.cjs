'use strict';
// R9: the app never contacts upstream's services, and never presents itself as upstream.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'src', 'resources', 'build', 'electron-builder.yml', 'electron.vite.config.ts', 'package.json', 'package-lock.json'], { cwd: ROOT, maxBuffer: 1 << 26 })
  .toString().split('\0').filter((file) => file && fs.existsSync(path.join(ROOT, file)));
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Every match of `re`, as `file: text`, apart from the lines `allowed` accepts. */
function find(re, allowed = () => false) {
  return files.filter((file) => !/\.(png|woff2|icns|ico)$/.test(file)).flatMap((file) =>
    read(file).split('\n').filter((line) => re.test(line) && !allowed(line, file)).map((line) => `${file}: ${line.trim().slice(0, 160)}`));
}

test('no address of upstream or its analytics is left in the app', () => {
  // A comment may cite an upstream issue. The credits name the project.
  const cited = (line, file) => /^\s*(\*|\/\/)/.test(line) || file.endsWith('credits.ts');
  assert.deepEqual(find(/(?:HarnessMD|chaitanyagiri)\/munder-difflin|munderdiffl\.in/, cited), []);
  assert.deepEqual(find(/posthog/i, cited), []);
});

test('the app does not call itself Munder Difflin', () => {
  assert.deepEqual(find(/munder[ -]?difflin/i, (line, file) =>
    /munder-difflin\/hire@1/.test(line) || /^\s*(\*|\/\/)/.test(line) || file.endsWith('credits.ts') || /^copyright:/.test(line)), []);
});

test('releases are looked up in our repo', () => {
  assert.match(read('src/shared/updateState.ts'), /export const REPO = 'ginstrom\/office-species';/);
});

test('its identity is its own, so both apps can be installed', () => {
  const config = read('electron-builder.yml');
  assert.match(config, /^appId: io\.github\.ginstrom\.officespecies$/m);
  assert.match(config, /^productName: Office Species$/m);
  assert.match(config, /^ {6}- officespecies$/m);
  assert.equal(JSON.parse(read('package.json')).name, 'office-species');
});
