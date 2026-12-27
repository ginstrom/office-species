'use strict';
/**
 * The S2 test page's server: on an Android phone, under our certificate on an IP
 * address, does Chrome install the page as an app, and do alerts arrive? A
 * throwaway, apart from the certificates, which are the app's own (src/main/phone/cert.ts).
 */

const { execFileSync } = require('node:child_process');
const { randomBytes, X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const loadTs = require('../../../test/load-ts.cjs');

const { makeChain, renewServer, fingerprint, daysLeft } = loadTs('src/main/phone/cert.ts');

const ALERT_MS = 15_000;
const MAX_BODY = 64 * 1024;
/** The push services want a mailto: or https: address. It's sent to Google, so it names nobody. */
const VAPID_SUBJECT = 'mailto:office-species@example.com';

const FILES = {
  '/': ['page/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['page/app.js', 'text/javascript; charset=utf-8'],
  '/sw.js': ['page/sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['page/manifest.webmanifest', 'application/manifest+json'],
  '/jsqr.js': [require.resolve('jsqr'), 'text/javascript; charset=utf-8']
};
const ICON = path.join(__dirname, '../../../build/icon.png');

/**
 * The app's icon at the sizes a manifest names, made here so that no copy is committed.
 * Only a Mac has `sips`; elsewhere, which is only CI, the large one stands in.
 */
function icons(stateDir) {
  return Object.fromEntries([192, 512].map((size) => {
    let file = ICON;
    if (process.platform === 'darwin') {
      file = path.join(stateDir, `icon-${size}.png`);
      execFileSync('sips', ['-z', String(size), String(size), ICON, '--out', file], { stdio: 'ignore' });
      fs.chmodSync(file, 0o600);
    }
    return [`/icon-${size}.png`, [file, 'image/png']];
  }));
}

/** Written whole or not at all, and readable only by you. */
function write(file, data) {
  fs.writeFileSync(`${file}.tmp`, data, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}
function read(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The same chain for the same address, so the certificate is installed on the phone only once. */
async function ownChain(stateDir, address, now) {
  const file = path.join(stateDir, `chain-${address.replace(/[^0-9a-f.]/gi, '-')}.json`);
  let chain = read(file);
  if (!chain) chain = await makeChain(address, now);
  else if (daysLeft(chain.server, now) < 30) Object.assign(chain, await renewServer(chain, address, now));
  if (chain.root instanceof Uint8Array) chain.root = Buffer.from(chain.root).toString('base64');
  write(file, JSON.stringify(chain));
  return { ...chain, root: Buffer.from(chain.root, 'base64') };
}

/** A phone could otherwise make this computer send requests anywhere. */
function isSubscription(s) {
  try {
    const url = new URL(s.endpoint);
    return url.protocol === 'https:' && /\.(googleapis|google)\.com$/.test(url.hostname)
      && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string';
  } catch {
    return false;
  }
}

/** Text from the page, fit for a terminal. */
const printable = (value) => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').slice(0, 500);

async function createS2(o) {
  const { address, stateDir, log = console.log, now = Date.now } = o;
  const schedule = o.schedule ?? ((run, ms) => setTimeout(run, ms).unref());
  const webpush = await import('web-push');
  const send = o.send ?? webpush.sendNotification;

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const vapidFile = path.join(stateDir, 'vapid.json');
  const vapid = read(vapidFile) ?? webpush.generateVAPIDKeys();
  write(vapidFile, JSON.stringify(vapid));
  const keyFile = path.join(stateDir, 'key.json');
  const resultsFile = path.join(stateDir, 'results.log');

  const files = { ...FILES, ...icons(stateDir) };
  const chain = await ownChain(stateDir, address, now());
  const certFile = path.join(stateDir, `office-species-${address.replace(/:/g, '-')}.crt`);
  write(certFile, chain.root);

  let origin, qrText, result = null, alerts = 0;
  const code = randomBytes(4).toString('hex');

  async function alert(subscription) {
    const n = ++alerts;
    const message = { title: `Office Species テスト ${n}`, body: '返事を待っている人がいます / Someone needs an answer', tag: `s2-${n}` };
    const at = now();
    try {
      const res = await send(subscription, JSON.stringify(message), {
        vapidDetails: { subject: VAPID_SUBJECT, ...vapid }, TTL: 3600, urgency: 'high', timeout: 20_000
      });
      result = { at, status: res.statusCode, text: printable(res.body) };
    } catch (error) {
      result = { at, status: error.statusCode ?? null, text: printable(error.body || error.message) };
    }
    log(`[alert ${n}] ${new URL(subscription.endpoint).hostname} answered ${result.status ?? 'nothing'} ${result.text}`);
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

  const server = https.createServer({ cert: chain.server + chain.intermediate, key: chain.serverKey, minVersion: 'TLSv1.3' }, (req, res) => {
    if (req.headers.host !== new URL(origin).host) return answer(res, 421, { error: 'host' });
    const where = req.url.split('?')[0];
    if (req.method === 'GET') {
      if (where === '/config') return answer(res, 200, { publicKey: vapid.publicKey, qrText, keyMadeAt: read(keyFile)?.at ?? null });
      if (where === '/result') return answer(res, 200, result);
      if (Object.hasOwn(files, where)) {
        const [file, type] = files[where];
        log(`[page] GET ${where}`);
        return answer(res, 200, fs.readFileSync(path.resolve(__dirname, file)), type);
      }
    } else if (req.method === 'POST' && where === '/subscribe') {
      return post(req, res, (subscription) => {
        if (!isSubscription(subscription)) return answer(res, 400, { error: 'not a subscription from Google' });
        result = null;
        schedule(() => alert(subscription), ALERT_MS);
        log(`[alert] one in ${ALERT_MS / 1000} seconds: lock the phone or close the app now.`);
        answer(res, 200, { seconds: ALERT_MS / 1000 });
      });
    } else if (req.method === 'POST' && where === '/report') {
      return post(req, res, (body) => {
        const line = `${printable(body.check)}: ${body.ok ? 'OK' : 'NG'} ${printable(body.detail)}`;
        log(`[phone] ${line}`);
        fs.appendFileSync(resultsFile, `${new Date(now()).toISOString()} ${line}\n`, { mode: 0o600 });
        if (Number.isFinite(body.keyMadeAt)) write(keyFile, JSON.stringify({ at: body.keyMadeAt }));
        answer(res, 200, {});
      });
    }
    answer(res, 404, { error: 'not found' });
  });
  server.on('tlsClientError', (error) => log(`[tls] refused: ${printable(error.message)}`));
  await new Promise((resolve, reject) => server.once('error', reject).listen(o.port ?? 47832, o.bind ?? address, resolve));
  origin = new URL(`https://${address.includes(':') ? `[${address}]` : address}:${server.address().port}`).origin;
  qrText = `${origin}/#s2-${code}`;

  return {
    url: origin, qrText, certFile, resultsFile, fingerprint: fingerprint(chain.root),
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); })
  };
}

module.exports = { createS2 };
