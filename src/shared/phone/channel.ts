/**
 * What goes around Noise between a phone and the desktop (`X1`): an opening that states versions
 * before the handshake, and parts for messages larger than Noise allows after it. No I/O.
 */
import { NOISE_MESSAGE_BYTES, NOISE_TAG_BYTES } from './noise';
import { RELAY_MIN_PROTOCOL_VERSION, RELAY_PROTOCOL_VERSION } from './relayProtocol';

/** Each 1 to 255. `use` is the version in the Noise prologue. */
export interface VersionStatement { use: number; min: number; max: number }

/** 'O', 'S', use, min, max: in the clear, before the handshake message. */
export const OPENING_BYTES = 5;
const LETTER_O = 0x4f;
const LETTER_S = 0x53;

/** Noise's 65,535 bytes, less its tag and the marker. */
export const PART_BYTES = NOISE_MESSAGE_BYTES - NOISE_TAG_BYTES - 1;
const LAST = 0;
const MORE = 1;

export function writeOpening(v: VersionStatement, handshake: Uint8Array = new Uint8Array(0)): Uint8Array {
  const versions = [v.use, v.min, v.max];
  if (versions.some((n) => !Number.isInteger(n) || n < 1 || n > 255)) throw new Error('A version must be 1 to 255');
  const out = new Uint8Array(OPENING_BYTES + handshake.byteLength);
  out.set([LETTER_O, LETTER_S, ...versions]);
  out.set(handshake, OPENING_BYTES);
  return out;
}

/** Nothing in an opening is authenticated yet. Null: it isn't one. */
export function readOpening(bytes: Uint8Array): { versions: VersionStatement; handshake: Uint8Array } | null {
  if (bytes.byteLength < OPENING_BYTES || bytes[0] !== LETTER_O || bytes[1] !== LETTER_S) return null;
  const [use, min, max] = [bytes[2], bytes[3], bytes[4]];
  if (!use || !min || !max) return null;
  // A copy, because salty-crypto reads from the start of the array's buffer.
  return { versions: { use, min, max }, handshake: Uint8Array.from(bytes.subarray(OPENING_BYTES)) };
}

/** What this end states. */
export const ownVersions = (use: number): VersionStatement =>
  ({ use, min: RELAY_MIN_PROTOCOL_VERSION, max: RELAY_PROTOCOL_VERSION });

export const canSpeak = (use: number): boolean =>
  use >= RELAY_MIN_PROTOCOL_VERSION && use <= RELAY_PROTOCOL_VERSION;

/**
 * The desktop's opening comes too late for the prologue, so it states its `min` and `max` again in the encrypted
 * payload of its handshake message. Only these may be believed.
 */
export const repeatVersions = ({ min, max }: VersionStatement): Uint8Array =>
  new TextEncoder().encode(JSON.stringify({ min, max }));

/** False: the relay changed the opening, or the payload states nothing. */
export function versionsRepeated(payload: Uint8Array, { min, max }: VersionStatement): boolean {
  try {
    const stated = JSON.parse(new TextDecoder().decode(payload)) as { min?: unknown; max?: unknown } | null;
    return stated?.min === min && stated.max === max;
  } catch {
    return false;
  }
}

/** Each part is a marker byte (1: more follow, 0: the last) and up to PART_BYTES. */
export function splitMessage(plaintext: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = [];
  let at = 0;
  do {
    const piece = plaintext.subarray(at, at + PART_BYTES);
    at += piece.byteLength;
    const part = new Uint8Array(1 + piece.byteLength);
    part[0] = at < plaintext.byteLength ? MORE : LAST;
    part.set(piece, 1);
    parts.push(part);
  } while (at < plaintext.byteLength);
  return parts;
}

export interface Joiner { push(part: Uint8Array): Uint8Array | null }

/**
 * For one connection, and one direction of it. `push` returns the whole message after its last part, else null.
 * It throws on a bad marker, a part before the last that isn't full, or more than `maxBytes` in all, and from
 * then on whatever it's given: the connection has to end. It keeps the parts it's given without copying them.
 */
export function createJoiner(maxBytes: number): Joiner {
  let pieces: Uint8Array[] = [];
  let size = 0;
  let refused = false;

  const refuse = (why: string): never => {
    refused = true;
    pieces = [];
    throw new Error(why);
  };

  return {
    push(part) {
      if (refused) return refuse('A part after one that was refused');
      const marker = part[0];
      if (marker !== MORE && marker !== LAST) return refuse('A part has a bad marker');
      const piece = part.subarray(1);
      if (piece.byteLength > PART_BYTES || (marker === MORE && piece.byteLength < PART_BYTES)) return refuse('A part has a bad length');
      // Before it's kept.
      if (size + piece.byteLength > maxBytes) return refuse('A message is too long');
      pieces.push(piece);
      size += piece.byteLength;
      if (marker === MORE) return null;

      const whole = new Uint8Array(size);
      let at = 0;
      for (const p of pieces) {
        whole.set(p, at);
        at += p.byteLength;
      }
      pieces = [];
      size = 0;
      return whole;
    }
  };
}
