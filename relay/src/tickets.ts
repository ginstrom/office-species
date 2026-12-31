import {
  PAIR_CHANNEL_ID,
  RELAY_SUBPROTOCOL,
  decodeBase64UrlExact,
  encodeBase64Url
} from '../../src/shared/phone/relayProtocol';

export const ROUTE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
export const CHANNEL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const TICKET_RE = /^[A-Za-z0-9_.-]{8,512}$/;
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export const DESKTOP_CHANNEL_ID = 'desktop';
export const DESKTOP_TOKEN_TTL_MS = 180 * 24 * 60 * 60 * 1000;
export const DEFAULT_TICKET_TTL_MS = 120_000;
export const MAX_TICKET_TTL_MS = 900_000;

export type TicketRole = 'desktop' | 'pair' | 'phone';

export interface TicketClaims {
  routeId: string;
  role: TicketRole;
  channelId: string;
  exp: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export function randomBase64Url(numBytes: number): string {
  const bytes = new Uint8Array(numBytes);
  crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isValidChannelForRole(role: TicketRole, channelId: string): boolean {
  if (!CHANNEL_ID_RE.test(channelId)) return false;
  if (role === 'desktop') return channelId === DESKTOP_CHANNEL_ID;
  if (role === 'pair') return channelId === PAIR_CHANNEL_ID;
  return channelId !== DESKTOP_CHANNEL_ID && channelId !== PAIR_CHANNEL_ID;
}

async function importHmacKey(signingKey: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  if (typeof signingKey !== 'string' || signingKey.length < 32) {
    throw new Error('TICKET_SIGNING_KEY must be configured with at least 32 characters');
  }
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(signingKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage]
  );
}

export async function signTicket(
  signingKey: string,
  input: {
    routeId: string;
    role: TicketRole;
    channelId: string;
    ttlMs?: number;
    nowMs?: number;
  }
): Promise<{ ticket: string; expiresAt: number }> {
  if (!ROUTE_ID_RE.test(input.routeId)) throw new Error('Invalid routeId');
  if (!isValidChannelForRole(input.role, input.channelId)) throw new Error('Invalid channelId for role');
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_TICKET_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TICKET_TTL_MS) {
    throw new Error('Invalid ticket ttlMs');
  }
  const expiresAt = Math.floor(nowMs + ttlMs);
  const payloadJson = JSON.stringify({
    r: input.routeId,
    role: input.role,
    c: input.channelId,
    exp: expiresAt
  });
  const payloadPart = encodeBase64Url(textEncoder.encode(payloadJson));
  const key = await importHmacKey(signingKey, 'sign');
  const sigBuffer = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payloadPart));
  const sigPart = encodeBase64Url(new Uint8Array(sigBuffer));
  const ticket = `${payloadPart}.${sigPart}`;
  if (!TICKET_RE.test(ticket)) {
    throw new Error('Signed ticket exceeds protocol bounds');
  }
  return { ticket, expiresAt };
}

export type TicketVerifyResult =
  | { ok: true; claims: TicketClaims }
  | { ok: false; reason: 'malformed_ticket' | 'invalid_signature' | 'expired_ticket' | 'invalid_claims' };

export async function verifyTicket(
  signingKey: string,
  ticket: string,
  nowMs = Date.now()
): Promise<TicketVerifyResult> {
  if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) {
    return { ok: false, reason: 'malformed_ticket' };
  }
  const dot = ticket.indexOf('.');
  if (dot <= 0 || dot === ticket.length - 1 || ticket.indexOf('.', dot + 1) !== -1) {
    return { ok: false, reason: 'malformed_ticket' };
  }
  const payloadPart = ticket.slice(0, dot);
  const sigPart = ticket.slice(dot + 1);
  const sigBytes = decodeBase64UrlExact(sigPart, 32);
  if (!sigBytes) {
    return { ok: false, reason: 'malformed_ticket' };
  }

  const key = await importHmacKey(signingKey, 'verify');
  const validSig = await crypto.subtle.verify(
    'HMAC',
    key,
    new Uint8Array(sigBytes),
    textEncoder.encode(payloadPart)
  );
  if (!validSig) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const payloadBytes = decodeBase64UrlExact(payloadPart);
  if (!payloadBytes) {
    return { ok: false, reason: 'malformed_ticket' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(payloadBytes));
  } catch {
    return { ok: false, reason: 'malformed_ticket' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, reason: 'invalid_claims' };
  }
  const obj = parsed as Record<string, unknown>;
  const routeId = obj.r;
  const role = obj.role;
  const channelId = obj.c;
  const exp = obj.exp;

  if (
    typeof routeId !== 'string' ||
    !ROUTE_ID_RE.test(routeId) ||
    (role !== 'desktop' && role !== 'pair' && role !== 'phone') ||
    typeof channelId !== 'string' ||
    !isValidChannelForRole(role, channelId) ||
    typeof exp !== 'number' ||
    !Number.isSafeInteger(exp)
  ) {
    return { ok: false, reason: 'invalid_claims' };
  }
  if (exp <= nowMs) {
    return { ok: false, reason: 'expired_ticket' };
  }
  if (exp - nowMs > MAX_TICKET_TTL_MS) {
    return { ok: false, reason: 'invalid_claims' };
  }
  return {
    ok: true,
    claims: { routeId, role, channelId, exp }
  };
}

export function parseBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+([A-Za-z0-9_.-]{8,512})$/i.exec(header.trim());
  return match ? match[1] : null;
}

export function parsePhoneSubprotocol(
  header: string | null
): { ok: true; ticket: string } | { ok: false; reason: string } {
  if (!header) return { ok: false, reason: 'missing_subprotocol' };
  const tokens = header
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (tokens.length === 0) return { ok: false, reason: 'missing_subprotocol' };

  let hasProto = false;
  let ticket: string | null = null;
  for (const token of tokens) {
    if (token === RELAY_SUBPROTOCOL) {
      if (hasProto) return { ok: false, reason: 'duplicate_subprotocol' };
      hasProto = true;
      continue;
    }
    if (token.startsWith('ticket.')) {
      if (ticket !== null) return { ok: false, reason: 'duplicate_ticket_subprotocol' };
      const candidate = token.slice('ticket.'.length);
      if (!TICKET_RE.test(candidate)) return { ok: false, reason: 'malformed_ticket' };
      ticket = candidate;
      continue;
    }
    return { ok: false, reason: 'unexpected_subprotocol' };
  }

  if (!hasProto) return { ok: false, reason: 'missing_subprotocol' };
  if (!ticket) return { ok: false, reason: 'missing_ticket' };
  return { ok: true, ticket };
}

export async function verifyInviteCode(
  provided: string | null,
  configuredCodes: string | undefined
): Promise<{ ok: true; codeHash: string } | { ok: false }> {
  if (!provided || !configuredCodes) return { ok: false };
  const trimmed = provided.trim();
  if (trimmed.length < 4 || trimmed.length > 128) return { ok: false };
  const providedHash = await sha256Hex(trimmed);
  let matched = false;
  for (const rawEntry of configuredCodes.split(',')) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const entryHash = entry.startsWith('sha256:')
      ? entry.slice('sha256:'.length).toLowerCase()
      : await sha256Hex(entry);
    if (SHA256_HEX_RE.test(entryHash) && constantTimeEqual(providedHash, entryHash)) {
      matched = true;
    }
  }
  return matched ? { ok: true, codeHash: providedHash } : { ok: false };
}
