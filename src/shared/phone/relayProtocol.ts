/**
 * Shared wire contracts for the Cloudflare phone relay:
 * - The pairing QR code: writer and reader
 * - Outer binary multiplexing envelope encoder/decoder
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

const ROUTE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
export const CHANNEL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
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

export type RelayTag = 'p' | 's' | 'd'; // production, staging, a development relay

/** What a pairing QR code says. */
export interface RelayInvitation {
  version: number;
  routeId: string;
  pairingTicket: string;
  desktopPublicKey: Uint8Array;
  desktopPublicKeyB64u: string;
  pairingSecret: Uint8Array;
  lang: string;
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

/**
 * The pairing QR code (`X2`): `OS2|<tag>|<routeId>|<pairingTicket>|<desktopPublicKey>|<pairingSecret>|<lang>`. Plain
 * text, so that a phone's camera app offers nothing to open. The number is the relay protocol's version.
 */
export function writeInvitation(i: {
  tag: RelayTag; routeId: string; pairingTicket: string; desktopPublicKey: string; pairingSecret: Uint8Array; lang: string;
}): string {
  const text = [
    `OS${RELAY_PROTOCOL_VERSION}`, i.tag, i.routeId, i.pairingTicket, i.desktopPublicKey, encodeBase64Url(i.pairingSecret), i.lang
  ].join('|');
  const read = readInvitation(text, i.tag);
  if (!read.ok) throw new Error(`Invalid invitation: ${read.why}`);
  return text;
}

/** `tag` is the reading app's own relay: a code never says where to connect, only that it's for another app build. */
export function readInvitation(text: string, tag: RelayTag):
  | { ok: true; value: RelayInvitation }
  | { ok: false; why: 'not-ours' | 'newer' | 'older' | 'other-relay' | 'broken' } {
  const start = /^OS([1-9]\d{0,8})\|/.exec(text);
  if (!start) return { ok: false, why: 'not-ours' };
  // First, because nothing else is known about another version's code.
  const version = Number(start[1]);
  if (version > RELAY_PROTOCOL_VERSION) return { ok: false, why: 'newer' };
  if (version < RELAY_MIN_PROTOCOL_VERSION) return { ok: false, why: 'older' };

  const fields = text.split('|');
  const [, codeTag, routeId, pairingTicket, desktopPublicKeyB64u, secret, lang] = fields;
  if (fields.length !== 7 || !/^[psd]$/.test(codeTag)) return { ok: false, why: 'broken' };
  if (codeTag !== tag) return { ok: false, why: 'other-relay' };
  const desktopPublicKey = decodeBase64UrlExact(desktopPublicKeyB64u, KEY_BYTES);
  const pairingSecret = decodeBase64UrlExact(secret, KEY_BYTES);
  if (!ROUTE_ID_RE.test(routeId) || !TICKET_RE.test(pairingTicket) || !LANG_RE.test(lang)
    || !desktopPublicKey || !pairingSecret || isAllZero(pairingSecret)) return { ok: false, why: 'broken' };
  return { ok: true, value: { version, routeId, pairingTicket, desktopPublicKey, desktopPublicKeyB64u, pairingSecret, lang } };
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
