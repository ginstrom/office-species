/**
 * Shared wire contracts for the Cloudflare phone relay:
 * - X1: QR invitation URL fragment encoder/decoder
 * - X2: Outer binary multiplexing envelope encoder/decoder
 * - Protocol version & subprotocol constants
 *
 * No I/O: runs in Electron main (Node 20), Cloudflare Worker, and browser PWA.
 */
import { PHONE_LIMITS } from './limits';

export const RELAY_PROTOCOL_VERSION = 2;
export const RELAY_MIN_PROTOCOL_VERSION = 2;
export const RELAY_SUBPROTOCOL = 'officespecies-v1';
export const PAIR_CHANNEL_ID = 'pair';
export const RELAY_HEARTBEAT_PING = 'ping';
export const RELAY_HEARTBEAT_PONG = 'pong';

const OUTER_ENVELOPE_VERSION = 0x02;
const CONNECTION_BYTES = 6;
const MAX_CONNECTION = 2 ** (8 * CONNECTION_BYTES) - 1;
/** Bytes an outer frame adds to its payload, besides the channel ID. */
export const RELAY_FRAME_HEADER_BYTES = 3 + CONNECTION_BYTES;
const KEY_BYTES = 32;
const B64U_32_LEN = 43;

const ROUTE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const CHANNEL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Every ticket the relay gives. One of another form can't even be a WebSocket subprotocol. */
export const TICKET_RE = /^[A-Za-z0-9_.-]{8,512}$/;
const LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const B64U_RE = /^[A-Za-z0-9_-]+$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export type RelayFrameKind = 'data' | 'open' | 'close' | 'error';

export interface RelayFrame {
  channelId: string;
  /** Which of the channel's sockets the frame belongs to. Set by the relay, opaque to the desktop. */
  connection: number;
  kind: RelayFrameKind;
  payload?: Uint8Array;
}

export interface RelayInvitation {
  origin: string;
  version: number;
  routeId: string;
  pairingTicket: string;
  desktopPublicKey: Uint8Array;
  desktopPublicKeyB64u: string;
  pairingSecret: Uint8Array;
  pairingSecretB64u: string;
  lang: string;
}

export interface RelayInvitationInput {
  origin: string;
  version?: number;
  routeId: string;
  pairingTicket: string;
  desktopPublicKey: Uint8Array | string;
  pairingSecret: Uint8Array | string;
  lang: string;
}

export interface InvitationOptions {
  allowInsecureLocalhost?: boolean;
  minVersion?: number;
  maxVersion?: number;
}

const KIND_TO_BYTE: Record<RelayFrameKind, number> = {
  data: 0x01,
  open: 0x02,
  close: 0x03,
  error: 0x04
};

const BYTE_TO_KIND: Record<number, RelayFrameKind> = {
  0x01: 'data',
  0x02: 'open',
  0x03: 'close',
  0x04: 'error'
};

/** Encode bytes as unpadded base64url without Node Buffer dependencies. */
export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decode unpadded base64url, rejecting padding, non-canonical trailing bits, or wrong byte length. */
export function decodeBase64UrlExact(text: string, expectedBytes?: number): Uint8Array | null {
  if (typeof text !== 'string' || text.length === 0 || !B64U_RE.test(text)) return null;
  if (text.length % 4 === 1) return null;
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (expectedBytes !== undefined && bytes.byteLength !== expectedBytes) return null;
  if (encodeBase64Url(bytes) !== text) return null;
  return bytes;
}

function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < bytes.byteLength; i++) acc |= bytes[i];
  return acc === 0;
}

function isAllowedOrigin(url: URL, allowInsecureLocalhost: boolean): boolean {
  if (url.username !== '' || url.password !== '') return false;
  if (url.protocol === 'https:') return true;
  if (allowInsecureLocalhost && url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) {
    return true;
  }
  return false;
}

function resolveKey32(value: Uint8Array | string, label: string): { bytes: Uint8Array; b64u: string } {
  if (typeof value === 'string') {
    const decoded = decodeBase64UrlExact(value, KEY_BYTES);
    if (!decoded) throw new Error(`Invalid ${label}`);
    return { bytes: decoded, b64u: value };
  }
  if (!(value instanceof Uint8Array) || value.byteLength !== KEY_BYTES) {
    throw new Error(`${label} must be ${KEY_BYTES} bytes`);
  }
  return { bytes: value, b64u: encodeBase64Url(value) };
}

/** Encode a QR pairing invitation keeping all secrets strictly inside the URL fragment (`#...`). */
export function encodeRelayInvitation(input: RelayInvitationInput, options: InvitationOptions = {}): string {
  const version = input.version ?? RELAY_PROTOCOL_VERSION;
  const minVersion = options.minVersion ?? RELAY_MIN_PROTOCOL_VERSION;
  const maxVersion = options.maxVersion ?? RELAY_PROTOCOL_VERSION;
  if (!Number.isSafeInteger(version) || version < minVersion || version > maxVersion) {
    throw new Error(`Unsupported relay invitation version: ${version}`);
  }

  let base: URL;
  try {
    base = new URL(input.origin);
  } catch {
    throw new Error('Invalid invitation origin URL');
  }
  if (!isAllowedOrigin(base, options.allowInsecureLocalhost ?? false) || base.search !== '' || base.hash !== '' || (base.pathname !== '/' && base.pathname !== '')) {
    throw new Error('Invitation origin must be an HTTPS origin with no path, query, or credentials');
  }
  if (!ROUTE_ID_RE.test(input.routeId)) throw new Error('Invalid routeId');
  if (!TICKET_RE.test(input.pairingTicket)) throw new Error('Invalid pairingTicket');
  if (!LANG_RE.test(input.lang)) throw new Error('Invalid lang');

  const k = resolveKey32(input.desktopPublicKey, 'desktopPublicKey');
  const s = resolveKey32(input.pairingSecret, 'pairingSecret');
  if (isAllZero(s.bytes)) throw new Error('pairingSecret must not be all zeros');

  const fragment = `v=${version}&r=${input.routeId}&t=${input.pairingTicket}&k=${k.b64u}&s=${s.b64u}&l=${input.lang}`;
  return `${base.origin}/#${fragment}`;
}

/** Parse and strictly validate a QR pairing invitation URL (`X1`). */
export function parseRelayInvitation(
  rawUrl: string,
  options: InvitationOptions = {}
): { ok: true; value: RelayInvitation } | { ok: false; error: string } {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 4096) {
    return { ok: false, error: 'Invalid invitation URL length' };
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'Malformed invitation URL' };
  }
  if (!isAllowedOrigin(url, options.allowInsecureLocalhost ?? false)) {
    return { ok: false, error: 'Invitation URL must use HTTPS without embedded credentials' };
  }
  if (url.search !== '') {
    return { ok: false, error: 'Invitation URL must not carry query parameters' };
  }
  if (url.pathname !== '/') {
    return { ok: false, error: 'Invitation URL must target the root path' };
  }
  if (!url.hash.startsWith('#') || url.hash.length <= 1) {
    return { ok: false, error: 'Invitation URL missing fragment' };
  }

  const rawFragment = url.hash.slice(1);
  const fields = new Map<string, string>();
  const allowedKeys = new Set(['v', 'r', 't', 'k', 's', 'l']);
  for (const part of rawFragment.split('&')) {
    const eq = part.indexOf('=');
    if (eq <= 0 || eq === part.length - 1) {
      return { ok: false, error: 'Malformed fragment parameter' };
    }
    const rawKey = part.slice(0, eq);
    const rawVal = part.slice(eq + 1);
    if (!allowedKeys.has(rawKey)) {
      return { ok: false, error: `Unexpected fragment parameter: ${rawKey}` };
    }
    if (fields.has(rawKey)) {
      return { ok: false, error: `Duplicate fragment parameter: ${rawKey}` };
    }
    let decodedVal: string;
    try {
      decodedVal = decodeURIComponent(rawVal);
    } catch {
      return { ok: false, error: `Malformed encoding for parameter: ${rawKey}` };
    }
    fields.set(rawKey, decodedVal);
  }

  for (const req of allowedKeys) {
    if (!fields.has(req)) return { ok: false, error: `Missing fragment parameter: ${req}` };
  }

  const vStr = fields.get('v')!;
  if (!/^\d+$/.test(vStr)) return { ok: false, error: 'Invalid protocol version' };
  const version = Number(vStr);
  const minVersion = options.minVersion ?? RELAY_MIN_PROTOCOL_VERSION;
  const maxVersion = options.maxVersion ?? RELAY_PROTOCOL_VERSION;
  if (!Number.isSafeInteger(version) || version < minVersion || version > maxVersion) {
    return { ok: false, error: 'Unsupported protocol version' };
  }

  const routeId = fields.get('r')!;
  if (!ROUTE_ID_RE.test(routeId)) return { ok: false, error: 'Invalid routeId' };

  const pairingTicket = fields.get('t')!;
  if (!TICKET_RE.test(pairingTicket)) return { ok: false, error: 'Invalid pairingTicket' };

  const kB64u = fields.get('k')!;
  if (kB64u.length !== B64U_32_LEN) return { ok: false, error: 'Invalid desktopPublicKey length' };
  const desktopPublicKey = decodeBase64UrlExact(kB64u, KEY_BYTES);
  if (!desktopPublicKey) return { ok: false, error: 'Invalid desktopPublicKey' };

  const sB64u = fields.get('s')!;
  if (sB64u.length !== B64U_32_LEN) return { ok: false, error: 'Invalid pairingSecret length' };
  const pairingSecret = decodeBase64UrlExact(sB64u, KEY_BYTES);
  if (!pairingSecret || isAllZero(pairingSecret)) return { ok: false, error: 'Invalid pairingSecret' };

  const lang = fields.get('l')!;
  if (!LANG_RE.test(lang)) return { ok: false, error: 'Invalid lang' };

  return {
    ok: true,
    value: {
      origin: url.origin,
      version,
      routeId,
      pairingTicket,
      desktopPublicKey,
      desktopPublicKeyB64u: kB64u,
      pairingSecret,
      pairingSecretB64u: sB64u,
      lang
    }
  };
}

/** Convenience reader returning null on any invalid or insecure invitation URL. */
export function readRelayInvitation(rawUrl: string, options?: InvitationOptions): RelayInvitation | null {
  const parsed = parseRelayInvitation(rawUrl, options);
  return parsed.ok ? parsed.value : null;
}

/**
 * Encode an outer relay multiplexing frame (`X2`):
 * `[version=0x02][kind:1B][channelIdLen:1B][channelId:utf8][connection:6B big-endian][payload...]`
 */
export function encodeRelayFrame(frame: RelayFrame): Uint8Array {
  if (!frame || typeof frame !== 'object') throw new Error('Invalid relay frame');
  if (typeof frame.channelId !== 'string' || !CHANNEL_ID_RE.test(frame.channelId)) {
    throw new Error('Invalid relay channelId');
  }
  if (!Number.isSafeInteger(frame.connection) || frame.connection < 0 || frame.connection > MAX_CONNECTION) {
    throw new Error('Invalid relay connection number');
  }
  const kindByte = Object.prototype.hasOwnProperty.call(KIND_TO_BYTE, frame.kind) ? KIND_TO_BYTE[frame.kind] : undefined;
  if (kindByte === undefined) {
    throw new Error(`Unknown relay frame kind: ${String(frame.kind)}`);
  }
  const channelBytes = textEncoder.encode(frame.channelId);
  if (channelBytes.byteLength < 1 || channelBytes.byteLength > 64) {
    throw new Error('Invalid relay channelId byte length');
  }
  const payload = frame.payload;
  if (payload !== undefined && !(payload instanceof Uint8Array)) {
    throw new Error('Relay frame payload must be a Uint8Array');
  }
  const payloadLen = payload?.byteLength ?? 0;
  const payloadStart = RELAY_FRAME_HEADER_BYTES + channelBytes.byteLength;
  const totalLen = payloadStart + payloadLen;
  if (totalLen > PHONE_LIMITS.relayFrameBytes) {
    throw new Error(`Relay frame exceeds max size (${totalLen} > ${PHONE_LIMITS.relayFrameBytes})`);
  }

  const out = new Uint8Array(totalLen);
  out[0] = OUTER_ENVELOPE_VERSION;
  out[1] = kindByte;
  out[2] = channelBytes.byteLength;
  out.set(channelBytes, 3);
  const view = new DataView(out.buffer);
  view.setUint16(3 + channelBytes.byteLength, Math.floor(frame.connection / 2 ** 32));
  view.setUint32(5 + channelBytes.byteLength, frame.connection % 2 ** 32);
  if (payload && payloadLen > 0) {
    out.set(payload, payloadStart);
  }
  return out;
}

/** Decode and bounds-check an outer relay multiplexing frame, returning null if malformed or oversized. */
export function decodeRelayFrame(bytes: Uint8Array): RelayFrame | null {
  if (!(bytes instanceof Uint8Array)) return null;
  if (bytes.byteLength <= RELAY_FRAME_HEADER_BYTES || bytes.byteLength > PHONE_LIMITS.relayFrameBytes) return null;
  if (bytes[0] !== OUTER_ENVELOPE_VERSION) return null;

  const kind = BYTE_TO_KIND[bytes[1]];
  if (!kind) return null;

  const channelLen = bytes[2];
  if (channelLen < 1 || channelLen > 64 || RELAY_FRAME_HEADER_BYTES + channelLen > bytes.byteLength) return null;

  let channelId: string;
  try {
    channelId = textDecoder.decode(bytes.subarray(3, 3 + channelLen));
  } catch {
    return null;
  }
  if (!CHANNEL_ID_RE.test(channelId)) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const connection = view.getUint16(3 + channelLen) * 2 ** 32 + view.getUint32(5 + channelLen);

  const payloadStart = RELAY_FRAME_HEADER_BYTES + channelLen;
  if (payloadStart === bytes.byteLength) {
    return kind === 'data' ? { channelId, connection, kind, payload: new Uint8Array(0) } : { channelId, connection, kind };
  }
  return {
    channelId,
    connection,
    kind,
    payload: bytes.slice(payloadStart)
  };
}
