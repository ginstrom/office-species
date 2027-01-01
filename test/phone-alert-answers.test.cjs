'use strict';
// The answers to a phone's alert settings, with both ends as they ship: the phone's switches and
// its connection, the desktop's sessions and its relay client. Between them is only time, on one made-up clock.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { pairingKeys, softwareKeys } = require('./phone-keys.cjs');
/** The secure chip of every phone here: keys go by pairing, so they never meet. */
const HARDWARE = softwareKeys();
const { ORIGIN, RELAY, START, answer, b64u, desktop, memoryStorage, settled } = require('./phone-parts.cjs');
const { pairPhone } = require('./phone-pairing.cjs');

const { PhoneAlerts } = loadTs('src/phone/alerts.ts');
const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const { takeAlertMessage } = loadTs('src/main/phone/alerts.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const { RELAY_SUBPROTOCOL } = loadTs('src/shared/phone/relayProtocol.ts');

const ONE_WAY = 150;
const STEP = 10;
const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } };

/** A phone that is connected, 150 ms away. The desktop's tick comes each second, counted from `env.begin()`. */
async function bothEnds(t) {
  const d = await desktop(t);
  const outbox = { check() {}, opened: () => ({}) };
  d.sessions.onMessage((s, m) => takeAlertMessage({ store: d.store, outbox, log() {} }, s, m));
  const keys = noise.generateStaticKeyPair();
  const { saved, keys: pinned } = pairingKeys(HARDWARE);
  const { id, channelId } = pairPhone(d.store, 'Phone', { publicKey: b64u(keys.publicKey), keys: pinned });
  const { routeId, desktopPublicKey } = d.store.keys().relay;

  let began = d.clock.now();
  let socket = null;
  let connections = 0;
  let read = d.sent.length;
  /** What is on its way, in order. */
  let way = [];
  const send = (run) => way.push({ at: d.clock.now() + ONE_WAY, run });
  const connection = new PhoneConnection({
    keys: HARDWARE,
    socket: () => {
      const connection = ++connections;
      const mine = {
        protocol: RELAY_SUBPROTOCOL,
        connection,
        send: (payload) => send(() => d.arrives({ channelId, connection, kind: 'data', payload: new Uint8Array(payload) })),
        close() { if (socket === mine) socket = null; }
      };
      socket = mine;
      send(() => { d.arrives({ channelId, connection, kind: 'open' }); mine.onopen(); });
      return mine;
    },
    fetch: async () => answer({ ticket: 'ticket_test_02', expiresAt: START + 3_600_000 }),
    clock: d.clock,
    storage: memoryStorage({
      schemaVersion: 3, protocolVersion: 2, ...saved, routeId, desktopPublicKey, deviceId: id, channelId, devicePublicKey: b64u(keys.publicKey),
      deviceSecretKey: b64u(keys.secretKey), renewalToken: 'renewal_token_01', pairedAt: START, relayOrigin: RELAY, name: 'Office'
    }),
    relayOrigin: RELAY, kind: 'android', defaultLang: 'en', random: () => 0.5, isOnline: () => true
  });
  t.after(() => connection.stop());
  const alerts = new PhoneAlerts({
    connection,
    platform: { askForAlerts: async () => ({ ok: true, subscription: SUB }), currentSubscription: async () => SUB },
    clock: d.clock, visible: () => true, clear() {}, unsubscribe: async () => {}
  });

  const env = {
    d, id, alerts,
    office: () => d.store.get(id).alerts.kinds,
    shown: () => [alerts.state().on, alerts.state().problem],
    begin() { began = d.clock.now(); },
    /** Until `ms` after `begin`. */
    async until(ms) {
      while (d.clock.now() < began + ms) {
        await d.clock.advance(STEP);
        for (const due of way.filter((x) => x.at <= d.clock.now())) {
          if (!way.includes(due)) continue;
          way = way.filter((x) => x !== due);
          due.run();
          await settled();
        }
        if ((d.clock.now() - began) % 1000 === 0) d.sessions.tick();
        for (const frame of d.sent.slice(read, read = d.sent.length)) {
          const to = socket;
          if (to && frame.connection === to.connection && frame.kind === 'data') send(() => to.onmessage({ data: frame.payload }));
        }
      }
    },
    /** The connection is lost, with all that is on its way. */
    async lose() {
      const lost = socket;
      way = [];
      d.arrives({ channelId, connection: lost.connection, kind: 'close' });
      lost.onclose({ code: 1006 });
      await settled();
      assert.notEqual(connection.view().link, 'connected');
    },
    async connected() {
      env.begin();
      for (let ms = STEP; connection.view().link !== 'connected'; ms += STEP) {
        assert.ok(ms < 60_000, `the phone is ${connection.view().link}`);
        await env.until(ms);
      }
      await env.until(d.clock.now() - began + 2_000);
      env.begin();
    }
  };
  await connection.start();
  await env.connected();
  return env;
}

test('three kinds turned on quickly are all on, though the second answer waits for the tick', async (t) => {
  const env = await bothEnds(t);
  env.alerts.set('decision', true);
  await env.until(200);
  env.alerts.set('failure', true);
  await env.until(600);
  env.alerts.set('delivery', true);
  await env.until(3_000);
  assert.deepEqual(env.office(), ['decision', 'failure', 'delivery']);
  assert.deepEqual(env.shown(), [['decision', 'failure', 'delivery'], null]);
});

test('a change lost with the connection: the phone shows what the office has, and goes on from there', async (t) => {
  const env = await bothEnds(t);
  env.alerts.set('decision', true);
  await env.until(100);
  await env.lose();
  await env.connected();
  assert.deepEqual(env.office(), []);
  assert.deepEqual(env.shown(), [[], { why: 'failed', steps: [] }]);
  env.alerts.set('delivery', true);
  await env.until(1_500);
  assert.deepEqual(env.office(), ['delivery']);
  assert.deepEqual(env.shown(), [['delivery'], null]);
});

test('a change whose answer is lost with the connection is on, and nothing is said to have failed', async (t) => {
  const env = await bothEnds(t);
  env.alerts.set('decision', true);
  await env.until(200);
  assert.deepEqual(env.office(), ['decision']);
  assert.deepEqual(env.alerts.state().on, []);
  await env.lose();
  await env.connected();
  assert.deepEqual(env.shown(), [['decision'], null]);
});

test('settings that change nothing are answered too, so that the next tap goes on from what the office has', async (t) => {
  const env = await bothEnds(t);
  env.alerts.set('decision', true);
  await env.until(1_500);
  await env.lose();
  // Connected again, the phone sends the settings it has: nothing new.
  await env.connected();
  env.d.store.setAlerts(env.id, { kinds: ['failure'], subscription: SUB, stopped: false });
  await env.until(1_500);
  assert.deepEqual(env.shown(), [['failure'], null]);
  env.alerts.set('delivery', true);
  await env.until(3_000);
  assert.deepEqual(env.office(), ['failure', 'delivery']);
});
