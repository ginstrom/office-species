'use strict';
// The S2 test page's server, on loopback, with a stand-in for Google's push service,
// and its service worker, run against stand-in windows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createECDH, randomBytes, X509Certificate } = require('node:crypto');
const { createS2 } = require('../tools/phone-android/s2/server.cjs');

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-android-s2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const phone = () => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: ecdh.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } };
};

async function start(t, options = {}) {
  const pushed = [], timers = [], lines = [];
  const stateDir = options.stateDir ?? folder(t);
  const s2 = await createS2({
    address: '127.0.0.1', port: 0,
    send: async (...args) => { pushed.push(args); return { statusCode: 201, body: '' }; },
    schedule: (run, ms) => { timers.push({ run, ms }); },
    log: (line) => lines.push(line),
    ...options, stateDir
  });
  t.after(() => s2.close());
  return { s2, stateDir, pushed, timers, lines };
}

/** A request that trusts only the certificate file the phone installs. */
function request(s2, { method = 'GET', path: p = '/', body, headers = {}, ca = new X509Certificate(fs.readFileSync(s2.certFile)).toString() } = {}) {
  const url = new URL(s2.url);
  const agent = new https.Agent({ ca: [ca] });
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port: url.port, method, path: p, agent, servername: '', // else Node checks the certificate against the Host header
      headers: { Host: url.host, ...(method === 'POST' ? { Origin: url.origin, 'Content-Type': 'application/json' } : {}), ...headers }
    }, (res) => {
      const parts = [];
      res.on('data', (part) => parts.push(part));
      res.on('end', () => {
        const raw = Buffer.concat(parts);
        resolve({ status: res.statusCode, type: res.headers['content-type'], text: raw.toString('utf8'), raw });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
}
const json = async (s2, options) => JSON.parse((await request(s2, options)).text);
const post = (s2, p, body, headers) => request(s2, { method: 'POST', path: p, body, headers });

test('the certificate file is the root, and with only it the phone gets everything the page needs', async (t) => {
  const { s2 } = await start(t);
  assert.match(s2.certFile, /office-species-127\.0\.0\.1\.crt$/);
  const root = new X509Certificate(fs.readFileSync(s2.certFile));
  assert.equal(root.subject, 'CN=Office Species 127.0.0.1');
  assert.equal(root.ca, true);
  assert.equal(root.fingerprint256, s2.fingerprint);

  for (const [p, type] of [['/', /text\/html/], ['/app.js', /javascript/], ['/sw.js', /javascript/], ['/jsqr.js', /javascript/],
    ['/manifest.webmanifest', /manifest\+json/]]) {
    const res = await request(s2, { path: p });
    assert.equal(res.status, 200, p);
    assert.match(res.type, type, p);
  }
  const manifest = await json(s2, { path: '/manifest.webmanifest' });
  assert.equal(manifest.display, 'standalone');
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((i) => i.sizes === `${size}x${size}`);
    const { raw, type } = await request(s2, { path: icon.src });
    assert.equal(type, 'image/png');
    if (process.platform === 'darwin') assert.deepEqual([raw.readUInt32BE(16), raw.readUInt32BE(20)], [size, size], 'the icon is the size it says');
  }
  const config = await json(s2, { path: '/config' });
  assert.equal(Buffer.from(config.publicKey, 'base64url').length, 65);
  assert.ok(config.qrText.startsWith(`${s2.url}/#`));
  assert.equal(config.qrText, s2.qrText);
  assert.equal((await request(s2, { path: '/../server.cjs' })).status, 404);
  assert.equal((await request(s2, { headers: { Host: 'elsewhere.example' } })).status, 421);
});

test('the certificate and keys stay between runs, readable only by you', async (t) => {
  const first = await start(t);
  const again = await start(t, { stateDir: first.stateDir });
  assert.equal(again.s2.fingerprint, first.s2.fingerprint);
  assert.equal((await json(again.s2, { path: '/config' })).publicKey, (await json(first.s2, { path: '/config' })).publicKey);
  for (const name of fs.readdirSync(first.stateDir)) {
    assert.equal(fs.statSync(path.join(first.stateDir, name)).mode & 0o777, 0o600, name);
  }
});

test('one alert goes 15 seconds after the tap, urgent, to the phone\'s subscription', async (t) => {
  const { s2, pushed, timers, lines } = await start(t);
  const subscription = phone();
  assert.deepEqual(JSON.parse((await post(s2, '/subscribe', subscription)).text), { seconds: 15 });
  assert.equal(pushed.length, 0);
  assert.deepEqual(timers.map((x) => x.ms), [15_000]);
  await timers[0].run();
  const [sent, payload, options] = pushed[0];
  assert.deepEqual(sent, subscription);
  assert.match(JSON.parse(payload).title, /Office Species/);
  assert.equal(options.urgency, 'high');
  assert.ok(options.TTL > 0);
  assert.equal((await json(s2, { path: '/result' })).status, 201);
  assert.ok(lines.some((line) => line.includes('201') && line.includes('fcm.googleapis.com')));
  assert.ok(!lines.join('\n').includes(subscription.endpoint), 'the subscription is not logged');

  // The real web-push accepts these options, without anything being sent.
  const webpush = await import('web-push');
  assert.equal(webpush.generateRequestDetails(sent, payload, options).headers.Urgency, 'high');
});

test('a refusal from the push service is shown with its text', async (t) => {
  const { s2, timers } = await start(t, {
    send: async () => { throw Object.assign(new Error('unexpected response'), { statusCode: 403, body: 'BadJwtToken' }); }
  });
  await post(s2, '/subscribe', phone());
  await timers[0].run();
  const result = await json(s2, { path: '/result' });
  assert.equal(result.status, 403);
  assert.match(result.text, /BadJwtToken/);
});

test('only Google\'s push service is ever sent to, and only from the page itself', async (t) => {
  const { s2, timers } = await start(t);
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.example/x', 'https://127.0.0.1/x', 'not a url']) {
    assert.equal((await post(s2, '/subscribe', { ...phone(), endpoint })).status, 400, endpoint);
  }
  assert.equal((await post(s2, '/subscribe', phone(), { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(s2, '/subscribe', 'x'.repeat(70_000))).status, 413);
  assert.equal((await post(s2, '/subscribe', '{')).status, 400);
  assert.equal((await post(s2, '/report', 'null')).status, 400);
  assert.equal(timers.length, 0);
});

test('a report that isn\'t an object, or can\'t be printed, is refused and the server stays up', async (t) => {
  const { s2 } = await start(t);
  for (const body of ['null', '[]', '7', '"text"', '{"check":{"toString":1}}', '{"detail":{"toString":1,"valueOf":1}}']) {
    assert.equal((await request(s2, { method: 'POST', path: '/report', body })).status, 400, body);
  }
  assert.equal((await request(s2, { path: '/config' })).status, 200);
});

test('what the phone finds is printed and kept, and a made key is remembered', async (t) => {
  const { s2, stateDir, lines } = await start(t);
  assert.equal((await json(s2, { path: '/config' })).keyMadeAt, null);
  await post(s2, '/report', { check: 'key', ok: true, detail: 'made\u001b[31m\nnow', keyMadeAt: 1000 });
  const kept = fs.readFileSync(s2.resultsFile, 'utf8');
  assert.match(kept, /key: OK made \[31m now/);
  assert.ok(!kept.includes('\u001b'));
  assert.ok(lines.some((line) => line.includes('key: OK')));
  const again = await start(t, { stateDir });
  assert.equal((await json(again.s2, { path: '/config' })).keyMadeAt, 1000);
});

/** The service worker, with stand-ins for the windows that are open. */
function worker(windows) {
  const listeners = {}, did = [];
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => {},
    clients: {
      claim: async () => {},
      matchAll: async () => windows.map((name) => ({ postMessage: (m) => did.push([name, m]), focus: async () => did.push([name, 'focus']) })),
      openWindow: async (url) => did.push(['new', url])
    },
    registration: { showNotification: async (title, options) => did.push([title, options]) }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../tools/phone-android/s2/page/sw.js'), 'utf8'), { self });
  const fire = async (type, event) => {
    let done;
    listeners[type]({ ...event, waitUntil: (p) => { done = p; } });
    await done;
  };
  return { fire, did };
}

test('a push shows an alert, even when its data can\'t be read', async () => {
  const { fire, did } = worker([]);
  await fire('push', { data: { json: () => ({ title: 'Office Species', body: 'b', tag: 's2-1' }) } });
  await fire('push', { data: { json: () => { throw new Error('bad'); } } });
  assert.equal(did.length, 2);
  assert.equal(did[0][1].tag, 's2-1');
  assert.equal(did[1][0], 'Office Species');
});

test('a tap says whether the app was closed or already open', async () => {
  const tap = { notification: { close: () => {} } };
  const closed = worker([]);
  await closed.fire('notificationclick', tap);
  assert.deepEqual(closed.did, [['new', '/#/tap/closed']]);
  const open = worker(['window']);
  await open.fire('notificationclick', tap);
  assert.deepEqual(JSON.parse(JSON.stringify(open.did)), [['window', { tapped: 'open' }], ['window', 'focus']]);
});
