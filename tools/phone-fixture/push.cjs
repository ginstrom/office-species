'use strict';
// A STAND-IN PUSH SERVICE, for tests and demos: HTTPS on loopback, playing the phone's part too, so it can decrypt
// what the office sends (RFC 8291). A subscription it makes names Apple's or Google's own host, as a real one
// does, and `toStandIn` sends the request here instead. So nothing leaves this computer.

const crypto = require('node:crypto');
const https = require('node:https');
const loadTs = require('../../test/load-ts.cjs');

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');

/** `send` with every request turned to `url`, which has to be on this computer. web-push speaks only HTTPS. */
function toStandIn(url, send) {
  const to = new URL(url);
  if (to.protocol !== 'https:' || !['127.0.0.1', 'localhost', '[::1]'].includes(to.hostname)) {
    throw new Error('a stand-in push service is an https address on this computer');
  }
  // Its certificate is its own, and the request never leaves the computer.
  const agent = new https.Agent({ rejectUnauthorized: false });
  return (subscription, payload, options) => {
    const endpoint = new URL(subscription.endpoint);
    endpoint.protocol = to.protocol;
    endpoint.host = to.host;
    return send({ ...subscription, endpoint: endpoint.href }, payload, { ...options, agent });
  };
}

/** `onPush` is told of each request as it arrives. */
async function createPushService({ onPush } = {}) {
  const http_ece = require('http_ece');
  const { makeChain } = loadTs('src/main/phone/cert.ts');
  const made = await makeChain('127.0.0.1', Date.now());
  /** By the endpoint's path. */
  const phones = new Map();
  const received = [];
  /** What the next requests are answered with, then 201 again. */
  const answers = [];

  const server = https.createServer({ cert: made.server + made.intermediate, key: made.serverKey }, (req, res) => {
    const parts = [];
    req.on('data', (part) => parts.push(part));
    req.on('end', () => {
      const phone = phones.get(req.url);
      const answer = answers.shift() ?? { status: phone ? 201 : 404 };
      let message = null;
      try {
        const clear = http_ece.decrypt(Buffer.concat(parts), { version: 'aes128gcm', privateKey: phone.ecdh, authSecret: phone.auth });
        message = JSON.parse(clear.toString('utf8'));
      } catch { /* kept as null: the test sees it */ }
      received.push({ path: req.url, headers: req.headers, message, status: answer.status });
      onPush?.(received);
      res.writeHead(answer.status, answer.headers ?? {});
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `https://127.0.0.1:${server.address().port}`;

  return {
    url,
    received,
    answer(...next) { answers.push(...next); },
    subscription(host = 'fcm.googleapis.com') {
      const ecdh = crypto.createECDH('prime256v1');
      ecdh.generateKeys();
      const auth = crypto.randomBytes(16);
      const path = `/push/${b64(crypto.randomBytes(12))}`;
      phones.set(path, { ecdh, auth: b64(auth) });
      return { endpoint: `https://${host}${path}`, keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(auth) } };
    },
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    })
  };
}

module.exports = { createPushService, toStandIn };
