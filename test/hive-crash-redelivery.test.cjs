'use strict';
// The app can die after it delivered a message and before it took it out of the outbox. The next start finds the
// file again, and nobody may get it twice.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-crash-redelivery-'));
  t.after(() => removeHive(home));
  const o = { hive: new HiveManager(() => home) };
  await o.hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  for (const id of ['worker-1', 'worker-2']) await o.hive.ensureAgent({ id, name: id, provider: 'claude', cwd: home });
  const dir = (id, ...more) => path.join(home, 'hive', 'agents', id, ...more);
  const names = (...at) => (fs.existsSync(dir(...at)) ? fs.readdirSync(dir(...at)).filter((f) => f.endsWith('.json')) : []);
  o.dir = dir;
  /** Every copy an agent was ever given, read or not. */
  o.given = (id) => [...names(id, 'inbox'), ...names(id, 'inbox', '.done')];
  o.write = (msg, name = 'm.json') => fs.writeFileSync(dir('worker-1', 'outbox', name), JSON.stringify({ to: 'god', act: 'done', subject: 'It is done', body: 'All of it.', ...msg }));
  /** Routes the file, and dies before it's archived: the same file is in the outbox when the app starts again. */
  o.dieAfterDelivery = () => {
    const file = dir('worker-1', 'outbox', 'm.json');
    fs.linkSync(file, `${file}.kept`);
    assert.equal(o.hive.routeOnce(), 1);
    fs.rmSync(dir('worker-1', 'outbox', '.sent', 'm.json'));
    fs.renameSync(`${file}.kept`, file);
    o.hive = new HiveManager(() => home);
  };
  return o;
}

test('a message delivered before a crash is not delivered again', async (t) => {
  const o = await floor(t);
  o.write();
  o.dieAfterDelivery();
  const [first] = o.given('god-1');
  assert.equal(o.hive.routeOnce(), 1, 'it leaves the outbox');
  assert.deepEqual(o.given('god-1'), [first]);
  const sent = JSON.parse(fs.readFileSync(o.dir('worker-1', 'outbox', '.sent', 'm.json'), 'utf8'));
  assert.equal(`${sent.id}.json`, first, 'the archive holds the id that was delivered');
});

test('nor when it has been read since', async (t) => {
  const o = await floor(t);
  o.write();
  o.dieAfterDelivery();
  const [first] = o.given('god-1');
  fs.mkdirSync(o.dir('god-1', 'inbox', '.done'), { recursive: true });
  fs.renameSync(o.dir('god-1', 'inbox', first), o.dir('god-1', 'inbox', '.done', first));
  o.hive.routeOnce();
  assert.deepEqual(o.given('god-1'), [first]);
});

test('whoever it had not reached yet still gets it', async (t) => {
  const o = await floor(t);
  o.write({ to: 'broadcast', act: 'inform' });
  o.dieAfterDelivery();
  const [first] = o.given('god-1');
  assert.deepEqual(o.given('worker-2'), [first]);
  fs.rmSync(o.dir('worker-2', 'inbox', first));
  o.hive.routeOnce();
  assert.deepEqual([o.given('god-1'), o.given('worker-2')], [[first], [first]]);
});

test('a message written while the app was closed is delivered, and the same words said twice are two messages', async (t) => {
  const o = await floor(t);
  o.write();
  o.hive = new HiveManager(() => path.dirname(path.dirname(path.dirname(o.dir('god-1')))));
  assert.equal(o.hive.routeOnce(), 1);
  assert.equal(o.given('god-1').length, 1);
  o.write();
  o.hive.routeOnce();
  assert.equal(o.given('god-1').length, 2);
});
