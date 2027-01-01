'use strict';
// The demo office in the phone app: made from the app's own parts, and something a phone would take from a computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const { readFromOffice, SUPPORTED_PHONE_PROTOCOL } = loadTs('src/shared/phone/protocol.ts');

test('the files are what tools/phone-demo-office.cjs writes', async () => {
  await promisify(execFile)(process.execPath, [path.join(ROOT, 'tools/phone-demo-office.cjs'), '--check'], { timeout: 60_000 });
});

for (const lang of ['en', 'ja']) {
  test(`${lang}: a phone takes each of its offices, and every one differs from the one before`, () => {
    const { now, start, then } = require(`../mobile/src/demo/${lang}.json`);
    assert.ok(then.length >= 3);
    let last = '';
    for (const snapshot of [start, ...then.map((s) => s.snapshot)]) {
      const welcome = { t: 'welcome', v: SUPPORTED_PHONE_PROTOCOL.max, time: now, can: [], n: 1, snapshot, alerts: { key: 'made-up', kinds: [], stopped: false, n: 0 } };
      assert.deepEqual(readFromOffice(welcome)?.snapshot, snapshot);
      assert.equal(snapshot.office.lang, lang);
      assert.notEqual(JSON.stringify(snapshot), last);
      last = JSON.stringify(snapshot);
      for (const job of snapshot.jobs.filter((j) => j.state === 'delivered')) {
        assert.ok(job.pieces.every((p) => p.state === 'finished'), `${job.title}: delivered with ${job.pieces.map((p) => p.state)}`);
      }
    }
    assert.deepEqual(start.needs.map((n) => n.kind), ['question', 'approval', 'terminal']);
  });
}
