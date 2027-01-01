'use strict';
/**
 * Stands in for the desktop in phase 1: pairs, reconnects and checks the phone's signatures, with the desktop's own
 * noise.ts and Node's crypto. Listens on this computer only, unless HOST says otherwise. For a phone on USB or adb: adb reverse tcp:8799 tcp:8799
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
// The desktop's own copy: React Native brings an older one.
const { WebSocketServer } = require('../../node_modules/ws');
const loadTs = require('../../test/load-ts.cjs');
const noise = loadTs('src/shared/phone/noise.ts');
const { ownVersions, writeOpening } = loadTs('src/shared/phone/channel.ts');
const { RELAY_PROTOCOL_VERSION } = loadTs('src/shared/phone/relayProtocol.ts');
const { statement } = require('./statement.cjs');

const say = (what, more) => console.log(JSON.stringify({ at: new Date().toISOString(), what, ...more }));
const b64 = (b) => Buffer.from(b).toString('base64');
const verify = (key, data, signature) => crypto.verify('sha256', data,
  crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(signature, 'base64'));
const curve = (key) => crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyDetails.namedCurve;

/** The same as in App.tsx. The stand-in has only one version, so neither end sends it. */
const OPENING = writeOpening(ownVersions(RELAY_PROTOCOL_VERSION));
const desktop = noise.generateStaticKeyPair();
const server = new WebSocketServer({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 8799) });
server.on('listening', () => say('listening', server.address()));

server.on('connection', (socket, request) => {
  say('connected', { origin: request.headers.origin ?? null });
  const secret = noise.generatePairingSecret();
  const base = { role: 'desktop', opening: OPENING, routeId: 'phase1' };
  let handshake = noise.createPairingHandshake({ ...base, localStatic: desktop, pairingSecret: secret });
  let session = null;
  let phoneKey = null;
  let keys = null;
  let challenge = null;
  const used = new Set();
  const send = (m) => socket.send(session.encrypt(Buffer.from(JSON.stringify(m))));
  // In the app this comes from the QR code.
  socket.send(JSON.stringify({ desktopKey: b64(desktop.publicKey), secret: b64(secret), routeId: base.routeId }));

  socket.on('message', (data) => {
    try {
      if (!session) {
        handshake.readMessage(data);
        socket.send(handshake.writeMessage());
        session = handshake.split();
        say(phoneKey ? 'reconnected' : 'paired', { code: session.verificationCode() });
        phoneKey ??= session.remoteStaticPublicKey;
        return;
      }
      const m = JSON.parse(Buffer.from(session.decrypt(data)).toString('utf8'));
      if (m.t === 'report') return say('report', m.report);
      if (m.t === 'reconnect') {
        handshake = noise.createSessionHandshake({ ...base, channelId: 'one', localStatic: desktop, remoteStaticPublicKey: phoneKey });
        session = null;
        return;
      }
      if (m.t === 'keys') {
        keys = m.keys;
        const good = verify(keys.identity, statement('identity', session.handshakeHash, ''), m.signature);
        say('identity key', { good, curve: curve(keys.identity), authorizeCurve: keys.authorize && curve(keys.authorize) });
        challenge = b64(crypto.randomBytes(32));
        return send({ t: 'checked', good, challenge });
      }
      if (m.t === 'authorize') {
        const good = !used.has(challenge) && verify(keys.authorize, statement('authorize', session.handshakeHash, `${challenge}\n${m.action}`), m.signature);
        // The same signature for another action, and for another session, has to fail.
        const otherAction = verify(keys.authorize, statement('authorize', session.handshakeHash, `${challenge}\nrm -rf /`), m.signature);
        const otherSession = verify(keys.authorize, statement('authorize', new Uint8Array(64), `${challenge}\n${m.action}`), m.signature);
        used.add(challenge);
        say('authorization', { good, otherAction, otherSession, promptMs: m.ms });
        challenge = b64(crypto.randomBytes(32));
        return send({ t: 'checked', good, challenge });
      }
      if (m.t === 'push') {
        // The token can receive notifications, so it goes to a file and not to the log.
        if (process.env.TOKENS) fs.appendFileSync(process.env.TOKENS, `${JSON.stringify({ os: m.os, token: m.token })}\n`, { mode: 0o600 });
        return say('push token', { os: m.os, length: m.token.length });
      }
      if (m.t === 'big') return send({ t: 'big', size: m.text.length, text: m.text });
    } catch (e) {
      say('failed', { error: e.message });
      socket.close();
    }
  });
  socket.on('close', (code) => say('closed', { code }));
});
