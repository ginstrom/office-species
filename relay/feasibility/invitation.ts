/**
 * The feasibility page's own pairing link, with everything secret in its fragment. The apps pair from the plain text
 * of `writeInvitation` in src/shared/phone/relayProtocol.ts instead. native-18 deletes this with the page.
 */
import {
  decodeBase64UrlExact, encodeBase64Url, RELAY_MIN_PROTOCOL_VERSION, RELAY_PROTOCOL_VERSION, TICKET_RE
} from '../../src/shared/phone/relayProtocol';

const KEY_BYTES = 32;
const B64U_32_LEN = 43;
const ROUTE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;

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
