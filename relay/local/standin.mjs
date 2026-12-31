import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { WebSocket, WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);
const loadTs = require(path.join(repoRoot, 'test', 'load-ts.cjs'));

const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const {
  PAIR_CHANNEL_ID,
  RELAY_HEARTBEAT_PING,
  RELAY_HEARTBEAT_PONG,
  RELAY_SUBPROTOCOL,
  decodeBase64UrlExact,
  decodeRelayFrame,
  encodeBase64Url,
  encodeRelayFrame,
  RELAY_FRAME_HEADER_BYTES
} = loadTs('src/shared/phone/relayProtocol.ts');

const {
  ADMISSION,
  DESKTOP_TOKEN_TTL_MS,
  NO_COUNTS,
  PAIRING_DISABLED,
  addressBucket,
  channelFrameRefusal,
  decideRegistration,
  extendedExpiry,
  frameRefusal,
  networkBucket,
  nextExpiryCheck,
  readLimits,
  socketRefusal,
  takeChange,
  takeChannelFrames,
  takeFrames,
  takeHandshake,
  usedPercent,
  utcDay,
  warningsDue
} = loadTs('relay/src/admission.ts');

const ROUTE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const CHANNEL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TICKET_RE = /^[A-Za-z0-9_.-]{8,512}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

const DESKTOP_CHANNEL_ID = 'desktop';
/** As in the Worker: phones take it for a desktop they can't reach. */
const DESKTOP_GONE_CODE = 4005;
const DEFAULT_TICKET_TTL_MS = 120_000;
const MAX_TICKET_TTL_MS = 900_000;
const PHONE_MAX_FRAMES_PER_SEC = 30;
const DESKTOP_MAX_FRAMES_PER_SEC = 120;

/** Rows the Worker writes for each. A registration's are in both of its objects, a change's its count and what changed. */
const ROWS = { registration: 5, networkCount: 2, handshake: 1, change: 2, extension: 1 };

const VALID_FAULT_MODES = new Set(['none', 'drop-next', 'duplicate-next', 'tamper-next', 'reorder-pair']);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function randomBase64Url(numBytes) {
  return encodeBase64Url(randomBytes(numBytes));
}

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function isValidChannelForRole(role, channelId) {
  if (!CHANNEL_ID_RE.test(channelId)) return false;
  if (role === 'desktop') return channelId === DESKTOP_CHANNEL_ID;
  if (role === 'pair') return channelId === PAIR_CHANNEL_ID;
  return channelId !== DESKTOP_CHANNEL_ID && channelId !== PAIR_CHANNEL_ID;
}

function parseBearerToken(header) {
  if (!header) return null;
  const match = /^Bearer\s+([A-Za-z0-9_.-]{8,512})$/i.exec(header.trim());
  return match ? match[1] : null;
}

function parsePhoneSubprotocol(header) {
  if (!header) return { ok: false, reason: 'missing_subprotocol' };
  const tokens = header
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (tokens.length === 0) return { ok: false, reason: 'missing_subprotocol' };

  let hasProto = false;
  let ticket = null;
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

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(Buffer.from(data));
}

function buildInviteHashSet(inviteCodes) {
  if (!inviteCodes) return null;
  const rawList = Array.isArray(inviteCodes) ? inviteCodes : String(inviteCodes).split(',');
  const hashes = new Set();
  for (const raw of rawList) {
    const entry = String(raw).trim();
    if (!entry) continue;
    if (entry.startsWith('sha256:')) {
      const hex = entry.slice('sha256:'.length).toLowerCase();
      if (SHA256_HEX_RE.test(hex)) hashes.add(hex);
    } else {
      hashes.add(sha256Hex(entry));
    }
  }
  return hashes.size > 0 ? hashes : null;
}

function sendJson(res, status, body, extraHeaders = {}) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json),
    ...extraHeaders
  });
  res.end(json);
}

function sendRefusal(res, refusal, extraHeaders = {}) {
  sendJson(res, refusal.status, { error: refusal.error }, { ...extraHeaders, 'Retry-After': refusal.retryAfterSec });
}

function rejectUpgrade(socket, status, errorCode, retryAfterSec) {
  const statusText =
    status === 400
      ? 'Bad Request'
      : status === 401
        ? 'Unauthorized'
        : status === 403
          ? 'Forbidden'
          : status === 404
            ? 'Not Found'
            : status === 409
              ? 'Conflict'
              : status === 426
                ? 'Upgrade Required'
                : status === 429
                  ? 'Too Many Requests'
                  : status === 503
                    ? 'Service Unavailable'
                    : 'Error';
  const body = JSON.stringify({ error: errorCode });
  const retryAfter = retryAfterSec === undefined ? '' : `Retry-After: ${retryAfterSec}\r\n`;
  socket.write(
    `HTTP/1.1 ${status} ${statusText}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n${retryAfter}Connection: close\r\n\r\n${body}`
  );
  socket.destroy();
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 64 * 1024) {
      throw Object.assign(new Error('Body too large'), { code: 'TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return null;
  return JSON.parse(text);
}

/**
 * Start the local Node stand-in relay implementing the exact `X2` & `X3` contract,
 * plus fault injection for automated tests and local emulator verification.
 *
 * It admits by the Worker's own policy (../src/admission.ts), but counts every request instead of
 * sampling, and believes a CF-Connecting-IP header, so that one machine can stand for many addresses.
 * `inviteCodes` is the pilot's gate, which the Worker no longer has: only for tests of a desktop that
 * still sends a code.
 */
export async function startStandinRelay(options = {}) {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  const allowedPwaOrigin = options.allowedPwaOrigin ?? 'http://127.0.0.1:8788';
  const signingKey = options.signingKey ?? randomBytes(32).toString('hex');
  const configuredInviteHashes = buildInviteHashSet(options.inviteCodes);
  const usedInviteHashes = new Set();
  const onLog = options.onLog ?? null;
  const limits = { ...readLimits({}), ...options.limits };
  const emptyDay = (day) => ({ day, registrations: 0, byAddress: new Map(), byNetwork: new Map(), worker: 0, object: 0, rows: 0, warned: 0 });
  let dayCounts = emptyDay(utcDay(Date.now()));
  let pairingKillSwitch = Boolean(options.pairingKillSwitch);

  const installations = new Map(); // routeId -> InstallationState
  const socketMeta = new WeakMap(); // ws -> { routeId, role, channelId, connection, rateSec, rateCount }

  let lastConnection = 0;

  let faultMode = 'none';
  const reorderHold = new Map(); // `${routeId}:${fromChannel}->${toChannel}` -> Uint8Array as it goes on the wire

  const counters = {
    registrations: 0,
    ticketsMinted: 0,
    framesForwarded: 0,
    framesDropped: 0,
    edgePings: 0,
    faultsInjected: 0
  };

  function emitMetric(event, fields = {}) {
    if (!onLog) return;
    const entry = { ts: Date.now(), event };
    for (const key of ['role', 'outcome', 'reason', 'status', 'code', 'frames', 'bytes', 'closedCount', 'fault', 'percent', 'workerRequests', 'objectRequests', 'rowsWritten']) {
      if (fields[key] !== undefined) entry[key] = fields[key];
    }
    onLog(JSON.stringify(entry));
  }

  function today() {
    const day = utcDay(Date.now());
    if (dayCounts.day !== day) dayCounts = emptyDay(day);
    return dayCounts;
  }

  function noteUse(worker, object, rows = 0) {
    const day = today();
    day.worker += worker;
    day.object += object;
    day.rows += rows;
    for (const percent of warningsDue(usedPercent(day, limits), day.warned)) {
      day.warned = percent;
      emitMetric('budget_warning', {
        percent,
        workerRequests: day.worker,
        objectRequests: Math.round(day.object),
        rowsWritten: Math.round(day.rows)
      });
    }
  }

  function admitRegistration(address) {
    const now = Date.now();
    const day = today();
    const bucket = addressBucket(address);
    const fromAddress = day.byAddress.get(bucket) ?? [];
    const network = networkBucket(address);
    const fromNetwork = day.byNetwork.get(network) ?? 0;
    const refusal = decideRegistration({ now, fromAddress, fromNetwork, registrationsToday: day.registrations, usage: day, limits });
    if (refusal) return refusal;
    day.byAddress.set(bucket, [...fromAddress, now]);
    if (network) day.byNetwork.set(network, fromNetwork + 1);
    day.registrations += 1;
    noteUse(0, 0, ROWS.registration + (network ? ROWS.networkCount : 0));
    return null;
  }

  /** The refusal for one socket too many on this channel, or null with the handshake counted. */
  function refuseConnection(inst, role, channelId) {
    const ownSockets = [...inst.sockets].filter((ws) => socketMeta.get(ws).channelId === channelId).length;
    const refusal =
      frameRefusal(inst.counts, limits, Date.now()) ??
      channelFrameRefusal(inst.counts, limits, role, channelId, Date.now()) ??
      socketRefusal(role, ownSockets);
    if (refusal) return refusal;
    const taken = takeHandshake(inst.counts, role, channelId, Date.now());
    if (!taken.ok) return taken.refusal;
    inst.counts = taken.counts;
    noteUse(0, 0, ROWS.handshake);
    return null;
  }

  /** Counts a frame by itself, where the Worker counts 500 at a time. False when it used up the route's day. */
  function countFrame(inst) {
    noteUse(0, 1 / ADMISSION.messagesPerRequest, 1 / ADMISSION.framesPerCount);
    inst.counts = takeFrames(inst.counts, 1, Date.now());
    if (!frameRefusal(inst.counts, limits, Date.now())) return true;
    const closedCount = inst.socketsByChannel.size;
    for (const ws of inst.socketsByChannel.values()) closeSocketSafely(ws, 4029, 'daily frame limit');
    inst.socketsByChannel.clear();
    emitMetric('route_frame_limit', { outcome: 'rejected', closedCount });
    return false;
  }

  /** Counts a frame from or to a phone or pairing, by itself too. False when it used up that channel's day, and closed it alone. */
  function countChannelFrame(inst, ws, role, channelId) {
    noteUse(0, 0, 1 / ADMISSION.channelFramesPerCount);
    inst.counts = takeChannelFrames(inst.counts, role, channelId, 1, Date.now());
    if (!channelFrameRefusal(inst.counts, limits, role, channelId, Date.now())) return true;
    emitMetric('channel_frame_limit', { role, outcome: 'rejected' });
    dropSocket(inst, ws, channelId, role, 4029, 'daily frame limit');
    return false;
  }

  /** Does what the Worker's alarm does, but only when somebody asks for the route: no timer runs for 180 days. */
  function findInstallation(routeId) {
    const inst = installations.get(routeId);
    if (!inst || Date.now() < inst.checkAt) return inst;
    const socketOpen = [...inst.sockets].some((ws) => ws.readyState === ws.OPEN);
    inst.checkAt = nextExpiryCheck(inst.expiresAt, Date.now(), socketOpen);
    if (inst.checkAt !== null) return inst;
    installations.delete(routeId);
    emitMetric('installation_expired', { outcome: 'ok' });
    return undefined;
  }

  function refuseChange(inst) {
    const taken = takeChange(inst.counts, Date.now());
    if (!taken.ok) return taken.refusal;
    inst.counts = taken.counts;
    noteUse(0, 0, ROWS.change);
    return null;
  }

  function rejectConnection(socket, role, refusal) {
    emitMetric('ws_connect_rejected', { role, outcome: 'rejected', reason: refusal.error, status: refusal.status });
    rejectUpgrade(socket, refusal.status, refusal.error, refusal.retryAfterSec);
  }

  function signTicket({ routeId, role, channelId, epoch, ttlMs = DEFAULT_TICKET_TTL_MS }) {
    const expiresAt = Math.floor(Date.now() + ttlMs);
    const payloadJson = JSON.stringify({
      r: routeId,
      role,
      c: channelId,
      exp: expiresAt,
      ep: epoch
    });
    const payloadPart = encodeBase64Url(textEncoder.encode(payloadJson));
    const sigBytes = createHmac('sha256', signingKey).update(payloadPart, 'utf8').digest();
    const sigPart = encodeBase64Url(new Uint8Array(sigBytes));
    const ticket = `${payloadPart}.${sigPart}`;
    return { ticket, expiresAt };
  }

  function verifyTicket(ticket, nowMs = Date.now()) {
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
    const expectedSig = createHmac('sha256', signingKey).update(payloadPart, 'utf8').digest();
    if (!timingSafeEqual(Buffer.from(sigBytes), expectedSig)) {
      return { ok: false, reason: 'invalid_signature' };
    }
    const payloadBytes = decodeBase64UrlExact(payloadPart);
    if (!payloadBytes) {
      return { ok: false, reason: 'malformed_ticket' };
    }
    let obj;
    try {
      obj = JSON.parse(textDecoder.decode(payloadBytes));
    } catch {
      return { ok: false, reason: 'malformed_ticket' };
    }
    if (
      !obj ||
      typeof obj !== 'object' ||
      typeof obj.r !== 'string' ||
      !ROUTE_ID_RE.test(obj.r) ||
      (obj.role !== 'desktop' && obj.role !== 'pair' && obj.role !== 'phone') ||
      typeof obj.c !== 'string' ||
      !isValidChannelForRole(obj.role, obj.c) ||
      typeof obj.exp !== 'number' ||
      !Number.isSafeInteger(obj.exp) ||
      typeof obj.ep !== 'number' ||
      !Number.isSafeInteger(obj.ep)
    ) {
      return { ok: false, reason: 'invalid_claims' };
    }
    if (obj.exp <= nowMs) {
      return { ok: false, reason: 'expired_ticket' };
    }
    if (obj.exp - nowMs > MAX_TICKET_TTL_MS) {
      return { ok: false, reason: 'invalid_claims' };
    }
    const inst = findInstallation(obj.r);
    if (!inst || inst.epoch !== obj.ep) {
      return { ok: false, reason: 'ticket_invalidated' };
    }
    return {
      ok: true,
      claims: { routeId: obj.r, role: obj.role, channelId: obj.c, exp: obj.exp }
    };
  }

  function corsHeadersForOrigin(origin) {
    if (!origin || origin !== allowedPwaOrigin) return undefined;
    return {
      'Access-Control-Allow-Origin': allowedPwaOrigin,
      Vary: 'Origin'
    };
  }

  function closeSocketSafely(ws, code, reason) {
    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(code, reason);
      }
    } catch {
      // ignore
    }
  }

  function notifyDesktopLifecycle(inst, ws, kind) {
    const desktopWs = inst.socketsByChannel.get(DESKTOP_CHANNEL_ID);
    if (!desktopWs || desktopWs.readyState !== WebSocket.OPEN) return;
    const { channelId, connection } = socketMeta.get(ws);
    const frame = encodeRelayFrame({ channelId, connection, kind });
    desktopWs.send(frame, { binary: true });
  }

  /** The desktop is gone: its phones and pairing would wait for it in vain. */
  function closePhones(inst) {
    for (const [channelId, ws] of inst.socketsByChannel) {
      if (channelId === DESKTOP_CHANNEL_ID) continue;
      inst.socketsByChannel.delete(channelId);
      closeSocketSafely(ws, DESKTOP_GONE_CODE, 'desktop gone');
    }
  }

  function dropSocket(inst, ws, channelId, role, code, reason, notifyDesktop = true) {
    const current = inst.socketsByChannel.get(channelId) === ws;
    if (current) inst.socketsByChannel.delete(channelId);
    closeSocketSafely(ws, code, reason);
    emitMetric('ws_disconnect', { role, code, reason });
    if (current && role === 'desktop') closePhones(inst);
    if (notifyDesktop && (role === 'pair' || role === 'phone')) {
      notifyDesktopLifecycle(inst, ws, 'close');
    }
  }

  function consumeRateQuota(ws, role) {
    const meta = socketMeta.get(ws);
    if (!meta) return false;
    const sec = Math.floor(Date.now() / 1000);
    const limit = role === 'desktop' ? DESKTOP_MAX_FRAMES_PER_SEC : PHONE_MAX_FRAMES_PER_SEC;
    if (meta.rateSec !== sec) {
      meta.rateSec = sec;
      meta.rateCount = 1;
      return true;
    }
    meta.rateCount += 1;
    if (meta.rateCount > limit) {
      emitMetric('rate_limited', { role, outcome: 'rejected', frames: meta.rateCount });
      return false;
    }
    return true;
  }

  function safeSendBinary(inst, targetWs, targetChannelId, targetRole, bytes) {
    if (targetWs.bufferedAmount > PHONE_LIMITS.relayPendingBytes) {
      emitMetric('slow_consumer', { role: targetRole, outcome: 'rejected', bytes: targetWs.bufferedAmount });
      dropSocket(inst, targetWs, targetChannelId, targetRole, 1008, 'slow consumer');
      return false;
    }
    if (targetWs.readyState !== WebSocket.OPEN) return false;
    targetWs.send(bytes, { binary: true });
    return true;
  }

  function tamperPayload(payload) {
    const copy = new Uint8Array(payload);
    if (copy.byteLength > 0) {
      copy[copy.byteLength - 1] ^= 0xff;
    }
    return copy;
  }

  function forwardDataWithFaults(inst, fromWs, toChannelId, toWs, toRole, innerPayload) {
    const { channelId: fromChannelId, connection } = socketMeta.get(fromWs);
    const encodeWire = (pl) =>
      toRole === 'desktop'
        ? encodeRelayFrame({ channelId: fromChannelId, connection, kind: 'data', payload: pl })
        : pl;

    const currentMode = faultMode;
    if (currentMode === 'drop-next') {
      faultMode = 'none';
      counters.faultsInjected += 1;
      counters.framesDropped += 1;
      emitMetric('fault_injected', { fault: 'drop-next' });
      return;
    }

    if (currentMode === 'tamper-next') {
      faultMode = 'none';
      counters.faultsInjected += 1;
      emitMetric('fault_injected', { fault: 'tamper-next' });
      const tampered = tamperPayload(innerPayload);
      if (safeSendBinary(inst, toWs, toChannelId, toRole, encodeWire(tampered))) {
        counters.framesForwarded += 1;
      }
      return;
    }

    if (currentMode === 'duplicate-next') {
      faultMode = 'none';
      counters.faultsInjected += 1;
      emitMetric('fault_injected', { fault: 'duplicate-next' });
      const wire = encodeWire(innerPayload);
      if (safeSendBinary(inst, toWs, toChannelId, toRole, wire)) {
        counters.framesForwarded += 1;
      }
      if (safeSendBinary(inst, toWs, toChannelId, toRole, wire)) {
        counters.framesForwarded += 1;
      }
      return;
    }

    if (currentMode === 'reorder-pair') {
      const dirKey = `${inst.routeId}:${fromChannelId}->${toChannelId}`;
      const held = reorderHold.get(dirKey);
      if (!held) {
        reorderHold.set(dirKey, new Uint8Array(encodeWire(innerPayload)));
        return;
      }
      reorderHold.delete(dirKey);
      faultMode = 'none';
      counters.faultsInjected += 1;
      emitMetric('fault_injected', { fault: 'reorder-pair' });
      if (safeSendBinary(inst, toWs, toChannelId, toRole, encodeWire(innerPayload))) {
        counters.framesForwarded += 1;
      }
      if (safeSendBinary(inst, toWs, toChannelId, toRole, held)) {
        counters.framesForwarded += 1;
      }
      return;
    }

    if (safeSendBinary(inst, toWs, toChannelId, toRole, encodeWire(innerPayload))) {
      counters.framesForwarded += 1;
    }
  }

  async function handleRegister(req, res) {
    if (req.headers.cookie !== undefined) {
      emitMetric('register', { outcome: 'rejected', reason: 'cookies_forbidden', status: 403 });
      sendJson(res, 403, { error: 'cookies_forbidden' });
      return;
    }

    if (pairingKillSwitch) {
      emitMetric('kill_switch_blocked', { outcome: 'rejected', reason: 'kill_switch', status: PAIRING_DISABLED.status });
      sendRefusal(res, PAIRING_DISABLED);
      return;
    }

    if (configuredInviteHashes) {
      const inviteHeader = req.headers['x-invite-code'];
      const provided = typeof inviteHeader === 'string' ? inviteHeader.trim() : '';
      if (provided.length < 4 || provided.length > 128) {
        emitMetric('register', { outcome: 'rejected', reason: 'invalid_invite', status: 403 });
        sendJson(res, 403, { error: 'invalid_invite' });
        return;
      }
      const providedHash = sha256Hex(provided);
      let matched = false;
      for (const candidate of configuredInviteHashes) {
        if (constantTimeEqual(providedHash, candidate)) {
          matched = true;
        }
      }
      if (!matched) {
        emitMetric('register', { outcome: 'rejected', reason: 'invalid_invite', status: 403 });
        sendJson(res, 403, { error: 'invalid_invite' });
        return;
      }
      if (usedInviteHashes.has(providedHash)) {
        emitMetric('register', { outcome: 'rejected', reason: 'invite_used', status: 403 });
        sendJson(res, 403, { error: 'invite_used' });
        return;
      }
      usedInviteHashes.add(providedHash);
    }

    const refusal = admitRegistration(req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress);
    if (refusal) {
      emitMetric('register', { outcome: 'rejected', reason: refusal.error, status: refusal.status });
      sendRefusal(res, refusal);
      return;
    }

    const routeId = randomBase64Url(24);
    const desktopToken = randomBase64Url(32);
    const desktopTokenHash = sha256Hex(desktopToken);
    const expiresAt = Date.now() + DESKTOP_TOKEN_TTL_MS;

    installations.set(routeId, {
      routeId,
      desktopTokenHash,
      expiresAt,
      checkAt: nextExpiryCheck(expiresAt, Date.now(), false),
      epoch: 1,
      channels: new Map(),
      socketsByChannel: new Map(),
      sockets: new Set(), // closing ones too
      counts: NO_COUNTS
    });
    counters.registrations += 1;
    emitMetric('register', { outcome: 'ok', status: 201 });
    sendJson(res, 201, { routeId, desktopToken, expiresAt });
  }

  function handleTicketsOptions(req, res) {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : null;
    if (!origin || origin !== allowedPwaOrigin) {
      res.writeHead(403);
      res.end();
      return;
    }
    res.writeHead(204, {
      'Access-Control-Allow-Origin': allowedPwaOrigin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      Vary: 'Origin'
    });
    res.end();
  }

  async function handleMintTicket(req, res, url) {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : null;
    if (origin !== null && origin !== allowedPwaOrigin) {
      emitMetric('ticket_mint', { outcome: 'rejected', reason: 'invalid_origin', status: 403 });
      sendJson(res, 403, { error: 'invalid_origin' });
      return;
    }
    const cors = corsHeadersForOrigin(origin) ?? {};

    if (req.headers.cookie !== undefined) {
      emitMetric('ticket_mint', { outcome: 'rejected', reason: 'cookies_forbidden', status: 403 });
      sendJson(res, 403, { error: 'cookies_forbidden' }, cors);
      return;
    }

    const token = parseBearerToken(
      typeof req.headers.authorization === 'string' ? req.headers.authorization : null
    );
    if (!token) {
      emitMetric('ticket_mint', { outcome: 'rejected', reason: 'missing_auth', status: 401 });
      sendJson(res, 401, { error: 'unauthorized' }, cors);
      return;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { error: 'invalid_json' }, cors);
      return;
    }
    if (!body || typeof body !== 'object') {
      sendJson(res, 400, { error: 'invalid_json' }, cors);
      return;
    }

    const queryRoute = url.searchParams.get('route');
    const bodyRoute = typeof body.routeId === 'string' ? body.routeId : null;
    if (queryRoute && bodyRoute && queryRoute !== bodyRoute) {
      sendJson(res, 400, { error: 'route_mismatch' }, cors);
      return;
    }
    const routeId = bodyRoute ?? queryRoute;
    if (!routeId || !ROUTE_ID_RE.test(routeId)) {
      sendJson(res, 400, { error: 'invalid_route' }, cors);
      return;
    }

    const role = body.role;
    if (role !== 'desktop' && role !== 'pair' && role !== 'phone') {
      sendJson(res, 400, { error: 'invalid_role' }, cors);
      return;
    }
    if (role === 'pair' && pairingKillSwitch) {
      emitMetric('kill_switch_blocked', { role: 'pair', outcome: 'rejected', reason: 'kill_switch', status: 503 });
      sendJson(res, 503, { error: 'pairing_disabled' }, cors);
      return;
    }

    const inst = findInstallation(routeId);
    if (!inst) {
      emitMetric('ticket_mint', { role, outcome: 'rejected', reason: 'unknown_route', status: 401 });
      sendJson(res, 401, { error: 'unauthorized' }, cors);
      return;
    }

    const now = Date.now();
    const tokenHash = sha256Hex(token);
    const isDesktop =
      origin === null &&
      inst.expiresAt > now &&
      constantTimeEqual(tokenHash, inst.desktopTokenHash);

    if (isDesktop) {
      if (role === 'desktop') {
        const extended = extendedExpiry(inst.expiresAt, now);
        if (extended !== null) {
          inst.expiresAt = extended;
          noteUse(0, 0, ROWS.extension);
        }
        const signed = signTicket({
          routeId,
          role: 'desktop',
          channelId: DESKTOP_CHANNEL_ID,
          epoch: inst.epoch
        });
        counters.ticketsMinted += 1;
        emitMetric('ticket_mint', { role: 'desktop', outcome: 'ok' });
        sendJson(res, 200, { ...signed, role: 'desktop', channelId: DESKTOP_CHANNEL_ID }, cors);
        return;
      }

      if (role === 'pair') {
        const capped = channelFrameRefusal(inst.counts, limits, 'pair', PAIR_CHANNEL_ID, now);
        if (capped) {
          emitMetric('ticket_mint', { role: 'pair', outcome: 'rejected', reason: capped.error });
          sendRefusal(res, capped, cors);
          return;
        }
        const signed = signTicket({
          routeId,
          role: 'pair',
          channelId: PAIR_CHANNEL_ID,
          epoch: inst.epoch
        });
        counters.ticketsMinted += 1;
        emitMetric('ticket_mint', { role: 'pair', outcome: 'ok' });
        sendJson(res, 200, { ...signed, role: 'pair', channelId: PAIR_CHANNEL_ID }, cors);
        return;
      }

      const channelId = typeof body.channelId === 'string' ? body.channelId : randomBase64Url(12);
      if (!isValidChannelForRole('phone', channelId)) {
        sendJson(res, 400, { error: 'invalid_channel' }, cors);
        return;
      }
      if (body.renewalTokenHash !== undefined && !SHA256_HEX_RE.test(String(body.renewalTokenHash))) {
        sendJson(res, 400, { error: 'invalid_renewal_hash' }, cors);
        return;
      }

      let issuedRenewalToken;
      const existing = inst.channels.get(channelId);
      if (existing) {
        if (existing.revoked) {
          emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'channel_revoked' });
          sendJson(res, 403, { error: 'channel_revoked' }, cors);
          return;
        }
        const capped = channelFrameRefusal(inst.counts, limits, 'phone', channelId, now);
        if (capped) {
          emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: capped.error });
          sendRefusal(res, capped, cors);
          return;
        }
        if (typeof body.renewalTokenHash === 'string' && body.renewalTokenHash !== existing.renewalTokenHash) {
          const refusal = refuseChange(inst);
          if (refusal) {
            emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: refusal.error });
            sendRefusal(res, refusal, cors);
            return;
          }
          existing.renewalTokenHash = body.renewalTokenHash;
        }
      } else {
        let activeCount = 0;
        for (const ch of inst.channels.values()) {
          if (!ch.revoked) activeCount += 1;
        }
        if (activeCount >= PHONE_LIMITS.phones) {
          emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'channel_limit_reached' });
          sendJson(res, 409, { error: 'channel_limit_reached' }, cors);
          return;
        }
        const refusal = refuseChange(inst);
        if (refusal) {
          emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: refusal.error });
          sendRefusal(res, refusal, cors);
          return;
        }
        let storedHash;
        if (typeof body.renewalTokenHash === 'string') {
          storedHash = body.renewalTokenHash;
        } else {
          issuedRenewalToken = randomBase64Url(32);
          storedHash = sha256Hex(issuedRenewalToken);
        }
        inst.channels.set(channelId, { renewalTokenHash: storedHash, revoked: false });
      }

      const signed = signTicket({
        routeId,
        role: 'phone',
        channelId,
        epoch: inst.epoch
      });
      counters.ticketsMinted += 1;
      emitMetric('ticket_mint', { role: 'phone', outcome: 'ok' });
      sendJson(
        res,
        200,
        {
          ...signed,
          role: 'phone',
          channelId,
          ...(issuedRenewalToken ? { renewalToken: issuedRenewalToken } : {})
        },
        cors
      );
      return;
    }

    // Phone renewal flow. Refusals look the same until the token is checked, like the Worker's
    if (role !== 'phone') {
      emitMetric('ticket_mint', { role, outcome: 'rejected', reason: 'unauthorized' });
      sendJson(res, 401, { error: 'unauthorized' }, cors);
      return;
    }
    const channelId = typeof body.channelId === 'string' ? body.channelId : null;
    if (!channelId || !isValidChannelForRole('phone', channelId)) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'invalid_channel' });
      sendJson(res, 401, { error: 'unauthorized' }, cors);
      return;
    }
    const ch = inst.channels.get(channelId);
    if (!ch) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'unknown_channel' });
      sendJson(res, 401, { error: 'unauthorized' }, cors);
      return;
    }
    if (ch.revoked) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'channel_revoked' });
      sendJson(res, 401, { error: 'unauthorized' }, cors);
      return;
    }
    if (!ch.renewalTokenHash || !constantTimeEqual(tokenHash, ch.renewalTokenHash)) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'invalid_renewal_token' });
      sendJson(res, 401, { error: 'unauthorized' }, cors);
      return;
    }

    const refusal =
      frameRefusal(inst.counts, limits, now) ?? channelFrameRefusal(inst.counts, limits, 'phone', channelId, now);
    if (refusal) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: refusal.error });
      sendRefusal(res, refusal, cors);
      return;
    }

    const signed = signTicket({
      routeId,
      role: 'phone',
      channelId,
      epoch: inst.epoch
    });
    counters.ticketsMinted += 1;
    emitMetric('ticket_mint', { role: 'phone', outcome: 'ok' });
    sendJson(res, 200, { ...signed, role: 'phone', channelId }, cors);
  }

  async function resolveRouteAndVerifyDesktop(req, res, url) {
    if (req.headers.cookie !== undefined) {
      sendJson(res, 403, { error: 'cookies_forbidden' });
      return null;
    }
    const token = parseBearerToken(
      typeof req.headers.authorization === 'string' ? req.headers.authorization : null
    );
    if (!token) {
      sendJson(res, 401, { error: 'unauthorized' });
      return null;
    }
    let routeId = url.searchParams.get('route');
    if (!routeId) {
      try {
        const body = await readJsonBody(req);
        if (body && typeof body.routeId === 'string') routeId = body.routeId;
      } catch {
        // optional body
      }
    }
    if (!routeId || !ROUTE_ID_RE.test(routeId)) {
      sendJson(res, 400, { error: 'invalid_route' });
      return null;
    }
    const inst = findInstallation(routeId);
    if (!inst || inst.expiresAt <= Date.now() || !constantTimeEqual(sha256Hex(token), inst.desktopTokenHash)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return null;
    }
    return inst;
  }

  async function handleRevokeChannel(req, res, channelId, url) {
    const inst = await resolveRouteAndVerifyDesktop(req, res, url);
    if (!inst) return;
    if (!CHANNEL_ID_RE.test(channelId) || channelId === DESKTOP_CHANNEL_ID) {
      sendJson(res, 400, { error: 'invalid_channel' });
      return;
    }
    const known = inst.channels.get(channelId);
    if (known && !known.revoked) {
      // Put back at the end, so that the first revoked ones are the oldest.
      inst.channels.delete(channelId);
      inst.channels.set(channelId, { renewalTokenHash: null, revoked: true });
      const revoked = [...inst.channels].filter(([, ch]) => ch.revoked);
      for (const [id] of revoked.slice(0, -ADMISSION.revokedChannelsKept)) inst.channels.delete(id);
      noteUse(0, 0, 1);
    }
    let closedCount = 0;
    const active = inst.socketsByChannel.get(channelId);
    if (active) {
      inst.socketsByChannel.delete(channelId);
      closeSocketSafely(active, 4003, 'channel revoked');
      closedCount = 1;
      notifyDesktopLifecycle(inst, active, 'close');
    }
    emitMetric('channel_revoked', { outcome: 'ok', closedCount });
    sendJson(res, 200, { ok: true, channelId, closedCount });
  }

  async function handleReset(req, res, url) {
    const inst = await resolveRouteAndVerifyDesktop(req, res, url);
    if (!inst) return;
    const refusal = refuseChange(inst);
    if (refusal) {
      sendRefusal(res, refusal);
      return;
    }

    let closedCount = 0;
    for (const ws of inst.socketsByChannel.values()) {
      closeSocketSafely(ws, 4004, 'installation reset');
      closedCount += 1;
    }
    inst.socketsByChannel.clear();
    noteUse(0, 0, inst.channels.size);
    inst.channels.clear();
    inst.epoch += 1;

    const newDesktopToken = randomBase64Url(32);
    inst.desktopTokenHash = sha256Hex(newDesktopToken);
    inst.expiresAt = Date.now() + DESKTOP_TOKEN_TTL_MS;

    emitMetric('installation_reset', { outcome: 'ok', closedCount });
    sendJson(res, 200, {
      ok: true,
      routeId: inst.routeId,
      desktopToken: newDesktopToken,
      expiresAt: inst.expiresAt
    });
  }

  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols(protocols, req) {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/v1/ws/phone' && protocols.has(RELAY_SUBPROTOCOL)) {
        return RELAY_SUBPROTOCOL;
      }
      return false;
    }
  });

  function attachSocketHandlers(inst, ws, role, channelId) {
    lastConnection = Math.max(Date.now(), lastConnection + 1);
    socketMeta.set(ws, {
      routeId: inst.routeId,
      role,
      channelId,
      connection: lastConnection,
      rateSec: 0,
      rateCount: 0
    });

    inst.sockets.add(ws);
    const previous = inst.socketsByChannel.get(channelId);
    if (previous && previous !== ws) {
      inst.socketsByChannel.delete(channelId);
      closeSocketSafely(previous, 4001, 'superseded');
    }
    inst.socketsByChannel.set(channelId, ws);

    if (role === 'pair' || role === 'phone') {
      notifyDesktopLifecycle(inst, ws, 'open');
    } else {
      for (const [chId, sock] of inst.socketsByChannel.entries()) {
        if (chId !== DESKTOP_CHANNEL_ID && sock !== ws) {
          notifyDesktopLifecycle(inst, sock, 'open');
        }
      }
    }

    ws.on('message', (raw, isBinary) => {
      // Superseded, dropped or revoked, with frames still on their way.
      if (inst.socketsByChannel.get(channelId) !== ws) return;
      if (!isBinary) {
        const text = raw.toString('utf8');
        if (text === RELAY_HEARTBEAT_PING) {
          counters.edgePings += 1;
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(RELAY_HEARTBEAT_PONG, { binary: false });
          }
          return;
        }
        dropSocket(inst, ws, channelId, role, 1003, 'binary frames required');
        return;
      }
      if (!countFrame(inst)) return;
      if (role !== 'desktop' && !countChannelFrame(inst, ws, role, channelId)) return;

      const bytes = toUint8Array(raw);
      if (bytes.byteLength === 0 || bytes.byteLength > PHONE_LIMITS.relayFrameBytes) {
        emitMetric('frame_oversized', { role, outcome: 'rejected', bytes: bytes.byteLength });
        dropSocket(inst, ws, channelId, role, 1009, 'frame size out of bounds');
        return;
      }
      if (!consumeRateQuota(ws, role)) {
        dropSocket(inst, ws, channelId, role, 1008, 'rate limit exceeded');
        return;
      }

      if (role === 'pair' || role === 'phone') {
        const channelBytes = textEncoder.encode(channelId);
        if (RELAY_FRAME_HEADER_BYTES + channelBytes.byteLength + bytes.byteLength > PHONE_LIMITS.relayFrameBytes) {
          emitMetric('frame_oversized', { role, outcome: 'rejected', bytes: bytes.byteLength });
          dropSocket(inst, ws, channelId, role, 1009, 'frame size out of bounds');
          return;
        }
        const desktopWs = inst.socketsByChannel.get(DESKTOP_CHANNEL_ID);
        if (!desktopWs) {
          counters.framesDropped += 1;
          emitMetric('frame_dropped', { role, reason: 'desktop_absent', bytes: bytes.byteLength });
          return;
        }
        forwardDataWithFaults(inst, ws, DESKTOP_CHANNEL_ID, desktopWs, 'desktop', bytes);
        return;
      }

      // role === 'desktop'
      const frame = decodeRelayFrame(bytes);
      if (!frame || frame.channelId === DESKTOP_CHANNEL_ID) {
        dropSocket(inst, ws, channelId, role, 1002, 'malformed relay frame');
        return;
      }
      const targetWs = inst.socketsByChannel.get(frame.channelId);
      const targetMeta = targetWs && socketMeta.get(targetWs);
      if (!targetMeta || targetMeta.connection !== frame.connection) {
        counters.framesDropped += 1;
        emitMetric('frame_dropped', {
          role: 'desktop',
          reason: targetMeta ? 'connection_replaced' : 'channel_absent',
          bytes: frame.payload?.byteLength ?? 0
        });
        return;
      }
      const targetRole = targetMeta.role;
      if (!countChannelFrame(inst, targetWs, targetRole, frame.channelId)) return;

      if (frame.kind === 'data') {
        const payload = frame.payload ?? new Uint8Array(0);
        forwardDataWithFaults(inst, ws, frame.channelId, targetWs, targetRole, payload);
        return;
      }
      if (frame.kind === 'close') {
        dropSocket(inst, targetWs, frame.channelId, targetRole, 1000, 'closed by desktop', false);
        return;
      }
      if (frame.kind === 'error') {
        dropSocket(inst, targetWs, frame.channelId, targetRole, 1008, 'channel error', false);
      }
    });

    const handleTeardown = (code) => {
      if (inst.socketsByChannel.get(channelId) === ws) {
        inst.socketsByChannel.delete(channelId);
        emitMetric('ws_disconnect', { role, code });
        if (role === 'pair' || role === 'phone') {
          notifyDesktopLifecycle(inst, ws, 'close');
        } else {
          closePhones(inst);
        }
      }
    };

    ws.on('close', (code) => {
      inst.sockets.delete(ws);
      handleTeardown(code);
    });
    ws.on('error', () => handleTeardown(1011));
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    noteUse(1, req.method === 'POST' ? 1 : 0);

    if (req.method === 'GET' && url.pathname === '/v1/health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/register') {
      void handleRegister(req, res);
      return;
    }
    if (req.method === 'OPTIONS' && url.pathname === '/v1/tickets') {
      handleTicketsOptions(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/tickets') {
      void handleMintTicket(req, res, url);
      return;
    }
    const revokeMatch = /^\/v1\/channels\/([A-Za-z0-9_-]{1,64})\/revoke$/.exec(url.pathname);
    if (req.method === 'POST' && revokeMatch) {
      void handleRevokeChannel(req, res, revokeMatch[1], url);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/reset') {
      void handleReset(req, res, url);
      return;
    }
    sendJson(res, 404, { error: 'not_found' });
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    noteUse(1, 1);

    if (url.pathname === '/v1/ws/desktop') {
      emitMetric('ws_connect_attempt', { role: 'desktop' });
      if (req.headers.cookie !== undefined) {
        emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'cookies_forbidden', status: 403 });
        rejectUpgrade(socket, 403, 'cookies_forbidden');
        return;
      }
      if (req.headers.origin !== undefined) {
        emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'unexpected_origin', status: 403 });
        rejectUpgrade(socket, 403, 'unexpected_origin');
        return;
      }
      const routeId = url.searchParams.get('route');
      if (!routeId || !ROUTE_ID_RE.test(routeId)) {
        emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'invalid_route', status: 400 });
        rejectUpgrade(socket, 400, 'invalid_route');
        return;
      }
      const ticket = parseBearerToken(
        typeof req.headers.authorization === 'string' ? req.headers.authorization : null
      );
      if (!ticket) {
        emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'missing_ticket', status: 401 });
        rejectUpgrade(socket, 401, 'unauthorized');
        return;
      }
      const verified = verifyTicket(ticket);
      if (!verified.ok) {
        emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: verified.reason, status: 401 });
        rejectUpgrade(socket, 401, verified.reason);
        return;
      }
      if (verified.claims.role !== 'desktop') {
        emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'wrong_role', status: 403 });
        rejectUpgrade(socket, 403, 'wrong_role');
        return;
      }
      if (verified.claims.routeId !== routeId) {
        emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'route_mismatch', status: 403 });
        rejectUpgrade(socket, 403, 'route_mismatch');
        return;
      }
      const inst = findInstallation(routeId);
      if (!inst) {
        rejectUpgrade(socket, 404, 'unknown_route');
        return;
      }
      const refusal = refuseConnection(inst, 'desktop', DESKTOP_CHANNEL_ID);
      if (refusal) {
        rejectConnection(socket, 'desktop', refusal);
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        emitMetric('ws_connect_accepted', { role: 'desktop', outcome: 'ok', status: 101 });
        attachSocketHandlers(inst, ws, 'desktop', DESKTOP_CHANNEL_ID);
      });
      return;
    }

    if (url.pathname === '/v1/ws/phone') {
      emitMetric('ws_connect_attempt', { role: 'phone' });
      if (req.headers.cookie !== undefined) {
        emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'cookies_forbidden', status: 403 });
        rejectUpgrade(socket, 403, 'cookies_forbidden');
        return;
      }
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : null;
      if (!origin || origin !== allowedPwaOrigin) {
        emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'invalid_origin', status: 403 });
        rejectUpgrade(socket, 403, 'invalid_origin');
        return;
      }
      const routeId = url.searchParams.get('route');
      if (!routeId || !ROUTE_ID_RE.test(routeId)) {
        emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'invalid_route', status: 400 });
        rejectUpgrade(socket, 400, 'invalid_route');
        return;
      }
      const subproto = parsePhoneSubprotocol(
        typeof req.headers['sec-websocket-protocol'] === 'string' ? req.headers['sec-websocket-protocol'] : null
      );
      if (!subproto.ok) {
        emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: subproto.reason, status: 401 });
        rejectUpgrade(socket, 401, subproto.reason);
        return;
      }
      const verified = verifyTicket(subproto.ticket);
      if (!verified.ok) {
        emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: verified.reason, status: 401 });
        rejectUpgrade(socket, 401, verified.reason);
        return;
      }
      const { role, channelId, routeId: claimRoute } = verified.claims;
      if (role !== 'pair' && role !== 'phone') {
        rejectUpgrade(socket, 403, 'wrong_role');
        return;
      }
      if (claimRoute !== routeId) {
        rejectUpgrade(socket, 403, 'route_mismatch');
        return;
      }
      if (role === 'pair' && pairingKillSwitch) {
        emitMetric('kill_switch_blocked', { role: 'pair', outcome: 'rejected', reason: 'kill_switch', status: 503 });
        rejectUpgrade(socket, 503, 'pairing_disabled');
        return;
      }
      const inst = findInstallation(routeId);
      if (!inst) {
        rejectUpgrade(socket, 404, 'unknown_route');
        return;
      }
      if (role === 'phone') {
        const ch = inst.channels.get(channelId);
        if (!ch || ch.revoked) {
          emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'channel_revoked', status: 403 });
          rejectUpgrade(socket, 403, 'channel_revoked');
          return;
        }
        if (!inst.socketsByChannel.has(channelId)) {
          let activePhones = 0;
          for (const key of inst.socketsByChannel.keys()) {
            if (key !== DESKTOP_CHANNEL_ID && key !== PAIR_CHANNEL_ID) activePhones += 1;
          }
          if (activePhones >= PHONE_LIMITS.phones) {
            rejectUpgrade(socket, 409, 'channel_limit_reached');
            return;
          }
        }
      }
      const refusal = refuseConnection(inst, role, channelId);
      if (refusal) {
        rejectConnection(socket, role, refusal);
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        emitMetric('ws_connect_accepted', { role, outcome: 'ok', status: 101 });
        attachSocketHandlers(inst, ws, role, channelId);
      });
      return;
    }

    rejectUpgrade(socket, 404, 'not_found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const relayOrigin = `http://${host}:${actualPort}`;

  return {
    relayOrigin,
    port: actualPort,
    setPairingKillSwitch(enabled) {
      pairingKillSwitch = Boolean(enabled);
    },
    injectFault(mode) {
      if (!VALID_FAULT_MODES.has(mode)) {
        throw new Error(`Unsupported fault mode: ${String(mode)}`);
      }
      faultMode = mode;
      if (mode === 'none') {
        reorderHold.clear();
      }
    },
    forceClose(role, channelId) {
      let closed = 0;
      for (const inst of installations.values()) {
        for (const [chId, ws] of Array.from(inst.socketsByChannel.entries())) {
          const matchesRole =
            (role === 'desktop' && chId === DESKTOP_CHANNEL_ID) ||
            (role === 'pair' && chId === PAIR_CHANNEL_ID) ||
            (role === 'phone' && chId !== DESKTOP_CHANNEL_ID && chId !== PAIR_CHANNEL_ID);
          if (!matchesRole) continue;
          if (channelId !== undefined && chId !== channelId) continue;
          ws.terminate();
          closed += 1;
        }
      }
      return closed;
    },
    stats() {
      let activeConnections = 0;
      let desktopConnections = 0;
      let phoneConnections = 0;
      let pairConnections = 0;
      for (const inst of installations.values()) {
        for (const [chId, ws] of inst.socketsByChannel.entries()) {
          if (ws.readyState !== WebSocket.OPEN) continue;
          activeConnections += 1;
          if (chId === DESKTOP_CHANNEL_ID) desktopConnections += 1;
          else if (chId === PAIR_CHANNEL_ID) pairConnections += 1;
          else phoneConnections += 1;
        }
      }
      return {
        ...counters,
        activeConnections,
        desktopConnections,
        phoneConnections,
        pairConnections,
        faultMode
      };
    },
    async close() {
      for (const inst of installations.values()) {
        for (const ws of inst.socketsByChannel.values()) {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
        inst.socketsByChannel.clear();
      }
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({
    options: {
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '8787' },
      'pwa-origin': { type: 'string', default: 'http://127.0.0.1:8788' },
      invite: { type: 'string' }
    }
  });
  startStandinRelay({
    host: values.host,
    port: Number(values.port),
    allowedPwaOrigin: values['pwa-origin'],
    inviteCodes: values.invite
  })
    .then((relay) => {
      console.log(`[standin] Listening at ${relay.relayOrigin} (allowed PWA origin: ${values['pwa-origin']})`);
      const stop = () => {
        void relay.close().then(() => process.exit(0));
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    })
    .catch((err) => {
      console.error(`[standin] Fatal: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
