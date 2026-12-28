'use strict';
// The S1 test page's server, on loopback, with a stand-in for Apple's push service.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { createECDH, randomBytes, X509Certificate } = require('node:crypto');
const loadTs = require('./load-ts.cjs');
const { createS1 } = require('../tools/phone-ios/s1/server.cjs');

const { makeChain } = loadTs('src/main/phone/cert.ts');

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-ios-s1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const phone = () => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint: 'https://web.push.apple.com/QAbc', keys: { p256dh: ecdh.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } };
};

async function start(t, options = {}) {
  const pushed = [], timers = [], lines = [];
  const s1 = await createS1({
    address: '127.0.0.1', port: 0, stateDir: folder(t),
    send: async (...args) => { pushed.push(args); return { statusCode: 201, body: '' }; },
    schedule: (run, ms) => { timers.push({ run, ms }); },
    log: (line) => lines.push(line),
    ...options
  });
  t.after(() => s1.close());
  return { s1, pushed, timers, lines };
}

/** A request that trusts only the given root, as the phone does. */
function request(s1, { method = 'GET', path: p = '/', body, headers = {}, ca = s1.rootPem } = {})  {
  const url = new URL(s1.url);
  const agent = new https.Agent({ ca: ca ? [ca] : undefined });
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
const json = async (s1, options) => JSON.parse((await request(s1, options)).text);

test('a phone with only the profile\'s root gets the page and what it needs', async (t) => {
  const { s1 } = await start(t);
  const profile = fs.readFileSync(s1.profileFile, 'utf8');
  assert.match(profile, /<string>com\.apple\.security\.root<\/string>/);
  const data = profile.match(/<data>([\s\S]*?)<\/data>/)[1];
  const root = new X509Certificate(Buffer.from(data, 'base64'));
  assert.equal(root.subject, 'CN=Office Species 127.0.0.1');
  assert.equal(root.fingerprint256, s1.fingerprint);

  for (const [p, type] of [['/', /text\/html/], ['/app.js', /javascript/], ['/sw.js', /javascript/], ['/jsqr.js', /javascript/],
    ['/manifest.webmanifest', /manifest\+json/], ['/icon.png', /image\/png/]]) {
    const res = await request(s1, { path: p, ca: root.toString() });
    assert.equal(res.status, 200, p);
    assert.match(res.type, type, p);
  }
  const config = await json(s1, { path: '/config' });
  assert.equal(Buffer.from(config.publicKey, 'base64url').length, 65);
  assert.ok(config.qrText.startsWith(`${s1.url}/#`), 'the QR code is the address, with something after #');
  assert.equal(config.qrText, s1.qrText);
  assert.equal((await request(s1, { path: '/../server.cjs' })).status, 404);
  assert.equal((await request(s1, { headers: { Host: 'elsewhere.example' } })).status, 421);
});

test('the certificates and keys stay between runs, and a new address makes new ones', async (t) => {
  const stateDir = folder(t);
  const first = await start(t, { stateDir });
  const again = await start(t, { stateDir });
  assert.equal(again.s1.fingerprint, first.s1.fingerprint);
  assert.equal((await json(again.s1, { path: '/config' })).publicKey, (await json(first.s1, { path: '/config' })).publicKey);
  const moved = await start(t, { stateDir, address: '127.0.0.2', bind: '127.0.0.1' });
  assert.notEqual(moved.s1.fingerprint, first.s1.fingerprint);
  for (const name of fs.readdirSync(stateDir)) {
    if (name.endsWith('.json')) assert.equal(fs.statSync(path.join(stateDir, name)).mode & 0o777, 0o600, name);
  }
});

test('one alert goes 15 seconds after the tap, and the answer of Apple\'s service is shown', async (t) => {
  const { s1, pushed, timers, lines } = await start(t);
  const subscription = phone();
  assert.deepEqual(await json(s1, { method: 'POST', path: '/subscribe', body: subscription }), { seconds: 15 });
  assert.equal(pushed.length, 0);
  assert.deepEqual(timers.map((x) => x.ms), [15_000]);
  assert.equal(await json(s1, { path: '/result' }), null);
  await timers[0].run();
  assert.equal(pushed.length, 1);
  const [sent, payload, options] = pushed[0];
  assert.deepEqual(sent, subscription);
  const message = JSON.parse(payload);
  assert.equal(message.web_push, 8030);
  assert.equal(message.notification.title, 'Office Species');
  assert.equal(message.notification.navigate, `${s1.url}/#/open/test`);
  assert.equal(message.app_badge, 1);
  assert.equal(options.urgency, 'high');
  assert.ok(options.TTL > 0);
  assert.equal(Buffer.from(options.vapidDetails.publicKey, 'base64url').length, 65);
  const result = await json(s1, { path: '/result' });
  assert.equal(result.status, 201);
  assert.ok(lines.some((line) => line.includes('201')), 'the terminal shows it too');
  assert.ok(!lines.join('\n').includes(subscription.endpoint), 'and not the subscription');

  // The real web-push accepts these options, without anything being sent.
  const webpush = await import('web-push');
  const details = webpush.generateRequestDetails(sent, payload, options);
  assert.equal(details.headers.Urgency, 'high');
});

test('a refusal from the push service is shown with its text', async (t) => {
  const { s1, timers } = await start(t, {
    send: async () => { throw Object.assign(new Error('Received unexpected response code'), { statusCode: 403, body: '{"reason":"BadJwtToken"}' }); }
  });
  await json(s1, { method: 'POST', path: '/subscribe', body: phone() });
  await timers[0].run();
  const result = await json(s1, { path: '/result' });
  assert.equal(result.status, 403);
  assert.match(result.text, /BadJwtToken/);
});

test('only Apple\'s push service is ever sent to, and only from the page itself', async (t) => {
  const { s1, timers } = await start(t);
  for (const endpoint of ['http://web.push.apple.com/x', 'https://push.apple.com.evil.example/x', 'https://127.0.0.1/x', 'not a url']) {
    assert.equal((await request(s1, { method: 'POST', path: '/subscribe', body: { ...phone(), endpoint } })).status, 400, endpoint);
  }
  assert.equal((await request(s1, { method: 'POST', path: '/subscribe', body: phone(), headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await request(s1, { method: 'POST', path: '/subscribe', body: 'x'.repeat(70_000) })).status, 413);
  assert.equal((await request(s1, { method: 'POST', path: '/subscribe', body: '{' })).status, 400);
  assert.equal(timers.length, 0);
});

test('a report that isn\'t an object, or can\'t be printed, is refused and the server stays up', async (t) => {
  const { s1 } = await start(t);
  for (const body of ['null', '[]', '7', '"text"', '{"check":{"toString":1}}', '{"detail":{"toString":1,"valueOf":1}}']) {
    assert.equal((await request(s1, { method: 'POST', path: '/report', body })).status, 400, body);
  }
  assert.equal((await request(s1, { path: '/config' })).status, 200);
});

test('what the page finds is printed, and a made key is remembered', async (t) => {
  const stateDir = folder(t);
  const { s1, lines } = await start(t, { stateDir });
  assert.equal((await json(s1, { path: '/config' })).keyMadeAt, null);
  await request(s1, { method: 'POST', path: '/report', body: { check: 'key', ok: true, detail: 'made\u001b[31m\nnow', keyMadeAt: 1000 } });
  assert.ok(lines.some((line) => line.includes('key') && line.includes('made')), lines.join('\n'));
  assert.ok(!lines.join('').includes('\u001b'));
  const again = await start(t, { stateDir });
  assert.equal((await json(again.s1, { path: '/config' })).keyMadeAt, 1000);
});

test('your own certificate is served under its name, with no profile', async (t) => {
  const stateDir = folder(t);
  const chain = await makeChain('127.0.0.1', Date.now());
  const certFile = path.join(stateDir, 'own-chain.pem'), keyFile = path.join(stateDir, 'own-key.pem');
  fs.writeFileSync(certFile, chain.server + chain.intermediate);
  fs.writeFileSync(keyFile, chain.serverKey);
  const own = await start(t, { own: { certFile, keyFile, name: '127.0.0.1' } });
  assert.equal(own.s1.profileFile, null);
  const rootPem = new X509Certificate(Buffer.from(chain.root)).toString();
  assert.equal((await request(own.s1, { ca: rootPem })).status, 200);
  await assert.rejects(start(t, { own: { certFile, keyFile, name: 'other.example' } }), /name/);
});
