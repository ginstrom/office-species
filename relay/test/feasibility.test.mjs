import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { unstable_dev } from 'wrangler';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const relayDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(relayDir, '..');
const require = createRequire(import.meta.url);
const loadTs = require(path.join(repoRoot, 'test', 'load-ts.cjs'));

const PWA_ORIGIN = 'https://phone-staging.officespecies.com';
const TEST_SIGNING_KEY = 'test-only-feasibility-ticket-signing-key-32bytes-min';
const INVITE_CODES = 'feasibility-invite-01,feasibility-invite-02,feasibility-invite-03';

const { encodeBase64Url } = loadTs('src/shared/phone/relayProtocol.ts');
const {
  captureAndStripInvitation,
  computeJitteredBackoffMs,
  FeasibilityPhoneClient,
  MemoryFeasibilityStore
} = loadTs('relay/feasibility/pwa/client.ts');
const { DesktopSim } = await import('../feasibility/desktop-sim.mjs');

function createOriginWebSocketFactory(origin, socketsOut) {
  return (url, protocols) => {
    const ws = new WebSocket(url, protocols, {
      headers: { Origin: origin }
    });
    if (socketsOut) socketsOut.push(ws);
    return ws;
  };
}

function createOriginFetch(origin) {
  return (url, init = {}) => {
    const headers = new Headers(init.headers ?? {});
    headers.set('Origin', origin);
    return fetch(url, { ...init, headers });
  };
}

test('captureAndStripInvitation strips fragment before network activity and validates URLs', () => {
  const replaced = [];
  const validPub = encodeBase64Url(new Uint8Array(32).fill(1));
  const validSecret = encodeBase64Url(new Uint8Array(32).fill(2));
  const validUrl =
    `${PWA_ORIGIN}/#v=1&r=route_test_1234&t=ticket.abcdefgh` +
    `&k=${validPub}&s=${validSecret}&l=en`;

  const res = captureAndStripInvitation(validUrl, (next) => replaced.push(next));
  assert.deepEqual(replaced, ['/']);
  assert.equal(res.hadFragment, true);
  assert.equal(res.error, null);
  assert.equal(res.invitation.routeId, 'route_test_1234');
  assert.equal(res.invitation.lang, 'en');

  // Query parameters and HTTP (non-localhost) must be rejected while still stripping fragment
  const replacedBad = [];
  const badRes = captureAndStripInvitation(
    `http://phone-staging.officespecies.com/?leak=1#v=1&r=route_test_1234&t=ticket.abcdefgh&k=${validPub}&s=${validSecret}&l=en`,
    (next) => replacedBad.push(next)
  );
  assert.deepEqual(replacedBad, ['/?leak=1']);
  assert.equal(badRes.invitation, null);
  assert.ok(badRes.error);
});

test('computeJitteredBackoffMs stays within 1s..60s bounds', () => {
  assert.ok(computeJitteredBackoffMs(0, () => 0) >= 1000);
  assert.ok(computeJitteredBackoffMs(0, () => 1) <= 60000);
  for (let attempt = 0; attempt < 15; attempt++) {
    for (const r of [0, 0.5, 0.9999]) {
      const ms = computeJitteredBackoffMs(attempt, () => r);
      assert.ok(ms >= 1000 && ms <= 60000, `attempt ${attempt} out of bounds: ${ms}`);
    }
  }
});

test('build:feasibility outputs self-contained static PWA with strict CSP and no third-party assets', async () => {
  const { buildFeasibilityPwa } = await import('../feasibility/pwa/build.mjs');
  const tempOut = mkdtempSync(path.join(os.tmpdir(), 'os-feasibility-pwa-'));
  try {
    await buildFeasibilityPwa({ outDir: tempOut });
    for (const file of ['index.html', 'styles.css', 'app.js', '_headers']) {
      assert.ok(existsSync(path.join(tempOut, file)), `missing built file: ${file}`);
    }
    const headers = readFileSync(path.join(tempOut, '_headers'), 'utf8');
    assert.match(headers, /Content-Security-Policy:/);
    assert.match(headers, /default-src 'none'/);
    assert.match(headers, /script-src 'self' 'wasm-unsafe-eval'/);
    assert.match(headers, /Referrer-Policy:\s*no-referrer/);
    assert.doesNotMatch(headers, /'unsafe-inline'|'unsafe-eval'/);

    const html = readFileSync(path.join(tempOut, 'index.html'), 'utf8');
    assert.doesNotMatch(html, /https?:\/\//i);
    assert.doesNotMatch(html, /<script[^>]*>[^<\s]/i);

    // Pinned RELAY_ORIGIN narrows connect-src in _headers
    await buildFeasibilityPwa({ outDir: tempOut, relayOrigin: 'https://relay-staging.example.com' });
    const pinnedHeaders = readFileSync(path.join(tempOut, '_headers'), 'utf8');
    assert.match(
      pinnedHeaders,
      /connect-src 'self' https:\/\/relay-staging\.example\.com wss:\/\/relay-staging\.example\.com;/
    );
  } finally {
    rmSync(tempOut, { recursive: true, force: true });
  }
});

test('end-to-end feasibility: register, IKpsk1 pair, KK session, ping/pong, encrypted echo, and KK reconnect against local relay Worker', async () => {
  const worker = await unstable_dev(path.join(relayDir, 'src', 'worker.ts'), {
    config: path.join(relayDir, 'wrangler.toml'),
    local: true,
    persist: false,
    logLevel: 'error',
    vars: {
      ALLOWED_PWA_ORIGIN: PWA_ORIGIN,
      PAIRING_KILL_SWITCH: 'false',
      TICKET_SIGNING_KEY: TEST_SIGNING_KEY,
      BETA_INVITE_CODES: INVITE_CODES
    },
    experimental: {
      disableExperimentalWarning: true
    }
  });

  const relayOrigin = `http://${worker.address}:${worker.port}`;
  const desktopLogs = [];
  const phoneLogs = [];

  const stateDir = mkdtempSync(path.join(os.tmpdir(), 'os-desktop-sim-state-'));
  const statePath = path.join(stateDir, 'state.json');

  const desktop = new DesktopSim({
    relayOrigin,
    pwaOrigin: PWA_ORIGIN,
    inviteCode: 'feasibility-invite-01',
    statePath,
    onLog: (line) => desktopLogs.push(line)
  });

  const store = new MemoryFeasibilityStore();
  const createdPhoneSockets = [];
  const phone = new FeasibilityPhoneClient({
    relayOrigin,
    store,
    fetchFn: createOriginFetch(PWA_ORIGIN),
    createWebSocket: createOriginWebSocketFactory(PWA_ORIGIN, createdPhoneSockets),
    randomFn: () => 0, // deterministic 1000ms minimum backoff during test
    onLog: (line) => phoneLogs.push(line)
  });

  try {
    // 1. Desktop registers with beta invite and connects outbound WS
    const reg = await desktop.register();
    assert.ok(reg.routeId);
    assert.ok(reg.desktopToken);
    await desktop.connect();

    // 2. Desktop mints QR invitation; phone strips fragment and parses
    const { qrUrl } = await desktop.createPairingInvitation();
    assert.ok(qrUrl.startsWith(`${PWA_ORIGIN}/#`));
    const stripped = [];
    const parsed = captureAndStripInvitation(qrUrl, (u) => stripped.push(u));
    assert.deepEqual(stripped, ['/']);
    assert.equal(parsed.error, null);
    assert.ok(parsed.invitation);

    // 3. Phone connects over Sec-WebSocket-Protocol, completes IKpsk1 pairing, receives paired creds, and opens KK session
    await phone.init();
    const pairResult = await phone.connectWithInvitation(parsed.invitation);

    assert.match(pairResult.pairingVerificationCode, /^\d{6}$/);
    assert.equal(pairResult.pairingVerificationCode, desktop.getLastPairingVerificationCode());
    assert.match(pairResult.sessionVerificationCode, /^\d{6}$/);
    assert.equal(pairResult.sessionVerificationCode, desktop.getSessionVerificationCode(pairResult.pairing.channelId));

    const saved = await store.loadPairing();
    assert.ok(saved);
    assert.equal(saved.routeId, reg.routeId);
    assert.equal(saved.channelId, pairResult.pairing.channelId);
    assert.ok(saved.renewalToken);

    const stateMode = statSync(statePath).mode & 0o777;
    assert.equal(stateMode, 0o600);

    // 4. Edge ping -> pong via setWebSocketAutoResponse
    const pingRes = await phone.sendEdgePing(3000);
    assert.ok(pingRes.rttMs >= 0);
    assert.equal(pingRes.pongCount, 1);

    const desktopPing = await desktop.sendEdgePing(3000);
    assert.ok(desktopPing.rttMs >= 0);

    // 5. Encrypted echo round-trip + desktop-initiated probe
    const echo1 = await phone.sendEncryptedEcho('hello over cellular', 3000);
    assert.equal(echo1.text, 'hello over cellular');
    assert.ok(echo1.rttMs >= 0);

    const receivedProbes = [];
    phone.onProbe = (probe) => receivedProbes.push(probe);
    const sentCount = await desktop.sendProbe('desktop-synthetic-probe');
    assert.equal(sentCount, 1);
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('Timed out waiting for probe')), 3000);
      const iv = setInterval(() => {
        if (receivedProbes.length > 0) {
          clearInterval(iv);
          clearTimeout(deadline);
          resolve();
        }
      }, 20);
    });
    assert.equal(receivedProbes[0].text, 'desktop-synthetic-probe');

    // 6. Disconnect and reconnect with renewalToken + Noise KK (without QR secret)
    await phone.disconnect();
    const reconnectRes = await phone.connectPaired();
    assert.match(reconnectRes.verificationCode, /^\d{6}$/);
    assert.equal(reconnectRes.verificationCode, desktop.getSessionVerificationCode(saved.channelId));

    const echo2 = await phone.sendEncryptedEcho('after kk reconnect', 3000);
    assert.equal(echo2.text, 'after kk reconnect');

    // 6b. Auto-reconnect with jittered backoff after forced socket drop
    phone.enableAutoReconnect(true);
    const activeSocket = createdPhoneSockets[createdPhoneSockets.length - 1];
    const reconnectedState = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        clearInterval(checkIv);
        reject(new Error('Timed out waiting for auto-reconnect'));
      }, 5000);
      let sawReconnecting = false;
      const checkIv = setInterval(() => {
        const st = phone.getState();
        if (st.phase === 'reconnecting') sawReconnecting = true;
        if (sawReconnecting && st.phase === 'connected') {
          clearInterval(checkIv);
          clearTimeout(deadline);
          resolve(st);
        }
      }, 25);
      activeSocket.terminate();
    });
    assert.equal(reconnectedState.phase, 'connected');
    const echo3 = await phone.sendEncryptedEcho('after auto backoff reconnect', 3000);
    assert.equal(echo3.text, 'after auto backoff reconnect');
    phone.enableAutoReconnect(false);

    // 7. Verify no secrets leaked into desktop or phone logs
    const combinedLogs = [...desktopLogs, ...phoneLogs].join('\n');
    assert.equal(combinedLogs.includes(reg.desktopToken), false, 'desktopToken leaked in logs');
    assert.equal(combinedLogs.includes(reg.routeId), false, 'routeId leaked in logs');
    assert.equal(combinedLogs.includes(saved.renewalToken), false, 'renewalToken leaked in logs');
    assert.equal(combinedLogs.includes(saved.channelId), false, 'channelId leaked in logs');
    assert.equal(combinedLogs.includes(parsed.invitation.pairingSecretB64u), false, 'pairingSecret leaked in logs');
    assert.equal(combinedLogs.includes(parsed.invitation.pairingTicket), false, 'pairingTicket leaked in logs');
    assert.equal(combinedLogs.includes('hello over cellular'), false, 'decrypted payload leaked in logs');
    assert.equal(combinedLogs.includes('feasibility-invite-01'), false, 'invite code leaked in logs');
  } finally {
    await phone.disconnect();
    await desktop.close();
    await worker.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('desktop-sim.mjs CLI runs cleanly with --help', async () => {
  const proc = spawn(process.execPath, [path.join(relayDir, 'feasibility', 'desktop-sim.mjs'), '--help'], {
    cwd: relayDir,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  proc.stdout.on('data', (d) => {
    stdout += d.toString('utf8');
  });
  const code = await new Promise((resolve) => proc.on('close', resolve));
  assert.equal(code, 0);
  assert.match(stdout, /--relay/);
  assert.match(stdout, /--pwa/);
  assert.match(stdout, /--invite/);
});

test('FeasibilityPhoneClient guards in-flight connect/renew against rapid online+visibility triggers and schedules retry on renewal failure', async () => {
  const store = new MemoryFeasibilityStore();
  const validPub = encodeBase64Url(new Uint8Array(32).fill(3));
  const validDevPub = encodeBase64Url(new Uint8Array(32).fill(4));
  const validDevSec = encodeBase64Url(new Uint8Array(32).fill(5));
  await store.savePairing({
    schemaVersion: 1,
    routeId: 'route_test_handoff_01',
    desktopPublicKeyB64u: validPub,
    channelId: 'ch_test_01',
    devicePublicKeyB64u: validDevPub,
    deviceSecretKeyB64u: validDevSec,
    renewalToken: 'renew_tok_test_01',
    relayOrigin: 'https://relay-staging.example.test',
    pairedAt: Date.now()
  });

  let fetchCalls = 0;
  let releaseSecondFetch = null;
  let wsCreatedCount = 0;
  const phases = [];

  const mockFetch = async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return new Response(JSON.stringify({ error: 'temporary_outage' }), { status: 503 });
    }
    await new Promise((resolve) => {
      releaseSecondFetch = resolve;
    });
    return new Response(JSON.stringify({ ticket: 'ticket.abcdefgh', expiresAt: Date.now() + 60_000 }), {
      status: 200
    });
  };

  const client = new FeasibilityPhoneClient({
    relayOrigin: 'https://relay-staging.example.test',
    store,
    fetchFn: mockFetch,
    createWebSocket: () => {
      wsCreatedCount += 1;
      const listeners = new Map();
      const sock = {
        binaryType: 'arraybuffer',
        readyState: 0, // CONNECTING
        protocol: 'officespecies-v1',
        send() {},
        close(code = 1000, reason = '') {
          if (sock.readyState === 3) return;
          sock.readyState = 3;
          for (const fn of listeners.get('close') ?? []) {
            fn({ code, reason });
          }
        },
        addEventListener(type, fn) {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        }
      };
      return sock;
    },
    randomFn: () => 0,
    onStateChange: (st) => phases.push(st.phase)
  });

  client.enableAutoReconnect(true);
  await client.init();

  // 1. Initial auto-connect fails during renewPhoneTicket -> sets error, then schedules reconnect
  await client.startAutoConnect();
  assert.ok(phases.includes('error'), `expected error phase, got: ${phases.join(',')}`);
  assert.equal(client.getState().phase, 'reconnecting');

  // 2. Wait for the scheduled retry (1000ms) to enter fetch #2 (in-flight renewPhoneTicket)
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('Timed out waiting for retry fetch')), 2500);
    const iv = setInterval(() => {
      if (fetchCalls >= 2) {
        clearInterval(iv);
        clearTimeout(deadline);
        resolve();
      }
    }, 20);
  });

  // Rapid online + visibilitychange during in-flight renewal must NOT duplicate fetch
  client.triggerImmediateReconnectIfNeeded();
  client.triggerImmediateReconnectIfNeeded();
  assert.equal(fetchCalls, 2);

  // Release fetch #2 -> socket enters CONNECTING (readyState = 0)
  releaseSecondFetch();
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('Timed out waiting for WS create')), 1000);
    const iv = setInterval(() => {
      if (wsCreatedCount >= 1) {
        clearInterval(iv);
        clearTimeout(deadline);
        resolve();
      }
    }, 10);
  });

  // Rapid trigger while WS is CONNECTING (readyState === 0) must NOT duplicate socket or fetch
  client.triggerImmediateReconnectIfNeeded();
  assert.equal(wsCreatedCount, 1);
  assert.equal(fetchCalls, 2);

  await client.disconnect(true);
});

test('DesktopSim consumes pairingSecret before async mintTicket so duplicate msg1 cannot mint two channels', async () => {
  const { createPairingHandshake, generateStaticKeyPair, generatePairingSecret, readyNoise } = loadTs(
    'src/shared/phone/noise.ts'
  );
  const { PAIR_CHANNEL_ID, RELAY_PROTOCOL_VERSION } = loadTs('src/shared/phone/relayProtocol.ts');
  await readyNoise();

  const sim = new DesktopSim({
    relayOrigin: 'https://relay-staging.example.test',
    pwaOrigin: 'https://phone-staging.example.test',
    routeId: 'route_test_pair_once',
    desktopToken: 'desktop_tok_test_01',
    onLog: () => {}
  });
  await sim.ensureInitialized();
  sim.pairingSecret = generatePairingSecret();

  let mintCalls = 0;
  let releaseMint = null;
  sim.mintTicket = async () => {
    mintCalls += 1;
    await new Promise((resolve) => {
      releaseMint = resolve;
    });
    return {
      ticket: 'ticket.phone0001',
      expiresAt: Date.now() + 60_000,
      renewalToken: 'renew_tok_01',
      channelId: 'ch_single_01'
    };
  };
  const outerFrames = [];
  sim.sendOuterFrame = (frame) => {
    outerFrames.push(frame);
    return true;
  };

  const phoneKeys = generateStaticKeyPair();
  const hs1 = createPairingHandshake({
    role: 'phone',
    protocolVersion: RELAY_PROTOCOL_VERSION,
    routeId: sim.routeId,
    localStatic: phoneKeys,
    remoteStaticPublicKey: sim.desktopKeys.publicKey,
    pairingSecret: sim.pairingSecret
  });
  const msg1a = hs1.writeMessage(new Uint8Array(0));

  const hs2 = createPairingHandshake({
    role: 'phone',
    protocolVersion: RELAY_PROTOCOL_VERSION,
    routeId: sim.routeId,
    localStatic: phoneKeys,
    remoteStaticPublicKey: sim.desktopKeys.publicKey,
    pairingSecret: sim.pairingSecret
  });
  const msg1b = hs2.writeMessage(new Uint8Array(0));

  // Fire two IKpsk1 msg1 frames back-to-back while mintTicket is suspended
  const p1 = sim.handlePairFrame({ channelId: PAIR_CHANNEL_ID, kind: 'data', payload: msg1a });
  const p2 = sim.handlePairFrame({ channelId: PAIR_CHANNEL_ID, kind: 'data', payload: msg1b });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mintCalls, 1);
  releaseMint();
  await Promise.all([p1, p2]);
  assert.equal(mintCalls, 1);
  assert.equal(sim.pairedChannels.size, 1);
  assert.ok(outerFrames.some((f) => f.kind === 'close'));
});

