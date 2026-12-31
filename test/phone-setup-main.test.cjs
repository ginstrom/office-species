'use strict';
/** What main does for the guided phone setup: NetBird, how far the phone has got, and the test alert. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { lookForNetBird } = loadTs('src/main/phone/netbird.ts');
const { createSignals } = loadTs('src/main/phone/signals.ts');
const { createPhone } = loadTs('src/main/phone/index.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { makeChain } = loadTs('src/main/phone/cert.ts');
const { openSetupPage } = loadTs('src/main/phone/setupPage.ts');

// ── NetBird ──────────────────────────────────────────────────────────────────

const netbird = (out, o = {}) => lookForNetBird({ platform: 'darwin', exists: () => true, run: async () => { if (out instanceof Error) throw out; return out; }, ...o });

test('NetBird: connected, with its address and nothing else it said', async () => {
  const said = JSON.stringify({ daemonStatus: 'Connected', netbirdIp: '100.99.1.2/16', peers: { details: [{ fqdn: 'secret-laptop' }] } });
  assert.deepEqual(await netbird(said), { state: 'connected', address: '100.99.1.2' });
});

test('NetBird: there but not connected, or saying something else, is only installed', async () => {
  for (const out of ['', 'not json', 'null', '{}', '{"daemonStatus":"NeedsLogin","netbirdIp":""}', '{"daemonStatus":"Connecting","netbirdIp":"100.99.1.2/16"}', '{"daemonStatus":"Connected","netbirdIp":7}', new Error('timed out')]) {
    assert.deepEqual(await netbird(out), { state: 'installed' }, String(out));
  }
});

test('NetBird: looked for only where it is installed, and run only to ask how it is', async () => {
  const asked = [];
  const run = async (...a) => { asked.push(a); return '{}'; };
  assert.deepEqual(await netbird('', { exists: () => false, run }), { state: 'missing' });
  assert.deepEqual(await netbird('', { platform: 'win32', run }), { state: 'missing' });
  assert.deepEqual(asked, []);
  await netbird('', { platform: 'linux', run, exists: (f) => f === '/usr/bin/netbird' });
  assert.deepEqual(asked, [['/usr/bin/netbird', ['status', '--json']]]);
});

// ── How far the phone has got ────────────────────────────────────────────────

function signals(paired = []) {
  const env = { changes: 0 };
  env.s = createSignals({ paired: (a) => paired.includes(a), changed: () => env.changes++ });
  return env;
}

test('signals count only while the setup is open, once each', () => {
  const { s, ...env } = signals();
  s.note('page', '10.0.0.2');
  assert.deepEqual(s.seen(), []);
  s.open();
  s.note('page', '::ffff:10.0.0.2');
  s.note('page', '10.0.0.2');
  s.note('file', '10.0.0.2');
  assert.deepEqual(s.seen(), ['page', 'file']);
  s.close();
  assert.deepEqual(s.seen(), []);
  assert.equal(env.changes, 0);
});

test('signals from a paired phone, or from another one than opened the page, don\'t count', () => {
  const { s } = signals(['10.0.0.9']);
  s.open();
  s.note('trusted', '10.0.0.9');
  s.note('page', '10.0.0.2');
  s.note('trusted', '10.0.0.3');
  assert.deepEqual(s.seen(), ['page']);
  // Another phone opens the page: it starts from there.
  s.note('page', '10.0.0.3');
  s.note('trusted', '10.0.0.3');
  assert.deepEqual(s.seen(), ['page', 'trusted']);
});

test('the setup page says when it is opened and when the certificate is asked for', async (t) => {
  const seen = [];
  const page = await openSetupPage({ bind: '127.0.0.1', name: '127.0.0.1', root: Buffer.from((await makeChain('127.0.0.1', Date.now())).root), lang: () => 'en', text: (k) => k, log() {}, seen: (what) => seen.push(what), ports: [0] });
  t.after(() => page.close());
  const get = (at) => fetch(`http://127.0.0.1:${page.port}${at}`).then((r) => r.status);
  assert.equal(await get('/nothing'), 404);
  assert.deepEqual(seen, []);
  const shown = await (await fetch(`http://127.0.0.1:${page.port}/ios`)).text();
  assert.match(shown, /labels\.trustSettings/);
  assert.doesNotMatch(shown, /<script|<img/);
  await get('/office-species.mobileconfig');
  assert.deepEqual(seen, ['page', 'file']);
});

// ── In the app ───────────────────────────────────────────────────────────────

function app(t, over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-setup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = path.join(root, 'app');
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(files, 'index.html'), '<!doctype html><title>phone</title>');
  fs.writeFileSync(path.join(files, 'sw.js'), '');
  const env = { dir: path.join(root, 'phone'), time: Date.now(), sent: [], handlers: new Map(), asked: 0, netbird: { state: 'missing' } };
  const key = createKeyCipher(randomBytes(32));
  const window = { id: 1, send() {}, isDestroyed: () => false, once() {}, removeListener() {} };
  env.phone = createPhone({
    dir: env.dir, files, lang: () => 'en', text: (k) => k, floor: false, loopback: true, firstPort: 0, setupPort: 0, testAfter: 10,
    cipher: () => { env.asked++; return { available: () => true, encrypt: (x) => key.encrypt(x), decrypt: (b) => key.decrypt(b) }; },
    interfaces: () => ({ lo0: [{ address: '127.0.0.1' }], utun9: [{ address: '100.99.1.2' }] }),
    netbird: async () => env.netbird,
    view: {
      office: () => ({ name: 'Office', lang: 'en' }), jobs: () => [], cards: () => [], registry: () => ({ agents: {}, godId: null }), terminal: () => undefined,
      attention: { now: () => ({ agents: {}, needs: [], people: 0 }), onChange: () => () => {} },
      controls: { snapshot: () => ({ paused: false, halted: false, pendingSteers: 0 }), onChange: () => () => {} }, probeFeatures: async () => []
    },
    act: {
      enabled: () => false, tellBear() {}, answer() {}, goOn() {}, onLanded: () => () => {},
      control: { steer() {}, haltWhile() {}, shouldHalt: () => false, pause() {}, resume() {}, snapshot: () => ({}), onChange: () => () => {}, onDropped: () => () => {} }
    },
    ipc: { handle: (channel, cb) => env.handlers.set(channel, cb) }, allowed: () => true, windows: () => [window],
    saveFile: async () => true, pickFile: async () => null, now: () => env.time, log() {},
    // Somebody is at the computer, so nothing but a test may go.
    desk: () => ({ locked: false, idleMs: 0 }),
    send: async (subscription, payload) => { env.sent.push(JSON.parse(payload)); if (env.refuse) throw Object.assign(new Error('no'), { statusCode: 500 }); },
    ...over
  });
  t.after(() => env.phone.stop('quit'));
  env.call = (channel, arg) => env.handlers.get(channel)({ sender: window }, arg);
  return env;
}

const settle = () => new Promise((r) => setTimeout(r, 60));

/** On, with a phone on the list. */
async function paired(t, over) {
  const env = app(t, over);
  await env.call('phone:turnOn', { address: '127.0.0.1' });
  const store = env.phone.store();
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const got = store.tryCode(store.newCode().code, { publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), kind: 'ios', nonce: randomBytes(32).toString('base64url') });
  env.id = store.confirm(got.request, 'Phone').id;
  env.alerts = (kinds) => store.setAlerts(env.id, { kinds, stopped: false, subscription: kinds.length ? { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'a', auth: 'b' } } : null });
  return env;
}

test('the button and the network step start nothing: no port, no folder, no keychain', async (t) => {
  const env = app(t);
  env.netbird = { state: 'connected', address: '100.99.1.2' };
  await env.phone.start();
  assert.deepEqual(await env.call('phone:glance'), { floor: false, on: false, problem: false, phones: 0, connected: 0 });
  assert.deepEqual((await env.call('phone:network')).netbird, { state: 'connected', address: '100.99.1.2' });
  assert.equal(fs.existsSync(env.dir), false);
  assert.equal(env.asked, 0);
});

test('an address NetBird names that this computer doesn\'t have is not taken', async (t) => {
  const env = app(t);
  env.netbird = { state: 'connected', address: '100.99.7.7' };
  const got = await env.call('phone:network');
  assert.deepEqual(got.netbird, { state: 'installed' });
  assert.ok(!got.addresses.some((a) => a.address === '100.99.7.7'));
});

test('the office\'s page and its worker are noticed, and let nobody in', async (t) => {
  const env = app(t);
  await env.call('phone:turnOn', { address: '127.0.0.1' });
  await env.call('phone:code', { open: true });
  const { url } = await env.call('phone:state');
  const get = (at) => new Promise((resolve, reject) => require('node:https').get(url + at, { rejectUnauthorized: false, agent: false }, (r) => { r.resume(); r.on('end', resolve); }).on('error', reject));
  await get('/');
  assert.deepEqual((await env.call('phone:state')).signals, ['reached']);
  await get('/sw.js');
  const after = await env.call('phone:state');
  assert.deepEqual(after.signals, ['reached', 'trusted']);
  assert.deepEqual([after.phones, after.waiting], [[], null]);
});

test('a test alert goes once, though somebody is at the computer, and names nothing', async (t) => {
  const env = await paired(t);
  env.alerts(['decision']);
  const got = await env.call('phone:testAlert', { id: env.id });
  assert.equal(got.error, undefined);
  assert.deepEqual(got.state.test, { phone: env.id, state: 'waiting' });
  assert.equal((await env.call('phone:testAlert', { id: env.id })).error, 'failed', 'a second one was taken while the first waits');
  await settle();
  assert.deepEqual((await env.call('phone:state')).test, { phone: env.id, state: 'sent' });
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].notification.body, 'alerts.test');
  env.time += 11_000;
  await env.phone.tick();
  assert.equal(env.sent.length, 1);
  assert.equal((await env.call('phone:testAlert', { id: env.id })).error, undefined);
});

test('a test alert is refused for a phone without alerts, or that isn\'t there', async (t) => {
  const env = await paired(t);
  assert.equal((await env.call('phone:testAlert', { id: env.id })).error, 'failed');
  assert.equal((await env.call('phone:testAlert', { id: 'nobody' })).error, 'failed');
  await settle();
  assert.equal(env.sent.length, 0);
});

test('a test alert that can\'t be sent says so', async (t) => {
  const env = await paired(t);
  env.alerts(['decision']);
  env.refuse = true;
  await env.call('phone:testAlert', { id: env.id });
  await settle();
  assert.equal((await env.call('phone:state')).test.state, 'failed');
});
