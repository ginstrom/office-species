'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const {
  PHONE_PROTOCOL, MIN_PHONE_PROTOCOL, SUPPORTED_PHONE_PROTOCOL,
  readFromPhone, readFromOffice, negotiatePhoneVersion, verifyNegotiatedWelcome
} = loadTs('src/shared/phone/protocol.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const relay = loadTs('src/shared/phone/relayProtocol.ts');

const { ownVersions, writeOpening } = loadTs('src/shared/phone/channel.ts');
const OPENING = writeOpening(ownVersions(relay.RELAY_PROTOCOL_VERSION));
const OTHER_OPENING = writeOpening({ use: 2, min: 1, max: 2 });

const utf8 = (s) => new TextEncoder().encode(s);
const fromUtf8 = (b) => new TextDecoder().decode(b);

test.before(async () => {
  await noise.readyNoise();
});

// ── Limits & Protocol Version Negotiation ────────────────────────────────────

test('PHONE_LIMITS includes relay bounds while keeping existing limits intact', () => {
  assert.equal(PHONE_LIMITS.fromPhoneBytes, 65536);
  assert.equal(PHONE_LIMITS.phones, 5);
  // A whole Noise message behind the longest header a frame can have.
  assert.equal(PHONE_LIMITS.relayFrameBytes, 65_535 + relay.RELAY_FRAME_HEADER_BYTES + 64);
  assert.equal(PHONE_LIMITS.officeMessageBytes, 1_048_576);
  assert.equal(PHONE_LIMITS.relayBackoffMinMs, 1_000);
  assert.equal(PHONE_LIMITS.relayBackoffMaxMs, 60_000);
  // The parts of the longest message, all waiting at once.
  assert.ok(PHONE_LIMITS.relayPendingBytes >= 17 * PHONE_LIMITS.relayFrameBytes);
});

test('inner protocol version negotiation rejects downgrades and unsupported versions', () => {
  assert.equal(MIN_PHONE_PROTOCOL, 6);
  assert.equal(PHONE_PROTOCOL, 6);
  assert.deepEqual(SUPPORTED_PHONE_PROTOCOL, { min: 6, max: 6 });

  assert.equal(negotiatePhoneVersion({ v: 6 }), 6);
  assert.equal(negotiatePhoneVersion({ v: 7, minV: 6 }), 6);
  assert.equal(negotiatePhoneVersion({ v: 6, minV: 5 }), 6);

  // Downgrades and unsupported versions
  assert.equal(negotiatePhoneVersion({ v: 5 }), null);
  assert.equal(negotiatePhoneVersion({ v: 5, minV: 4 }), null);
  assert.equal(negotiatePhoneVersion({ v: 7 }), null);
  assert.equal(negotiatePhoneVersion({ v: 8, minV: 7 }), null);
  assert.equal(negotiatePhoneVersion({ v: 6, minV: 7 }), null);
  assert.equal(negotiatePhoneVersion({ v: 0 }), null);

  // Welcome negotiation check rejects silent downgrade
  const snapshot = {
    office: { name: 'Mac', lang: 'en' }, people: 0, needs: [], questions: [], approvals: [],
    jobs: [], agents: [], controls: [], features: { claude: null, codex: null }
  };
  const welcomeV6 = { t: 'welcome', v: 6, time: 1, can: [], n: 0, snapshot, alerts: { key: 'k', kinds: [], stopped: false, n: 0 } };
  assert.equal(verifyNegotiatedWelcome(welcomeV6, 6), true);
  assert.equal(verifyNegotiatedWelcome({ ...welcomeV6, v: 5 }, 6), false);
  assert.equal(verifyNegotiatedWelcome({ ...welcomeV6, v: 7 }, 6), false);

  // Validators reject downgraded welcome.v / auth.v and malformed minV > v
  assert.equal(readFromOffice({ t: 'hello', v: 6, minV: 7, office: 'o', run: 'r', nonce: 'n', lang: 'en' }), null);
  assert.notEqual(readFromOffice({ t: 'hello', v: 6, minV: 6, office: 'o', run: 'r', nonce: 'n', lang: 'en' }), null);
  assert.equal(readFromOffice({ ...welcomeV6, v: 5 }), null);
  assert.notEqual(readFromOffice(welcomeV6), null);

  const auth = { t: 'auth', v: 6, minV: 6, device: 'device-01', sig: 'A'.repeat(86) };
  assert.notEqual(readFromPhone(auth), null);
  assert.equal(readFromPhone({ ...auth, v: 5 }), null);
  assert.equal(readFromPhone({ ...auth, v: 6, minV: 7 }), null);
});

// ── Noise Pairing Handshake (IKpsk1) ─────────────────────────────────────────

test('pairing handshake succeeds with matching desktop key and QR secret and yields identical verification code', () => {
  const desktopKeys = noise.generateStaticKeyPair();
  const phoneKeys = noise.generateStaticKeyPair();
  const psk = noise.generatePairingSecret();
  const routeId = 'route_test_01';

  const phone = noise.createPairingHandshake({
    role: 'phone',
    opening: OPENING,
    routeId,
    localStatic: phoneKeys,
    remoteStaticPublicKey: desktopKeys.publicKey,
    pairingSecret: psk
  });
  const desktop = noise.createPairingHandshake({
    role: 'desktop',
    opening: OPENING,
    routeId,
    localStatic: desktopKeys,
    pairingSecret: psk
  });

  const msg1 = phone.writeMessage(utf8('pair-req'));
  assert.equal(fromUtf8(desktop.readMessage(msg1)), 'pair-req');
  const msg2 = desktop.writeMessage(utf8('pair-ack'));
  assert.equal(fromUtf8(phone.readMessage(msg2)), 'pair-ack');

  assert.equal(phone.complete, true);
  assert.equal(desktop.complete, true);

  const phoneSession = phone.split();
  const desktopSession = desktop.split();

  assert.deepEqual(phoneSession.handshakeHash, desktopSession.handshakeHash);
  assert.deepEqual(desktopSession.remoteStaticPublicKey, phoneKeys.publicKey);
  assert.deepEqual(phoneSession.remoteStaticPublicKey, desktopKeys.publicKey);

  const phoneCode = phoneSession.verificationCode();
  const desktopCode = desktopSession.verificationCode();
  assert.match(phoneCode, /^\d{6}$/);
  assert.equal(phoneCode, desktopCode);
  assert.equal(noise.deriveVerificationCode(phoneSession.handshakeHash), phoneCode);

  // Bidirectional encrypted transport
  const c1 = phoneSession.encrypt(utf8('hello desktop'));
  assert.equal(fromUtf8(desktopSession.decrypt(c1)), 'hello desktop');
  const c2 = desktopSession.encrypt(utf8('hello phone'));
  assert.equal(fromUtf8(phoneSession.decrypt(c2)), 'hello phone');

  phoneSession.destroy();
  desktopSession.destroy();
});

test('pairing fails when desktop public key, QR secret, route, version, or role mismatches', () => {
  const desktopKeys = noise.generateStaticKeyPair();
  const wrongDesktopKeys = noise.generateStaticKeyPair();
  const phoneKeys = noise.generateStaticKeyPair();
  const psk = noise.generatePairingSecret();
  const wrongPsk = noise.generatePairingSecret();
  const routeId = 'route_test_02';

  // 1. Mismatched desktop public key
  {
    const phone = noise.createPairingHandshake({
      role: 'phone', opening: OPENING, routeId,
      localStatic: phoneKeys, remoteStaticPublicKey: wrongDesktopKeys.publicKey, pairingSecret: psk
    });
    const desktop = noise.createPairingHandshake({
      role: 'desktop', opening: OPENING, routeId,
      localStatic: desktopKeys, pairingSecret: psk
    });
    const msg1 = phone.writeMessage();
    assert.throws(() => desktop.readMessage(msg1));
  }

  // 2. Mismatched QR pairing secret (desktop must reject msg1 immediately)
  {
    const phone = noise.createPairingHandshake({
      role: 'phone', opening: OPENING, routeId,
      localStatic: phoneKeys, remoteStaticPublicKey: desktopKeys.publicKey, pairingSecret: wrongPsk
    });
    const desktop = noise.createPairingHandshake({
      role: 'desktop', opening: OPENING, routeId,
      localStatic: desktopKeys, pairingSecret: psk
    });
    const msg1 = phone.writeMessage();
    assert.throws(() => desktop.readMessage(msg1));
  }

  // 3. Mismatched role (two phones or two desktops, or pairing vs session mode)
  {
    const phoneA = noise.createPairingHandshake({
      role: 'phone', opening: OPENING, routeId,
      localStatic: phoneKeys, remoteStaticPublicKey: desktopKeys.publicKey, pairingSecret: psk
    });
    const phoneB = noise.createPairingHandshake({
      role: 'phone', opening: OPENING, routeId,
      localStatic: desktopKeys, remoteStaticPublicKey: desktopKeys.publicKey, pairingSecret: psk
    });
    const msg1 = phoneA.writeMessage();
    assert.throws(() => phoneB.readMessage(msg1));

    const desktopA = noise.createPairingHandshake({
      role: 'desktop', opening: OPENING, routeId,
      localStatic: desktopKeys, pairingSecret: psk
    });
    assert.throws(() => desktopA.writeMessage());
  }

  // 4. Mismatched routeId or opening
  {
    const phone = noise.createPairingHandshake({
      role: 'phone', opening: OPENING, routeId: 'route_A',
      localStatic: phoneKeys, remoteStaticPublicKey: desktopKeys.publicKey, pairingSecret: psk
    });
    const desktopWrongRoute = noise.createPairingHandshake({
      role: 'desktop', opening: OPENING, routeId: 'route_B',
      localStatic: desktopKeys, pairingSecret: psk
    });
    assert.throws(() => desktopWrongRoute.readMessage(phone.writeMessage()));

    const desktopWrongVer = noise.createPairingHandshake({
      role: 'desktop', opening: OTHER_OPENING, routeId: 'route_A',
      localStatic: desktopKeys, pairingSecret: psk
    });
    assert.throws(() => desktopWrongVer.readMessage(phone.writeMessage()));
  }

  // 5. All-zero or wrong-length pairing secret rejected
  assert.throws(() => noise.createPairingHandshake({
    role: 'desktop', opening: OPENING, routeId, localStatic: desktopKeys, pairingSecret: new Uint8Array(32)
  }));
  assert.throws(() => noise.createPairingHandshake({
    role: 'desktop', opening: OPENING, routeId, localStatic: desktopKeys, pairingSecret: new Uint8Array(16)
  }));
});

// ── Reconnect Session Handshake (KK) & Transport Security ────────────────────

test('reconnect handshake authenticates pinned keys and binds channelId', () => {
  const desktopKeys = noise.generateStaticKeyPair();
  const phoneKeys = noise.generateStaticKeyPair();
  const wrongPhoneKeys = noise.generateStaticKeyPair();
  const routeId = 'route_sess_01';
  const channelId = 'chan_abc123';

  const phone = noise.createSessionHandshake({
    role: 'phone', opening: OPENING, routeId, channelId,
    localStatic: phoneKeys, remoteStaticPublicKey: desktopKeys.publicKey
  });
  const desktop = noise.createSessionHandshake({
    role: 'desktop', opening: OPENING, routeId, channelId,
    localStatic: desktopKeys, remoteStaticPublicKey: phoneKeys.publicKey
  });

  desktop.readMessage(phone.writeMessage());
  phone.readMessage(desktop.writeMessage());

  const ps = phone.split();
  const ds = desktop.split();
  assert.deepEqual(ps.handshakeHash, ds.handshakeHash);
  assert.equal(fromUtf8(ds.decrypt(ps.encrypt(utf8('sync')))), 'sync');

  // Wrong pinned phone key fails immediately
  const p2 = noise.createSessionHandshake({
    role: 'phone', opening: OPENING, routeId, channelId,
    localStatic: wrongPhoneKeys, remoteStaticPublicKey: desktopKeys.publicKey
  });
  const d2 = noise.createSessionHandshake({
    role: 'desktop', opening: OPENING, routeId, channelId,
    localStatic: desktopKeys, remoteStaticPublicKey: phoneKeys.publicKey
  });
  assert.throws(() => d2.readMessage(p2.writeMessage()));

  // Channel mismatch (malicious relay swaps phone onto another channel) fails immediately
  const p3 = noise.createSessionHandshake({
    role: 'phone', opening: OPENING, routeId, channelId: 'chan_1',
    localStatic: phoneKeys, remoteStaticPublicKey: desktopKeys.publicKey
  });
  const d3 = noise.createSessionHandshake({
    role: 'desktop', opening: OPENING, routeId, channelId: 'chan_2',
    localStatic: desktopKeys, remoteStaticPublicKey: phoneKeys.publicKey
  });
  assert.throws(() => d3.readMessage(p3.writeMessage()));
});

test('transport decrypt rejects bit-flipped ciphertext, replayed frames, reordered frames, and wrong channel binding', () => {
  const desktopKeys = noise.generateStaticKeyPair();
  const phoneKeys = noise.generateStaticKeyPair();
  const phoneKeysB = noise.generateStaticKeyPair();

  function openPair(pKeys, channelId) {
    const p = noise.createSessionHandshake({
      role: 'phone', opening: OPENING, routeId: 'r1', channelId,
      localStatic: pKeys, remoteStaticPublicKey: desktopKeys.publicKey
    });
    const d = noise.createSessionHandshake({
      role: 'desktop', opening: OPENING, routeId: 'r1', channelId,
      localStatic: desktopKeys, remoteStaticPublicKey: pKeys.publicKey
    });
    d.readMessage(p.writeMessage());
    p.readMessage(d.writeMessage());
    return { ps: p.split(), ds: d.split() };
  }

  const chA = openPair(phoneKeys, 'chan_A');
  const chB = openPair(phoneKeysB, 'chan_B');

  const f0 = chA.ps.encrypt(utf8('frame-0'));
  const f1 = chA.ps.encrypt(utf8('frame-1'));
  const f2 = chA.ps.encrypt(utf8('frame-2'));

  // Bit-flipped ciphertext / tag must fail without advancing nonce
  const tampered = new Uint8Array(f0);
  tampered[0] ^= 0x01;
  assert.throws(() => chA.ds.decrypt(tampered));

  // Reordered frame (f1 before f0) must fail
  assert.throws(() => chA.ds.decrypt(f1));

  // Cross-channel injection must fail
  assert.throws(() => chB.ds.decrypt(f0));

  // Valid f0 decrypts, then replay of f0 must fail
  assert.equal(fromUtf8(chA.ds.decrypt(f0)), 'frame-0');
  assert.throws(() => chA.ds.decrypt(f0));

  // Remaining ordered frames decrypt cleanly
  assert.equal(fromUtf8(chA.ds.decrypt(f1)), 'frame-1');
  assert.equal(fromUtf8(chA.ds.decrypt(f2)), 'frame-2');

  // Associated-data mismatch fails
  const adBound = chA.ps.encrypt(utf8('secret'), utf8('chan_A'));
  assert.throws(() => chA.ds.decrypt(adBound, utf8('chan_B')));
  assert.equal(fromUtf8(chA.ds.decrypt(adBound, utf8('chan_A'))), 'secret');
});

test('a session refuses to send or take a message over the 65,535 bytes the Noise standard allows, and goes on', () => {
  const desktop = noise.generateStaticKeyPair();
  const phone = noise.generateStaticKeyPair();
  const both = { opening: OPENING, routeId: 'route_0123456789', channelId: 'chn_0123456789' };
  const a = noise.createSessionHandshake({ ...both, role: 'phone', localStatic: phone, remoteStaticPublicKey: desktop.publicKey });
  const b = noise.createSessionHandshake({ ...both, role: 'desktop', localStatic: desktop, remoteStaticPublicKey: phone.publicKey });
  b.readMessage(a.writeMessage());
  a.readMessage(b.writeMessage());
  const [phoneSession, desktopSession] = [a.split(), b.split()];
  const LONGEST = 65_535 - 16;
  for (const [from, to] of [[desktopSession, phoneSession], [phoneSession, desktopSession]]) {
    const longest = new Uint8Array(crypto.randomBytes(LONGEST));
    const sent = from.encrypt(longest);
    assert.equal(sent.byteLength, 65_535);
    assert.ok(Buffer.from(to.decrypt(sent)).equals(longest));
    for (const size of [LONGEST + 1, 100_000]) assert.throws(() => from.encrypt(new Uint8Array(size)), /too long/, `${size} bytes`);
    // Refused for its length, and not only because it's no good.
    assert.throws(() => to.decrypt(new Uint8Array(65_536)), /too long/);
    assert.throws(() => to.decrypt(new Uint8Array(65_535)), /cannot be decrypted/);
    // Neither refusal used up a number.
    assert.equal(fromUtf8(to.decrypt(from.encrypt(utf8('next')))), 'next');
  }
});

test('a handshake message over 65,535 bytes is neither sent nor taken', () => {
  const desktop = noise.generateStaticKeyPair();
  const phone = noise.generateStaticKeyPair();
  const both = { opening: OPENING, routeId: 'route_0123456789', channelId: 'chn_0123456789' };
  const pair = () => [
    noise.createSessionHandshake({ ...both, role: 'phone', localStatic: phone, remoteStaticPublicKey: desktop.publicKey }),
    noise.createSessionHandshake({ ...both, role: 'desktop', localStatic: desktop, remoteStaticPublicKey: phone.publicKey })
  ];
  // An ephemeral key and a tag go with it.
  const LONGEST = 65_535 - 32 - 16;
  const [a, b] = pair();
  const message = a.writeMessage(new Uint8Array(LONGEST));
  assert.equal(message.byteLength, 65_535);
  assert.equal(b.readMessage(message).byteLength, LONGEST);
  const [c, d] = pair();
  assert.throws(() => c.writeMessage(new Uint8Array(LONGEST + 1)), /too long/);
  assert.throws(() => c.split(), 'nothing can be done with it after that');
  assert.throws(() => d.readMessage(new Uint8Array(65_536)), /too long/);
});

test('Noise primitives and full IK transcript match independent node:crypto BLAKE2b-512, X25519, and ChaCha20-Poly1305', () => {
  // Independent Node OpenSSL reference helpers for Noise_IK_25519_ChaChaPoly_BLAKE2b
  const blake2b = (buf) => crypto.createHash('blake2b512').update(buf).digest();
  const hmacBlake2b = (key, data) => {
    const bKey = Buffer.alloc(128);
    (key.length > 128 ? blake2b(key) : key).copy(bKey);
    const ipad = Buffer.alloc(128);
    const opad = Buffer.alloc(128);
    for (let i = 0; i < 128; i++) {
      ipad[i] = bKey[i] ^ 0x36;
      opad[i] = bKey[i] ^ 0x5c;
    }
    return blake2b(Buffer.concat([opad, blake2b(Buffer.concat([ipad, data]))]));
  };
  const hkdf2 = (ck, ikm) => {
    const t = hmacBlake2b(ck, ikm);
    const o1 = hmacBlake2b(t, Buffer.from([1]));
    const o2 = hmacBlake2b(t, Buffer.concat([o1, Buffer.from([2])]));
    return [o1, o2];
  };
  const x25519Dh = (sk, pk) => {
    const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), Buffer.from(sk)]);
    const spki = Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), Buffer.from(pk)]);
    return crypto.diffieHellman({
      privateKey: crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }),
      publicKey: crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' })
    });
  };
  const aeadDecrypt = (k, n, ad, ct) => {
    const nonce = Buffer.alloc(12);
    nonce.writeBigUInt64LE(BigInt(n), 4);
    const decipher = crypto.createDecipheriv('chacha20-poly1305', k, nonce, { authTagLength: 16 });
    decipher.setAAD(ad);
    decipher.setAuthTag(ct.subarray(ct.length - 16));
    return Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
  };

  const a = noise.generateStaticKeyPair();
  const b = noise.generateStaticKeyPair();
  const psk = noise.generatePairingSecret();
  const prologue = utf8('vector-prologue');

  // Cross-check Noise_IK msg1 independently using OpenSSL primitives
  const initIk = noise.createHandshake({
    pattern: 'IK', initiator: true, prologue, localStatic: a, remoteStaticPublicKey: b.publicKey
  });
  const respIk = noise.createHandshake({
    pattern: 'IK', initiator: false, prologue, localStatic: b
  });
  const msg1 = initIk.writeMessage(utf8('hello-ik'));

  const nameBuf = Buffer.alloc(64);
  Buffer.from('Noise_IK_25519_ChaChaPoly_BLAKE2b').copy(nameBuf);
  let h = blake2b(Buffer.concat([nameBuf, Buffer.from(prologue)]));
  h = blake2b(Buffer.concat([h, Buffer.from(b.publicKey)]));
  const re = Buffer.from(msg1.subarray(0, 32));
  h = blake2b(Buffer.concat([h, re]));
  let ck = nameBuf;
  let k;
  [ck, k] = hkdf2(ck, x25519Dh(b.secretKey, re));
  const encS = Buffer.from(msg1.subarray(32, 80));
  const decS = aeadDecrypt(k.subarray(0, 32), 0, h, encS);
  assert.deepEqual(decS, Buffer.from(a.publicKey));
  h = blake2b(Buffer.concat([h, encS]));
  [ck, k] = hkdf2(ck, x25519Dh(b.secretKey, decS));
  const decPayload = aeadDecrypt(k.subarray(0, 32), 0, h, Buffer.from(msg1.subarray(80)));
  assert.equal(decPayload.toString('utf8'), 'hello-ik');

  assert.equal(fromUtf8(respIk.readMessage(msg1)), 'hello-ik');
  assert.equal(fromUtf8(initIk.readMessage(respIk.writeMessage(utf8('ack-ik')))), 'ack-ik');
  const ikA = initIk.split();
  const ikB = respIk.split();
  assert.deepEqual(ikA.handshakeHash, ikB.handshakeHash);
  ikA.destroy();
  assert.throws(() => ikA.encrypt(utf8('after-destroy')));
  ikB.destroy();

  // Test IKpsk2 pattern as well
  const init = noise.createHandshake({
    pattern: 'IKpsk2', initiator: true, prologue, localStatic: a, remoteStaticPublicKey: b.publicKey, psk
  });
  const resp = noise.createHandshake({
    pattern: 'IKpsk2', initiator: false, prologue, localStatic: b, psk
  });
  assert.equal(fromUtf8(resp.readMessage(init.writeMessage(utf8('m1')))), 'm1');
  assert.equal(fromUtf8(init.readMessage(resp.writeMessage(utf8('m2')))), 'm2');
  const is = init.split();
  const rs = resp.split();
  assert.deepEqual(is.handshakeHash, rs.handshakeHash);
  assert.equal(fromUtf8(rs.decrypt(is.encrypt(utf8('ok')))), 'ok');
});

// ── Outer Relay Wire Envelope ────────────────────────────────────────────────

test('outer relay envelope round-trips valid frames and enforces size and kind bounds', () => {
  for (const kind of ['data', 'open', 'close', 'error']) {
    const payload = kind === 'open' ? undefined : utf8(`payload-${kind}`);
    const frame = payload ? { channelId: 'pair', connection: 1_798_718_400_000, kind, payload } : { channelId: 'chan_01', connection: 7, kind };
    const encoded = relay.encodeRelayFrame(frame);
    assert.ok(encoded instanceof Uint8Array);
    assert.deepEqual(relay.decodeRelayFrame(encoded), frame);
  }

  // Exact max frame size succeeds
  const headerOverhead = relay.RELAY_FRAME_HEADER_BYTES + 'chan_01'.length;
  const maxPayload = new Uint8Array(PHONE_LIMITS.relayFrameBytes - headerOverhead);
  maxPayload[0] = 42;
  maxPayload[maxPayload.length - 1] = 99;
  const maxEncoded = relay.encodeRelayFrame({ channelId: 'chan_01', connection: 7, kind: 'data', payload: maxPayload });
  assert.equal(maxEncoded.byteLength, PHONE_LIMITS.relayFrameBytes);
  assert.deepEqual(relay.decodeRelayFrame(maxEncoded), { channelId: 'chan_01', connection: 7, kind: 'data', payload: maxPayload });

  // Oversized (> relayFrameBytes) rejected by both encode and decode
  const tooBig = new Uint8Array(PHONE_LIMITS.relayFrameBytes - headerOverhead + 1);
  assert.throws(() => relay.encodeRelayFrame({ channelId: 'chan_01', connection: 7, kind: 'data', payload: tooBig }));
  const fakeOversized = new Uint8Array(PHONE_LIMITS.relayFrameBytes + 1);
  fakeOversized.set(relay.encodeRelayFrame({ channelId: 'pair', connection: 7, kind: 'data' }));
  assert.equal(relay.decodeRelayFrame(fakeOversized), null);

  // Unknown frame kind rejected
  const unknownKind = relay.encodeRelayFrame({ channelId: 'pair', connection: 7, kind: 'data', payload: utf8('x') });
  unknownKind[1] = 0x7f;
  assert.equal(relay.decodeRelayFrame(unknownKind), null);
  assert.throws(() => relay.encodeRelayFrame({ channelId: 'pair', connection: 7, kind: 'bogus' }));

  // Unknown envelope version, truncated frames, bad channelId rejected
  const good = relay.encodeRelayFrame({ channelId: 'pair', connection: 7, kind: 'open' });
  for (const version of [0x01, 0x03]) {
    const badVer = new Uint8Array(good);
    badVer[0] = version;
    assert.equal(relay.decodeRelayFrame(badVer), null);
  }
  for (let length = 0; length < good.byteLength; length++) {
    assert.equal(relay.decodeRelayFrame(good.slice(0, length)), null, `truncated to ${length}`);
  }
  assert.throws(() => relay.encodeRelayFrame({ channelId: '', connection: 7, kind: 'open' }));
  assert.throws(() => relay.encodeRelayFrame({ channelId: 'bad/channel', connection: 7, kind: 'open' }));
});

test('outer relay envelope carries the connection number as six big-endian bytes after the channel', () => {
  const encoded = relay.encodeRelayFrame({ channelId: 'pair', connection: 0x010203040506, kind: 'data', payload: utf8('x') });
  assert.deepEqual([...encoded], [2, 1, 4, ...utf8('pair'), 1, 2, 3, 4, 5, 6, ...utf8('x')]);

  for (const connection of [0, 2 ** 32, 2 ** 48 - 1]) {
    const frame = { channelId: 'pair', connection, kind: 'close' };
    assert.deepEqual(relay.decodeRelayFrame(relay.encodeRelayFrame(frame)), frame);
  }
  for (const connection of [undefined, -1, 1.5, NaN, 2 ** 48, '7']) {
    assert.throws(() => relay.encodeRelayFrame({ channelId: 'pair', connection, kind: 'close' }), /connection/);
  }
});

// ── The pairing QR code ──────────────────────────────────────────────────────

const INVITATION = {
  tag: 's', routeId: 'route_0123456789', pairingTicket: 'tkt_abcdef.0123456789',
  desktopPublicKey: relay.encodeBase64Url(new Uint8Array(32).fill(7)), pairingSecret: new Uint8Array(32).fill(9), lang: 'zh-Hans-CN'
};
const why = (text, tag = 's') => relay.readInvitation(text, tag).why;

test('the QR code is plain text with no scheme, and reads back', () => {
  const secret = relay.encodeBase64Url(INVITATION.pairingSecret);
  for (const tag of ['p', 's', 'd']) {
    const text = relay.writeInvitation({ ...INVITATION, tag });
    assert.equal(text, `OS2|${tag}|route_0123456789|tkt_abcdef.0123456789|${INVITATION.desktopPublicKey}|${secret}|zh-Hans-CN`);
    assert.equal(URL.canParse(text), false);
    assert.deepEqual(relay.readInvitation(text, tag), {
      ok: true,
      value: {
        version: 2, routeId: INVITATION.routeId, pairingTicket: INVITATION.pairingTicket, desktopPublicKey: new Uint8Array(32).fill(7),
        desktopPublicKeyB64u: INVITATION.desktopPublicKey, pairingSecret: INVITATION.pairingSecret, lang: 'zh-Hans-CN'
      }
    });
  }
});

test('a QR code that can\'t be used says why', () => {
  const text = relay.writeInvitation(INVITATION);
  for (const other of ['', 'hello', 'https://phone.officespecies.com/#v=2&r=x', 'OS', 'OS2', 'OS02|s|', 'OS0|s|', 'os2|s|', ` ${text}`, `x${text}`, 'OS-1|', 'OS1e1|']) {
    assert.equal(why(other), 'not-ours', other);
  }
  // Another version may have other fields altogether, and another relay's tag.
  for (const newer of ['OS3|', 'OS10|x', text.replace('OS2', 'OS999'), text.replace('OS2|s', 'OS3|p')]) assert.equal(why(newer), 'newer', newer);
  for (const older of ['OS1|', text.replace('OS2', 'OS1')]) assert.equal(why(older), 'older', older);
  for (const tag of ['p', 'd']) assert.equal(why(text, tag), 'other-relay');
});

test('a QR code with any field missing, added or wrong is broken', () => {
  const fields = relay.writeInvitation(INVITATION).split('|');
  const field = (at, value) => fields.map((f, i) => (i === at ? value : f)).join('|');
  const key = INVITATION.desktopPublicKey;
  const bad = {
    'one too few': fields.slice(0, -1).join('|'), 'one too many': `${fields.join('|')}|x`, 'an empty one at the end': `${fields.join('|')}|`,
    'an unknown tag': field(1, 'x'), 'no tag': field(1, ''), 'a long tag': field(1, 'ss'),
    'a short route': field(2, 'route'), 'a route with a dot': field(2, 'route.0123456789'), 'a long route': field(2, 'r'.repeat(129)),
    'a short ticket': field(3, 'tkt'), 'a ticket with a space': field(3, 'tkt abcdef01'), 'a long ticket': field(3, 't'.repeat(513)),
    'a short key': field(4, key.slice(0, -2)), 'a key with other trailing bits': field(4, `${key.slice(0, -1)}d`), 'a padded key': field(4, `${key}=`),
    'a short secret': field(5, 'AAAA'), 'a secret of zeros': field(5, relay.encodeBase64Url(new Uint8Array(32))),
    'no language': field(6, ''), 'a language that is none': field(6, 'e'), 'a new line at the end': `${fields.join('|')}\n`
  };
  for (const [what, text] of Object.entries(bad)) assert.equal(why(text), 'broken', what);
});

test('a QR code that couldn\'t be read back isn\'t written, and the error says nothing of its contents', () => {
  for (const wrong of [
    { tag: 'x' }, { routeId: 'a|b' }, { routeId: 'route|0123456789' }, { pairingTicket: '' }, { desktopPublicKey: 'short' },
    { pairingSecret: new Uint8Array(32) }, { pairingSecret: new Uint8Array(31).fill(1) }, { lang: 'x' }
  ]) assert.throws(() => relay.writeInvitation({ ...INVITATION, ...wrong }), { message: 'Invalid invitation: broken' });
});
