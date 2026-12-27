'use strict';
/**
 * The S1 test page's server: does an app on an iPhone's Home Screen, under our
 * certificate on an IP address, get alerts? A throwaway, apart from the certificates,
 * which are the app's own (src/main/phone/cert.ts).
 */

const { createHash, randomBytes, X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const loadTs = require('../../../test/load-ts.cjs');

const { makeChain, renewServer, readOwnCertificate, fingerprint, daysLeft } = loadTs('src/main/phone/cert.ts');

const ALERT_MS = 15_000;
const MAX_BODY = 64 * 1024;
/** Apple wants a mailto: or https: address here. It's sent to Apple, so it names nobody. */
const VAPID_SUBJECT = 'mailto:office-species@example.com';

const FILES = {
  '/': ['page/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['page/app.js', 'text/javascript; charset=utf-8'],
  '/sw.js': ['page/sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['page/manifest.webmanifest', 'application/manifest+json'],
  '/jsqr.js': [require.resolve('jsqr'), 'text/javascript; charset=utf-8'],
  '/icon.png': ['../../../build/icon.png', 'image/png']
};

/** Written whole or not at all, and readable only by you. */
function write(file, text) {
  fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}
function read(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The same chain for the same address, so the root is installed on the phone only once. */
async function ownChain(stateDir, address, now) {
  const file = path.join(stateDir, `chain-${address.replace(/[^0-9a-f.]/gi, '-')}.json`);
  let chain = read(file);
  if (!chain) chain = { ...await makeChain(address, now), made: now };
  else if (daysLeft(chain.server, now) < 30) Object.assign(chain, await renewServer(chain, address, now));
  if (chain.root instanceof Uint8Array) chain.root = Buffer.from(chain.root).toString('base64');
  write(file, JSON.stringify(chain));
  return { ...chain, root: Buffer.from(chain.root, 'base64') };
}

/** The profile an iPhone installs: the root, and nothing else. */
function profile(root, address) {
  const uuid = (what) => createHash('sha256').update(root).update(what).digest('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5').toUpperCase();
  const id = `dev.office-species.s1.${uuid('id').slice(0, 8)}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadIdentifier</key><string>${id}</string>
  <key>PayloadUUID</key><string>${uuid('profile')}</string>
  <key>PayloadDisplayName</key><string>Office Species test ${address}</string>
  <key>PayloadContent</key><array><dict>
    <key>PayloadType</key><string>com.apple.security.root</string>
    <key>PayloadVersion</key><integer>1</integer>
    <key>PayloadIdentifier</key><string>${id}.root</string>
    <key>PayloadUUID</key><string>${uuid('root')}</string>
    <key>PayloadDisplayName</key><string>Office Species ${address}</string>
    <key>PayloadCertificateFileName</key><string>office-species.cer</string>
    <key>PayloadContent</key><data>${root.toString('base64')}</data>
  </dict></array>
</dict></plist>
`;
}

/** A phone could otherwise make this computer send requests anywhere. */
function isSubscription(s) {
  try {
    const url = new URL(s.endpoint);
    return url.protocol === 'https:' && url.hostname.endsWith('.push.apple.com')
      && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string';
  } catch {
    return false;
  }
}

/** Text from the page, fit for a terminal. */
const printable = (value) => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').slice(0, 500);

async function createS1(o) {
  const { address, stateDir, own, log = console.log, now = Date.now } = o;
  const schedule = o.schedule ?? ((run, ms) => setTimeout(run, ms).unref());
  const webpush = await import('web-push');
  const send = o.send ?? webpush.sendNotification;

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const vapidFile = path.join(stateDir, 'vapid.json');
  const vapid = read(vapidFile) ?? webpush.generateVAPIDKeys();
  write(vapidFile, JSON.stringify(vapid));
  const keyFile = path.join(stateDir, 'key.json');

  let tls, host = address, rootPem = null, print = null, profileFile = null;
  if (own) {
    const name = own.name ?? new X509Certificate(fs.readFileSync(own.certFile)).subjectAltName?.match(/DNS:([^,\s]+)/)?.[1] ?? address;
    const made = readOwnCertificate({ name, chainFile: own.certFile, keyFile: own.keyFile }, now());
    if (made.error) throw new Error(`Your certificate can't be used (${made.error}) for the name ${name}`);
    tls = { cert: made.chain, key: made.key };
    host = name;
  } else {
    const chain = await ownChain(stateDir, address, now());
    tls = { cert: chain.server + chain.intermediate, key: chain.serverKey };
    rootPem = new X509Certificate(chain.root).toString();
    print = fingerprint(chain.root);
    profileFile = path.join(stateDir, `office-species-${address.replace(/:/g, '-')}.mobileconfig`);
    write(profileFile, profile(chain.root, address));
  }

  let origin, qrText, result = null, alerts = 0;
  const code = randomBytes(4).toString('hex');

  async function alert(subscription) {
    const message = {
      web_push: 8030,
      notification: {
        title: 'Office Species', body: '返事を待っている人がいます / Someone needs an answer',
        tag: `s1-${++alerts}`, navigate: `${origin}/#/open/test`, lang: 'ja'
      },
      app_badge: 1
    };
    const at = now();
    try {
      const res = await send(subscription, JSON.stringify(message), {
        vapidDetails: { subject: VAPID_SUBJECT, ...vapid }, TTL: 3600, urgency: 'high', timeout: 20_000
      });
      result = { at, status: res.statusCode, text: printable(res.body) };
    } catch (error) {
      result = { at, status: error.statusCode ?? null, text: printable(error.body || error.message) };
    }
    log(`[alert] ${new URL(subscription.endpoint).hostname} answered ${result.status ?? 'nothing'} ${result.text}`);
  }

  function answer(res, status, body, type = 'application/json') {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  }

  function post(req, res, handle) {
    if (req.headers.origin !== origin) return answer(res, 403, { error: 'origin' });
    const parts = [];
    let size = 0;
    req.on('data', (part) => {
      size += part.length;
      if (size <= MAX_BODY) parts.push(part);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return answer(res, 413, { error: 'too large' });
      let body;
      try {
        body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      } catch {
        return answer(res, 400, { error: 'not JSON' });
      }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return answer(res, 400, { error: 'not an object' });
      // What the phone sends must never stop the server: {"toString":1} can't even be printed.
      try {
        handle(body);
      } catch {
        answer(res, 400, { error: 'bad request' });
      }
    });
  }

  const server = https.createServer({ ...tls, minVersion: 'TLSv1.3' }, (req, res) => {
    if (req.headers.host !== new URL(origin).host) return answer(res, 421, { error: 'host' });
    const where = req.url.split('?')[0];
    if (req.method === 'GET') {
      if (where === '/config') return answer(res, 200, { publicKey: vapid.publicKey, qrText, keyMadeAt: read(keyFile)?.at ?? null });
      if (where === '/result') return answer(res, 200, result);
      if (Object.hasOwn(FILES, where)) {
        const [file, type] = FILES[where];
        log(`[page] GET ${where}`);
        return answer(res, 200, fs.readFileSync(path.resolve(__dirname, file)), type);
      }
    } else if (req.method === 'POST' && where === '/subscribe') {
      return post(req, res, (subscription) => {
        if (!isSubscription(subscription)) return answer(res, 400, { error: 'not a subscription from Apple' });
        result = null;
        schedule(() => alert(subscription), ALERT_MS);
        log(`[alert] allowed. One alert in ${ALERT_MS / 1000} seconds: lock the phone now.`);
        answer(res, 200, { seconds: ALERT_MS / 1000 });
      });
    } else if (req.method === 'POST' && where === '/report') {
      return post(req, res, (body) => {
        log(`[phone] ${printable(body.check)}: ${body.ok ? 'OK' : 'NG'} ${printable(body.detail)}`);
        if (Number.isFinite(body.keyMadeAt)) write(keyFile, JSON.stringify({ at: body.keyMadeAt }));
        answer(res, 200, {});
      });
    }
    answer(res, 404, { error: 'not found' });
  });
  server.on('tlsClientError', (error) => log(`[tls] refused: ${printable(error.message)}`));
  await new Promise((resolve, reject) => server.once('error', reject).listen(o.port ?? 47831, o.bind ?? address, resolve));
  const { port } = server.address();
  origin = new URL(`https://${host.includes(':') ? `[${host}]` : host}:${port}`).origin;
  qrText = `${origin}/#s1-${code}`;

  return {
    url: origin, qrText, rootPem, fingerprint: print, profileFile,
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); })
  };
}

module.exports = { createS1 };
