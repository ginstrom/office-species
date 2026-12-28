'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

test('a package takes the built app from out/, and not the pictures the demos leave there', () => {
  const config = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8');
  const files = config.slice(config.indexOf('\nfiles:'), config.indexOf('\nextraResources:'));
  assert.deepEqual(files.match(/(?<=- )out\/\S*/g), ['out/main/**', 'out/preload/**', 'out/renderer/**', 'out/phone/**']);
});
