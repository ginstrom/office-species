/**
 * Spec-exact Noise Protocol Framework (Revision 34) over libsodium-wrappers.
 *
 * Implements `25519_ChaChaPoly_BLAKE2b` for initial QR-pinned pairing (`IKpsk1`,
 * plus `IKpsk2`/`IK` for vector checks) and subsequent mutual-auth reconnects (`KK`).
 * No I/O: runs identically in Electron main (Node 20) and browser PWA.
 */
import * as sodiumModule from 'libsodium-wrappers';
import { decodeBase64UrlExact } from './relayProtocol';

type SodiumApi = typeof sodiumModule;
const sodium: SodiumApi = (sodiumModule as unknown as { default?: SodiumApi }).default ?? sodiumModule;

export type NoisePattern = 'IKpsk1' | 'IKpsk2' | 'IK' | 'KK';
export type NoiseRole = 'phone' | 'desktop';

export interface NoiseKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface NoiseSession {
  readonly handshakeHash: Uint8Array;
  readonly remoteStaticPublicKey: Uint8Array | null;
  readonly sendNonce: bigint;
  readonly recvNonce: bigint;
  verificationCode(digits?: number): string;
  encrypt(plaintext: Uint8Array, ad?: Uint8Array): Uint8Array;
  decrypt(ciphertext: Uint8Array, ad?: Uint8Array): Uint8Array;
  destroy(): void;
}

export interface NoiseHandshake {
  readonly pattern: NoisePattern;
  readonly isInitiator: boolean;
  readonly complete: boolean;
  writeMessage(payload?: Uint8Array): Uint8Array;
  readMessage(message: Uint8Array): Uint8Array;
  split(): NoiseSession;
  destroy(): void;
}

const DHLEN = 32;
const KEYLEN = 32;
const HASHLEN = 64;
const BLOCKLEN = 128;
const TAGLEN = 16;
const MAX_NONCE = 0xffff_ffff_ffff_ffffn;

const encoder = new TextEncoder();
const PROLOGUE_TAG = encoder.encode('office-species-noise-v1');
const VERIFY_TAG = encoder.encode('office-species-verify-v1');

type Token = 'e' | 's' | 'es' | 'ss' | 'ee' | 'se' | 'psk';

interface PatternSpec {
  name: string;
  preInitiator: ReadonlyArray<'s'>;
  preResponder: ReadonlyArray<'s'>;
  messages: ReadonlyArray<ReadonlyArray<Token>>;
}

const PATTERNS: Record<NoisePattern, PatternSpec> = {
  IKpsk1: {
    name: 'Noise_IKpsk1_25519_ChaChaPoly_BLAKE2b',
    preInitiator: [],
    preResponder: ['s'],
    messages: [
      ['e', 'es', 's', 'ss', 'psk'],
      ['e', 'ee', 'se']
    ]
  },
  IKpsk2: {
    name: 'Noise_IKpsk2_25519_ChaChaPoly_BLAKE2b',
    preInitiator: [],
    preResponder: ['s'],
    messages: [
      ['e', 'es', 's', 'ss'],
      ['e', 'ee', 'se', 'psk']
    ]
  },
  IK: {
    name: 'Noise_IK_25519_ChaChaPoly_BLAKE2b',
    preInitiator: [],
    preResponder: ['s'],
    messages: [
      ['e', 'es', 's', 'ss'],
      ['e', 'ee', 'se']
    ]
  },
  KK: {
    name: 'Noise_KK_25519_ChaChaPoly_BLAKE2b',
    preInitiator: ['s'],
    preResponder: ['s'],
    messages: [
      ['e', 'es', 'ss'],
      ['e', 'ee', 'se']
    ]
  }
};

let isReady = false;

/** Wait for libsodium WASM initialization. Must be awaited before synchronous calls. */
export async function readyNoise(): Promise<void> {
  await sodium.ready;
  isReady = true;
}

function assertReady(): void {
  if (!isReady) {
    throw new Error('Noise crypto not initialized; await readyNoise() first');
  }
}

function concatBytes(...chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function copyBytes(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.byteLength);
  out.set(b);
  return out;
}

function zeroBytes(b: Uint8Array | null | undefined): void {
  if (!b || b.byteLength === 0) return;
  try {
    sodium.memzero(b);
  } catch {
    b.fill(0);
  }
}

function isAllZero(b: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < b.length; i++) acc |= b[i];
  return acc === 0;
}

function assertLen(b: Uint8Array, expected: number, label: string): void {
  if (!(b instanceof Uint8Array) || b.byteLength !== expected) {
    throw new Error(`${label} must be ${expected} bytes`);
  }
}

function hashBlake2b(data: Uint8Array): Uint8Array {
  return sodium.crypto_generichash(HASHLEN, data, null);
}

/** Standard RFC 2104 HMAC over BLAKE2b-512 per Noise Rev. 34 section 12.2. */
function hmacBlake2b(key: Uint8Array, data: Uint8Array): Uint8Array {
  const blockKey = new Uint8Array(BLOCKLEN);
  if (key.byteLength > BLOCKLEN) {
    blockKey.set(hashBlake2b(key));
  } else {
    blockKey.set(key);
  }
  const ipad = new Uint8Array(BLOCKLEN);
  const opad = new Uint8Array(BLOCKLEN);
  for (let i = 0; i < BLOCKLEN; i++) {
    ipad[i] = blockKey[i] ^ 0x36;
    opad[i] = blockKey[i] ^ 0x5c;
  }
  const inner = hashBlake2b(concatBytes(ipad, data));
  const outer = hashBlake2b(concatBytes(opad, inner));
  zeroBytes(blockKey);
  zeroBytes(ipad);
  zeroBytes(opad);
  zeroBytes(inner);
  return outer;
}

/** Noise Rev. 34 section 4.3 HKDF returning 2 or 3 HASHLEN outputs. */
function hkdf(chainingKey: Uint8Array, ikm: Uint8Array, numOutputs: 2 | 3): Uint8Array[] {
  const tempKey = hmacBlake2b(chainingKey, ikm);
  const out1 = hmacBlake2b(tempKey, new Uint8Array([0x01]));
  const out2 = hmacBlake2b(tempKey, concatBytes(out1, new Uint8Array([0x02])));
  if (numOutputs === 2) {
    zeroBytes(tempKey);
    return [out1, out2];
  }
  const out3 = hmacBlake2b(tempKey, concatBytes(out2, new Uint8Array([0x03])));
  zeroBytes(tempKey);
  return [out1, out2, out3];
}

/** Noise Rev. 34 section 12.1 ChaChaPoly 12-byte nonce: 4 zero bytes + 8-byte little-endian counter. */
function formatNonce(n: bigint): Uint8Array {
  if (n < 0n || n >= MAX_NONCE) {
    throw new Error('Noise nonce exhausted');
  }
  const nonce = new Uint8Array(12);
  let v = n;
  for (let i = 0; i < 8; i++) {
    nonce[4 + i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return nonce;
}

function dh(keyPair: NoiseKeyPair, remotePublicKey: Uint8Array): Uint8Array {
  assertLen(keyPair.secretKey, DHLEN, 'secretKey');
  assertLen(remotePublicKey, DHLEN, 'remotePublicKey');
  const shared = sodium.crypto_scalarmult(keyPair.secretKey, remotePublicKey);
  if (isAllZero(shared)) {
    throw new Error('X25519 produced weak all-zero shared secret');
  }
  return shared;
}

/** Generate a fresh X25519 static or ephemeral keypair. */
export function generateStaticKeyPair(): NoiseKeyPair {
  assertReady();
  const secretKey = sodium.randombytes_buf(DHLEN);
  const publicKey = sodium.crypto_scalarmult_base(secretKey);
  return { publicKey, secretKey };
}

/** Generate a 256-bit high-entropy QR pairing secret. */
export function generatePairingSecret(): Uint8Array {
  assertReady();
  let secret = sodium.randombytes_buf(KEYLEN);
  while (isAllZero(secret)) {
    secret = sodium.randombytes_buf(KEYLEN);
  }
  return secret;
}

/** Length-prefixed binary prologue binding version, mode, routeId, and channelId. */
export function encodePrologue(params: {
  protocolVersion: number;
  mode: 'pair' | 'session';
  routeId: string;
  channelId: string;
}): Uint8Array {
  if (!Number.isSafeInteger(params.protocolVersion) || params.protocolVersion < 1 || params.protocolVersion > 0xffff) {
    throw new Error('Invalid protocolVersion for Noise prologue');
  }
  const modeBytes = encoder.encode(params.mode);
  const routeBytes = encoder.encode(params.routeId);
  const channelBytes = encoder.encode(params.channelId);
  if (routeBytes.byteLength === 0 || routeBytes.byteLength > 255) throw new Error('Invalid routeId length');
  if (channelBytes.byteLength === 0 || channelBytes.byteLength > 255) throw new Error('Invalid channelId length');

  const out = new Uint8Array(PROLOGUE_TAG.byteLength + 2 + 1 + modeBytes.byteLength + 1 + routeBytes.byteLength + 1 + channelBytes.byteLength);
  let off = 0;
  out.set(PROLOGUE_TAG, off);
  off += PROLOGUE_TAG.byteLength;
  out[off++] = (params.protocolVersion >> 8) & 0xff;
  out[off++] = params.protocolVersion & 0xff;
  out[off++] = modeBytes.byteLength;
  out.set(modeBytes, off);
  off += modeBytes.byteLength;
  out[off++] = routeBytes.byteLength;
  out.set(routeBytes, off);
  off += routeBytes.byteLength;
  out[off++] = channelBytes.byteLength;
  out.set(channelBytes, off);
  return out;
}

/** Compute the 64-byte keyed BLAKE2b-512 auth proof bound to the Noise handshake hash. */
export function computeHandshakeProof(handshakeHash: Uint8Array, text: string): Uint8Array {
  assertReady();
  assertLen(handshakeHash, HASHLEN, 'handshakeHash');
  return sodium.crypto_generichash(HASHLEN, encoder.encode(text), handshakeHash);
}

/** Verify a base64url-encoded 64-byte BLAKE2b-512 auth proof bound to the Noise handshake hash. */
export function verifyHandshakeProof(handshakeHash: Uint8Array, text: string, sigB64u: string): boolean {
  assertReady();
  if (!(handshakeHash instanceof Uint8Array) || handshakeHash.byteLength !== HASHLEN) return false;
  const sig = decodeBase64UrlExact(sigB64u, HASHLEN);
  if (!sig) return false;
  const expected = sodium.crypto_generichash(HASHLEN, encoder.encode(text), handshakeHash);
  let diff = 0;
  for (let i = 0; i < HASHLEN; i++) diff |= expected[i] ^ sig[i];
  return diff === 0;
}

/** Derive a uniform numeric verification code from the authenticated 64-byte handshake hash. */
export function deriveVerificationCode(handshakeHash: Uint8Array, digits = 6): string {
  assertReady();
  assertLen(handshakeHash, HASHLEN, 'handshakeHash');
  if (!Number.isSafeInteger(digits) || digits < 4 || digits > 8) {
    throw new Error('Verification code digits must be between 4 and 8');
  }
  const mod = 10 ** digits;
  const limit = Math.floor(0x1_0000_0000 / mod) * mod;
  let digest = sodium.crypto_generichash(32, concatBytes(VERIFY_TAG, handshakeHash), null);
  for (;;) {
    const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
    for (let offset = 0; offset + 4 <= digest.byteLength; offset += 4) {
      const value = view.getUint32(offset, false);
      if (value < limit) {
        return String(value % mod).padStart(digits, '0');
      }
    }
    digest = sodium.crypto_generichash(32, digest, null);
  }
}

class CipherState {
  private k: Uint8Array | null;
  private n = 0n;
  private destroyed = false;

  constructor(key: Uint8Array | null = null) {
    this.k = key ? copyBytes(key) : null;
  }

  hasKey(): boolean {
    return this.k !== null;
  }

  nonce(): bigint {
    return this.n;
  }

  initializeKey(key: Uint8Array | null): void {
    zeroBytes(this.k);
    this.k = key ? copyBytes(key) : null;
    this.n = 0n;
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    if (this.destroyed) throw new Error('CipherState destroyed');
    if (this.k === null) return copyBytes(plaintext);
    const nonce = formatNonce(this.n);
    const out = sodium.crypto_aead_chacha20poly1305_ietf_encrypt(plaintext, ad, null, nonce, this.k);
    this.n += 1n;
    return out;
  }

  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    if (this.destroyed) throw new Error('CipherState destroyed');
    if (this.k === null) return copyBytes(ciphertext);
    if (ciphertext.byteLength < TAGLEN) throw new Error('Ciphertext shorter than AEAD tag');
    const nonce = formatNonce(this.n);
    // Per Noise Rev. 34 section 5.1: do not increment n if authentication fails.
    const out = sodium.crypto_aead_chacha20poly1305_ietf_decrypt(null, ciphertext, ad, nonce, this.k);
    this.n += 1n;
    return out;
  }

  destroy(): void {
    this.destroyed = true;
    zeroBytes(this.k);
    this.k = null;
  }
}

class SymmetricState {
  private cipher = new CipherState(null);
  private ck: Uint8Array;
  private h: Uint8Array;

  constructor(protocolName: string) {
    const nameBytes = encoder.encode(protocolName);
    if (nameBytes.byteLength <= HASHLEN) {
      this.h = new Uint8Array(HASHLEN);
      this.h.set(nameBytes);
    } else {
      this.h = hashBlake2b(nameBytes);
    }
    this.ck = copyBytes(this.h);
  }

  get handshakeHash(): Uint8Array {
    return this.h;
  }

  hasKey(): boolean {
    return this.cipher.hasKey();
  }

  mixKey(ikm: Uint8Array): void {
    const [nextCk, tempK] = hkdf(this.ck, ikm, 2);
    zeroBytes(this.ck);
    this.ck = nextCk;
    this.cipher.initializeKey(tempK.subarray(0, KEYLEN));
    zeroBytes(tempK);
  }

  mixHash(data: Uint8Array): void {
    const nextH = hashBlake2b(concatBytes(this.h, data));
    zeroBytes(this.h);
    this.h = nextH;
  }

  mixKeyAndHash(ikm: Uint8Array): void {
    const [nextCk, tempH, tempK] = hkdf(this.ck, ikm, 3);
    zeroBytes(this.ck);
    this.ck = nextCk;
    this.mixHash(tempH);
    this.cipher.initializeKey(tempK.subarray(0, KEYLEN));
    zeroBytes(tempH);
    zeroBytes(tempK);
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    const ct = this.cipher.encryptWithAd(this.h, plaintext);
    this.mixHash(ct);
    return ct;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    const pt = this.cipher.decryptWithAd(this.h, ciphertext);
    this.mixHash(ciphertext);
    return pt;
  }

  split(): { c1: CipherState; c2: CipherState; h: Uint8Array } {
    const [tempK1, tempK2] = hkdf(this.ck, new Uint8Array(0), 2);
    const c1 = new CipherState(tempK1.subarray(0, KEYLEN));
    const c2 = new CipherState(tempK2.subarray(0, KEYLEN));
    const h = copyBytes(this.h);
    zeroBytes(tempK1);
    zeroBytes(tempK2);
    this.destroy();
    return { c1, c2, h };
  }

  destroy(): void {
    this.cipher.destroy();
    zeroBytes(this.ck);
  }
}

class SessionImpl implements NoiseSession {
  readonly handshakeHash: Uint8Array;
  readonly remoteStaticPublicKey: Uint8Array | null;

  constructor(
    private readonly sendCipher: CipherState,
    private readonly recvCipher: CipherState,
    handshakeHash: Uint8Array,
    remoteStaticPublicKey: Uint8Array | null
  ) {
    this.handshakeHash = handshakeHash;
    this.remoteStaticPublicKey = remoteStaticPublicKey ? copyBytes(remoteStaticPublicKey) : null;
  }

  get sendNonce(): bigint {
    return this.sendCipher.nonce();
  }

  get recvNonce(): bigint {
    return this.recvCipher.nonce();
  }

  verificationCode(digits = 6): string {
    return deriveVerificationCode(this.handshakeHash, digits);
  }

  encrypt(plaintext: Uint8Array, ad: Uint8Array = new Uint8Array(0)): Uint8Array {
    return this.sendCipher.encryptWithAd(ad, plaintext);
  }

  decrypt(ciphertext: Uint8Array, ad: Uint8Array = new Uint8Array(0)): Uint8Array {
    return this.recvCipher.decryptWithAd(ad, ciphertext);
  }

  destroy(): void {
    this.sendCipher.destroy();
    this.recvCipher.destroy();
  }
}

class HandshakeImpl implements NoiseHandshake {
  readonly pattern: NoisePattern;
  readonly isInitiator: boolean;
  private readonly spec: PatternSpec;
  private readonly symmetric: SymmetricState;
  private readonly s: NoiseKeyPair;
  private e: NoiseKeyPair | null = null;
  private rs: Uint8Array | null;
  private re: Uint8Array | null = null;
  private psk: Uint8Array | null;
  private msgIndex = 0;
  private splitDone = false;

  constructor(opts: {
    pattern: NoisePattern;
    initiator: boolean;
    prologue: Uint8Array;
    localStatic: NoiseKeyPair;
    remoteStaticPublicKey?: Uint8Array;
    psk?: Uint8Array;
  }) {
    assertReady();
    this.pattern = opts.pattern;
    this.isInitiator = opts.initiator;
    this.spec = PATTERNS[opts.pattern];
    assertLen(opts.localStatic.publicKey, DHLEN, 'localStatic.publicKey');
    assertLen(opts.localStatic.secretKey, DHLEN, 'localStatic.secretKey');
    this.s = { publicKey: copyBytes(opts.localStatic.publicKey), secretKey: copyBytes(opts.localStatic.secretKey) };

    const needsPsk = this.spec.messages.some((m) => m.includes('psk'));
    if (needsPsk) {
      if (!opts.psk) throw new Error(`${opts.pattern} requires a 32-byte psk`);
      assertLen(opts.psk, KEYLEN, 'psk');
      if (isAllZero(opts.psk)) throw new Error('psk must not be all zeros');
      this.psk = copyBytes(opts.psk);
    } else {
      this.psk = null;
    }

    const needRemotePre = opts.initiator ? this.spec.preResponder.includes('s') : this.spec.preInitiator.includes('s');
    if (opts.remoteStaticPublicKey) {
      assertLen(opts.remoteStaticPublicKey, DHLEN, 'remoteStaticPublicKey');
      this.rs = copyBytes(opts.remoteStaticPublicKey);
    } else if (needRemotePre) {
      throw new Error(`${opts.pattern} requires remoteStaticPublicKey`);
    } else {
      this.rs = null;
    }

    this.symmetric = new SymmetricState(this.spec.name);
    this.symmetric.mixHash(opts.prologue);
    for (const token of this.spec.preInitiator) {
      if (token === 's') {
        const key = opts.initiator ? this.s.publicKey : this.rs;
        if (!key) throw new Error('Missing initiator pre-message static key');
        this.symmetric.mixHash(key);
      }
    }
    for (const token of this.spec.preResponder) {
      if (token === 's') {
        const key = opts.initiator ? this.rs : this.s.publicKey;
        if (!key) throw new Error('Missing responder pre-message static key');
        this.symmetric.mixHash(key);
      }
    }
  }

  get complete(): boolean {
    return this.msgIndex >= this.spec.messages.length;
  }

  private isMyWriteTurn(): boolean {
    return (this.msgIndex % 2 === 0) === this.isInitiator;
  }

  private applyDhToken(token: 'es' | 'ss' | 'ee' | 'se'): void {
    let local: NoiseKeyPair | null;
    let remote: Uint8Array | null;
    switch (token) {
      case 'es':
        local = this.isInitiator ? this.e : this.s;
        remote = this.isInitiator ? this.rs : this.re;
        break;
      case 'ss':
        local = this.s;
        remote = this.rs;
        break;
      case 'ee':
        local = this.e;
        remote = this.re;
        break;
      case 'se':
        local = this.isInitiator ? this.s : this.e;
        remote = this.isInitiator ? this.re : this.rs;
        break;
    }
    if (!local || !remote) throw new Error(`Missing key for ${token}`);
    this.symmetric.mixKey(dh(local, remote));
  }

  writeMessage(payload: Uint8Array = new Uint8Array(0)): Uint8Array {
    if (this.complete || this.splitDone) throw new Error('Noise handshake already complete');
    if (!this.isMyWriteTurn()) throw new Error('Unexpected writeMessage out of turn');

    const tokens = this.spec.messages[this.msgIndex];
    const parts: Uint8Array[] = [];

    for (const token of tokens) {
      switch (token) {
        case 'e':
          this.e = generateStaticKeyPair();
          parts.push(this.e.publicKey);
          this.symmetric.mixHash(this.e.publicKey);
          if (this.psk) this.symmetric.mixKey(this.e.publicKey);
          break;
        case 's':
          parts.push(this.symmetric.encryptAndHash(this.s.publicKey));
          break;
        case 'psk':
          if (!this.psk) throw new Error('Missing psk');
          this.symmetric.mixKeyAndHash(this.psk);
          break;
        default:
          this.applyDhToken(token);
          break;
      }
    }

    parts.push(this.symmetric.encryptAndHash(payload));
    this.msgIndex += 1;
    return concatBytes(...parts);
  }

  readMessage(message: Uint8Array): Uint8Array {
    if (this.complete || this.splitDone) throw new Error('Noise handshake already complete');
    if (this.isMyWriteTurn()) throw new Error('Unexpected readMessage out of turn');

    const tokens = this.spec.messages[this.msgIndex];
    let offset = 0;

    for (const token of tokens) {
      switch (token) {
        case 'e': {
          if (offset + DHLEN > message.byteLength) throw new Error('Truncated Noise ephemeral key');
          this.re = copyBytes(message.subarray(offset, offset + DHLEN));
          offset += DHLEN;
          this.symmetric.mixHash(this.re);
          if (this.psk) this.symmetric.mixKey(this.re);
          break;
        }
        case 's': {
          const encLen = this.symmetric.hasKey() ? DHLEN + TAGLEN : DHLEN;
          if (offset + encLen > message.byteLength) throw new Error('Truncated Noise static key');
          const encryptedS = message.subarray(offset, offset + encLen);
          offset += encLen;
          this.rs = this.symmetric.decryptAndHash(encryptedS);
          break;
        }
        case 'psk':
          if (!this.psk) throw new Error('Missing psk');
          this.symmetric.mixKeyAndHash(this.psk);
          break;
        default:
          this.applyDhToken(token);
          break;
      }
    }

    const payload = this.symmetric.decryptAndHash(message.subarray(offset));
    this.msgIndex += 1;
    return payload;
  }

  split(): NoiseSession {
    if (!this.complete) throw new Error('Noise handshake incomplete');
    if (this.splitDone) throw new Error('Noise handshake already split');
    this.splitDone = true;
    const { c1, c2, h } = this.symmetric.split();
    const remoteStatic = this.rs ? copyBytes(this.rs) : null;
    this.clearSecrets();
    return this.isInitiator ? new SessionImpl(c1, c2, h, remoteStatic) : new SessionImpl(c2, c1, h, remoteStatic);
  }

  destroy(): void {
    this.symmetric.destroy();
    this.clearSecrets();
  }

  private clearSecrets(): void {
    zeroBytes(this.s.secretKey);
    if (this.e) {
      zeroBytes(this.e.secretKey);
      this.e = null;
    }
    zeroBytes(this.psk);
    this.psk = null;
  }
}

/** Create a low-level Noise handshake state. */
export function createHandshake(opts: {
  pattern: NoisePattern;
  initiator: boolean;
  prologue: Uint8Array;
  localStatic: NoiseKeyPair;
  remoteStaticPublicKey?: Uint8Array;
  psk?: Uint8Array;
}): NoiseHandshake {
  return new HandshakeImpl(opts);
}

/** Create an initial QR-pinned pairing handshake (`Noise_IKpsk1_25519_ChaChaPoly_BLAKE2b`). */
export function createPairingHandshake(opts: {
  role: NoiseRole;
  protocolVersion: number;
  routeId: string;
  localStatic: NoiseKeyPair;
  remoteStaticPublicKey?: Uint8Array;
  pairingSecret: Uint8Array;
}): NoiseHandshake {
  const initiator = opts.role === 'phone';
  if (initiator && !opts.remoteStaticPublicKey) {
    throw new Error('Phone pairing handshake requires remoteStaticPublicKey');
  }
  const prologue = encodePrologue({
    protocolVersion: opts.protocolVersion,
    mode: 'pair',
    routeId: opts.routeId,
    channelId: 'pair'
  });
  return new HandshakeImpl({
    pattern: 'IKpsk1',
    initiator,
    prologue,
    localStatic: opts.localStatic,
    remoteStaticPublicKey: opts.remoteStaticPublicKey,
    psk: opts.pairingSecret
  });
}

/** Create a subsequent reconnect session handshake (`Noise_KK_25519_ChaChaPoly_BLAKE2b`). */
export function createSessionHandshake(opts: {
  role: NoiseRole;
  protocolVersion: number;
  routeId: string;
  channelId: string;
  localStatic: NoiseKeyPair;
  remoteStaticPublicKey: Uint8Array;
}): NoiseHandshake {
  const prologue = encodePrologue({
    protocolVersion: opts.protocolVersion,
    mode: 'session',
    routeId: opts.routeId,
    channelId: opts.channelId
  });
  return new HandshakeImpl({
    pattern: 'KK',
    initiator: opts.role === 'phone',
    prologue,
    localStatic: opts.localStatic,
    remoteStaticPublicKey: opts.remoteStaticPublicKey
  });
}
