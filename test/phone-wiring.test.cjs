'use strict';
// The desktop phone lifecycle wiring (src/main/phone/index.ts, X7): relay registration,
// outbound connection, sleep/wake, QR pairing, replaceId confirm, remove, reset, and floor/sealing guards.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const dgram = require('node:dgram');
const net = require('node:net');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket } = require('ws');
const loadTs = require('./load-ts.cjs');
const { scan } = require('./phone-pairing.cjs');
const { pairPhone } = require('./phone-pairing.cjs');
const { keySet, softwareKeys } = require('./phone-keys.cjs');
/** The secure chip of every phone here: keys go by pairing, so they never meet. */
const HARDWARE = softwareKeys();

const { createPhone } = loadTs('src/main/phone/index.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { createSealedStore } = loadTs('src/main/sealedStore.ts');
const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');

const PWA_ORIGIN = 'https://phone-staging.officespecies.com';

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-wiring-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function until(what, check, ms = 5_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    assert.ok(Date.now() < end, `never happened: ${what}`);
    await wait(10);
  }
}

async function startRelay(t, opts = {}) {
  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const relay = await startStandinRelay({
    allowedPwaOrigin: PWA_ORIGIN,
    ...opts
  });
  t.after(() => relay.close());
  return relay;
}

/** A window of the app, as the phone parts see one. */
function fakeWindow(id = 1) {
  const listeners = {};
  return {
    id, sent: [], dead: false, visible: true,
    send(channel, payload) { this.sent.push([channel, payload]); },
    isDestroyed() { return this.dead; },
    once(event, cb) { (listeners[event] ??= []).push(cb); },
    removeListener(event, cb) { listeners[event] = (listeners[event] ?? []).filter((c) => c !== cb); },
    listeners() { return Object.values(listeners).reduce((n, all) => n + all.length, 0); },
    emit(event) { for (const cb of listeners[event]?.splice(0) ?? []) cb(); },
    last() { return this.sent.at(-1)?.[1]; }
  };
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
    async keep(pairingId, nextView) {
      if (pairing?.pairingId === pairingId) view = structuredClone(nextView);
    },
    async spendTicket(pairingId) {
      if (pairing?.pairingId !== pairingId) return;
      delete pairing.channelTicket;
      delete pairing.channelTicketExpiresAt;
    },
    async keepOpen(pairingId, nextOpen) {
      if (pairing?.pairingId === pairingId) open = structuredClone(nextOpen);
    },
    async forget(pairingId) {
      if (pairingId !== undefined && pairing && pairing.pairingId !== pairingId) return false;
      pairing = null; view = null; open = null;
      return true;
    },
    async loadPrefs() { return structuredClone(prefs); },
    async savePrefs(patch) { prefs = { ...prefs, ...patch }; }
  };
}

function createPhoneHarness(t, relayOrigin, { origin = PWA_ORIGIN, defaultLang = 'en', forge = (bytes) => bytes, keys = HARDWARE } = {}) {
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
          ws.send(typeof data === 'string' ? data : forge(data), { binary: typeof data !== 'string' });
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
  const conn = new PhoneConnection({
    keys,
    socket,
    fetch: trackedFetch,
    clock: {
      now: Date.now,
      setTimeout: (cb, ms) => { const h = setTimeout(cb, ms); h.unref(); return h; },
      clearTimeout
    },
    storage: memoryStorage(),
    origin,
    relayOrigin,
    kind: 'ios',
    defaultLang,
    random: () => 0.5,
    isOnline: () => true
  });
  t.after(() => {
    conn.stop();
    for (const ws of sockets) ws.terminate();
  });
  return {
    conn,
    view: () => conn.view(),
    /** Goes no further than asking: a refusal can come before anybody sees the digits. */
    async ask(url) {
      await conn.start({ invitation: scan(url) });
      conn.confirmConnect();
    },
    async pairFromUrl(url) {
      await this.ask(url);
      const checkView = await until('phone check code', () => {
        const v = conn.view();
        return v.pairing?.step === 'check' ? v : null;
      });
      return checkView.pairing.check;
    },
    waitConnected: () => until('phone connected', () => (conn.view().link === 'connected' ? conn.view() : null))
  };
}

function setup(t, over = {}) {
  const root = temp(t);
  const dir = path.join(root, 'phone');
  const env = {
    dir, time: Date.now(), lines: [], handlers: new Map(), sealing: true
  };
  const key = createKeyCipher(randomBytes(32));
  env.window = fakeWindow();
  env.windows = [env.window];
  env.host = {
    dir,
    cipher: () => ({ available: () => env.sealing, encrypt: (x) => key.encrypt(x), decrypt: (b) => key.decrypt(b) }),
    lang: () => 'ja',
    text: (k) => k,
    relayOrigin: over.relayOrigin,
    view: {
      office: () => ({ name: 'Office', lang: 'ja' }),
      jobs: () => [], cards: () => [], registry: () => ({ agents: {}, godId: null }),
      terminal: () => undefined,
      attention: { now: () => ({ agents: {}, needs: [], people: 0 }), onChange: () => () => {} },
      controls: { snapshot: () => ({ paused: false, halted: false, pendingSteers: 0 }), onChange: () => () => {} },
      probeFeatures: async () => []
    },
    act: {
      enabled: () => false, tellBear: () => ({ id: 'mail-1' }), answer: () => ({ ok: false, error: 'gone' }), goOn: async () => ({ ok: false, problems: [] }),
      control: { steer() {}, haltWhile() {}, shouldHalt: () => false, pause() {}, resume() {}, snapshot: () => ({ paused: false, halted: false, pendingSteers: 0 }), onChange: () => () => {}, onDropped: () => () => {} },
      onLanded: () => () => {}
    },
    ipc: { handle: (channel, cb) => env.handlers.set(channel, cb) },
    allowed: (event) => env.windows.includes(event.sender),
    windows: () => env.windows,
    visible: (w) => w.visible !== false,
    floor: false,
    remoteInstructions: true,
    pingIntervalMs: 0,
    now: () => env.time,
    log: (line) => env.lines.push(line),
    ...over
  };
  env.make = () => {
    env.handlers.clear();
    const phone = createPhone(env.host);
    t.after(() => phone.stop('quit'));
    env.phone = phone;
    return phone;
  };
  env.call = (channel, arg, window = env.window) => {
    const fn = env.handlers.get(channel);
    assert.ok(fn, `missing handler for ${channel}`);
    return fn({ sender: window }, arg);
  };
  env.state = (window) => env.call('phone:state', undefined, window);
  env.store = () => createDeviceStore({ dir, cipher: env.host.cipher, log: () => {}, remoteInstructions: true });
  return env;
}

async function enabledEnv(t, over = {}) {
  const relay = over.relay ?? await startRelay(t);
  const env = setup(t, { relayOrigin: relay.relayOrigin, ...over });
  await env.make().start();
  const res = await env.call('phone:enable');
  assert.equal(res.error, undefined);
  await until('relay connected', async () => (await env.state()).relayStatus === 'connected');
  return { env, relay };
}

test('native-10: Settings hears that a phone with an old app tried to connect', async (t) => {
  const { env, relay } = await enabledEnv(t);
  const { state } = await env.call('phone:newCode');
  assert.equal(state.oldApp, undefined);
  // "OS", then the version it speaks and the lowest and highest it can.
  const old = createPhoneHarness(t, relay.relayOrigin, { forge: (bytes) => Uint8Array.from([0x4f, 0x53, 1, 1, 1, ...bytes.slice(5)]) });
  await old.conn.start({ invitation: scan(state.pairing.url) });
  old.conn.confirmConnect();
  await until('the old app is noticed', async () => (await env.state()).oldApp === true);
  // An open Settings hears of it with the next tick, and asks for nothing.
  await env.phone.tick();
  assert.equal(env.window.sent.at(-1)[1].oldApp, true);
});

test('off by default: no folder, nothing asks the keychain, relayStatus is off', async (t) => {
  let asked = 0;
  const env = setup(t);
  const cipher = env.host.cipher;
  env.host.cipher = () => { asked++; return cipher(); };
  const phone = env.make();
  await phone.start();
  await phone.tick();
  phone.suspend();
  await phone.resume();
  assert.equal(fs.existsSync(env.dir), false);
  assert.equal(asked, 0);
  assert.equal(env.window.sent.length, 0);
});

test('looking at settings while off and disabling write nothing', async (t) => {
  const env = setup(t);
  await env.make().start();
  const state = await env.state();
  assert.deepEqual(
    [state.on, state.registered, state.relayStatus, state.sealing, state.phones],
    [false, false, 'off', 'ready', []]
  );
  await env.call('phone:disable');
  assert.equal(fs.existsSync(env.dir), false);
});

test('enable registers, persists sealed config and office.json, and connects outbound', async (t) => {
  const relay = await startRelay(t);
  const env = setup(t, { relayOrigin: relay.relayOrigin });
  await env.make().start();

  const { state, error } = await env.call('phone:enable');
  assert.equal(error, undefined);
  assert.equal(state.on, true);
  assert.equal(state.registered, true);
  await until('connected', async () => (await env.state()).relayStatus === 'connected');

  const file = path.join(env.dir, 'office.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(env.dir).mode & 0o777, 0o700);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.on, true);
  assert.ok(saved.officeId);
  assert.equal(env.phone.store().keys().relay.relayOrigin, relay.relayOrigin);
});

test('turning phone access on opens no port: not to connect, to pair or with a phone connected', async (t) => {
  const relay = await startRelay(t); // it listens in this process, so it starts before anything is counted
  const opened = [];
  const { listen } = net.Server.prototype;
  t.after(() => { net.Server.prototype.listen = listen; });
  net.Server.prototype.listen = function (...args) { opened.push(args); return listen.apply(this, args); };
  const bind = dgram.Socket.prototype.bind;
  t.after(() => { dgram.Socket.prototype.bind = bind; });
  dgram.Socket.prototype.bind = function (...args) { opened.push(args); return bind.apply(this, args); };

  const { env } = await enabledEnv(t, { relay });
  const { state } = await env.call('phone:newCode');
  const phone = createPhoneHarness(t, relay.relayOrigin);
  await phone.pairFromUrl(state.pairing.url);
  const { waiting } = await until('the phone waits', async () => { const s = await env.state(); return s.waiting && s; });
  await env.call('phone:confirm', { request: waiting.request, name: 'Phone' });
  await phone.waitConnected();
  assert.deepEqual(opened, []);
});

test('the environment never says which relay or phone app is used: only the host does', async (t) => {
  const relay = await startRelay(t, { allowedPwaOrigin: 'http://127.0.0.1:8788' });
  const prevRelay = process.env.OFFICE_SPECIES_RELAY_ORIGIN;
  process.env.OFFICE_SPECIES_RELAY_ORIGIN = relay.relayOrigin;
  t.after(() => {
    if (prevRelay === undefined) delete process.env.OFFICE_SPECIES_RELAY_ORIGIN;
    else process.env.OFFICE_SPECIES_RELAY_ORIGIN = prevRelay;
  });

  const without = setup(t);
  delete without.host.relayOrigin;
  await without.make().start();
  assert.notEqual((await without.call('phone:enable')).error, undefined);
  assert.equal(without.phone.store().keys().relay, undefined);

  const own = await startRelay(t);
  const env = setup(t, { relayOrigin: own.relayOrigin });
  await env.make().start();
  assert.equal((await env.call('phone:enable')).error, undefined);
  assert.equal(env.phone.store().keys().relay.relayOrigin, own.relayOrigin);
});

test('a relay that limits new registrations leaves phone access off and writes nothing', async (t) => {
  const relay = await startRelay(t);
  let limited = true;
  const env = setup(t, { relayOrigin: relay.relayOrigin });
  env.host.fetch = async (url, init) => (limited && String(url).endsWith('/v1/register')
    ? new Response('{}', { status: 503, headers: { 'Retry-After': '3600' } }) : fetch(url, init));
  await env.make().start();

  const refused = await env.call('phone:enable');
  assert.equal(refused.error, 'try-later');
  assert.deepEqual([refused.state.on, refused.state.registered], [false, false]);
  assert.equal(fs.existsSync(path.join(env.dir, 'office.json')), false);

  limited = false;
  assert.equal((await env.call('phone:enable')).error, undefined);
});

test('disable disconnects while keeping registration and paired phones; re-enable works', async (t) => {
  const { env, relay } = await enabledEnv(t);
  const qrRes = await env.call('phone:newCode');
  const phone = createPhoneHarness(t, relay.relayOrigin);
  const check = await phone.pairFromUrl(qrRes.state.pairing.url);
  const waiting = await until('waiting candidate', async () => (await env.state()).waiting);
  assert.equal(waiting.check, check);
  await env.call('phone:confirm', { request: waiting.request, name: 'My iPhone' });
  await phone.waitConnected();

  const off = await env.call('phone:disable');
  assert.equal(off.error, undefined);
  assert.deepEqual(
    [off.state.on, off.state.registered, off.state.relayStatus, off.state.phones.map((p) => p.name)],
    [false, true, 'off', ['My iPhone']]
  );

  const on = await env.call('phone:enable');
  assert.equal(on.error, undefined);
  assert.equal(on.state.on, true);
  await until('reconnected', async () => (await env.state()).relayStatus === 'connected');
});

test('restart reconnects automatically, and unreachable relay leaves desktop standing', async (t) => {
  const relay = await startRelay(t);
  const env = setup(t, { relayOrigin: relay.relayOrigin });
  await env.make().start();
  await env.call('phone:enable');
  await until('connected', async () => (await env.state()).relayStatus === 'connected');
  await env.phone.stop('quit');

  await env.make().start();
  await until('reconnected after restart', async () => (await env.state()).relayStatus === 'connected');
  await env.phone.stop('quit');

  // Stop relay and restart desktop: desktop remains responsive with unavailable status.
  await relay.close();
  await env.make().start();
  await until('unavailable on outage', async () => {
    const st = await env.state();
    return st.on === true && (st.relayStatus === 'unavailable' || st.relayStatus === 'reconnecting');
  });
});

/** Phone access on with a phone paired, as a development run leaves it, and then the packaged app on the same files:
 *  its relay is `relay`, and `net` has every address asked and every token sent since. */
async function packagedAfter(t, { off = false, owed = false } = {}) {
  const net = { asked: [], sockets: [], tokens: [], answer: null };
  const { env, relay: first } = await enabledEnv(t, {
    fetch: (url, init) => {
      if (!net.on) return owed && String(url).includes('/v1/reset') ? status(500)() : fetch(url, init);
      net.asked.push(new URL(url).origin);
      net.tokens.push(init?.headers?.Authorization);
      return net.answer ? net.answer() : fetch(url, init);
    },
    connectSocket: (url, headers) => {
      if (net.on) net.sockets.push(new URL(url).host);
      return connectRelaySocket(url, headers);
    }
  });
  if (owed) {
    await env.call('phone:reset');
    assert.equal((await env.call('phone:enable')).error, undefined);
  }
  await connectedPhone(t, env, first, 'Old');
  if (off) await env.call('phone:disable');
  const { routeId, desktopToken } = env.phone.store().keys().relay;
  await env.phone.stop('quit');
  const relay = await startRelay(t, { allowedPwaOrigin: BUILT_IN });
  Object.assign(env.host, { builtIn: true, relayOrigin: relay.relayOrigin });
  net.on = true;
  return { env, net, first, relay, old: { routeId, desktopToken } };
}
const BUILT_IN = 'https://phone.officespecies.com';

test('a packaged app that finds phone access on at other addresses drops that and registers at its own', async (t) => {
  const { env, net, relay, old } = await packagedAfter(t);
  await env.make().start();
  await until('connected', async () => (await env.state()).relayStatus === 'connected');
  const now = await env.state();
  assert.deepEqual([now.on, now.registered, now.phones, now.error, now.reset], [true, true, [], undefined, undefined]);
  assert.deepEqual([...new Set(net.asked)], [relay.relayOrigin]);
  assert.deepEqual([...new Set(net.sockets)], [new URL(relay.relayOrigin).host]);
  assert.ok(!net.tokens.some((token) => token?.includes(old.desktopToken)), 'the old token is sent nowhere');
  const { state } = await env.call('phone:newCode');
  assert.equal(scan(state.pairing.url).routeId, env.store().keys().relay.routeId);

  const kept = env.store();
  assert.deepEqual([kept.list(), kept.keys().relay.relayOrigin], [[], relay.relayOrigin]);
  assert.notEqual(kept.keys().relay.routeId, old.routeId);
  // The next start keeps that registration.
  await env.phone.stop('quit');
  await env.make().start();
  await until('connected again', async () => (await env.state()).relayStatus === 'connected');
  assert.equal(env.store().keys().relay.routeId, kept.keys().relay.routeId);
});

test('a registration at another relay goes with its phones while phone access is off too', async (t) => {
  const { env, old } = await packagedAfter(t, { off: true });
  await env.make().start();
  const state = await env.state();
  assert.deepEqual([state.registered, state.phones, state.error], [false, [], 'not-registered']);
  await env.phone.stop('quit');
  assert.notEqual(env.store().keys().relay?.routeId, old.routeId);
});

test('a packaged app that finds phone access off at other addresses says that it is not set up, and registers when it is turned on', async (t) => {
  const { env, net, relay } = await packagedAfter(t, { off: true });
  await env.make().start();
  const state = await env.state();
  assert.deepEqual([state.on, state.registered, state.phones, state.error], [false, false, [], 'not-registered']);
  assert.deepEqual(net.asked, []);
  const on = await env.call('phone:enable');
  assert.deepEqual([on.error, on.state.error, on.state.registered], [undefined, undefined, true]);
  assert.equal(env.store().keys().relay.relayOrigin, relay.relayOrigin);
  assert.deepEqual([...new Set(net.asked)], [relay.relayOrigin]);
  await env.call('phone:reset');
  assert.deepEqual([(await env.state()).error, (await env.state()).reset], [undefined, 'done']);
});

test('a packaged app that cannot register at its own addresses turns phone access off and says that it is not set up', async (t) => {
  const { env, net, relay } = await packagedAfter(t);
  net.answer = async () => { throw new Error('offline'); };
  await env.make().start();
  const state = await env.state();
  assert.deepEqual([state.on, state.phones, state.error], [false, [], 'not-registered']);
  assert.deepEqual(net.asked, [relay.relayOrigin]);
  net.answer = null;
  assert.equal((await env.call('phone:enable')).error, undefined);
});

test('turning off while a packaged app registers at its own addresses leaves it off', async (t) => {
  const { env, net } = await packagedAfter(t);
  let release;
  net.answer = () => new Promise((resolve) => { release = () => resolve(status(500)()); });
  const started = env.make().start();
  await until('it registers', () => release);
  const off = await env.call('phone:disable');
  release();
  await started;
  assert.deepEqual([off.error, off.state.on, (await env.state()).on], [undefined, false, false]);
  assert.deepEqual(net.sockets, []);
});

test('a packaged app whose keychain opens only when the computer wakes registers at its own addresses then', async (t) => {
  const { env, net, relay } = await packagedAfter(t);
  env.sealing = false;
  await env.make().start();
  env.phone.suspend();
  env.sealing = true;
  await env.phone.resume();
  await until('connected', async () => (await env.state()).relayStatus === 'connected');
  assert.deepEqual([...new Set(net.asked)], [relay.relayOrigin]);
});

test('a packaged app does not tell a relay at another address of a reset either', async (t) => {
  const { env, net, first } = await packagedAfter(t, { owed: true });
  await env.make().start();
  await until('connected', async () => (await env.state()).relayStatus === 'connected');
  await wait(50);
  assert.ok(!net.asked.includes(first.relayOrigin));
  assert.deepEqual(env.store().pendingResets(), []);
});

test('an app that is not packaged keeps a registration at other addresses', async (t) => {
  const { env, old } = await packagedAfter(t);
  delete env.host.builtIn;
  await env.make().start();
  await until('connected', async () => (await env.state()).relayStatus === 'connected');
  assert.equal(env.store().keys().relay.routeId, old.routeId);
  assert.deepEqual(env.store().list().map((p) => p.name), ['Old']);
});

test('suspend disconnects cleanly and closes active pairing; resume reconnects; quit refuses resume', async (t) => {
  const { env } = await enabledEnv(t);
  const qr = await env.call('phone:newCode');
  assert.ok(qr.state.pairing);

  env.phone.suspend();
  await env.phone.tick();
  const asleep = await env.state();
  assert.equal(asleep.relayStatus, 'off');
  assert.equal(asleep.pairing, null);

  await env.phone.resume();
  await until('reconnected on resume', async () => (await env.state()).relayStatus === 'connected');

  env.phone.suspend();
  await env.phone.stop('quit');
  await env.phone.resume();
  const afterQuit = await env.call('phone:enable');
  assert.equal(afterQuit.error, 'failed');
  assert.equal((await env.state()).relayStatus, 'off');
});

test('a floor never enables or connects even if office.json says on', async (t) => {
  const relay = await startRelay(t);
  const env = setup(t, { floor: true, relayOrigin: relay.relayOrigin });
  await env.make().start();
  const got = await env.call('phone:enable');
  assert.equal(got.error, 'floor');
  assert.equal(got.state.floor, true);
  assert.equal(got.state.on, false);
  assert.equal(fs.existsSync(env.dir), false);

  // Also when office.json has on: true from main process
  const normal = setup(t, { relayOrigin: relay.relayOrigin });
  await normal.make().start();
  await normal.call('phone:enable');
  await normal.phone.stop('quit');
  normal.host.floor = true;
  await normal.make().start();
  const st = await normal.state();
  assert.equal(st.floor, true);
  assert.equal(st.on, false);
  assert.equal(st.relayStatus, 'off');
});

test('without real encryption or with basic_text Linux backend, enable fails with no-sealing', async (t) => {
  const env = setup(t);
  env.sealing = false;
  await env.make().start();
  assert.equal((await env.state()).sealing, 'no-sealing');
  const got = await env.call('phone:enable');
  assert.equal(got.error, 'no-sealing');
  assert.equal(got.state.on, false);

  const linux = setup(t, { backend: () => 'basic_text' });
  await linux.make().start();
  assert.equal((await linux.call('phone:enable')).error, 'no-sealing');
});

test('a damaged secrets.json turns access off, and re-enabling recovers cleanly', async (t) => {
  const { env } = await enabledEnv(t);
  await env.phone.stop('quit');
  fs.writeFileSync(path.join(env.dir, 'secrets.json'), '{"nonsense":1}');
  await env.make().start();
  const state = await env.state();
  assert.deepEqual([state.on, state.relayStatus, state.sealing, state.error], [false, 'off', 'damaged', 'damaged']);

  const again = await env.call('phone:enable');
  assert.equal(again.error, undefined);
  assert.equal(again.state.sealing, 'ready');
  assert.equal(again.state.registered, true);
});

test('a damaged office.json is set aside and access stays off', async (t) => {
  const env = setup(t);
  fs.mkdirSync(env.dir, { recursive: true });
  fs.writeFileSync(path.join(env.dir, 'office.json'), '{ not json');
  await env.make().start();
  assert.equal((await env.state()).on, false);
  assert.ok(fs.readdirSync(env.dir).some((f) => f.startsWith('office.json.unreadable-')));
});

test('the files of a version that served phones itself leave access off, and its phones and keys go', async (t) => {
  const relay = await startRelay(t);
  const env = setup(t, { relayOrigin: relay.relayOrigin });
  const old = env.store();
  pairPhone(old, 'Old phone');
  const push = { publicKey: 'push-public', privateKey: 'push-private' };
  old.setKeys({ push, chain: { address: '192.168.1.20', root: 'cm9vdA==', intermediate: 'i', intermediateKey: 'ik', server: 's', serverKey: 'sk' } });
  const officeFile = path.join(env.dir, 'office.json');
  fs.writeFileSync(officeFile, JSON.stringify({
    on: true, address: '192.168.1.20', port: 47820, officeId: 'old-office', own: { name: 'office.example', chainFile: '/c.pem', keyFile: '/k.pem' }
  }));

  await env.make().start();
  const state = await env.state();
  assert.deepEqual([state.on, state.relayStatus, state.registered, state.error], [false, 'off', false, 'not-registered']);
  assert.deepEqual(JSON.parse(fs.readFileSync(officeFile, 'utf8')), { on: false, officeId: 'old-office' });
  // What is in the sealed file itself, not only what the store says of it.
  const sealed = createSealedStore({ secretsFile: path.join(env.dir, 'secrets.json'), keyFile: path.join(env.dir, 'secret-store.key'), cipher: env.host.cipher });
  assert.deepEqual(JSON.parse(sealed.get('phone:keys', { kind: 'phone' })).keys, {});
  assert.deepEqual(JSON.parse(sealed.get('phone:devices', { kind: 'phone' })).devices, []);
  assert.deepEqual(state.phones, []);

  const again = await env.call('phone:enable');
  assert.equal(again.error, undefined);
  assert.equal(again.state.on, true);
});

test('calls from anything but a window of the app are refused', async (t) => {
  const env = setup(t);
  await env.make().start();
  const stranger = fakeWindow(9);
  for (const channel of env.handlers.keys()) {
    await assert.rejects(async () => env.handlers.get(channel)({ sender: stranger }, {}), channel);
  }
});

test('2-minute QR pairing goes only to requesting window, never logs secrets, and cancels on close/reload/hide/expiry', async (t) => {
  const { env } = await enabledEnv(t);
  const other = fakeWindow(2);
  env.windows.push(other);

  const { state } = await env.call('phone:newCode');
  assert.ok(state.pairing);
  assert.match(state.pairing.qr, /^<svg/);
  const secret = Buffer.from(scan(state.pairing.url).pairingSecret).toString('base64url');
  assert.equal(state.pairing.until, env.time + PHONE_LIMITS.codeMs);
  assert.equal((await env.state(other)).pairing, null);

  // Other window cancelling does not disturb owner's pairing
  await env.call('phone:cancelCode', undefined, other);
  assert.ok((await env.state()).pairing);

  // C-LOGGING: no invitation URL or pairing secret in logs or other window
  assert.ok(!JSON.stringify(other.sent).includes(secret));
  assert.ok(!env.lines.join('\n').includes(secret));

  // Cancel explicitly
  const cancelled = await env.call('phone:cancelCode');
  assert.equal(cancelled.state.pairing, null);

  // Window destroy / reload / hide / expiry all clear pairing
  for (const trigger of [
    () => env.window.emit('destroyed'),
    () => env.window.emit('did-start-loading'),
    async () => { env.window.visible = false; await env.phone.tick(); env.window.visible = true; },
    async () => { env.time += PHONE_LIMITS.codeMs + 1; await env.phone.tick(); }
  ]) {
    const made = await env.call('phone:newCode');
    assert.ok(made.state.pairing);
    await trigger();
    assert.equal((await env.state()).pairing, null);
  }
});

test('pairing confirmation, suggestedName, View-only default, decline, rename, remove, and replaceId at 5-phone cap', async (t) => {
  const { env, relay } = await enabledEnv(t);

  // Decline flow
  let qr = await env.call('phone:newCode');
  const declinedPhone = createPhoneHarness(t, relay.relayOrigin);
  await declinedPhone.pairFromUrl(qr.state.pairing.url);
  const wDecline = await until('waiting for decline', async () => (await env.state()).waiting);
  assert.equal(wDecline.suggestedName, 'iPhone');
  assert.equal((await env.state()).pairing, null);
  await env.call('phone:decline', { request: wDecline.request });
  assert.equal((await env.state()).waiting, null);
  await until('declined phone notified', () => declinedPhone.view().pairing?.step === 'failed');

  // Pair 5 phones up to the cap; verify suggestedName increments and View-only default
  const phones = [];
  for (let i = 1; i <= PHONE_LIMITS.phones; i++) {
    qr = await env.call('phone:newCode');
    const p = createPhoneHarness(t, relay.relayOrigin);
    await p.pairFromUrl(qr.state.pairing.url);
    const w = await until(`waiting ${i}`, async () => (await env.state()).waiting);
    assert.equal(w.suggestedName, i === 1 ? 'iPhone' : `iPhone ${i}`);
    const confirmed = await env.call('phone:confirm', { request: w.request, name: w.suggestedName });
    assert.equal(confirmed.error, undefined);
    const row = confirmed.state.phones.find((x) => x.name === w.suggestedName);
    assert.deepEqual(row.can, []);
    await p.waitConnected();
    phones.push({ id: row.id, harness: p });
  }

  // Pair a 6th phone replacing phones[0] via replaceId
  qr = await env.call('phone:newCode');
  const replacement = createPhoneHarness(t, relay.relayOrigin);
  await replacement.pairFromUrl(qr.state.pairing.url);
  const w6 = await until('waiting 6', async () => (await env.state()).waiting);
  const replaced = await env.call('phone:confirm', {
    request: w6.request,
    name: 'New iPhone',
    replaceId: phones[0].id
  });
  assert.equal(replaced.error, undefined);
  assert.equal(replaced.state.phones.length, PHONE_LIMITS.phones);
  assert.equal(replaced.state.phones.some((p) => p.id === phones[0].id), false);
  await replacement.waitConnected();
  await until('replaced phone disconnected', () => phones[0].harness.view().link !== 'connected');

  // Rename and remove
  const targetId = replaced.state.phones[0].id;
  const renamed = await env.call('phone:rename', { id: targetId, name: 'Work Phone' });
  assert.equal(renamed.state.phones.find((p) => p.id === targetId).name, 'Work Phone');
  const removed = await env.call('phone:remove', { id: targetId });
  assert.equal(removed.state.phones.some((p) => p.id === targetId), false);
});

test('a pairing that failed is told to the windows with the phone it replaced, until the next code', async (t) => {
  let refuse = false;
  const { env, relay } = await enabledEnv(t, {
    fetch: async (url, init) => (refuse && String(url).endsWith('/v1/tickets') && JSON.parse(init.body).role === 'phone'
      ? new Response('{}', { status: 503 })
      : fetch(url, init))
  });
  const ask = async () => {
    const qr = await env.call('phone:newCode');
    assert.equal(qr.state.pairingFailed, undefined);
    const phone = createPhoneHarness(t, relay.relayOrigin);
    await phone.pairFromUrl(qr.state.pairing.url);
    return { phone, waiting: await until('the phone waits', async () => (await env.state()).waiting) };
  };
  const old = await ask();
  const { state } = await env.call('phone:confirm', { request: old.waiting.request, name: 'Old Phone' });
  await old.phone.waitConnected();

  refuse = true;
  const next = await ask();
  await env.call('phone:confirm', { request: next.waiting.request, name: 'New Phone', replaceId: state.phones[0].id });
  const told = await until('the windows are told', () => env.window.sent.map(([, s]) => s ?? {}).find((s) => s.pairingFailed));
  assert.deepEqual(told.pairingFailed, { replaced: ['Old Phone'] });
  assert.deepEqual(told.phones, []);
  await env.call('phone:disable');
  assert.deepEqual((await env.state()).pairingFailed, { replaced: ['Old Phone'] });

  refuse = false;
  await env.call('phone:enable');
  const again = await ask();
  const paired = await env.call('phone:confirm', { request: again.waiting.request, name: 'New Phone' });
  await again.phone.waitConnected();
  assert.equal(paired.state.pairingFailed, undefined);
});

test('a code that a phone used up without pairing goes off the screen, and the windows are told, until the next code', async (t) => {
  const { env, relay } = await enabledEnv(t);
  const qr = await env.call('phone:newCode');
  // The chip signs something else than it was given.
  const phone = createPhoneHarness(t, relay.relayOrigin, {
    keys: { ...HARDWARE, signIdentity: (id) => HARDWARE.signIdentity(id, new Uint8Array([1])) }
  });
  await phone.ask(qr.state.pairing.url);
  const told = await until('the windows are told', () => env.window.sent.map(([, s]) => s ?? {}).find((s) => s.pairingFailed));
  assert.deepEqual([told.pairing, told.waiting, told.pairingFailed], [null, null, { replaced: [], codeUsed: true }]);
  const again = await env.call('phone:newCode');
  assert.ok(again.state.pairing.url);
  assert.equal(again.state.pairingFailed, undefined);
});

/** A phone that takes the code and then never sends its keys. */
function silentPhone(t, relayOrigin) {
  const phone = { signing: false };
  phone.harness = createPhoneHarness(t, relayOrigin, {
    keys: { ...HARDWARE, signIdentity: () => { phone.signing = true; return new Promise(() => {}); } }
  });
  return phone;
}

test('a code used just before its time was up, and whose keys never came, is said to have been used', async (t) => {
  const { env, relay } = await enabledEnv(t);
  const { state } = await env.call('phone:newCode');
  const phone = silentPhone(t, relay.relayOrigin);
  await phone.harness.ask(state.pairing.url);
  await until('the phone has the answer', () => phone.signing);
  env.time += PHONE_LIMITS.codeMs + 1;
  await env.phone.tick();
  const after = await env.state();
  assert.deepEqual([after.pairing, after.waiting, after.pairingFailed], [null, null, { replaced: [], codeUsed: true }]);
});

/** Uses the code up: the chip signs something else than it was given. Ends once the windows have been told. */
async function useUp(t, env, relayOrigin, url) {
  const phone = createPhoneHarness(t, relayOrigin, {
    keys: { ...HARDWARE, signIdentity: (id) => HARDWARE.signIdentity(id, new Uint8Array([1])) }
  });
  env.window.sent.length = 0;
  await phone.ask(url);
  await until('the windows are told', () => env.window.sent.some(([, s]) => s?.pairingFailed?.codeUsed));
}

test('a new code that is used up while its picture is being drawn isn\'t shown', async (t) => {
  const { env, relay } = await enabledEnv(t);
  const QRCode = require('qrcode');
  const draw = QRCode.toString.bind(QRCode);
  t.mock.method(QRCode, 'toString', async (text, options) => {
    await useUp(t, env, relay.relayOrigin, text);
    return draw(text, options);
  });
  const { state } = await env.call('phone:newCode');
  assert.deepEqual([state.pairing, state.pairingFailed], [null, { replaced: [], codeUsed: true }]);
});

test('a new code doesn\'t start with what was said of the one before it', async (t) => {
  let during = null;
  const { env, relay } = await enabledEnv(t, {
    fetch: async (url, init) => {
      if (during && String(url).endsWith('/v1/tickets') && JSON.parse(init.body).role === 'pair') await during();
      return fetch(url, init);
    }
  });
  const first = await env.call('phone:newCode');
  during = async () => { during = null; await useUp(t, env, relay.relayOrigin, first.state.pairing.url); };
  const { state } = await env.call('phone:newCode');
  assert.ok(state.pairing.url);
  assert.notEqual(state.pairing.url, first.state.pairing.url);
  assert.equal(state.pairingFailed, undefined);
});

test('quitting while a phone is being let in leaves no phone behind that has no credentials', async (t) => {
  let asked = false;
  const { env, relay } = await enabledEnv(t, {
    fetch: (url, init) => {
      if (!String(url).endsWith('/v1/tickets') || JSON.parse(init.body).role !== 'phone') return fetch(url, init);
      asked = true;
      return new Promise(() => {});
    }
  });
  const { state } = await env.call('phone:newCode');
  await createPhoneHarness(t, relay.relayOrigin).pairFromUrl(state.pairing.url);
  const waiting = await until('the phone waits', async () => (await env.state()).waiting);
  await env.call('phone:confirm', { request: waiting.request, name: 'Phone' });
  await until('its ticket is asked for', () => asked);
  assert.equal(env.store().list().length, 1);
  void env.phone.stop('quit');
  assert.deepEqual(env.store().list(), []);
});

test('phone:reset rotates relay, deletes phones/keys/files, and turns access off', async (t) => {
  const { env, relay } = await enabledEnv(t);
  const qr = await env.call('phone:newCode');
  const phone = createPhoneHarness(t, relay.relayOrigin);
  await phone.pairFromUrl(qr.state.pairing.url);
  const w = await until('waiting', async () => (await env.state()).waiting);
  await env.call('phone:confirm', { request: w.request, name: 'Phone 1' });
  await phone.waitConnected();

  fs.writeFileSync(path.join(env.dir, 'secrets.json.unreadable-1'), 'old');
  fs.mkdirSync(path.join(env.dir, 'secrets.json.unreadable-2', 'x'), { recursive: true });

  const { state, error } = await env.call('phone:reset');
  assert.equal(error, undefined);
  assert.deepEqual([state.on, state.registered, state.relayStatus, state.phones], [false, false, 'off', []]);
  const store = env.store();
  assert.deepEqual([store.list(), store.keys()], [[], {}]);
  assert.deepEqual(fs.readdirSync(env.dir).sort(), ['secret-store.key', 'secrets.json']);
  await until('phone closed on reset', () => phone.view().link !== 'connected');
});

/** Phone access on with a phone paired, and `net.answer` for what the relay says to a reset. */
async function resettable(t) {
  const net = { answer: null, resets: [] };
  const { env, relay } = await enabledEnv(t, {
    fetch: (url, init) => {
      if (!String(url).includes('/v1/reset')) return fetch(url, init);
      net.resets.push([String(url), init.headers.Authorization]);
      return net.answer ? net.answer() : fetch(url, init);
    }
  });
  const phone = await connectedPhone(t, env, relay, 'Old');
  assert.equal((await env.call('phone:permit', { id: phone.id, can: ['command'] })).error, undefined);
  const { routeId, desktopToken } = env.phone.store().keys().relay;
  return { env, relay, net, phone, old: { routeId, desktopToken } };
}
const status = (code, headers) => async () => new Response('{}', { status: code, headers });

for (const [what, answer] of [
  ['offline', async () => { throw new Error('offline'); }], ['429', status(429)], ['500', status(500)]
]) {
  test(`a full reset holds at once with the relay ${what}, and the relay is told after a restart`, async (t) => {
    const { env, net, phone, old } = await resettable(t);
    net.answer = answer;
    const { state, error } = await env.call('phone:reset');
    assert.equal(error, undefined);
    assert.deepEqual([state.on, state.registered, state.phones, state.reset], [false, false, [], 'untold']);
    await until('the phone is removed', () => phone.view().link === 'removed');
    const raw = fs.readdirSync(env.dir).map((f) => fs.readFileSync(path.join(env.dir, f), 'utf8')).join();
    assert.ok(!raw.includes(old.routeId) && !raw.includes(old.desktopToken), 'sealed');

    await env.phone.stop('quit');
    net.answer = null;
    const before = net.resets.length;
    await env.make().start();
    await until('the relay was told', () => env.store().pendingResets().length === 0);
    assert.equal(net.resets.length, before + 1);
    assert.deepEqual([net.resets.at(-1)[0].includes(old.routeId), net.resets.at(-1)[1]], [true, `Bearer ${old.desktopToken}`]);
    assert.deepEqual(fs.readdirSync(env.dir).sort(), ['secret-store.key', 'secrets.json']);
    assert.equal((await env.state()).reset, undefined);
  });
}

test('quitting while the relay is told of a full reset: it is told at the next start, and nothing is noted after that', async (t) => {
  const { env, net, old } = await resettable(t);
  const marker = path.join(env.dir, 'reset-owed');
  let noted;
  net.answer = () => { noted = fs.existsSync(marker); return new Promise(() => {}); };
  void env.call('phone:reset');
  await until('the relay is asked', () => net.resets.length === 1);
  assert.equal(noted, true, 'noted before the relay is asked');
  await env.phone.stop('quit');
  assert.equal(env.store().pendingResets().length, 1);

  net.answer = null;
  await env.make().start();
  await until('the relay was told', () => env.store().pendingResets().length === 0);
  assert.equal(net.resets.length, 2);
  assert.equal(net.resets[1][1], `Bearer ${old.desktopToken}`);
  await until('nothing is noted', () => !fs.existsSync(marker));
});

for (const on of [true, false]) {
  test(`a registration of version 2 found with phone access ${on ? 'on: the relay is told of the reset at that start' : 'off: the relay is told once settings are open'}`, async (t) => {
    const { env, net, old } = await resettable(t);
    if (!on) await env.call('phone:disable');
    await env.phone.stop('quit');
    const use = { kind: 'phone' };
    const file = createSealedStore({ secretsFile: path.join(env.dir, 'secrets.json'), keyFile: path.join(env.dir, 'secret-store.key'), cipher: env.host.cipher });
    const value = JSON.parse(file.get('phone:keys', use));
    value.keys.relay.version = 2;
    assert.equal(file.set('phone:keys', use, JSON.stringify(value)).ok, true);

    await env.make().start();
    if (!on) await env.state();
    await until('the relay was told', () => net.resets.length === 1 && env.store().pendingResets().length === 0);
    assert.deepEqual([net.resets[0][0].includes(old.routeId), net.resets[0][1]], [true, `Bearer ${old.desktopToken}`]);
    const state = await env.state();
    assert.deepEqual([state.on, state.registered, state.phones], [false, false, []]);
  });
}

/** From the next `make` on, a keychain that can refuse, as a person's Deny does, and counts how often it was asked then. */
function refusable(env) {
  const { cipher } = env.host;
  /** `refuses`: true for good, or how many times. */
  const keychain = { refuses: false, asked: 0 };
  const ask = (work) => {
    if (!keychain.refuses) return work();
    if (keychain.refuses !== true) keychain.refuses--;
    keychain.asked++;
    throw new Error('denied');
  };
  env.host.cipher = () => ({ available: () => true, encrypt: (x) => ask(() => cipher().encrypt(x)), decrypt: (b) => ask(() => cipher().decrypt(b)) });
  return keychain;
}

for (const access of ['off', 'on']) {
  test(`with a reset owed, phone access ${access} and the keychain refusing, a start asks it once, and again only when phone settings are opened`, async (t) => {
    const { env, net } = await resettable(t);
    net.answer = status(500);
    await env.call('phone:reset');
    if (access === 'on') assert.equal((await env.call('phone:enable')).error, undefined);
    await env.phone.stop('quit');
    const before = net.resets.length;
    const keychain = refusable(env);
    keychain.refuses = true;
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    await env.make().start();
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(600_000);
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.reset();
    assert.equal(keychain.asked, 1);
    assert.equal(net.resets.length, before);

    keychain.refuses = false;
    net.answer = null;
    await env.state();
    await until('the relay was told', () => env.store().pendingResets().length === 0);
    assert.equal(net.resets.length, before + 1);
  });
}

const second = (env) => {
  const window = fakeWindow(2);
  env.windows.push(window);
  return window;
};

test('a keychain that refuses is asked once at a start and once per wake, whatever two windows, ticks and approvals look at', async (t) => {
  const { env } = await enabledEnv(t);
  const other = second(env);
  await env.phone.stop('quit');
  const keychain = refusable(env);
  keychain.refuses = true;
  const looks = async () => {
    for (const window of env.windows) assert.equal((await env.call('phone:glance', undefined, window)).problem, true);
    for (let i = 0; i < 5; i++) await env.phone.tick();
    env.phone.approvals.paired();
    env.phone.approvals.reach();
  };
  await env.make().start();
  await looks();
  assert.equal(keychain.asked, 1, 'at the start');
  for (const window of env.windows) assert.equal(window.last()?.error, 'no-sealing');

  for (const wake of [1, 2]) {
    env.phone.suspend();
    await env.phone.resume();
    await looks();
    assert.equal(keychain.asked, 1 + wake, `wake ${wake}`);
  }

  assert.equal((await env.state(other)).sealing, 'no-sealing');
  await env.call('phone:record');
  await looks();
  assert.equal(keychain.asked, 4, 'phone settings are opened');
  assert.equal((await env.call('phone:enable')).error, 'no-sealing');
  await looks();
  assert.equal(keychain.asked, 5, 'phone access is turned on');

  keychain.refuses = false;
  await env.state(other);
  await until('both windows are told', () => env.windows.every((w) => w.last()?.relayStatus === 'connected' && !w.last().error));
});

test('a wake that the keychain refuses tells both windows after one ask, with a relay that ran before', async (t) => {
  const { env } = await enabledEnv(t);
  const other = second(env);
  await env.phone.stop('quit');
  const keychain = refusable(env);
  await env.make().start();
  await until('connected', async () => (await env.state()).relayStatus === 'connected');
  env.phone.suspend();
  keychain.refuses = true;
  await env.phone.resume();
  for (let i = 0; i < 5; i++) await env.phone.tick();
  for (const window of env.windows) {
    assert.equal(window.last()?.error, 'no-sealing');
    assert.equal((await env.call('phone:glance', undefined, window)).problem, true);
  }
  assert.equal(keychain.asked, 1);

  keychain.refuses = false;
  await env.state(other);
  await until('connected again', () => env.windows.every((w) => w.last()?.relayStatus === 'connected' && !w.last().error));
});

test('a keychain that refuses while phone access runs is asked once, and opening phone settings connects again', async (t) => {
  const { env } = await enabledEnv(t);
  second(env);
  await env.phone.stop('quit');
  const keychain = refusable(env);
  const sockets = [];
  env.host.connectSocket = (...args) => { sockets.push(connectRelaySocket(...args)); return sockets.at(-1); };
  await env.make().start();
  await until('connected', async () => (await env.state()).relayStatus === 'connected');
  keychain.refuses = true;
  for (let i = 0; i < 5; i++) await env.phone.tick();
  for (const window of env.windows) assert.equal((await env.call('phone:glance', undefined, window)).problem, true);
  assert.equal(keychain.asked, 1);
  // The relay's connection is lost meanwhile, and coming back needs the store.
  sockets[0].terminate();
  await wait(3_000);
  assert.deepEqual([keychain.asked, sockets.length], [1, 1]);

  keychain.refuses = false;
  await env.state();
  await until('connected again', () => sockets.length === 2 && env.window.last()?.relayStatus === 'connected');
  assert.equal(env.window.last().error, undefined);
});

test('a keychain that locks while the relay is still owed a reset is asked once more, not every minute', async (t) => {
  const { env, net } = await resettable(t);
  net.answer = status(500);
  await env.call('phone:reset');
  await env.phone.stop('quit');
  const keychain = refusable(env);
  const before = net.resets.length;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await env.make().start();
  for (let i = 0; net.resets.length === before && i < 500; i++) await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  keychain.refuses = true;
  for (let minute = 0; minute < 5; minute++) {
    t.mock.timers.tick(60_000);
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  }
  t.mock.timers.reset();
  assert.equal(keychain.asked, 1);
  assert.equal(net.resets.length, before + 1);
});

/** What takes something away: how it is asked for, and whether a store shows that it is gone. */
const TAKEN = {
  'a removal': { ask: (env, id) => env.call('phone:remove', { id }), gone: (store, id) => !store.get(id) && store.keys().relay !== undefined },
  'a permission cut': { ask: (env, id) => env.call('phone:permit', { id, can: [] }), gone: (store, id) => store.get(id)?.can.length === 0 },
  'a full reset': { ask: (env) => env.call('phone:reset'), gone: (store, id) => !store.get(id) && Object.keys(store.keys()).length === 0 }
};

/** Phone access runs with one phone that may command. */
async function takeable(t) {
  const { env, relay } = await enabledEnv(t);
  await env.phone.stop('quit');
  const keychain = refusable(env);
  await env.make().start();
  await until('connected', async () => (await env.state()).relayStatus === 'connected');
  const store = env.phone.store();
  store.newInvitation('A'.repeat(43), 'en');
  const { request } = store.beginCandidate({ publicKey: randomBytes(32).toString('base64url'), kind: 'ios', verificationCode: '123456', keys: keySet() });
  const { id } = store.confirm(request, 'Phone');
  assert.equal((await env.call('phone:permit', { id, can: ['command'] })).error, undefined);
  const ticks = async () => { for (let i = 0; i < 5; i++) await env.phone.tick(); };
  return { env, relay, keychain, id, ticks };
}

for (const [what, { ask, gone }] of Object.entries(TAKEN)) {
  test(`${what} that the keychain refused once is saved after a minute, and holds after a restart`, async (t) => {
    const { env, keychain, id, ticks } = await takeable(t);
    keychain.refuses = 1;
    const answer = await ask(env, id);
    assert.deepEqual([answer.error, answer.state.error], ['not-saved', 'not-saved']);
    env.time += 59_999;
    await ticks();
    assert.equal(gone(env.store(), id), false, 'not yet');
    assert.equal((await env.call('phone:glance')).problem, true);
    env.time += 1;
    await ticks();
    assert.equal(gone(env.store(), id), true, 'saved');
    assert.notEqual(env.window.last().error, 'not-saved');

    // Nothing else is asked for because of it, and there is nothing left to save at quit.
    keychain.refuses = true;
    env.time += 600_000;
    await ticks();
    await env.phone.stop('quit');
    assert.equal(keychain.asked, 1);
    keychain.refuses = false;
    await env.make().start();
    assert.equal(gone(env.phone.store(), id), true, 'after a restart');
    assert.equal((await env.state()).on, what !== 'a full reset');
  });

  test(`${what} that the keychain refused once is saved by quitting at once`, async (t) => {
    const { env, keychain, id } = await takeable(t);
    keychain.refuses = 1;
    assert.equal((await ask(env, id)).error, 'not-saved');
    await env.phone.stop('quit');
    await env.make().start();
    assert.equal(gone(env.phone.store(), id), true);
  });

  test(`${what} is tried once a minute at most with a keychain that refuses for good, and once at a wake and at quit`, async (t) => {
    const { env, keychain, id, ticks } = await takeable(t);
    keychain.refuses = true;
    assert.equal((await ask(env, id)).error, 'not-saved');
    assert.equal(keychain.asked, 1);
    for (let minute = 1; minute <= 3; minute++) {
      env.time += 59_999;
      await ticks();
      assert.equal(keychain.asked, minute);
      env.time += 1;
      await ticks();
      assert.equal(keychain.asked, minute + 1);
    }
    assert.equal(env.window.last().error, 'not-saved');

    env.phone.suspend();
    env.time += 600_000;
    await ticks();
    assert.equal(keychain.asked, 4, 'asleep');
    await env.phone.resume();
    await ticks();
    assert.equal(keychain.asked, 5, 'at the wake');
    await env.phone.stop('quit');
    assert.equal(keychain.asked, 6, 'at quit');
  });
}

test('with phone access turned off too, a removal the keychain refused is still saved without the person', async (t) => {
  const { env, keychain, id } = await takeable(t);
  keychain.refuses = true;
  await env.call('phone:remove', { id });
  await env.call('phone:disable');
  keychain.refuses = false;
  env.time += 60_000;
  await until('saved by the timer', () => !env.store().get(id));
});

test('a full reset the keychain refused is finished when phone settings are opened, and never undoes a later Enable', async (t) => {
  for (const next of ['state', 'enable']) {
    const { env, keychain, id, ticks } = await takeable(t);
    keychain.refuses = 1;
    await env.call('phone:reset');
    if (next === 'state') {
      const state = await env.state();
      assert.deepEqual([state.error, state.reset !== undefined], [undefined, true]);
      assert.deepEqual(env.store().keys(), {});
      continue;
    }
    assert.equal((await env.call('phone:enable')).error, undefined);
    env.time += 60_000;
    await ticks();
    const state = await env.state();
    assert.deepEqual([state.on, state.registered, state.phones, state.error], [true, true, [], undefined]);
    assert.equal(env.store().get(id), undefined);
  }
});

/** From its `from`th ask on, the keychain refuses, until `from` is Infinity. */
function refusableFrom(env) {
  const { cipher } = env.host;
  const keychain = { asked: 0, from: Infinity };
  const ask = (work) => {
    if (++keychain.asked >= keychain.from) throw new Error('denied');
    return work();
  };
  env.host.cipher = () => ({ available: () => true, encrypt: (x) => ask(() => cipher().encrypt(x)), decrypt: (b) => ask(() => cipher().decrypt(b)) });
  return keychain;
}

for (const [what, from] of [['start', 4], ['start', 8], ['enable', 7], ['enable', 11]]) {
  test(`a keychain that refuses from ask ${from} of ${what === 'start' ? 'a start' : 'turning phone access on'} leaves an error, and opening phone settings connects`, async (t) => {
    const { env } = await enabledEnv(t);
    await env.phone.stop('quit');
    const keychain = refusableFrom(env);
    env.make();
    if (what === 'enable') {
      await env.phone.start();
      await env.call('phone:disable');
    }
    Object.assign(keychain, { asked: 0, from });
    if (what === 'start') await env.phone.start();
    else await env.call('phone:enable');
    for (let i = 0; i < 3; i++) await env.phone.tick();
    assert.ok(keychain.asked >= from, 'it refused');
    assert.equal(env.window.last().error, 'no-sealing');

    keychain.from = Infinity;
    await env.state();
    await until('connected', () => env.window.last().relayStatus === 'connected' && !env.window.last().error);
  });
}

test('after an untold reset phone access can be turned on again, and the old route is still told', async (t) => {
  const { env, relay, net, old } = await resettable(t);
  net.answer = status(500);
  assert.equal((await env.call('phone:reset')).state.reset, 'untold');
  const on = await env.call('phone:enable');
  assert.deepEqual([on.error, on.state.on, on.state.reset], [undefined, true, 'untold']);
  assert.notEqual(env.phone.store().keys().relay.routeId, old.routeId);
  await connectedPhone(t, env, relay, 'New');
  // A route the relay doesn't know has nothing left to reset.
  net.answer = status(404);
  await env.phone.stop('quit');
  await env.make().start();
  await until('no longer owed', () => env.store().pendingResets().length === 0);
  assert.deepEqual(env.store().list().map((p) => p.name), ['New']);
});

test('a full reset the relay has had says that it is done, until phone access is on again', async (t) => {
  const { env } = await resettable(t);
  assert.equal((await env.call('phone:reset')).state.reset, 'done');
  assert.equal((await env.call('phone:enable')).state.reset, undefined);
});

test('a full reset while an older one is being told again is still told', async (t) => {
  const { env, net } = await resettable(t);
  net.answer = status(500);
  await env.call('phone:reset');
  assert.equal((await env.call('phone:enable')).error, undefined);
  await env.phone.stop('quit');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release;
  net.answer = () => new Promise((resolve) => { release = () => resolve(new Response('{}')); });
  void env.make().start();
  for (let i = 0; !release && i < 500; i++) await new Promise((resolve) => setImmediate(resolve));
  net.answer = null;
  const { state } = await env.call('phone:reset');
  assert.equal(state.reset, 'untold');
  release();
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(60_000);
  t.mock.timers.reset();
  await until('both were told', () => env.store().pendingResets().length === 0);
  assert.equal((await env.state()).reset, 'done');
});

test('forget tells the relay once, and leaves nothing to try again', async (t) => {
  const { env, net } = await resettable(t);
  let there;
  net.answer = async () => { there = fs.existsSync(env.dir); throw new Error('offline'); };
  await env.phone.forget();
  assert.deepEqual([net.resets.length, there, fs.existsSync(env.dir)], [1, false, false]);
  await env.make().start();
  await env.state();
  await wait(50);
  assert.deepEqual([net.resets.length, fs.existsSync(env.dir)], [1, false]);
});

test('a secrets file the system won\'t open has its own error, and only a full reset gets past it', { skip: process.platform === 'win32' || process.getuid() === 0 }, async (t) => {
  const { env } = await enabledEnv(t);
  await env.phone.stop('quit');
  const file = path.join(env.dir, 'secrets.json');
  fs.chmodSync(file, 0);
  await env.make().start();
  const state = await env.state();
  assert.deepEqual([state.sealing, state.error, state.registered], ['unreadable', 'unreadable', false]);
  await env.call('phone:disable');
  assert.equal((await env.call('phone:enable')).error, 'unreadable');
  assert.ok(fs.existsSync(file));

  env.sealing = false;
  assert.equal((await env.call('phone:reset')).error, 'not-saved');
  assert.ok(fs.existsSync(file), 'a locked keyring leaves the file');
  env.sealing = true;

  const reset = await env.call('phone:reset');
  assert.deepEqual([reset.error, reset.state.sealing, reset.state.error, reset.state.on], [undefined, 'ready', undefined, false]);
  const aside = () => fs.readdirSync(env.dir).filter((f) => f.startsWith('secrets.json.set-aside-')).length;
  assert.equal(aside(), 1);
  await env.call('phone:reset');
  assert.equal(aside(), 1, 'a later reset keeps it');
  assert.equal((await env.call('phone:enable')).error, undefined);
});

const connectRelaySocket = (url, headers) => Object.assign(new WebSocket(url, { headers }), { binaryType: 'arraybuffer' });
const held = { skip: process.platform === 'win32' || process.getuid() === 0 };
for (const [why, options, block] of [
  ['unreadable', held, (env) => {
    fs.chmodSync(path.join(env.dir, 'secrets.json'), 0);
    return () => fs.chmodSync(path.join(env.dir, 'secrets.json'), 0o600);
  }],
  ['no-sealing', {}, (env) => {
    env.sealing = false;
    return () => { env.sealing = true; };
  }]
]) {
  /** Phone access is on, and at this start the store can't be opened. */
  const blocked = async (t, over) => {
    const { env } = await enabledEnv(t, over);
    await env.phone.stop('quit');
    const open = block(env);
    await env.make().start();
    assert.equal((await env.state()).error, why);
    return { env, open };
  };

  test(`${why}: opening phone settings starts the relay once the store can be opened`, options, async (t) => {
    let sockets = 0;
    const { env, open } = await blocked(t, {
      connectSocket: (...args) => { sockets++; return connectRelaySocket(...args); }
    });
    const before = sockets;
    await env.state();
    await wait(50);
    assert.equal(sockets, before, 'not while it still cannot be opened');

    open();
    await env.phone.tick();
    await env.call('phone:glance');
    await wait(50);
    assert.equal(sockets, before, 'nothing starts by itself');

    env.window.sent.length = 0;
    const [first] = await Promise.all([env.state(), env.state(), env.state()]);
    assert.equal(first.error, why, 'the answer does not wait for the relay');
    await until('the windows are told', () => env.window.last()?.relayStatus === 'connected');
    assert.equal(env.window.last().error, undefined);
    assert.equal(sockets, before + 1);
  });

  test(`${why}: turning phone access off and on starts the relay once the store can be opened`, options, async (t) => {
    const { env, open } = await blocked(t);
    open();
    const off = await env.call('phone:disable');
    assert.deepEqual([off.error, off.state.error, off.state.on], [undefined, undefined, false]);
    await env.state();
    await wait(50);
    assert.deepEqual([(await env.state()).on, (await env.state()).relayStatus], [false, 'off'], 'no retry while off');
    const on = await env.call('phone:enable');
    assert.deepEqual([on.error, on.state.error], [undefined, undefined]);
    await until('connected', async () => (await env.state()).relayStatus === 'connected');
  });

  test(`${why}: waking the computer clears the error, or has it when the store can't be opened then`, options, async (t) => {
    const { env, open } = await blocked(t);
    env.phone.suspend();
    open();
    await env.phone.resume();
    await until('connected', async () => (await env.state()).relayStatus === 'connected');
    assert.equal((await env.state()).error, undefined);
    if (why === 'unreadable') return; // Once read, the file isn't read again.

    env.phone.suspend();
    const again = block(env);
    await env.phone.resume();
    assert.equal((await env.state()).error, why);
    again();
    await env.state();
    await until('connected again', async () => (await env.state()).relayStatus === 'connected');
    assert.equal((await env.state()).error, undefined);
  });
}

test('unreadable: a title bar, a tick and telling the windows leave the store alone', held, async (t) => {
  const { env } = await enabledEnv(t);
  second(env);
  await env.phone.stop('quit');
  fs.chmodSync(path.join(env.dir, 'secrets.json'), 0);
  const { cipher } = env.host;
  let used = 0;
  env.host.cipher = () => { used++; return cipher(); };
  await env.make().start();
  const atStart = used;
  const looks = async () => {
    for (const window of env.windows) assert.equal((await env.call('phone:glance', undefined, window)).problem, true);
    await env.phone.tick();
    for (const window of env.windows) assert.equal(window.last()?.error, 'unreadable');
  };
  await looks();
  assert.equal(used, atStart);
  env.phone.suspend();
  await env.phone.resume();
  await looks();
  assert.ok(used <= 2 * atStart, 'a wake looks no more often than a start');
});

test('phone.forget removes everything locally even if sealing is unavailable', async (t) => {
  const { env } = await enabledEnv(t);
  await env.phone.stop('quit');
  env.sealing = false;
  const phone = env.make();
  await phone.start();
  await phone.forget();
  assert.equal(fs.existsSync(env.dir), false);
});

test('forget leaves nothing of files the system won\'t open, before or after a full reset', { skip: process.platform === 'win32' || process.getuid() === 0 }, async (t) => {
  for (const name of ['secrets.json', 'secret-store.key']) {
    for (const order of ['reset, forget', 'forget, reset']) {
      const { env } = await enabledEnv(t);
      await env.phone.stop('quit');
      fs.chmodSync(path.join(env.dir, name), 0);
      const phone = env.make();
      await phone.start();
      const aside = () => (fs.existsSync(env.dir) ? fs.readdirSync(env.dir) : []).filter((f) => f.includes('.set-aside-'));
      if (order === 'reset, forget') {
        assert.equal((await env.call('phone:reset')).error, undefined);
        assert.ok(aside().length > 0, name);
      }
      await phone.forget();
      assert.equal(fs.existsSync(env.dir), false, `${name}: ${order}`);
      if (order === 'forget, reset') {
        assert.equal((await env.call('phone:reset')).error, undefined);
        assert.deepEqual(aside(), [], name);
        const store = env.store();
        assert.deepEqual([store.list(), store.keys()], [[], {}]);
      }
    }
  }
});

test('an off that could not be saved is retried on disable, tick, or quit', async (t) => {
  for (const again of ['disable', 'tick', 'quit']) {
    const { env } = await enabledEnv(t);
    const file = path.join(env.dir, 'office.json');
    const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).on;
    fs.mkdirSync(path.join(`${file}.tmp`, 'x'), { recursive: true });
    const off = await env.call('phone:disable');
    assert.deepEqual([off.error, off.state.on, off.state.error, saved()], ['not-saved', false, 'not-saved', true], again);
    fs.rmSync(`${file}.tmp`, { recursive: true });
    if (again === 'disable') await env.call('phone:disable');
    else if (again === 'tick') await env.phone.tick();
    else await env.phone.stop('quit');
    assert.equal(saved(), false, again);
    if (again !== 'quit') assert.equal((await env.state()).error, undefined);
  }
});

test('the app tells the phone which job the bear\'s turn is about', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  const phone = main.slice(main.indexOf('const phone = createPhone({'));
  assert.match(phone.slice(0, phone.indexOf('act: {')), /turn: \(\) => jobs\.turn\(\)/);
});

test('the app\'s reset removes phone access before it starts again', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  const reset = main.slice(main.indexOf("ipcMain.handle('app:resetAll'"));
  const body = reset.slice(0, reset.indexOf('app.relaunch()'));
  assert.match(body, /await phone\.forget\(\)/);
});

test('the app\'s own Escape is not typed where a request waits, and is tried again later', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  assert.match(read('src/main/index.ts'), /if \(agentId && wake === false && data === '\\x1b' && approvals\.holdsInput\(agentId\)\) return \{ ok: false, error: 'held' \};\s+if \(agentId\) approvals\.noteKeys/);
  assert.match(read('src/renderer/src/hooks/useHive.ts'), /if \(!\(await window\.cth\.writePty\(ptyId, '\\x1b', false\)\)\.ok\) forced\.delete\(head\.id\);/);
});

test('closing a job takes its mail back, and held mail is nudged for again once it is let go', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const main = read('src/main/index.ts');
  assert.match(main, /const takes = jobs\.takenBack\(id\);\s+for \(const agent of Object\.keys\(hive\.registry\(\)\.agents\)\) \{\s+const mail = new Set\(hive\.inbox\(agent\)\.filter\(takes\)\.map\(\(m\) => m\.id\)\);\s+hive\.settleInbox\(agent, Number\.POSITIVE_INFINITY, mail, 'job-closed'\);/);
  assert.match(main, /ipcMain\.handle\('hive:wakeHeld', [^\n]*onlyWaits\(id\)/);
  assert.match(main, /if \(jobs\.holds\(agentId\)\) workerWake\.unannounce\(agentId\);/);
  assert.match(main, /behind: \(\) => jobs\.behind\(\)/);
  assert.match(read('src/renderer/src/hooks/useHive.ts'), /if \(await window\.cth\.hiveWakeHeld\(a\.id\)\) \{ delete nudged\.current\[a\.id\]; continue; \}/);
});

test('the app feeds a turn\'s end to the jobs, and sends a phone\'s reply to the bear', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  assert.match(main, /setJobs\(\(agentId, event, prompt, source, tool, end\) => jobs\.onHook\(agentId, event, prompt, source, tool, end\)\)/);
  assert.match(main, /resting: \(agent\) => !switchClear\.background\.open\(agent\) && !workerWake\.waitsOnPerson\(agent\) && !readyMail\(agent\)\.length/);
  assert.match(main, /reply: \(job, text\) => \{[\s\S]{0,300}hive\.send\(\{ to: 'god', act: 'inform',[\s\S]{0,200}job: job\.id \}, 'human'\)/);
});

test('relay-09: extra floor rejects phone:permit and other mutating IPC calls without touching store', async (t) => {
  let asked = 0;
  const env = setup(t, { floor: true });
  const cipher = env.host.cipher;
  env.host.cipher = () => { asked++; return cipher(); };
  await env.make().start();

  for (const [channel, arg] of [
    ['phone:permit', { id: 'p1', can: ['command'] }],
    ['phone:confirm', { request: 'r1', name: 'Phone' }],
    ['phone:decline', { request: 'r1' }],
    ['phone:rename', { id: 'p1', name: 'Phone' }],
    ['phone:remove', { id: 'p1' }],
    ['phone:testAlert', { id: 'p1' }],
    ['phone:newCode', undefined],
    ['phone:reset', undefined]
  ]) {
    const res = await env.call(channel, arg);
    assert.equal(res.error, 'floor', channel);
  }
  assert.equal(asked, 0);
  assert.deepEqual(await env.call('phone:record'), []);
});

const subscription = () => ({
  endpoint: 'https://fcm.googleapis.com/fcm/send/made-up', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }
});

/** A phone that is paired and connected, and its ID. */
async function connectedPhone(t, env, relay, name) {
  const { state } = await env.call('phone:newCode');
  const phone = createPhoneHarness(t, relay.relayOrigin);
  await phone.pairFromUrl(state.pairing.url);
  const waiting = await until('waiting', async () => (await env.state()).waiting);
  const confirmed = await env.call('phone:confirm', { request: waiting.request, name });
  await phone.waitConnected();
  phone.id = confirmed.state.phones.find((p) => p.name === name).id;
  /** Said, and taken by the office: messages of one phone are taken in order. */
  phone.alerts = async (kinds) => {
    phone.conn.setAlerts(kinds, subscription());
    await until('alerts taken', async () => (await env.state()).phones.find((p) => p.id === phone.id).alerts.kinds.join() === kinds.join());
  };
  return phone;
}

/** `until` with a check that answers later. */
async function untilTest(env, state) {
  for (let i = 0; i < 500 && (await env.state()).test?.state !== state; i++) await wait(10);
  assert.equal((await env.state()).test?.state, state);
}

test('a test alert is confirmed when its phone opens it, and not when another phone does', async (t) => {
  const sent = [];
  const { env, relay } = await enabledEnv(t, { testAfter: 10, send: async (to, payload) => { sent.push(JSON.parse(payload)); } });
  const mine = await connectedPhone(t, env, relay, 'Mine');
  const other = await connectedPhone(t, env, relay, 'Other');
  await mine.alerts(['decision']);
  await env.call('phone:testAlert', { id: mine.id });
  await untilTest(env, 'sent');
  const alert = sent[0].notification.tag;

  other.conn.openAlert(alert);
  await other.alerts(['decision']);
  assert.equal((await env.state()).test.state, 'sent');
  mine.conn.openAlert(alert);
  await untilTest(env, 'opened');
});

/** A test alert whose send has not answered yet: the phone has it all the same. */
async function testPending(t) {
  const sent = [];
  const answers = {};
  const { env, relay } = await enabledEnv(t, {
    testAfter: 10,
    send: (to, payload) => new Promise((resolve, reject) => {
      sent.push(JSON.parse(payload));
      answers.answered = resolve;
      answers.timedOut = () => reject(new Error('timed out'));
    })
  });
  const mine = await connectedPhone(t, env, relay, 'Mine');
  await mine.alerts(['decision']);
  await env.call('phone:testAlert', { id: mine.id });
  await until('sent', () => sent.length > 0);
  return {
    ...answers,
    state: async () => (await env.state()).test.state,
    open: async () => { mine.conn.openAlert(sent[0].notification.tag); await untilTest(env, 'opened'); },
    settle: () => wait(30)
  };
}

for (const [name, answer] of [['is answered', 'answered'], ['times out', 'timedOut']]) {
  test(`a test alert tapped before its send ${name} has arrived`, async (t) => {
    const env = await testPending(t);
    assert.equal(await env.state(), 'waiting');
    await env.open();
    assert.equal(await env.state(), 'opened');
    env[answer]();
    await env.settle();
    assert.equal(await env.state(), 'opened');
  });
}

test('a test alert tapped after its send timed out has arrived', async (t) => {
  const env = await testPending(t);
  env.timedOut();
  await env.settle();
  assert.equal(await env.state(), 'failed');
  await env.open();
  assert.equal(await env.state(), 'opened');
});

/** A paired phone's alert is on its way to the push service, and the relay can't be reached. */
async function pushInFlight(t) {
  const needs = [];
  const net = { down: false };
  const answers = [];
  const { env, relay } = await enabledEnv(t, {
    fetch: (...args) => (net.down ? Promise.reject(new Error('unreachable')) : fetch(...args)),
    send: () => new Promise((resolve, reject) => answers.push((statusCode) => reject(Object.assign(new Error('gone'), { statusCode }))))
  });
  env.host.view.attention.now = () => ({ agents: {}, needs, people: needs.length });
  const phone = await connectedPhone(t, env, relay, 'Old');
  await phone.alerts(['decision']);
  phone.conn.stop();
  await until('the phone is gone', async () => !(await env.state()).phones[0].connected);
  env.time += 60_000;
  needs.push({ id: 'need-1', kind: 'question', job: 'job-1', since: env.time, reply: true });
  const ticking = env.phone.tick();
  await until('sent', () => answers.length > 0);
  assert.ok(fs.existsSync(path.join(env.dir, 'alerts.json')));
  net.down = true;
  return { env, relay, net, answer: async (status) => { answers[0](status); await ticking; } };
}

for (const status of [404, 410]) {
  test(`a push answered with ${status} after forget, with the relay unreachable, brings no phone file back`, async (t) => {
    const { env, answer } = await pushInFlight(t);
    await env.phone.forget();
    assert.equal(fs.existsSync(env.dir), false);
    await answer(status);
    await env.phone.tick();
    assert.equal(fs.existsSync(env.dir), false);
    const state = await env.state();
    assert.deepEqual([state.on, state.registered, state.phones], [false, false, []]);
    assert.equal(fs.existsSync(env.dir), false);
  });
}

test('after forget with the relay unreachable, phone access can be set up again, and a late push answer leaves it alone', async (t) => {
  const { env, relay, net, answer } = await pushInFlight(t);
  await env.phone.forget();
  net.down = false;
  assert.equal((await env.call('phone:enable')).error, undefined);
  const phone = await connectedPhone(t, env, relay, 'New');
  await phone.alerts(['decision']);
  await answer(410);
  const store = env.store();
  assert.deepEqual(store.list().map((p) => [p.id, p.name, p.alerts]),
    [[phone.id, 'New', { kinds: ['decision'], subscription: subscription(), stopped: false }]]);
  assert.ok(store.keys().relay);
  const box = JSON.parse(fs.readFileSync(path.join(env.dir, 'alerts.json'), 'utf8'));
  assert.deepEqual(Object.keys(box.on), [phone.id]);
});

test('a command still being checked when forget runs, with the relay unreachable, brings no phone file back', async (t) => {
  let release;
  let reached = false;
  const hold = new Promise((resolve) => { release = resolve; });
  const net = { down: false };
  const { env, relay } = await enabledEnv(t, {
    fetch: (...args) => (net.down ? Promise.reject(new Error('unreachable')) : fetch(...args)),
    at: (point) => { if (point === 'save') { reached = true; return hold; } }
  });
  const phone = await connectedPhone(t, env, relay, 'Old');
  assert.equal((await env.call('phone:permit', { id: phone.id, can: ['command'] })).error, undefined);
  phone.conn.send({ t: 'command', id: 'command-1', expires: env.time + 10_000, do: { a: 'tell-bear', text: 'hello' } });
  await until('the command is held', () => reached);
  net.down = true;
  await env.phone.forget();
  release();
  await wait(30);
  assert.equal(fs.existsSync(env.dir), false);
});

// ── Turn off and Remove while something else waits for the relay ─────────────

/**
 * An office whose calls to the relay can be held: `env.hold('/v1/tickets')` leaves the next ones to that path without
 * an answer, and `env.release()` answers them late, as if the relay had only been slow. `env.open()` are the
 * connections to the relay that are open or opening.
 */
async function holdingEnv(t, over = {}) {
  const relay = await startRelay(t);
  const sockets = [];
  let slow;
  let waiting = [];
  const env = setup(t, {
    relayOrigin: relay.relayOrigin,
    fetch: async (url, init) => {
      if (slow && String(url).includes(slow)) await new Promise((resolve) => { waiting.push(resolve); });
      return fetch(url, { ...init, signal: undefined });
    },
    connectSocket: (...args) => {
      const ws = connectRelaySocket(...args);
      sockets.push(ws);
      return ws;
    },
    ...over
  });
  env.open = () => sockets.filter((ws) => ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN).length;
  env.hold = (next) => { slow = next; };
  env.held = (what) => until(what, () => waiting.length > 0);
  env.release = () => {
    slow = undefined;
    for (const answer of waiting.splice(0)) answer();
  };
  t.after(env.release);
  env.savedOn = () => {
    const file = path.join(env.dir, 'office.json');
    return fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).on;
  };
  env.connected = () => until('connected', async () => (await env.state()).relayStatus === 'connected');
  await env.make().start();
  return { env, relay };
}

/** What `asked` answers, though the relay answers nothing meanwhile. Well under the relay's 15 s. */
async function atOnce(what, asked) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} waited for the relay`)), 5_000); });
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Off for the person, off for the next start, and nothing connected underneath. */
async function assertOff(env, what) {
  await wait(50);
  const state = await env.state();
  assert.deepEqual([state.on, state.relayStatus, state.error, env.phone.approvals.on(), env.savedOn(), env.open()],
    [false, 'off', undefined, false, false, 0], what);
}

/** Turning on, held at its registration or at its connection. */
const HELD_ENABLES = [
  ['registers', '/v1/register', async () => {}],
  ['connects', '/v1/tickets', async (env) => {
    await env.call('phone:enable');
    await env.call('phone:disable');
  }]
];

for (const [step, slow, prepare] of HELD_ENABLES) {
  const enabling = async (t) => {
    const { env, relay } = await holdingEnv(t);
    await prepare(env);
    env.hold(slow);
    const on = env.call('phone:enable');
    await env.held(step);
    return { env, relay, on };
  };

  test(`turning off while phone access ${step} holds at once and stays, also when pressed twice`, async (t) => {
    const { env, on } = await enabling(t);
    const queued = env.call('phone:enable');
    for (const press of ['first', 'second']) {
      const off = await atOnce(`the ${press} Disable`, env.call('phone:disable'));
      assert.deepEqual([off.error, off.state.on, off.state.relayStatus], [undefined, false, 'off'], press);
    }
    await assertOff(env, 'before the relay answers');
    env.release();
    for (const answer of await Promise.all([on, queued])) assert.deepEqual([answer.error, answer.state.on], [undefined, false]);
    await assertOff(env, 'after the relay answers');
  });

  test(`turning off and on again while phone access ${step} ends on, with one connection that serves phones`, async (t) => {
    const { env, relay, on } = await enabling(t);
    await atOnce('Disable', env.call('phone:disable'));
    const again = env.call('phone:enable');
    env.release();
    assert.equal((await on).error, undefined);
    const answer = await again;
    assert.deepEqual([answer.error, answer.state.on, env.savedOn()], [undefined, true, true]);
    await env.connected();
    assert.equal(env.open(), 1);
    // The phone hears that it is removed only from the sessions that are attached to the store.
    const phone = await connectedPhone(t, env, relay, 'New');
    await env.call('phone:remove', { id: phone.id });
    await until('the phone is told', () => phone.view().link === 'removed');
  });

  test(`sleep, quit and a full reset after turning off while phone access ${step} leave it off`, async (t) => {
    for (const next of ['sleep', 'quit', 'reset']) {
      const { env, on } = await enabling(t);
      await atOnce('Disable', env.call('phone:disable'));
      let done;
      if (next === 'sleep') {
        env.phone.suspend();
        done = env.phone.resume();
      } else done = next === 'quit' ? env.phone.stop('quit') : env.call('phone:reset');
      env.release();
      await Promise.all([on, done]);
      await assertOff(env, next);
      if (next === 'quit') {
        await env.make().start();
        await assertOff(env, 'the next start');
      }
    }
  });
}

/**
 * An office with a phone, whose first connection to the relay is `old` and sends nothing more while `net.stuck`.
 * `net.told`: the routes that the relay was asked to reset.
 */
async function slowGoodbyes(t) {
  const net = { stuck: false, told: [], sockets: [] };
  const { env, relay } = await holdingEnv(t, {
    fetch: (url, init) => {
      if (String(url).includes('/v1/reset')) net.told.push(new URL(url).searchParams.get('route'));
      return fetch(url, init);
    },
    connectSocket: (...args) => {
      const ws = connectRelaySocket(...args);
      if (net.sockets.push(ws) === 1) Object.defineProperty(ws, 'bufferedAmount', { get: () => (net.stuck ? 1_000_000 : 0) });
      return ws;
    }
  });
  net.open = () => net.sockets.filter((ws) => ws.readyState === WebSocket.OPEN).length;
  await env.call('phone:enable');
  await env.connected();
  const phone = await connectedPhone(t, env, relay, 'Old');
  const { routeId } = env.phone.store().keys().relay;
  net.stuck = true;
  return { env, relay, net, phone, routeId, old: net.sockets[0] };
}

test('a full reset holds at once and is answered while the phones\' goodbyes still leave, and the relay is told after them', async (t) => {
  const { env, net, phone, routeId, old } = await slowGoodbyes(t);
  const reset = env.call('phone:reset');
  await wait(50);
  const store = env.store();
  assert.deepEqual([store.list(), store.keys(), env.phone.approvals.on(), env.savedOn()], [[], {}, false, false]);
  await until('the phone is told', () => phone.view().link === 'removed');

  const { state, error } = await reset;
  assert.deepEqual([error, state.on, state.reset], [undefined, false, 'untold']);
  // Opening phone settings tries to tell the relay, and turning off ends connections. Neither may cut them short.
  await env.state();
  await env.call('phone:disable');
  await wait(50);
  assert.deepEqual([old.readyState, net.told], [WebSocket.OPEN, []]);

  net.stuck = false;
  await until('the window hears that the relay was told', () => env.window.last().reset === 'done');
  assert.deepEqual(net.told, [routeId]);
  assert.notEqual(old.readyState, WebSocket.OPEN);
});

test('phone access turned on again with a new phone, while the goodbyes of a full reset still leave, stays as it is', async (t) => {
  const { env, relay, net, routeId, old } = await slowGoodbyes(t);
  await env.call('phone:reset');
  assert.equal((await env.call('phone:enable')).error, undefined);
  await env.connected();
  const phone = await connectedPhone(t, env, relay, 'New');
  assert.deepEqual([old.readyState, net.told, net.open()], [WebSocket.OPEN, [], 2]);

  net.stuck = false;
  await until('the relay was told', () => env.store().pendingResets().length === 0);
  await wait(50);
  assert.deepEqual([net.told, net.open(), phone.view().link], [[routeId], 1, 'connected']);
  const { relayStatus, phones } = await env.state();
  assert.deepEqual([relayStatus, phones.map((p) => [p.name, p.connected])], ['connected', [['New', true]]]);
  const kept = env.store();
  assert.notEqual(kept.keys().relay.routeId, routeId);
  assert.deepEqual([kept.list().map((p) => p.name), env.savedOn()], [['New'], true]);
});

for (const next of ['quit', 'sleep']) {
  test(`${next} while the goodbyes of a full reset still leave ends them at once, and the relay is still told`, async (t) => {
    const { env, net, phone, routeId, old } = await slowGoodbyes(t);
    const reset = env.call('phone:reset');
    await until('the phone is told', () => phone.view().link === 'removed');
    assert.deepEqual([old.readyState, net.told], [WebSocket.OPEN, []]);
    if (next === 'quit') await env.phone.stop('quit');
    else env.phone.suspend();
    assert.notEqual(old.readyState, WebSocket.OPEN);
    assert.equal((await reset).error, undefined);
    if (next === 'quit') {
      assert.deepEqual([net.told, env.store().pendingResets().length], [[], 1]);
      await env.make().start();
    }
    await until('the relay was told', () => env.store().pendingResets().length === 0);
    assert.deepEqual(net.told, [routeId]);
  });
}

test('forget tells the relay after the phones\' goodbyes, and leaves what it is owed on file until then', async (t) => {
  const { env, net, phone, routeId } = await slowGoodbyes(t);
  const forgotten = env.phone.forget();
  await until('the phone is told', () => phone.view().link === 'removed');
  await wait(50);
  assert.deepEqual([net.told, env.store().pendingResets().map((owed) => owed.routeId)], [[], [routeId]]);
  net.stuck = false;
  await forgotten;
  assert.deepEqual([net.told, fs.existsSync(env.dir)], [[routeId], false]);
});

test('turning off while a new code is made holds at once, and the code is gone without an error', async (t) => {
  const { env, relay } = await holdingEnv(t);
  await env.call('phone:enable');
  await env.connected();
  env.hold('/v1/tickets');
  const code = env.call('phone:newCode');
  await env.held('the code');
  for (const press of ['first', 'second']) {
    const off = await atOnce(`the ${press} Disable`, env.call('phone:disable'));
    assert.deepEqual([off.error, off.state.on], [undefined, false], press);
  }
  const again = env.call('phone:enable');
  env.release();
  const cut = await code;
  assert.deepEqual([cut.error, cut.state.on, cut.state.pairing], [undefined, false, null]);
  assert.equal(env.window.listeners(), 0);
  assert.equal((await again).state.on, true);
  await env.connected();
  assert.equal(env.open(), 1);
  assert.equal((await env.state()).pairing, null);
  await connectedPhone(t, env, relay, 'New');

  await env.call('phone:disable');
  const late = await env.call('phone:newCode');
  assert.deepEqual([late.error, late.state.pairing], [undefined, null], 'asked for just before the person turned it off');
});

test('removing a phone holds at once while phone access connects, and while a new code is made', async (t) => {
  const { env, relay } = await holdingEnv(t);
  await env.call('phone:enable');
  await env.connected();
  const first = await connectedPhone(t, env, relay, 'First');
  const second = await connectedPhone(t, env, relay, 'Second');

  env.hold('/v1/tickets');
  const code = env.call('phone:newCode');
  await env.held('the code');
  const left = await atOnce('Remove', env.call('phone:remove', { id: first.id }));
  assert.deepEqual([left.error, left.state.phones.map((p) => p.name)], [undefined, ['Second']]);
  await until('the phone is told', () => first.view().link === 'removed');
  env.release();
  const made = await code;
  assert.equal(made.error, undefined);
  assert.ok(made.state.pairing, 'the code still comes');

  await env.call('phone:disable');
  env.hold('/v1/tickets');
  const on = env.call('phone:enable');
  await env.held('the connection');
  const none = await atOnce('Remove', env.call('phone:remove', { id: second.id }));
  assert.deepEqual([none.error, none.state.phones], [undefined, []]);
  assert.deepEqual(env.store().list(), []);
  env.release();
  assert.deepEqual([(await on).error, (await on).state.on], [undefined, true]);
  await env.connected();
  assert.deepEqual((await env.state()).phones, []);
});

test('turning off while opening phone settings starts the relay again leaves it off', async (t) => {
  const { env } = await holdingEnv(t);
  await env.call('phone:enable');
  await env.connected();
  await env.phone.stop('quit');
  env.sealing = false;
  await env.make().start();
  env.sealing = true;
  env.hold('/v1/tickets');
  await env.state();
  await env.held('the connection');
  await atOnce('Disable', env.call('phone:disable'));
  env.release();
  await assertOff(env, 'after the relay answers');
});

test('an off that could not be saved while phone access connects is still saved later', async (t) => {
  const { env } = await holdingEnv(t);
  await env.call('phone:enable');
  await env.call('phone:disable');
  env.hold('/v1/tickets');
  const on = env.call('phone:enable');
  await env.held('the connection');
  const tmp = path.join(env.dir, 'office.json.tmp');
  fs.mkdirSync(path.join(tmp, 'x'), { recursive: true });
  for (const press of ['first', 'second']) {
    const off = await atOnce(`the ${press} Disable`, env.call('phone:disable'));
    assert.deepEqual([off.error, off.state.on], ['not-saved', false], press);
  }
  env.release();
  await on;
  assert.equal((await env.state()).error, 'not-saved');
  fs.rmSync(tmp, { recursive: true });
  await env.phone.tick();
  await assertOff(env, 'after the next try');
});

test('the text about an old app goes once a phone is paired', async (t) => {
  const { env, relay } = await enabledEnv(t);
  const { state } = await env.call('phone:newCode');
  const old = createPhoneHarness(t, relay.relayOrigin, { forge: (bytes) => Uint8Array.from([0x4f, 0x53, 1, 1, 1, ...bytes.slice(5)]) });
  await old.conn.start({ invitation: scan(state.pairing.url) });
  old.conn.confirmConnect();
  await until('old', async () => (await env.state()).oldApp === true);
  old.conn.stop();
  const qr = await env.call('phone:newCode');
  const phone = createPhoneHarness(t, relay.relayOrigin);
  await phone.pairFromUrl(qr.state.pairing.url);
  const waiting = await until('waits', async () => (await env.state()).waiting);
  await env.call('phone:confirm', { request: waiting.request, name: 'New' });
  await phone.waitConnected();
  assert.equal((await env.state()).oldApp, undefined);
});

test('a used code is not spoken of after phone access is turned off', async (t) => {
  const { env, relay } = await enabledEnv(t);
  const first = await env.call('phone:newCode');
  await useUp(t, env, relay.relayOrigin, first.state.pairing.url);
  await env.call('phone:disable');
  assert.equal((await env.state()).pairingFailed, undefined);
});
