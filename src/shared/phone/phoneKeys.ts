/**
 * The phone's two hardware keys (`X3`): what it says about them at pairing, what
 * they sign, and what a phone may do with them. It checks only the form of a key
 * or signature: making and checking signatures is for each end's own crypto.
 *
 * No I/O: runs in Electron main and in the phone app.
 */
import { BAD, exactly, isRecord, object, oneOf, optional, type Fields, type Reader } from './read';
import { decodeBase64UrlExact } from './relayProtocol';

export type KeyLevel = 'strongbox' | 'secure-enclave' | 'trusted-environment' | 'software';
/** Keys are SPKI DER in base64url. */
export interface PhoneKeySet { identity: string; level: KeyLevel; authorize?: { key: string; level: KeyLevel } }
/** The phone's first message after the pairing handshake. `sig` is ECDSA P-256 with SHA-256, DER, in base64url. */
export type KeysMessage = { t: 'keys' } & PhoneKeySet & { sig: string };
export type PhoneMode = 'full' | 'limited' | 'view-only';

const HASH_BYTES = 64;
const KEY_BYTES = 91;
/** How the SPKI DER of every P-256 key starts: the algorithm, the curve, and a point that isn't compressed. */
const KEY_START = [
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04
];

const encoder = new TextEncoder();

export function isPhoneKey(text: string): boolean {
  const der = decodeBase64UrlExact(text, KEY_BYTES);
  return der !== null && KEY_START.every((byte, i) => der[i] === byte);
}

/** Where the DER whole number at `at` ends, if it's positive, of at most 32 bytes and as short as it can be. */
function afterNumber(der: Uint8Array, at: number): number | null {
  const size = der[at + 1];
  const first = der[at + 2];
  const end = at + 2 + size;
  if (der[at] !== 0x02 || !(size >= 1) || end > der.length || first >= 0x80) return null;
  // A zero in front only keeps a high bit from meaning "negative". Zero itself is no part of a signature.
  if (first === 0 ? size > 33 || size === 1 || der[at + 3] < 0x80 : size > 32) return null;
  return end;
}

export function isPhoneSignature(text: string): boolean {
  const der = decodeBase64UrlExact(text);
  if (!der || der[0] !== 0x30 || der[1] !== der.length - 2) return false;
  const second = afterNumber(der, 2);
  return second !== null && afterNumber(der, second) === der.length;
}

const text = (is: (v: string) => boolean): Reader<string> => (v) => (typeof v === 'string' && is(v) ? v : BAD);
/** An object that holds nothing but these fields. */
const only = <T>(fields: Fields<T>): Reader<T> => {
  const read = object(fields);
  return (v) => (isRecord(v) && Object.keys(v).every((key) => Object.prototype.hasOwnProperty.call(fields, key)) ? read(v) : BAD);
};
const level = oneOf<KeyLevel>({ strongbox: true, 'secure-enclave': true, 'trusted-environment': true, software: true });
const authorize = only<NonNullable<PhoneKeySet['authorize']>>({ key: text(isPhoneKey), level });
const keySet: Fields<PhoneKeySet> = { identity: text(isPhoneKey), level, authorize: optional(authorize) };
const justKeys = only<PhoneKeySet>(keySet);
const keysMessage = only<KeysMessage>({ t: exactly('keys'), ...keySet, sig: text(isPhoneSignature) });

/** The keys alone, as they are pinned. */
export function readKeySet(v: unknown): PhoneKeySet | null {
  const read = justKeys(v);
  return read === BAD ? null : read;
}

/** The signature still has to be checked: this is only its form. */
export function readKeysMessage(v: unknown): KeysMessage | null {
  const read = keysMessage(v);
  return read === BAD ? null : read;
}

/** What a key signs: `office-species-<purpose>-v1\n`, the 64-byte handshake hash, `\n`, the text. */
export function statement(purpose: 'pair' | 'identity', handshakeHash: Uint8Array, text: string): Uint8Array {
  if (handshakeHash.byteLength !== HASH_BYTES) throw new Error(`the handshake hash must be ${HASH_BYTES} bytes`);
  const start = encoder.encode(`office-species-${purpose}-v1\n`);
  const end = encoder.encode(`\n${text}`);
  const out = new Uint8Array(start.length + HASH_BYTES + end.length);
  out.set(start);
  out.set(handshakeHash, start.length);
  out.set(end, start.length + HASH_BYTES);
  return out;
}

/** The text of the 'pair' statement: every key with its level, so that none can be changed on the way. */
export const keysText = (k: PhoneKeySet): string =>
  [k.identity, k.level, k.authorize?.key ?? '-', k.authorize?.level ?? '-'].join('\n');

export function modeOf(k: PhoneKeySet): PhoneMode {
  if (k.level === 'software') return 'view-only';
  return !k.authorize || k.authorize.level === 'software' ? 'limited' : 'full';
}
