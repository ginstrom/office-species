/**
 * Outbound multiplexed desktop relay client (`X2`, `X3`, `X5`, `C-E2E`, `C-HIBERNATION`, `C-LOGGING`).
 *
 * Maintains a single outbound WebSocket to `GET /v1/ws/desktop?route=<routeId>`,
 * multiplexes `'pair'` and up to 5 active phone channels over binary `X2` frames,
 * runs an independent Noise session per channel (`IKpsk1` for pairing, `KK` for
 * reconnect), and exposes one virtual `Link` per phone channel to `sessions.ts`.
 *
 * Electron free: store, sessions, fetch, WebSocket factory, clock, and logger are injected.
 */
import WebSocket from 'ws';
import {
  canSpeak, createJoiner, ownVersions, readOpening, repeatVersions, splitMessage, writeOpening, type Joiner, type VersionStatement
} from '../../shared/phone/channel';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import {
  createPairingHandshake,
  createSessionHandshake,
  generateStaticKeyPair,
  readyNoise,
  type NoiseHandshake,
  type NoiseKeyPair,
  type NoiseSession
} from '../../shared/phone/noise';
import { keysText, readKeysMessage, statement, type PhoneKeySet } from '../../shared/phone/phoneKeys';
import { olderEnd, SUPPORTED_PHONE_PROTOCOL, type PhoneKind, type ProtocolRange } from '../../shared/phone/protocol';
import {
  decodeBase64UrlExact,
  decodeRelayFrame,
  encodeBase64Url,
  encodeRelayFrame,
  PAIR_CHANNEL_ID,
  RELAY_HEARTBEAT_PING,
  RELAY_HEARTBEAT_PONG,
  RELAY_PROTOCOL_VERSION,
  type RelayFrame
} from '../../shared/phone/relayProtocol';
import { samePublicKey, type DeviceChange, type DeviceStore, type OwedReset, PhoneRelayConfig } from './devices';
import { isP256, signedBy } from './signatures';
import type { ByeWhy, Connection, Link, Sessions } from './sessions';

export type RelayStatus =
  | 'off'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'unavailable'
  | 'quota-exceeded'
  | 'error';

export type RelayClientError =
  | 'no-sealing'
  | 'not-saved'
  | 'not-registered'
  /** The relay limits new registrations for now. */
  | 'try-later'
  | 'quota-exceeded'
  | 'unavailable'
  | 'pairing-disabled'
  | 'error';

export interface RelaySocketLike {
  binaryType?: string;
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
  on(event: 'open', cb: () => void): unknown;
  on(event: 'message', cb: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: 'close', cb: (code: number, reason: Buffer) => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
  /** The relay answered the upgrade with something else. Whoever listens has to end the socket. */
  on(event: 'unexpected-response', cb: (req: unknown, res: { statusCode?: number; headers: { 'retry-after'?: string } }) => void): unknown;
}

export interface RelayClientDeps {
  store: DeviceStore;
  sessions: Sessions;
  fetch?: typeof fetch;
  connectSocket?: (url: string, headers: Record<string, string>) => RelaySocketLike;
  now?: () => number;
  setTimeout?: (cb: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  random?: () => number;
  log?: (line: string) => void;
  /** Edge auto-response ping interval in ms (default 240_000 ms = 4 min; 0 disables). */
  pingIntervalMs?: number;
  /** Edge pong timeout in ms before forcing reconnect (default 10_000 ms). */
  pongTimeoutMs?: number;
  /** Noise handshake timeout per channel in ms (default 15_000 ms). */
  handshakeTimeoutMs?: number;
}

export interface RelayClient {
  register(opts: {
    relayOrigin: string;
  }): Promise<{ ok: true; config: PhoneRelayConfig } | { ok: false; error: RelayClientError }>;
  start(): Promise<void>;
  /** Serves nobody any more when it returns its promise. With `removed`, the phones' goodbyes can take up to 5 s after that. */
  stop(why?: ByeWhy): Promise<void>;
  tick(): void;
  reconnectNow(): void;
  createInvitation(lang: string): Promise<{ ok: true; url: string; until: number } | { ok: false; error: RelayClientError }>;
  /** `asked`: false when its time is up, so that a code a phone had used is said to have been. */
  cancelInvitation(asked?: boolean): void;
  revokeChannel(channelId: string): Promise<boolean>;
  status(): RelayStatus;
  /** A phone with an old version tried to connect since this client was made, and hasn't come back with a new one. Anyone with a ticket can make it so: only a text may depend on it. */
  oldPhoneTried(): boolean;
  /** That phone is in: it has signed in, or been paired (`PAIR_CHANNEL_ID`). */
  phoneIsNew(channelId: string): void;
  onStatus(cb: (status: RelayStatus) => void): () => void;
  onPairing(cb: () => void): () => void;
  /**
   * A phone the person let in never got its credentials, and is gone again. `replaced`: the names of the phones that went for it.
   * With `codeUsed` nobody was let in: the code was used up, and its phone never got as far as being shown.
   */
  onPairingFailed(cb: (replaced: string[], codeUsed: boolean) => void): () => void;
}

const WS_OPEN = 1;
const DESKTOP_CHANNEL_ID = 'desktop';
const DEFAULT_PING_INTERVAL_MS = 240_000;
const DEFAULT_PONG_TIMEOUT_MS = 10_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
/**
 * The relay ends this socket, and so every phone's connection, over 240 frames in a second. At most 32 in 200 ms is
 * at most 192 in any second, and 224 when the network squeezes 1.2 seconds into one. A whole office is 17 frames.
 */
const PACE_FRAMES = 32;
const PACE_MS = 200;
/** Enough for every phone there can be. */
const OLD_PHONES_MAX = 20;
/** What may wait for one phone: two whole offices and some room. Over it, only that phone is closed. */
const CHANNEL_LIMIT = 2.5 * 1024 * 1024;
/** The last guard, for the whole socket. Five phones at their own limits stay below it. */
const BUFFER_LIMIT = 16 * 1024 * 1024;
/** How long a removed phone's `bye` may take to leave here. The phone, or a slow network, can't hold up its removal for longer. */
const FAREWELL_MS = 5_000;
const REVOKE_RETRY_MS = 60_000;
/**
 * After the relay refused this computer. It may have been a fault or a lie, so nothing is given up; if it's true, this is
 * one ticket request each time, 288 a day.
 */
const REFUSED_RETRY_MS = 5 * 60_000;
/** How long the relay has for an HTTP call, its body included, and to take up the desktop's connection. */
const RELAY_DEADLINE_MS = 15_000;

/** One encoded frame for the relay, and whose it is. */
interface OuterFrame {
  channelId: string;
  connection: number;
  bytes: Uint8Array;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

/** No relay can keep the desktop away for longer than this. */
const RETRY_AFTER_MAX_MS = 3_600_000;
/** The wait a `Retry-After` in seconds asks for, which is what our relay sends. */
const retryAfterMs = (header: string | null | undefined): number =>
  (header && /^\d+$/.test(header) ? Math.min(RETRY_AFTER_MAX_MS, Number(header) * 1000) : 0);

/** No answer by then is no answer: the person may be waiting for it. */
const RESET_TIMEOUT_MS = 10_000;

/** Tells the relay to end a route that is given up here. Done, too, when the relay has no such route for this token. */
export async function postReset(fetchFn: typeof fetch, owed: OwedReset): Promise<{ done: true } | { done: false; waitMs: number }> {
  try {
    const res = await fetchFn(`${owed.relayOrigin}/v1/reset?route=${encodeURIComponent(owed.routeId)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owed.desktopToken}` },
      signal: AbortSignal.timeout(RESET_TIMEOUT_MS)
    });
    if (res.ok || res.status === 401 || res.status === 404) return { done: true };
    return { done: false, waitMs: retryAfterMs(res.headers.get('Retry-After')) };
  } catch {
    return { done: false, waitMs: 0 };
  }
}

/**
 * Compute jittered exponential backoff strictly bounded within [1s, 60s] (`R2`). The first waits spread up to
 * `relayFirstWaitMaxMs`, so that a relay deploy doesn't bring every client back at once.
 */
export function computeJitteredBackoffMs(attempt: number, randomFn: () => number = Math.random): number {
  const min = PHONE_LIMITS.relayBackoffMinMs;
  const max = PHONE_LIMITS.relayBackoffMaxMs;
  const safeAttempt = Math.max(0, Math.min(10, Math.floor(attempt)));
  const exp = Math.min(max, min * Math.pow(2, safeAttempt));
  const r = Math.min(1, Math.max(0, randomFn()));
  const low = Math.max(min, exp / 2);
  const high = Math.max(PHONE_LIMITS.relayFirstWaitMaxMs, exp);
  return Math.round(low + (high - low) * r);
}

function toWsOrigin(httpOrigin: string): string {
  const url = new URL(httpOrigin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.origin;
}

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return null;
  return null;
}

function isVersion(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) > 0;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function zeroBytes(bytes: Uint8Array | null | undefined): void {
  if (!bytes) return;
  bytes.fill(0);
}

function defaultConnectSocket(url: string, headers: Record<string, string>): RelaySocketLike {
  const ws = new WebSocket(url, {
    headers,
    maxPayload: PHONE_LIMITS.relayFrameBytes,
    perMessageDeflate: false,
    autoPong: false
  });
  ws.binaryType = 'arraybuffer';
  return ws as unknown as RelaySocketLike;
}

function defaultSetTimeout(cb: () => void, ms: number): NodeJS.Timeout {
  const handle = setTimeout(cb, ms);
  handle.unref();
  return handle;
}

interface PhoneChannelState {
  channelId: string;
  connection: number;
  deviceId: string;
  /** Until its handshake message is here. */
  awaitsHandshake: boolean;
  phoneKey: Uint8Array;
  session: NoiseSession | null;
  conn: Connection | null;
  hsTimer: unknown;
  /** What the phone says, put together from its parts. */
  joiner: Joiner;
  /** Runs out when a message in parts isn't whole in time. */
  wholeTimer: unknown;
  revoked: boolean;
  closed: boolean;
}

/** A phone whose handshake is done. The keys it's pinned by haven't come yet, so nobody is asked about it. */
interface KeylessPair {
  connection: number;
  kind: PhoneKind;
  pairSession: NoiseSession;
  joiner: Joiner;
}

interface PendingPair {
  request: string;
  connection: number;
  publicKeyB64u: string;
  pairSession: NoiseSession;
}

/** A phone the person let in, until its credentials are sent. */
interface UnfinishedPairing {
  deviceId: string;
  replaced: string[];
  pairSession: NoiseSession;
}

export function createRelayClient(deps: RelayClientDeps): RelayClient {
  const { store, sessions } = deps;
  const fetchFn = deps.fetch ?? fetch;
  const connectSocket = deps.connectSocket ?? defaultConnectSocket;
  const now = deps.now ?? Date.now;
  const scheduleTimer = deps.setTimeout ?? defaultSetTimeout;
  const cancelTimer = deps.clearTimeout ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  const random = deps.random ?? Math.random;
  const log = deps.log ?? ((line: string) => console.log(line));
  const pingIntervalMs = deps.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
  const pongTimeoutMs = deps.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS;
  const handshakeTimeoutMs = deps.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;

  let currentStatus: RelayStatus = 'off';
  /** The channels old phones came on. In memory only. */
  const oldPhones = new Set<string>();
  let running = false;
  let generation = 0;
  let attempts = 0;
  let hasOpenedOnce = false;
  let socket: RelaySocketLike | null = null;
  /** First in, first out, for all phones together. Encrypted already, so none may be left out or overtaken on its connection. */
  let waiting: OuterFrame[] = [];
  /** The frames the socket may not have sent yet. */
  let handed: OuterFrame[] = [];
  /** How many were handed to the socket since `paceTimer` started. */
  let paced = 0;
  let paceTimer: unknown = null;
  let retryTimer: unknown = null;
  let pingTimer: unknown = null;
  let pongTimer: unknown = null;
  let upgradeTimer: unknown = null;
  let detachStore: (() => void) | null = null;

  let activeInvitation: { secret: Uint8Array; until: number } | null = null;
  let pairConnection: number | null = null; // the pairing slot's current connection, if any
  let pairAwaitsHandshake = false;
  let pairHsTimer: unknown = null;
  let keylessPair: KeylessPair | null = null;
  let pendingPair: PendingPair | null = null;
  const unfinished = new Set<UnfinishedPairing>();

  const channels = new Map<string, PhoneChannelState>();
  const deviceChannelMap = new Map<string, string>(); // device.id -> device.channelId
  let flushQueued = false;
  /** When revokes that failed are tried again, if any did. */
  let revokeRetryAt: number | null = null;
  /** When the relay was last told of channels that are gone. */
  let revokedAt = -Infinity;
  let channelOps: Promise<void> = Promise.resolve();

  const statusListeners = new Set<(status: RelayStatus) => void>();
  const pairingListeners = new Set<() => void>();
  const pairingFailedListeners = new Set<(replaced: string[], codeUsed: boolean) => void>();

  function emitStatus(next: RelayStatus): void {
    if (currentStatus === next) return;
    currentStatus = next;
    for (const cb of [...statusListeners]) {
      try { cb(next); } catch { log('[phone] relay status listener failed'); }
    }
  }

  function emitPairing(): void {
    for (const cb of [...pairingListeners]) {
      try { cb(); } catch { log('[phone] relay pairing listener failed'); }
    }
  }

  function emitPairingFailed(replaced: string[], codeUsed: boolean): void {
    for (const cb of [...pairingFailedListeners]) {
      try { cb(replaced, codeUsed); } catch { log('[phone] relay pairing listener failed'); }
    }
  }

  /** The code can't be used any more, and no phone is shown for it: it has to go off the screen. */
  function loseCode(): void {
    clearActiveInvitation();
    store.endCode();
    emitPairingFailed([], true);
  }

  function enqueueChannelOp(work: () => Promise<void>): Promise<void> {
    const next = channelOps.then(work, work);
    channelOps = next.catch(() => {
      log('[phone] relay channel operation failed');
    });
    return next;
  }

  function clearTimers(): void {
    if (retryTimer !== null) {
      cancelTimer(retryTimer);
      retryTimer = null;
    }
    if (pingTimer !== null) {
      cancelTimer(pingTimer);
      pingTimer = null;
    }
    if (pongTimer !== null) {
      cancelTimer(pongTimer);
      pongTimer = null;
    }
    clearUpgradeTimer();
  }

  function clearUpgradeTimer(): void {
    if (upgradeTimer === null) return;
    cancelTimer(upgradeTimer);
    upgradeTimer = null;
  }

  /** What `call` gives within the deadline, or else `late`. A call given up goes on for nothing, so it must only answer, and change nothing. */
  async function withinDeadline<T>(call: (signal: AbortSignal) => Promise<T>, late: T): Promise<T> {
    const abort = new AbortController();
    let timer: unknown;
    const deadline = new Promise<T>((resolve) => {
      timer = scheduleTimer(() => {
        resolve(late);
        abort.abort();
      }, RELAY_DEADLINE_MS);
    });
    try {
      return await Promise.race([call(abort.signal), deadline]);
    } finally {
      cancelTimer(timer);
    }
  }

  function clearActiveInvitation(): void {
    if (activeInvitation) {
      zeroBytes(activeInvitation.secret);
      activeInvitation = null;
    }
  }

  function readDesktopKeys(config: PhoneRelayConfig): NoiseKeyPair | null {
    const publicKey = decodeBase64UrlExact(config.desktopPublicKey, 32);
    const secretKey = decodeBase64UrlExact(config.desktopSecretKey, 32);
    if (!publicKey || !secretKey) return null;
    return { publicKey, secretKey };
  }

  /** Hands it to the socket. */
  function transmit(frame: OuterFrame): boolean {
    paced++;
    paceTimer ??= scheduleTimer(nextPace, PACE_MS);
    try {
      if (!socket || socket.readyState !== WS_OPEN) return false;
      socket.send(frame.bytes);
      handed.push(frame);
      trimHanded();
      return true;
    } catch {
      log('[phone] relay frame could not be sent');
      return false;
    }
  }

  function nextPace(): void {
    paceTimer = null;
    paced = 0;
    while (paced < PACE_FRAMES) {
      const frame = waiting.shift();
      if (!frame) return;
      if (transmit(frame)) continue;
      // Without this one the rest are useless.
      const ch = channels.get(frame.channelId);
      if (ch?.connection === frame.connection) {
        closePhoneChannel(ch, true, true);
      } else {
        dropWaiting((w) => w.channelId === frame.channelId && w.connection === frame.connection);
        if (frame.channelId === PAIR_CHANNEL_ID && frame.connection === pairConnection) closePairState(true);
        else closeConnection(frame.channelId, frame.connection);
      }
    }
  }

  /** In order, and no faster than the relay allows. True: it was sent, or waits for its turn. */
  function sendOuterFrame(frame: RelayFrame): boolean {
    if (!socket || socket.readyState !== WS_OPEN) return false;
    let bytes: Uint8Array;
    try {
      bytes = encodeRelayFrame(frame);
    } catch {
      log('[phone] relay frame could not be sent');
      return false;
    }
    const outer: OuterFrame = { channelId: frame.channelId, connection: frame.connection, bytes };
    if (waiting.length === 0 && paced < PACE_FRAMES) return transmit(outer);
    waiting.push(outer);
    return true;
  }

  function dropWaiting(which: (frame: OuterFrame) => boolean): void {
    waiting = waiting.filter((frame) => !which(frame));
  }

  /** For when the socket ends. The next one starts with nothing. */
  function clearWaiting(): void {
    dropWaiting(() => true);
    handed = [];
    paced = 0;
    if (paceTimer !== null) {
      cancelTimer(paceTimer);
      paceTimer = null;
    }
  }

  /**
   * Sends all that waits at once, because the socket is about to be closed here: each phone's `bye` is in it. The
   * phones with the least go first, so that theirs arrive even if the relay finds the rest too much. True: some waited,
   * or the socket still has some.
   */
  function sendAllWaiting(): boolean {
    const all = waiting;
    waiting = [];
    const counts = new Map<string, number>();
    for (const { channelId } of all) counts.set(channelId, (counts.get(channelId) ?? 0) + 1);
    all.sort((a, b) => counts.get(a.channelId)! - counts.get(b.channelId)!);
    for (const frame of all) transmit(frame);
    trimHanded();
    return all.length > 0 || handed.length > 0;
  }

  const bytesIn = (frames: OuterFrame[]): number => frames.reduce((sum, frame) => sum + frame.bytes.byteLength, 0);

  /** The socket sends in order, so what it still has is the last that it was handed. */
  function trimHanded(): void {
    const buffered = socket?.bufferedAmount ?? 0;
    let has = 0;
    let from = handed.length;
    while (from > 0 && has < buffered) has += handed[--from].bytes.byteLength;
    if (from > 0) handed = handed.slice(from);
  }

  /** Until the last of `which`, as of now, has left the socket or was dropped, but for no longer than `FAREWELL_MS`. */
  async function untilSent(which: (frame: OuterFrame) => boolean): Promise<void> {
    const ws = socket;
    const last = [...handed, ...waiting].filter(which).at(-1);
    if (!last) return;
    for (let waited = 0; waited < FAREWELL_MS; waited += PACE_MS) {
      trimHanded();
      if (socket !== ws || ws?.readyState !== WS_OPEN || (!handed.includes(last) && !waiting.includes(last))) return;
      await new Promise<void>((resolve) => { scheduleTimer(resolve, PACE_MS); });
    }
  }

  /** What was not sent yet to this connection, here and in the socket. */
  function bytesFor(channelId: string, connection: number): number {
    trimHanded();
    return bytesIn([...handed, ...waiting].filter((frame) => frame.channelId === channelId && frame.connection === connection));
  }

  /** All parts of a message in one go. False: without one of them the rest are useless, so the caller has to close the connection. */
  function sendMessage(session: NoiseSession, channelId: string, connection: number, text: string): boolean {
    const message = textEncoder.encode(text);
    if (message.byteLength > PHONE_LIMITS.officeMessageBytes) {
      log('[phone] a message to a phone is too long');
      return false;
    }
    try {
      return splitMessage(message).every((part) => sendOuterFrame({ channelId, connection, kind: 'data', payload: session.encrypt(part) }));
    } catch {
      return false;
    }
  }

  function closeConnection(channelId: string, connection: number): void {
    sendOuterFrame({ channelId, connection, kind: 'close' });
  }

  /** `asked`: the person ended it, so nothing has failed. */
  function closePairState(sendCloseFrame: boolean, asked = false): void {
    if (pairHsTimer !== null) {
      cancelTimer(pairHsTimer);
      pairHsTimer = null;
    }
    pairAwaitsHandshake = false;
    if (keylessPair) {
      const { pairSession, connection } = keylessPair;
      keylessPair = null;
      if (!sendMessage(pairSession, PAIR_CHANNEL_ID, connection, JSON.stringify({ t: 'no', why: 'declined' }))) sendCloseFrame = true;
      pairSession.destroy();
      if (!asked) loseCode();
    }
    if (pendingPair) {
      const told = sendMessage(pendingPair.pairSession, PAIR_CHANNEL_ID, pendingPair.connection, JSON.stringify({ t: 'no', why: 'declined' }));
      if (!told) sendCloseFrame = true;
      pendingPair.pairSession.destroy();
      // Nobody is there to be let in any more, so nobody may be confirmed.
      store.decline(pendingPair.request);
      pendingPair = null;
      emitPairing();
    }
    if (sendCloseFrame && pairConnection !== null) {
      closeConnection(PAIR_CHANNEL_ID, pairConnection);
      // The relay doesn't report a close that was asked for here.
      pairConnection = null;
    }
  }

  /**
   * Closes this one connection, and never a newer one on the same channel. What waits for it is dropped, unless
   * `sendWaiting`: its last message is in there, and can't be read without the ones before it.
   */
  function closePhoneChannel(ch: PhoneChannelState, sendCloseFrame: boolean, notifyClosed = false, sendWaiting = false): void {
    if (ch.closed) return;
    ch.closed = true;
    if (!sendWaiting) dropWaiting((frame) => frame.channelId === ch.channelId && frame.connection === ch.connection);
    if (channels.get(ch.channelId) === ch) channels.delete(ch.channelId);
    if (ch.hsTimer !== null) {
      cancelTimer(ch.hsTimer);
      ch.hsTimer = null;
    }
    if (ch.wholeTimer !== null) {
      cancelTimer(ch.wholeTimer);
      ch.wholeTimer = null;
    }
    if (ch.session) {
      ch.session.destroy();
      ch.session = null;
    }
    const conn = ch.conn;
    ch.conn = null;
    if (notifyClosed && conn) {
      try { conn.closed(); } catch { /* ignore */ }
    }
    if (sendCloseFrame) closeConnection(ch.channelId, ch.connection);
  }

  function closeAllChannels(notifyClosed: boolean): void {
    closePairState(false, !notifyClosed);
    pairConnection = null;
    for (const ch of [...channels.values()]) {
      closePhoneChannel(ch, false, notifyClosed);
    }
  }

  function schedulePing(): void {
    if (pingTimer !== null) {
      cancelTimer(pingTimer);
      pingTimer = null;
    }
    if (!running || pingIntervalMs <= 0 || !socket || socket.readyState !== WS_OPEN) return;
    const mine = generation;
    pingTimer = scheduleTimer(() => {
      pingTimer = null;
      if (!running || mine !== generation || !socket || socket.readyState !== WS_OPEN) return;
      try {
        socket.send(RELAY_HEARTBEAT_PING);
      } catch {
        return;
      }
      if (pongTimer !== null) cancelTimer(pongTimer);
      pongTimer = scheduleTimer(() => {
        pongTimer = null;
        if (!running || mine !== generation) return;
        log('[phone] relay liveness timeout');
        forceCloseSocket();
      }, pongTimeoutMs);
      schedulePing();
    }, pingIntervalMs);
  }

  /** `sendFirst`: what the socket was handed still goes out. If the relay never answers the close, `ws` ends the socket after 30 s. */
  function forceCloseSocket(sendFirst = false): void {
    const ws = socket;
    socket = null;
    clearWaiting();
    if (!ws) return;
    try {
      if (ws.terminate && !sendFirst) ws.terminate();
      else ws.close(1000, 'reconnect');
    } catch { /* ignore */ }
  }

  type Minted =
    | { ok: true; ticket: string; expiresAt: number; renewalToken?: string }
    | { ok: false; error: RelayClientError; terminal: boolean; waitMs?: number };

  const mintTicket = (config: PhoneRelayConfig, role: 'desktop' | 'pair' | 'phone', channelId?: string): Promise<Minted> =>
    withinDeadline<Minted>((signal) => askForTicket(signal, config, role, channelId), { ok: false, error: 'unavailable', terminal: false });

  async function askForTicket(
    signal: AbortSignal,
    config: PhoneRelayConfig,
    role: 'desktop' | 'pair' | 'phone',
    channelId?: string
  ): Promise<Minted> {
    let res: Response;
    try {
      res = await fetchFn(`${config.relayOrigin}/v1/tickets`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.desktopToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          routeId: config.routeId,
          role,
          ...(channelId ? { channelId } : {})
        }),
        signal
      });
    } catch {
      return { ok: false, error: 'unavailable', terminal: false };
    }

    const waitMs = retryAfterMs(res.headers.get('Retry-After'));
    if (res.status === 429) return { ok: false, error: 'quota-exceeded', terminal: false, waitMs };
    if (res.status === 503) {
      let bodyErr: string | undefined;
      try { bodyErr = ((await res.json()) as { error?: string }).error; } catch { /* ignore */ }
      if (bodyErr === 'pairing_disabled') return { ok: false, error: 'pairing-disabled', terminal: false, waitMs };
      return { ok: false, error: 'unavailable', terminal: false, waitMs };
    }
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      return { ok: false, error: 'error', terminal: true };
    }
    if (!res.ok) {
      return { ok: false, error: 'unavailable', terminal: false };
    }

    try {
      const json = (await res.json()) as { ticket?: unknown; expiresAt?: unknown; renewalToken?: unknown };
      if (typeof json.ticket !== 'string' || typeof json.expiresAt !== 'number') {
        return { ok: false, error: 'unavailable', terminal: false };
      }
      return {
        ok: true,
        ticket: json.ticket,
        expiresAt: json.expiresAt,
        ...(typeof json.renewalToken === 'string' ? { renewalToken: json.renewalToken } : {})
      };
    } catch {
      return { ok: false, error: 'unavailable', terminal: false };
    }
  }

  async function postRevoke(config: PhoneRelayConfig, channelId: string): Promise<boolean> {
    const done = await withinDeadline(async (signal) => {
      try {
        const res = await fetchFn(
          `${config.relayOrigin}/v1/channels/${encodeURIComponent(channelId)}/revoke?route=${encodeURIComponent(config.routeId)}`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${config.desktopToken}` },
            signal
          }
        );
        return res.ok;
      } catch {
        return false;
      }
    }, false);
    if (done) store.revokeSent(config.routeId, channelId);
    return done;
  }

  /** Tells the relay which phones are gone. What fails stays in the store, and `tick` tries again. */
  function flushPendingRevokes(): void {
    if (flushQueued) return;
    flushQueued = true;
    void enqueueChannelOp(async () => {
      flushQueued = false;
      const config = store.state() === 'ready' ? store.keys().relay : undefined;
      if (!config?.pendingRevokes) return;
      revokedAt = now();
      await Promise.all(config.pendingRevokes.map(async (channelId) => {
        // The relay cuts the phone off at once, and its `bye` may still wait.
        await untilSent((frame) => frame.channelId === channelId);
        return postRevoke(config, channelId);
      }));
      // What failed, and what was added meanwhile.
      revokeRetryAt = store.state() === 'ready' && store.keys().relay?.pendingRevokes ? now() + REVOKE_RETRY_MS : null;
    });
  }

  /**
   * The relay says somebody connected on a channel nobody here has. It can say so as often as it likes, so only what the
   * store has room for is owed, and it's sent once a minute at most.
   */
  function revokeUnknown(channelId: string): void {
    if (!store.oweRevoke(channelId)) return;
    const next = revokedAt + REVOKE_RETRY_MS;
    if (now() < next) {
      revokeRetryAt ??= next;
      return;
    }
    flushPendingRevokes();
  }

  /** Stays an error until the relay takes this computer back, so that what the person reads doesn't come and go. */
  function refused(mine: number): void {
    emitStatus('error');
    retryTimer = scheduleTimer(() => {
      retryTimer = null;
      if (!running || mine !== generation) return;
      void connectOutbound(true);
    }, REFUSED_RETRY_MS);
  }

  /** `atLeastMs`: what the relay asked for. */
  function scheduleReconnect(mine: number, nextStatus?: RelayStatus, atLeastMs = 0): void {
    if (!running || mine !== generation || retryTimer !== null) return;
    const waitMs = Math.max(atLeastMs, computeJitteredBackoffMs(attempts++, random));
    emitStatus(nextStatus ?? (hasOpenedOnce ? 'reconnecting' : 'unavailable'));
    retryTimer = scheduleTimer(() => {
      retryTimer = null;
      if (!running || mine !== generation) return;
      void connectOutbound();
    }, waitMs);
  }

  function abortPairHandshake(hs: NoiseHandshake, connection: number): void {
    hs.destroy();
    loseCode();
    closeConnection(PAIR_CHANNEL_ID, connection);
  }

  /** Of the phone itself nothing is kept. */
  function noteOldPhone(channelId: string, theirs: ProtocolRange, ours: ProtocolRange): void {
    if (olderEnd(theirs, ours) === 'theirs' && oldPhones.size < OLD_PHONES_MAX) oldPhones.add(channelId);
  }

  /** Says what can be spoken here. The relay may have sent the opening itself, so little else comes of it: no invitation is used up. */
  function refuseVersion(channelId: string, connection: number, theirs: VersionStatement): void {
    const ours = ownVersions(RELAY_PROTOCOL_VERSION);
    noteOldPhone(channelId, theirs, ours);
    sendOuterFrame({ channelId, connection, kind: 'data', payload: writeOpening(ours) });
  }

  function abortPhoneHandshake(state: PhoneChannelState, hs: NoiseHandshake): void {
    hs.destroy();
    closePhoneChannel(state, true, false);
  }

  /** `quietly`: after a refusal, which stands until there is something better to say. */
  async function connectOutbound(quietly = false): Promise<void> {
    const mine = ++generation;
    clearTimers();
    closeAllChannels(true);
    forceCloseSocket();

    if (!running) return;
    const config = store.state() === 'ready' ? store.keys().relay : undefined;
    if (!config || !readDesktopKeys(config)) {
      emitStatus('error');
      return;
    }

    if (!quietly) emitStatus(hasOpenedOnce ? 'reconnecting' : 'connecting');

    const minted = await mintTicket(config, 'desktop');
    if (!running || mine !== generation) return;
    if (!minted.ok) {
      if (minted.terminal) {
        log('[phone] relay rejected desktop credentials');
        refused(mine);
        return;
      }
      scheduleReconnect(mine, minted.error === 'quota-exceeded' ? 'quota-exceeded' : 'unavailable', minted.waitMs);
      return;
    }

    const wsUrl = `${toWsOrigin(config.relayOrigin)}/v1/ws/desktop?route=${encodeURIComponent(config.routeId)}`;
    let ws: RelaySocketLike;
    try {
      ws = connectSocket(wsUrl, { Authorization: `Bearer ${minted.ticket}` });
    } catch {
      scheduleReconnect(mine);
      return;
    }
    socket = ws;
    let limited: { waitMs: number } | null = null;
    upgradeTimer = scheduleTimer(() => {
      upgradeTimer = null;
      if (!running || mine !== generation) return;
      log('[phone] relay did not take up the connection');
      // Its `close` follows, which tries again.
      forceCloseSocket();
    }, RELAY_DEADLINE_MS);

    ws.on('unexpected-response', (_req, res) => {
      if (res.statusCode === 429 || res.statusCode === 503) limited = { waitMs: retryAfterMs(res.headers['retry-after']) };
      // Its `close` follows, which tries again.
      if (ws.terminate) ws.terminate();
      else ws.close();
    });

    ws.on('open', () => {
      if (!running || mine !== generation || socket !== ws) return;
      clearUpgradeTimer();
      hasOpenedOnce = true;
      attempts = 0;
      emitStatus('connected');
      log('[phone] relay connected');
      schedulePing();
      flushPendingRevokes();
    });

    ws.on('message', (data, isBinary) => {
      if (!running || mine !== generation) return;
      if (!isBinary) {
        let text: string | null = null;
        if (typeof data === 'string') {
          text = data;
        } else {
          const rawBytes = toUint8Array(data);
          if (rawBytes) {
            try { text = textDecoder.decode(rawBytes); } catch { text = null; }
          }
        }
        if (text === RELAY_HEARTBEAT_PONG) {
          if (pongTimer !== null) {
            cancelTimer(pongTimer);
            pongTimer = null;
          }
          return;
        }
        log('[phone] relay sent unexpected text frame; reconnecting');
        forceCloseSocket();
        return;
      }
      const bytes = toUint8Array(data);
      if (!bytes || bytes.byteLength > PHONE_LIMITS.relayFrameBytes) {
        log('[phone] relay frame out of bounds; reconnecting');
        forceCloseSocket();
        return;
      }
      const frame = decodeRelayFrame(bytes);
      if (!frame || frame.channelId === DESKTOP_CHANNEL_ID) {
        log('[phone] malformed relay frame; reconnecting');
        forceCloseSocket();
        return;
      }
      handleIncomingFrame(config, frame);
    });

    ws.on('close', (code) => {
      if (mine !== generation) return;
      socket = null;
      clearWaiting();
      clearTimers();
      closeAllChannels(true);
      if (!running) return;
      if (code === 4004) {
        log('[phone] relay says the installation was reset');
        refused(mine);
        return;
      }
      log('[phone] relay disconnected');
      if (limited) scheduleReconnect(mine, 'quota-exceeded', limited.waitMs);
      else scheduleReconnect(mine);
    });

    ws.on('error', () => {
      if (mine !== generation) return;
      log('[phone] relay socket error');
    });
  }

  function handlePairFrame(config: PhoneRelayConfig, frame: RelayFrame): void {
    const { connection } = frame;
    if (frame.kind === 'open') {
      closePairState(false);
      pairConnection = connection;
      if (!activeInvitation || now() >= activeInvitation.until || store.waiting() !== null) {
        clearActiveInvitation();
        closeConnection(PAIR_CHANNEL_ID, connection);
        return;
      }
      pairAwaitsHandshake = true;
      const mine = generation;
      pairHsTimer = scheduleTimer(() => {
        pairHsTimer = null;
        if (mine !== generation) return;
        if (pairAwaitsHandshake) {
          pairAwaitsHandshake = false;
          closeConnection(PAIR_CHANNEL_ID, connection);
        }
      }, handshakeTimeoutMs);
      return;
    }

    if (pairConnection !== null && connection !== pairConnection) return;

    if (frame.kind === 'close' || frame.kind === 'error') {
      pairConnection = null;
      if (keylessPair) {
        keylessPair.pairSession.destroy();
        keylessPair = null;
        loseCode();
      }
      if (pendingPair) {
        const req = pendingPair.request;
        pendingPair.pairSession.destroy();
        pendingPair = null;
        store.decline(req);
        emitPairing();
      }
      if (pairHsTimer !== null) {
        cancelTimer(pairHsTimer);
        pairHsTimer = null;
      }
      pairAwaitsHandshake = false;
      return;
    }

    if (frame.kind !== 'data' || !frame.payload) return;
    if (keylessPair) {
      takePairKeys(keylessPair, frame.payload);
      return;
    }
    // Nothing comes after the keys: a second message ends the pairing too.
    if (!pairAwaitsHandshake || !activeInvitation || now() >= activeInvitation.until) {
      closePairState(false);
      closeConnection(PAIR_CHANNEL_ID, connection);
      return;
    }

    pairAwaitsHandshake = false;
    if (pairHsTimer !== null) {
      cancelTimer(pairHsTimer);
      pairHsTimer = null;
    }

    const opening = readOpening(frame.payload);
    if (opening && !canSpeak(opening.versions.use)) {
      refuseVersion(PAIR_CHANNEL_ID, connection, opening.versions);
      closePairState(true);
      return;
    }
    const desktopKeys = readDesktopKeys(config);
    if (!opening || !desktopKeys) {
      loseCode();
      closePairState(true);
      return;
    }
    let hs: NoiseHandshake;
    try {
      hs = createPairingHandshake({
        role: 'desktop',
        opening: writeOpening(opening.versions),
        routeId: config.routeId,
        localStatic: desktopKeys,
        pairingSecret: activeInvitation.secret
      });
    } catch {
      closePairState(true);
      return;
    }

    let helloBytes: Uint8Array;
    try {
      helloBytes = hs.readMessage(opening.handshake);
    } catch {
      return abortPairHandshake(hs, connection);
    }

    if (helloBytes.byteLength === 0 || helloBytes.byteLength > PHONE_LIMITS.fromPhoneBytes) {
      return abortPairHandshake(hs, connection);
    }

    let hello: unknown;
    try {
      hello = JSON.parse(textDecoder.decode(helloBytes));
    } catch {
      return abortPairHandshake(hs, connection);
    }

    if (
      !isRecord(hello) ||
      hello.type !== 'pair-hello' ||
      (hello.platform !== 'ios' && hello.platform !== 'android' && hello.platform !== 'other')
    ) {
      return abortPairHandshake(hs, connection);
    }

    let msg2: Uint8Array;
    let pairSession: NoiseSession;
    try {
      const versions = ownVersions(opening.versions.use);
      msg2 = writeOpening(versions, hs.writeMessage(repeatVersions(versions)));
      pairSession = hs.split();
    } catch {
      return abortPairHandshake(hs, connection);
    }

    // Pairing secret is single-use: wipe it immediately once handshake completes.
    clearActiveInvitation();

    if (!sendOuterFrame({ channelId: PAIR_CHANNEL_ID, connection, kind: 'data', payload: msg2 })) {
      pairSession.destroy();
      loseCode();
      return;
    }

    keylessPair = { connection, kind: hello.platform, pairSession, joiner: createJoiner(PHONE_LIMITS.fromPhoneBytes) };
    const mine = generation;
    pairHsTimer = scheduleTimer(() => {
      pairHsTimer = null;
      if (mine === generation && keylessPair?.pairSession === pairSession) closePairState(true);
    }, handshakeTimeoutMs);
  }

  /** The phone's keys, if this is them and it holds the identity key: signed over this very handshake. */
  function readPairKeys(pairSession: NoiseSession, message: Uint8Array): PhoneKeySet | null {
    const read = readKeysMessage(JSON.parse(textDecoder.decode(message)));
    if (!read) return null;
    const { t: _, sig, ...keys } = read;
    if (!signedBy(keys.identity, statement('pair', pairSession.handshakeHash, keysText(keys)), sig)) return null;
    // It signs nothing yet, but one that never can isn't pinned.
    return !keys.authorize || isP256(keys.authorize.key) ? keys : null;
  }

  function takePairKeys(pair: KeylessPair, payload: Uint8Array): void {
    const { pairSession, connection, kind } = pair;
    const phonePub = pairSession.remoteStaticPublicKey;
    let keys: PhoneKeySet | null = null;
    try {
      const message = pair.joiner.push(pairSession.decrypt(payload));
      // The timer runs on.
      if (!message) return;
      keys = readPairKeys(pairSession, message);
    } catch { /* refused below */ }
    const publicKeyB64u = phonePub && encodeBase64Url(phonePub);
    const cand = keys && publicKeyB64u
      ? store.beginCandidate({ publicKey: publicKeyB64u, kind, verificationCode: pairSession.verificationCode(), keys })
      : null;
    if (!cand || !publicKeyB64u) {
      log('[phone] a phone that asked to pair was refused');
      closePairState(true);
      return;
    }

    keylessPair = null;
    if (pairHsTimer !== null) {
      cancelTimer(pairHsTimer);
      pairHsTimer = null;
    }
    pendingPair = { request: cand.request, connection, publicKeyB64u, pairSession };
    emitPairing();
  }

  function handlePhoneOpen(config: PhoneRelayConfig, channelId: string, connection: number): void {
    const previous = channels.get(channelId);
    if (previous) closePhoneChannel(previous, false, true);

    if (store.state() !== 'ready') {
      closeConnection(channelId, connection);
      return;
    }
    const device = store.list().find((d) => d.channelId === channelId);
    if (!device) {
      closeConnection(channelId, connection);
      revokeUnknown(channelId);
      return;
    }
    deviceChannelMap.set(device.id, device.channelId);

    if (channels.size >= PHONE_LIMITS.phones) {
      closeConnection(channelId, connection);
      return;
    }
    if (!sessions.admit(channelId, device.id)) {
      closeConnection(channelId, connection);
      return;
    }

    const phoneKey = decodeBase64UrlExact(device.publicKey, 32);
    if (!phoneKey) {
      closeConnection(channelId, connection);
      return;
    }

    const state: PhoneChannelState = {
      channelId,
      connection,
      deviceId: device.id,
      awaitsHandshake: true,
      phoneKey,
      session: null,
      conn: null,
      hsTimer: null,
      joiner: createJoiner(PHONE_LIMITS.fromPhoneBytes),
      wholeTimer: null,
      revoked: false,
      closed: false
    };
    const mine = generation;
    state.hsTimer = scheduleTimer(() => {
      state.hsTimer = null;
      if (mine !== generation || state.closed || state.session) return;
      closePhoneChannel(state, true, true);
    }, handshakeTimeoutMs);
    channels.set(channelId, state);
  }

  function completePhoneHandshake(config: PhoneRelayConfig, state: PhoneChannelState, payload: Uint8Array): void {
    state.awaitsHandshake = false;
    if (state.hsTimer !== null) {
      cancelTimer(state.hsTimer);
      state.hsTimer = null;
    }

    const opening = readOpening(payload);
    if (opening && !canSpeak(opening.versions.use)) {
      refuseVersion(state.channelId, state.connection, opening.versions);
      closePhoneChannel(state, true, false);
      return;
    }
    const desktopKeys = readDesktopKeys(config);
    if (!opening || !desktopKeys) {
      closePhoneChannel(state, true, false);
      return;
    }
    let hs: NoiseHandshake;
    try {
      hs = createSessionHandshake({
        role: 'desktop',
        opening: writeOpening(opening.versions),
        routeId: config.routeId,
        channelId: state.channelId,
        localStatic: desktopKeys,
        remoteStaticPublicKey: state.phoneKey
      });
    } catch {
      closePhoneChannel(state, true, false);
      return;
    }

    let helloBytes: Uint8Array;
    try {
      helloBytes = hs.readMessage(opening.handshake);
    } catch {
      return abortPhoneHandshake(state, hs);
    }

    if (helloBytes.byteLength > PHONE_LIMITS.fromPhoneBytes) {
      return abortPhoneHandshake(state, hs);
    }

    if (helloBytes.byteLength > 0) {
      let hello: unknown;
      try {
        hello = JSON.parse(textDecoder.decode(helloBytes));
      } catch {
        return abortPhoneHandshake(state, hs);
      }
      if (!isRecord(hello)) {
        return abortPhoneHandshake(state, hs);
      }
      if (hello.innerProtocol !== undefined) {
        // Versions that don't fit go on: the phone learns which end is too old from the encrypted `hello`.
        // `sessions` refuses it when it signs in, before it gets anything of the office.
        const { innerProtocol: max, minInnerProtocol: min = max } = hello;
        if (!isVersion(max) || !isVersion(min) || min > max) return abortPhoneHandshake(state, hs);
        noteOldPhone(state.channelId, { min, max }, SUPPORTED_PHONE_PROTOCOL);
      }
    }

    let msg2: Uint8Array;
    let session: NoiseSession;
    try {
      const versions = ownVersions(opening.versions.use);
      msg2 = writeOpening(versions, hs.writeMessage(repeatVersions(versions)));
      session = hs.split();
    } catch {
      return abortPhoneHandshake(state, hs);
    }

    if (state.revoked || state.closed) {
      session.destroy();
      closePhoneChannel(state, true, false);
      return;
    }

    state.session = session;
    if (!sendOuterFrame({ channelId: state.channelId, connection: state.connection, kind: 'data', payload: msg2 })) {
      closePhoneChannel(state, true, false);
      return;
    }

    const link: Link = {
      send(text) {
        if (state.closed || !state.session || !socket || socket.readyState !== WS_OPEN) return;
        if (
          bytesFor(state.channelId, state.connection) + textEncoder.encode(text).byteLength > CHANNEL_LIMIT
          || socket.bufferedAmount + bytesIn(waiting) > BUFFER_LIMIT
        ) {
          log('[phone] dropped a phone that was not reading');
          closePhoneChannel(state, true, true);
          return;
        }
        if (!sendMessage(state.session, state.channelId, state.connection, text)) closePhoneChannel(state, true, true);
      },
      end() {
        closePhoneChannel(state, true, false, true);
      },
      drop() {
        closePhoneChannel(state, true, false);
      },
      buffered() {
        return bytesFor(state.channelId, state.connection);
      }
    };

    state.conn = sessions.connect(state.channelId, link, {
      handshakeHash: session.handshakeHash,
      expectedDeviceId: state.deviceId
    });
  }

  /** What the phone sent is no good, or isn't whole in time. */
  function breakPhoneChannel(state: PhoneChannelState): void {
    const { conn } = state;
    closePhoneChannel(state, true, false);
    conn?.broke();
  }

  function handlePhoneData(config: PhoneRelayConfig, state: PhoneChannelState, payload: Uint8Array): void {
    if (state.revoked || state.closed) {
      closePhoneChannel(state, true, true);
      return;
    }
    if (state.awaitsHandshake) {
      completePhoneHandshake(config, state, payload);
      return;
    }
    if (!state.session || !state.conn) {
      closePhoneChannel(state, true, true);
      return;
    }

    let text: string;
    try {
      // The joiner keeps no more than `fromPhoneBytes`, and after one that's too long nothing more is decrypted.
      const message = state.joiner.push(state.session.decrypt(payload));
      if (!message) {
        // From the first part: the ones after it get no more time.
        state.wholeTimer ??= scheduleTimer(() => {
          state.wholeTimer = null;
          breakPhoneChannel(state);
        }, PHONE_LIMITS.wholeMessageMs);
        return;
      }
      if (state.wholeTimer !== null) {
        cancelTimer(state.wholeTimer);
        state.wholeTimer = null;
      }
      text = textDecoder.decode(message);
    } catch {
      log('[phone] relay channel frame was refused');
      breakPhoneChannel(state);
      return;
    }

    state.conn.receive(text);
  }

  function handleIncomingFrame(config: PhoneRelayConfig, frame: RelayFrame): void {
    if (frame.kind !== 'data') {
      // Nobody is there any more to get what waits: that connection is gone, or a newer one took its place.
      dropWaiting((w) => w.channelId === frame.channelId && (w.connection === frame.connection) !== (frame.kind === 'open'));
    }
    if (frame.channelId === PAIR_CHANNEL_ID) {
      handlePairFrame(config, frame);
      return;
    }

    if (frame.kind === 'open') {
      handlePhoneOpen(config, frame.channelId, frame.connection);
      return;
    }
    const ch = channels.get(frame.channelId);
    if (frame.kind === 'close' || frame.kind === 'error') {
      if (ch?.connection === frame.connection) closePhoneChannel(ch, false, true);
      return;
    }
    if (frame.kind === 'data' && frame.payload) {
      if (!ch) {
        closeConnection(frame.channelId, frame.connection);
        return;
      }
      if (ch.connection !== frame.connection) return;
      handlePhoneData(config, ch, frame.payload);
    }
  }

  function handleDeviceChange(e: DeviceChange): void {
    if (e.what === 'removed') {
      const channelId = deviceChannelMap.get(e.id);
      deviceChannelMap.delete(e.id);
      if (!channelId) return;

      const ch = channels.get(channelId);
      if (ch) {
        ch.revoked = true;
        // Let synchronous sessions.attach() send `bye: removed` if registered after us,
        // then guarantee local teardown even if sessions.attach() was not used.
        queueMicrotask(() => {
          closePhoneChannel(ch, true, true);
        });
      }
      // The store already holds what the relay has to be told.
      flushPendingRevokes();
      return;
    }

    if (e.what === 'added') {
      const device = store.get(e.id);
      if (!device) return;
      deviceChannelMap.set(device.id, device.channelId);

      if (!pendingPair || !samePublicKey(device.publicKey, pendingPair.publicKeyB64u)) return;
      const confirmed = pendingPair;
      pendingPair = null;
      emitPairing();

      const pairing: UnfinishedPairing = { deviceId: device.id, replaced: e.replaced ?? [], pairSession: confirmed.pairSession };
      unfinished.add(pairing);
      const mine = generation;
      const config = store.keys().relay;
      // The relay counts phones it wasn't told are gone, and would refuse this one for them.
      if (config?.pendingRevokes) flushPendingRevokes();
      void enqueueChannelOp(async () => {
        if (!unfinished.has(pairing)) return;
        const minted = config ? await mintTicket(config, 'phone', device.channelId) : null;
        // Stopped meanwhile: it has failed already.
        if (!unfinished.has(pairing)) return;
        const here = mine === generation && pairConnection === confirmed.connection;
        const send = (message: object): boolean =>
          sendMessage(confirmed.pairSession, PAIR_CHANNEL_ID, confirmed.connection, JSON.stringify(message));
        if (here && minted?.ok && minted.renewalToken && send({
          type: 'paired',
          channelId: device.channelId,
          phoneTicket: minted.ticket,
          expiresAt: minted.expiresAt,
          renewalToken: minted.renewalToken,
          deviceId: device.id,
          deviceName: device.name
        })) {
          unfinished.delete(pairing);
          confirmed.pairSession.destroy();
          return;
        }
        if (here) {
          send({ t: 'no', why: 'declined' });
          closeConnection(PAIR_CHANNEL_ID, confirmed.connection);
        }
        failPairing(pairing);
      });
    }
  }

  /** The phone never got what it needs to come back, so it isn't kept. */
  function failPairing(pairing: UnfinishedPairing): void {
    unfinished.delete(pairing);
    pairing.pairSession.destroy();
    log('[phone] pairing failed');
    if (store.get(pairing.deviceId)) store.remove(pairing.deviceId);
    emitPairingFailed(pairing.replaced, false);
  }

  function ensureStoreAttached(): void {
    if (detachStore) return;
    if (store.state() === 'ready') {
      for (const d of store.list()) {
        deviceChannelMap.set(d.id, d.channelId);
      }
    }
    detachStore = store.onChange((e) => {
      try {
        handleDeviceChange(e);
      } catch {
        log('[phone] relay device change handling failed');
      }
    });
  }

  async function revokeChannel(channelId: string): Promise<boolean> {
    const ch = channels.get(channelId);
    if (ch) ch.revoked = true;
    store.oweRevoke(channelId);
    const config = store.state() === 'ready' ? store.keys().relay : undefined;
    if (!config) return false;
    let ok = false;
    await enqueueChannelOp(async () => {
      ok = await postRevoke(config, channelId);
      if (!ok) revokeRetryAt = now() + REVOKE_RETRY_MS;
    });
    return ok;
  }

  return {
    async register({ relayOrigin }) {
      const sealedState = store.state();
      if (sealedState === 'no-sealing') return { ok: false, error: 'no-sealing' };
      if (sealedState !== 'ready') return { ok: false, error: 'not-saved' };

      let normalizedRelay: string;
      try {
        normalizedRelay = new URL(relayOrigin).origin;
      } catch {
        return { ok: false, error: 'error' };
      }

      await readyNoise();
      const desktopKeys = generateStaticKeyPair();

      type Answer = { routeId: string; desktopToken: string } | { error: RelayClientError };
      const answer = await withinDeadline<Answer>(async (signal) => {
        try {
          const res = await fetchFn(`${normalizedRelay}/v1/register`, { method: 'POST', signal });
          // Every limit says the same to the person, whatever its code: registration_*, pairing_disabled, or a newer one.
          if (res.status === 429 || res.status === 503) return { error: 'try-later' };
          if (!res.ok) return { error: 'unavailable' };
          const { routeId, desktopToken } = (await res.json()) as { routeId?: unknown; desktopToken?: unknown };
          if (typeof routeId === 'string' && typeof desktopToken === 'string') return { routeId, desktopToken };
        } catch { /* no answer, or none that can be read */ }
        return { error: 'unavailable' };
      }, { error: 'unavailable' });
      if ('error' in answer) return { ok: false, error: answer.error };

      const config: PhoneRelayConfig = {
        version: 3,
        routeId: answer.routeId,
        desktopPublicKey: encodeBase64Url(desktopKeys.publicKey),
        desktopSecretKey: encodeBase64Url(desktopKeys.secretKey),
        desktopToken: answer.desktopToken,
        relayOrigin: normalizedRelay
      };
      store.setKeys({ ...store.keys(), relay: config });
      if (store.keys().relay?.routeId !== config.routeId) {
        return { ok: false, error: 'not-saved' };
      }
      return { ok: true, config };
    },

    async start() {
      if (running) return;
      if (store.state() !== 'ready' || !store.keys().relay) {
        emitStatus('error');
        return;
      }
      running = true;
      ensureStoreAttached();
      await readyNoise();
      if (!running) return;
      await connectOutbound();
    },

    async stop(why) {
      running = false;
      generation++;
      clearTimers();
      clearActiveInvitation();
      if (why) sessions.end(why);
      closeAllChannels(false);
      const ws = socket;
      // At the pace, or the relay could cut all phones off first. One that misses this keeps a pairing that is no good,
      // where one that misses another `bye` only connects again.
      const farewell = why === 'removed' && ws !== null;
      if (!farewell) forceCloseSocket(sendAllWaiting());
      detachStore?.();
      detachStore = null;
      for (const pairing of [...unfinished]) {
        deviceChannelMap.delete(pairing.deviceId);
        failPairing(pairing);
      }
      emitStatus('off');
      if (!farewell) return;
      await untilSent(() => true);
      // Stopped for another reason or started again meanwhile.
      if (socket !== ws) return;
      sendAllWaiting();
      forceCloseSocket(true);
    },

    tick() {
      if (revokeRetryAt !== null && currentStatus === 'connected' && now() >= revokeRetryAt) {
        revokeRetryAt = null;
        flushPendingRevokes();
      }
      if (activeInvitation && now() >= activeInvitation.until) {
        clearActiveInvitation();
      }
      if (pendingPair && store.waiting()?.request !== pendingPair.request) {
        closePairState(true);
      }
    },

    reconnectNow() {
      if (!running) return;
      attempts = 0;
      void connectOutbound();
    },

    async createInvitation(lang) {
      if (store.state() !== 'ready') return { ok: false, error: 'no-sealing' };
      const config = store.keys().relay;
      if (!config) return { ok: false, error: 'not-registered' };

      const minted = await mintTicket(config, 'pair');
      if (!minted.ok) return { ok: false, error: minted.error };

      closePairState(true, true);
      clearActiveInvitation();
      const inv = store.newInvitation(minted.ticket, lang);
      activeInvitation = { secret: new Uint8Array(inv.secret), until: inv.until };
      zeroBytes(inv.secret);
      emitPairing();
      return { ok: true, url: inv.url, until: inv.until };
    },

    cancelInvitation(asked = true) {
      clearActiveInvitation();
      store.endCode();
      closePairState(true, asked);
      emitPairing();
    },

    revokeChannel,

    status: () => currentStatus,

    oldPhoneTried: () => oldPhones.size > 0,

    phoneIsNew(channelId) { oldPhones.delete(channelId); },

    onStatus(cb) {
      statusListeners.add(cb);
      return () => { statusListeners.delete(cb); };
    },

    onPairing(cb) {
      pairingListeners.add(cb);
      return () => { pairingListeners.delete(cb); };
    },

    onPairingFailed(cb) {
      pairingFailedListeners.add(cb);
      return () => { pairingFailedListeners.delete(cb); };
    }
  };
}
