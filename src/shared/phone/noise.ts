/**
 * The Noise Protocol Framework (revision 34) for pairing and for reconnecting.
 *
 * The protocol is salty-crypto's and the primitives are @noble's. This file only
 * joins them, and adds what salty-crypto leaves to its caller: the lengths of keys,
 * whose turn it is, a limit on messages, one kind of error and wiping of keys.
 *
 * `IKpsk1` pairs from the QR code, `KK` reconnects. No I/O: it runs in Electron's
 * main process and in the phone app, which must have `crypto.getRandomValues`.
 */
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { Handshake, type AEAD, type Algorithms, type CipherState, type DHKeyPair, type Hash, type Nonce, type TransportState } from 'salty-crypto';
import { decodeBase64UrlExact } from './relayProtocol';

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
const TAGLEN = 16;
/** The longest message, encrypted and with its tag (section 3). salty-crypto doesn't check. */
export const NOISE_MESSAGE_BYTES = 65_535;
export const NOISE_TAG_BYTES = TAGLEN;
/**
 * The most messages one key may carry. salty-crypto counts in two 32-bit halves and
 * leaves the standard's sequence at 2^31, so a session has to end before that.
 */
const MAX_MESSAGES = 2 ** 31 - 1;

const encoder = new TextEncoder();
const PROLOGUE_TAG = encoder.encode('office-species-noise-v1');
const VERIFY_TAG = encoder.encode('office-species-verify-v1');

/** Nothing to wait for: kept so that callers don't depend on which library is underneath. */
export async function readyNoise(): Promise<void> {}

function concatBytes(...chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  const out = new Uint8Array(chunks.reduce((total, c) => total + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

const copyBytes = (b: Uint8Array): Uint8Array => Uint8Array.from(b);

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

function assertFits(bytes: number): void {
  if (bytes > NOISE_MESSAGE_BYTES) throw new Error('Noise message is too long');
}

// ── @noble's primitives, in the shape salty-crypto asks for ──────────────────

const notUsed = (): never => { throw new Error('Not used by Noise'); };

/** The hash is 64 bytes and the key 32: Noise takes the first 32 (section 5.2). */
const keyOf = (key: DataView): Uint8Array => new Uint8Array(key.buffer, key.byteOffset, KEYLEN);

/** Section 12.3: four zero bytes, then the counter, little-endian. */
function nonceOf({ lo, hi }: Nonce): Uint8Array {
  const nonce = new Uint8Array(12);
  const view = new DataView(nonce.buffer);
  view.setUint32(4, lo >>> 0, true);
  view.setUint32(8, hi >>> 0, true);
  return nonce;
}

const aead: AEAD = {
  NAME: 'ChaChaPoly', KEYBYTES: KEYLEN, NONCEBYTES: 12, TAGBYTES: TAGLEN,
  encrypt: (plaintext, key, nonce, ad) => chacha20poly1305(keyOf(key), nonceOf(nonce), ad).encrypt(plaintext),
  decrypt: (ciphertext, key, nonce, ad) => chacha20poly1305(keyOf(key), nonceOf(nonce), ad).decrypt(ciphertext),
  encrypt_detached: notUsed,
  decrypt_detached: notUsed
};

// salty-crypto also describes a hash fed in pieces, with `new`, which its handshake never uses.
const hash = {
  NAME: 'BLAKE2b', KEYBYTES: 64, OUTBYTES: HASHLEN, BLOCKLEN: 128,
  // A copy, because salty-crypto reads a key from the start of the array's buffer.
  digest: (input: Uint8Array) => copyBytes(blake2b(input, { dkLen: HASHLEN }))
} as unknown as Hash;

const algorithms: Algorithms = {
  dh: {
    NAME: '25519', DHLEN,
    generateKeypair: notUsed,
    // Throws on a shared secret of zeros.
    dh: ({ secret }, remote) => x25519.getSharedSecret(secret, remote)
  },
  aead,
  hash
};

// ── Keys ─────────────────────────────────────────────────────────────────────

/** Generate a fresh X25519 static or ephemeral keypair. */
export function generateStaticKeyPair(): NoiseKeyPair {
  const secretKey = randomBytes(DHLEN);
  return { publicKey: x25519.getPublicKey(secretKey), secretKey };
}

/** Generate a 256-bit high-entropy QR pairing secret. */
export function generatePairingSecret(): Uint8Array {
  let secret = randomBytes(KEYLEN);
  while (isAllZero(secret)) secret = randomBytes(KEYLEN);
  return secret;
}

/** Length-prefixed binary prologue binding the phone's opening, mode, routeId, and channelId. */
export function encodePrologue(params: {
  opening: Uint8Array;
  mode: 'pair' | 'session';
  routeId: string;
  channelId: string;
}): Uint8Array {
  if (params.opening.byteLength === 0 || params.opening.byteLength > 255) throw new Error('Invalid opening length');
  const modeBytes = encoder.encode(params.mode);
  const routeBytes = encoder.encode(params.routeId);
  const channelBytes = encoder.encode(params.channelId);
  if (routeBytes.byteLength === 0 || routeBytes.byteLength > 255) throw new Error('Invalid routeId length');
  if (channelBytes.byteLength === 0 || channelBytes.byteLength > 255) throw new Error('Invalid channelId length');

  const out = new Uint8Array(PROLOGUE_TAG.byteLength + 1 + params.opening.byteLength + 1 + modeBytes.byteLength + 1 + routeBytes.byteLength + 1 + channelBytes.byteLength);
  let off = 0;
  out.set(PROLOGUE_TAG, off);
  off += PROLOGUE_TAG.byteLength;
  out[off++] = params.opening.byteLength;
  out.set(params.opening, off);
  off += params.opening.byteLength;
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
  assertLen(handshakeHash, HASHLEN, 'handshakeHash');
  return blake2b(encoder.encode(text), { key: handshakeHash, dkLen: HASHLEN });
}

/** Verify a base64url-encoded 64-byte BLAKE2b-512 auth proof bound to the Noise handshake hash. */
export function verifyHandshakeProof(handshakeHash: Uint8Array, text: string, sigB64u: string): boolean {
  if (!(handshakeHash instanceof Uint8Array) || handshakeHash.byteLength !== HASHLEN) return false;
  const sig = decodeBase64UrlExact(sigB64u, HASHLEN);
  if (!sig) return false;
  const expected = computeHandshakeProof(handshakeHash, text);
  let diff = 0;
  for (let i = 0; i < HASHLEN; i++) diff |= expected[i] ^ sig[i];
  return diff === 0;
}

/** Derive a uniform numeric verification code from the authenticated 64-byte handshake hash. */
export function deriveVerificationCode(handshakeHash: Uint8Array, digits = 6): string {
  assertLen(handshakeHash, HASHLEN, 'handshakeHash');
  if (!Number.isSafeInteger(digits) || digits < 4 || digits > 8) {
    throw new Error('Verification code digits must be between 4 and 8');
  }
  const mod = 10 ** digits;
  const limit = Math.floor(0x1_0000_0000 / mod) * mod;
  let digest = blake2b(concatBytes(VERIFY_TAG, handshakeHash), { dkLen: 32 });
  for (;;) {
    const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
    for (let offset = 0; offset + 4 <= digest.byteLength; offset += 4) {
      const value = view.getUint32(offset, false);
      if (value < limit) {
        return String(value % mod).padStart(digits, '0');
      }
    }
    digest = blake2b(digest, { dkLen: 32 });
  }
}

// ── Sessions and handshakes ──────────────────────────────────────────────────

/** Wipes what is in reach. The engine may have copied it, so this lowers the exposure and doesn't end it. */
function wipe(...secrets: (Uint8Array | null | undefined)[]): void {
  for (const secret of secrets) secret?.fill(0);
}

function wipeCipher(cipher: CipherState): void {
  if (cipher.view) wipe(new Uint8Array(cipher.view.buffer));
}

class SessionImpl implements NoiseSession {
  private over = false;

  constructor(
    private readonly transport: TransportState,
    readonly handshakeHash: Uint8Array,
    readonly remoteStaticPublicKey: Uint8Array | null
  ) {}

  get sendNonce(): bigint {
    return BigInt(this.transport.send.nonce.lo);
  }

  get recvNonce(): bigint {
    return BigInt(this.transport.recv.nonce.lo);
  }

  verificationCode(digits = 6): string {
    return deriveVerificationCode(this.handshakeHash, digits);
  }

  encrypt(plaintext: Uint8Array, ad: Uint8Array = new Uint8Array(0)): Uint8Array {
    const cipher = this.ready(this.transport.send);
    assertFits(plaintext.byteLength + TAGLEN);
    return cipher.encrypt(plaintext, ad);
  }

  /** A message that fails leaves the counter where it was (section 5.1). */
  decrypt(ciphertext: Uint8Array, ad: Uint8Array = new Uint8Array(0)): Uint8Array {
    const cipher = this.ready(this.transport.recv);
    assertFits(ciphertext.byteLength);
    try {
      return cipher.decrypt(ciphertext, ad);
    } catch {
      throw new Error('Noise message cannot be decrypted');
    }
  }

  destroy(): void {
    this.over = true;
    wipeCipher(this.transport.send);
    wipeCipher(this.transport.recv);
  }

  private ready(cipher: CipherState): CipherState {
    if (this.over) throw new Error('Noise session destroyed');
    if (cipher.nonce.hi !== 0 || cipher.nonce.lo >= MAX_MESSAGES) throw new Error('Noise nonce exhausted');
    return cipher;
  }
}

class HandshakeImpl implements NoiseHandshake {
  readonly pattern: NoisePattern;
  readonly isInitiator: boolean;
  private readonly noise: Handshake;
  private readonly secrets: Uint8Array[];
  private transport: TransportState | null = null;
  /** After a failure, a split or `destroy`, nothing more can be done with it. */
  private over = false;

  constructor(opts: HandshakeInput) {
    this.pattern = opts.pattern;
    this.isInitiator = opts.initiator;
    assertLen(opts.localStatic.publicKey, DHLEN, 'localStatic.publicKey');
    assertLen(opts.localStatic.secretKey, DHLEN, 'localStatic.secretKey');
    const local: DHKeyPair = { public: copyBytes(opts.localStatic.publicKey), secret: copyBytes(opts.localStatic.secretKey) };

    let psk: Uint8Array | undefined;
    if (opts.pattern.includes('psk')) {
      if (!opts.psk) throw new Error(`${opts.pattern} requires a 32-byte psk`);
      assertLen(opts.psk, KEYLEN, 'psk');
      if (isAllZero(opts.psk)) throw new Error('psk must not be all zeros');
      psk = copyBytes(opts.psk);
    }

    if (opts.remoteStaticPublicKey) assertLen(opts.remoteStaticPublicKey, DHLEN, 'remoteStaticPublicKey');
    // The initiator always knows the other's key, and in KK so does the responder.
    else if (opts.initiator || opts.pattern === 'KK') throw new Error(`${opts.pattern} requires remoteStaticPublicKey`);

    const none = new Uint8Array(0);
    this.noise = new Handshake(algorithms, opts.pattern, opts.initiator ? 'initiator' : 'responder', {
      prologue: opts.prologue,
      staticKeypair: local,
      remoteStaticPublicKey: opts.remoteStaticPublicKey && copyBytes(opts.remoteStaticPublicKey),
      // Made when it is sent: see `writeMessage`.
      pregeneratedEphemeralKeypair: { public: none, secret: none },
      preSharedKeys: psk && [psk]
    });
    this.secrets = psk ? [local.secret, psk] : [local.secret];
  }

  get complete(): boolean {
    return this.transport !== null;
  }

  writeMessage(payload: Uint8Array = new Uint8Array(0)): Uint8Array {
    this.assertTurn('writeMessage', true);
    // Each side writes once in these patterns, so this is its only ephemeral key.
    const { publicKey, secretKey } = generateStaticKeyPair();
    this.noise.ephemeralKeypair = { public: publicKey, secret: secretKey };
    this.secrets.push(secretKey);
    return this.orOver(() => {
      const { packet, finished } = this.noise.writeMessage(payload);
      assertFits(packet.byteLength);
      this.transport = finished;
      return packet;
    });
  }

  readMessage(message: Uint8Array): Uint8Array {
    this.assertTurn('readMessage', false);
    this.orOver(() => assertFits(message.byteLength));
    return this.orOver(() => {
      const read = this.noise.readMessage(message);
      this.transport = read.finished;
      return read.message;
    }, 'Noise handshake message cannot be decrypted');
  }

  split(): NoiseSession {
    if (this.over) throw new Error('Noise handshake already split');
    if (!this.transport) throw new Error('Noise handshake incomplete');
    const { handshakeHash, remoteStaticPublicKey } = this.noise;
    const session = new SessionImpl(this.transport, copyBytes(handshakeHash), remoteStaticPublicKey && copyBytes(remoteStaticPublicKey));
    this.end();
    return session;
  }

  destroy(): void {
    if (!this.over && this.transport) for (const cipher of [this.transport.send, this.transport.recv]) wipeCipher(cipher);
    this.end();
  }

  private assertTurn(what: string, writing: boolean): void {
    if (this.over || this.transport) throw new Error('Noise handshake already complete');
    if (((this.noise.stepIndex % 2 === 0) === this.isInitiator) !== writing) throw new Error(`Unexpected ${what} out of turn`);
  }

  private orOver<T>(step: () => T, why?: string): T {
    try {
      return step();
    } catch (e) {
      this.end();
      throw why === undefined ? e : new Error(why);
    }
  }

  private end(): void {
    this.over = true;
    wipe(...this.secrets, this.noise.chainingKey);
    wipeCipher(this.noise.cipherState);
  }
}

interface HandshakeInput {
  pattern: NoisePattern;
  initiator: boolean;
  prologue: Uint8Array;
  localStatic: NoiseKeyPair;
  remoteStaticPublicKey?: Uint8Array;
  psk?: Uint8Array;
}

/** Create a low-level Noise handshake state. */
export function createHandshake(opts: HandshakeInput): NoiseHandshake {
  return new HandshakeImpl(opts);
}

/** Create an initial QR-pinned pairing handshake (`Noise_IKpsk1_25519_ChaChaPoly_BLAKE2b`). */
export function createPairingHandshake(opts: {
  role: NoiseRole;
  /** The phone's, whole, as it was sent. */
  opening: Uint8Array;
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
    opening: opts.opening,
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
  /** The phone's, whole, as it was sent. */
  opening: Uint8Array;
  routeId: string;
  channelId: string;
  localStatic: NoiseKeyPair;
  remoteStaticPublicKey: Uint8Array;
}): NoiseHandshake {
  const prologue = encodePrologue({
    opening: opts.opening,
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
