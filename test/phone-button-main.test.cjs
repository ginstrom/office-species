'use strict';
/** What main does for the title bar's phone button and for the test alert. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { createPhone } = loadTs('src/main/phone/index.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');

function app(t, over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-test-alert-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = path.join(root, 'app');
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(files, 'index.html'), '<!doctype html><title>phone</title>');
  const env = { dir: path.join(root, 'phone'), time: Date.now(), sent: [], handlers: new Map(), asked: 0 };
  const key = createKeyCipher(randomBytes(32));
  const window = { id: 1, send() {}, isDestroyed: () => false, once() {}, removeListener() {} };
  env.phone = createPhone({
    dir: env.dir, files, lang: () => 'en', text: (k) => k, floor: false, loopback: true, firstPort: 0, setupPort: 0, testAfter: 10,
    cipher: () => { env.asked++; return { available: () => true, encrypt: (x) => key.encrypt(x), decrypt: (b) => key.decrypt(b) }; },
    interfaces: () => ({ lo0: [{ address: '127.0.0.1' }] }),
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
    send: async (subscription, payload) => { env.sent.push(JSON.parse(payload)); if (env.refuse) throw Object.assign(new Error('no'), { statusCode: env.refuse }); },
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

test('the button starts nothing: no folder, no keychain', async (t) => {
  const env = app(t);
  await env.phone.start();
  assert.deepEqual(await env.call('phone:glance'), { floor: false, on: false, problem: false, phones: 0, connected: 0 });
  assert.equal(fs.existsSync(env.dir), false);
  assert.equal(env.asked, 0);
});

test('the button is told how many phones are paired', async (t) => {
  const env = await paired(t);
  assert.deepEqual(await env.call('phone:glance'), { floor: false, on: true, problem: false, phones: 1, connected: 0 });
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
  env.refuse = 500;
  await env.call('phone:testAlert', { id: env.id });
  await settle();
  assert.equal((await env.call('phone:state')).test.state, 'failed');
});

test('a test alert to a place the push service has dropped turns that phone\'s alerts off', async (t) => {
  const env = await paired(t);
  env.alerts(['decision']);
  env.refuse = 410;
  await env.call('phone:testAlert', { id: env.id });
  await settle();
  const state = await env.call('phone:state');
  assert.equal(state.test.state, 'failed');
  assert.equal(state.phones[0].alerts.stopped, true);
  assert.equal((await env.call('phone:testAlert', { id: env.id })).error, 'failed');
});

test('turning phone access off forgets a waiting test, and nothing is sent', async (t) => {
  const env = await paired(t);
  env.alerts(['decision']);
  await env.call('phone:testAlert', { id: env.id });
  await env.call('phone:turnOff');
  await settle();
  assert.equal(env.sent.length, 0);
  assert.equal((await env.call('phone:state')).test, null);
});

/** A test alert that has been sent. */
async function tested(t) {
  const env = await paired(t);
  env.alerts(['decision']);
  await env.call('phone:testAlert', { id: env.id });
  await settle();
  env.test = async () => (await env.call('phone:state')).test;
  env.subscribe = (kinds, endpoint) => env.phone.store().setAlerts(env.id, {
    kinds, stopped: false, subscription: endpoint ? { endpoint, keys: { p256dh: 'a', auth: 'b' } } : null
  });
  return env;
}

test('a test result is kept while the phone is alerted at the same place', async (t) => {
  const env = await tested(t);
  env.subscribe(['decision', 'delivery'], 'https://web.push.apple.com/x');
  assert.equal((await env.test()).state, 'sent');
});

test('a test result is dropped when the phone is to be alerted somewhere else', async (t) => {
  const env = await tested(t);
  env.subscribe(['decision'], 'https://web.push.apple.com/y');
  assert.equal(await env.test(), null);
});

test('a test result is dropped when the phone turns alerts off', async (t) => {
  const env = await tested(t);
  env.subscribe([], null);
  assert.equal(await env.test(), null);
});

test('a test result is not shown for a subscription that changed while it was being sent', async (t) => {
  let release;
  const env = await paired(t, { send: () => new Promise((r) => { release = r; }) });
  env.alerts(['decision']);
  await env.call('phone:testAlert', { id: env.id });
  await settle();
  env.phone.store().setAlerts(env.id, { kinds: ['decision'], stopped: false, subscription: { endpoint: 'https://web.push.apple.com/y', keys: { p256dh: 'a', auth: 'b' } } });
  release();
  await settle();
  assert.equal((await env.call('phone:state')).test, null);
});
