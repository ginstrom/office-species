'use strict';
// Desktop outbound multiplexed Noise relay client (src/main/phone/relayClient.ts) + sessions.ts
// end-to-end with PhoneConnection, local standin relay, and a malicious relay test double.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket, WebSocketServer } = require('ws');
const loadTs = require('./load-ts.cjs');
const { opener, sealed } = require('./phone-parts.cjs');

const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { createSessions } = loadTs('src/main/phone/sessions.ts');
const { createRelayClient, computeJitteredBackoffMs, postReset } = loadTs('src/main/phone/relayClient.ts');
const { PhoneConnection, captureAndStripInvitation } = loadTs('src/shared/phoneClient/connection.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { PHONE_PROTOCOL, MIN_PHONE_PROTOCOL } = loadTs('src/shared/phone/protocol.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const relayProto = loadTs('src/shared/phone/relayProtocol.ts');

const PWA_ORIGIN = 'https://phone-staging.officespecies.com';
const textEncoder = new TextEncoder();

async function startRelay(t, opts = {}) {
  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const relay = await startStandinRelay({ allowedPwaOrigin: PWA_ORIGIN, ...opts });
  t.after(() => relay.close());
  return relay;
}

async function until(what, check, ms = 3_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = check();
    if (got) return got;
    assert.ok(Date.now() < end, `never happened: ${what}`);
    await wait(10);
  }
}

function fakeClock(start = Date.UTC(2026, 11, 31, 12, 0, 0)) {
  let now = start;
  let next = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout: (cb, ms) => {
      const id = ++next;
      timers.set(id, { cb, at: now + ms, ms });
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); },
    waits: () => [...timers.values()].map((x) => x.ms),
    advance(ms) {
      now += ms;
      for (const [id, x] of [...timers]) {
        if (x.at <= now && timers.delete(id)) x.cb();
      }
    }
  };
}

function makeStore(t, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-relay-client-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inner = createKeyCipher(randomBytes(32));
  const cipher = {
    available: () => env.sealing,
    encrypt: (x) => inner.encrypt(x),
    decrypt: (b) => inner.decrypt(b)
  };
  return createDeviceStore({
    dir,
    cipher: () => cipher,
    now: () => env.clock.now(),
    log: (line) => env.lines.push(line)
  });
}

function memoryStorage() {
  let pairing = null;
  let view = null;
  let open = null;
  let prefs = {};
  return {
    async load() {
      if (!pairing) return null;
      return {
        pairing: structuredClone(pairing),
        ...(view ? { view: structuredClone(view) } : {}),
        ...(open ? { open: structuredClone(open) } : {})
      };
    },
    async save(next) { pairing = structuredClone(next); view = null; open = null; },
    async keep(deviceId, nextView) {
      if (pairing?.deviceId === deviceId) {
        view = structuredClone({
          ...nextView,
          snapshot: { ...nextView.snapshot, approvals: nextView.snapshot.approvals.map(({ action: _, ...rest }) => rest) }
        });
      }
    },
    async spendTicket(deviceId) {
      if (pairing?.deviceId !== deviceId) return;
      delete pairing.channelTicket;
      delete pairing.channelTicketExpiresAt;
    },
    async keepOpen(deviceId, nextOpen) {
      if (pairing?.deviceId === deviceId) open = structuredClone(nextOpen);
    },
    async forget(deviceId) {
      if (deviceId !== undefined && pairing && pairing.deviceId !== deviceId) return false;
      pairing = null; view = null; open = null;
      return true;
    },
    async loadPrefs() { return structuredClone(prefs); },
    async savePrefs(patch) { prefs = { ...prefs, ...patch }; }
  };
}

const sampleSnapshot = (lang = 'en', overrides = {}) => ({
  office: { name: 'Secret Bear HQ', lang },
  people: 1,
  needs: [],
  questions: [],
  approvals: [],
  jobs: [{ id: 'job-1', title: 'Confidential Task', state: 'open', stage: 'working', openedAt: '2026-12-31T00:00:00Z', pieces: [], events: [] }],
  agents: [{ id: 'bear', name: 'BearBoss', character: 'bear', title: 'Boss', engine: 'claude', state: 'working', bear: true, start: 's0' }],
  controls: [],
  features: { claude: null, codex: null },
  ...overrides
});

function createDesktopEnv(t, relay, over = {}) {
  const clock = over.clock ?? fakeClock();
  const env = {
    clock,
    sealing: true,
    lines: [],
    statuses: [],
    messages: [],
    pairings: 0,
    failed: [],
    sessionChanges: 0,
    n: 0,
    snapshot: over.snapshot ?? sampleSnapshot('en')
  };
  env.store = makeStore(t, env);
  env.sessions = createSessions({
    store: env.store,
    office: () => 'office-secret-1',
    run: 'run-secret-1',
    origin: () => PWA_ORIGIN,
    lang: () => over.lang ?? 'en',
    snapshotFor: () => ({ n: ++env.n, snapshot: env.snapshot }),
    now: () => env.clock.now(),
    log: (line) => env.lines.push(line)
  });
  t.after(env.sessions.attach());
  env.sessions.onMessage((s, m) => env.messages.push([s.device, m]));
  env.sessions.onSessions(() => env.sessionChanges++);

  env.client = createRelayClient({
    store: env.store,
    sessions: env.sessions,
    fetch: over.fetch ?? fetch,
    now: () => env.clock.now(),
    setTimeout: (cb, ms) => env.clock.setTimeout(cb, ms),
    clearTimeout: (id) => env.clock.clearTimeout(id),
    random: over.random ?? (() => 0.5),
    log: (line) => env.lines.push(line),
    pingIntervalMs: over.pingIntervalMs ?? 0,
    pongTimeoutMs: over.pongTimeoutMs ?? 5_000,
    handshakeTimeoutMs: over.handshakeTimeoutMs ?? 5_000,
    ...over.clientDeps
  });
  env.client.onStatus((st) => env.statuses.push(st));
  env.client.onPairing(() => env.pairings++);
  env.client.onPairingFailed?.((replaced) => env.failed.push(replaced));
  t.after(() => env.client.stop('off'));
  return env;
}

function createPhoneHarness(t, relayOrigin, { clock = fakeClock(), storage = memoryStorage(), origin = PWA_ORIGIN, defaultLang = 'en' } = {}) {
  const sockets = [];
  const trackedFetch = async (url, init = {}) => {
    const headers = new Headers(init.headers ?? {});
    headers.set('Origin', origin);
    return fetch(url, { ...init, headers });
  };
  const socket = (url, protocols) => {
    const ws = new WebSocket(url, protocols, { headers: { Origin: origin } });
    const link = {
      binaryType: 'arraybuffer',
      get protocol() { return ws.protocol; },
      send(data) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(data, { binary: typeof data !== 'string' });
        }
      },
      close(code, reason) {
        try {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(code, reason);
          }
        } catch { /* ignore */ }
      },
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null
    };
    ws.on('open', () => link.onopen?.());
    ws.on('message', (data, isBinary) => {
      link.onmessage?.({ data: isBinary ? new Uint8Array(data) : data.toString('utf8') });
    });
    ws.on('close', (code, reason) => link.onclose?.({ code, reason: reason?.toString('utf8') }));
    ws.on('error', (err) => link.onerror?.(err));
    sockets.push(ws);
    return link;
  };
  const connection = new PhoneConnection({
    socket,
    fetch: trackedFetch,
    clock,
    storage,
    origin,
    relayOrigin,
    kind: 'ios',
    reload: { once: () => false, done() {} },
    defaultLang,
    random: () => 0.5,
    allowInsecureLocalhost: true,
    isOnline: () => true
  });
  t.after(() => {
    connection.stop();
    for (const ws of sockets) ws.terminate();
  });
  return { connection, clock, storage, sockets, view: () => connection.view() };
}

async function pairPhoneEndToEnd(t, relay, env, name = 'Test Phone', lang = 'en') {
  const inv = await env.client.createInvitation(lang);
  assert.equal(inv.ok, true, JSON.stringify(inv));
  const captured = captureAndStripInvitation(inv.url, () => {}, { allowInsecureLocalhost: true });
  assert.equal(captured.error, null);
  const p = createPhoneHarness(t, relay.relayOrigin, { defaultLang: lang });
  await p.connection.start({ invitation: captured.invitation });
  p.connection.confirmConnect();
  const waiting = await until('desktop waiting candidate', () => env.store.waiting());
  const phoneCode = await until('phone verification code', () => p.view().pairing?.step === 'check' && p.view().pairing.check);
  assert.equal(phoneCode, waiting.check);
  const device = env.store.confirm(waiting.request, name);
  assert.ok(device);
  await until('phone connected', () => p.view().link === 'connected');
  await until('desktop session active', () => env.sessions.list().some((s) => s.device === device.id));
  return { phone: p, device, invUrl: inv.url };
}

/**
 * Malicious relay proxy sitting in front of `startStandinRelay`:
 * records every wire frame in both directions and supports tamper, replay,
 * reorder, inject, and cross-route attacks on the wire.
 */
async function startMaliciousRelayProxy(t, innerRelay) {
  const wireLog = []; // { dir: 'p->d' | 'd->p' | 'd-raw', raw: Uint8Array, frame: RelayFrame | null }
  const desktopSockets = new Set();
  const upstreamByClient = new Map();
  const connections = new Map(); // channelId -> its current connection number, as the relay announced it
  let mode = 'none';
  let holdPair = null;
  let capturedForReplay = null;
  let crossRouteTargetChannel = null;

  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols(protocols, req) {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/v1/ws/phone' && protocols.has(relayProto.RELAY_SUBPROTOCOL)) {
        return relayProto.RELAY_SUBPROTOCOL;
      }
      return false;
    }
  });

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (k.toLowerCase() === 'host' || v === undefined) continue;
      headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    }
    const resp = await fetch(`${innerRelay.relayOrigin}${req.url}`, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body
    });
    const respBuf = Buffer.from(await resp.arrayBuffer());
    const outHeaders = {};
    resp.headers.forEach((v, k) => { outHeaders[k] = v; });
    res.writeHead(resp.status, outHeaders);
    res.end(respBuf);
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const isDesktop = url.pathname === '/v1/ws/desktop';
    const upstreamUrl = `${innerRelay.relayOrigin.replace(/^http/, 'ws')}${req.url}`;
    const upHeaders = {};
    for (const k of ['origin', 'authorization']) {
      if (req.headers[k]) upHeaders[k] = req.headers[k];
    }
    const subproto = req.headers['sec-websocket-protocol'];
    const protocols = subproto ? subproto.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const upstream = protocols
      ? new WebSocket(upstreamUrl, protocols, { headers: upHeaders })
      : new WebSocket(upstreamUrl, { headers: upHeaders });

    const pendingToUpstream = [];
    let upstreamOpen = false;
    let clientWs = null;

    upstream.on('open', () => {
      upstreamOpen = true;
      for (const msg of pendingToUpstream.splice(0)) upstream.send(msg.data, { binary: msg.isBinary });
    });

    upstream.on('message', (data, isBinary) => {
      if (!clientWs || clientWs.readyState !== WebSocket.OPEN) return;
      if (!isBinary) {
        clientWs.send(data.toString('utf8'), { binary: false });
        return;
      }
      const bytes = new Uint8Array(data);
      const frame = isDesktop ? relayProto.decodeRelayFrame(bytes) : null;
      wireLog.push({ dir: isDesktop ? 'p->d' : 'd->p', raw: new Uint8Array(bytes), frame });

      if (frame?.kind === 'open') connections.set(frame.channelId, frame.connection);
      if (isDesktop && frame?.kind === 'data' && frame.payload) {
        if (mode === 'capture-next') {
          mode = 'none';
          capturedForReplay = new Uint8Array(bytes);
        } else if (mode === 'tamper-next-p2d') {
          mode = 'none';
          const bad = new Uint8Array(frame.payload);
          bad[bad.byteLength - 1] ^= 0xff;
          clientWs.send(relayProto.encodeRelayFrame({ ...frame, payload: bad }), { binary: true });
          return;
        } else if (mode === 'reorder-next-p2d') {
          if (!holdPair) {
            holdPair = new Uint8Array(bytes);
            return;
          }
          const first = holdPair;
          holdPair = null;
          mode = 'none';
          clientWs.send(bytes, { binary: true });
          clientWs.send(first, { binary: true });
          return;
        } else if (mode === 'cross-route-next' && crossRouteTargetChannel && frame.channelId !== crossRouteTargetChannel) {
          mode = 'none';
          const forged = relayProto.encodeRelayFrame({
            channelId: crossRouteTargetChannel,
            connection: connections.get(crossRouteTargetChannel),
            kind: 'data',
            payload: frame.payload
          });
          clientWs.send(forged, { binary: true });
          return;
        }
      }
      clientWs.send(bytes, { binary: true });
    });

    upstream.on('close', (code) => {
      if (clientWs && clientWs.readyState === WebSocket.OPEN) {
        try { clientWs.close(code >= 1000 && code <= 4999 ? code : 1000); } catch { /* ignore */ }
      }
    });
    upstream.on('error', () => socket.destroy());

    wss.handleUpgrade(req, socket, head, (ws) => {
      clientWs = ws;
      upstreamByClient.set(ws, upstream);
      if (isDesktop) desktopSockets.add(ws);
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          const bytes = new Uint8Array(data);
          wireLog.push({ dir: isDesktop ? 'd-raw' : 'p-raw', raw: new Uint8Array(bytes), frame: isDesktop ? relayProto.decodeRelayFrame(bytes) : null });
        }
        if (upstreamOpen) upstream.send(data, { binary: isBinary });
        else pendingToUpstream.push({ data, isBinary });
      });
      ws.on('close', () => {
        desktopSockets.delete(ws);
        upstreamByClient.delete(ws);
        try { upstream.close(); } catch { /* ignore */ }
      });
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const proxyOrigin = `http://127.0.0.1:${port}`;
  t.after(async () => {
    for (const ws of wss.clients) ws.terminate();
    for (const up of upstreamByClient.values()) up.terminate();
    server.closeAllConnections?.();
    await new Promise((r) => wss.close(r));
    await new Promise((r) => server.close(r));
  });

  return {
    relayOrigin: proxyOrigin,
    wireLog,
    setMode(nextMode, targetChannel) {
      mode = nextMode;
      crossRouteTargetChannel = targetChannel ?? null;
      holdPair = null;
    },
    replayCapturedToDesktop() {
      assert.ok(capturedForReplay, 'no captured frame to replay');
      for (const ws of desktopSockets) {
        if (ws.readyState === WebSocket.OPEN) ws.send(capturedForReplay, { binary: true });
      }
    },
    connectionOf: (channelId) => connections.get(channelId),
    injectToDesktop(channelId, payloadBytes, over = {}) {
      const frame = relayProto.encodeRelayFrame({ channelId, connection: connections.get(channelId), kind: 'data', payload: payloadBytes, ...over });
      for (const ws of desktopSockets) {
        if (ws.readyState === WebSocket.OPEN) ws.send(frame, { binary: true });
      }
    }
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

test('registering sends no invite code, and a limited relay says to try later', async (t) => {
  const answers = [];
  const asked = [];
  const env = createDesktopEnv(t, { relayOrigin: 'https://relay.example' }, {
    fetch: async (url, init) => {
      asked.push([url, init]);
      return answers.shift();
    }
  });
  const register = () => env.client.register({ relayOrigin: 'https://relay.example', pwaOrigin: PWA_ORIGIN });
  const refusals = [[429, 'registration_rate_limited'], [503, 'registration_daily_limit'], [503, 'registration_budget'],
    [503, 'registration_unavailable'], [503, 'pairing_disabled'], [429, 'not_known_yet'], [503, 'not_known_yet']];
  for (const [status, error] of refusals) {
    answers.push(new Response(JSON.stringify({ error }), { status, headers: { 'Retry-After': '60' } }));
    assert.deepEqual(await register(), { ok: false, error: 'try-later' }, error);
  }
  answers.push(new Response('<html>', { status: 503 }), new Response('', { status: 500 }));
  assert.deepEqual(await register(), { ok: false, error: 'try-later' });
  assert.deepEqual(await register(), { ok: false, error: 'unavailable' });
  assert.equal(env.store.keys().relay, undefined);
  for (const [, init] of asked) assert.equal(new Headers(init.headers).has('X-Invite-Code'), false);
});

test('register, outbound WS auth without Origin/Cookie, status transitions, and C-LOGGING redaction', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay);

  // Registering takes no code, and saves PhoneRelayConfig v2
  const ok = await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  assert.equal(ok.ok, true);
  assert.equal(ok.config.version, 2);
  assert.equal(env.store.keys().relay.routeId, ok.config.routeId);

  // Connect outbound WebSocket and send a paired phone message
  await env.client.start();
  await until('relay connected', () => env.client.status() === 'connected');
  assert.deepEqual(env.statuses.slice(0, 2), ['connecting', 'connected']);

  const { phone, device, invUrl } = await pairPhoneEndToEnd(t, relay, env, 'Secret Phone Name', 'ja');
  phone.connection.send({ t: 'command', id: 'cmd_secret_123', expires: Date.now() + 10_000, do: { a: 'tell-bear', text: 'super secret bear instruction' } });
  await until('command arrived', () => env.messages.length === 1);

  // Reset clears relay route and rotates local store, then tells the relay
  await env.client.stop('removed');
  env.store.rotateRelay();
  const [owed] = env.store.pendingResets();
  assert.equal(owed.routeId, ok.config.routeId);
  assert.deepEqual(await postReset(fetch, owed), { done: true });
  assert.deepEqual(await postReset(fetch, owed), { done: true }, 'its token is void now');
  assert.equal(env.client.status(), 'off');
  assert.equal(env.store.list().length, 0);
  assert.equal(env.store.keys().relay, undefined);

  // C-LOGGING: zero secrets, tokens, IDs, or payloads in any log line
  const logs = env.lines.join('\n');
  for (const sensitive of [
    ok.config.routeId,
    ok.config.desktopToken,
    ok.config.desktopSecretKey,
    ok.config.desktopPublicKey,
    'beta-01',
    invUrl,
    device.id,
    device.channelId,
    'Secret Phone Name',
    'Secret Bear HQ',
    'super secret bear instruction',
    'cmd_secret_123'
  ]) {
    assert.equal(logs.includes(sensitive), false, `log leaked sensitive value: ${sensitive}`);
  }
});

test('jittered backoff stays within 1s..60s, handles 429/503, and reconnectNow wakes immediately with fresh Noise keys', async (t) => {
  for (let attempt = 0; attempt < 20; attempt++) {
    for (const r of [0, 0.25, 0.75, 1]) {
      const ms = computeJitteredBackoffMs(attempt, () => r);
      assert.ok(ms >= 1000 && ms <= 60_000, `out of range: ${ms}`);
    }
  }

  // The first wait is spread, so that a relay deploy doesn't bring every client back at once.
  assert.deepEqual([0, 0.25, 0.5, 1].map((r) => computeJitteredBackoffMs(0, () => r)), [1000, 2000, 3000, 5000]);
  assert.deepEqual([0, 1].map((r) => computeJitteredBackoffMs(4, () => r)), [8000, 16_000]);
  assert.deepEqual([0, 1].map((r) => computeJitteredBackoffMs(9, () => r)), [30_000, 60_000]);

  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay, { random: () => 0.5 });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');

  const { phone } = await pairPhoneEndToEnd(t, relay, env, 'Sleep Phone');
  const firstSessionCount = env.sessions.list().length;
  assert.equal(firstSessionCount, 1);

  // Force-close desktop socket -> enters reconnecting with 1s..60s backoff
  relay.forceClose('desktop');
  await until('reconnecting', () => env.client.status() === 'reconnecting' && env.clock.waits().length === 1);
  assert.equal(env.clock.waits()[0], 3000);

  // Simulated OS sleep/wake reconnectNow cancels backoff and restores fresh Noise KK session
  env.client.reconnectNow();
  await until('reconnected', () => env.client.status() === 'connected');
  phone.connection.front(false);
  phone.connection.front(true);
  await until('phone reconnected with fresh Noise session', () => phone.view().link === 'connected' && env.sessions.list().length === 1);

  // Relay 429 / 503 during ticket mint emits quota-exceeded / unavailable and schedules backoff
  let mintStatus = 429;
  const errEnv = createDesktopEnv(t, relay, {
    random: () => 1,
    fetch: async (url, init) => {
      if (String(url).includes('/v1/tickets')) {
        return new Response(JSON.stringify({ error: 'busy' }), { status: mintStatus });
      }
      return fetch(url, init);
    }
  });
  await errEnv.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await errEnv.client.start();
  await until('quota-exceeded', () => errEnv.client.status() === 'quota-exceeded');
  mintStatus = 503;
  errEnv.clock.advance(5000);
  await until('unavailable', () => errEnv.client.status() === 'unavailable');
});

for (const where of ['the ticket', 'the socket']) {
  test(`a limit on ${where} waits as long as the relay's Retry-After says, an hour at most`, async (t) => {
    let retryAfter = '120';
    let tries = 0;
    const refuse = (req, res) => {
      if (where === 'the socket' && req.url.startsWith('/v1/tickets')) {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticket: 'ticket', expiresAt: Date.now() + 30_000 }));
        return;
      }
      tries++;
      const body = JSON.stringify({ error: where === 'the socket' ? 'route_socket_limit' : 'route_handshake_limit' });
      if (res.writeHead) res.writeHead(429, { 'Retry-After': retryAfter }).end(body);
      else res.end(`HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${retryAfter}\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
    };
    const server = require('node:http').createServer(refuse);
    server.on('upgrade', refuse);
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const relayOrigin = `http://127.0.0.1:${server.address().port}`;

    const env = createDesktopEnv(t, { relayOrigin }, { random: () => 1 });
    env.store.setKeys({ relay: {
      version: 2, routeId: randomBytes(16).toString('base64url'), desktopPublicKey: randomBytes(32).toString('base64url'),
      desktopSecretKey: randomBytes(32).toString('base64url'), desktopToken: 'token', relayOrigin, pwaOrigin: PWA_ORIGIN
    } });
    t.after(() => env.client.stop());
    await env.client.start();
    await until('waits as told', () => env.clock.waits().includes(120_000));
    assert.equal(env.client.status(), 'quota-exceeded');
    env.clock.advance(119_000);
    await wait(50);
    assert.equal(tries, 1);

    retryAfter = '999999999';
    env.clock.advance(1000);
    await until('an hour at most', () => env.clock.waits().includes(3_600_000));
    assert.equal(tries, 2);
  });
}

const HTTP_DEADLINE_MS = 15_000;

/** A fetch that can leave the calls to one path unanswered, or answered without the end of the body. */
function stallingFetch() {
  const box = { path: null, body: false, signals: [], finish: [] };
  box.fetch = async (url, init) => {
    if (!box.path || !new URL(url).pathname.endsWith(box.path)) return fetch(url, init);
    box.signals.push(init.signal);
    const res = await fetch(url, { ...init, signal: undefined });
    const text = await res.text();
    const late = new Promise((resolve) => { box.finish.push(resolve); });
    if (!box.body) await late;
    return new Response(new ReadableStream({
      async start(c) {
        await late;
        c.enqueue(textEncoder.encode(text));
        c.close();
      }
    }), { status: res.status });
  };
  return box;
}

for (const body of [false, true]) {
  const how = body ? 'whose answer never ends' : 'that never answers';

  test(`registering at a relay ${how} gives up after 15 s, and a late answer changes nothing`, async (t) => {
    const relay = await startRelay(t);
    const stall = Object.assign(stallingFetch(), { path: '/v1/register', body });
    const env = createDesktopEnv(t, relay, { fetch: stall.fetch });
    let result = null;
    void env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN }).then((r) => { result = r; });
    await until('under way', () => stall.finish.length === 1);
    env.clock.advance(HTTP_DEADLINE_MS - 1);
    await wait(30);
    assert.equal(result, null);
    env.clock.advance(1);
    await until('given up', () => result);
    assert.deepEqual(result, { ok: false, error: 'unavailable' });
    assert.equal(stall.signals[0].aborted, true);
    stall.finish[0]();
    await wait(30);
    assert.equal(env.store.keys().relay, undefined);
    assert.deepEqual(env.clock.waits(), []);
  });

  test(`a ticket from a relay ${how} is given up after 15 s, and asked for again`, async (t) => {
    const relay = await startRelay(t);
    const box = holdableSocket();
    const stall = Object.assign(stallingFetch(), { body });
    const env = createDesktopEnv(t, relay, { fetch: stall.fetch, clientDeps: { connectSocket: box.connectSocket } });
    await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
    stall.path = '/v1/tickets';
    void env.client.start();
    await until('under way', () => stall.finish.length === 1);
    env.clock.advance(HTTP_DEADLINE_MS);
    await until('given up', () => env.client.status() === 'unavailable');
    assert.equal(stall.signals[0].aborted, true);
    assert.deepEqual(env.clock.waits(), [3000]);
    stall.finish[0]();
    await wait(30);
    assert.equal(box.sockets, 0);

    stall.path = null;
    env.clock.advance(3000);
    await until('connected', () => env.client.status() === 'connected');
    assert.equal(box.sockets, 1);
    assert.deepEqual(env.clock.waits(), [], 'an answer in time leaves no timer');
  });
}

test('a revoke the relay never answers is given up after 15 s, and stays owed', async (t) => {
  const relay = await startRelay(t);
  const stall = stallingFetch();
  const env = createDesktopEnv(t, relay, { fetch: stall.fetch });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const { device } = await pairPhoneEndToEnd(t, relay, env, 'Lost Phone');
  stall.path = '/revoke';
  env.store.remove(device.id);
  await until('under way', () => stall.finish.length === 1);
  env.clock.advance(HTTP_DEADLINE_MS);
  await until('given up', () => stall.signals[0].aborted);
  stall.finish[0]();
  await wait(30);
  assert.deepEqual(env.store.keys().relay.pendingRevokes, [device.channelId]);

  stall.path = null;
  env.clock.advance(60_000);
  env.client.tick();
  await until('the relay has it', () => env.store.keys().relay.pendingRevokes === undefined);
});

test('a new phone whose ticket never comes is gone again after 15 s', async (t) => {
  const relay = await startRelay(t);
  const stall = stallingFetch();
  const env = createDesktopEnv(t, relay, { fetch: stall.fetch });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const { phone, waiting } = await phoneAsking(t, relay, env);
  stall.path = '/v1/tickets';
  env.store.confirm(waiting.request, 'New Phone');
  await until('under way', () => stall.finish.length === 1);
  env.clock.advance(HTTP_DEADLINE_MS);
  await until('the person is told', () => env.failed.length === 1);
  assert.deepEqual(env.store.list(), []);
  await until('the phone is told', () => phone.view().pairing?.step === 'failed');
  stall.finish[0]();
  await wait(30);
  assert.equal(await phone.storage.load(), null);
  assert.equal(env.failed.length, 1);
});

test('a connection the relay never takes up is given up after 15 s, and tried again', async (t) => {
  const relay = await startRelay(t);
  const net = require('node:net');
  const sockets = new Set();
  const silent = net.createServer((s) => { sockets.add(s); s.resume(); s.on('error', () => {}); s.on('close', () => sockets.delete(s)); });
  await new Promise((done) => silent.listen(0, '127.0.0.1', done));
  t.after(() => { for (const s of sockets) s.destroy(); silent.close(); });
  let hang = true;
  let tries = 0;
  const env = createDesktopEnv(t, relay, { clientDeps: { connectSocket: (url, headers) => {
    tries++;
    const ws = new WebSocket(hang ? `ws://127.0.0.1:${silent.address().port}` : url, { headers, autoPong: false });
    ws.binaryType = 'arraybuffer';
    return ws;
  } } });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('the relay is asked', () => sockets.size === 1);
  assert.deepEqual(env.clock.waits(), [HTTP_DEADLINE_MS]);
  env.clock.advance(HTTP_DEADLINE_MS);
  await until('given up', () => env.client.status() === 'unavailable');
  assert.deepEqual(env.clock.waits(), [3000]);

  env.clock.advance(3000);
  await until('asked again', () => tries === 2 && sockets.size === 1);
  await env.client.stop('sleep');
  assert.deepEqual(env.clock.waits(), [], 'stop() leaves no timer');

  hang = false;
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  assert.deepEqual(env.clock.waits(), [], 'nor does a connection');
});

/** The one timer of a connected phone: when to ask whether a quiet desktop is still there. */
const QUIET_MS = 60_000;

/**
 * `hold()` keeps the desktop's next frame back until the relay has announced the phone's next
 * connection. The relay drops it there, because it carries the old connection's number. With
 * `renumber` it gets the new one's, so it does hit the new connection.
 */
function lateDesktopFrame({ renumber = false } = {}) {
  let holding = false;
  let held = null;
  return {
    hold() { holding = true; },
    connectSocket(url, headers) {
      const ws = new WebSocket(url, { headers, perMessageDeflate: false, autoPong: false });
      ws.binaryType = 'arraybuffer';
      const send = ws.send.bind(ws);
      // As when the network drops: the relay doesn't hear of it, and keeps the phones until a new socket
      // replaces this one. Closing it would send them away before the late frame.
      ws.terminate = () => {};
      ws.send = (data) => {
        if (holding && typeof data !== 'string') {
          holding = false;
          held = data;
          return;
        }
        send(data);
      };
      // Registered before the client's own listener: the late frame leaves before the client sees `open`.
      ws.on('message', (data, isBinary) => {
        const opened = held && isBinary ? relayProto.decodeRelayFrame(new Uint8Array(data)) : null;
        if (opened?.kind !== 'open') return;
        const late = held;
        held = null;
        send(renumber
          ? relayProto.encodeRelayFrame({ ...relayProto.decodeRelayFrame(late), connection: opened.connection })
          : late);
      });
      return ws;
    },
    delivered: () => !holding && held === null
  };
}

test('a close meant for the phone\'s old connection does not cost its new one a backoff', async (t) => {
  const relay = await startRelay(t);
  const late = lateDesktopFrame();
  const env = createDesktopEnv(t, relay, { clientDeps: { connectSocket: late.connectSocket } });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const { phone } = await pairPhoneEndToEnd(t, relay, env, 'Late Close Phone');

  // The desktop comes back with no Noise session, while the phone still holds the old one.
  env.client.reconnectNow();
  await until('desktop back', () => env.client.status() === 'connected');
  late.hold(); // the desktop's `close`, its answer to `front: false` under the old session
  const before = phone.sockets.length;
  phone.connection.front(false);
  await wait(50);
  phone.connection.front(true);

  await until('phone connected again', () => late.delivered() && phone.view().link === 'connected' && env.sessions.list().length === 1);
  await wait(50);
  assert.equal(phone.view().link, 'connected');
  assert.equal(phone.sockets.length, before + 1, 'one new connection');
  assert.deepEqual(phone.clock.waits(), [QUIET_MS], 'no backoff');
});

test('the phone\'s immediate retry is there again after each welcome', async (t) => {
  const relay = await startRelay(t);
  const late = lateDesktopFrame({ renumber: true });
  const env = createDesktopEnv(t, relay, { clientDeps: { connectSocket: late.connectSocket } });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const { phone } = await pairPhoneEndToEnd(t, relay, env, 'Rearm Phone');

  for (const round of ['first', 'second']) {
    env.client.reconnectNow();
    await until('desktop back', () => env.client.status() === 'connected');
    late.hold();
    const before = phone.sockets.length;
    phone.connection.front(false);
    await wait(50);
    phone.connection.front(true);

    await until(`${round} retry`, () => late.delivered() && phone.sockets.length === before + 2);
    await until(`connected after the ${round} retry`, () => phone.view().link === 'connected' && env.sessions.list().length === 1);
    assert.deepEqual(phone.clock.waits(), [QUIET_MS], `no backoff after the ${round} close`);
  }
});

test('data meant for the phone\'s old connection does not cost its new one a backoff', async (t) => {
  const relay = await startRelay(t);
  const late = lateDesktopFrame();
  const env = createDesktopEnv(t, relay, { clientDeps: { connectSocket: late.connectSocket } });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const { phone } = await pairPhoneEndToEnd(t, relay, env, 'Late Data Phone');

  late.hold();
  env.sessions.list()[0].send({ t: 'beat' });
  const before = phone.sockets.length;
  phone.connection.front(false);
  phone.connection.front(true);

  await until('phone connected again', () => late.delivered() && phone.view().link === 'connected' && env.sessions.list().length === 1);
  await wait(50);
  assert.equal(phone.view().link, 'connected');
  assert.equal(phone.sockets.length, before + 1, 'one new connection');
  assert.deepEqual(phone.clock.waits(), [QUIET_MS], 'no backoff');
});

test('the desktop drops frames that carry another connection\'s number', async (t) => {
  const relay = await startRelay(t);
  const mal = await startMaliciousRelayProxy(t, relay);
  const env = createDesktopEnv(t, mal);
  await env.client.register({ relayOrigin: mal.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const stale = (channelId) => {
    for (const kind of ['data', 'close', 'error']) {
      mal.injectToDesktop(channelId, textEncoder.encode('stale'), { kind, connection: mal.connectionOf(channelId) - 1 });
    }
  };

  // The pairing slot, while the desktop waits for the person to confirm.
  const inv = await env.client.createInvitation('en');
  const captured = captureAndStripInvitation(inv.url, () => {}, { allowInsecureLocalhost: true });
  const phone = createPhoneHarness(t, mal.relayOrigin);
  await phone.connection.start({ invitation: captured.invitation });
  phone.connection.confirmConnect();
  const waiting = await until('waiting candidate', () => env.store.waiting());
  await until('code on the phone', () => phone.view().pairing?.step === 'check');
  stale(relayProto.PAIR_CHANNEL_ID);
  await wait(50);
  assert.equal(env.store.waiting()?.request, waiting.request);
  const device = env.store.confirm(waiting.request, 'Stale Phone');

  // The phone's own channel.
  await until('phone connected', () => phone.view().link === 'connected' && env.sessions.list().length === 1);
  const before = phone.sockets.length;
  stale(device.channelId);
  await wait(50);
  assert.equal(env.sessions.list().length, 1);
  assert.equal(phone.view().link, 'connected');
  assert.equal(phone.sockets.length, before);
});

test('a session that ends late does not close the phone\'s next connection', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay);
  const links = [];
  const connect = env.sessions.connect;
  env.sessions.connect = (channel, link, info) => {
    links.push(link);
    return connect.call(env.sessions, channel, link, info);
  };
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const { phone } = await pairPhoneEndToEnd(t, relay, env, 'Old Link Phone');
  phone.connection.front(false);
  phone.connection.front(true);
  await until('phone connected again', () => links.length === 2 && phone.view().link === 'connected' && env.sessions.list().length === 1);

  const before = phone.sockets.length;
  links[0].end();
  links[0].drop();
  await wait(50);
  assert.equal(env.sessions.list().length, 1);
  assert.equal(phone.view().link, 'connected');
  assert.equal(phone.sockets.length, before);
});

/** The desktop's own socket: `deliver` hands the client a frame as if the relay had sent it. */
function tappedSocket() {
  const box = { ws: null, deliver: null, broken: false };
  box.connectSocket = (url, headers) => {
    const ws = new WebSocket(url, { headers, autoPong: false });
    ws.binaryType = 'arraybuffer';
    const send = ws.send.bind(ws);
    ws.send = (data) => {
      if (box.broken) throw new Error('broken');
      send(data);
    };
    box.ws = ws;
    box.deliver = (frame) => ws.emit('message', relayProto.encodeRelayFrame(frame), true);
    return ws;
  };
  return box;
}

/** A phone that has done its handshake and waits for the person's yes. */
async function phoneAsking(t, relay, env) {
  const inv = await env.client.createInvitation('en');
  assert.equal(inv.ok, true, JSON.stringify(inv));
  const phone = createPhoneHarness(t, relay.relayOrigin);
  await phone.connection.start({ invitation: captureAndStripInvitation(inv.url, () => {}, { allowInsecureLocalhost: true }).invitation });
  phone.connection.confirmConnect();
  return { phone, waiting: await until('waiting candidate', () => env.store.waiting()) };
}

for (const [what, drop] of [
  ['another phone opens the pairing connection', (box) => box.deliver({ channelId: relayProto.PAIR_CHANNEL_ID, connection: 4_000_000, kind: 'open' })],
  ['the desktop\'s connection drops', (box) => box.ws.terminate()]
]) {
  test(`when ${what}, the request goes, and confirming it then adds and replaces nothing`, async (t) => {
    const relay = await startRelay(t);
    const box = tappedSocket();
    const env = createDesktopEnv(t, relay, { clientDeps: { connectSocket: box.connectSocket } });
    await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
    await env.client.start();
    await until('connected', () => env.client.status() === 'connected');
    const { device: old } = await pairPhoneEndToEnd(t, relay, env, 'Old Phone');
    const { waiting } = await phoneAsking(t, relay, env);

    const seen = [];
    env.client.onPairing(() => {
      seen.push([env.store.waiting(), env.store.confirm(waiting.request, 'Ghost', { replaceId: old.id })]);
    });
    drop(box);
    await until('the windows are told', () => seen.length > 0);
    assert.deepEqual(seen[0], [null, null]);
    assert.deepEqual(env.store.list().map((d) => d.id), [old.id]);
    assert.equal(env.store.keys().relay.pendingRevokes, undefined);
  });
}

test('credentials minted for one pairing connection never reach the next one, and that pairing has failed', async (t) => {
  const relay = await startRelay(t);
  const mal = await startMaliciousRelayProxy(t, relay);
  let release = null;
  const env = createDesktopEnv(t, mal, {
    fetch: async (url, init) => {
      if (String(url).endsWith('/v1/tickets') && JSON.parse(init.body).role === 'phone') {
        await new Promise((resolve) => { release = resolve; });
      }
      return fetch(url, init);
    }
  });
  await env.client.register({ relayOrigin: mal.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const inv = await env.client.createInvitation('en');
  const captured = captureAndStripInvitation(inv.url, () => {}, { allowInsecureLocalhost: true });
  const phone = createPhoneHarness(t, mal.relayOrigin);
  await phone.connection.start({ invitation: captured.invitation });
  phone.connection.confirmConnect();
  const waiting = await until('waiting candidate', () => env.store.waiting());
  env.store.confirm(waiting.request, 'First Phone');
  await until('mint under way', () => release);
  assert.equal(env.store.list().length, 1);

  const first = mal.connectionOf(relayProto.PAIR_CHANNEL_ID);
  const second = new WebSocket(
    `${mal.relayOrigin.replace(/^http/, 'ws')}/v1/ws/phone?route=${captured.invitation.routeId}`,
    [relayProto.RELAY_SUBPROTOCOL, `ticket.${captured.invitation.pairingTicket}`],
    { headers: { Origin: PWA_ORIGIN } }
  );
  t.after(() => second.terminate());
  const received = [];
  second.on('message', (data) => received.push(data));
  await until('second pairing connection', () => mal.connectionOf(relayProto.PAIR_CHANNEL_ID) !== first);
  const sent = mal.wireLog.length;
  release();
  await until('the pairing has failed', () => env.failed.length > 0);
  await wait(50);
  assert.equal(mal.wireLog.slice(sent).some((w) => w.dir === 'd-raw' && w.frame?.channelId === relayProto.PAIR_CHANNEL_ID && w.frame.kind === 'data'), false);
  assert.deepEqual(received, []);
  assert.deepEqual(env.failed, [[]]);
  assert.deepEqual(env.store.list(), []);
});

for (const { what, answer, before, asked } of [
  { what: 'the relay gives it no ticket', answer: () => new Response('{}', { status: 503 }) },
  { what: 'its ticket can\'t be renewed', answer: () => Response.json({ ticket: 'ticket', expiresAt: 1 }, { status: 201 }) },
  { what: 'the desktop connects again meanwhile', before: async (env) => {
    env.client.reconnectNow();
    await until('connected again', () => env.statuses.at(-1) === 'connected' && env.statuses.at(-2) === 'reconnecting');
  } },
  { what: 'its credentials can\'t be sent', before: (env, box) => { box.broken = true; } },
  { what: 'the person asks for a new code meanwhile', before: (env) => env.client.createInvitation('en') },
  { what: 'the desktop stops meanwhile', asked: 'stop', before: (env) => env.client.stop('quit') }
]) {
  test(`a new phone is gone again when ${what}, and the person is told which phone went for it`, async (t) => {
    const relay = await startRelay(t);
    const box = tappedSocket();
    let hold = false;
    let release = null;
    const env = createDesktopEnv(t, relay, {
      clientDeps: { connectSocket: box.connectSocket },
      fetch: async (url, init) => {
        if (!hold || !String(url).endsWith('/v1/tickets') || JSON.parse(init.body).role !== 'phone') return fetch(url, init);
        await new Promise((resolve) => { release = resolve; });
        return answer ? answer() : fetch(url, init);
      }
    });
    await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
    await env.client.start();
    await until('connected', () => env.client.status() === 'connected');
    const { device: old } = await pairPhoneEndToEnd(t, relay, env, 'Old Phone');
    const { phone, waiting } = await phoneAsking(t, relay, env);
    hold = true;
    const device = env.store.confirm(waiting.request, 'New Phone', { replaceId: old.id });
    await until('the mint is under way', () => release);
    assert.deepEqual(env.store.list().map((d) => d.id), [device.id]);

    const stopping = before?.(env, box);
    if (asked === 'stop') {
      // Nothing waits for more than this when the app quits.
      assert.deepEqual(env.store.list(), []);
      assert.ok(env.store.keys().relay.pendingRevokes.includes(device.channelId));
    }
    await stopping;
    release();
    await until('the person is told', () => env.failed.length > 0);
    await wait(50);
    assert.deepEqual(env.failed, [['Old Phone']]);
    assert.deepEqual(env.store.list(), []);
    assert.equal(await phone.storage.load(), null, 'the phone has nothing to come back with');
  });
}

test('a phone that has its credentials stays when the desktop stops', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay);
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const { device } = await pairPhoneEndToEnd(t, relay, env, 'Kept Phone');
  await env.client.stop('quit');
  assert.deepEqual(env.store.list().map((d) => d.id), [device.id]);
  assert.deepEqual(env.failed, []);
});

test('a desktop that keeps closing the phone\'s channel gets one immediate retry, then backoff', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay);
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const { phone } = await pairPhoneEndToEnd(t, relay, env, 'Refused Phone');
  phone.connection.stop();

  const clock = fakeClock();
  let opened = 0;
  const refused = new PhoneConnection({
    socket: () => {
      opened++;
      const link = { send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
      setImmediate(() => { link.onopen?.(); link.onclose?.({ code: 1000, reason: 'closed by desktop' }); });
      return link;
    },
    fetch,
    clock,
    storage: phone.storage,
    origin: PWA_ORIGIN,
    relayOrigin: relay.relayOrigin,
    kind: 'ios',
    reload: { once: () => false, done() {} },
    random: () => 1,
    allowInsecureLocalhost: true
  });
  t.after(() => refused.stop());
  await refused.start();
  await until('first backoff', () => refused.view().link === 'desktop-unavailable');
  assert.equal(opened, 2);
  assert.deepEqual(clock.waits(), [5000]);
  clock.advance(5000);
  await until('second backoff', () => refused.view().link === 'desktop-unavailable' && clock.waits().length === 1);
  assert.equal(opened, 3, 'no second immediate retry before a welcome');
  assert.deepEqual(clock.waits(), [5000]);
});

test('a phone that connects too often is turned away by the desktop for a minute', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay);
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const { phone, device } = await pairPhoneEndToEnd(t, relay, env, 'Eager Phone');
  phone.connection.stop();
  await until('phone gone', () => env.sessions.list().length === 0);

  while (env.sessions.admit(device.channelId)) { /* its connections of this minute, used up */ }
  const again = createPhoneHarness(t, relay.relayOrigin, { storage: phone.storage });
  await again.connection.start();
  await until('turned away', () => again.view().link === 'desktop-unavailable');
  assert.equal(env.sessions.list().length, 0);

  env.clock.advance(60_000);
  const later = createPhoneHarness(t, relay.relayOrigin, { storage: phone.storage });
  await later.connection.start();
  await until('let in again', () => later.view().link === 'connected');
});

test('hibernation safety: idle session sends zero beat frames over 60s and uses edge ping/pong', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay, { pingIntervalMs: 30_000, pongTimeoutMs: 5_000 });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');

  const { phone } = await pairPhoneEndToEnd(t, relay, env, 'Idle Phone');
  await until('initial front visible', () => env.sessions.list()[0]?.front() === true);
  const framesBeforeIdle = relay.stats().framesForwarded;

  // Advance 60s: zero application binary frames forwarded, edge ping handled cleanly
  env.clock.advance(29_000);
  env.sessions.tick();
  await wait(30);
  assert.equal(relay.stats().framesForwarded, framesBeforeIdle, 'no app beat frames at 29s');
  assert.equal(relay.stats().edgePings, 0);

  env.clock.advance(1_000); // hits 30s edge pingIntervalMs
  await until('edge ping handled', () => relay.stats().edgePings >= 1);
  // Wait briefly for the pong response to arrive at relayClient and clear pongTimer
  await wait(30);
  env.clock.advance(30_000); // total 60s idle
  env.sessions.tick();
  await wait(30);
  assert.equal(relay.stats().framesForwarded, framesBeforeIdle, 'zero application frames over 60s idle');
  assert.equal(phone.view().link, 'connected');
  assert.equal(env.sessions.list()[0]?.front(), true, 'front persists while idle without 15s loop');
});

test('immediate revocation denies in-flight message at desktop even when relay HTTP revoke is offline', async (t) => {
  const relay = await startRelay(t);
  let blockRevoke = false;
  let revokeAttempts = 0;
  const customFetch = async (url, init) => {
    if (String(url).includes('/revoke')) {
      revokeAttempts++;
      if (blockRevoke) throw new Error('offline during revoke');
    }
    return fetch(url, init);
  };

  const env = createDesktopEnv(t, relay, { fetch: customFetch });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');

  const { phone, device } = await pairPhoneEndToEnd(t, relay, env, 'Revoked Phone');

  // Block relay revoke HTTP call, then remove device locally
  blockRevoke = true;
  assert.equal(env.store.remove(device.id), true);
  assert.equal(env.sessions.list().length, 0);

  // Any in-flight command sent from phone MUST be denied immediately at desktop
  phone.connection.send({ t: 'command', id: 'cmd_after_remove', expires: Date.now() + 10_000, do: { a: 'tell-bear', text: 'sneaky' } });
  await wait(60);
  assert.deepEqual(env.messages, [], 'no in-flight message accepted after local removal');
  assert.ok(revokeAttempts >= 1);

  // Once relay comes back and desktop reconnects, pending revoke flushes to relay
  blockRevoke = false;
  env.client.reconnectNow();
  await until('pending revoke flushed', () => revokeAttempts >= 2);
  await until('phone learns it was removed', () => phone.view().link === 'removed');
});

test('phones removed while access is off are revoked at the next connection, and leave five free places', async (t) => {
  const relay = await startRelay(t);
  const revokes = [];
  let offline = false;
  const env = createDesktopEnv(t, relay, {
    fetch: async (url, init) => {
      if (String(url).includes('/revoke')) {
        revokes.push(String(url));
        if (offline) throw new Error('offline');
      }
      return fetch(url, init);
    }
  });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const paired = [];
  for (let i = 0; i < PHONE_LIMITS.phones; i++) paired.push(await pairPhoneEndToEnd(t, relay, env, `Phone ${i}`));

  await env.client.stop('off');
  const [first, second] = paired.map((p) => p.device);
  env.store.remove(first.id);
  env.store.remove(second.id);
  assert.equal(env.store.get(first.id), undefined);
  assert.deepEqual(revokes, []);
  assert.deepEqual(env.store.keys().relay.pendingRevokes, [first.channelId, second.channelId]);

  // The relay fails once: they are still owed, and tried again without a new connection.
  offline = true;
  await env.client.start();
  await until('both were tried', () => revokes.length === 2);
  await until('connected again', () => env.client.status() === 'connected');
  await wait(20);
  assert.equal(env.store.keys().relay.pendingRevokes.length, 2);
  offline = false;
  env.clock.advance(60_000);
  env.client.tick();
  await until('nothing is owed', () => !env.store.keys().relay.pendingRevokes);
  assert.equal(revokes.length, 4);
  await pairPhoneEndToEnd(t, relay, env, 'New Phone');
});

test('competing phones: 5 concurrent phones stay isolated and replaceId works at the 5-phone cap', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay);
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');

  const paired = [];
  for (let i = 0; i < PHONE_LIMITS.phones; i++) {
    paired.push(await pairPhoneEndToEnd(t, relay, env, `Phone ${i}`));
  }
  assert.equal(env.sessions.list().length, PHONE_LIMITS.phones);

  // Each phone gets isolated command routing & permissions
  env.store.permit(paired[1].device.id, ['command']);
  await until('phone 1 got permission', () => paired[1].phone.view().can.includes('command'));
  assert.deepEqual(paired[0].phone.view().can, []);
  paired[2].phone.connection.send({ t: 'opened', alert: 'alert-0002' });
  await until('message from phone 2', () => env.messages.length === 1);
  assert.equal(env.messages[0][0], paired[2].device.id);

  // 6th phone replaces Phone 0 at the 5-phone cap
  const inv6 = await env.client.createInvitation('en');
  assert.equal(inv6.ok, true);
  const p6 = createPhoneHarness(t, relay.relayOrigin);
  await p6.connection.start({ invitation: captureAndStripInvitation(inv6.url, () => {}, { allowInsecureLocalhost: true }).invitation });
  p6.connection.confirmConnect();
  const waiting6 = await until('waiting 6', () => env.store.waiting());
  const d6 = env.store.confirm(waiting6.request, 'Phone 6', { replaceId: paired[0].device.id });
  assert.ok(d6);
  await until('phone 0 removed', () => paired[0].phone.view().link === 'removed');
  await until('phone 6 connected', () => p6.view().link === 'connected');
  assert.equal(env.sessions.list().length, PHONE_LIMITS.phones);
});

test('malicious relay test double: zero plaintext on wire; tamper, replay, reorder, inject, cross-route, and spoofed deviceId all drop', async (t) => {
  const innerRelay = await startRelay(t);
  const mal = await startMaliciousRelayProxy(t, innerRelay);
  const env = createDesktopEnv(t, mal);
  await env.client.register({ relayOrigin: mal.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');

  const a = await pairPhoneEndToEnd(t, mal, env, 'Phone A');
  const b = await pairPhoneEndToEnd(t, mal, env, 'Phone B');

  const sessionOf = (x) => env.sessions.list().find((s) => s.device === x.device.id);
  // A phone says `front` right after its welcome. Until that is in, an attack on "the next frame" may hit it instead.
  const settled = (what, x) => until(what, () => x.phone.view().link === 'connected' && sessionOf(x)?.front() === true);
  // The desktop drops a session before the phone hears of it, and `front(true)` does nothing on a phone that is still connected.
  const comeBack = async (what, x) => {
    await until(`${what}: phone heard`, () => x.phone.view().link !== 'connected');
    x.phone.connection.front(true);
    await settled(what, x);
  };
  await settled('Phone A settled', a);
  await settled('Phone B settled', b);

  // Verify zero plaintext office secrets appeared anywhere on the wire during pairing + welcome
  const wireText = mal.wireLog.map((e) => Buffer.from(e.raw).toString('latin1')).join('\n');
  for (const secret of ['Secret Bear HQ', 'Confidential Task', 'BearBoss', 'office-secret-1', 'Phone A', 'Phone B']) {
    assert.equal(wireText.includes(secret), false, `wire leaked plaintext: ${secret}`);
  }

  // 1. Capture a legitimate encrypted frame from Phone A, then replay it -> AEAD rejects & drops Phone A
  mal.setMode('capture-next');
  a.phone.connection.send({ t: 'opened', alert: 'alert-0001' });
  await until('legit frame 1 accepted', () => env.messages.length === 1);
  mal.replayCapturedToDesktop();
  await until('Phone A dropped after replay', () => !env.sessions.list().some((s) => s.device === a.device.id));
  assert.equal(env.messages.length, 1, 'replayed frame accepted zero actions');

  // Reconnect Phone A for next test
  await comeBack('Phone A back', a);

  // 2. Tamper next frame from Phone A -> drops session, zero actions accepted
  mal.setMode('tamper-next-p2d');
  a.phone.connection.send({ t: 'command', id: 'cmd_tamper_1', expires: Date.now() + 10_000, do: { a: 'tell-bear', text: 'tampered' } });
  await until('Phone A dropped after tamper', () => !env.sessions.list().some((s) => s.device === a.device.id));
  assert.equal(env.messages.length, 1);

  await comeBack('Phone A back 2', a);

  // 3. Reorder two consecutive frames from Phone A -> AEAD nonce mismatch drops session, zero actions accepted
  mal.setMode('reorder-next-p2d');
  a.phone.connection.send({ t: 'command', id: 'cmd_reord_1', expires: Date.now() + 10_000, do: { a: 'tell-bear', text: 'first' } });
  a.phone.connection.send({ t: 'command', id: 'cmd_reord_2', expires: Date.now() + 10_000, do: { a: 'tell-bear', text: 'second' } });
  await until('Phone A dropped after reorder', () => !env.sessions.list().some((s) => s.device === a.device.id));
  assert.equal(env.messages.length, 1);

  await comeBack('Phone A back 3', a);

  // 4. Inject forged plaintext/random payload from relay onto Phone A's channel -> drops session
  mal.injectToDesktop(a.device.channelId, textEncoder.encode(JSON.stringify({ t: 'command', id: 'cmd_forged_1', expires: Date.now() + 10_000, do: { a: 'tell-bear', text: 'forged' } })));
  await until('Phone A dropped after inject', () => !env.sessions.list().some((s) => s.device === a.device.id));
  assert.equal(env.messages.length, 1);

  await comeBack('Phone A back 4', a);

  // 5. Cross-route Phone A's ciphertext onto Phone B's channel -> Phone B drops, zero actions accepted
  mal.setMode('cross-route-next', b.device.channelId);
  a.phone.connection.send({ t: 'opened', alert: 'alert-0009' });
  await until('Phone B dropped after cross-route', () => !env.sessions.list().some((s) => s.device === b.device.id));
  assert.equal(env.messages.length, 1);

  // 6. Duplicate frame from stand-in relay -> second frame fails Noise AEAD nonce check, session drops, zero extra actions
  await comeBack('Phone B back', b);
  innerRelay.injectFault('duplicate-next');
  b.phone.connection.send({ t: 'opened', alert: 'alert-0010' });
  await until('Phone B legit frame accepted', () => env.messages.length === 2);
  await until('Phone B dropped after duplicate frame', () => !env.sessions.list().some((s) => s.device === b.device.id));
  assert.equal(env.messages.length, 2);

  // 7. MITM on pair channel without pairingSecret fails IKpsk1 handshake and leaves store untouched
  const inv = await env.client.createInvitation('en');
  assert.equal(inv.ok, true);
  const parsedInv = captureAndStripInvitation(inv.url, () => {}, { allowInsecureLocalhost: true }).invitation;
  await noise.readyNoise();
  const attackerKeys = noise.generateStaticKeyPair();
  const wrongSecret = noise.generatePairingSecret();
  const mitmHs = noise.createPairingHandshake({
    role: 'phone',
    protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
    routeId: parsedInv.routeId,
    localStatic: attackerKeys,
    remoteStaticPublicKey: parsedInv.desktopPublicKey,
    pairingSecret: wrongSecret
  });
  const mitmWs = new WebSocket(`${mal.relayOrigin.replace(/^http/, 'ws')}/v1/ws/phone?route=${encodeURIComponent(parsedInv.routeId)}`, [
    relayProto.RELAY_SUBPROTOCOL,
    `ticket.${parsedInv.pairingTicket}`
  ], { headers: { Origin: PWA_ORIGIN } });
  t.after(() => mitmWs.terminate());
  const mitmClosed = new Promise((resolve) => mitmWs.on('close', resolve));
  mitmWs.on('open', () => {
    mitmWs.send(mitmHs.writeMessage(textEncoder.encode(JSON.stringify({ type: 'pair-hello', protocolVersion: 1, platform: 'ios' }))), { binary: true });
  });
  await Promise.race([
    mitmClosed,
    wait(3_000).then(() => { throw new Error('mitmWs never closed'); })
  ]);
  assert.equal(env.store.waiting(), null, 'MITM without pairingSecret never reaches waiting state');
});

test('pairing decline, cancelInvitation, stop(sleep), pong timeout, and BUFFER_LIMIT slow-consumer drop', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay, { pingIntervalMs: 10_000, pongTimeoutMs: 2_000 });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');

  // 1. Declining a pending candidate notifies phone and closes pair channel cleanly
  const inv1 = await env.client.createInvitation('en');
  assert.equal(inv1.ok, true);
  const p1 = createPhoneHarness(t, relay.relayOrigin);
  await p1.connection.start({ invitation: captureAndStripInvitation(inv1.url, () => {}, { allowInsecureLocalhost: true }).invitation });
  p1.connection.confirmConnect();
  const waiting = await until('waiting candidate', () => env.store.waiting());
  env.store.decline(waiting.request);
  env.client.tick();
  await until('phone saw declined', () => p1.view().pairing?.step === 'failed' && p1.view().pairing.why === 'declined');

  // A phone that goes away while it waits takes its request with it
  const invGone = await env.client.createInvitation('en');
  const gone = createPhoneHarness(t, relay.relayOrigin);
  await gone.connection.start({ invitation: captureAndStripInvitation(invGone.url, () => {}, { allowInsecureLocalhost: true }).invitation });
  gone.connection.confirmConnect();
  await until('waiting candidate', () => env.store.waiting());
  gone.sockets.at(-1).terminate();
  await until('the request is gone', () => env.store.waiting() === null);

  // 2. cancelInvitation rejects any subsequent pair attempt
  const inv2 = await env.client.createInvitation('en');
  assert.equal(inv2.ok, true);
  env.client.cancelInvitation();
  const p2 = createPhoneHarness(t, relay.relayOrigin);
  await p2.connection.start({ invitation: captureAndStripInvitation(inv2.url, () => {}, { allowInsecureLocalhost: true }).invitation });
  p2.connection.confirmConnect();
  await until('canceled invitation fails', () => p2.view().pairing?.step === 'failed');

  // 3. Pair a real phone, test stop('sleep') -> start(), and BUFFER_LIMIT slow-consumer drop
  const { phone } = await pairPhoneEndToEnd(t, relay, env, 'Edge Phone');
  await env.client.stop('sleep');
  await until('phone got bye sleep', () => phone.view().link === 'closed' && phone.view().closed?.why === 'sleep');
  await env.client.start();
  await until('desktop reconnected after sleep', () => env.client.status() === 'connected');
  phone.connection.front(true);
  await until('phone reconnected after sleep', () => phone.view().link === 'connected' && env.sessions.list().length === 1);

  // 4. Slow-consumer drop when virtual Link buffered() exceeds BUFFER_LIMIT (8 MB) & pong timeout reconnect
  let fakeBuffered = 0;
  let suppressPong = false;
  const mockEnv = createDesktopEnv(t, relay, {
    pingIntervalMs: 10_000,
    pongTimeoutMs: 2_000,
    clientDeps: {
      connectSocket: (url, headers) => {
        const real = new WebSocket(url, { headers, maxPayload: PHONE_LIMITS.relayFrameBytes, perMessageDeflate: false, autoPong: false });
        real.binaryType = 'arraybuffer';
        return {
          get readyState() { return real.readyState; },
          get bufferedAmount() { return fakeBuffered; },
          send: (d) => real.send(d),
          close: (c, r) => real.close(c, r),
          terminate: () => real.terminate(),
          on: (ev, cb) => {
            if (ev === 'message') {
              return real.on('message', (data, isBinary) => {
                if (!isBinary && suppressPong) return;
                cb(data, isBinary);
              });
            }
            return real.on(ev, cb);
          }
        };
      }
    }
  });
  await mockEnv.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await mockEnv.client.start();
  await until('mockEnv connected', () => mockEnv.client.status() === 'connected');
  const slow = await pairPhoneEndToEnd(t, relay, mockEnv, 'Slow Phone');
  fakeBuffered = 9 * 1024 * 1024;
  mockEnv.sessions.list()[0].send({ t: 'update', n: 2, change: { office: { name: 'Drop', lang: 'en' } } });
  await until('slow consumer dropped', () => mockEnv.sessions.list().length === 0);
  void slow;

  // Pong timeout forces disconnect & reconnecting state
  fakeBuffered = 0;
  suppressPong = true;
  mockEnv.clock.advance(10_000); // sends ping
  mockEnv.clock.advance(2_000); // pong timeout expires
  await until('reconnecting after pong timeout', () => mockEnv.client.status() === 'reconnecting');
});

/** The desktop's socket, whose incoming frames can be kept back and handed over later, even after it closed. */
function holdableSocket() {
  const held = [];
  const box = { sent: 0, sockets: 0, holdFrom: () => false, held, release: () => { for (const go of held) go(); } };
  box.connectSocket = (url, headers) => {
    const ws = new WebSocket(url, { headers, autoPong: false });
    ws.binaryType = 'arraybuffer';
    box.sockets++;
    return {
      get readyState() { return ws.readyState; },
      get bufferedAmount() { return ws.bufferedAmount; },
      send: (data) => { box.sent++; ws.send(data); },
      close: (code, reason) => ws.close(code, reason),
      terminate: () => ws.terminate(),
      on: (event, cb) => ws.on(event, event !== 'message' ? cb : (data, isBinary) => {
        const frame = isBinary && relayProto.decodeRelayFrame(new Uint8Array(data));
        // Once one is kept back, so is everything after it.
        if (held.length || (frame && box.holdFrom(frame))) held.push(() => cb(data, isBinary));
        else cb(data, isBinary);
      })
    };
  };
  return box;
}

for (const { what, pairing, kind, nth } of [
  { what: 'a paired phone that just connected', kind: 'open', nth: 1 },
  { what: 'a paired phone in its handshake', kind: 'data', nth: 1 },
  { what: 'a paired phone about to sign in', kind: 'data', nth: 2 },
  { what: 'a new phone that just connected', pairing: true, kind: 'open', nth: 1 },
  { what: 'a new phone in its pairing handshake', pairing: true, kind: 'data', nth: 1 }
]) {
  test(`once stop() has begun, ${what} does not get in`, async (t) => {
    const relay = await startRelay(t);
    const box = holdableSocket();
    const env = createDesktopEnv(t, relay, { clientDeps: { connectSocket: box.connectSocket } });
    await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
    await env.client.start();
    await until('connected', () => env.client.status() === 'connected');

    // Counted from the phone's next connection: its old one may still be talking.
    let opened = false;
    let seen = 0;
    const holdFrom = (channelId) => {
      box.holdFrom = (frame) => {
        if (frame.channelId !== channelId) return false;
        opened ||= frame.kind === 'open';
        return opened && frame.kind === kind && ++seen === nth;
      };
    };
    if (pairing) {
      const inv = await env.client.createInvitation('en');
      const phone = createPhoneHarness(t, relay.relayOrigin);
      holdFrom(relayProto.PAIR_CHANNEL_ID);
      await phone.connection.start({ invitation: captureAndStripInvitation(inv.url, () => {}, { allowInsecureLocalhost: true }).invitation });
      phone.connection.confirmConnect();
    } else {
      const { phone, device } = await pairPhoneEndToEnd(t, relay, env);
      phone.connection.front(false);
      holdFrom(device.channelId);
      phone.connection.front(true);
    }
    await until('the phone\'s frame is kept back', () => box.held.length > 0);
    if (!pairing) await until('the old session is over', () => env.sessions.list().length === 0);

    let connects = 0;
    const { connect, end } = env.sessions;
    env.sessions.connect = (...args) => { connects++; return connect(...args); };
    const welcomes = env.n;
    const nobodyIn = () => {
      const sent = box.sent;
      box.release();
      assert.equal(box.sent, sent, 'the phone gets no answer');
      assert.equal(connects, 0, 'no handshake completes');
      assert.equal(env.n, welcomes, 'nobody is shown the office');
      assert.equal(env.sessions.list().length, 0);
      assert.equal(env.store.waiting(), null);
    };
    // While stop() is saying goodbye the socket is still open.
    let during = 0;
    env.sessions.end = (why) => { during++; nobodyIn(); end(why); };
    const stopped = env.client.stop('off');
    env.sessions.end = end;
    assert.equal(during, 1);
    nobodyIn();
    await stopped;
    nobodyIn();
    assert.equal(env.client.status(), 'off');
  });
}

test('a ticket that arrives after stop() has begun connects nobody', async (t) => {
  const relay = await startRelay(t);
  const box = holdableSocket();
  let slow = 'desktop';
  let release = null;
  let answered = 0;
  const env = createDesktopEnv(t, relay, {
    clientDeps: { connectSocket: box.connectSocket },
    fetch: async (url, init) => {
      const wanted = String(url).endsWith('/v1/tickets') && JSON.parse(init.body).role === slow;
      if (wanted) await new Promise((resolve) => { release = resolve; });
      const res = await fetch(url, init);
      if (wanted) answered++;
      return res;
    }
  });
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });

  // The desktop's own ticket.
  const starting = env.client.start();
  await until('the desktop asks for its ticket', () => release);
  await env.client.stop('sleep');
  release();
  await starting;
  assert.equal(answered, 1);
  assert.equal(box.sockets, 0);
  assert.equal(env.client.status(), 'off');

  // The ticket of a phone the person just let in.
  slow = 'phone';
  release = null;
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');
  const inv = await env.client.createInvitation('en');
  const phone = createPhoneHarness(t, relay.relayOrigin);
  await phone.connection.start({ invitation: captureAndStripInvitation(inv.url, () => {}, { allowInsecureLocalhost: true }).invitation });
  phone.connection.confirmConnect();
  const waiting = await until('waiting candidate', () => env.store.waiting());
  env.store.confirm(waiting.request, 'Late Phone');
  await until('the phone\'s ticket is asked for', () => release);
  await env.client.stop('off');
  const { sent } = box;
  release();
  await until('the ticket arrives', () => answered === 2);
  await wait(50);
  assert.equal(box.sent, sent);
  assert.equal(box.sockets, 1);
  assert.equal(env.sessions.list().length, 0);
  assert.equal((await phone.storage.load()), null, 'the phone has nothing to come back with');
});

test('a message of 64 KB + 1 that is fine but for its size drops the channel before dispatch', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay);
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');

  // Connect a custom Noise KK phone socket to send an oversized (64 KB + 1) encrypted JSON payload
  await noise.readyNoise();
  const phoneKeys = noise.generateStaticKeyPair();
  const { phone, device } = await pairPhoneEndToEnd(t, relay, env, 'Bounds Phone');
  // Close PhoneConnection socket and connect raw KK socket using saved keys from storage
  const saved = (await phone.storage.load()).pairing;
  phone.connection.stop();
  await until('session closed', () => env.sessions.list().length === 0);

  const mintRes = await fetch(`${relay.relayOrigin}/v1/tickets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${saved.renewalToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId: saved.routeId, role: 'phone', channelId: saved.channelId })
  });
  const { ticket } = await mintRes.json();
  const hs = noise.createSessionHandshake({
    role: 'phone',
    protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
    routeId: saved.routeId,
    channelId: saved.channelId,
    localStatic: {
      publicKey: relayProto.decodeBase64UrlExact(saved.devicePublicKey, 32),
      secretKey: relayProto.decodeBase64UrlExact(saved.deviceSecretKey, 32)
    },
    remoteStaticPublicKey: relayProto.decodeBase64UrlExact(saved.desktopPublicKey, 32)
  });

  const ws = new WebSocket(`${relay.relayOrigin.replace(/^http/, 'ws')}/v1/ws/phone?route=${encodeURIComponent(saved.routeId)}`, [
    relayProto.RELAY_SUBPROTOCOL,
    `ticket.${ticket}`
  ], { headers: { Origin: PWA_ORIGIN } });
  t.after(() => ws.terminate());

  const heard = [];
  env.sessions.onMessage((_, m) => heard.push(m));
  let session = null;
  let open = null;
  let welcomed = false;
  const closedP = new Promise((resolve) => ws.on('close', (code) => resolve(code)));
  ws.on('open', () => {
    ws.send(hs.writeMessage(textEncoder.encode(JSON.stringify({
      type: 'hello',
      protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
      minProtocolVersion: relayProto.RELAY_MIN_PROTOCOL_VERSION,
      innerProtocol: PHONE_PROTOCOL,
      minInnerProtocol: MIN_PHONE_PROTOCOL
    }))), { binary: true });
  });
  ws.on('message', (data, isBinary) => {
    if (!isBinary) return;
    const bytes = new Uint8Array(data);
    if (!session) {
      hs.readMessage(bytes);
      session = hs.split();
      open = opener(session);
      return;
    }
    const msg = open(bytes);
    if (!msg) return;
    if (msg.t === 'hello') {
      const signed = loadTs('src/shared/phone/protocol.ts').signedText({
        office: msg.office, run: msg.run, nonce: msg.nonce, device: saved.deviceId, origin: PWA_ORIGIN
      });
      const proof = noise.computeHandshakeProof(session.handshakeHash, signed);
      for (const frame of sealed(session, {
        t: 'auth', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, device: saved.deviceId, sig: relayProto.encodeBase64Url(proof)
      })) ws.send(frame, { binary: true });
    } else if (msg.t === 'welcome') {
      welcomed = true;
      // Valid JSON, filled up with spaces, in two parts: only its size is wrong
      const huge = JSON.stringify({ t: 'opened', alert: 'alert-0001' }).padEnd(PHONE_LIMITS.fromPhoneBytes + 1);
      for (const frame of sealed(session, huge)) ws.send(frame, { binary: true });
    }
  });

  await until('raw KK welcomed', () => welcomed);
  await until('desktop dropped oversized session', () => env.sessions.list().length === 0);
  await closedP;
  assert.deepEqual(heard, []);
  void phoneKeys;
  void device;
});

test('inner deviceId spoofing across valid KK channels is rejected by sessions.ts', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay);
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');

  const phoneA = await pairPhoneEndToEnd(t, relay, env, 'Phone A');
  const phoneB = await pairPhoneEndToEnd(t, relay, env, 'Phone B');
  const savedA = (await phoneA.phone.storage.load()).pairing;
  const savedB = (await phoneB.phone.storage.load()).pairing;
  phoneA.phone.connection.stop();
  await until('Phone A stopped', () => env.sessions.list().length === 1);

  const mintRes = await fetch(`${relay.relayOrigin}/v1/tickets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${savedA.renewalToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId: savedA.routeId, role: 'phone', channelId: savedA.channelId })
  });
  const { ticket } = await mintRes.json();
  const hs = noise.createSessionHandshake({
    role: 'phone',
    protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
    routeId: savedA.routeId,
    channelId: savedA.channelId,
    localStatic: {
      publicKey: relayProto.decodeBase64UrlExact(savedA.devicePublicKey, 32),
      secretKey: relayProto.decodeBase64UrlExact(savedA.deviceSecretKey, 32)
    },
    remoteStaticPublicKey: relayProto.decodeBase64UrlExact(savedA.desktopPublicKey, 32)
  });

  const ws = new WebSocket(`${relay.relayOrigin.replace(/^http/, 'ws')}/v1/ws/phone?route=${encodeURIComponent(savedA.routeId)}`, [
    relayProto.RELAY_SUBPROTOCOL,
    `ticket.${ticket}`
  ], { headers: { Origin: PWA_ORIGIN } });
  t.after(() => ws.terminate());

  let session = null;
  let open = null;
  let refusedAuth = false;
  const closedP = new Promise((resolve) => ws.on('close', resolve));
  ws.on('open', () => {
    ws.send(hs.writeMessage(textEncoder.encode(JSON.stringify({
      type: 'hello', protocolVersion: 1, minProtocolVersion: 1, innerProtocol: PHONE_PROTOCOL, minInnerProtocol: MIN_PHONE_PROTOCOL
    }))), { binary: true });
  });
  ws.on('message', (data, isBinary) => {
    if (!isBinary) return;
    const bytes = new Uint8Array(data);
    if (!session) {
      hs.readMessage(bytes);
      session = hs.split();
      open = opener(session);
      return;
    }
    const msg = open(bytes);
    if (!msg) return;
    if (msg.t === 'hello') {
      // Spoof Phone B's deviceId on Phone A's Noise KK channel
      const signed = loadTs('src/shared/phone/protocol.ts').signedText({
        office: msg.office, run: msg.run, nonce: msg.nonce, device: savedB.deviceId, origin: PWA_ORIGIN
      });
      const proof = noise.computeHandshakeProof(session.handshakeHash, signed);
      for (const frame of sealed(session, {
        t: 'auth', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, device: savedB.deviceId, sig: relayProto.encodeBase64Url(proof)
      })) ws.send(frame, { binary: true });
    } else if (msg.t === 'no' && msg.why === 'auth') {
      refusedAuth = true;
    }
  });

  await closedP;
  assert.equal(refusedAuth, true);
  // Only Phone B remains in sessions; Phone A was not admitted as Phone B
  assert.deepEqual(env.sessions.list().map((s) => s.device), [savedB.deviceId]);
});

test('relay mode rejects inner auth missing or downgraded protocol version with bye version', async (t) => {
  const relay = await startRelay(t);
  const env = createDesktopEnv(t, relay);
  await env.client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('connected', () => env.client.status() === 'connected');

  const { phone } = await pairPhoneEndToEnd(t, relay, env, 'Ver Phone');
  const saved = (await phone.storage.load()).pairing;
  phone.connection.stop();
  await until('session closed', () => env.sessions.list().length === 0);

  await noise.readyNoise();
  for (const badAuth of [
    (device, sig) => ({ t: 'auth', device, sig }), // missing v in relay mode
    (device, sig) => ({ t: 'auth', v: MIN_PHONE_PROTOCOL - 1, device, sig }) // downgraded v
  ]) {
    const mintRes = await fetch(`${relay.relayOrigin}/v1/tickets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${saved.renewalToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeId: saved.routeId, role: 'phone', channelId: saved.channelId })
    });
    const { ticket } = await mintRes.json();
    const hs = noise.createSessionHandshake({
      role: 'phone',
      protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
      routeId: saved.routeId,
      channelId: saved.channelId,
      localStatic: {
        publicKey: relayProto.decodeBase64UrlExact(saved.devicePublicKey, 32),
        secretKey: relayProto.decodeBase64UrlExact(saved.deviceSecretKey, 32)
      },
      remoteStaticPublicKey: relayProto.decodeBase64UrlExact(saved.desktopPublicKey, 32)
    });
    const ws = new WebSocket(`${relay.relayOrigin.replace(/^http/, 'ws')}/v1/ws/phone?route=${encodeURIComponent(saved.routeId)}`, [
      relayProto.RELAY_SUBPROTOCOL,
      `ticket.${ticket}`
    ], { headers: { Origin: PWA_ORIGIN } });
    t.after(() => ws.terminate());

    let session = null;
    let open = null;
    let gotByeVersion = false;
    const closedP = new Promise((resolve) => ws.on('close', resolve));
    ws.on('open', () => {
      ws.send(hs.writeMessage(textEncoder.encode(JSON.stringify({
        type: 'hello', protocolVersion: 1, minProtocolVersion: 1, innerProtocol: PHONE_PROTOCOL, minInnerProtocol: MIN_PHONE_PROTOCOL
      }))), { binary: true });
    });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const bytes = new Uint8Array(data);
      if (!session) {
        hs.readMessage(bytes);
        session = hs.split();
        open = opener(session);
        return;
      }
      const msg = open(bytes);
      if (!msg) return;
      if (msg.t === 'hello') {
        const signed = loadTs('src/shared/phone/protocol.ts').signedText({
          office: msg.office, run: msg.run, nonce: msg.nonce, device: saved.deviceId, origin: PWA_ORIGIN
        });
        const proof = noise.computeHandshakeProof(session.handshakeHash, signed);
        for (const frame of sealed(session, badAuth(saved.deviceId, relayProto.encodeBase64Url(proof)))) ws.send(frame, { binary: true });
      } else if (msg.t === 'bye' && msg.why === 'version') {
        gotByeVersion = true;
      }
    });
    await closedP;
    assert.equal(gotByeVersion, true);
    assert.equal(env.sessions.list().length, 0);
  }
});

test('Stage 4 Exit: malicious relay replaying an encrypted instruction frame is rejected by Noise + command gate', async (t) => {
  const realRelay = await startRelay(t);
  const proxy = await startMaliciousRelayProxy(t, realRelay);
  const env = createDesktopEnv(t, proxy);
  const { createCommandGate } = loadTs('src/main/phone/commands.ts');

  const told = [];
  const gateDir = fs.mkdtempSync(path.join(os.tmpdir(), 's4-gate-'));
  t.after(() => fs.rmSync(gateDir, { recursive: true, force: true }));
  const gate = createCommandGate({
    file: path.join(gateDir, 'commands.jsonl'),
    now: () => env.clock.now(),
    officeId: () => 'office-secret-1',
    phone: (id) => env.store.get(id),
    send: (device, m) => env.sessions.list().find((s) => s.device === device)?.send(m),
    office: {
      registry: () => ({ agents: { god: { id: 'god', name: 'Bear', provider: 'claude', cwd: gateDir, isGod: true } }, godId: 'god' }),
      terminal: () => undefined,
      cards: () => [],
      jobs: () => [],
      enabled: () => true,
      tellBear: (text) => { told.push(text); return { id: `mail-${told.length}` }; },
      reply() {},
      answer: () => ({ ok: false, error: 'gone' }),
      control: { steer() {}, haltWhile() {}, shouldHalt: () => false, pause() {}, resume() {}, snapshot: () => ({ paused: false, halted: false, pendingSteers: 0 }), onChange: () => () => {}, onDropped: () => () => {} },
      onLanded: () => () => {},
      goOn: async () => ({ ok: true, problems: [] }),
      canStop: () => false
    }
  });
  t.after(() => gate.close());
  env.sessions.onMessage((s, m) => {
    if (m.t === 'command') void gate.take(s, m);
  });

  await env.client.register({ relayOrigin: proxy.relayOrigin, pwaOrigin: PWA_ORIGIN });
  await env.client.start();
  await until('desktop connected through malicious proxy', () => env.client.status() === 'connected');

  const { phone, device } = await pairPhoneEndToEnd(t, proxy, env, 'Stage 4 Victim');
  env.store.permit(device.id, ['command']);
  await until('phone received command grant', () => phone.view().can.includes('command'));

  // Capture encrypted instruction frame on wire and send once
  proxy.setMode('capture-next');
  assert.equal(phone.connection.send({
    t: 'command',
    id: 'replay-cmd-1',
    expires: env.clock.now() + 25_000,
    do: { a: 'tell-bear', text: 'Once only' }
  }), true);
  await until('instruction executed once', () => told.length === 1);

  // Malicious relay replays the captured encrypted instruction frame
  proxy.replayCapturedToDesktop();
  await until('replayed frame rejected and channel dropped', () => env.sessions.list().length === 0);
  assert.deepEqual(told, ['Once only']);
});
