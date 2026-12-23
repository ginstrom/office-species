'use strict';
// Signed out, `agy -p /usage` opens a Google sign in page. The limits check must not get that far.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { askAgyUsage } = loadTs('src/main/usageLimits.ts');

/** A stand-in agy that notes what it was asked, and is signed in or not. */
function fakeAgy(t, signedIn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-agy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'agy');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$1" >> "${dir}/asked"\n[ "$1" = models ] && exit ${signedIn ? 0 : 1}\necho usage\n`, { mode: 0o755 });
  return { ask: () => askAgyUsage(bin, { PATH: process.env.PATH }, dir), asked: () => fs.readFileSync(path.join(dir, 'asked'), 'utf8').trim().split('\n') };
}

const skip = process.platform === 'win32';

test('a signed out agy is never asked for its usage', { skip }, async (t) => {
  const agy = fakeAgy(t, false);
  assert.equal(await agy.ask(), null);
  assert.deepEqual(agy.asked(), ['models']);
});

test('a signed in agy still is', { skip }, async (t) => {
  const agy = fakeAgy(t, true);
  assert.equal(await agy.ask(), 'usage\n');
  assert.deepEqual(agy.asked(), ['models', '-p']);
});
