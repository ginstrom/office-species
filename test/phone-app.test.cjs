'use strict';
// The phone app's relay connection (src/shared/phoneClient/connection.ts) against the local stand-in relay
// (relay/local/standin.mjs) and a Noise-speaking desktop peer, plus QR scanner, routes, and model tests.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const WebSocket = require('ws');
const QRCode = require('qrcode');
const loadTs = require('./load-ts.cjs');
const { pairingKeys, softwareKeys } = require('./phone-keys.cjs');
/** The secure chip of every phone here: keys go by pairing, so they never meet. */
const HARDWARE = softwareKeys();
const { scan } = require('./phone-pairing.cjs');
const { opener, pairingHandshake, sealed, sessionHandshake } = require('./phone-parts.cjs');

const {
  PhoneConnection,
  computeJitteredBackoffMs
} = loadTs('src/shared/phoneClient/connection.ts');
const { PhoneCommands } = loadTs('src/shared/phoneClient/commands.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { PHONE_PROTOCOL, readFromPhone } = loadTs('src/shared/phone/protocol.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const relayProto = loadTs('src/shared/phone/relayProtocol.ts');

async function startRelay(t, opts) {
  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const relay = await startStandinRelay(opts);
  t.after(() => relay.close());
  return relay;
}

const textEncoder = new TextEncoder();

const PWA_ORIGIN = 'https://phone-staging.officespecies.com';

async function until(what, check, ms = 10_000) {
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
    setTimeout: (cb, ms) => { timers.set(++next, { cb, at: now + ms, ms }); return next; },
    clearTimeout: (id) => { timers.delete(id); },
    waits: () => [...timers.values()].map((x) => x.ms),
    sleep(ms) { now += ms; },
    advance(ms) {
      now += ms;
      for (const [id, x] of [...timers]) if (x.at <= now && timers.delete(id)) x.cb();
    }
  };
}

function memoryStorage() {
  let pairing = null;
  let view = null;
  let open = null;
  let prefs = {};
  return {
    refuse: false,
    refuseForget: false,
    peek: () => ({ pairing: pairing && structuredClone(pairing), view: view && structuredClone(view), open: open && structuredClone(open) }),
    async load() {
      if (this.refuse) throw new Error('refused');
      if (!pairing) return null;
      return {
        pairing: structuredClone(pairing),
        ...(view ? { view: structuredClone(view) } : {}),
        ...(open ? { open: structuredClone(open) } : {})
      };
    },
    async save(next) {
      if (this.refuse) throw new Error('refused');
      pairing = structuredClone(next);
      view = null;
      open = null;
    },
    async keep(pairingId, nextView) {
      if (this.refuse) throw new Error('refused');
      if (pairing?.pairingId === pairingId) {
        const sanitized = {
          ...nextView,
          snapshot: { ...nextView.snapshot, approvals: nextView.snapshot.approvals.map(({ action: _, ...rest }) => rest) }
        };
        view = structuredClone(sanitized);
      }
    },
    async spendTicket(pairingId) {
      if (this.refuse) throw new Error('refused');
      if (pairing?.pairingId !== pairingId) return;
      delete pairing.channelTicket;
      delete pairing.channelTicketExpiresAt;
    },
    async keepOpen(pairingId, nextOpen) {
      if (this.refuse) throw new Error('refused');
      if (pairing?.pairingId === pairingId) open = structuredClone(nextOpen);
    },
    async forget(pairingId) {
      if (this.refuseForget) throw new Error('refused');
      if (pairingId !== undefined && pairing && pairing.pairingId !== pairingId) return false;
      pairing = null;
      view = null;
      open = null;
      return true;
    },
    async loadPrefs() { return structuredClone(prefs); },
    async savePrefs(patch) { prefs = { ...prefs, ...patch }; }
  };
}

const sampleSnapshot = (lang = 'en', overrides = {}) => ({
  office: { name: 'Relay Office', lang },
  people: 1,
  needs: [],
  questions: [],
  approvals: [],
  jobs: [{ id: 'job-1', title: 'Tidy docs', state: 'open', stage: 'working', openedAt: '2026-12-31T00:00:00Z', pieces: [], events: [] }],
  agents: [{ id: 'bear', name: 'Bear', character: 'bear', title: 'Boss', engine: 'claude', state: 'working', bear: true, start: 's0' }],
  controls: [],
  features: { claude: null, codex: null },
  ...overrides
});

/** Minimal Noise + inner-protocol desktop peer connected to the local stand-in relay. */
async function startDesktopPeer(t, relay, { lang = 'en', name = 'Relay Office', autoConfirm = true, maxPhones = PHONE_LIMITS.phones } = {}) {
  await noise.readyNoise();
  const keys = noise.generateStaticKeyPair();
  const regRes = await fetch(`${relay.relayOrigin}/v1/register`, { method: 'POST' });
  assert.equal(regRes.status, 201);
  const { routeId, desktopToken } = await regRes.json();

  const peer = {
    routeId,
    desktopToken,
    desktopKeys: keys,
    lang,
    name,
    run: 'run-1',
    n: 0,
    snapshot: sampleSnapshot(lang, { office: { name, lang } }),
    autoConfirm,
    declineNext: false,
    can: [],
    /** Given to the phone as its device ID, instead of a new one. */
    deviceId: null,
    rejectVersion: false,
    helloVersion: PHONE_PROTOCOL,
    dropBeforeWelcome: false,
    /** Gone without closing its socket: it takes nothing in and says nothing. */
    vanished: false,
    /** Hears the phone, and its answers get lost. */
    unheard: false,
    tamperExpected: false,
    tampered: 0,
    ws: null,
    pairingSecret: null,
    pairHs: null,
    pairSession: null,
    pendingConfirm: null,
    connections: new Map(), // channelId -> its current connection number
    devices: new Map(), // channelId -> { deviceId, publicKey, name }
    handshakes: new Map(),
    sessions: new Map(),
    openers: new Map(), // channelId -> what puts its session's messages together
    receivedFromPhone: [],
    lastPairCode: null,
    async mintTicket(role, channelId) {
      const res = await fetch(`${relay.relayOrigin}/v1/tickets`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${peer.desktopToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ routeId: peer.routeId, role, ...(channelId ? { channelId } : {}) })
      });
      return { status: res.status, body: await res.json() };
    },
    async createInvitation(inviteLang = peer.lang) {
      const { status, body } = await peer.mintTicket('pair');
      assert.equal(status, 200);
      peer.pairingSecret = noise.generatePairingSecret();
      const url = relayProto.writeInvitation({
        tag: 'd',
        routeId: peer.routeId,
        pairingTicket: body.ticket,
        desktopPublicKey: relayProto.encodeBase64Url(peer.desktopKeys.publicKey),
        pairingSecret: peer.pairingSecret,
        lang: inviteLang
      });
      return { url, parsed: scan(url) };
    },
    async connect() {
      if (peer.ws && peer.ws.readyState === WebSocket.OPEN) return;
      const { status, body } = await peer.mintTicket('desktop');
      assert.equal(status, 200);
      const wsUrl = `${relay.relayOrigin.replace(/^http/, 'ws')}/v1/ws/desktop?route=${encodeURIComponent(peer.routeId)}`;
      const ws = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${body.ticket}` } });
      peer.ws = ws;
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      ws.on('message', (raw, isBinary) => {
        if (!isBinary) return;
        const frame = relayProto.decodeRelayFrame(new Uint8Array(raw));
        if (!frame) return;
        void peer.onFrame(frame);
      });
    },
    async disconnect() {
      if (peer.ws) {
        const ws = peer.ws;
        peer.ws = null;
        ws.close(1000, 'desktop offline');
      }
      for (const s of peer.sessions.values()) s.destroy();
      peer.sessions.clear();
      peer.handshakes.clear();
    },
    sendFrame(frame) {
      if (!peer.ws || peer.ws.readyState !== WebSocket.OPEN) return;
      peer.ws.send(relayProto.encodeRelayFrame({ connection: peer.connections.get(frame.channelId), ...frame }));
    },
    sendInner(channelId, msg) {
      const session = peer.sessions.get(channelId);
      if (!session) return;
      for (const payload of sealed(session, msg)) peer.sendFrame({ channelId, kind: 'data', payload });
    },
    sendPairing(pairSession, msg) {
      for (const payload of sealed(pairSession, msg)) peer.sendFrame({ channelId: relayProto.PAIR_CHANNEL_ID, kind: 'data', payload });
    },
    async confirmPending(deviceName = 'Test Phone') {
      // The phone shows the digits as soon as it has sent its keys, which may still be on their way.
      for (let i = 0; i < 200 && !peer.pendingConfirm; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(peer.pendingConfirm, 'no pending pairing candidate');
      const { pairSession, phonePub } = peer.pendingConfirm;
      peer.pendingConfirm = null;
      const minted = await peer.mintTicket('phone');
      assert.equal(minted.status, 200);
      const deviceId = peer.deviceId ?? `dev-${minted.body.channelId}`;
      peer.devices.set(minted.body.channelId, { deviceId, publicKey: new Uint8Array(phonePub), name: deviceName });
      peer.sendPairing(pairSession, {
        type: 'paired',
        channelId: minted.body.channelId,
        phoneTicket: minted.body.ticket,
        expiresAt: minted.body.expiresAt,
        renewalToken: minted.body.renewalToken,
        deviceId,
        deviceName
      });
      pairSession.destroy();
      peer.pairSession = null;
      return { channelId: minted.body.channelId, deviceId };
    },
    async declinePending() {
      assert.ok(peer.pendingConfirm, 'no pending pairing candidate');
      const { pairSession } = peer.pendingConfirm;
      peer.pendingConfirm = null;
      peer.sendPairing(pairSession, { t: 'no', why: 'declined' });
      pairSession.destroy();
      peer.pairSession = null;
    },
    async onFrame(frame) {
      if (peer.vanished) return;
      if (frame.kind === 'open') peer.connections.set(frame.channelId, frame.connection);
      else if (peer.connections.get(frame.channelId) !== frame.connection) return;
      if (frame.channelId === relayProto.PAIR_CHANNEL_ID) {
        if (frame.kind === 'open') {
          peer.pairHs?.destroy();
          peer.pendingConfirm = null;
          peer.keysArrive = null;
          if (!peer.pairingSecret) return peer.sendFrame({ channelId: 'pair', kind: 'close' });
          peer.pairHs = pairingHandshake({
            role: 'desktop',
            routeId: peer.routeId,
            localStatic: peer.desktopKeys,
            pairingSecret: peer.pairingSecret
          });
          return;
        }
        if (frame.kind === 'close' || frame.kind === 'error') {
          peer.pairHs?.destroy();
          peer.pairHs = null;
          return;
        }
        if (frame.kind === 'data' && frame.payload) {
          const hs = peer.pairHs;
          if (peer.keysArrive) {
            peer.keysArrive(frame.payload);
            peer.keysArrive = null;
            return;
          }
          if (!hs || !peer.pairingSecret) return peer.sendFrame({ channelId: 'pair', kind: 'close' });
          peer.pairHs = null;
          hs.readMessage(frame.payload);
          const msg2 = hs.writeMessage();
          peer.sendFrame({ channelId: 'pair', kind: 'data', payload: msg2 });
          const pairSession = hs.split();
          peer.pairSession = pairSession;
          peer.pairingSecret = null;
          peer.lastPairCode = pairSession.verificationCode();
          if (peer.devices.size >= maxPhones) {
            peer.sendPairing(pairSession, { t: 'no', why: 'full' });
            pairSession.destroy();
            return;
          }
          // The phone's keys come first: what it's asked about is only known after them.
          const message = await new Promise((resolve) => { peer.keysArrive = resolve; });
          peer.pairKeys = JSON.parse(Buffer.from(pairSession.decrypt(message).subarray(1)).toString());
          peer.pendingConfirm = { pairSession, phonePub: pairSession.remoteStaticPublicKey };
          if (peer.declineNext) {
            peer.declineNext = false;
            await peer.declinePending();
          } else if (peer.autoConfirm) {
            await peer.confirmPending();
          }
        }
        return;
      }

      const chId = frame.channelId;
      const dev = peer.devices.get(chId);
      if (!dev) return peer.sendFrame({ channelId: chId, kind: 'close' });

      if (frame.kind === 'open') {
        peer.sessions.get(chId)?.destroy();
        peer.sessions.delete(chId);
        peer.handshakes.set(chId, sessionHandshake({
          role: 'desktop',
          routeId: peer.routeId,
          channelId: chId,
          localStatic: peer.desktopKeys,
          remoteStaticPublicKey: dev.publicKey
        }));
        return;
      }
      if (frame.kind === 'close' || frame.kind === 'error') {
        peer.handshakes.get(chId)?.destroy();
        peer.handshakes.delete(chId);
        peer.sessions.get(chId)?.destroy();
        peer.sessions.delete(chId);
        return;
      }
      if (frame.kind === 'data' && frame.payload) {
        let session = peer.sessions.get(chId);
        if (!session) {
          const hs = peer.handshakes.get(chId);
          if (!hs) return;
          peer.handshakes.delete(chId);
          hs.readMessage(frame.payload);
          const msg2 = hs.writeMessage();
          peer.sendFrame({ channelId: chId, kind: 'data', payload: msg2 });
          session = hs.split();
          peer.sessions.set(chId, session);
          peer.openers.set(chId, opener(session, PHONE_LIMITS.fromPhoneBytes));
          if (peer.dropBeforeWelcome) {
            peer.dropBeforeWelcome = false;
            peer.sendFrame({ channelId: chId, kind: 'close' });
            return;
          }
          peer.sendInner(chId, {
            t: 'hello',
            v: peer.helloVersion,
            minV: peer.helloVersion,
            office: peer.name,
            run: peer.run,
            nonce: 'A'.repeat(43),
            lang: peer.lang
          });
          return;
        }
        let raw;
        try {
          raw = peer.openers.get(chId)(frame.payload);
        } catch (e) {
          if (!peer.tamperExpected) throw e;
          // As the real desktop does (relayClient.ts, handlePhoneData).
          peer.tampered++;
          session.destroy();
          peer.sessions.delete(chId);
          peer.sendFrame({ channelId: chId, kind: 'close' });
          return;
        }
        if (!raw) return;
        const m = readFromPhone(raw);
        if (!m) return;
        peer.receivedFromPhone.push(m);
        // As the real desktop does for any alert ID (takeAlertMessage in alerts.ts).
        if (m.t === 'opened' && !peer.unheard) peer.sendInner(chId, { t: 'open', alert: m.alert });
        if (m.t === 'auth') {
          peer.sendInner(chId, {
            t: 'welcome',
            v: peer.helloVersion,
            time: Date.now(),
            can: peer.can,
            n: peer.n,
            snapshot: peer.snapshot,
            alerts: { key: 'push-key', kinds: [], stopped: false, n: 0 }
          });
        }
      }
    }
  };

  await peer.connect();
  t.after(async () => { await peer.disconnect(); });
  return peer;
}

function createPhoneHarness(t, relay, { clock = fakeClock(), storage = memoryStorage(), origin = PWA_ORIGIN, defaultLang = 'en', random = () => 0.5, isOnline = () => true } = {}) {
  const sockets = [];
  const fetchCalls = [];
  const trackedFetch = async (url, init = {}) => {
    fetchCalls.push({ url, method: init.method ?? 'GET' });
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
    keys: HARDWARE,
    socket,
    fetch: trackedFetch,
    clock,
    storage,
    origin,
    relayOrigin: relay.relayOrigin,
    kind: 'other',
    defaultLang,
    random,
    isOnline
  });

  t.after(() => {
    connection.stop();
    for (const ws of sockets) ws.terminate();
  });

  return { connection, clock, storage, sockets, fetchCalls, view: () => connection.view() };
}

const linked = (p, link) => until(`link ${link}, at ${p.view().link}`, () => p.view().link === link);

// ── QR invitation rules ─────────────────────────────────

test('a scanned QR code makes zero network requests until Connect is tapped', async (t) => {
const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay, { lang: 'ja' });
  const { parsed } = await peer.createInvitation('ja');

  const p = createPhoneHarness(t, relay, { defaultLang: 'en' });
  await p.connection.start({ invitation: parsed });
  assert.equal(p.view().ready, true);
  assert.equal(p.view().lang, 'ja', 'language comes from the QR code without askLanguage probe');
  assert.equal(p.view().pairing?.step, 'confirm-connect');
  assert.equal(p.sockets.length, 0, 'zero WebSocket connections before tapping Connect');
  assert.equal(p.fetchCalls.length, 0, 'zero HTTP requests before tapping Connect');
});

test('unpaired phone without QR makes zero network requests and uses navigator default language', async (t) => {
const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const p = createPhoneHarness(t, relay, { defaultLang: 'ja' });
  await p.connection.start();
  assert.equal(p.view().device, null);
  assert.equal(p.view().link, 'idle');
  assert.equal(p.view().lang, 'ja');
  assert.equal(p.sockets.length, 0);
  assert.equal(p.fetchCalls.length, 0);
});

// ── Noise IKpsk1 Pairing, Verification Code, KK Session & SavedView ──────────

test('tapping Connect pairs via Noise IKpsk1, shows verification code, switches to Noise KK, and stores v3 record + sanitized SavedView', async (t) => {
const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay, { lang: 'en', autoConfirm: false });
  const { parsed } = await peer.createInvitation('en');

  const p = createPhoneHarness(t, relay);
  await p.connection.start({ invitation: parsed });
  assert.equal(p.view().pairing?.step, 'confirm-connect');

  p.connection.confirmConnect();
  const check = await until('verification code', () => p.view().pairing?.step === 'check' && p.view().pairing.check);
  assert.match(check, /^\d{6}$/);
  assert.equal(check, peer.lastPairCode);

  await peer.confirmPending('Pixel 9');
  await linked(p, 'connected');
  assert.equal(p.view().pairing, null);
  assert.equal(p.view().name, 'Pixel 9');
  assert.ok(p.view().snapshot.jobs.length > 0);
  assert.deepEqual(p.view().can, [], 'read-only in Stage 2');

  const peek = p.storage.peek();
  assert.equal(peek.pairing.schemaVersion, 3);
  assert.equal(peek.pairing.routeId, peer.routeId);
  assert.ok(peek.pairing.deviceSecretKey);
  assert.ok(peek.pairing.renewalToken);
  await until('SavedView persisted', () => p.storage.peek().view);
  assert.equal(p.storage.peek().view.snapshot.office.name, 'Relay Office');
  // Initial front transition sent once upon welcome.
  await until('front sent', () => peer.receivedFromPhone.some((m) => m.t === 'front' && m.visible === true));
});

test('already-paired phone scanning a new QR prompts before replacing stored desktop credentials', async (t) => {
  const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peerA = await startDesktopPeer(t, relay, { name: 'Office A', lang: 'en' });
  const peerB = await startDesktopPeer(t, relay, { name: 'Office B', lang: 'ja' });

  const p = createPhoneHarness(t, relay);
  await p.connection.start({ invitation: (await peerA.createInvitation('en')).parsed });
  p.connection.confirmConnect();
  await linked(p, 'connected');
  const deviceA = p.view().device;

  const inviteB = (await peerB.createInvitation('ja')).parsed;
  const socketsBefore = p.sockets.length;
  p.connection.stageInvitation(inviteB);
  assert.equal(p.view().pairing?.step, 'confirm-replace');
  assert.equal(p.sockets.length, socketsBefore, 'no connection opened to Office B before confirmation');

  // Canceling goes back to Office A cleanly.
  p.connection.cancelPairing();
  assert.equal(p.view().pairing, null);
  await linked(p, 'connected');
  assert.equal(p.view().device, deviceA);

  // Confirming replaces Office A with Office B.
  p.connection.stageInvitation((await peerB.createInvitation('ja')).parsed);
  assert.equal(p.view().pairing?.step, 'confirm-replace');
  p.connection.confirmConnect();
  await until('connected to Office B', () => p.view().link === 'connected' && p.view().snapshot?.office.name === 'Office B');
  assert.notEqual(p.view().device, deviceA);
  assert.equal(p.view().lang, 'ja');
});

test('a command still being saved when another computer is paired goes to neither, also if that one reuses the device ID', async (t) => {
  const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peerA = await startDesktopPeer(t, relay, { name: 'Office A' });
  const peerB = await startDesktopPeer(t, relay, { name: 'Office B' });
  peerA.can = peerB.can = ['command'];
  const p = createPhoneHarness(t, relay);
  assert.equal(p.connection.pairing(), null);
  await p.connection.start({ invitation: (await peerA.createInvitation()).parsed });
  p.connection.confirmConnect();
  await linked(p, 'connected');
  const first = p.connection.pairing();
  assert.deepEqual(first, { deviceId: p.view().device, devicePublicKey: p.storage.peek().pairing.devicePublicKey });
  peerB.deviceId = first.deviceId;

  const commands = new PhoneCommands({ connection: p.connection, now: p.clock.now, newId: () => 'phone-command-1' });
  const keepOpen = p.storage.keepOpen.bind(p.storage);
  let save;
  const stalled = new Promise((resolve) => { save = resolve; });
  let writes = 0;
  p.storage.keepOpen = async (...args) => { if (++writes === 1) await stalled; await keepOpen(...args); };
  assert.equal(commands.send({ a: 'tell-bear', text: 'For office A' }), true);

  p.connection.stageInvitation((await peerB.createInvitation()).parsed);
  p.connection.confirmConnect();
  await until('connected to Office B', () => p.view().link === 'connected' && p.view().snapshot?.office.name === 'Office B');
  assert.equal(p.connection.pairing().deviceId, first.deviceId);
  assert.notEqual(p.connection.pairing().devicePublicKey, first.devicePublicKey);
  save();
  await until('nothing kept for Office B', () => writes > 1 && p.storage.peek().open?.length === 0);
  // Whatever was sent before this has arrived by the time this has.
  p.connection.openAlert('after-it');
  await until('Office B heard the phone', () => peerB.receivedFromPhone.some((m) => m.t === 'opened' && m.alert === 'after-it'));
  for (const peer of [peerA, peerB]) assert.deepEqual(peer.receivedFromPhone.filter((m) => m.t === 'command' || m.t === 'ask'), []);
  assert.deepEqual(commands.list(), []);
});

test('pairing failure cases: invalid QR, expired/used ticket, storage refused, declined, and full', async (t) => {
  const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay, { autoConfirm: false });

  // Invalid QR
  const p = createPhoneHarness(t, relay);
  await p.connection.start();
  p.connection.stageInvitation(null, 'broken');
  assert.equal(p.view().pairing?.step, 'failed');
  assert.equal(p.view().pairing.why, 'invalid-qr');
  assert.equal(p.sockets.length, 0);

  // Storage refused does not consume invitation
  const badStorage = memoryStorage();
  badStorage.refuse = true;
  const pStorage = createPhoneHarness(t, relay, { storage: badStorage });
  const inv = (await peer.createInvitation()).parsed;
  await pStorage.connection.start({ invitation: inv });
  pStorage.connection.confirmConnect();
  assert.equal(pStorage.view().pairing?.why, 'storage');
  assert.equal(pStorage.sockets.length, 0);

  // Desktop declines
  peer.declineNext = true;
  p.connection.stageInvitation(inv);
  p.connection.confirmConnect();
  await until('declined', () => p.view().pairing?.step === 'failed' && p.view().pairing.why === 'declined');

  // Expired / wrong ticket
  const badInv = { ...inv, pairingTicket: 'tampered.ticket12345678' };
  p.connection.stageInvitation(badInv);
  p.connection.confirmConnect();
  await until('code failed', () => p.view().pairing?.step === 'failed' && p.view().pairing.why === 'code');
  assert.deepEqual(p.clock.waits(), []);

  // Full (max phones reached)
  const peerFull = await startDesktopPeer(t, relay, { maxPhones: 0 });
  p.connection.stageInvitation((await peerFull.createInvitation()).parsed);
  p.connection.confirmConnect();
  await until('full', () => p.view().pairing?.step === 'failed' && p.view().pairing.why === 'full');
});

/** A phone that shows the digits, while nobody has confirmed them on the desktop yet. */
async function comparing(t) {
  const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay, { autoConfirm: false });
  const p = createPhoneHarness(t, relay);
  await p.connection.start({ invitation: (await peer.createInvitation()).parsed });
  p.connection.confirmConnect();
  await showsDigits(p);
  return { relay, peer, p };
}
const showsDigits = (p) => until('the digits', () => p.view().pairing?.step === 'check');
const failedBy = (p, why) => until(`failed by ${why}`, () => p.view().pairing?.step === 'failed' && p.view().pairing.why === why);

test('somebody may take almost the whole 2 minutes to compare the digits and type a name', async (t) => {
  const { peer, p } = await comparing(t);
  p.clock.advance(15_000);
  assert.equal(p.view().pairing?.step, 'check', 'the handshake is over, and so is its limit');
  p.clock.advance(PHONE_LIMITS.codeMs - 15_000);
  assert.equal(p.view().pairing?.step, 'check', 'the desktop, whose limit it is, ends it first');
  await peer.confirmPending('Slow phone');
  await linked(p, 'connected');
  assert.equal(p.view().name, 'Slow phone');
});

test('digits nobody confirms before the invitation ends ask for a new code', async (t) => {
  const { p } = await comparing(t);
  p.clock.advance(PHONE_LIMITS.codeMs + 10_000);
  assert.deepEqual(p.view().pairing, { step: 'failed', why: 'code' });
  assert.deepEqual(p.clock.waits(), []);
  await until('the socket closed', () => p.sockets[0].readyState === WebSocket.CLOSED);
});

test('a handshake the desktop never answers is still lost after 15 s', async (t) => {
  const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay);
  const { parsed } = await peer.createInvitation();
  peer.vanished = true;
  const p = createPhoneHarness(t, relay);
  await p.connection.start({ invitation: parsed });
  p.connection.confirmConnect();
  await until('the socket opened', () => p.sockets[0]?.readyState === WebSocket.OPEN);
  p.clock.advance(14_999);
  assert.equal(p.view().pairing?.step, 'connecting');
  p.clock.advance(1);
  assert.deepEqual(p.view().pairing, { step: 'failed', why: 'lost' });
});

test('cancelling and a lost socket end the wait for the digits to be confirmed', async (t) => {
  const { peer, p } = await comparing(t);
  p.connection.cancelPairing();
  assert.deepEqual(p.clock.waits(), []);
  p.clock.advance(PHONE_LIMITS.codeMs * 2);
  assert.equal(p.view().pairing, null);

  p.connection.stageInvitation((await peer.createInvitation()).parsed);
  p.connection.confirmConnect();
  await showsDigits(p);
  p.sockets.at(-1).terminate();
  await failedBy(p, 'lost');
  assert.deepEqual(p.clock.waits(), []);
});

test('another invitation ends the pairing before it, whose limit does not touch the new one', async (t) => {
  const { peer, p } = await comparing(t);
  p.clock.advance(100_000);
  p.connection.stageInvitation((await peer.createInvitation()).parsed);
  assert.deepEqual(p.clock.waits(), [], 'the first pairing is over once the second is asked about');
  p.clock.advance(60_000);
  assert.equal(p.view().pairing?.step, 'confirm-connect');
  p.connection.confirmConnect();
  await showsDigits(p);
  p.clock.advance(100_000);
  assert.equal(p.view().pairing?.step, 'check', 'it has the whole time to itself');
  await peer.confirmPending('Second try');
  await linked(p, 'connected');
});

// ── Hibernation-safe visibility-only `front`, backoff & error states ─────────

test('front is never sent on a timer and idle connection stays connected without 30s drops', async (t) => {
const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay);
  const p = createPhoneHarness(t, relay);
  await p.connection.start({ invitation: (await peer.createInvitation()).parsed });
  p.connection.confirmConnect();
  await linked(p, 'connected');
  await until('initial front', () => peer.receivedFromPhone.filter((m) => m.t === 'front').length === 1);

  // Advance 90s idle: zero extra front frames and connection stays open.
  p.clock.advance(90_000);
  await wait(50);
  assert.equal(p.view().link, 'connected');
  assert.equal(peer.receivedFromPhone.filter((m) => m.t === 'front').length, 1);

  // Visibility transition false -> sends once; duplicate false sends nothing.
  p.connection.front(false);
  p.connection.front(false);
  await until('front false', () => peer.receivedFromPhone.some((m) => m.t === 'front' && m.visible === false));
  assert.equal(peer.receivedFromPhone.filter((m) => m.t === 'front').length, 2);

  // Visibility transition true -> reconnects for a fresh snapshot and sends front true.
  const socketsBefore = p.sockets.length;
  p.connection.front(true);
  await until('reconnected', () => p.sockets.length === socketsBefore + 1 && p.view().link === 'connected');
  await until('front true again', () => peer.receivedFromPhone.filter((m) => m.t === 'front' && m.visible === true).length === 2);
});

// ── A desktop that vanishes without closing ──────────────────────────────────

/** A connected phone with something to decide, and what it has sent since `front`. */
async function watching(t, options) {
  const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay);
  const p = createPhoneHarness(t, relay, options);
  await p.connection.start({ invitation: (await peer.createInvitation()).parsed });
  p.connection.confirmConnect();
  await linked(p, 'connected');
  await until('front', () => peer.receivedFromPhone.some((m) => m.t === 'front'));
  const before = peer.receivedFromPhone.length;
  const [channelId] = peer.devices.keys();
  return { peer, p, channelId, sent: () => peer.receivedFromPhone.slice(before) };
}
const approval = {
  id: 'approval-1', agent: 'bear', engine: 'claude', tool: 'Bash', at: 0, until: 9_999_999_999_999,
  action: { digest: 'DIGEST', cwd: '/work', input: { command: 'ls' } }
};
/** How long after one question the next is asked. */
const ASK_MS = 90_000;
const answered = (p) => until('the answer', () => p.view().lastContact === p.clock.now());

test('the desktop is asked every 90 seconds whether it is there, and the answer changes nothing the person sees', async (t) => {
  const { p, sent } = await watching(t);
  const outcomes = [];
  p.connection.onOutcome((m) => outcomes.push(m));
  const { snapshot, can, opened } = p.view();

  p.clock.advance(ASK_MS - 1);
  await wait(50);
  assert.deepEqual(sent(), []);
  for (let time = 1; time <= 3; time++) {
    p.clock.advance(time === 1 ? 1 : ASK_MS);
    await answered(p);
    assert.equal(sent().length, time);
    p.clock.advance(0);
  }
  // Not `front` (the person's presence), nor `command` or `ask` (the command record).
  assert.deepEqual([...new Set(sent().map((m) => m.t))], ['opened']);
  assert.deepEqual(outcomes, []);
  assert.equal(p.view().link, 'connected');
  assert.deepEqual({ snapshot: p.view().snapshot, can: p.view().can, opened: p.view().opened }, { snapshot, can, opened });
  assert.equal(p.sockets.length, 2, 'pairing, and one connection');
});

test('what the desktop sends by itself doesn\'t put the question off, and isn\'t contact', async (t) => {
  const { peer, p, channelId, sent } = await watching(t);
  const from = p.view().lastContact;
  p.clock.advance(50_000);
  peer.sendInner(channelId, { t: 'update', n: ++peer.n, change: { needs: [], people: 3 } });
  await until('the update', () => p.view().snapshot.people === 3);
  assert.equal(p.view().lastContact, from);
  p.clock.advance(ASK_MS - 50_001);
  await wait(50);
  assert.deepEqual(sent(), []);
  p.clock.advance(1);
  await answered(p);
  assert.equal(sent().length, 1);
});

test('a message during a check gives the answer longer, and isn\'t the answer', async (t) => {
  const { peer, p, channelId } = await watching(t);
  const from = p.view().lastContact;
  peer.vanished = true;
  p.clock.advance(ASK_MS);
  p.clock.advance(9_000);
  const update = (people) => peer.sendInner(channelId, { t: 'update', n: ++peer.n, change: { needs: [], people } });
  update(3);
  await until('the update', () => p.view().snapshot.people === 3);
  p.clock.advance(1_000);
  assert.equal(p.view().link, 'connected');
  p.clock.advance(29_999);
  update(4);
  await until('the next update', () => p.view().snapshot.people === 4);
  assert.equal(p.view().link, 'connected');
  p.clock.advance(1);
  assert.equal(p.view().link, 'desktop-unavailable', 'however much arrives');
  assert.equal(p.view().lastContact, from);
});

test('a desktop that vanished without closing is noticed: the saved view, no actions, then backoff', async (t) => {
  const { peer, p, channelId } = await watching(t);
  peer.sendInner(channelId, {
    t: 'welcome', v: peer.helloVersion, time: Date.now(), can: ['command', 'approve'], n: peer.n,
    snapshot: { ...peer.snapshot, approvals: [approval] },
    alerts: { key: 'push-key', kinds: [], stopped: false, n: 0 }
  });
  await until('can decide', () => p.view().can.length === 2);
  const heardAt = p.view().lastContact;
  peer.vanished = true;

  p.clock.advance(ASK_MS);
  p.clock.advance(9_999);
  await wait(50);
  assert.equal(p.view().link, 'connected');
  p.clock.advance(1);
  assert.equal(p.view().link, 'desktop-unavailable');
  assert.equal(p.view().lastContact, heardAt);
  assert.deepEqual(p.view().can, []);
  assert.equal(p.view().snapshot.office.name, 'Relay Office');
  assert.equal(p.view().snapshot.approvals.length, 1);
  assert.equal(p.view().snapshot.approvals[0].action, undefined);
  assert.equal(p.connection.send({ t: 'ask', ids: ['command-1'] }), false);
  assert.equal(p.clock.waits().length, 1, 'only the wait to try again');

  peer.vanished = false;
  p.clock.advance(p.clock.waits()[0]);
  await linked(p, 'connected');
});

test('a hidden phone sends no check, and looks at once when it is visible again', async (t) => {
  const { peer, p, sent } = await watching(t);
  p.connection.front(false);
  await until('hidden', () => sent().length === 1);
  p.clock.advance(600_000);
  await wait(50);
  assert.deepEqual(sent(), [{ t: 'front', visible: false }]);
  assert.equal(p.view().link, 'connected');

  peer.vanished = true;
  p.connection.front(true);
  assert.notEqual(p.view().link, 'connected');
  assert.deepEqual(p.view().can, []);
  await until('a new connection', () => p.sockets.length === 3 && p.sockets[2].readyState === WebSocket.OPEN);
  p.clock.advance(15_000);
  await linked(p, 'desktop-unavailable');
});

test('a check under way when the phone is hidden is dropped', async (t) => {
  const { peer, p } = await watching(t);
  peer.vanished = true;
  p.clock.advance(ASK_MS);
  p.connection.front(false);
  p.clock.advance(10_000);
  assert.equal(p.view().link, 'connected');
  assert.deepEqual(p.clock.waits(), []);
});

test('a phone that froze after its check asks once more, and an answer to that keeps the connection', async (t) => {
  const { peer, p, sent } = await watching(t);
  peer.unheard = true;
  p.clock.advance(ASK_MS);
  await until('the check', () => sent().length === 1);
  peer.unheard = false;
  p.clock.advance(600_000);
  assert.equal(p.view().link, 'connected');
  await answered(p);
  assert.deepEqual(sent().map((m) => m.t), ['opened', 'opened']);
  p.clock.advance(ASK_MS - 1);
  await wait(50);
  assert.equal(p.view().link, 'connected');
  assert.equal(sent().length, 2, 'then not before its time');
  assert.equal(p.sockets.length, 2, 'pairing, and one connection');
});

test('a phone that froze after its check gives up at a second silence, however long that was', async (t) => {
  for (const silence of [10_000, 600_000]) {
    const { peer, p } = await watching(t);
    peer.vanished = true;
    p.clock.advance(ASK_MS);
    p.clock.advance(15_001);
    assert.equal(p.view().link, 'connected');
    p.clock.advance(9_999);
    assert.equal(p.view().link, 'connected');
    p.clock.advance(silence - 9_999);
    assert.equal(p.view().link, 'desktop-unavailable');
  }
});

for (const during of ['the wait for the next question', 'the wait for an answer']) {
  test(`a clock that is set back during ${during} doesn\'t make that longer`, async (t) => {
    const { peer, p, channelId } = await watching(t);
    peer.vanished = true;
    p.clock.advance(ASK_MS);
    if (during.endsWith('question')) {
      peer.vanished = false;
      const { now } = p.clock;
      p.clock.now = () => now() - 3_600_000;
      peer.sendInner(channelId, { t: 'open', alert: 'still-there-1' });
      await until('the answer', () => p.clock.waits()[0] > 10_000);
      assert.deepEqual(p.clock.waits(), [ASK_MS]);
      return;
    }
    peer.sendInner(channelId, { t: 'update', n: ++peer.n, change: { needs: [], people: 3 } });
    await until('the update', () => p.view().snapshot.people === 3);
    const { now } = p.clock;
    p.clock.now = () => now() - 3_600_000;
    p.clock.advance(10_000);
    assert.ok(p.clock.waits()[0] <= 40_000, `${p.clock.waits()[0]}`);
  });
}

test('a check timer that is only a little late is not a freeze', async (t) => {
  const { peer, p } = await watching(t);
  peer.vanished = true;
  p.clock.advance(ASK_MS);
  p.clock.advance(15_000);
  assert.equal(p.view().link, 'desktop-unavailable');
});

// ── A storage write that stalls ──────────────────────────────────────────────

/** Storage whose writes of the view wait to be let through, once `stall` is set. */
function stallingStorage() {
  const storage = memoryStorage();
  const { keep } = storage;
  const held = [];
  return Object.assign(storage, {
    stall: false, held, asked: 0, running: 0, most: 0,
    async keep(deviceId, view) {
      this.asked++;
      this.most = Math.max(this.most, ++this.running);
      try {
        if (this.stall) await new Promise((resolve, reject) => held.push({ resolve, reject }));
        await keep.call(this, deviceId, view);
      } finally {
        this.running--;
      }
    }
  });
}

/** A connected phone with one write that stalls and, behind it, newer views than that one has. */
async function stalled(t) {
  const storage = stallingStorage();
  const env = await watching(t, { storage });
  const people = (n) => env.peer.sendInner(env.channelId, { t: 'update', n: ++env.peer.n, change: { needs: [], people: n } });
  await until('the first view is kept', () => storage.peek().view && storage.running === 0);
  storage.stall = true;
  storage.asked = 0;
  for (const n of [1, 2, 3]) people(n);
  await until('the last update is shown', () => env.p.view().snapshot.people === 3);
  assert.equal(storage.asked, 1);
  return { ...env, storage, people };
}

test('a stalled write holds nothing up: updates show in order, checks are answered, the latest view is written', async (t) => {
  const { p, storage, people, sent } = await stalled(t);
  p.clock.advance(ASK_MS);
  await answered(p);
  p.clock.advance(10_000);
  assert.equal(p.view().link, 'connected');
  assert.equal(sent().filter((m) => m.t === 'opened').length, 1);
  people(4);
  await until('the next update', () => p.view().snapshot.people === 4);

  storage.stall = false;
  storage.held[0].resolve();
  await until('the latest view is kept', () => storage.peek().view.snapshot.people === 4);
  assert.deepEqual([storage.asked, storage.most], [2, 1], 'the views between are not written, and never two at once');
});

for (const [what, go] of [
  ['forgotten', async ({ p }) => { await p.connection.forget(); }],
  ['removed', async ({ p, peer, channelId }) => {
    peer.sendInner(channelId, { t: 'bye', why: 'removed' });
    await linked(p, 'removed');
  }]
]) {
  test(`a phone ${what} during a stalled write leaves no view, whether the write then ends well or not`, async (t) => {
    for (const end of ['resolve', 'reject']) {
      const env = await stalled(t);
      const { p, storage } = env;
      await go(env);
      storage.stall = false;
      storage.held[0][end](new Error('refused'));
      await until('the write is over', () => storage.running === 0);
      await wait(20);
      assert.equal(storage.asked, 1, 'the waiting view is dropped');
      assert.deepEqual(storage.peek(), { pairing: null, view: null, open: null });
      assert.deepEqual([p.view().device, p.view().snapshot, p.view().storage], [null, null, 'ok']);
    }
  });
}

test('jittered backoff stays within 1s..60s and foreground/online reconnects immediately', async (t) => {
  for (let attempt = 0; attempt < 15; attempt++) {
    for (const r of [0, 0.5, 1]) {
      const ms = computeJitteredBackoffMs(attempt, () => r);
      assert.ok(ms >= 1000 && ms <= 60_000, `attempt ${attempt}: ${ms}`);
    }
  }

  // The first wait is spread, so that a relay deploy doesn't bring every client back at once.
  assert.deepEqual([0, 0.25, 0.5, 1].map((r) => computeJitteredBackoffMs(0, () => r)), [1000, 2000, 3000, 5000]);
  assert.deepEqual([0, 1].map((r) => computeJitteredBackoffMs(4, () => r)), [8000, 16_000]);
  assert.deepEqual([0, 1].map((r) => computeJitteredBackoffMs(9, () => r)), [30_000, 60_000]);

  const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay);
  const p = createPhoneHarness(t, relay, { random: () => 0.5 });
  await p.connection.start({ invitation: (await peer.createInvitation()).parsed });
  p.connection.confirmConnect();
  await linked(p, 'connected');

  await peer.disconnect();
  // Trigger reconnect while desktop is absent -> relay opens, KK handshake times out -> desktop-unavailable + backoff, 1-5 s both times.
  p.connection.offline();
  p.connection.online();
  // The timer starts before the socket opens, and a timeout before that is `relay-unavailable`.
  const opened = () => p.clock.waits().includes(15_000) && p.sockets.at(-1).readyState === WebSocket.OPEN;
  await until('handshake timeout timer', opened);
  p.clock.advance(15_000);
  await linked(p, 'desktop-unavailable');
  assert.deepEqual(p.clock.waits(), [3000]);
  p.clock.advance(3000);
  await until('second handshake timeout timer', opened);
  p.clock.advance(15_000);
  await linked(p, 'desktop-unavailable');
  assert.deepEqual(p.clock.waits(), [3000]);

  await peer.connect();
  p.connection.online();
  await linked(p, 'connected');
});

test('all error states: desktop-unavailable, offline stale view without actions, relay-unavailable, quota-exceeded, revoked, closed, replaced, versions', async (t) => {
const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay);
  const storage = memoryStorage();
  const approvalWithAction = {
    id: 'ap-1', agent: 'bear', engine: 'claude', tool: 'Bash', at: 1, until: 2,
    action: { digest: 'd', cwd: '/secret', input: { command: 'top-secret' } }
  };
  peer.snapshot = sampleSnapshot('en', { approvals: [approvalWithAction] });

  const p = createPhoneHarness(t, relay, { storage });
  await p.connection.start({ invitation: (await peer.createInvitation()).parsed });
  p.connection.confirmConnect();
  await linked(p, 'connected');
  await until('SavedView stored', () => storage.peek().view);
  assert.equal(JSON.stringify(storage.peek().view).includes('top-secret'), false, 'approval actions stripped in SavedView');

  // Offline keeps stale snapshot with timestamp and clears interactive permissions.
  p.connection.offline();
  assert.equal(p.view().link, 'offline');
  assert.ok(p.view().snapshot);
  assert.ok(p.view().lastContact);
  assert.deepEqual(p.view().can, []);
  p.connection.online();
  await linked(p, 'connected');

  // Closed by desktop (`sleep` / `quit` / `off`).
  const chId = storage.peek().pairing.channelId;
  peer.sendInner(chId, { t: 'bye', why: 'sleep' });
  await linked(p, 'closed');
  assert.equal(p.view().closed?.why, 'sleep');
  p.connection.front(true);
  await linked(p, 'connected');
  assert.equal(p.view().closed, null);

  // Replaced by another tab -> stops retrying until front(true).
  peer.sendInner(chId, { t: 'bye', why: 'replaced' });
  await linked(p, 'replaced');
  assert.deepEqual(p.clock.waits(), []);
  p.connection.front(true);
  await linked(p, 'connected');

  // No version in common: it says which end is too old, and goes on trying once a minute.
  const versionMismatch = async (version, update) => {
    peer.helloVersion = version;
    p.connection.offline();
    p.connection.online();
    await until('the version is refused', () => p.view().update === update);
    assert.equal(p.view().link, 'desktop-unavailable');
    assert.deepEqual(p.clock.waits(), [60_000]);
    assert.ok(await storage.load(), 'the pairing stays');
  };
  await versionMismatch(PHONE_PROTOCOL + 1, 'app');
  await versionMismatch(PHONE_PROTOCOL - 1, 'computer');
  peer.helloVersion = PHONE_PROTOCOL;
  await p.clock.advance(60_000);
  await linked(p, 'connected');
  assert.equal(p.view().update, null);

  // Relay 503 / 429 on /v1/tickets -> relay-unavailable / quota-exceeded + auto-retry.
  let mockStatus = 503;
  const pErr = createPhoneHarness(t, { relayOrigin: relay.relayOrigin }, { storage });
  const origFetch = globalThis.fetch;
  pErr.connection.stop();
  const pMock = new PhoneConnection({
    keys: HARDWARE,
    socket: () => { throw new Error('should not open WS when /v1/tickets fails'); },
    fetch: async () => new Response(JSON.stringify({ error: 'busy' }), { status: mockStatus }),
    clock: fakeClock(),
    storage: {
      ...storage,
      async load() {
        const s = await storage.load();
        if (!s) return null;
        return { ...s, pairing: { ...s.pairing, channelTicket: undefined, channelTicketExpiresAt: undefined } };
      }
    },
    relayOrigin: relay.relayOrigin,
    kind: 'other'
  });
  t.after(() => pMock.stop());
  await pMock.start();
  await until('relay-unavailable', () => pMock.view().link === 'relay-unavailable');
  assert.deepEqual(pMock.view().can, [], 'stale restored view stays read-only');
  mockStatus = 429;
  pMock.online();
  await until('quota-exceeded', () => pMock.view().link === 'quota-exceeded');
  pMock.stop();
  globalThis.fetch = origFetch;
});

/** The relay's word alone: the pairing and the saved view stay, nothing can be asked for, and it's tried again in a minute. */
async function keptThoughRefused(p, saved) {
  await linked(p, 'refused');
  assert.deepEqual(p.storage.peek().pairing, saved.pairing);
  assert.deepEqual(p.storage.peek().view, saved.view);
  assert.equal(p.view().device, saved.pairing.deviceId);
  assert.ok(p.view().snapshot);
  assert.deepEqual(p.view().can, []);
  assert.equal(p.connection.send({ t: 'ask', ids: ['refused-01'] }), false);
  assert.deepEqual(p.clock.waits(), [60_000]);
}

/** A paired phone whose pairing ticket is spent, and what it has saved. */
async function pairedPhone(t, relay, peer) {
  const p = createPhoneHarness(t, relay);
  await p.connection.start({ invitation: (await peer.createInvitation()).parsed });
  p.connection.confirmConnect();
  await linked(p, 'connected');
  await until('the view is kept', () => p.storage.peek().view);
  return { p, saved: p.storage.peek() };
}

for (const status of [401, 403, 404]) {
  test(`a relay that answers ${status} deletes nothing: the phone tries again each minute, and connects once it is let in`, async (t) => {
    const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
    const peer = await startDesktopPeer(t, relay);
    const { p: before, saved } = await pairedPhone(t, relay, peer);
    // What the computer said last doesn't hide what the relay says now.
    peer.sendInner(saved.pairing.channelId, { t: 'bye', why: 'sleep' });
    await linked(before, 'closed');

    const realFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = realFetch; });
    let asked = 0;
    globalThis.fetch = async () => { asked++; return new Response('{}', { status }); };
    before.connection.front(false);
    before.connection.front(true);
    await keptThoughRefused(before, saved);
    before.clock.advance(59_999);
    assert.equal(asked, 1);
    before.clock.advance(1);
    await until('asked again', () => asked === 2);
    assert.equal(before.view().link, 'refused', 'it goes on saying so while it tries');
    await until('the next wait', () => before.clock.waits().length === 1);
    await keptThoughRefused(before, saved);

    globalThis.fetch = realFetch;
    before.clock.advance(60_000);
    await linked(before, 'connected');
  });
}

for (const code of [4003, 4004]) {
  test(`a relay that closes with ${code} deletes nothing`, async (t) => {
    const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
    const peer = await startDesktopPeer(t, relay);
    const { p, saved } = await pairedPhone(t, relay, peer);
    p.sockets.at(-1).emit('close', code, Buffer.from(''));
    await keptThoughRefused(p, saved);
    p.clock.advance(60_000);
    await linked(p, 'connected');
  });
}

test('a phone removed while it was away keeps its pairing until the person forgets the office', async (t) => {
  const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay);
  const { p, saved } = await pairedPhone(t, relay, peer);
  p.connection.offline();
  const { status } = await fetch(`${relay.relayOrigin}/v1/channels/${encodeURIComponent(saved.pairing.channelId)}/revoke?route=${encodeURIComponent(peer.routeId)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${peer.desktopToken}` }
  });
  assert.equal(status, 200);
  p.connection.online();
  await keptThoughRefused(p, saved);
  await p.connection.forget();
  assert.deepEqual([p.view().link, p.view().device, p.storage.peek().pairing, p.clock.waits()], ['idle', null, null, []]);
});

test('a saved pairing that can no longer be used stays until the person forgets it', async (t) => {
  const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
  const peer = await startDesktopPeer(t, relay);
  const { p } = await pairedPhone(t, relay, peer);
  p.connection.stop();
  for (const damage of [{ renewalToken: undefined }, { deviceSecretKey: 'damaged' }]) {
    const storage = memoryStorage();
    await storage.save({ ...p.storage.peek().pairing, ...damage });
    const again = createPhoneHarness(t, relay, { storage });
    await again.connection.start();
    await linked(again, 'refused');
    assert.ok(storage.peek().pairing);
    assert.deepEqual(again.clock.waits(), [60_000]);
  }
});

test('the admission ticket from pairing is used once, across restarts and when storage refuses the change', async () => {
  const b64u = (n) => Buffer.alloc(32, n).toString('base64url');
  const clock = { now: () => 1_000_000, setTimeout: () => 0, clearTimeout() {} };
  const pairing = {
    schemaVersion: 3, protocolVersion: 2, relayOrigin: 'https://relay.example.test', name: 'Office', ...pairingKeys(HARDWARE).saved, routeId: 'route_test_1234', desktopPublicKey: b64u(9), deviceId: 'd1', channelId: 'ch-d1',
    devicePublicKey: b64u(8), deviceSecretKey: b64u(7), renewalToken: 'renewal-token-1', pairedAt: 1,
    channelTicket: 'cached-ticket', channelTicketExpiresAt: 1_060_000
  };
  const open = (storage) => {
    const tickets = [];
    const connection = new PhoneConnection({
      keys: HARDWARE,
      socket: (_url, protocols) => {
        tickets.push(protocols[1]);
        return { send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
      },
      fetch: async () => new Response(JSON.stringify({ ticket: 'fresh-ticket', expiresAt: 1_060_000 })),
      clock, storage, relayOrigin: 'https://relay.example.test', kind: 'ios', random: () => 0.5, isOnline: () => true
    });
    return { connection, tickets };
  };

  const storage = memoryStorage();
  await storage.save(pairing);
  for (const want of ['ticket.cached-ticket', 'ticket.fresh-ticket']) {
    const app = open(storage);
    await app.connection.start();
    await until('socket opened', () => app.tickets.length > 0);
    app.connection.stop();
    assert.deepEqual(app.tickets, [want]);
  }
  assert.equal(storage.peek().pairing.channelTicket, undefined);
  assert.equal(storage.peek().pairing.renewalToken, 'renewal-token-1');

  // Storage that stops working after the start: the copy in memory is still spent.
  const refusing = memoryStorage();
  await refusing.save(pairing);
  const load = refusing.load.bind(refusing);
  refusing.load = async () => { const saved = await load(); refusing.refuse = true; return saved; };
  const app = open(refusing);
  await app.connection.start();
  await until('socket opened', () => app.tickets.length === 1);
  app.connection.front(false);
  app.connection.front(true);
  await until('second socket opened', () => app.tickets.length === 2);
  app.connection.stop();
  assert.deepEqual(app.tickets, ['ticket.cached-ticket', 'ticket.fresh-ticket']);

  // Storage that can still be read but not written: every load brings the spent ticket back.
  const readOnly = memoryStorage();
  await readOnly.save(pairing);
  readOnly.spendTicket = async () => { throw new Error('refused'); };
  const again = open(readOnly);
  await again.connection.start();
  await until('socket opened', () => again.tickets.length === 1);
  again.connection.front(false);
  again.connection.front(true);
  await until('second socket opened', () => again.tickets.length === 2);
  again.connection.stop();
  assert.equal(readOnly.peek().pairing.channelTicket, 'cached-ticket');
  assert.deepEqual(again.tickets, ['ticket.cached-ticket', 'ticket.fresh-ticket']);
});

for (const to of ['phone', 'desktop']) {
  test(`tampered ciphertext frame to the ${to} is rejected by Noise AEAD and drops the connection`, async (t) => {
    const relay = await startRelay(t, { allowedPwaOrigin: PWA_ORIGIN });
    const peer = await startDesktopPeer(t, relay);
    const p = createPhoneHarness(t, relay);
    await p.connection.start({ invitation: (await peer.createInvitation()).parsed });
    p.connection.confirmConnect();
    await linked(p, 'connected');
    // The phone says `front` right after its welcome. The fault hits the next frame either way, so that has to be in first.
    await until('front is in', () => peer.receivedFromPhone.some((m) => m.t === 'front'));

    const received = peer.receivedFromPhone.length;
    peer.tamperExpected = to === 'desktop';
    relay.injectFault('tamper-next');
    if (to === 'phone') {
      peer.sendInner(p.storage.peek().pairing.channelId, { t: 'update', n: 1, change: { office: { name: 'Tampered', lang: 'en' } } });
    } else {
      p.connection.send({ t: 'ask', ids: ['tampered-01'] });
    }
    await until('connection dropped after tampered frame', () => p.view().link !== 'connected');
    assert.equal(p.view().link, 'desktop-unavailable');
    assert.notEqual(p.view().snapshot.office.name, 'Tampered');
    assert.equal(peer.receivedFromPhone.length, received);
    assert.equal(peer.tampered, to === 'desktop' ? 1 : 0);
  });
}

// ── The scanner (`readPairInvitation`) ───────────────────────────────────────

function drawn(text, { turn = 0, scale = 5 } = {}) {
  const { modules } = QRCode.create(text);
  const n = modules.size;
  const side = Math.ceil((n + 8) * scale * 1.5);
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const [dx, dy] = [x - side / 2, y - side / 2];
      const col = Math.floor((dx * cos + dy * sin) / scale + n / 2);
      const row = Math.floor((dy * cos - dx * sin) / scale + n / 2);
      if (col >= 0 && col < n && row >= 0 && row < n && modules.get(row, col)) data.set([0, 0, 0], (y * side + x) * 4);
    }
  }
  return { data, width: side, height: side };
}

test('the scanner reads a QR code, rotated too', () => {
  const { readCode } = loadTs('src/phone/scan.ts');
  const text = relayProto.writeInvitation({
    tag: 'p', routeId: 'route_test_1234', pairingTicket: 'ticket_12345678',
    desktopPublicKey: relayProto.encodeBase64Url(new Uint8Array(32).fill(3)), pairingSecret: new Uint8Array(32).fill(4), lang: 'ja'
  });
  assert.equal(readCode(drawn(text)), text);
  assert.equal(readCode(drawn(text, { turn: Math.PI / 2 })), text);
  assert.equal(readCode({ data: new Uint8ClampedArray(400).fill(255), width: 10, height: 10 }), null);
});

test('the old web page can no longer pair: nothing in it takes an invitation', () => {
  for (const file of fs.readdirSync(path.join(__dirname, '../src/phone'), { recursive: true }).filter((f) => /\.tsx?$/.test(f))) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../src/phone', file), 'utf8'), /stageInvitation|readInvitation|invitation:/, file);
  }
});

// ── What the screens show (`model.ts` & `routes.ts`) ─────────────────────────

const job = (id, more) => ({ id, title: id, state: 'open', stage: 'working', openedAt: '2026-01-01T00:00:00Z', pieces: [], events: [], ...more });

test('home lists who is waiting oldest first, then cut off jobs, active jobs and the last ten results', () => {
  const { homeLists } = loadTs('src/shared/phoneClient/model.ts');
  const closed = Array.from({ length: 12 }, (_, i) =>
    job(`done-${i}`, { state: i % 2 ? 'failed' : 'delivered', closedAt: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z` }));
  const lists = homeLists({
    needs: [{ id: 'b', kind: 'terminal', since: 20 }, { id: 'a', kind: 'question', since: 10 }],
    jobs: [...closed, job('old'), job('cut', { stopped: { agents: ['pig'], seq: 1 } }), job('new', { openedAt: '2026-01-02T00:00:00Z' }),
      job('dismissed', { state: 'dismissed', closedAt: '2026-01-02T00:00:00Z' })]
  });
  assert.deepEqual(lists.waiting.map((n) => n.id), ['a', 'b']);
  assert.deepEqual(lists.cutOff.map((j) => j.id), ['cut']);
  assert.deepEqual(lists.active.map((j) => j.id), ['new', 'old']);
  assert.equal(lists.recent.length, 10);
  assert.equal(lists.recent[0].id, 'done-11');
  assert.deepEqual(lists.earlier.map((j) => j.id), ['dismissed', 'done-1', 'done-0']);
});

test('a job shows who has work on it, and names outlive a temp', () => {
  const { atWork, nameOf, questionOf } = loadTs('src/shared/phoneClient/model.ts');
  const piece = (owner, state) => ({ id: owner, title: owner, owner, state, attempt: 1 });
  assert.deepEqual(atWork(job('j', { pieces: [piece('pig', 'working'), piece('frog', 'finished'), piece('pig', 'assigned'), piece('cat', 'dropped')] })), ['pig']);
  assert.deepEqual(atWork(job('j', { by: 'shark' })), ['shark']);
  const agents = [{ id: 'pig', name: 'Pig' }];
  assert.equal(nameOf(agents, 'pig'), 'Pig');
  assert.equal(nameOf(agents, 'temp', job('j', { names: { temp: 'Temp' } })), 'Temp');
  assert.equal(nameOf(agents, 'gone'), 'gone');
  const ref = { q: 'Which?', askedAt: 'x', labels: ['A'] };
  const questions = [{ taskId: 't', ref: { q: 'Which?', askedAt: 'y' } }, { taskId: 't', ref }];
  assert.equal(questionOf(questions, { id: 'n', kind: 'question', since: 1, question: { taskId: 't', ref } }), questions[1]);
});

test('a page has an address', () => {
  const { routeOf, hrefOf } = loadTs('src/shared/phoneClient/routes.ts');
  assert.deepEqual(routeOf(''), { page: 'home' });
  assert.deepEqual(routeOf('#/settings'), { page: 'settings' });
  assert.deepEqual(routeOf(hrefOf('job', 'job-1')), { page: 'job', id: 'job-1' });
  assert.deepEqual(routeOf(hrefOf('question', 'q/1 %')), { page: 'question', id: 'q/1 %' });
  assert.deepEqual(routeOf('#/job/%E0%A4%A'), { page: 'home' });
});

test('the page asks the browser not to translate it', () => {
  const page = fs.readFileSync(path.resolve(__dirname, '..', 'src/phone/index.html'), 'utf8');
  assert.match(page, /<meta name="google" content="notranslate" \/>/);
});
