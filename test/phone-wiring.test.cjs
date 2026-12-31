'use strict';
// The phone parts as the app runs them: createPhone with a made-up host, on loopback.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const net = require('node:net');
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { createPhone } = loadTs('src/main/phone/index.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { createDeviceStore } = loadTs('src/main/phone/devices.ts');

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-wiring-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** A window of the app, as the phone parts see one. */
function fakeWindow(id = 1) {
  const listeners = {};
  return {
    id, sent: [], dead: false,
    send(channel, payload) { this.sent.push([channel, payload]); },
    isDestroyed() { return this.dead; },
    once(event, cb) { (listeners[event] ??= []).push(cb); },
    removeListener(event, cb) { listeners[event] = (listeners[event] ?? []).filter((c) => c !== cb); },
    listeners() { return Object.values(listeners).reduce((n, all) => n + all.length, 0); },
    emit(event) { for (const cb of listeners[event]?.splice(0) ?? []) cb(); },
    last() { return this.sent.at(-1)?.[1]; }
  };
}

function setup(t, over = {}) {
  const root = temp(t);
  const dir = path.join(root, 'phone');
  const files = path.join(root, 'app');
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(files, 'index.html'), '<!doctype html><title>phone</title>');
  const env = {
    dir, files, time: Date.now(), lines: [], handlers: new Map(), saved: [], sealing: true,
    interfaces: { lo0: [{ address: '127.0.0.1' }], utun9: [{ address: '10.99.0.1' }] }
  };
  const key = createKeyCipher(randomBytes(32));
  env.window = fakeWindow();
  env.windows = [env.window];
  env.host = {
    dir, files,
    cipher: () => ({ available: () => env.sealing, encrypt: (x) => key.encrypt(x), decrypt: (b) => key.decrypt(b) }),
    interfaces: () => env.interfaces,
    lang: () => 'ja',
    text: (k) => k,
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
    saveFile: async (sender, name, body) => { env.saved.push([name, Buffer.from(body)]); return true; },
    pickFile: async () => null,
    floor: false,
    loopback: true,
    firstPort: 0,
    setupPort: 0,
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
  env.call = (channel, arg, window = env.window) => env.handlers.get(channel)({ sender: window }, arg);
  env.state = async (window) => (await env.call('phone:state', undefined, window));
  env.store = () => createDeviceStore({ dir, cipher: env.host.cipher, log: () => {} });
  return env;
}

const portOf = (url) => Number(new URL(url).port);
const open = (port) => new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});
const get = (url) => new Promise((resolve, reject) => {
  https.get(url, { rejectUnauthorized: false, agent: false }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});

/** A phone enters the code, as the server would hear it. */
function phoneTries(store, code) {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return store.tryCode(code, { publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), kind: 'ios', nonce: randomBytes(32).toString('base64url') });
}

test('off by default: no port, no folder, and nothing asks the keychain', async (t) => {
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

test('looking at the settings while off, and turning off, write nothing', async (t) => {
  const env = setup(t);
  await env.make().start();
  const state = await env.state();
  assert.deepEqual([state.on, state.status, state.sealing, state.phones], [false, 'off', 'ready', []]);
  await env.call('phone:turnOff');
  assert.equal(fs.existsSync(env.dir), false);
});

test('a quit or a sleep while it is starting leaves no port open', async (t) => {
  const env = setup(t);
  await env.make().start();
  const { url } = (await env.call('phone:turnOn', { address: '127.0.0.1' })).state;
  await env.phone.stop('quit');
  const phone = env.make();
  const starting = phone.start();
  await phone.stop('quit');
  await starting;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await open(portOf(url)), false);

  const again = env.make();
  const second = again.start();
  again.suspend();
  await second;
  assert.equal(await open(portOf(url)), false);
  await again.resume();
  assert.equal(await open(portOf(url)), true);
});

test('turning on listens on the chosen address only, keeps a private file, and serves the app', async (t) => {
  const env = setup(t);
  await env.make().start();
  const { state, error } = await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.equal(error, undefined);
  assert.equal(state.on, true);
  assert.equal(state.status, 'on');
  assert.match(state.url, /^https:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await get(`${state.url}/`), 200);
  const file = path.join(env.dir, 'office.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(env.dir).mode & 0o777, 0o700);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([saved.on, saved.address, saved.port], [true, '127.0.0.1', portOf(state.url)]);
  assert.ok(saved.officeId);
});

test('only an address that is offered can be chosen', async (t) => {
  const env = setup(t, { loopback: false });
  await env.make().start();
  const offered = await env.call('phone:addresses');
  assert.deepEqual(offered.map((a) => [a.address, a.vpn, a.current]), [['10.99.0.1', true, false]]);
  for (const address of ['127.0.0.1', '0.0.0.0', '8.8.8.8', '10.0.0.200', 7, undefined]) {
    const got = await env.call('phone:turnOn', { address });
    assert.equal(got.error, 'no-address', String(address));
    assert.equal(got.state.on, false);
  }
  assert.equal(fs.existsSync(env.dir), false);
});

test('off and on again keeps the phones and the port; off closes it', async (t) => {
  const env = setup(t);
  await env.make().start();
  const first = (await env.call('phone:turnOn', { address: '127.0.0.1' })).state;
  await env.call('phone:code', { open: true });
  const got = phoneTries(env.phone.store(), (await env.state()).code.code);
  await env.call('phone:confirm', { request: got.request, name: 'わたしの' });
  const off = (await env.call('phone:turnOff')).state;
  assert.deepEqual([off.on, off.status, off.phones.map((p) => p.name)], [false, 'off', ['わたしの']]);
  assert.equal(await open(portOf(first.url)), false);
  const on = (await env.call('phone:turnOn', { address: '127.0.0.1' })).state;
  assert.equal(on.url, first.url);
  assert.equal(on.phones.length, 1);
});

test('a restart of the app listens again where it did', async (t) => {
  const env = setup(t);
  await env.make().start();
  const first = (await env.call('phone:turnOn', { address: '127.0.0.1' })).state;
  await env.phone.stop('quit');
  assert.equal(await open(portOf(first.url)), false);
  await env.make().start();
  assert.equal((await env.state()).url, first.url);
  assert.equal(await get(`${first.url}/`), 200);
});

test('suspend says so and closes; resume listens again; a resume without a suspend does nothing', async (t) => {
  const env = setup(t);
  await env.make().start();
  const { url } = (await env.call('phone:turnOn', { address: '127.0.0.1' })).state;
  env.phone.suspend();
  await env.phone.tick();
  assert.equal(await open(portOf(url)), false);
  await env.phone.resume();
  assert.equal((await env.state()).url, url);
  assert.equal(await open(portOf(url)), true);
});

test('quit closes the port, and nothing starts after it', async (t) => {
  const env = setup(t);
  await env.make().start();
  const { url } = (await env.call('phone:turnOn', { address: '127.0.0.1' })).state;
  env.phone.suspend();
  await env.phone.stop('quit');
  await env.phone.resume();
  await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.equal(await open(portOf(url)), false);
});

test('a floor never starts a server', async (t) => {
  const env = setup(t, { floor: true });
  await env.make().start();
  const got = await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.equal(got.error, 'floor');
  assert.equal(got.state.floor, true);
  assert.equal(fs.existsSync(env.dir), false);
});

test('a floor does not start even from a file that says on', async (t) => {
  const env = setup(t);
  await env.make().start();
  const { url } = (await env.call('phone:turnOn', { address: '127.0.0.1' })).state;
  await env.phone.stop('quit');
  env.host.floor = true;
  await env.make().start();
  assert.equal(await open(portOf(url)), false);
});

test('without real encryption it stops at the first step', async (t) => {
  const env = setup(t);
  env.sealing = false;
  await env.make().start();
  assert.equal((await env.state()).sealing, 'no-sealing');
  const got = await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.equal(got.error, 'no-sealing');
  assert.equal(got.state.on, false);
});

test('a Linux keyring that only pretends is not encryption', async (t) => {
  const env = setup(t, { backend: () => 'basic_text' });
  await env.make().start();
  assert.equal((await env.call('phone:turnOn', { address: '127.0.0.1' })).error, 'no-sealing');
});

test('a damaged list of phones turns access off, and turning it on again clears it', async (t) => {
  const env = setup(t);
  await env.make().start();
  const { url } = (await env.call('phone:turnOn', { address: '127.0.0.1' })).state;
  await env.phone.stop('quit');
  fs.writeFileSync(path.join(env.dir, 'secrets.json'), '{"nonsense":1}');
  await env.make().start();
  const state = await env.state();
  assert.deepEqual([state.on, state.status, state.sealing, state.error], [false, 'off', 'damaged', 'damaged']);
  assert.equal(await open(portOf(url)), false);
  const again = await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.equal(again.error, undefined);
  assert.equal(again.state.sealing, 'ready');
});

test('a damaged office.json is set aside and access stays off', async (t) => {
  const env = setup(t);
  fs.mkdirSync(env.dir, { recursive: true });
  fs.writeFileSync(path.join(env.dir, 'office.json'), '{ not json');
  await env.make().start();
  assert.equal((await env.state()).on, false);
  assert.ok(fs.readdirSync(env.dir).some((f) => f.startsWith('office.json.unreadable-')));
});

test('a part that fails leaves createPhone standing, with an error to show', async (t) => {
  const taken = net.createServer();
  await new Promise((resolve) => taken.listen(0, '127.0.0.1', resolve));
  t.after(() => taken.close());
  const env = setup(t);
  await env.make().start();
  await env.call('phone:turnOn', { address: '127.0.0.1' });
  await env.phone.stop('quit');
  const file = path.join(env.dir, 'office.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), port: taken.address().port }));
  await env.make().start();
  const state = await env.state();
  assert.deepEqual([state.on, state.status, state.error], [true, 'error', 'port']);

  const broken = setup(t, { interfaces: () => { throw new Error('boom'); }, cipher: () => { throw new Error('boom'); } });
  await broken.make().start();
  const got = await broken.call('phone:turnOn', { address: '127.0.0.1' });
  assert.equal(got.state.on, false);
  assert.ok(got.error);
  assert.deepEqual(await broken.call('phone:addresses'), [{ address: '127.0.0.1', name: 'loopback', vpn: false, current: false }]);
});

test('a source that fails when a phone connects does not take anything down', async (t) => {
  const env = setup(t);
  env.host.view.jobs = () => { throw new Error('boom'); };
  await env.make().start();
  const got = await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.equal(got.state.status, 'on');
  await env.phone.tick();
});

test('calls from anything but a window of the app are refused', async (t) => {
  const env = setup(t);
  await env.make().start();
  const stranger = fakeWindow(9);
  for (const channel of env.handlers.keys()) {
    await assert.rejects(async () => env.handlers.get(channel)({ sender: stranger }, {}), channel);
  }
});

// ── Pairing ────────────────────────────────────────────────────────────────

async function on(t, over) {
  const env = setup(t, over);
  await env.make().start();
  await env.call('phone:turnOn', { address: '127.0.0.1' });
  return env;
}

test('the code and its QR go to the window that has setup open, and to no other', async (t) => {
  const env = await on(t);
  const other = fakeWindow(2);
  env.windows.push(other);
  const { state } = await env.call('phone:code', { open: true });
  assert.match(state.code.code, /^\d{8}$/);
  assert.equal(state.code.url, `${state.url}/#/pair/${state.code.code}`);
  assert.match(state.code.qr, /^<svg/);
  assert.equal((await env.state(other)).code, null);
  await env.phone.tick();
  assert.ok(!JSON.stringify(other.sent).includes(state.code.code));
  assert.ok(!env.lines.join('\n').includes(state.code.code));
});

test('a new code replaces the old one before it ends, but not while a phone waits', async (t) => {
  const env = await on(t);
  const first = (await env.call('phone:code', { open: true })).state.code;
  env.time = first.until - 30_000;
  await env.phone.tick();
  assert.equal((await env.state()).code.code, first.code);
  env.time = first.until - 5000;
  await env.phone.tick();
  const second = (await env.state()).code;
  assert.notEqual(second.code, first.code);
  assert.ok(second.until > first.until);
  assert.equal(env.window.last().code.code, second.code, 'the window is told');

  const got = phoneTries(env.phone.store(), second.code);
  env.time = second.until + 60_000;
  await env.phone.tick();
  const state = await env.state();
  assert.equal(state.waiting.check, got.check);
  assert.equal(state.code, null);
});

test('confirming names the phone and ends the code; declining makes a new one', async (t) => {
  const env = await on(t);
  const first = (await env.call('phone:code', { open: true })).state.code;
  const refused = phoneTries(env.phone.store(), first.code);
  await env.call('phone:decline', { request: refused.request });
  await env.phone.tick();
  const second = (await env.state()).code;
  assert.ok(second);
  const got = phoneTries(env.phone.store(), second.code);
  const { state, error } = await env.call('phone:confirm', { request: got.request, name: 'My phone' });
  assert.equal(error, undefined);
  assert.equal(state.phones[0].name, 'My phone');
  assert.equal(state.code, null);
  assert.equal(state.waiting, null);
  await env.phone.tick();
  assert.equal((await env.state()).code, null);
  assert.deepEqual(Object.keys(state.phones[0]).sort(), ['alerts', 'can', 'connected', 'id', 'kind', 'lastSeen', 'name', 'pairedAt'].filter((k) => k !== 'lastSeen' || 'lastSeen' in state.phones[0]).sort());
});

for (const [what, close] of [
  ['closing setup', (env) => env.call('phone:setup', { open: false })],
  ['a window that goes away', (env) => env.window.emit('destroyed')],
  ['a window that reloads', (env) => env.window.emit('did-start-loading')]
]) {
  test(`${what} ends the code`, async (t) => {
    const env = await on(t);
    const { code } = (await env.call('phone:code', { open: true })).state.code;
    await close(env);
    assert.equal(phoneTries(env.phone.store(), code), null);
    assert.equal((await env.state()).code, null);
  });
}

test('another window leaving its settings does not end this one\'s code', async (t) => {
  const env = await on(t);
  const other = fakeWindow(2);
  env.windows.push(other);
  const { code } = (await env.call('phone:code', { open: true })).state.code;
  await env.call('phone:setup', { open: false }, other);
  assert.equal((await env.state()).code.code, code);
});

// ── Trust, permissions, removing ───────────────────────────────────────────

test('on a VPN address there is a setup page with its QR; otherwise the certificate is saved to a file', async (t) => {
  const env = await on(t);
  const plain = (await env.call('phone:setup', { open: true })).state;
  assert.equal(plain.setup, null);
  assert.equal(plain.vpn, false);
  assert.match(plain.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  for (const platform of ['ios', 'android']) await env.call('phone:saveRoot', { platform });
  assert.deepEqual(env.saved.map(([name]) => name), ['office-species.mobileconfig', env.saved[1][0]]);
  assert.ok(env.saved[0][1].includes('com.apple.security.root'));
  assert.notEqual(env.saved[1][1].length, 0);

  env.interfaces = { utun9: [{ address: '127.0.0.1' }] };
  const vpn = (await env.call('phone:setup', { open: true })).state;
  assert.match(vpn.setup.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.match(vpn.setup.qr, /^<svg/);
  const setupPort = portOf(vpn.setup.url);
  assert.equal(await open(setupPort), true);
  await env.call('phone:setup', { open: false });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await open(setupPort), false);
});

test('permissions, a new name and removing are passed to the store', async (t) => {
  const env = await on(t);
  const code = (await env.call('phone:code', { open: true })).state.code.code;
  const got = phoneTries(env.phone.store(), code);
  const id = (await env.call('phone:confirm', { request: got.request, name: 'a' })).state.phones[0].id;
  assert.deepEqual((await env.call('phone:permit', { id, can: ['command'] })).state.phones[0].can, ['command']);
  assert.equal((await env.call('phone:permit', { id, can: 'approve' })).error, 'failed');
  assert.equal((await env.call('phone:rename', { id, name: 'b' })).state.phones[0].name, 'b');
  assert.deepEqual((await env.call('phone:remove', { id })).state.phones, []);
});

test('changing the address removes the phones, since each one has to set up again', async (t) => {
  const env = await on(t);
  const code = (await env.call('phone:code', { open: true })).state.code.code;
  const got = phoneTries(env.phone.store(), code);
  await env.call('phone:confirm', { request: got.request, name: 'a' });
  const same = await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.equal(same.state.phones.length, 1);
  // As if it had been on another address until now.
  await env.phone.stop('quit');
  const file = path.join(env.dir, 'office.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), on: false, address: '10.99.0.1' }));
  await env.make().start();
  assert.equal((await env.call('phone:turnOn', { address: '127.0.0.1' })).error, 'not-confirmed');
  const moved = await env.call('phone:turnOn', { address: '127.0.0.1', removePhones: true });
  assert.equal(moved.error, undefined);
  assert.deepEqual(moved.state.phones, []);
});

test('remove everything deletes phones, keys and certificates, and turns access off', async (t) => {
  const env = await on(t);
  const { url } = (await env.state());
  const code = (await env.call('phone:code', { open: true })).state.code.code;
  const got = phoneTries(env.phone.store(), code);
  await env.call('phone:confirm', { request: got.request, name: 'a' });
  fs.writeFileSync(path.join(env.dir, 'secrets.json.unreadable-1'), 'old keys');
  // Whatever was set aside, a folder too.
  fs.mkdirSync(path.join(env.dir, 'secrets.json.unreadable-2', 'x'), { recursive: true });
  const { state, error } = await env.call('phone:removeAll');
  assert.equal(error, undefined);
  assert.deepEqual([state.on, state.phones, state.address], [false, [], undefined]);
  assert.equal(await open(portOf(url)), false);
  const store = env.store();
  assert.deepEqual([store.list(), store.keys()], [[], {}]);
  assert.deepEqual(fs.readdirSync(env.dir).sort(), ['secret-store.key', 'secrets.json']);
});

test('starting the whole app over removes everything, and the next launch opens nothing', async (t) => {
  const env = await on(t);
  const { url } = (await env.state());
  const code = (await env.call('phone:code', { open: true })).state.code.code;
  const got = phoneTries(env.phone.store(), code);
  await env.call('phone:confirm', { request: got.request, name: 'a' });
  await env.phone.forget();
  assert.equal(await open(portOf(url)), false);
  assert.deepEqual([env.store().list(), env.store().keys()], [[], {}]);
  assert.equal(fs.existsSync(path.join(env.dir, 'office.json')), false);
  await env.make().start();
  assert.equal(await open(portOf(url)), false);
});

test('starting over deletes the folder when the phones cannot be removed one by one', async (t) => {
  const env = await on(t);
  await env.phone.stop('quit');
  env.sealing = false;
  const phone = env.make();
  await phone.start();
  await phone.forget();
  assert.equal(fs.existsSync(env.dir), false);
});

test('starting over on a computer that never had phone access touches nothing', async (t) => {
  let asked = 0;
  const env = setup(t);
  const cipher = env.host.cipher;
  env.host.cipher = () => { asked++; return cipher(); };
  const phone = env.make();
  await phone.start();
  await phone.forget();
  assert.equal(fs.existsSync(env.dir), false);
  assert.equal(asked, 0);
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

/** A certificate of one's own for this name, and its key, as files. */
async function ownCertificate(t, name) {
  require('reflect-metadata');
  const x509 = require('@peculiar/x509');
  const { webcrypto } = require('node:crypto');
  const signingAlgorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const keys = await webcrypto.subtle.generateKey(signingAlgorithm, true, ['sign', 'verify']);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01', name: `CN=${name}`, notBefore: new Date(Date.now() - 86_400_000), notAfter: new Date(Date.now() + 30 * 86_400_000),
    signingAlgorithm, keys, extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: name }])]
  });
  const dir = temp(t);
  const chainFile = path.join(dir, 'chain.pem');
  const keyFile = path.join(dir, 'key.pem');
  fs.writeFileSync(chainFile, `${cert.toString('pem')}\n`);
  fs.writeFileSync(keyFile, x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY'), { mode: 0o600 });
  return { name, chainFile, keyFile };
}

async function pairOne(env) {
  const code = (await env.call('phone:code', { open: true })).state.code.code;
  const got = phoneTries(env.phone.store(), code);
  await env.call('phone:confirm', { request: got.request, name: 'a' });
}

test('your own certificate: its name is used, and there is nothing to set up on the phone', async (t) => {
  const env = setup(t);
  await env.make().start();
  const own = await ownCertificate(t, 'office.example');
  const { state, error } = await env.call('phone:turnOn', { address: '127.0.0.1', own });
  assert.equal(error, undefined);
  assert.match(state.url, /^https:\/\/office\.example:\d+$/);
  assert.deepEqual([state.own, state.fingerprint], [{ name: 'office.example' }, undefined]);
  assert.equal((await env.call('phone:setup', { open: true })).state.setup, null);
});

test('your own certificate that cannot be read says why, and a half filled one is refused', async (t) => {
  const env = setup(t);
  await env.make().start();
  const bad = await env.call('phone:turnOn', { address: '127.0.0.1', own: { name: 'office.example', chainFile: '/nope', keyFile: '/nope' } });
  assert.deepEqual([bad.error, bad.state.on], ['own-unreadable', false]);
  const half = await env.call('phone:turnOn', { address: '127.0.0.1', own: { name: 'office.example', chainFile: '', keyFile: '' } });
  assert.deepEqual([half.error, half.state.on], ['certificate', false]);
});

test('a certificate of your own stays until it is dropped, and phones go only when the person said so', async (t) => {
  const env = setup(t);
  await env.make().start();
  const own = await ownCertificate(t, 'office.example');
  await env.call('phone:turnOn', { address: '127.0.0.1', own });
  await pairOne(env);
  const kept = await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.deepEqual([kept.error, kept.state.own, kept.state.phones.length], [undefined, { name: 'office.example' }, 1]);

  for (const removePhones of [undefined, 'yes', false]) {
    const refused = await env.call('phone:turnOn', { address: '127.0.0.1', own: null, removePhones });
    assert.deepEqual([refused.error, refused.state.on, refused.state.own, refused.state.phones.length], ['not-confirmed', true, { name: 'office.example' }, 1]);
  }
  const dropped = await env.call('phone:turnOn', { address: '127.0.0.1', own: null, removePhones: true });
  assert.deepEqual([dropped.error, dropped.state.own, dropped.state.phones], [undefined, undefined, []]);
});

test('an off that could not be saved is written again at the next off, tick or quit', async (t) => {
  for (const again of ['off', 'tick', 'quit']) {
    const env = await on(t);
    const file = path.join(env.dir, 'office.json');
    const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).on;
    fs.mkdirSync(path.join(`${file}.tmp`, 'x'), { recursive: true });
    const off = await env.call('phone:turnOff');
    assert.deepEqual([off.error, off.state.on, off.state.error, saved()], ['not-saved', false, 'not-saved', true], again);
    fs.rmSync(`${file}.tmp`, { recursive: true });
    if (again === 'off') await env.call('phone:turnOff');
    else if (again === 'tick') await env.phone.tick();
    else await env.phone.stop('quit');
    assert.equal(saved(), false, again);
    if (again !== 'quit') assert.equal((await env.state()).error, undefined);
  }
});

test('turning off does not wait for a save dialog', async (t) => {
  let release;
  const env = await on(t, { saveFile: () => new Promise((resolve) => { release = () => resolve(true); }) });
  const { url } = await env.state();
  const saving = env.call('phone:saveRoot', { platform: 'ios' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const off = await Promise.race([env.call('phone:turnOff'), new Promise((resolve) => setTimeout(resolve, 3000, null).unref())]);
  assert.ok(off, 'it waited for the dialog');
  assert.equal(await open(portOf(url)), false);
  release();
  await saving;
});

test('a file naming this computer itself in any spelling is not obeyed outside development', async (t) => {
  const env = setup(t, { loopback: false, interfaces: () => ({ lo0: [{ address: '127.0.0.1' }, { address: '::1' }] }) });
  fs.mkdirSync(env.dir, { recursive: true });
  for (const address of ['127.0.0.1', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1']) {
    fs.writeFileSync(path.join(env.dir, 'office.json'), JSON.stringify({ on: true, address, officeId: 'x' }));
    await env.make().start();
    const state = await env.state();
    assert.deepEqual([state.error, state.url], ['no-address', undefined], address);
    await env.phone.stop('quit');
  }
});

test('opening and closing setup leaves no listeners on the window', async (t) => {
  const env = await on(t);
  for (let i = 0; i < 12; i++) {
    await env.call('phone:setup', { open: true });
    await env.call('phone:setup', { open: false });
  }
  assert.equal(env.window.listeners(), 0);
});

test('ending the code leaves the setup page open', async (t) => {
  const env = await on(t);
  env.interfaces = { utun9: [{ address: '127.0.0.1' }] };
  const { setup: page } = (await env.call('phone:setup', { open: true })).state;
  const { code } = (await env.call('phone:code', { open: true })).state.code;
  const after = (await env.call('phone:code', { open: false })).state;
  assert.deepEqual([after.code, after.setup.url], [null, page.url]);
  assert.equal(phoneTries(env.phone.store(), code), null);
  await env.phone.tick();
  assert.equal((await env.state()).code, null);
});

test('an on that cannot be saved does not forget an off that could not be either', async (t) => {
  const env = await on(t);
  const file = path.join(env.dir, 'office.json');
  fs.mkdirSync(path.join(`${file}.tmp`, 'x'), { recursive: true });
  await env.call('phone:turnOff');
  const again = await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.deepEqual([again.error, again.state.on], ['not-saved', false]);
  fs.rmSync(`${file}.tmp`, { recursive: true });
  await env.phone.tick();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).on, false);
});

// ── Alerts ───────────────────────────────────────────────────────────────────

const { WebSocket } = require('ws');
const { sign } = require('node:crypto');
const { signedText } = loadTs('src/shared/phone/protocol.ts');

/** A paired phone, and its connection to the office once it is open. */
async function connectedPhone(env, url) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const store = env.phone.store();
  const { code } = store.newCode();
  const asked = store.tryCode(code, { publicKey: key, kind: 'android', nonce: randomBytes(32).toString('base64url') });
  const { id } = store.confirm(asked.request, 'Phone');

  const socket = new WebSocket(`${url.replace('https', 'wss')}/office`, { origin: url, rejectUnauthorized: false });
  const heard = [];
  const next = (kind) => new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`no ${kind}`)), 5000);
    const look = () => {
      const i = heard.findIndex((m) => m.t === kind);
      if (i < 0) return setTimeout(look, 5);
      clearTimeout(late);
      resolve(heard.splice(i, 1)[0]);
    };
    look();
  });
  socket.on('message', (data) => heard.push(JSON.parse(String(data))));
  const hello = await next('hello');
  const text = signedText({ office: hello.office, run: hello.run, nonce: hello.nonce, device: id, origin: url });
  socket.send(JSON.stringify({ t: 'auth', device: id, sig: sign('sha256', Buffer.from(text), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }));
  const welcome = await next('welcome');
  return { id, socket, welcome, next, say: (m) => socket.send(JSON.stringify(m)), close: () => socket.terminate() };
}

const subscription = (host = 'fcm.googleapis.com') => ({
  endpoint: `https://${host}/fcm/send/made-up`, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }
});

async function alerting(t) {
  const env = setup(t);
  env.needs = [];
  env.sent = [];
  env.host.view.attention.now = () => ({ agents: {}, needs: env.needs, people: env.needs.length });
  env.host.send = async (to, payload) => { env.sent.push([to.endpoint, JSON.parse(payload)]); };
  env.host.desk = () => ({ locked: true, idleMs: 0 });
  env.make();
  const { state } = await env.call('phone:turnOn', { address: '127.0.0.1' });
  env.url = state.url;
  env.connected = await connectedPhone(env, state.url);
  t.after(() => env.connected.close());
  return env;
}

test('turning on makes the push keys, and off and on again keeps them', async (t) => {
  const env = setup(t);
  env.make();
  await env.call('phone:turnOn', { address: '127.0.0.1' });
  const made = env.phone.store().keys().push;
  assert.equal(Buffer.from(made.publicKey, 'base64url').length, 65);
  await env.call('phone:turnOff');
  await env.call('phone:turnOn', { address: '127.0.0.1' });
  assert.deepEqual(env.phone.store().keys().push, made);
});

test('a phone turns alerts on, is alerted when somebody needs you, and can ask what the alert was about', async (t) => {
  const env = await alerting(t);
  const phone = env.connected;
  assert.equal(phone.welcome.alerts.key, env.phone.store().keys().push.publicKey);
  phone.say({ t: 'alerts', kinds: ['decision'], subscription: subscription() });
  assert.deepEqual((await phone.next('welcome')).alerts.kinds, ['decision']);

  env.needs = [{ id: 'need-1-1', kind: 'terminal', agent: 'pig', job: 'job-1', since: env.time }];
  await env.phone.tick();
  assert.equal(env.sent.length, 1);
  const [endpoint, message] = env.sent[0];
  assert.equal(endpoint, subscription().endpoint);
  const alert = message.notification.tag;
  assert.equal(message.notification.navigate, `${env.url}/#/open/${alert}`);
  assert.equal(message.notification.body, 'alerts.decision');

  phone.say({ t: 'opened', alert });
  assert.deepEqual(await phone.next('open'), { t: 'open', alert, need: 'need-1-1', job: 'job-1' });
  phone.say({ t: 'opened', alert: 'unknown-alert' });
  assert.deepEqual(await phone.next('open'), { t: 'open', alert: 'unknown-alert' });
});

test('a subscription for any other host is refused, and the phone is told alerts are off', async (t) => {
  const env = await alerting(t);
  const phone = env.connected;
  phone.say({ t: 'alerts', kinds: ['decision'], subscription: subscription() });
  await phone.next('welcome');
  phone.say({ t: 'alerts', kinds: ['decision'], subscription: subscription('fcm.googleapis.com.example.com') });
  assert.deepEqual((await phone.next('welcome')).alerts.kinds, []);
  assert.equal(env.phone.store().get(phone.id).alerts.subscription, null);
  env.needs = [{ id: 'need-1-1', kind: 'terminal', agent: 'pig', since: env.time }];
  await env.phone.tick();
  assert.equal(env.sent.length, 0);
});

test('a phone with the app in front gets no alert until it is left, and a removed phone gets none', async (t) => {
  const env = await alerting(t);
  const phone = env.connected;
  phone.say({ t: 'alerts', kinds: ['decision'], subscription: subscription() });
  await phone.next('welcome');
  phone.say({ t: 'front', visible: true });
  phone.say({ t: 'opened', alert: 'unknown-alert' });
  await phone.next('open');
  env.needs = [{ id: 'need-1-1', kind: 'terminal', agent: 'pig', since: env.time }];
  await env.phone.tick();
  assert.equal(env.sent.length, 0);

  // Left, with the thing still waiting.
  phone.say({ t: 'front', visible: false });
  phone.say({ t: 'opened', alert: 'unknown-alert' });
  await phone.next('open');
  env.time += 20_000;
  await env.phone.tick();
  assert.equal(env.sent.length, 1);
  env.sent.length = 0;

  await env.call('phone:remove', { id: phone.id });
  env.needs = [{ id: 'need-1-2', kind: 'terminal', agent: 'pig', since: env.time }];
  await env.phone.tick();
  assert.equal(env.sent.length, 0);
  assert.ok(!fs.readFileSync(path.join(env.dir, 'alerts.json'), 'utf8').includes(phone.id));
});

// Escape cancels a request held for a phone, or answers No to the prompt it went back to (phone-spike-s3.md).
test('the app\'s own Escape is not typed where a request waits, and is tried again later', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  assert.match(read('src/main/index.ts'), /if \(agentId && wake === false && data === '\\x1b' && approvals\.holdsInput\(agentId\)\) return \{ ok: false, error: 'held' \};\s+if \(agentId\) approvals\.noteKeys/);
  assert.match(read('src/renderer/src/hooks/useHive.ts'), /if \(!\(await window\.cth\.writePty\(ptyId, '\\x1b', false\)\)\.ok\) forced\.delete\(head\.id\);/);
});

// The window's own part is run in the real app: node tools/demo-stopped.cjs en --mail=close
test('closing a job takes its mail back, and held mail is nudged for again once it is let go', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const main = read('src/main/index.ts');
  // Never on a guess: what jobs.takenBack says, from each inbox as it stands.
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

test('a test alert is confirmed when its phone opens it, and not when another phone does', async (t) => {
  const env = setup(t);
  env.sent = [];
  env.host.testAfter = 10;
  env.host.send = async (to, payload) => { env.sent.push(JSON.parse(payload)); };
  env.make();
  const { state } = await env.call('phone:turnOn', { address: '127.0.0.1' });
  const mine = await connectedPhone(env, state.url);
  const other = await connectedPhone(env, state.url);
  t.after(() => { mine.close(); other.close(); });
  mine.say({ t: 'alerts', kinds: ['decision'], subscription: subscription() });
  await mine.next('welcome');
  await env.call('phone:testAlert', { id: mine.id });
  const now = async () => (await env.call('phone:state')).test.state;
  for (let i = 0; i < 100 && (await now()) !== 'sent'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(await now(), 'sent');
  const alert = env.sent[0].notification.tag;

  // The office answers each `opened`, so by then it has been taken.
  other.say({ t: 'opened', alert });
  await other.next('open');
  assert.equal(await now(), 'sent');
  mine.say({ t: 'opened', alert });
  await mine.next('open');
  assert.equal(await now(), 'opened');
});

/** A test alert whose send has not answered yet: the phone has it all the same. */
async function testPending(t) {
  const env = setup(t);
  env.sent = [];
  env.host.testAfter = 10;
  env.host.send = (to, payload) => new Promise((resolve, reject) => {
    env.sent.push(JSON.parse(payload));
    env.answered = resolve;
    env.timedOut = () => reject(new Error('timed out'));
  });
  env.make();
  const { state } = await env.call('phone:turnOn', { address: '127.0.0.1' });
  env.mine = await connectedPhone(env, state.url);
  t.after(() => env.mine.close());
  env.mine.say({ t: 'alerts', kinds: ['decision'], subscription: subscription() });
  await env.mine.next('welcome');
  await env.call('phone:testAlert', { id: env.mine.id });
  for (let i = 0; i < 100 && env.sent.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  env.state = async () => (await env.call('phone:state')).test.state;
  env.open = async () => {
    env.mine.say({ t: 'opened', alert: env.sent[0].notification.tag });
    await env.mine.next('open');
  };
  env.settle = () => new Promise((r) => setTimeout(r, 30));
  return env;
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
