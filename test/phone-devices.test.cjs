'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { readInvitation } = loadTs('src/shared/phone/relayProtocol.ts');
const { relayTag } = loadTs('src/main/phone/origins.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { askToPair, pairPhone: pair, newPhoneKey } = require('./phone-pairing.cjs');
const { keySet } = require('./phone-keys.cjs');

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
    dir: env.dir, cipher: () => env.cipher, now: () => env.time, log: (line) => env.lines.push(line), remoteInstructions: true, remoteApprovals: true, ...more
  });
  env.store = env.open(over.deps);
  env.file = path.join(env.dir, 'secrets.json');
  return env;
}

// ── Invitations and confirming (A4) ────────────────────────────────────────────────

test('nothing pairs before the desktop confirms, and the new phone may only read', (t) => {
  const env = office(t);
  const publicKey = newPhoneKey();
  const got = askToPair(env.store, { publicKey });
  assert.match(got.request, /^[A-Za-z0-9_-]{8,64}$/);
  assert.deepEqual(env.store.list(), []);

  const device = env.store.confirm(got.request, 'My phone');
  assert.match(device.id, /^[A-Za-z0-9_-]{8,64}$/);
  assert.deepEqual(
    { name: device.name, kind: device.kind, publicKey: device.publicKey, can: device.can, pairedAt: device.pairedAt, alerts: device.alerts },
    { name: 'My phone', kind: 'ios', publicKey, can: [], pairedAt: env.time, alerts: { kinds: [], subscription: null, stopped: false } }
  );
  assert.deepEqual(env.store.list(), [device]);
  assert.deepEqual(env.store.get(device.id), device);
  assert.equal(env.store.waiting(), null);
});

test('a declined or replaced request cannot be confirmed', (t) => {
  const env = office(t);
  const declined = askToPair(env.store);
  env.store.decline('not-the-request');
  assert.ok(env.store.waiting(), 'declining another request does nothing');
  env.store.decline(declined.request);
  assert.equal(env.store.waiting(), null);
  assert.equal(env.store.confirm(declined.request, 'Phone'), null);

  const replaced = askToPair(env.store);
  assert.ok(askToPair(env.store));
  assert.equal(env.store.confirm(replaced.request, 'Phone'), null);
  assert.deepEqual(env.store.list(), []);
});

test('a sixth phone is not let in', (t) => {
  const env = office(t);
  for (let i = 0; i < PHONE_LIMITS.phones; i++) assert.ok(pair(env.store));
  assert.equal(pair(env.store), null);
  assert.equal(env.store.list().length, PHONE_LIMITS.phones);
});

test('a name is trimmed, loses control and direction characters, and is never empty', (t) => {
  const env = office(t);
  const got = askToPair(env.store);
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

test('relay-10: a build without remote approvals neither gives the approve grant nor honours one on file', (t) => {
  assert.equal(loadTs('src/main/phone/remoteApprovals.ts').REMOTE_APPROVALS, false, 'on only after the Stage 5 sign-off');
  const env = office(t);
  const { id } = pair(env.store);
  assert.equal(env.store.permit(id, ['command', 'approve']), true);
  const off = env.open({ remoteApprovals: undefined });
  assert.deepEqual([off.get(id).can, off.list()[0].can], [['command'], ['command']]);
  assert.equal(off.permit(id, ['command', 'approve']), false);
  assert.deepEqual(off.get(id).can, ['command']);
  assert.equal(off.permit(id, ['command']), true);
  assert.deepEqual(env.open().get(id).can, ['command'], 'what was taken away is off the file too');
});

test('native-10: a build without remote instructions gives no grant and honours none on file', (t) => {
  assert.equal(loadTs('src/main/phone/remoteInstructions.ts').REMOTE_INSTRUCTIONS, false, 'on only from phase 4');
  const env = office(t);
  const { id } = pair(env.store);
  assert.equal(env.store.permit(id, ['command', 'approve']), true);
  // Approving needs commanding, so a build with approvals alone has neither.
  for (const remoteApprovals of [undefined, true]) {
    const off = env.open({ remoteInstructions: undefined, remoteApprovals });
    assert.deepEqual([off.get(id).can, off.list()[0].can, off.grantable(id)], [[], [], []]);
    for (const can of [['command'], ['command', 'approve'], ['approve']]) assert.equal(off.permit(id, can), false);
  }
  assert.deepEqual(env.open().get(id).can, ['command', 'approve'], 'a refusal changes nothing on file');
  assert.equal(env.open({ remoteInstructions: undefined }).permit(id, []), true);
  assert.deepEqual(env.open().get(id).can, [], 'it can still be taken away');
});

for (const [mode, hardware, most] of [
  ['full', {}, ['command', 'approve']],
  ['limited, without an authorization key', { authorize: null }, ['command']],
  ['limited, with one in software', { authorize: 'software' }, ['command']],
  ['view-only', { level: 'software', authorize: 'secure-enclave' }, []]
]) {
  test(`native-10: a phone that is ${mode} can be given ${most.join(' and ') || 'nothing'}`, (t) => {
    const env = office(t);
    const device = pair(env.store, 'Phone', { keys: keySet(hardware) });
    const { id } = device;
    assert.deepEqual(env.store.grantable(id), most);
    for (const can of [['command'], ['command', 'approve']]) {
      const may = can.every((p) => most.includes(p));
      const before = env.store.get(id).can;
      assert.equal(env.store.permit(id, can), may, can.join());
      assert.deepEqual(env.store.get(id).can, may ? can : before);
    }
    assert.equal(env.store.permit(id, []), true);

    // A file that says more than the phone's keys are good for.
    sealFile(env, [{ ...device, can: ['command', 'approve'] }], env.store.keys());
    const again = env.open();
    assert.deepEqual([again.get(id).can, again.list()[0].can], [most, most]);
  });
}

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
  const got = askToPair(env.store);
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
  const list = JSON.stringify([{ id: 'planted-phone', name: 'x', kind: 'ios', publicKey: newPhoneKey(), can: ['command'], pairedAt: 1, alerts: { kinds: [], subscription: null, stopped: false } }]);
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
  env.store.setKeys({ relay: relayConfig() });
  const { url, secret } = env.store.newInvitation('TICKET_SECRET_01', 'en');
  const publicKey = newPhoneKey();
  const got = env.store.beginCandidate({ publicKey, kind: 'ios', verificationCode: '042918', keys: keySet() });
  const { id } = env.store.confirm(got.request, 'Secretname');
  env.store.permit(id, ['command']);
  env.store.rename(id, 'Othername');
  env.store.setAlerts(id, { kinds: [], subscription: { endpoint: 'https://push.example/ENDPOINT', keys: { p256dh: 'P256', auth: 'AUTH' } }, stopped: false });
  env.store.setKeys({ push: { publicKey: 'PUSHPUBLIC', privateKey: 'PUSHPRIVATE' } });
  env.store.remove(id);
  const all = env.lines.join('\n');
  for (const line of ['[phone] paired', '[phone] permitted: command', '[phone] renamed', '[phone] removed']) {
    assert.equal(all.includes(line), true, line);
  }
  for (const value of [id, url, 'TICKET_SECRET_01', Buffer.from(secret).toString('base64url'), got.request, got.check, publicKey, 'Secretname', 'Othername', 'ENDPOINT', 'P256', 'AUTH', 'PUSHPRIVATE']) {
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

test('ending the invitation drops any request that is waiting', (t) => {
  const env = office(t);
  const got = askToPair(env.store);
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
  const same = { publicKey: newPhoneKey() };
  const join = (name) => pair(env.store, name, same);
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

test('a key written another base64url way is refused', (t) => {
  const env = office(t);
  const key = newPhoneKey();
  // 43 characters hold 32 bytes and 2 bits over, which decoding drops.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const other = key.slice(0, -1) + alphabet[alphabet.indexOf(key.at(-1)) ^ 1];
  assert.deepEqual(Buffer.from(other, 'base64url'), Buffer.from(key, 'base64url'));
  assert.equal(askToPair(env.store, { publicKey: other }), null);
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
    const inv = store.newInvitation('ticket_no_seal', 'en');
    assert.ok(inv.until <= env.time, 'an invitation that never works');
    assert.equal(store.beginCandidate({ publicKey: randomBytes(32).toString('base64url'), kind: 'ios', verificationCode: '123456', keys: keySet() }), null);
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
    store.setKeys({ push: { publicKey: 'a', privateKey: 'b' }, relay: relayConfig() });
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

// ── Relay credentials, invitations, candidate flow & full reset (relay-04) ──

function relayConfig(over = {}) {
  return {
    version: 3,
    routeId: 'route_test_012345',
    desktopPublicKey: randomBytes(32).toString('base64url'),
    desktopSecretKey: randomBytes(32).toString('base64url'),
    desktopToken: 'dtok_secret_token_12345',
    relayOrigin: 'https://relay.officespecies.com',
    ...over
  };
}

test('PhoneRelayConfig and v2 PhoneDevice fields persist across reload and validate on read', (t) => {
  const env = office(t);
  const relay = relayConfig();
  const push = { publicKey: 'PUSHPUBLIC', privateKey: 'PUSHPRIVATE' };
  env.store.setKeys({ push, relay });
  const device = pair(env.store, 'Relay Phone');
  assert.match(device.channelId, /^[A-Za-z0-9_-]{8,64}$/);

  const reloaded = env.open();
  assert.equal(reloaded.state(), 'ready');
  assert.deepEqual(reloaded.keys(), { push, relay });
  const [got] = reloaded.list();
  assert.equal(got.channelId, device.channelId);

  // Tampered relay config marks store damaged on reload
  const { createSealedStore } = loadTs('src/main/sealedStore.ts');
  const s = createSealedStore({ secretsFile: env.file, keyFile: path.join(env.dir, 'secret-store.key'), cipher: () => env.cipher });
  const parsedKeys = JSON.parse(s.get('phone:keys', { kind: 'phone' }));
  parsedKeys.keys.relay.version = 1;
  assert.equal(s.set('phone:keys', { kind: 'phone' }, JSON.stringify(parsedKeys)).ok, true);
  assert.equal(env.open().state(), 'damaged');
});

test('newInvitation builds a 2-minute X1 QR invitation and invalidates prior state', (t) => {
  const env = office(t);
  assert.throws(() => env.store.newInvitation('ticket_pair_001', 'en'));

  const relay = relayConfig();
  env.store.setKeys({ relay });
  const inv1 = env.store.newInvitation('ticket_pair_001', 'ja');
  assert.equal(inv1.until, env.time + PHONE_LIMITS.codeMs);
  assert.ok(inv1.secret instanceof Uint8Array);
  assert.equal(inv1.secret.byteLength, 32);
  assert.equal(inv1.secret.some((b) => b !== 0), true);

  const parsed = readInvitation(inv1.url, relayTag(relay.relayOrigin));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.routeId, relay.routeId);
  assert.equal(parsed.value.pairingTicket, 'ticket_pair_001');
  assert.equal(parsed.value.desktopPublicKeyB64u, relay.desktopPublicKey);
  assert.deepEqual(parsed.value.pairingSecret, inv1.secret);
  assert.equal(parsed.value.lang, 'ja');

  // Pending candidate is invalidated when a new invitation is generated
  const cand1 = env.store.beginCandidate({
    publicKey: randomBytes(32).toString('base64url'),
    kind: 'ios',
    verificationCode: '123456',
    keys: keySet()
  });
  assert.ok(cand1);
  const inv2 = env.store.newInvitation('ticket_pair_002', 'en');
  assert.notEqual(Buffer.from(inv2.secret).toString('hex'), Buffer.from(inv1.secret).toString('hex'));
  assert.equal(env.store.waiting(), null);
  assert.equal(env.store.confirm(cand1.request, 'Phone'), null);
});

test('beginCandidate allows one pending candidate at a time and expires or invalidates on decline/confirm', (t) => {
  const env = office(t);
  env.store.setKeys({ relay: relayConfig() });

  // No invitation yet
  const pk1 = randomBytes(32).toString('base64url');
  const pk2 = randomBytes(32).toString('base64url');
  assert.equal(env.store.beginCandidate({ publicKey: pk1, kind: 'ios', verificationCode: '042918', keys: keySet() }), null);

  // Malformed base64url publicKey is rejected cleanly
  env.store.newInvitation('ticket_pair_001', 'en');
  for (const badKey of ['', '!!!not-base64url!!!', 'abcd+efg/', 'abc=']) {
    assert.equal(env.store.beginCandidate({ publicKey: badKey, kind: 'ios', verificationCode: '042918', keys: keySet() }), null);
  }
  assert.equal(env.store.waiting(), null);

  // One pending candidate at a time
  const first = env.store.beginCandidate({ publicKey: pk1, kind: 'ios', verificationCode: '042918', keys: keySet() });
  assert.deepEqual(first, { request: first.request, check: '042918' });
  assert.deepEqual(env.store.waiting(), { request: first.request, check: '042918', kind: 'ios' });
  assert.equal(env.store.beginCandidate({ publicKey: pk2, kind: 'android', verificationCode: '999888', keys: keySet() }), null);
  assert.deepEqual(env.store.waiting(), { request: first.request, check: '042918', kind: 'ios' });

  // Declining verification-code mismatch invalidates the invitation immediately
  env.store.decline(first.request);
  assert.equal(env.store.waiting(), null);
  assert.equal(env.store.confirm(first.request, 'Phone'), null);
  assert.equal(env.store.beginCandidate({ publicKey: pk2, kind: 'android', verificationCode: '999888', keys: keySet() }), null);

  // Confirm consumes the invitation atomically
  env.store.newInvitation('ticket_pair_002', 'en');
  const second = env.store.beginCandidate({ publicKey: pk2, kind: 'android', verificationCode: '654321', keys: keySet() });
  assert.ok(second);
  const confirmed = env.store.confirm(second.request, 'Pixel');
  assert.ok(confirmed);
  assert.equal(confirmed.publicKey, pk2);
  assert.deepEqual(confirmed.can, []);
  assert.match(confirmed.channelId, /^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(env.store.confirm(second.request, 'Again'), null);
  assert.equal(env.store.beginCandidate({ publicKey: pk1, kind: 'ios', verificationCode: '111111', keys: keySet() }), null);

  // Expiry after 2 minutes invalidates both invitation and pending candidate
  env.store.newInvitation('ticket_pair_003', 'en');
  env.time += PHONE_LIMITS.codeMs;
  assert.equal(env.store.beginCandidate({ publicKey: pk1, kind: 'ios', verificationCode: '111111', keys: keySet() }), null);

  env.store.newInvitation('ticket_pair_004', 'en');
  const third = env.store.beginCandidate({ publicKey: pk1, kind: 'ios', verificationCode: '222222', keys: keySet() });
  assert.ok(third);
  env.time += PHONE_LIMITS.codeMs;
  assert.equal(env.store.waiting(), null);
  assert.equal(env.store.confirm(third.request, 'Late'), null);

  // endCode() cancels invitation immediately
  env.store.newInvitation('ticket_pair_005', 'en');
  env.store.endCode();
  assert.equal(env.store.beginCandidate({ publicKey: pk1, kind: 'ios', verificationCode: '333333', keys: keySet() }), null);
});

test('confirm with replaceId replaces an existing phone at 5-device cap with fresh channelId and view-only permissions', (t) => {
  const env = office(t);
  env.store.setKeys({ relay: relayConfig() });
  const paired = [];
  for (let i = 0; i < PHONE_LIMITS.phones; i++) paired.push(pair(env.store, `Phone ${i}`));
  const target = paired[2];
  env.store.permit(target.id, ['command', 'approve']);

  env.store.newInvitation('ticket_pair_replace', 'en');
  const candidate = env.store.beginCandidate({
    publicKey: randomBytes(32).toString('base64url'),
    kind: 'ios',
    verificationCode: '777888',
    keys: keySet()
  });
  assert.ok(candidate, 'beginCandidate allows candidate when 5 phones are paired so user can choose replaceId');

  // Without replaceId, 6th device is refused and pending stays available for selection
  assert.equal(env.store.confirm(candidate.request, 'New Phone'), null);
  assert.ok(env.store.waiting());

  // Unknown replaceId is refused without modifying any device
  assert.equal(env.store.confirm(candidate.request, 'New Phone', { replaceId: 'no-such-device' }), null);
  assert.equal(env.store.list().length, PHONE_LIMITS.phones);
  assert.ok(env.store.get(target.id));

  // Explicit replaceId revokes target, clears permissions to view-only, assigns fresh channelId
  const events = [];
  env.store.onChange((e) => events.push([e.what, e.id]));
  const replacement = env.store.confirm(candidate.request, 'Installed App', { replaceId: target.id });
  assert.ok(replacement);
  assert.notEqual(replacement.id, target.id);
  assert.notEqual(replacement.channelId, target.channelId);
  assert.match(replacement.channelId, /^[A-Za-z0-9_-]{8,64}$/);
  assert.deepEqual(replacement.can, [], 'replaced phone must start view-only');
  assert.equal(env.store.get(target.id), undefined);
  assert.equal(env.store.list().length, PHONE_LIMITS.phones);
  assert.deepEqual(events, [['removed', target.id], ['added', replacement.id]]);
  assert.equal(env.store.waiting(), null);

  const reloaded = env.open();
  assert.equal(reloaded.get(target.id), undefined);
  assert.deepEqual(reloaded.get(replacement.id).can, []);
  assert.equal(reloaded.get(replacement.id).channelId, replacement.channelId);
});

test('rotateRelay clears invitations, revokes all devices, and clears relay credentials on full reset', (t) => {
  const env = office(t);
  const push = { publicKey: 'PUSHPUBLIC', privateKey: 'PUSHPRIVATE' };
  const relay = relayConfig();
  env.store.setKeys({ push, relay });
  env.store.newInvitation('ticket_p1', 'en');
  const d1 = env.store.confirm(
    env.store.beginCandidate({ publicKey: randomBytes(32).toString('base64url'), kind: 'ios', verificationCode: '111222', keys: keySet() }).request,
    'Phone 1'
  );
  env.store.newInvitation('ticket_p2', 'en');
  const d2 = env.store.confirm(
    env.store.beginCandidate({ publicKey: randomBytes(32).toString('base64url'), kind: 'android', verificationCode: '333444', keys: keySet() }).request,
    'Phone 2'
  );
  env.store.newInvitation('ticket_pending', 'en');
  const pending = env.store.beginCandidate({ publicKey: randomBytes(32).toString('base64url'), kind: 'ios', verificationCode: '555666', keys: keySet() });
  assert.ok(pending);

  const removed = [];
  env.store.onChange((e) => { if (e.what === 'removed') removed.push(e.id); });
  env.store.rotateRelay();

  assert.deepEqual(removed, [d1.id, d2.id]);
  assert.deepEqual(env.store.list(), []);
  assert.equal(env.store.waiting(), null);
  assert.equal(env.store.confirm(pending.request, 'Late'), null);
  assert.equal(env.store.beginCandidate({ publicKey: randomBytes(32).toString('base64url'), kind: 'ios', verificationCode: '777888', keys: keySet() }), null);
  assert.deepEqual(env.store.keys(), { push });

  const reloaded = env.open();
  assert.deepEqual(reloaded.list(), []);
  assert.deepEqual(reloaded.keys(), { push });

  // rotateRelay before file could be opened still revokes devices and clears relay config at next chance
  reloaded.setKeys({ push, relay });
  reloaded.newInvitation('ticket_p3', 'en');
  reloaded.confirm(
    reloaded.beginCandidate({ publicKey: randomBytes(32).toString('base64url'), kind: 'ios', verificationCode: '999000', keys: keySet() }).request,
    'Phone 3'
  );
  const keychain = env.cipher;
  env.cipher = none;
  const locked = env.open();
  locked.rotateRelay();
  assert.deepEqual(locked.list(), []);
  assert.equal(locked.keys().relay, undefined);
  env.cipher = keychain;
  assert.deepEqual(locked.list(), []);
  assert.deepEqual(locked.keys(), { push });
  assert.deepEqual(env.open().list(), []);
  assert.deepEqual(env.open().keys(), { push });
});

test('the channels of removed and replaced phones are owed to the relay across a restart, until sent or reset', (t) => {
  const env = office(t);
  env.store.setKeys({ relay: relayConfig() });
  const same = { publicKey: newPhoneKey() };
  const [a, b] = [pair(env.store, 'A', same), pair(env.store, 'B')];
  const again = pair(env.store, 'A again', same);
  env.store.remove(b.id);
  const owed = (store) => store.keys().relay.pendingRevokes;
  let store = env.open();
  assert.deepEqual(owed(store), [a.channelId, b.channelId]);

  const { routeId } = store.keys().relay;
  store.revokeSent('another-route', a.channelId);
  assert.equal(owed(store).length, 2);
  store.revokeSent(routeId, a.channelId);
  store = env.open();
  assert.deepEqual(owed(store), [b.channelId]);

  // Removed before the file could be opened.
  const keychain = env.cipher;
  env.cipher = none;
  const locked = env.open();
  locked.removeAll();
  env.cipher = keychain;
  assert.deepEqual(owed(locked), [b.channelId, again.channelId]);

  locked.rotateRelay();
  locked.setKeys({ relay: relayConfig() });
  assert.equal(owed(env.open()), undefined);
});

test('the route a full reset leaves is owed to the relay across a restart, until sent', (t) => {
  const env = office(t);
  const relay = relayConfig();
  const { relayOrigin, routeId, desktopToken } = relay;
  env.store.setKeys({ relay });
  env.store.rotateRelay();
  env.store.setKeys({});
  assert.deepEqual(env.open().pendingResets(), [{ relayOrigin, routeId, desktopToken }]);

  // A second one, before the file could be opened.
  env.open().setKeys({ relay: { ...relay, routeId: 'route-2' } });
  const keychain = env.cipher;
  env.cipher = none;
  const locked = env.open();
  locked.rotateRelay();
  env.cipher = keychain;
  assert.deepEqual(locked.pendingResets().map((r) => r.routeId), [routeId, 'route-2']);

  locked.resetSent(routeId);
  assert.deepEqual(env.open().pendingResets().map((r) => r.routeId), ['route-2']);
});

test('relay logs never leak invitation URLs, secrets, tokens, verification codes, device IDs, or channelIds', (t) => {
  const env = office(t);
  const relay = relayConfig();
  env.store.setKeys({ relay });
  const inv = env.store.newInvitation('ticket_secret_999', 'en');
  const pk = randomBytes(32).toString('base64url');
  const cand = env.store.beginCandidate({ publicKey: pk, kind: 'ios', verificationCode: '482913', keys: keySet() });
  const device = env.store.confirm(cand.request, 'Alice iPhone');
  env.store.permit(device.id, ['command']);
  env.store.rename(device.id, 'Renamed iPhone');
  env.store.rotateRelay();

  const all = env.lines.join('\n');
  for (const action of ['[phone] paired', '[phone] permitted: command', '[phone] renamed', '[phone] rotated relay']) {
    assert.equal(all.includes(action), true, `missing log action ${action}`);
  }
  const secretB64u = Buffer.from(inv.secret).toString('base64url');
  for (const sensitive of [
    inv.url,
    secretB64u,
    'ticket_secret_999',
    relay.desktopToken,
    relay.desktopSecretKey,
    relay.desktopPublicKey,
    '482913',
    cand.request,
    pk,
    device.id,
    device.channelId,
    'Alice iPhone',
    'Renamed iPhone'
  ]) {
    assert.equal(all.includes(sensitive), false, `log leaked ${sensitive}`);
  }
});

// ── A file of the version that served phones itself (0.1.x) ─────────────────

/** Writes the sealed file as another run or version would, without the store. */
function sealFile(env, devices, keys) {
  const { createSealedStore } = loadTs('src/main/sealedStore.ts');
  fs.mkdirSync(env.dir, { recursive: true });
  const s = createSealedStore({ secretsFile: env.file, keyFile: path.join(env.dir, 'secret-store.key'), cipher: () => env.cipher });
  const use = { kind: 'phone' };
  assert.ok(s.setMany([
    { ref: 'phone:devices', use, plaintext: JSON.stringify({ stamp: 's', devices }) },
    { ref: 'phone:keys', use, plaintext: JSON.stringify({ stamp: 's', keys }) }
  ], []).ok);
  return () => ['phone:devices', 'phone:keys'].map((ref) => JSON.parse(s.get(ref, use)));
}
const oldPhone = (n) => ({ id: `old-phone-${n}`, name: `Old ${n}`, kind: 'ios', publicKey: newPhoneKey(), can: ['command'], pairedAt: 1, alerts: { kinds: [], subscription: null, stopped: false } });
const oldPhones = () => Array.from({ length: PHONE_LIMITS.phones }, (_, n) => oldPhone(n));
const PUSH = { publicKey: 'PUSHPUBLIC', privateKey: 'PUSHPRIVATE' };
const CHAIN = { address: '192.168.1.20', root: 'r', intermediate: 'i', intermediateKey: 'ik', server: 's', serverKey: 'sk' };

for (const [what, devices, keys] of [
  ['its own certificate keys', oldPhones, { push: PUSH, chain: CHAIN }],
  ['a certificate of the person\'s', oldPhones, { push: PUSH }],
  ['no phones', () => [], { push: PUSH, chain: CHAIN }]
]) {
  test(`an old-format file with ${what} starts afresh: no phones, no keys, five free places`, (t) => {
    const env = office(t);
    const onFile = sealFile(env, devices(), keys);
    const store = env.open();
    assert.equal(store.state(), 'ready');
    assert.deepEqual([store.list(), store.keys()], [[], {}]);
    assert.deepEqual(onFile().map((v) => v.devices ?? v.keys), [[], {}], 'gone from the file too');
    assert.deepEqual(setAside(env), [], 'no copy of the old keys is left');
    for (let i = 0; i < PHONE_LIMITS.phones; i++) assert.ok(pair(store));
    assert.equal(env.open().list().length, PHONE_LIMITS.phones);
  });
}

test('a current-format file is left byte for byte, registered or not, with phones or not', (t) => {
  const phones = oldPhones().map((d, n) => ({ ...d, channelId: `channel-${n}`, keys: keySet() }));
  for (const [devices, keys] of [[phones, { push: PUSH, relay: relayConfig() }], [phones, { push: PUSH }], [[], { push: PUSH }], [[], {}]]) {
    const env = office(t);
    sealFile(env, devices, keys);
    const before = fs.readFileSync(env.file, 'utf8');
    const store = env.open();
    assert.deepEqual([store.state(), store.list(), store.keys()], ['ready', devices, keys]);
    assert.equal(fs.readFileSync(env.file, 'utf8'), before);
  }
});

test('a phone without a channel is dropped from a registered file, and the rest stays', (t) => {
  const env = office(t);
  const good = { ...oldPhone(1), channelId: 'channel-1', keys: keySet() };
  const relay = relayConfig();
  sealFile(env, [oldPhone(0), good], { push: PUSH, relay, chain: CHAIN });
  assert.deepEqual([env.open().list(), env.open().keys()], [[good], { push: PUSH, relay }]);
});

test('a file that cannot be opened right now is left alone, and read once it can be', (t) => {
  const phones = [{ ...oldPhone(1), channelId: 'channel-1', keys: keySet() }];
  const keys = { push: PUSH, relay: relayConfig() };
  const cannot = {
    'the keyring is locked': (env) => { const c = env.cipher; env.cipher = none; return () => { env.cipher = c; }; },
    'the keyring locks after it answered once': (env) => {
      const c = env.cipher;
      let answers = 1;
      env.cipher = { available: () => true, encrypt: (x) => c.encrypt(x), decrypt: (b) => { if (answers-- > 0) return c.decrypt(b); throw new Error('locked'); } };
      return () => { env.cipher = c; };
    }
  };
  // Root and Windows read a file whatever its mode.
  if (process.platform !== 'win32' && process.getuid() !== 0) {
    for (const name of ['secrets.json', 'secret-store.key']) {
      cannot[`${name} cannot be read`] = (env) => { fs.chmodSync(path.join(env.dir, name), 0); return () => fs.chmodSync(path.join(env.dir, name), 0o600); };
    }
  }
  for (const [why, lock] of Object.entries(cannot)) {
    const env = office(t);
    sealFile(env, phones, keys);
    const before = fs.readFileSync(env.file, 'utf8');
    const unlock = lock(env);
    const store = env.open();
    assert.equal(store.state(), why.endsWith('cannot be read') ? 'unreadable' : 'no-sealing', why);
    assert.deepEqual(store.list(), [], why);
    unlock();
    assert.equal(fs.readFileSync(env.file, 'utf8'), before, why);
    assert.deepEqual([store.state(), store.list(), store.keys()], ['ready', phones, keys], why);
  }
});

test('only asking for it sets files the system won\'t open aside, and never while the keyring is locked', { skip: process.platform === 'win32' || process.getuid() === 0 }, (t) => {
  for (const [name, moved] of [['secrets.json', ['secrets.json']], ['secret-store.key', ['secret-store.key', 'secrets.json']]]) {
    const env = office(t);
    sealFile(env, [{ ...oldPhone(1), channelId: 'channel-1', keys: keySet() }], { push: PUSH, relay: relayConfig() });
    const file = path.join(env.dir, name);
    const bytes = fs.readFileSync(file);
    const before = fs.readdirSync(env.dir).sort();
    fs.chmodSync(file, 0);
    const store = env.open();
    store.list();
    assert.equal(store.removeAll(), false);
    store.rotateRelay();
    store.setKeys({});
    const keychain = env.cipher;
    env.cipher = none;
    assert.equal(store.state(), 'no-sealing');
    store.setUnreadableAside();
    env.cipher = keychain;
    assert.deepEqual([fs.readdirSync(env.dir).sort(), store.state()], [before, 'unreadable'], name);

    store.setUnreadableAside();
    assert.equal(store.state(), 'ready', name);
    assert.equal(store.removeAll(), true);
    const aside = fs.readdirSync(env.dir).filter((f) => f.includes('.set-aside-')).sort();
    assert.deepEqual(aside.map((f) => f.split('.set-aside-')[0]), moved);
    const kept = path.join(env.dir, aside.find((f) => f.startsWith(name)));
    fs.chmodSync(kept, 0o600);
    assert.deepEqual(fs.readFileSync(kept), bytes);
    assert.equal(env.open().state(), 'ready');
  }
  const readable = office(t);
  pair(readable.store);
  const before = fs.readdirSync(readable.dir);
  readable.store.setUnreadableAside();
  assert.deepEqual(fs.readdirSync(readable.dir), before, 'a file that opens stays');
});

// ── The phone's hardware keys (native-10) ───────────────────────────────────

test('a phone is kept with exactly the keys it asked with, also after a restart', (t) => {
  const env = office(t);
  const keys = keySet({ level: 'strongbox', authorize: 'trusted-environment' });
  const device = pair(env.store, 'Phone', { keys: { ...keys } });
  assert.deepEqual(device.keys, keys);
  assert.deepEqual(env.open().get(device.id).keys, keys);
});

test('a phone without valid keys is not taken as a candidate', (t) => {
  const env = office(t);
  env.store.setKeys({ relay: relayConfig() });
  env.store.newInvitation('ticket_pair_001', 'en');
  const good = keySet();
  for (const keys of [undefined, null, {}, { ...good, identity: 'x' }, { ...good, level: 'best' }, { ...good, authorize: { key: 'x', level: 'software' } }, { ...good, more: 1 }]) {
    assert.equal(env.store.beginCandidate({ publicKey: newPhoneKey(), kind: 'ios', verificationCode: '123456', keys }), null);
  }
  assert.ok(env.store.beginCandidate({ publicKey: newPhoneKey(), kind: 'ios', verificationCode: '123456', keys: good }));
});

test('a registration of version 2 is dropped once with its phones and keys, and the relay is owed its reset', (t) => {
  for (const devices of [[], oldPhones().map((d, n) => ({ ...d, channelId: `channel-${n}` }))]) {
    const env = office(t);
    const relay = relayConfig({ version: 2, pwaOrigin: 'https://phone.officespecies.com', pendingRevokes: ['channel-9'] });
    const { relayOrigin, routeId, desktopToken } = relay;
    const onFile = sealFile(env, devices, { push: PUSH, relay });
    const store = env.open();
    assert.deepEqual([store.state(), store.list(), store.keys()], ['ready', [], {}]);
    assert.deepEqual(store.pendingResets(), [{ relayOrigin, routeId, desktopToken }]);
    assert.deepEqual(onFile().map((v) => v.devices ?? v.keys), [[], {}], 'gone from the file too');
    assert.deepEqual(setAside(env), []);

    assert.equal(env.open().pendingResets().length, 1, 'owed once, also after another start');
    store.resetSent(routeId);
    const next = env.open();
    assert.deepEqual([next.state(), next.pendingResets()], ['ready', []]);
    assert.ok(pair(next));
  }
});

test('a phone on file without valid keys is dropped, and the relay is owed its channel', (t) => {
  for (const keys of [undefined, {}, { ...keySet(), identity: 'x' }]) {
    const env = office(t);
    const good = { ...oldPhone(1), channelId: 'channel-1', keys: keySet() };
    const relay = relayConfig();
    sealFile(env, [{ ...oldPhone(0), channelId: 'channel-0', keys }, good], { push: PUSH, relay });
    for (const store of [env.open(), env.open()]) {
      assert.deepEqual([store.list(), store.keys()], [[good], { push: PUSH, relay: { ...relay, pendingRevokes: ['channel-0'] } }]);
    }
  }
});
