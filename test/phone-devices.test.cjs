'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');

/** A cipher that stands for the keychain: it is not `sealed`, so the store keeps a key file of its own. */
function hostCipher(key = randomBytes(32)) {
  const inner = createKeyCipher(key);
  return { available: () => true, encrypt: (t) => inner.encrypt(t), decrypt: (b) => inner.decrypt(b) };
}

/** A store in a temporary folder, with a clock the test moves. */
function office(t, over = {}) {
  const root = over.root ?? fs.mkdtempSync(path.join(os.tmpdir(), 'phone-devices-'));
  if (!over.root) t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { root, dir: path.join(root, 'phone'), time: 1_000_000, lines: [], cipher: over.cipher ?? hostCipher() };
  env.open = (more = {}) => createDeviceStore({
    dir: env.dir, cipher: () => env.cipher, now: () => env.time, log: (line) => env.lines.push(line), ...more
  });
  env.store = env.open(over.deps);
  env.file = path.join(env.dir, 'secrets.json');
  return env;
}

const publicKey = () => randomBytes(91).toString('base64url');
const nonce = () => randomBytes(32).toString('base64url');
const phone = () => ({ publicKey: publicKey(), kind: 'ios', nonce: nonce() });

function pair(store, name = 'Phone') {
  const { code } = store.newCode();
  const got = store.tryCode(code, phone());
  return store.confirm(got.request, name);
}

const wrong = (code) => (code === '00000000' ? '00000001' : '00000000');

// ── Codes and confirming (A4) ────────────────────────────────────────────────

test('a code is 8 digits and lasts two minutes', (t) => {
  const env = office(t);
  const { code, until } = env.store.newCode();
  assert.match(code, /^\d{8}$/);
  assert.equal(until, env.time + PHONE_LIMITS.codeMs);
});

test('a code lets one phone in, once, and nothing pairs before the desktop confirms', (t) => {
  const env = office(t);
  const asking = phone();
  const { code } = env.store.newCode();
  const got = env.store.tryCode(code, asking);
  const digest = createHash('sha256').update(Buffer.from(asking.publicKey, 'base64url')).update(Buffer.from(asking.nonce, 'base64url')).digest();
  assert.equal(got.check, String(digest.readUInt32BE(0) % 10000).padStart(4, '0'));
  assert.match(got.request, /^[A-Za-z0-9_-]{8,64}$/);
  assert.deepEqual(env.store.waiting(), { request: got.request, check: got.check, kind: 'ios' });
  assert.deepEqual(env.store.list(), []);
  assert.equal(env.store.tryCode(code, phone()), null, 'used twice');

  const device = env.store.confirm(got.request, 'My phone');
  assert.match(device.id, /^[A-Za-z0-9_-]{8,64}$/);
  assert.deepEqual(
    { name: device.name, kind: device.kind, publicKey: device.publicKey, can: device.can, pairedAt: device.pairedAt, alerts: device.alerts },
    { name: 'My phone', kind: 'ios', publicKey: asking.publicKey, can: [], pairedAt: env.time, alerts: { kinds: [], subscription: null, stopped: false } }
  );
  assert.deepEqual(env.store.list(), [device]);
  assert.deepEqual(env.store.get(device.id), device);
  assert.equal(env.store.waiting(), null);
  assert.equal(env.store.confirm(got.request, 'Again'), null);
});

test('a late code is refused', (t) => {
  const env = office(t);
  const { code } = env.store.newCode();
  env.time += PHONE_LIMITS.codeMs;
  assert.equal(env.store.tryCode(code, phone()), null);
});

test('a new code replaces the old one', (t) => {
  const env = office(t);
  const first = env.store.newCode().code;
  let second = env.store.newCode().code;
  while (second === first) second = env.store.newCode().code;
  assert.equal(env.store.tryCode(first, phone()), null);
  assert.ok(env.store.tryCode(second, phone()));
});

test('five wrong tries end the code', (t) => {
  const env = office(t);
  const { code } = env.store.newCode();
  for (let i = 0; i < 4; i++) assert.equal(env.store.tryCode(wrong(code), phone()), null);
  assert.ok(env.store.tryCode(code, phone()), 'the fifth try still counts');

  const next = env.store.newCode().code;
  for (let i = 0; i < 4; i++) env.store.tryCode(wrong(next), phone());
  assert.equal(env.store.tryCode('1', phone()), null, 'any length counts as a try');
  assert.equal(env.store.tryCode(next, phone()), null);
});

test('a declined or replaced request cannot be confirmed', (t) => {
  const env = office(t);
  const declined = env.store.tryCode(env.store.newCode().code, phone());
  env.store.decline('not-the-request');
  assert.ok(env.store.waiting(), 'declining another request does nothing');
  env.store.decline(declined.request);
  assert.equal(env.store.waiting(), null);
  assert.equal(env.store.confirm(declined.request, 'Phone'), null);

  const replaced = env.store.tryCode(env.store.newCode().code, phone());
  env.store.newCode();
  assert.equal(env.store.confirm(replaced.request, 'Phone'), null);
  assert.deepEqual(env.store.list(), []);
});

test('a sixth phone is not let in', (t) => {
  const env = office(t);
  for (let i = 0; i < PHONE_LIMITS.phones; i++) assert.ok(pair(env.store));
  assert.equal(env.store.tryCode(env.store.newCode().code, phone()), null);
  assert.equal(env.store.list().length, PHONE_LIMITS.phones);
});

test('a name is trimmed, loses control and direction characters, and is never empty', (t) => {
  const env = office(t);
  const got = env.store.tryCode(env.store.newCode().code, phone());
  assert.equal(env.store.confirm(got.request, ' \u202e\n '), null);
  const device = env.store.confirm(got.request, `  My\u202e\nphone ${'x'.repeat(100)}`);
  assert.equal(device.name, `Myphone ${'x'.repeat(100)}`.slice(0, 40));
  assert.equal(env.store.rename(device.id, ''), false);
  assert.equal(env.store.rename('nobody-here', 'Name'), false);
  assert.equal(env.store.rename(device.id, ' Work '), true);
  assert.equal(env.store.get(device.id).name, 'Work');
});

// ── Permissions, removal and the file ────────────────────────────────────────

test('command and approve start off, approve needs command, and taking command takes both', (t) => {
  const env = office(t);
  const { id, can } = pair(env.store);
  assert.deepEqual(can, []);
  assert.equal(env.store.permit(id, ['approve']), false);
  assert.deepEqual(env.store.get(id).can, []);
  assert.equal(env.store.permit(id, ['approve', 'command', 'command']), true);
  assert.deepEqual(env.store.get(id).can, ['command', 'approve']);
  assert.equal(env.store.permit(id, ['approve']), true);
  assert.deepEqual(env.store.get(id).can, []);
  assert.equal(env.store.permit(id, ['command', 'root']), false);
  assert.equal(env.store.permit('nobody-here', ['command']), false);
});

test('phones and keys survive a restart, and a removed phone is not in the file', (t) => {
  const env = office(t);
  const stays = pair(env.store, 'Stays');
  const goes = pair(env.store, 'Goes');
  env.store.permit(stays.id, ['command']);
  const keys = { push: { publicKey: 'PUSHPUBLIC', privateKey: 'PUSHPRIVATE' } };
  env.store.setKeys(keys);
  assert.equal(env.store.remove(goes.id), true);
  assert.equal(env.store.remove(goes.id), false);

  const again = env.open();
  assert.equal(again.state(), 'ready');
  assert.deepEqual(again.list().map((d) => [d.name, d.can]), [['Stays', ['command']]]);
  assert.deepEqual(again.keys(), keys);

  again.removeAll();
  assert.deepEqual(env.open().list(), []);
  assert.deepEqual(env.open().keys(), keys, 'the office keys are not a phone');
});

test('saving keys first thing after a restart keeps the phones', (t) => {
  const env = office(t);
  pair(env.store);
  env.open().setKeys({ push: { publicKey: 'a', privateKey: 'b' } });
  assert.equal(env.open().list().length, 1);
});

test('with sealing lost, removing all still takes them away', (t) => {
  const env = office(t);
  pair(env.store);
  env.cipher = none;
  env.store.removeAll();
  assert.deepEqual(env.store.list(), []);
});

test('what a caller gets back is a copy', (t) => {
  const env = office(t);
  const device = pair(env.store);
  env.store.get(device.id).can.push('command');
  env.store.list()[0].name = 'changed';
  env.store.keys().push = { publicKey: 'x', privateKey: 'y' };
  assert.deepEqual(env.store.get(device.id), device);
  assert.deepEqual(env.store.keys(), {});
});

test('while the app runs, memory is the truth and the file follows it', (t) => {
  const env = office(t);
  const gone = pair(env.store, 'Gone');
  const older = fs.readFileSync(env.file, 'utf8');
  env.store.remove(gone.id);
  fs.writeFileSync(env.file, older);
  assert.deepEqual(env.store.list(), []);
  pair(env.store, 'New');
  assert.deepEqual(env.open().list().map((d) => d.name), ['New']);
});

test('alerts are kept, and last seen is saved at most once a minute', (t) => {
  const env = office(t);
  const { id } = pair(env.store);
  const alerts = { kinds: ['decision'], subscription: { endpoint: 'https://push.example/x', keys: { p256dh: 'p', auth: 'a' } }, stopped: false };
  env.store.setAlerts(id, alerts);
  assert.deepEqual(env.open().get(id).alerts, alerts);

  env.store.seen(id, 2_000_000);
  assert.equal(env.open().get(id).lastSeen, 2_000_000);
  env.store.seen(id, 2_059_999);
  assert.equal(env.store.get(id).lastSeen, 2_059_999);
  assert.equal(env.open().get(id).lastSeen, 2_000_000);
  env.store.seen(id, 2_060_000);
  assert.equal(env.open().get(id).lastSeen, 2_060_000);
});

test('each change is announced with the phone it is about', (t) => {
  const env = office(t);
  const seen = [];
  env.store.onChange(() => { throw new Error('a listener that fails'); });
  const stop = env.store.onChange((e) => seen.push([e.what, e.id]));
  const { id } = pair(env.store);
  env.store.permit(id, ['command']);
  env.store.permit(id, ['command']);
  env.store.rename(id, 'Other');
  env.store.setAlerts(id, { kinds: [], subscription: null, stopped: true });
  env.store.seen(id, env.time);
  env.store.remove(id);
  assert.deepEqual(seen, [['added', id], ['permissions', id], ['name', id], ['alerts', id], ['removed', id]]);
  const other = pair(env.store).id;
  env.store.removeAll();
  assert.deepEqual(seen.at(-1), ['removed', other]);
  stop();
  pair(env.store);
  assert.equal(seen.length, 7);
});

test('a save that fails grants nothing, and still takes away', (t) => {
  const env = office(t);
  const { id } = pair(env.store);
  env.store.permit(id, ['command']);
  const got = env.store.tryCode(env.store.newCode().code, phone());
  // A file where the folder should be: nothing can be written there.
  fs.rmSync(env.dir, { recursive: true });
  fs.writeFileSync(env.dir, '');

  assert.equal(env.store.confirm(got.request, 'Second'), null);
  assert.equal(env.store.list().length, 1);
  assert.equal(env.store.permit(id, ['command', 'approve']), false);
  assert.deepEqual(env.store.get(id).can, ['command']);
  env.store.setKeys({ push: { publicKey: 'a', privateKey: 'b' } });
  assert.deepEqual(env.store.keys(), {});
  assert.equal(env.store.permit(id, []), false);
  assert.deepEqual(env.store.get(id).can, []);
  assert.equal(env.store.remove(id), false);
  assert.deepEqual(env.store.list(), []);
});

// ── Sealing, damage and modes ────────────────────────────────────────────────

const setAside = (env) => fs.readdirSync(env.dir).filter((n) => n.startsWith('secrets.json.unreadable-'));

/** The file's two envelopes, changed by `edit`, then opened by a new run. */
function reopened(env, edit) {
  const map = JSON.parse(fs.readFileSync(env.file, 'utf8'));
  edit(map);
  fs.writeFileSync(env.file, JSON.stringify(map));
  return env.open();
}

function assertDamaged(env, store) {
  assert.equal(store.state(), 'damaged');
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.keys(), {});
  assert.equal(fs.existsSync(env.file), false);
  assert.equal(setAside(env).length, 1);
}

for (const [what, text] of [['a cut', null], ['an empty', ''], ['a non-JSON', 'not json'], ['an empty map for a', '{}']]) {
  test(`${what} file is set aside and the state is damaged`, (t) => {
    const env = office(t);
    pair(env.store);
    const whole = fs.readFileSync(env.file, 'utf8');
    fs.writeFileSync(env.file, text ?? whole.slice(0, whole.length / 2));
    assertDamaged(env, env.open());
  });
}

test('after damage a phone can be paired again, and the state is ready once saved', (t) => {
  const env = office(t);
  pair(env.store);
  fs.writeFileSync(env.file, 'no');
  const store = env.open();
  assert.equal(store.state(), 'damaged');
  assert.ok(pair(store, 'Again'));
  assert.equal(store.state(), 'ready');
  assert.deepEqual(env.open().list().map((d) => d.name), ['Again']);
});

test('a value from the integrations store opens nothing here', (t) => {
  const env = office(t);
  const { createSealedStore } = loadTs('src/main/sealedStore.ts');
  const list = JSON.stringify([{ id: 'planted-phone', name: 'x', kind: 'ios', publicKey: publicKey(), can: ['command'], pairedAt: 1, alerts: { kinds: [], subscription: null, stopped: false } }]);
  for (const use of [{ kind: 'app' }, { kind: 'env' }, { kind: 'http', url: 'https://example.com' }]) {
    fs.rmSync(env.dir, { recursive: true, force: true });
    pair(env.open());
    // The hardest case: an envelope under this store's own key, saved for another use.
    const theirs = createSealedStore({ secretsFile: path.join(env.root, 'integration-secrets.json'), keyFile: path.join(env.dir, 'secret-store.key'), cipher: () => env.cipher });
    assert.equal(theirs.set('phone:devices', use, list).ok, true);
    const blob = JSON.parse(fs.readFileSync(path.join(env.root, 'integration-secrets.json'), 'utf8'))['phone:devices'];
    assertDamaged(env, reopened(env, (map) => { map['phone:devices'] = blob; }));
  }
});

test('a value from here opens nothing in the integrations store', (t) => {
  const env = office(t);
  const { createSealedStore } = loadTs('src/main/sealedStore.ts');
  pair(env.store);
  const theirs = createSealedStore({ secretsFile: env.file, keyFile: path.join(env.dir, 'secret-store.key'), cipher: () => env.cipher });
  assert.deepEqual(theirs.useOf('phone:devices'), { kind: 'phone' });
  for (const use of [{ kind: 'app' }, { kind: 'env' }, { kind: 'http', url: 'https://example.com' }]) {
    assert.equal(theirs.get('phone:devices', use), undefined);
    assert.equal(theirs.get('phone:keys', use), undefined);
  }
});

test('an envelope under another name, or with one value missing, opens nothing', (t) => {
  for (const edit of [
    (map) => { map['phone:devices'] = map['phone:keys']; },
    (map) => { delete map['phone:keys']; },
    (map) => { delete map['phone:devices']; }
  ]) {
    const env = office(t);
    pair(env.store);
    assertDamaged(env, reopened(env, edit));
  }
});

test('the folder is 0700 and every file in it 0600', { skip: process.platform === 'win32' }, (t) => {
  const env = office(t);
  fs.mkdirSync(env.dir, { mode: 0o755 });
  fs.chmodSync(env.dir, 0o755);
  pair(env.store);
  const mode = (p) => fs.statSync(p).mode & 0o777;
  assert.equal(mode(env.dir), 0o700);
  assert.deepEqual(fs.readdirSync(env.dir).sort(), ['secret-store.key', 'secrets.json']);
  for (const name of fs.readdirSync(env.dir)) assert.equal(mode(path.join(env.dir, name)), 0o600, name);

  fs.chmodSync(env.file, 0o644);
  fs.writeFileSync(env.file, 'no');
  env.open().state();
  assert.equal(mode(path.join(env.dir, setAside(env)[0])), 0o600);
});

test('no log line holds a private value', (t) => {
  const env = office(t);
  const asking = phone();
  const { code } = env.store.newCode();
  env.store.tryCode(wrong(code), asking);
  const got = env.store.tryCode(code, asking);
  const { id } = env.store.confirm(got.request, 'Secretname');
  env.store.permit(id, ['command']);
  env.store.rename(id, 'Othername');
  env.store.setAlerts(id, { kinds: [], subscription: { endpoint: 'https://push.example/ENDPOINT', keys: { p256dh: 'P256', auth: 'AUTH' } }, stopped: false });
  env.store.setKeys({ push: { publicKey: 'PUSHPUBLIC', privateKey: 'PUSHPRIVATE' } });
  env.store.remove(id);
  const all = env.lines.join('\n');
  for (const word of ['paired', 'renamed', 'permitted', 'removed']) assert.match(all, new RegExp(`${word}.*${id}`));
  for (const value of [code, got.request, asking.publicKey, asking.nonce, 'Secretname', 'Othername', 'ENDPOINT', 'P256', 'AUTH', 'PUSHPRIVATE']) {
    assert.equal(all.includes(value), false, value);
  }
});

// ── Linux: a key file anybody could have written ─────────────────────────────

/** Chromium's way on Linux: a fixed IV, a prefix that picks the key, and an empty password tried when the keyring's fails. */
const cbc = (key) => ({
  seal: (text) => { const c = createCipheriv('aes-256-cbc', key, Buffer.alloc(16, 32)); return Buffer.concat([c.update(text, 'utf8'), c.final()]); },
  open: (bytes) => { const d = createDecipheriv('aes-256-cbc', key, Buffer.alloc(16, 32)); return Buffer.concat([d.update(bytes), d.final()]).toString('utf8'); }
});
const peanuts = cbc(Buffer.alloc(32, 1));
const emptyPassword = cbc(Buffer.alloc(32, 2));

function linuxKeyring() {
  const ring = cbc(randomBytes(32));
  return {
    available: () => true,
    encrypt: (text) => Buffer.concat([Buffer.from('v11'), ring.seal(text)]),
    decrypt: (blob) => {
      const body = blob.subarray(3);
      if (blob.subarray(0, 3).toString() === 'v10') return peanuts.open(body);
      try { return ring.open(body); } catch { return emptyPassword.open(body); }
    }
  };
}

for (const [what, prefix, forger] of [['the fixed v10 key', 'v10', peanuts], ['an empty password', 'v11', emptyPassword]]) {
  test(`on Linux a key file sealed with ${what} plants no phone`, (t) => {
    const env = office(t, { cipher: linuxKeyring(), deps: { backend: () => 'gnome_libsecret' } });
    const { encodeStoreKey, sealSecret, storeCipher } = loadTs('src/core/sealedSecrets.ts');
    const key = randomBytes(32);
    const seal = (name, value) => sealSecret(storeCipher(key), name, { kind: 'phone' }, JSON.stringify(value));
    fs.mkdirSync(env.dir);
    const sealedKey = Buffer.concat([Buffer.from(prefix), forger.seal(encodeStoreKey(key))]);
    fs.writeFileSync(path.join(env.dir, 'secret-store.key'), JSON.stringify({ v: 1, k: sealedKey.toString('base64') }));
    const planted = { id: 'planted-phone', name: 'mine', kind: 'other', publicKey: 'x', can: ['command', 'approve'], pairedAt: 1, alerts: { kinds: [], subscription: null, stopped: false } };
    fs.writeFileSync(env.file, JSON.stringify({ 'phone:devices': seal('phone:devices', { stamp: 's', devices: [planted] }), 'phone:keys': seal('phone:keys', { stamp: 's', keys: {} }) }));
    assertDamaged(env, env.open({ backend: () => 'gnome_libsecret' }));
  });
}

test('on Linux what the keyring really sealed still opens', (t) => {
  const env = office(t, { cipher: linuxKeyring(), deps: { backend: () => 'gnome_libsecret' } });
  pair(env.store);
  const again = env.open({ backend: () => 'gnome_libsecret' });
  assert.equal(again.state(), 'ready');
  assert.equal(again.list().length, 1);
});

// ── Old values, unsaved removals, codes and repeats ──────────────────────────

for (const name of ['phone:devices', 'phone:keys']) {
  test(`an older ${name} alone cannot be put into the current file`, (t) => {
    const env = office(t);
    const { id } = pair(env.store, 'Stolen');
    const older = JSON.parse(fs.readFileSync(env.file, 'utf8'));
    env.store.remove(id);
    assertDamaged(env, reopened(env, (map) => { map[name] = older[name]; }));
  });
}

for (const [what, take, left] of [
  ['a removal', (s, id) => s.remove(id), []],
  ['removing all', (s) => s.removeAll(), []],
  ['a narrower permission', (s, id) => s.permit(id, []), [[]]]
]) {
  test(`${what} that could not be saved is saved at the next chance`, (t) => {
    const env = office(t);
    const { id } = pair(env.store);
    env.store.permit(id, ['command']);
    const keychain = env.cipher;
    env.cipher = none;
    assert.equal(take(env.store, id), false);
    env.cipher = keychain;
    env.store.list();
    assert.deepEqual(env.open().list().map((d) => d.can), left);
  });
}

test('removing all before the file could be opened still removes them', (t) => {
  const env = office(t);
  pair(env.store);
  env.store.setKeys({ push: { publicKey: 'a', privateKey: 'b' } });
  const keychain = env.cipher;
  env.cipher = none;
  const store = env.open();
  assert.equal(store.removeAll(), false);
  env.cipher = keychain;
  assert.deepEqual(store.list(), []);
  assert.deepEqual(env.open().list(), []);
  assert.deepEqual(env.open().keys(), { push: { publicKey: 'a', privateKey: 'b' } });
});

test('removing all says whether it was saved', (t) => {
  const env = office(t);
  pair(env.store);
  assert.equal(env.store.removeAll(), true);
});

test('ending the code drops it and any request that is waiting', (t) => {
  const env = office(t);
  const { code } = env.store.newCode();
  env.store.endCode();
  assert.equal(env.store.tryCode(code, phone()), null);
  const got = env.store.tryCode(env.store.newCode().code, phone());
  env.store.endCode();
  assert.equal(env.store.waiting(), null);
  assert.equal(env.store.confirm(got.request, 'Phone'), null);
});

test('a save that keeps failing is logged once a minute, also with no keychain', (t) => {
  const env = office(t);
  const { id } = pair(env.store);
  env.cipher = none;
  env.lines.length = 0;
  for (let i = 0; i < 100; i++) env.store.seen(id, 2_000_000 + i);
  assert.equal(env.lines.length, 1);
  assert.match(env.lines[0], /could not be saved/);
  env.time += 60_000;
  env.store.seen(id, 2_100_000);
  assert.equal(env.lines.length, 2);
});

test('a phone that pairs again with the same key replaces its old entry, also when full', (t) => {
  const env = office(t);
  const same = phone();
  const join = (name) => {
    const got = env.store.tryCode(env.store.newCode().code, same);
    return env.store.confirm(got.request, name);
  };
  const first = join('First');
  env.store.permit(first.id, ['command']);
  for (let i = 1; i < PHONE_LIMITS.phones; i++) pair(env.store);
  const seen = [];
  env.store.onChange((e) => seen.push([e.what, e.id]));
  const second = join('Second');
  assert.notEqual(second.id, first.id);
  assert.deepEqual(second.can, []);
  assert.equal(env.store.list().length, PHONE_LIMITS.phones);
  assert.equal(env.store.get(first.id), undefined);
  assert.deepEqual(seen, [['removed', first.id], ['added', second.id]]);
});

test('a key written another base64url way is the same phone', (t) => {
  const env = office(t);
  const same = phone();
  // 122 characters hold 91 bytes and 4 bits over, which decoding drops.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const other = same.publicKey.slice(0, -1) + alphabet[alphabet.indexOf(same.publicKey.at(-1)) ^ 1];
  assert.notEqual(other, same.publicKey);
  assert.deepEqual(Buffer.from(other, 'base64url'), Buffer.from(same.publicKey, 'base64url'));
  const join = (asking) => env.store.confirm(env.store.tryCode(env.store.newCode().code, asking).request, 'Phone');
  const first = join(same);
  for (let i = 1; i < PHONE_LIMITS.phones; i++) pair(env.store);
  const second = join({ ...same, publicKey: other });
  assert.equal(env.store.list().length, PHONE_LIMITS.phones);
  assert.equal(env.store.get(first.id), undefined);
  assert.ok(env.store.get(second.id));
});

// ── A system that cannot encrypt ─────────────────────────────────────────────

const none = { available: () => false, encrypt: () => { throw new Error('no'); }, decrypt: () => { throw new Error('no'); } };
const plain = { available: () => true, encrypt: () => { throw new Error('locked'); }, decrypt: () => { throw new Error('locked'); } };

for (const [what, over] of [
  ['no encryption', { cipher: none }],
  ['a keychain that does not answer', { cipher: plain }],
  ['the basic_text backend on Linux', { deps: { backend: () => 'basic_text' } }]
]) {
  test(`with ${what} the state is no-sealing and no function saves anything`, (t) => {
    const env = office(t, over);
    const store = env.store;
    assert.equal(store.state(), 'no-sealing');
    const { code, until } = store.newCode();
    assert.ok(until <= env.time, 'a code that never works');
    assert.equal(store.tryCode(code, phone()), null);
    assert.equal(store.waiting(), null);
    assert.equal(store.confirm('any-request', 'Phone'), null);
    store.decline('any-request');
    assert.deepEqual(store.list(), []);
    assert.equal(store.get('any-device'), undefined);
    assert.equal(store.permit('any-device', []), false);
    assert.equal(store.rename('any-device', 'Name'), false);
    store.setAlerts('any-device', { kinds: [], subscription: null, stopped: false });
    store.seen('any-device', env.time);
    assert.equal(store.remove('any-device'), false);
    store.removeAll();
    store.setKeys({ push: { publicKey: 'a', privateKey: 'b' } });
    assert.deepEqual(store.keys(), {});
    assert.equal(fs.existsSync(env.dir), false);
  });
}

test('sealing lost while running saves nothing and leaves the file, and a file is not damaged by it', (t) => {
  const env = office(t);
  const { id } = pair(env.store);
  const before = fs.readFileSync(env.file, 'utf8');
  const keychain = env.cipher;
  env.cipher = plain;
  assert.equal(env.store.state(), 'no-sealing');
  assert.equal(env.store.permit(id, ['command']), false);
  const late = env.open();
  assert.equal(late.state(), 'no-sealing');
  assert.deepEqual(late.list(), []);
  assert.equal(fs.readFileSync(env.file, 'utf8'), before);
  env.cipher = keychain;
  assert.equal(late.state(), 'ready');
  assert.equal(late.list().length, 1);
});
