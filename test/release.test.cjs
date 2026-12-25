'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const loadTs = require('./load-ts.cjs');
const { changesFor, packagesIn, notesFor } = require('../tools/release.cjs');

const ALL = ['Office-Species-1.2.0-linux-amd64.deb', 'Office-Species-1.2.0-linux-x86_64.AppImage', 'Office-Species-1.2.0-mac-universal.dmg'];
const LOG = '# Changelog\n\n## 1.2.0 (unreleased)\n\n- New\n\n## 1.2.0-beta\n\n- Beta\n\n## 1.1.0\n\n- Old\n';

test('a release has a Mac package and both Linux packages, or it is refused', () => {
  assert.equal(packagesIn(ALL, '1.2.0').length, 3);
  for (const missing of ALL) assert.throws(() => packagesIn(ALL.filter((n) => n !== missing), '1.2.0'), /found 0/);
  assert.throws(() => packagesIn(ALL, '1.3.0'), /found 0/);
  assert.throws(() => packagesIn([...ALL, 'Office-Species-1.2.0-linux-arm64.deb'], '1.2.0'), /found 2/);
});

test('the notes name every package and carry only their own version\'s changes', () => {
  const notes = notesFor(LOG, '1.2.0', ALL);
  for (const name of ALL) assert.ok(notes.includes(name));
  assert.match(notes, /- New/);
  assert.doesNotMatch(notes, /Beta|Old|unreleased/);
  assert.throws(() => changesFor(LOG, '1.3.0'), /says nothing about 1\.3\.0/);
});

test('the changelog has something to say about the version in package.json', () => {
  const root = path.join(__dirname, '..');
  assert.ok(changesFor(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), require('../package.json').version));
});

test('the app shows what is new from the notes, and not how to install it', () => {
  const { summarizeReleaseNotes } = loadTs('src/shared/releaseNotes.ts');
  assert.deepEqual(summarizeReleaseNotes(notesFor(LOG, '1.2.0', ALL)), ['New']);
});
