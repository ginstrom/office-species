'use strict';
// The app can die after it delivered a message and before it took it out of the outbox. The next start finds the
// file again, and nobody may get it twice.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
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
  o.subjects = (id) => o.given(id).map((f) => [dir(id, 'inbox', f), dir(id, 'inbox', '.done', f)].find((p) => fs.existsSync(p))).map((p) => JSON.parse(fs.readFileSync(p, 'utf8')).subject);
  o.restart = () => { o.hive = new HiveManager(() => home, o.emit); };
  /** Routes the outbox, and dies before anything is archived: the same files are there, untouched, at the next start. */
  o.dieAfterDelivery = () => {
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => { if (String(to).includes('.sent')) throw new Error('dead'); return rename(from, to); };
    try { o.hive.routeOnce(); } finally { fs.renameSync = rename; }
    o.restart();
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

test('a copy that a power cut left empty is delivered again', async (t) => {
  const o = await floor(t);
  o.write();
  o.dieAfterDelivery();
  fs.writeFileSync(o.dir('god-1', 'inbox', o.given('god-1')[0]), '');
  o.hive.routeOnce();
  assert.deepEqual(o.subjects('god-1'), ['It is done']);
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

/** A template from long ago, sent by a copy that keeps its time. */
const COPIES = {
  'a hard link': (from, to) => fs.linkSync(from, to),
  'cp -p': (from, to) => execFileSync('cp', ['-p', from, to])
};
for (const [how, copy] of Object.entries(COPIES)) {
  test(`the same message sent twice by ${how} of an old file is two messages, also over a restart`, { skip: process.platform === 'win32' }, async (t) => {
    const o = await floor(t);
    const old = o.dir('worker-1', 'template.json');
    o.write();
    fs.renameSync(o.dir('worker-1', 'outbox', 'm.json'), old);
    fs.utimesSync(old, 1e9, 1e9);
    for (let sent = 1; sent <= 4; sent++) {
      copy(old, o.dir('worker-1', 'outbox', 'm.json'));
      if (sent > 2) o.restart();
      o.hive.routeOnce();
      assert.equal(o.given('god-1').length, sent);
    }
  });
}

test('a file that looks the same as one already archived is a message of its own', async (t) => {
  // As on a disk that keeps whole seconds and uses a file's number again, and all in one millisecond.
  const o = await floor(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const stat = fs.statSync;
  fs.statSync = (p, more) => (more?.bigint && String(p).includes('outbox') ? { ino: 7n, mtimeNs: 1n, ctimeNs: 1n, ctimeMs: 0n } : stat(p, more));
  try {
    for (let sent = 1; sent <= 2; sent++) {
      o.write();
      o.hive.routeOnce();
      assert.equal(o.given('god-1').length, sent);
    }
  } finally { fs.statSync = stat; }
});

test("a folder that can't be read holds up nobody's mail", { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const o = await floor(t);
  o.write();
  o.restart();
  for (const id of ['worker-1', 'worker-2']) fs.chmodSync(o.dir(id, 'inbox'), 0);
  try { o.hive.routeOnce(); } finally { for (const id of ['worker-1', 'worker-2']) fs.chmodSync(o.dir(id, 'inbox'), 0o755); }
  assert.equal(o.given('god-1').length, 1);
  assert.ok(fs.existsSync(o.dir('worker-1', 'outbox', '.sent', 'm.json')));
});

test('the bear hears that a broadcast missed somebody, with a copy of its own from before the crash or not', async (t) => {
  for (const crash of [true, false]) {
    const o = await floor(t);
    let up = true;
    o.emit = (channel) => channel !== 'hive:terminalHandoff' || up;
    o.restart();
    await o.hive.ensureAgent({ id: 'by-hand', name: 'by-hand', provider: 'custom', cwd: o.dir('god-1') });
    o.write({ to: 'broadcast', act: 'inform' });
    if (crash) o.dieAfterDelivery();
    up = false;
    o.hive.routeOnce();
    const subjects = o.subjects('god-1');
    assert.equal(subjects.filter((s) => s === 'It is done').length, 1, `its own copy: ${subjects}`);
    assert.equal(subjects.filter((s) => s.startsWith('[undeliverable')).length, 1, `the notice: ${subjects}`);
  }
});

test('the bear hears once of a direct message that reached nobody, also after a crash', async (t) => {
  for (const to of ['nobody', 'by-hand']) {
    const o = await floor(t);
    o.emit = (channel) => channel !== 'hive:terminalHandoff';
    o.restart();
    await o.hive.ensureAgent({ id: 'by-hand', name: 'by-hand', provider: 'custom', cwd: o.dir('god-1') });
    o.write({ to });
    o.dieAfterDelivery();
    assert.equal(o.given('god-1').length, 1, `${to}: told before the crash`);
    o.hive.routeOnce();
    const subjects = o.subjects('god-1');
    assert.equal(subjects.length, 1, `${to}: ${subjects}`);
    assert.ok(subjects[0].startsWith('[undeliverable'), subjects[0]);
  }
});

test('a message written while the app was closed is delivered, and the same words said twice are two messages', async (t) => {
  const o = await floor(t);
  o.write();
  o.restart();
  assert.equal(o.hive.routeOnce(), 1);
  assert.equal(o.given('god-1').length, 1);
  o.write();
  o.hive.routeOnce();
  assert.equal(o.given('god-1').length, 2);
});
