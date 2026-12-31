'use strict';
/** What main does for the title bar's phone button and for the test alert. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { createPhone } = loadTs('src/main/phone/index.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');

const PWA_ORIGIN = 'https://phone-staging.officespecies.com';

function app(t, over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-test-alert-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { dir: path.join(root, 'phone'), time: Date.now(), sent: [], handlers: new Map(), asked: 0 };
  const key = createKeyCipher(randomBytes(32));
  const window = { id: 1, send() {}, isDestroyed: () => false, once() {}, removeListener() {} };
  env.phone = createPhone({
    dir: env.dir, lang: () => 'en', text: (k) => k, floor: false, pwaOrigin: PWA_ORIGIN, pingIntervalMs: 0, testAfter: 10,
    cipher: () => { env.asked++; return { available: () => true, encrypt: (x) => key.encrypt(x), decrypt: (b) => key.decrypt(b) }; },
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
    now: () => env.time, log() {},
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
  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const relay = await startStandinRelay({ allowedPwaOrigin: PWA_ORIGIN, inviteCodes: ['BETA-1'] });
  t.after(() => relay.close());
  const env = app(t, { relayOrigin: relay.relayOrigin, ...over });
  env.relay = relay;
  assert.equal((await env.call('phone:enable', { inviteCode: 'BETA-1' })).error, undefined);
  const store = env.phone.store();
  store.newInvitation(randomBytes(32).toString('base64url'), 'en');
  const got = store.beginCandidate({ publicKey: randomBytes(32).toString('base64url'), kind: 'ios', verificationCode: '123456' });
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
  await env.call('phone:disable');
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

test('with phone access off again, or on an extra floor, the button does not ask the keychain', async (t) => {
  const env = await paired(t);
  await env.call('phone:disable');
  await env.phone.stop('quit');
  const again = app(t, { dir: env.dir });
  await again.phone.start();
  assert.deepEqual(await again.call('phone:glance'), { floor: false, on: false, problem: false, phones: 0, connected: 0 });
  const floor = app(t, { dir: env.dir, floor: true });
  await floor.phone.start();
  assert.equal((await floor.call('phone:glance')).floor, true);
  assert.equal((await floor.call('phone:testAlert', { id: env.id })).error, 'floor');
  assert.equal((await floor.call('phone:state')).test, null);
  assert.deepEqual([again.asked, floor.asked], [0, 0]);
});

test('the button has a problem while the relay cannot be reached', async (t) => {
  const env = await paired(t);
  await env.relay.close();
  for (let i = 0; i < 1000 && (await env.call('phone:state')).relayStatus !== 'unavailable'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await env.call('phone:state')).relayStatus, 'unavailable');
  assert.equal((await env.call('phone:glance')).problem, true);
});

test('a test alert opens the hosted app this office is registered with', async (t) => {
  const env = await paired(t);
  env.alerts(['decision']);
  const { relay, ...keys } = env.phone.store().keys();
  const send = async (pwaOrigin) => {
    env.phone.store().setKeys({ ...keys, relay: { ...relay, pwaOrigin } });
    await env.call('phone:testAlert', { id: env.id });
    await settle();
    return (await env.call('phone:state')).test.state;
  };
  assert.equal(await send('https://phone.officespecies.com/some/path/'), 'sent');
  const { navigate, tag } = env.sent[0].notification;
  assert.equal(navigate, `https://phone.officespecies.com/#/open/${tag}`);
  assert.equal(await send('http://10.0.0.2:47820'), 'failed');
  assert.equal(env.sent.length, 1);
});
