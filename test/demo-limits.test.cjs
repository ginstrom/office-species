'use strict';
// A demo that hangs says what it was waiting for, and ends (tools/limits.cjs).

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const { within } = require('../tools/limits.cjs');

const never = new Promise(() => {});
const script = (body) => spawnSync(process.execPath, ['-e', `const { runLimit } = require(${JSON.stringify(path.join(__dirname, '../tools/limits.cjs'))}); ${body}`], { encoding: 'utf8', timeout: 20_000 });

test('a wait that never ends fails, and says what it was for', async () => {
  await assert.rejects(within('the picture', never, 20), /timed out after 0\.02 s waiting for the picture/);
});

test('a wait that ends in time gives its answer, or its own failure', async () => {
  assert.equal(await within('it', Promise.resolve(7), 1000), 7);
  await assert.rejects(within('it', Promise.reject(new Error('its own')), 1000), /its own/);
});

test('a run past its limit ends with a failure, the last step named, and its exit handlers run', () => {
  const { status, stderr, stdout } = script(`
    process.on('exit', () => console.log('cleaned up'));
    setInterval(() => {}, 1000);
    runLimit('the demo', 200).at('the second page');`);
  assert.equal(status, 1);
  assert.match(stderr, /the demo was stopped after 0\.2 s, its limit\. It was at: the second page/);
  assert.match(stdout, /cleaned up/);
});

test('a limit that is not reached does not keep the run going', () => {
  assert.equal(script(`runLimit('the demo', 60_000)`).status, 0);
});
