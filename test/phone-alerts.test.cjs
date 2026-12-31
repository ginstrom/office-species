'use strict';
// The alert outbox (main/phone/alerts.ts, design 4.7 and 5.8), against a stand-in push service on loopback that
// decrypts. The phones, keys and sealing are the real store's. Times are passed in.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { pairPhone } = require('./phone-pairing.cjs');
const { createPushService, toStandIn } = require('../tools/phone-fixture/push.cjs');

const { createAlertOutbox, createSafePushSend, isPrivateOrLocalIp, makePushKeys, pushEndpointAllowed, takeAlertMessage } = loadTs('src/main/phone/alerts.ts');
const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');

const START = Date.parse('2026-07-01T10:00:00Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const MARK = 'MARKER-WORD';
const ALL = ['decision', 'failure', 'delivery'];

let service;
let send;
test.before(async () => {
  service = await createPushService();
  const webpush = await import('web-push');
  send = toStandIn(service.url, webpush.sendNotification);
});
test.after(() => service.close());

/** An office the test fills by hand, one or more paired phones, and an outbox. */
function setup(t, { kinds = ALL, phones = 1, host = 'fcm.googleapis.com' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-alerts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  service.received.length = 0;
  const env = {
    dir, at: START, needs: [], jobs: [], approvals: [], front: new Set(), logs: [], seq: 0,
    // Away: nobody has touched the computer for an hour.
    locked: false, lastInput: START - HOUR
  };
  const key = crypto.randomBytes(32);
  env.store = createDeviceStore({ dir, cipher: () => createKeyCipher(key), now: () => env.at, log: () => {} });
  env.store.setKeys({ push: makePushKeys() });
  env.phones = Array.from({ length: phones }, () => {
    const { id } = pairPhone(env.store, 'Phone', { kind: 'android' });
    return { id, subscription: service.subscription(host) };
  });
  env.turnOn = (phone = env.phones[0], wanted = kinds) => env.store.setAlerts(phone.id, { kinds: wanted, subscription: phone.subscription, stopped: false });
  env.make = () => createAlertOutbox({
    dir, store: env.store, needs: () => env.needs, jobs: () => env.jobs, approvals: () => env.approvals,
    people: () => env.needs.length, front: (device) => env.front.has(device),
    desk: () => ({ locked: env.locked, idleMs: env.at - env.lastInput }),
    origin: () => 'https://phone.officespecies.com', lang: () => 'en', text: (k) => `text:${k}`,
    send: (...args) => (env.send ?? send)(...args), now: () => env.at, log: (line) => env.logs.push(line)
  });
  env.outbox = env.make();
  env.restart = () => { env.outbox = env.make(); };
  for (const phone of env.phones) env.turnOn(phone);
  env.outbox.check();
  /** What the app does every second. */
  env.run = async (ms = 0) => {
    env.at += ms;
    env.outbox.check();
    await env.outbox.tick(env.at);
  };
  env.bodies = () => service.received.map((r) => r.message?.notification.body);
  env.ask = (id = 'need-a-1', more = {}) => {
    const need = {
      id, kind: 'question', agent: `${MARK}-agent`, job: 'job-1', since: env.at,
      question: { taskId: 'task-1', ref: { q: `${MARK} which one?`, askedAt: '2026-07-01T10:00:00Z', labels: [`${MARK}-label`], nth: 0 } }, ...more
    };
    env.needs.push(need);
    return need;
  };
  env.job = (kind, id = `job-${env.jobs.length + 1}`, state = kind === 'stopped' ? 'open' : kind) => {
    const event = { seq: ++env.seq, at: new Date(env.at).toISOString(), job: id, kind };
    const job = { id, title: `${MARK} title`, state, result: `${MARK} result`, events: [event], ...(kind === 'stopped' ? { stopped: ['pig'] } : {}) };
    env.jobs.push(job);
    return job;
  };
  return env;
}

test('only Apple\'s and Google\'s push services are taken, over HTTPS', () => {
  for (const good of [
    'https://fcm.googleapis.com/fcm/send/abc', 'https://web.push.apple.com/QOabc', 'https://api.web.push.apple.com/x',
    'https://fcm.googleapis.com:443/x'
  ]) assert.equal(pushEndpointAllowed(good), true, good);
  for (const bad of [
    'https://fcm.googleapis.com.example.com/x', 'https://notfcm.googleapis.com/x', 'https://evilweb.push.apple.com/x',
    'https://web.push.apple.com.evil.test/x', 'https://push.apple.com/x', 'https://android.googleapis.com/gcm/send/x',
    'http://fcm.googleapis.com/x', 'https://user@fcm.googleapis.com/x', 'https://user:pass@web.push.apple.com/x',
    'https://fcm.googleapis.com:8443/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com./x', 'ftp://fcm.googleapis.com/x',
    'not an address', ''
  ]) assert.equal(pushEndpointAllowed(bad), false, bad);
});

test('the push keys are a pair web-push takes', async () => {
  const webpush = await import('web-push');
  for (let i = 0; i < 200; i++) {
    const keys = makePushKeys();
    webpush.getVapidHeaders('https://fcm.googleapis.com', 'https://example.invalid', keys.publicKey, keys.privateKey, 'aes128gcm');
  }
});

test('a question makes one alert for each phone, with general text and nothing else', async (t) => {
  const env = setup(t, { phones: 2 });
  env.ask();
  await env.run();
  await env.run(SECOND);
  await env.run(10 * MINUTE);
  assert.equal(service.received.length, 2);
  const [first] = service.received;
  const id = first.message.notification.tag;
  assert.match(id, /^[A-Za-z0-9_-]{8,32}$/);
  assert.deepEqual(first.message, {
    web_push: 8030,
    notification: { title: 'Office Species', body: 'text:alerts.decision', tag: id, navigate: `https://phone.officespecies.com/#/open/${id}`, lang: 'en' },
    app_badge: 1
  });
  assert.equal(first.headers.urgency, 'high');
  assert.equal(first.headers.ttl, '3600');
  assert.equal(first.headers.topic, id);
  assert.match(first.headers.authorization, /^vapid /);
  const all = JSON.stringify(service.received) + fs.readFileSync(path.join(env.dir, 'alerts.json'), 'utf8') + env.logs.join();
  assert.ok(!all.includes(MARK), 'no text from a job, agent or question');
});

test('a delivery, a failure and a job cut off each make one alert, without their words', async (t) => {
  const env = setup(t);
  env.job('delivered');
  await env.run();
  env.job('failed');
  await env.run();
  env.job('stopped');
  await env.run();
  await env.run(HOUR);
  assert.deepEqual(env.bodies(), ['text:alerts.delivery', 'text:alerts.failure', 'text:alerts.failure']);
  assert.equal(service.received[0].headers.urgency, 'normal');
  assert.equal(service.received[0].headers.ttl, '86400');
  assert.ok(!JSON.stringify(service.received).includes(MARK));
});

test('a kind that is off sends nothing, and nothing from before it was turned on', async (t) => {
  const env = setup(t, { kinds: ['delivery'] });
  env.ask();
  env.job('failed');
  await env.run();
  assert.equal(service.received.length, 0);
  env.turnOn(env.phones[0], ALL);
  await env.run(SECOND);
  await env.run(HOUR);
  assert.equal(service.received.length, 0, 'what was there already is not news');
  env.job('failed');
  env.ask('need-a-2', { question: { taskId: 'task-2', ref: { q: 'other', askedAt: '', labels: [], nth: 0 } } });
  await env.run();
  assert.deepEqual(env.bodies().sort(), ['text:alerts.decision', 'text:alerts.failure']);
});

test('the same on a phone that had alerts stopped: nothing old when they come back', async (t) => {
  const env = setup(t);
  env.store.setAlerts(env.phones[0].id, { kinds: ALL, subscription: null, stopped: true });
  env.job('delivered');
  await env.run();
  env.turnOn();
  await env.run(SECOND);
  assert.equal(service.received.length, 0);
});

test('a restart between saving and sending: one alert, and none again after another restart', async (t) => {
  const env = setup(t);
  env.ask();
  env.job('delivered');
  // Saved, and the app dies before anything leaves.
  env.outbox.check();
  env.restart();
  // Attention numbers its needs anew with each run of the app.
  env.needs[0] = { ...env.needs[0], id: 'need-b-1' };
  await env.run(SECOND);
  assert.equal(service.received.length, 2);
  env.restart();
  env.needs[0] = { ...env.needs[0], id: 'need-c-1' };
  await env.run(MINUTE);
  assert.equal(service.received.length, 2);
});

test('it is on disk before it is sent, and a try the app died in is made again under the same tag', async (t) => {
  const env = setup(t);
  let onDisk;
  env.send = () => {
    onDisk = JSON.parse(fs.readFileSync(path.join(env.dir, 'alerts.json'), 'utf8')).rows;
    return new Promise(() => {});
  };
  env.ask();
  env.outbox.check();
  void env.outbox.tick(env.at);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(onDisk.length, 1);
  assert.equal(onDisk[0].tries, 1);
  // While one try is out, another isn't started.
  await env.outbox.tick(env.at + HOUR);
  env.send = undefined;
  env.restart();
  await env.run(30 * SECOND);
  assert.equal(service.received.length, 1);
  assert.equal(service.received[0].message.notification.tag, onDisk[0].id);
});

test('nothing is sent that could not be saved', async (t) => {
  const env = setup(t);
  fs.rmSync(path.join(env.dir, 'alerts.json'), { force: true });
  fs.mkdirSync(path.join(env.dir, 'alerts.json'));
  env.ask();
  await env.run();
  assert.equal(service.received.length, 0);
});

test('a damaged outbox is set aside, and what was there is not sent again', async (t) => {
  const env = setup(t);
  env.job('delivered');
  await env.run();
  fs.writeFileSync(path.join(env.dir, 'alerts.json'), '{"rows": [');
  env.restart();
  await env.run(SECOND);
  assert.equal(service.received.length, 1);
  assert.ok(fs.readdirSync(env.dir).some((name) => name.startsWith('alerts.json.unreadable-')));
});

test('tries are at once, after 30 seconds and after 5 minutes, then no more', async (t) => {
  const env = setup(t);
  service.answer({ status: 500 }, { status: 503 }, { status: 500 });
  env.job('delivered');
  await env.run();
  await env.run(29 * SECOND);
  assert.equal(service.received.length, 1);
  await env.run(SECOND);
  assert.equal(service.received.length, 2);
  await env.run(4 * MINUTE);
  assert.equal(service.received.length, 2);
  await env.run(30 * SECOND);
  assert.equal(service.received.length, 3);
  await env.run(HOUR);
  assert.equal(service.received.length, 3);
  assert.equal(new Set(service.received.map((r) => r.message.notification.tag)).size, 1);
});

test('a try that works is the last, also after a restart in between', async (t) => {
  const env = setup(t);
  service.answer({ status: 500 });
  env.ask();
  await env.run();
  env.restart();
  await env.run(30 * SECOND);
  await env.run(HOUR);
  assert.deepEqual(service.received.map((r) => r.status), [500, 201]);
});

test('a delay the service asks for is waited out', async (t) => {
  const env = setup(t);
  service.answer({ status: 429, headers: { 'Retry-After': '120' } });
  env.job('delivered');
  await env.run();
  await env.run(119 * SECOND);
  assert.equal(service.received.length, 1);
  await env.run(SECOND);
  assert.equal(service.received.length, 2);
});

test('a refusal that trying again cannot change ends it', async (t) => {
  const env = setup(t);
  service.answer({ status: 403 });
  env.job('delivered');
  await env.run();
  await env.run(HOUR);
  assert.equal(service.received.length, 1);
  assert.equal(env.store.get(env.phones[0].id).alerts.stopped, false);
});

for (const status of [404, 410]) {
  test(`${status}: the subscription is dropped, and the phone is marked as stopped`, async (t) => {
    const env = setup(t);
    service.answer({ status });
    env.ask();
    await env.run();
    assert.deepEqual(env.store.get(env.phones[0].id).alerts, { kinds: ALL, subscription: null, stopped: true });
    assert.equal(env.outbox.canReach(env.phones[0].id), false);
    await env.run(HOUR);
    assert.equal(service.received.length, 1);
  });
}

for (const status of [404, 410]) {
  test(`${status} after the outbox and the store are closed: nothing is written, or kept`, async (t) => {
    const env = setup(t);
    let fail;
    env.send = () => new Promise((_, reject) => { fail = () => reject(Object.assign(new Error('gone'), { statusCode: status })); });
    env.ask();
    const running = env.run();
    assert.ok(fail);
    env.outbox.close();
    env.store.close();
    fs.rmSync(env.dir, { recursive: true });
    fail();
    await running;
    await env.run(HOUR);
    assert.equal(fs.existsSync(env.dir), false);
    assert.deepEqual([env.store.list(), env.store.keys()], [[], {}]);
  });
}

test('answered at the desk before the try: none', async (t) => {
  const env = setup(t);
  env.ask();
  env.outbox.check();
  env.needs = [];
  await env.run(SECOND);
  assert.equal(service.received.length, 0);
});

test('answered before the second try: the first was the last', async (t) => {
  const env = setup(t);
  service.answer({ status: 500 });
  env.ask();
  await env.run();
  // The card is still blocked for a moment, so the count still has the piece, with no question in it.
  env.needs = [{ id: 'need-a-9', kind: 'question', job: 'job-1', since: env.at }];
  await env.run(30 * SECOND);
  assert.equal(service.received.length, 1);
});

test('another office numbers its history from 1 again, and its news is still sent', async (t) => {
  const env = setup(t);
  env.job('failed', 'job-1');
  await env.run();
  assert.equal(service.received.length, 1);
  // The hive folder is changed, and the app starts again.
  env.jobs = [];
  env.seq = 0;
  env.restart();
  env.at += HOUR;
  env.job('failed', 'job-1');
  await env.run();
  assert.equal(service.received.length, 2);
});

test('a removed phone gets nothing', async (t) => {
  const env = setup(t, { phones: 2 });
  env.ask();
  env.outbox.check();
  env.store.remove(env.phones[0].id);
  env.outbox.dropDevice(env.phones[0].id);
  await env.run();
  assert.equal(service.received.length, 1);
  assert.ok(env.phones[1].subscription.endpoint.endsWith(service.received[0].path));
  assert.ok(!fs.readFileSync(path.join(env.dir, 'alerts.json'), 'utf8').includes(env.phones[0].id));
});

test('a subscription for another host is never sent to', async (t) => {
  const env = setup(t, { host: 'example.com' });
  env.ask();
  await env.run();
  assert.equal(service.received.length, 0);
  assert.equal(env.outbox.canReach(env.phones[0].id), false);
});

test('a phone with the app in front is not alerted while it is, and is once it is left and the thing still waits', async (t) => {
  const env = setup(t, { phones: 2 });
  env.front.add(env.phones[0].id);
  env.ask();
  await env.run();
  await env.run(10 * SECOND);
  assert.equal(service.received.length, 1);
  assert.ok(env.phones[1].subscription.endpoint.endsWith(service.received[0].path));
  env.front.clear();
  await env.run(MINUTE);
  await env.run(MINUTE);
  assert.equal(service.received.length, 2, 'one for the phone that was left, and no more');
  assert.ok(env.phones[0].subscription.endpoint.endsWith(service.received[1].path));
});

test('a held request that arrived with the app in front goes when the app is left, with the time it has left', async (t) => {
  const env = setup(t);
  const [phone] = env.phones;
  env.front.add(phone.id);
  env.locked = true;
  env.approvals = [{ id: 'held-1', until: env.at + 9 * MINUTE }];
  env.needs.push({ id: 'need-a-1', kind: 'approval', agent: 'god', approval: 'held-1', since: env.at });
  await env.run();
  await env.run(5 * MINUTE);
  assert.equal(service.received.length, 0);
  env.front.clear();
  await env.run(20 * SECOND);
  assert.equal(service.received.length, 1);
  assert.equal(service.received[0].headers.ttl, String((4 * MINUTE - 20 * SECOND) / SECOND));
});

test('a connection lost for a moment while the app is read alerts nobody', async (t) => {
  const env = setup(t);
  const [phone] = env.phones;
  env.front.add(phone.id);
  await env.run();
  env.ask();
  await env.run(SECOND);
  env.front.clear();
  await env.run(SECOND);
  await env.run(3 * SECOND);
  env.front.add(phone.id);
  await env.run(SECOND);
  assert.equal(service.received.length, 0);
});

test('a send that may have arrived is not tried again once the app has been opened', async (t) => {
  const env = setup(t);
  const [phone] = env.phones;
  env.send = () => Promise.reject(new Error('timed out'));
  env.ask();
  await env.run();
  env.send = undefined;
  env.front.add(phone.id);
  await env.run(SECOND);
  env.front.clear();
  await env.run(MINUTE);
  await env.run(10 * MINUTE);
  assert.equal(service.received.length, 0);
});

test('a question left for hours with the app in front still goes when the app is left', async (t) => {
  const env = setup(t);
  env.front.add(env.phones[0].id);
  env.ask();
  await env.run();
  await env.run(3 * HOUR);
  env.front.clear();
  await env.run(MINUTE);
  assert.equal(service.received.length, 1);
  assert.equal(service.received[0].headers.ttl, '3600');
});

test('a question answered from the phone, locked just after, alerts nobody', async (t) => {
  const env = setup(t);
  env.front.add(env.phones[0].id);
  const need = env.ask();
  await env.run();
  env.front.clear();
  await env.run(3 * SECOND);
  // The piece may still be listed as waiting, with nothing left to answer.
  delete need.question;
  await env.run(20 * SECOND);
  env.needs = [];
  await env.run(MINUTE);
  assert.equal(service.received.length, 0);
});

test('answered while the app was in front: nothing is sent after', async (t) => {
  const env = setup(t);
  env.front.add(env.phones[0].id);
  env.approvals = [{ id: 'held-1', until: env.at + 9 * MINUTE }];
  env.needs.push({ id: 'need-a-1', kind: 'approval', agent: 'god', approval: 'held-1', since: env.at });
  await env.run();
  env.approvals = [];
  env.needs = [];
  await env.run(SECOND);
  env.front.clear();
  await env.run(MINUTE);
  assert.equal(service.received.length, 0);
});

test('a finished job that arrived with the app in front was seen, and is not alerted later', async (t) => {
  const env = setup(t);
  env.front.add(env.phones[0].id);
  env.job('delivered');
  env.job('failed');
  await env.run();
  env.front.clear();
  await env.run(MINUTE);
  assert.equal(service.received.length, 0);
});

test('at the desk a question waits, and goes once you are away, if it is still asked', async (t) => {
  const env = setup(t);
  env.lastInput = env.at;
  env.ask();
  await env.run();
  await env.run(119 * SECOND);
  assert.equal(service.received.length, 0, 'away is two minutes without a touch');
  await env.run(SECOND);
  assert.equal(service.received.length, 1);
});

test('a locked screen is away at once; an answer at the desk before leaving means none', async (t) => {
  const env = setup(t);
  env.lastInput = env.at;
  env.ask();
  await env.run();
  env.locked = true;
  await env.run(SECOND);
  assert.equal(service.received.length, 1);
  env.locked = false;
  env.needs = [];
  env.lastInput = env.at;
  env.ask('need-a-2', { question: { taskId: 'task-2', ref: { q: 'two', askedAt: '', labels: [], nth: 0 } } });
  await env.run();
  env.needs = [];
  await env.run(HOUR);
  assert.equal(service.received.length, 1);
});

test('a job that ended while you were at the desk is not news when you leave', async (t) => {
  const env = setup(t);
  env.lastInput = env.at;
  env.job('delivered');
  await env.run();
  // Typing on, then gone.
  env.lastInput = env.at + 10 * SECOND;
  await env.run(10 * SECOND);
  await env.run(10 * MINUTE);
  assert.equal(service.received.length, 0);
});

test('a job that ended just after you left goes once you count as away', async (t) => {
  const env = setup(t);
  env.lastInput = env.at - 30 * SECOND;
  env.job('delivered');
  await env.run();
  assert.equal(service.received.length, 0);
  await env.run(90 * SECOND);
  assert.equal(service.received.length, 1);
});

test('when the computer cannot tell whether you are away, you are at the desk', async (t) => {
  const env = setup(t);
  Object.defineProperty(env, 'lastInput', { get: () => { throw new Error('no idle time here'); } });
  env.ask();
  await env.run(HOUR);
  await env.run(HOUR);
  assert.equal(service.received.length, 0);
  assert.equal(env.logs.length, 1);
});

test('five finished jobs at once are one alert, which opens Home', async (t) => {
  const env = setup(t);
  for (let i = 0; i < 5; i++) env.job('delivered');
  env.job('failed');
  env.ask();
  service.answer({ status: 201 }, { status: 201 }, { status: 201 });
  await env.run();
  assert.deepEqual(env.bodies().sort(), ['text:alerts.decision', 'text:alerts.delivery', 'text:alerts.failure']);
  const tag = (body) => service.received.find((r) => r.message.notification.body === body).message.notification.tag;
  assert.deepEqual(env.outbox.opened(env.phones[0].id, tag('text:alerts.delivery')), {});
  assert.deepEqual(env.outbox.opened(env.phones[0].id, tag('text:alerts.failure')), { job: 'job-6' });
  env.restart();
  await env.run(HOUR);
  assert.equal(service.received.length, 3);
});

test('a group that is tried again stays one alert', async (t) => {
  const env = setup(t);
  service.answer({ status: 500 });
  env.job('delivered');
  env.job('delivered');
  await env.run();
  env.restart();
  await env.run(30 * SECOND);
  await env.run(HOUR);
  assert.equal(service.received.length, 2);
  assert.equal(new Set(service.received.map((r) => r.message.notification.tag)).size, 1);
});

test('after an hour asleep, what still matters goes once, and what is over does not', async (t) => {
  const env = setup(t);
  service.answer({ status: 500 });
  env.ask();
  env.job('delivered');
  env.outbox.check();
  env.ask('need-a-2', { kind: 'terminal', question: undefined });
  env.outbox.check();
  env.needs = [env.needs[0]];
  await env.run(HOUR);
  await env.run(HOUR);
  assert.deepEqual(env.bodies().sort(), ['text:alerts.decision', 'text:alerts.decision', 'text:alerts.delivery'],
    'the first try failed and was made again; the need that ended sent nothing');
});

test('a finished job older than a day is dropped', async (t) => {
  const env = setup(t);
  env.job('delivered');
  env.outbox.check();
  await env.run(25 * HOUR);
  assert.equal(service.received.length, 0);
});

test('an approval lives as long as its hold', async (t) => {
  const env = setup(t);
  env.approvals = [{ id: 'approval-1', until: env.at + 9 * MINUTE }];
  env.needs = [{ id: 'need-a-1', kind: 'approval', approval: 'approval-1', since: env.at }];
  await env.run();
  assert.equal(service.received[0].headers.ttl, '540');
  env.approvals = [{ id: 'approval-2', until: env.at + MINUTE }];
  env.needs = [{ id: 'need-a-2', kind: 'approval', approval: 'approval-2', since: env.at }];
  env.outbox.check();
  await env.run(2 * MINUTE);
  assert.equal(service.received.length, 1, 'the hold ran out');
});

test('a clock that jumps back does not hold up the next try', async (t) => {
  const env = setup(t);
  service.answer({ status: 500 });
  env.ask();
  await env.run();
  env.lastInput -= 24 * HOUR;
  await env.run(-12 * HOUR);
  assert.equal(service.received.length, 2);
});

test('opening an alert says what it was about, to the phone it was sent to', async (t) => {
  const env = setup(t, { phones: 2 });
  env.ask('need-a-1');
  await env.run();
  const [a, b] = env.phones;
  const mine = service.received.find((r) => a.subscription.endpoint.endsWith(r.path)).message.notification.tag;
  assert.deepEqual(env.outbox.opened(a.id, mine), { need: 'need-a-1', job: 'job-1' });
  assert.equal(env.outbox.opened(b.id, mine), null);
  assert.equal(env.outbox.opened(a.id, 'nothing-like-this'), null);
  // After a restart the need has another number; an alert that was tapped late still finds it.
  env.restart();
  env.needs[0] = { ...env.needs[0], id: 'need-b-1' };
  env.outbox.check();
  assert.deepEqual(env.outbox.opened(a.id, mine), { need: 'need-b-1', job: 'job-1' });
  // And once it's over, what it was about is still said.
  env.needs = [];
  env.outbox.check();
  assert.deepEqual(env.outbox.opened(a.id, mine), { need: 'need-b-1', job: 'job-1' });
});

// The phone app asks whether the desktop is still there with an ID nobody gave out (`STILL_THERE` in connection.ts).
test('an alert ID nobody gave out is said back, and nothing more', (t) => {
  const env = setup(t);
  const said = [];
  takeAlertMessage({ store: env.store, outbox: env.outbox }, { device: env.phones[0].id, send: (m) => said.push(m) }, { t: 'opened', alert: 'still-there' });
  assert.deepEqual(said, [{ t: 'open', alert: 'still-there' }]);
});

test('canReach: decision alerts on, a subscription, and not stopped', (t) => {
  const env = setup(t);
  const { id } = env.phones[0];
  assert.equal(env.outbox.canReach(id), true);
  env.turnOn(env.phones[0], ['delivery']);
  assert.equal(env.outbox.canReach(id), false);
  assert.equal(env.outbox.canReach('nobody'), false);
});

test('with no alerts anywhere, nothing is written', async (t) => {
  const env = setup(t, { kinds: [] });
  env.ask();
  await env.run();
  assert.ok(!fs.existsSync(path.join(env.dir, 'alerts.json')));
});

test('an event that is missing on one look is still sent when it is back', async (t) => {
  const env = setup(t);
  env.lastInput = env.at;
  env.ask();
  await env.run();
  // A card half written, or the window loading again.
  const [need] = env.needs;
  env.needs = [];
  await env.run(SECOND);
  env.needs = [need];
  env.locked = true;
  await env.run(SECOND);
  assert.equal(service.received.length, 1);
});

test('a row whose ID is not one of ours is not read', async (t) => {
  const env = setup(t);
  env.lastInput = env.at;
  env.ask();
  await env.run();
  const file = path.join(env.dir, 'alerts.json');
  const box = JSON.parse(fs.readFileSync(file, 'utf8'));
  box.rows[0].id = `${MARK}/../words`;
  fs.writeFileSync(file, JSON.stringify(box));
  env.restart();
  env.locked = true;
  await env.run(SECOND);
  assert.equal(service.received.length, 1);
  assert.match(service.received[0].message.notification.tag, /^[A-Za-z0-9_-]{16}$/);
});

test('a prompt that goes to the phone each time somebody leaves is told once, and not lost if they come back first', async (t) => {
  for (const early of [false, 'in front', 'not sent']) {
    const env = setup(t);
    const { createAttention } = loadTs('src/core/attention.ts');
    const { createApprovalDesk } = loadTs('src/core/approvals.ts');
    const attention = createAttention({ now: () => env.at, roster: () => [{ id: 'pig', provider: 'claude' }], jobs: () => [], cards: () => [], lastOutputAt: () => env.at });
    const approvals = createApprovalDesk({
      now: () => env.at, on: () => true, away: () => env.locked, always: () => false, paired: () => true, reach: () => true, available: () => true, attention, log: () => {}
    });
    const look = async (ms) => {
      env.at += ms;
      if (!env.locked) env.lastInput = env.at;
      approvals.tick(env.at);
      env.needs = attention.now().needs;
      env.approvals = approvals.list();
      await env.run();
    };
    env.lastInput = env.at;
    approvals.request({ agent: 'pig', engine: 'claude', session: 's1', cwd: '/w', tool: 'Bash', input: { command: 'ls' }, reply: async () => true, onClosed: () => {} });
    const notice = { message: 'Claude needs your permission', notificationType: 'permission_prompt' };
    env.at += 6 * SECOND;
    attention.noteHook('pig', 'Notification', notice);
    approvals.noteHook('pig', 'Notification', { session: 's1', ...notice });
    await look(SECOND);
    assert.equal(service.received.length, 0);
    if (early === 'not sent') {
      let tried = 0;
      env.send = async () => { tried++; throw Object.assign(new Error('busy'), { statusCode: 503 }); };
      env.locked = true;
      await look(SECOND);
      assert.equal(tried, 1);
      env.locked = false;
      await look(10 * SECOND);
      env.send = undefined;
    }
    if (early === 'in front') {
      // The app was in front on the phone, so nothing was sent before they came back.
      env.front.add(env.phones[0].id);
      env.locked = true;
      await look(SECOND);
      env.front.clear();
      env.locked = false;
      await look(30 * SECOND);
      assert.equal(service.received.length, 0);
    }
    for (let i = 0; i < 4; i++) {
      env.locked = true;
      await look(SECOND);
      await look(MINUTE);
      assert.equal(service.received.length, 1);
      env.locked = false;
      await look(30 * SECOND);
    }
    approvals.close();
  }
});

test('while a dropped request stands, a new prompt is told once and the old drop never again', async (t) => {
  const env = setup(t);
  const { createAttention } = loadTs('src/core/attention.ts');
  const { createApprovalDesk } = loadTs('src/core/approvals.ts');
  const attention = createAttention({ now: () => env.at, roster: () => [{ id: 'pig', provider: 'codex' }], jobs: () => [], cards: () => [], lastOutputAt: () => env.at });
  attention.onChange((now) => { env.needs = now.needs; env.approvals = approvals.list(); });
  const approvals = createApprovalDesk({
    now: () => env.at, on: () => true, away: () => true, paired: () => true, reach: () => true, available: () => true, attention, log: () => {}
  });
  const ask = (command, tool = 'Bash') => approvals.request({
    agent: 'pig', engine: 'codex', session: 's1', cwd: '/w', tool, input: { command }, reply: async () => true, onClosed: () => {}
  });
  const hook = (event, more = {}) => {
    attention.noteHook('pig', event, more);
    approvals.noteHook('pig', event, { session: 's1', ...more });
  };
  const sent = () => service.received.length;

  ask('touch x');
  hook('Stop');
  env.at += 9 * MINUTE;
  approvals.tick(env.at);
  await env.run(SECOND);
  assert.deepEqual(env.needs.map((n) => n.why), ['dropped']);
  const drop = env.needs[0].id;
  const before = sent();

  // Another request is held, answered and run, three times over.
  for (let i = 0; i < 3; i++) {
    hook('UserPromptSubmit');
    const held = ask(`npm ${i}`);
    await env.run(MINUTE);
    await approvals.answer(held.id, held.digest, 'allow', 'phone-1');
    hook('PostToolUse', { tool: 'Bash', input: { command: `npm ${i}` } });
    hook('Stop');
    await env.run(MINUTE);
    assert.deepEqual(env.needs.map((n) => n.id), [drop]);
  }
  assert.equal(sent(), before + 3, 'one for each held request, none for the drop again');

  // A prompt that no phone can show is in the terminal.
  hook('UserPromptSubmit');
  ask('foo', 'unknown_tool');
  await env.run(MINUTE);
  assert.equal(env.needs.length, 1);
  assert.notEqual(env.needs[0].id, drop);
  assert.equal(sent(), before + 4);
  await env.run(MINUTE);
  assert.equal(sent(), before + 4);
});

test('a job that waits for a reply makes one alert, with general text', async (t) => {
  const env = setup(t, { phones: 1 });
  env.ask('need-r-1', { job: 'job-1', reply: true, question: undefined });
  await env.run();
  await env.run(10 * MINUTE);
  assert.equal(service.received.length, 1);
  assert.equal(service.received[0].message.notification.body, 'text:alerts.decision');
});

test('a job that still waits for a reply is not said again after a restart, and is when it asks again', async (t) => {
  const env = setup(t);
  env.ask('need-r-1', { job: 'job-1', reply: true, question: undefined });
  await env.run();
  env.restart();
  env.needs[0] = { ...env.needs[0], id: 'need-s-1' };
  await env.run(MINUTE);
  assert.equal(service.received.length, 1);
  env.needs[0] = { ...env.needs[0], id: 'need-s-2', since: env.needs[0].since + MINUTE };
  await env.run(MINUTE);
  assert.equal(service.received.length, 2);
});

test('a request the bear has not taken is told once for its job, however often it comes and goes', async (t) => {
  const env = setup(t);
  await env.run();
  env.turnOn();
  await env.run(SECOND);
  const need = (id) => [{ id, kind: 'terminal', agent: 'god', job: 'job-1', why: 'not-taken', since: env.at }];
  env.needs = need('need-a-1');
  await env.run(MINUTE);
  assert.equal(service.received.length, 1);
  env.needs = [];
  await env.run(SECOND);
  env.needs = need('need-a-2');
  await env.run(MINUTE);
  assert.equal(service.received.length, 1);
});

test('a request made with the office not open is told once, and not taken after that is told too', async (t) => {
  const env = setup(t);
  await env.run();
  env.turnOn();
  await env.run(SECOND);
  const need = (id, why) => [{ id, kind: 'terminal', agent: 'god', job: 'job-1', why, since: env.at }];
  env.needs = need('need-a-1', 'office-closed');
  await env.run(MINUTE);
  env.needs = [];
  await env.run(SECOND);
  env.needs = need('need-a-2', 'office-closed');
  await env.run(MINUTE);
  assert.equal(service.received.length, 1);
  env.needs = need('need-a-3', 'not-taken');
  await env.run(MINUTE);
  assert.equal(service.received.length, 2);
});

test('hosted PWA origin is normalized and insecure non-localhost origins are rejected', async (t) => {
  const env = setup(t);
  let origin = 'https://phone.officespecies.com/some/path/';
  env.make = () => createAlertOutbox({
    dir: env.dir, store: env.store, needs: () => env.needs, jobs: () => env.jobs, approvals: () => env.approvals,
    people: () => env.needs.length, front: (device) => env.front.has(device),
    desk: () => ({ locked: env.locked, idleMs: env.at - env.lastInput }),
    origin: () => origin, lang: () => 'en', text: (k) => `text:${k}`,
    send: (...args) => send(...args), now: () => env.at, log: (line) => env.logs.push(line)
  });
  env.restart();
  env.ask();
  await env.run();
  assert.equal(service.received.length, 1);
  assert.ok(service.received[0].message.notification.navigate.startsWith('https://phone.officespecies.com/#/open/'));

  service.received.length = 0;
  origin = 'http://10.0.0.2:47820';
  env.ask('need-a-2', { question: { taskId: 'task-2', ref: { q: 'two', askedAt: '', labels: [], nth: 0 } } });
  await env.run();
  assert.equal(service.received.length, 0);
});

test('private and local IP addresses are classified and rejected before connecting', async () => {
  for (const priv of [
    '127.0.0.1', '127.255.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.1',
    '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1'
  ]) assert.equal(isPrivateOrLocalIp(priv), true, priv);

  for (const pub of ['142.250.190.46', '17.57.144.1', '2607:f8b0:4005:80b::200e']) {
    assert.equal(isPrivateOrLocalIp(pub), false, pub);
  }

  let called = 0;
  const keys = makePushKeys();
  const safeSend = createSafePushSend(async () => { called++; });
  for (const endpoint of [
    'https://127.0.0.1/push',
    'https://10.0.0.1/push',
    'https://169.254.169.254/latest/meta-data',
    'https://192.168.1.1/push',
    'https://[::1]/push',
    'https://[fd00::1]/push',
    'https://localhost/push',
    'http://fcm.googleapis.com/fcm/send/x'
  ]) {
    await assert.rejects(
      () => safeSend(
        { endpoint, keys: { p256dh: 'p', auth: 'a' } },
        '{}',
        { vapidDetails: { subject: 'https://example.invalid', ...keys }, TTL: 60, urgency: 'normal', topic: 't', timeout: 1000 }
      ),
      /not allowed/i,
      endpoint
    );
  }
  assert.equal(called, 0);

  // Even for an allowlisted hostname, DNS resolution to a private/local IP must fail before connecting.
  const webpush = await import('web-push');
  const dnsBlockedSend = createSafePushSend(webpush.sendNotification, {
    lookup: (_host, opts, cb) => {
      const done = typeof opts === 'function' ? opts : cb;
      if (typeof opts === 'object' && opts?.all) return done(null, [{ address: '169.254.169.254', family: 4 }]);
      return done(null, '169.254.169.254', 4);
    }
  });
  const sub = service.subscription('fcm.googleapis.com');
  await assert.rejects(
    () => dnsBlockedSend(sub, '{}', {
      vapidDetails: { subject: 'https://example.invalid', ...keys },
      TTL: 60,
      urgency: 'normal',
      topic: 't',
      timeout: 2000
    }),
    /disallowed IP/i
  );
});

test('web-push rejects HTTP 3xx redirects without following them, and outbox stops retrying', async (t) => {
  const https = require('node:https');
  let targetHits = 0;
  const target = https.createServer(require('../tools/phone-fixture/loopback-cert.cjs'), (_req, res) => {
    targetHits++;
    res.writeHead(201);
    res.end();
  });
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { target.closeAllConnections(); target.close(resolve); }));
  const targetUrl = `https://127.0.0.1:${target.address().port}/stolen`;

  for (const status of [301, 302, 307, 308]) {
    const env = setup(t);
    service.answer({ status, headers: { Location: targetUrl } });
    env.ask(`need-redir-${status}`, { question: { taskId: `task-${status}`, ref: { q: 'q', askedAt: '', labels: [], nth: 0 } } });
    await env.run();
    await env.run(HOUR);
    assert.equal(service.received.length, 1, `status ${status} must not retry`);
    assert.equal(service.received[0].status, status);
    assert.equal(targetHits, 0, `status ${status} must never follow Location redirect`);
    assert.equal(env.store.get(env.phones[0].id).alerts.stopped, false);
  }
});
