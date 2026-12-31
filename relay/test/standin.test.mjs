import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const relayDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(relayDir, '..');
const require = createRequire(import.meta.url);
const loadTs = require(path.join(repoRoot, 'test', 'load-ts.cjs'));

const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const {
  PAIR_CHANNEL_ID,
  RELAY_HEARTBEAT_PING,
  RELAY_HEARTBEAT_PONG,
  RELAY_SUBPROTOCOL,
  decodeRelayFrame,
  encodeRelayFrame
} = loadTs('src/shared/phone/relayProtocol.ts');
const {
  captureAndStripInvitation,
  deriveDefaultRelayOrigin,
  FeasibilityPhoneClient,
  MemoryFeasibilityStore
} = loadTs('relay/feasibility/pwa/client.ts');
const { DesktopSim } = await import('../feasibility/desktop-sim.mjs');
const { startStandinRelay } = await import('../local/standin.mjs');
const { startLocalDev, formatEmulatorCommands } = await import('../local/dev-local.mjs');

const ALLOWED_PWA_ORIGIN = 'http://127.0.0.1:8788';

class RawWsHarness {
  constructor(ws) {
    this.ws = ws;
    this.queue = [];
    this.waiters = [];
    this.closedInfo = null;
    this.closeWaiters = [];

    ws.on('message', (data, isBinary) => {
      const value = isBinary ? new Uint8Array(data) : data.toString('utf8');
      const waiter = this.waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(value);
      } else {
        this.queue.push(value);
      }
    });

    ws.on('close', (code, reasonBuf) => {
      const info = { code, reason: reasonBuf.toString('utf8') };
      this.closedInfo = info;
      while (this.waiters.length > 0) {
        const w = this.waiters.shift();
        clearTimeout(w.timer);
        w.reject(new Error(`WebSocket closed (${info.code})`));
      }
      while (this.closeWaiters.length > 0) {
        const cw = this.closeWaiters.shift();
        clearTimeout(cw.timer);
        cw.resolve(info);
      }
    });
  }

  send(data) {
    this.ws.send(data);
  }

  close(code = 1000, reason = '') {
    try {
      this.ws.close(code, reason);
    } catch {
      // ignore
    }
  }

  nextMessage(timeoutMs = 3000) {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift());
    if (this.closedInfo) return Promise.reject(new Error(`Already closed (${this.closedInfo.code})`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('Timed out waiting for message'));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  waitForClose(timeoutMs = 3000) {
    if (this.closedInfo) return Promise.resolve(this.closedInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.closeWaiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.closeWaiters.splice(idx, 1);
        reject(new Error('Timed out waiting for close'));
      }, timeoutMs);
      this.closeWaiters.push({ resolve, reject, timer });
    });
  }

  async expectNoMessage(waitMs = 60) {
    if (this.queue.length > 0) throw new Error('Unexpected queued message');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.ws.off('message', onMsg);
        resolve();
      }, waitMs);
      const onMsg = () => {
        clearTimeout(timer);
        this.ws.off('message', onMsg);
        reject(new Error('Unexpected message received'));
      };
      this.ws.on('message', onMsg);
    });
  }
}

/** The frame, checked to be this kind on this channel with a connection number. */
function nextIs(message, channelId, kind) {
  const frame = decodeRelayFrame(message);
  assert.deepEqual(frame, { channelId, connection: frame?.connection, kind });
  assert.ok(Number.isSafeInteger(frame.connection));
  return frame;
}

async function openRawWs(url, options) {
  const ws = options?.protocols ? new WebSocket(url, options.protocols, options) : new WebSocket(url, options);
  const harness = new RawWsHarness(ws);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS connect timeout')), 3000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    ws.once('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { statusCode: res.statusCode }));
    });
  });
  return harness;
}

function createOriginFetch(origin) {
  return (url, init = {}) => {
    const headers = new Headers(init.headers ?? {});
    headers.set('Origin', origin);
    return fetch(url, { ...init, headers });
  };
}

function createOriginWebSocketFactory(origin) {
  return (url, protocols) =>
    new WebSocket(url, protocols, {
      headers: { Origin: origin }
    });
}

test('standin.mjs implements X3 registration without an invite code, CORS, Origin/Cookie rejection, and ticket minting', async () => {
  const relay = await startStandinRelay({
    allowedPwaOrigin: ALLOWED_PWA_ORIGIN
  });

  try {
    const health = await fetch(`${relay.relayOrigin}/v1/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    const cookieReg = await fetch(`${relay.relayOrigin}/v1/register`, {
      method: 'POST',
      headers: { Cookie: 'foo=bar' }
    });
    assert.equal(cookieReg.status, 403);

    const regRes = await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST' });
    assert.equal(regRes.status, 201);
    const { routeId, desktopToken, expiresAt } = await regRes.json();
    assert.ok(routeId);
    assert.ok(desktopToken);
    assert.ok(expiresAt > Date.now());

    // CORS preflight on /v1/tickets
    const badCors = await fetch(`${relay.relayOrigin}/v1/tickets`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.test' }
    });
    assert.equal(badCors.status, 403);

    const goodCors = await fetch(`${relay.relayOrigin}/v1/tickets`, {
      method: 'OPTIONS',
      headers: { Origin: ALLOWED_PWA_ORIGIN }
    });
    assert.equal(goodCors.status, 204);
    assert.equal(goodCors.headers.get('Access-Control-Allow-Origin'), ALLOWED_PWA_ORIGIN);
    assert.equal(goodCors.headers.get('Access-Control-Allow-Credentials'), null);

    // Desktop ticket minting + Origin/Cookie rejection on WS upgrade
    const dTicketRes = await fetch(`${relay.relayOrigin}/v1/tickets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${desktopToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeId, role: 'desktop' })
    });
    assert.equal(dTicketRes.status, 200);
    const dTicket = await dTicketRes.json();

    const pTicketRes = await fetch(`${relay.relayOrigin}/v1/tickets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${desktopToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeId, role: 'phone', channelId: 'ch1' })
    });
    assert.equal(pTicketRes.status, 200);
    const pTicket = await pTicketRes.json();
    assert.ok(pTicket.renewalToken);

    // Desktop WS rejects Origin and Cookie
    await assert.rejects(
      () =>
        openRawWs(`${relay.relayOrigin.replace('http', 'ws')}/v1/ws/desktop?route=${routeId}`, {
          headers: { Authorization: `Bearer ${dTicket.ticket}`, Origin: ALLOWED_PWA_ORIGIN }
        }),
      (err) => err.statusCode === 403
    );
    await assert.rejects(
      () =>
        openRawWs(`${relay.relayOrigin.replace('http', 'ws')}/v1/ws/desktop?route=${routeId}`, {
          headers: { Authorization: `Bearer ${dTicket.ticket}`, Cookie: 'a=b' }
        }),
      (err) => err.statusCode === 403
    );

    // Phone WS rejects missing/wrong Origin and Cookie
    await assert.rejects(
      () =>
        openRawWs(`${relay.relayOrigin.replace('http', 'ws')}/v1/ws/phone?route=${routeId}`, {
          protocols: [RELAY_SUBPROTOCOL, `ticket.${pTicket.ticket}`],
          headers: { Origin: 'https://evil.example.test' }
        }),
      (err) => err.statusCode === 403
    );
    await assert.rejects(
      () =>
        openRawWs(`${relay.relayOrigin.replace('http', 'ws')}/v1/ws/phone?route=${routeId}`, {
          protocols: [RELAY_SUBPROTOCOL, `ticket.${pTicket.ticket}`],
          headers: { Origin: ALLOWED_PWA_ORIGIN, Cookie: 'x=y' }
        }),
      (err) => err.statusCode === 403
    );

    // Phone renewal works with Origin === allowedPwaOrigin
    const renewRes = await fetch(`${relay.relayOrigin}/v1/tickets`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pTicket.renewalToken}`,
        Origin: ALLOWED_PWA_ORIGIN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ routeId, role: 'phone', channelId: 'ch1' })
    });
    assert.equal(renewRes.status, 200);
    assert.equal(renewRes.headers.get('Access-Control-Allow-Origin'), ALLOWED_PWA_ORIGIN);
  } finally {
    await relay.close();
  }
});

test('standin.mjs multiplexes pair + 5 phone cap, isolates channels, auto-responds ping, revokes, and resets tickets', async () => {
  const loggedLines = [];
  const relay = await startStandinRelay({
    allowedPwaOrigin: ALLOWED_PWA_ORIGIN,
    onLog: (line) => loggedLines.push(line)
  });

  try {
    const reg = await (await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST' })).json();
    const mint = async (role, channelId, token = reg.desktopToken, headers = {}) => {
      const res = await fetch(`${relay.relayOrigin}/v1/tickets`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...headers
        },
        body: JSON.stringify({ routeId: reg.routeId, role, channelId })
      });
      return { status: res.status, json: await res.json() };
    };

    const dTicket = (await mint('desktop')).json.ticket;
    const pairTicket = (await mint('pair')).json.ticket;
    const phones = [];
    for (let i = 1; i <= PHONE_LIMITS.phones; i++) {
      const res = await mint('phone', `ph-${i}`);
      assert.equal(res.status, 200);
      phones.push(res.json);
    }
    const sixth = await mint('phone', 'ph-6');
    assert.equal(sixth.status, 409);

    const wsBase = relay.relayOrigin.replace('http', 'ws');
    const desktopWs = await openRawWs(`${wsBase}/v1/ws/desktop?route=${reg.routeId}`, {
      headers: { Authorization: `Bearer ${dTicket}` }
    });
    const pairWs = await openRawWs(`${wsBase}/v1/ws/phone?route=${reg.routeId}`, {
      protocols: [RELAY_SUBPROTOCOL, `ticket.${pairTicket}`],
      headers: { Origin: ALLOWED_PWA_ORIGIN }
    });
    assert.equal(pairWs.ws.protocol, RELAY_SUBPROTOCOL);
    nextIs(await desktopWs.nextMessage(), PAIR_CHANNEL_ID, 'open');

    const p1Ws = await openRawWs(`${wsBase}/v1/ws/phone?route=${reg.routeId}`, {
      protocols: [RELAY_SUBPROTOCOL, `ticket.${phones[0].ticket}`],
      headers: { Origin: ALLOWED_PWA_ORIGIN }
    });
    nextIs(await desktopWs.nextMessage(), 'ph-1', 'open');

    const p2Ws = await openRawWs(`${wsBase}/v1/ws/phone?route=${reg.routeId}`, {
      protocols: [RELAY_SUBPROTOCOL, `ticket.${phones[1].ticket}`],
      headers: { Origin: ALLOWED_PWA_ORIGIN }
    });
    const openP2 = nextIs(await desktopWs.nextMessage(), 'ph-2', 'open');

    // Edge ping/pong without forwarding to desktop
    p1Ws.send(RELAY_HEARTBEAT_PING);
    assert.equal(await p1Ws.nextMessage(), RELAY_HEARTBEAT_PONG);
    await desktopWs.expectNoMessage(50);

    // Channel isolation: p1 -> desktop only (never p2 or pair)
    p1Ws.send(new Uint8Array([1, 2, 3]));
    const f1 = decodeRelayFrame(await desktopWs.nextMessage());
    assert.equal(f1.channelId, 'ph-1');
    assert.equal(f1.kind, 'data');
    assert.deepEqual(Array.from(f1.payload), [1, 2, 3]);
    await p2Ws.expectNoMessage(40);
    await pairWs.expectNoMessage(40);

    // Desktop -> p2 only
    desktopWs.send(encodeRelayFrame({ channelId: 'ph-2', connection: openP2.connection, kind: 'data', payload: new Uint8Array([9, 8]) }));
    assert.deepEqual(Array.from(await p2Ws.nextMessage()), [9, 8]);
    await p1Ws.expectNoMessage(40);

    // A replaced connection's number no longer reaches the phone, and the replaced socket no longer speaks for it
    const p2Next = await openRawWs(`${wsBase}/v1/ws/phone?route=${reg.routeId}`, {
      protocols: [RELAY_SUBPROTOCOL, `ticket.${phones[1].ticket}`],
      headers: { Origin: ALLOWED_PWA_ORIGIN }
    });
    const reopenP2 = nextIs(await desktopWs.nextMessage(), 'ph-2', 'open');
    assert.ok(reopenP2.connection > openP2.connection);
    for (const kind of ['data', 'close', 'error']) {
      desktopWs.send(encodeRelayFrame({ channelId: 'ph-2', connection: openP2.connection, kind, payload: new Uint8Array([6]) }));
    }
    desktopWs.send(encodeRelayFrame({ channelId: 'ph-2', connection: reopenP2.connection, kind: 'data', payload: new Uint8Array([7]) }));
    assert.deepEqual(Array.from(await p2Next.nextMessage()), [7]);
    await desktopWs.expectNoMessage(40);

    // Oversized frame disconnects socket with 1009
    const p3Ws = await openRawWs(`${wsBase}/v1/ws/phone?route=${reg.routeId}`, {
      protocols: [RELAY_SUBPROTOCOL, `ticket.${phones[2].ticket}`],
      headers: { Origin: ALLOWED_PWA_ORIGIN }
    });
    await desktopWs.nextMessage(); // open ph-3
    const p3Closed = p3Ws.waitForClose();
    p3Ws.send(new Uint8Array(PHONE_LIMITS.relayFrameBytes + 1));
    assert.equal((await p3Closed).code, 1009);
    nextIs(await desktopWs.nextMessage(), 'ph-3', 'close');

    // Revoke ph-1 closes active socket and rejects renewal
    const p1Closed = p1Ws.waitForClose();
    const revokeRes = await fetch(`${relay.relayOrigin}/v1/channels/ph-1/revoke?route=${reg.routeId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${reg.desktopToken}` }
    });
    assert.equal(revokeRes.status, 200);
    assert.equal((await p1Closed).code, 4003);
    nextIs(await desktopWs.nextMessage(), 'ph-1', 'close');
    const renewRevoked = await mint('phone', 'ph-1', phones[0].renewalToken, { Origin: ALLOWED_PWA_ORIGIN });
    assert.equal(renewRevoked.status, 401);

    // Without a valid token the answer is the same, whatever exists
    const refused = [];
    for (const routeId of [reg.routeId, 'unknownRoute12345']) {
      for (const [role, channelId] of [
        ['desktop'], ['pair'], ['phone', 'ph-1'], ['phone', 'ph-2'], ['phone', 'unknown'], ['phone', 'not valid'], ['phone', 'desktop'], ['phone']
      ]) {
        refused.push(await fetch(`${relay.relayOrigin}/v1/tickets`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${'x'.repeat(43)}`, 'Content-Type': 'application/json', Origin: ALLOWED_PWA_ORIGIN },
          body: JSON.stringify({ routeId, role, channelId })
        }));
      }
    }
    const answers = await Promise.all(refused.map(async (res) => `${res.status} ${await res.text()}`));
    assert.deepEqual([...new Set(answers)], ['401 {"error":"unauthorized"}']);

    // Reset closes all sockets, rotates desktopToken, and invalidates prior unexpired tickets
    const p2Closed = p2Next.waitForClose();
    const dClosed = desktopWs.waitForClose();
    const resetRes = await fetch(`${relay.relayOrigin}/v1/reset?route=${reg.routeId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${reg.desktopToken}` }
    });
    assert.equal(resetRes.status, 200);
    const resetJson = await resetRes.json();
    assert.notEqual(resetJson.desktopToken, reg.desktopToken);
    assert.equal((await p2Closed).code, 4004);
    assert.equal((await dClosed).code, 4004);

    // Prior unexpired tickets are invalidated by reset
    await assert.rejects(
      () =>
        openRawWs(`${wsBase}/v1/ws/desktop?route=${reg.routeId}`, {
          headers: { Authorization: `Bearer ${dTicket}` }
        }),
      (err) => err.statusCode === 401
    );
    await assert.rejects(
      () =>
        openRawWs(`${wsBase}/v1/ws/phone?route=${reg.routeId}`, {
          protocols: [RELAY_SUBPROTOCOL, `ticket.${phones[1].ticket}`],
          headers: { Origin: ALLOWED_PWA_ORIGIN }
        }),
      (err) => err.statusCode === 401
    );

    // New desktopToken works
    const newDesktopMint = await mint('desktop', undefined, resetJson.desktopToken);
    assert.equal(newDesktopMint.status, 200);

    // C-LOGGING check: no tokens, routeIds, channelIds, or origins in logs
    const joinedLogs = loggedLines.join('\n');
    for (const secret of [reg.routeId, reg.desktopToken, dTicket, pairTicket, phones[0].ticket, phones[0].renewalToken, 'ph-1']) {
      assert.equal(joinedLogs.includes(secret), false, `Secret leaked in standin logs: ${secret}`);
    }
  } finally {
    await relay.close();
  }
});

test('Noise IKpsk1 pairing, KK reconnect, encrypted echo, ping/pong, and fault injection over standin.mjs', async () => {
  const relay = await startStandinRelay({
    allowedPwaOrigin: ALLOWED_PWA_ORIGIN
  });

  const desktop = new DesktopSim({
    relayOrigin: relay.relayOrigin,
    pwaOrigin: ALLOWED_PWA_ORIGIN,
    allowInsecureLocalhost: true,
    onLog: () => {}
  });

  const store = new MemoryFeasibilityStore();
  const phone = new FeasibilityPhoneClient({
    relayOrigin: relay.relayOrigin,
    store,
    fetchFn: createOriginFetch(ALLOWED_PWA_ORIGIN),
    createWebSocket: createOriginWebSocketFactory(ALLOWED_PWA_ORIGIN),
    randomFn: () => 0,
    onLog: () => {}
  });

  try {
    await desktop.register();
    await desktop.connect();

    const { qrUrl } = await desktop.createPairingInvitation();
    assert.ok(qrUrl.startsWith(`${ALLOWED_PWA_ORIGIN}/#`));
    const stripped = [];
    const parsed = captureAndStripInvitation(qrUrl, (p) => stripped.push(p), { allowInsecureLocalhost: true });
    assert.deepEqual(stripped, ['/']);
    assert.equal(parsed.error, null);

    await phone.init();
    const pairResult = await phone.connectWithInvitation(parsed.invitation);
    assert.equal(pairResult.pairingVerificationCode, desktop.getLastPairingVerificationCode());
    assert.equal(pairResult.sessionVerificationCode, desktop.getSessionVerificationCode(pairResult.pairing.channelId));

    const ping = await phone.sendEdgePing(2000);
    assert.equal(ping.pongCount, 1);

    const echo = await phone.sendEncryptedEcho('standin hello', 2000);
    assert.equal(echo.text, 'standin hello');

    // Fault 1: drop-next drops the next frame silently so echo times out
    relay.injectFault('drop-next');
    await assert.rejects(() => phone.sendEncryptedEcho('dropped-frame', 200), /timed out/);
    // Note: phone's sendNonce incremented by 1 while desktop never decrypted it; reconnect resets Noise KK session cleanly
    await phone.disconnect();
    await phone.connectPaired();
    assert.equal((await phone.sendEncryptedEcho('after-drop-reconnect', 2000)).text, 'after-drop-reconnect');

    // Fault 2: tamper-next causes Noise AEAD decrypt failure and socket close
    relay.injectFault('tamper-next');
    const waitCloseTamper = new Promise((resolve) => {
      const prev = phone.getState();
      void prev;
      const iv = setInterval(() => {
        if (phone.getState().phase === 'disconnected' || phone.getState().phase === 'error') {
          clearInterval(iv);
          resolve();
        }
      }, 20);
    });
    await assert.rejects(() => phone.sendEncryptedEcho('tamper-me', 1000));
    await waitCloseTamper;
    await phone.connectPaired();
    assert.equal((await phone.sendEncryptedEcho('after-tamper', 2000)).text, 'after-tamper');

    // Fault 3: duplicate-next replays ciphertext -> second copy fails Noise decrypt & closes socket
    relay.injectFault('duplicate-next');
    const firstEcho = await phone.sendEncryptedEcho('dup-me', 2000);
    assert.equal(firstEcho.text, 'dup-me');
    // Wait briefly for the duplicate frame to trigger desktop rejection -> close
    await new Promise((r) => setTimeout(r, 150));
    await phone.connectPaired();
    assert.equal((await phone.sendEncryptedEcho('after-dup', 2000)).text, 'after-dup');

    // Fault 4: reorder-pair swaps two consecutive encrypted frames -> Noise decrypt rejects out-of-order nonce
    relay.injectFault('reorder-pair');
    const pA = phone.sendEncryptedEcho('order-1', 1000).catch((e) => e);
    const pB = phone.sendEncryptedEcho('order-2', 1000).catch((e) => e);
    const [rA, rB] = await Promise.all([pA, pB]);
    assert.ok(rA instanceof Error || rB instanceof Error, 'Reordered pair must trigger Noise decrypt failure');
    await new Promise((r) => setTimeout(r, 150));

    // Fault 5: forceClose('phone') triggers clean Noise KK auto-reconnect
    phone.enableAutoReconnect(true);
    await phone.connectPaired();
    const reconnected = new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        clearInterval(iv);
        reject(new Error('Timed out waiting for auto-reconnect after forceClose'));
      }, 4000);
      let sawReconnect = false;
      const iv = setInterval(() => {
        const st = phone.getState();
        if (st.phase === 'reconnecting') sawReconnect = true;
        if (sawReconnect && st.phase === 'connected') {
          clearInterval(iv);
          clearTimeout(deadline);
          resolve(st);
        }
      }, 20);
    });
    relay.forceClose('phone', pairResult.pairing.channelId);
    const st = await reconnected;
    assert.equal(st.phase, 'connected');
    assert.equal((await phone.sendEncryptedEcho('after-force-close', 2000)).text, 'after-force-close');

    const stats = relay.stats();
    assert.ok(stats.framesForwarded >= 4);
    assert.ok(stats.edgePings >= 1);
    assert.ok(stats.faultsInjected >= 4);
  } finally {
    phone.enableAutoReconnect(false);
    await phone.disconnect(true);
    await desktop.close();
    await relay.close();
  }
});

test('dev-local.mjs starts standin + static PWA server with _headers CSP + DesktopSim and formats emulator commands', async () => {
  const customPwaDir = mkdtempSync(path.join(os.tmpdir(), 'os-custom-pwa-'));
  writeFileSync(path.join(customPwaDir, 'index.html'), '<!doctype html><html><body>custom pwa</body></html>');
  writeFileSync(
    path.join(customPwaDir, '_headers'),
    '/*\n  Content-Security-Policy: default-src \'none\'; script-src \'self\';\n  Referrer-Policy: no-referrer\n'
  );

  const cmds = formatEmulatorCommands({
    relayPort: 8787,
    pwaPort: 8788,
    qrUrl: 'http://127.0.0.1:8788/#v=1&r=abc&t=def&k=ghi&s=jkl&l=en'
  });
  assert.match(cmds.iosCommand, /xcrun simctl openurl office-species-ios/);
  assert.match(
    cmds.androidCommand,
    /adb reverse tcp:8787 tcp:8787 && adb reverse tcp:8788 tcp:8788 && adb shell am start -a android\.intent\.action\.VIEW/
  );

  const dev = await startLocalDev({
    relayPort: 0,
    pwaPort: 0,
    pwaDir: customPwaDir,
    quiet: true
  });

  try {
    const htmlRes = await fetch(dev.pwaOrigin);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /custom pwa/);
    assert.match(htmlRes.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.equal(htmlRes.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(dev.qrUrl.startsWith(`${dev.pwaOrigin}/#`));
  } finally {
    await dev.close();
    rmSync(customPwaDir, { recursive: true, force: true });
  }
});

test('dev-local.mjs default mode builds feasibility PWA pinned to standin relay and pairs over http://127.0.0.1', async () => {
  assert.equal(
    deriveDefaultRelayOrigin('https://phone-staging.officespecies.com'),
    'https://relay-staging.officespecies.com'
  );
  assert.equal(deriveDefaultRelayOrigin('https://phone.officespecies.com'), 'https://relay.officespecies.com');
  assert.equal(deriveDefaultRelayOrigin('http://127.0.0.1:8788'), 'http://127.0.0.1:8787');

  const dev = await startLocalDev({
    relayPort: 0,
    pwaPort: 0,
    quiet: true
  });

  const phone = new FeasibilityPhoneClient({
    relayOrigin: dev.relayOrigin,
    store: new MemoryFeasibilityStore(),
    fetchFn: createOriginFetch(dev.pwaOrigin),
    createWebSocket: createOriginWebSocketFactory(dev.pwaOrigin),
    randomFn: () => 0,
    onLog: () => {}
  });

  try {
    const indexRes = await fetch(dev.pwaOrigin);
    assert.equal(indexRes.status, 200);
    const csp = indexRes.headers.get('content-security-policy') ?? '';
    const wsOrigin = dev.relayOrigin.replace('http://', 'ws://');
    assert.ok(csp.includes(`connect-src 'self' ${dev.relayOrigin} ${wsOrigin};`), `Unexpected CSP: ${csp}`);
    assert.equal(indexRes.headers.get('referrer-policy'), 'no-referrer');

    // _headers file itself must not be served
    const headersFileRes = await fetch(`${dev.pwaOrigin}/_headers`);
    assert.equal(headersFileRes.status, 404);

    // Built app.js embeds the ephemeral stand-in relay origin
    const appJsRes = await fetch(`${dev.pwaOrigin}/app.js`);
    assert.equal(appJsRes.status, 200);
    const appJs = await appJsRes.text();
    assert.ok(appJs.includes(dev.relayOrigin));

    // Invitation URL pairs cleanly against dev-local standin + DesktopSim
    const parsed = captureAndStripInvitation(dev.qrUrl, () => {}, { allowInsecureLocalhost: true });
    assert.equal(parsed.error, null);
    await phone.init();
    const res = await phone.connectWithInvitation(parsed.invitation);
    assert.equal(res.sessionVerificationCode, dev.sim.getSessionVerificationCode(res.pairing.channelId));
    assert.equal((await phone.sendEncryptedEcho('emulator-ready', 2000)).text, 'emulator-ready');
  } finally {
    await phone.disconnect(true);
    await dev.close();
  }
});

test('standin.mjs registers by the same limits as the Worker', async () => {
  const lines = [];
  const relay = await startStandinRelay({
    allowedPwaOrigin: ALLOWED_PWA_ORIGIN,
    limits: { registrationsPerDay: 7, requestsPerDay: 100 },
    onLog: (line) => lines.push(JSON.parse(line))
  });
  const register = async (address) => {
    const res = await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST', headers: { 'CF-Connecting-IP': address } });
    return { status: res.status, error: (await res.json()).error, wait: Number(res.headers.get('retry-after')) };
  };
  try {
    for (let i = 0; i < 5; i++) assert.equal((await register('203.0.113.7')).status, 201);
    const sixth = await register('203.0.113.7');
    assert.deepEqual([sixth.status, sixth.error], [429, 'registration_rate_limited']);
    assert.ok(sixth.wait > 3500 && sixth.wait <= 3600);

    assert.equal((await register('203.0.113.8')).status, 201);
    assert.equal((await register('203.0.113.9')).status, 201);
    assert.equal((await register('203.0.113.10')).error, 'registration_daily_limit');

    const wide = await startStandinRelay({ limits: { registrationsPerNetworkPerDay: 2 } });
    try {
      const from = async (address) =>
        (await fetch(`${wide.relayOrigin}/v1/register`, { method: 'POST', headers: { 'CF-Connecting-IP': address } })).status;
      assert.deepEqual(
        [await from('2001:db8:1:1::1'), await from('2001:db8:1:2::1'), await from('2001:db8:1:3::1'), await from('2001:db8:2:1::1')],
        [201, 201, 429, 201]
      );
    } finally {
      await wide.close();
    }

    relay.setPairingKillSwitch(true);
    const off = await register('203.0.113.11');
    assert.deepEqual([off.status, off.error, off.wait > 0], [503, 'pairing_disabled', true]);

    for (let i = 0; i < 100; i++) await fetch(`${relay.relayOrigin}/v1/health`);
    assert.deepEqual(lines.filter((l) => l.event === 'budget_warning').map((l) => l.percent), [50, 75, 90]);
  } finally {
    await relay.close();
  }
});

test('standin.mjs warns and closes registration on rows written alone, like the Worker', async () => {
  const lines = [];
  const relay = await startStandinRelay({
    limits: { rowsPerDay: 20 },
    onLog: (line) => lines.push(JSON.parse(line))
  });
  try {
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const res = await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST', headers: { 'CF-Connecting-IP': `203.0.113.${i}` } });
      statuses.push(res.status);
    }
    assert.equal(statuses[0], 201);
    assert.equal(statuses.at(-1), 503);
    const warned = lines.filter((l) => l.event === 'budget_warning');
    assert.deepEqual(warned.map((l) => l.percent), [50, 75, 90]);
    assert.ok(warned.at(-1).rowsWritten >= 18);
  } finally {
    await relay.close();
  }
});

test('standin.mjs extends the token of a desktop in use and forgets an expired one, like the Worker', async (t) => {
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const relay = await startStandinRelay();
  try {
    const { routeId, desktopToken } = await (await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST' })).json();
    const mint = async () => (await fetch(`${relay.relayOrigin}/v1/tickets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${desktopToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeId, role: 'desktop' })
    })).status;
    for (const [day, status] of [[150, 200], [300, 200], [480, 401], [481, 401]]) {
      now = start + day * 86_400_000;
      assert.equal(await mint(), status, `day ${day}`);
    }
  } finally {
    await relay.close();
  }
});

test('standin.mjs caps handshakes, sockets and changes like the Worker', async () => {
  const relay = await startStandinRelay({ allowedPwaOrigin: ALLOWED_PWA_ORIGIN });
  const reg = await (await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST' })).json();
  const auth = { Authorization: `Bearer ${reg.desktopToken}` };
  const answer = async (res) => ({ status: res.status, wait: Number(res.headers.get('retry-after')), ...(await res.json()) });
  const mint = async (role, channelId) => answer(await fetch(`${relay.relayOrigin}/v1/tickets`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId: reg.routeId, role, channelId })
  }));
  const revoke = async (channelId) => answer(await fetch(
    `${relay.relayOrigin}/v1/channels/${channelId}/revoke?route=${reg.routeId}`, { method: 'POST', headers: auth }
  ));
  const sockets = [];
  const upgrade = (role, ticket) => new Promise((resolve, reject) => {
    const url = `${relay.relayOrigin.replace('http', 'ws')}/v1/ws/${role}?route=${reg.routeId}`;
    const ws = role === 'desktop'
      ? new WebSocket(url, { headers: { Authorization: `Bearer ${ticket}` } })
      : new WebSocket(url, ['officespecies-v1', `ticket.${ticket}`], { headers: { Origin: ALLOWED_PWA_ORIGIN } });
    ws.on('open', () => {
      sockets.push(ws);
      ws.pause(); // never answers a close
      resolve({ status: 101 });
    });
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, wait: Number(res.headers['retry-after']), ...JSON.parse(body) }));
    });
    ws.on('error', reject);
  });
  try {
    const phone = (await mint('phone', 'p1')).ticket;
    // Closing ones don't count as open: only the handshakes hold it.
    for (let i = 0; i < 20; i++) assert.equal((await upgrade('phone', phone)).status, 101);
    const full = await upgrade('phone', phone);
    assert.deepEqual([full.status, full.error], [429, 'route_handshake_limit']);
    assert.equal((await upgrade('phone', (await mint('pair')).ticket)).status, 101);

    const { ticket } = await mint('desktop');
    for (let i = 0; i < 20; i++) assert.equal((await upgrade('desktop', ticket)).status, 101);
    const refused = await upgrade('desktop', ticket);
    assert.deepEqual([refused.status, refused.error], [429, 'route_handshake_limit']);
    assert.ok(refused.wait > 0 && refused.wait <= 60);

    // An unknown channel leaves nothing behind when revoked: it can still be made.
    assert.equal((await revoke('c1')).status, 200);
    for (let i = 1; i < 50; i++) {
      assert.equal((await mint('phone', `c${i}`)).status, 200);
      assert.equal((await revoke(`c${i}`)).status, 200);
    }
    const change = await mint('phone', 'c50');
    assert.deepEqual([change.status, change.error, change.wait > 0], [429, 'route_change_limit', true]);
    assert.equal((await revoke('p1')).closedCount, 1);

    // Resets have an allowance of their own.
    let token = reg.desktopToken;
    const reset = async () => {
      const res = await answer(await fetch(`${relay.relayOrigin}/v1/reset?route=${reg.routeId}`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }
      }));
      token = res.desktopToken ?? token;
      return res;
    };
    for (let i = 0; i < 50; i++) assert.equal((await reset()).status, 200);
    const over = await reset();
    assert.deepEqual([over.status, over.error, over.wait > 0], [429, 'route_reset_limit', true]);
  } finally {
    for (const ws of sockets) ws.terminate();
    await relay.close();
  }
});

test('standin.mjs caps the frames of a route per day like the Worker', async (t) => {
  let now = Date.UTC(2027, 0, 5, 12);
  t.mock.method(Date, 'now', () => now);
  const relay = await startStandinRelay({ allowedPwaOrigin: ALLOWED_PWA_ORIGIN, limits: { framesPerRoutePerDay: 20 } });
  const sockets = [];
  const register = async () => (await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST' })).json();
  const answer = async (res) => ({ status: res.status, wait: Number(res.headers.get('retry-after')), ...(await res.json()) });
  const mint = async (reg, role, token = reg.desktopToken, headers = {}) => answer(await fetch(`${relay.relayOrigin}/v1/tickets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ routeId: reg.routeId, role, ...(role === 'phone' ? { channelId: 'p1' } : {}) })
  }));
  const upgrade = (reg, role, ticket) => new Promise((resolve, reject) => {
    const url = `${relay.relayOrigin.replace('http', 'ws')}/v1/ws/${role}?route=${reg.routeId}`;
    const ws = role === 'desktop'
      ? new WebSocket(url, { headers: { Authorization: `Bearer ${ticket}` } })
      : new WebSocket(url, ['officespecies-v1', `ticket.${ticket}`], { headers: { Origin: ALLOWED_PWA_ORIGIN } });
    sockets.push(ws);
    const closed = new Promise((done) => ws.on('close', done));
    ws.on('open', () => resolve({ status: 101, ws, closed }));
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, wait: Number(res.headers['retry-after']), ...JSON.parse(body) }));
    });
    ws.on('error', reject);
  });
  try {
    const reg = await register();
    const other = await register();
    const first = await mint(reg, 'phone');
    const desktopTicket = (await mint(reg, 'desktop')).ticket;
    const desktop = await upgrade(reg, 'desktop', desktopTicket);
    const phone = await upgrade(reg, 'phone', first.ticket);
    for (let i = 0; i < 19; i++) phone.ws.send(Buffer.from([1]));
    phone.ws.send(RELAY_HEARTBEAT_PING);
    await new Promise((resolve) => phone.ws.once('message', resolve)); // the pong: not a frame
    assert.equal(phone.ws.readyState, WebSocket.OPEN);
    phone.ws.send(Buffer.from([1]));
    assert.deepEqual(await Promise.all([desktop.closed, phone.closed]), [4029, 4029]);

    const midnight = 12 * 3600;
    for (const refused of [
      await upgrade(reg, 'desktop', desktopTicket),
      await upgrade(reg, 'phone', first.ticket),
      await mint(reg, 'phone', first.renewalToken, { Origin: ALLOWED_PWA_ORIGIN })
    ]) assert.deepEqual([refused.status, refused.error, refused.wait], [429, 'route_frame_limit', midnight]);

    assert.equal((await upgrade(other, 'desktop', (await mint(other, 'desktop')).ticket)).status, 101);
    const auth = { method: 'POST', headers: { Authorization: `Bearer ${reg.desktopToken}` } };
    assert.equal((await fetch(`${relay.relayOrigin}/v1/channels/p1/revoke?route=${reg.routeId}`, auth)).status, 200);

    now += midnight * 1000;
    assert.equal((await upgrade(reg, 'desktop', (await mint(reg, 'desktop')).ticket)).status, 101);
    assert.equal((await fetch(`${relay.relayOrigin}/v1/reset?route=${reg.routeId}`, auth)).status, 200);
  } finally {
    for (const ws of sockets) ws.terminate();
    await relay.close();
  }
});

test('standin.mjs caps the frames of a channel per day, both ways, and leaves the others alone, like the Worker', async () => {
  const relay = await startStandinRelay({ allowedPwaOrigin: ALLOWED_PWA_ORIGIN, limits: { framesPerPhonePerDay: 20, framesPerPairingPerDay: 10 } });
  const sockets = [];
  const reg = await (await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST' })).json();
  const mint = (role, channelId, token = reg.desktopToken) => fetch(`${relay.relayOrigin}/v1/tickets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId: reg.routeId, role, channelId })
  });
  const connect = async (role, ticket) => {
    const url = `${relay.relayOrigin.replace('http', 'ws')}/v1/ws/${role === 'desktop' ? 'desktop' : 'phone'}?route=${reg.routeId}`;
    const client = await openRawWs(url, role === 'desktop'
      ? { headers: { Authorization: `Bearer ${ticket}` } }
      : { protocols: [RELAY_SUBPROTOCOL, `ticket.${ticket}`], headers: { Origin: ALLOWED_PWA_ORIGIN } });
    sockets.push(client);
    return client;
  };
  try {
    const desktop = await connect('desktop', (await (await mint('desktop')).json()).ticket);
    const other = await connect('phone', (await (await mint('phone', 'p2')).json()).ticket);
    const { connection: otherConnection } = nextIs(await desktop.nextMessage(), 'p2', 'open');
    for (const [role, channelId, cap] of [['phone', 'p1', 20], ['pair', 'pair', 10]]) {
      const { ticket, renewalToken } = await (await mint(role, channelId)).json();
      const own = await connect(role, ticket);
      const { connection } = nextIs(await desktop.nextMessage(), channelId, 'open');
      for (let i = 0; i < cap / 2; i++) {
        own.send(Buffer.from([1]));
        assert.equal(decodeRelayFrame(await desktop.nextMessage()).kind, 'data');
        desktop.send(encodeRelayFrame({ channelId, connection, kind: 'data', payload: new Uint8Array([2]) }));
      }
      assert.equal((await own.waitForClose()).code, 4029);
      nextIs(await desktop.nextMessage(), channelId, 'close');
      await assert.rejects(connect(role, ticket), { statusCode: 429 });
      for (const token of [reg.desktopToken, renewalToken].filter(Boolean)) {
        const refused = await mint(role, channelId, token);
        assert.deepEqual([refused.status, (await refused.json()).error], [429, 'route_frame_limit']);
        assert.ok(Number(refused.headers.get('retry-after')) > 0);
      }
    }
    desktop.send(encodeRelayFrame({ channelId: 'p2', connection: otherConnection, kind: 'data', payload: new Uint8Array([3]) }));
    assert.deepEqual(Array.from(await other.nextMessage()), [3]);
    assert.equal(desktop.closedInfo, null);
  } finally {
    for (const { ws } of sockets) ws.terminate();
    await relay.close();
  }
});

test('standin.mjs closes the phones of a desktop that went away, but not of one that reconnected, like the Worker', async () => {
  const relay = await startStandinRelay({ allowedPwaOrigin: ALLOWED_PWA_ORIGIN });
  const sockets = [];
  const reg = await (await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST' })).json();
  const auth = { Authorization: `Bearer ${reg.desktopToken}` };
  const connect = async (role, channelId) => {
    const minted = await fetch(`${relay.relayOrigin}/v1/tickets`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeId: reg.routeId, role, channelId })
    });
    const { ticket } = await minted.json();
    const url = `${relay.relayOrigin.replace('http', 'ws')}/v1/ws/${role === 'desktop' ? 'desktop' : 'phone'}?route=${reg.routeId}`;
    const client = await openRawWs(url, role === 'desktop'
      ? { headers: { Authorization: `Bearer ${ticket}` } }
      : { protocols: [RELAY_SUBPROTOCOL, `ticket.${ticket}`], headers: { Origin: ALLOWED_PWA_ORIGIN } });
    sockets.push(client);
    return client;
  };
  const codes = async (...clients) => (await Promise.all(clients.map((c) => c.waitForClose()))).map((c) => c.code);
  try {
    for (const leave of [
      (desktop) => desktop.close(1000),
      (desktop) => desktop.ws.terminate(),
      (desktop) => desktop.send(Buffer.from([9, 9, 9])) // malformed: the relay drops it
    ]) {
      const desktop = await connect('desktop');
      const others = [await connect('phone', 'p1'), await connect('phone', 'p2'), await connect('pair')];
      leave(desktop);
      assert.deepEqual(await codes(...others), [4005, 4005, 4005]);
    }

    // Nobody there: a phone waits, and the next desktop hears of it.
    const phone = await connect('phone', 'p1');
    const old = await connect('desktop');
    nextIs(await old.nextMessage(), 'p1', 'open');
    old.ws.pause(); // closes back only when resumed
    const desktop = await connect('desktop');
    nextIs(await desktop.nextMessage(), 'p1', 'open');
    old.ws.resume();
    assert.deepEqual(await codes(old), [4001]);
    phone.send(Buffer.from([42]));
    assert.deepEqual(Array.from(decodeRelayFrame(await desktop.nextMessage()).payload), [42]);
    assert.equal(phone.closedInfo, null);

    const revoked = await fetch(`${relay.relayOrigin}/v1/channels/p1/revoke?route=${reg.routeId}`, { method: 'POST', headers: auth });
    assert.equal(revoked.status, 200);
    assert.deepEqual(await codes(phone), [4003]);
  } finally {
    for (const { ws } of sockets) ws.terminate();
    await relay.close();
  }
});
