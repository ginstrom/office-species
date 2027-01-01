import { DurableObject } from 'cloudflare:workers';
import { PHONE_LIMITS } from '../../src/shared/phone/limits';
import {
  PAIR_CHANNEL_ID,
  RELAY_FRAME_HEADER_BYTES,
  RELAY_HEARTBEAT_PING,
  RELAY_HEARTBEAT_PONG,
  RELAY_SUBPROTOCOL,
  decodeRelayFrame,
  encodeRelayFrame
} from '../../src/shared/phone/relayProtocol';
import {
  ADMISSION,
  DESKTOP_TOKEN_TTL_MS,
  NO_COUNTS,
  type Refusal,
  type RouteCounts,
  channelFrameRefusal,
  extendedExpiry,
  frameRefusal,
  nextExpiryCheck,
  readLimits,
  socketRefusal,
  takeChange,
  takeChannelFrames,
  takeFrames,
  takeHandshake,
  takeReset
} from './admission';
import type { RelayEnv } from './env';
import { emitMetric } from './metrics';
import {
  CHANNEL_ID_RE,
  DESKTOP_CHANNEL_ID,
  ROUTE_ID_RE,
  SHA256_HEX_RE,
  type TicketRole,
  constantTimeEqual,
  isValidChannelForRole,
  randomBase64Url,
  sha256Hex,
  signTicket
} from './tickets';
import { reportSample, sampleRows, sampled } from './usage';

export const PHONE_MAX_FRAMES_PER_SEC = 30;
export const DESKTOP_MAX_FRAMES_PER_SEC = 240;
/**
 * Closes phones and pairing when the desktop's socket goes. Phones take a code they don't know for a desktop
 * they can't reach, and try again after a wait: 4001, 4003 and 4004 mean something else to them.
 */
const DESKTOP_GONE_CODE = 4005;
/** So many incoming messages come to the requests that one sampled report stands for. */
const MESSAGES_PER_SAMPLE = ADMISSION.sampleEvery * ADMISSION.messagesPerRequest;

interface SocketAttachment {
  role: TicketRole;
  channelId: string;
  /** Rises with every socket the installation accepts; tells a channel's sockets apart. */
  connection: number;
  issuedAt: number;
  /** Closed by the relay, or its end already handled. Kept here so that a wake still knows. */
  ended?: true;
}

interface InstallationRow {
  route_id: string;
  desktop_token_hash: string;
  expires_at: number;
  epoch: number;
}

interface ChannelRow {
  channel_id: string;
  renewal_token_hash: string | null;
  revoked: number;
}

const textEncoder = new TextEncoder();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function refusalResponse(refusal: Refusal): Response {
  const response = jsonResponse({ error: refusal.error }, refusal.status);
  response.headers.set('Retry-After', String(refusal.retryAfterSec));
  return response;
}

function readAttachment(ws: WebSocket): SocketAttachment | null {
  const att = ws.deserializeAttachment() as SocketAttachment | null;
  if (!att || typeof att.channelId !== 'string' || typeof att.role !== 'string') return null;
  if (!Number.isSafeInteger(att.connection) || !isValidChannelForRole(att.role, att.channelId)) return null;
  return att;
}

function toUint8Array(message: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (message instanceof ArrayBuffer) {
    return new Uint8Array(message);
  }
  return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
}

export class InstallationDO extends DurableObject<RelayEnv> {
  private socketsByChannel = new Map<string, WebSocket>();
  private lastConnection = 0;
  /** Whether this route was ever registered. Asking about one that wasn't must store nothing. */
  private registered = false;
  /** Sockets whose dropped frames were logged once already. */
  private dropLogged = new WeakSet<WebSocket>();
  /**
   * Frames until the next 500 are written down. Sleeping loses it, so each wake starts at a random point:
   * on average every frame then counts for one, however short the wakes.
   */
  private framesToCount = 1 + Math.floor(Math.random() * ADMISSION.framesPerCount);
  /** The same for each phone and for pairing, 100 at a time. */
  private channelFramesToCount = new Map<string, number>();
  private rateWindows = new Map<WebSocket, { sec: number; count: number }>();

  constructor(ctx: DurableObjectState, env: RelayEnv) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(RELAY_HEARTBEAT_PING, RELAY_HEARTBEAT_PONG)
    );
    this.ctx.blockConcurrencyWhile(async () => {
      this.registered = this.hasSchema();
      // Tables added since the route was registered.
      if (this.registered) this.initSchema();
      this.rebuildChannelMap();
    });
  }

  private hasSchema(): boolean {
    return this.ctx.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'installation'")
      .toArray().length > 0;
  }

  private initSchema(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS installation (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        route_id TEXT NOT NULL,
        desktop_token_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        epoch INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS channels (
        channel_id TEXT PRIMARY KEY,
        renewal_token_hash TEXT,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        revoked_at INTEGER
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS counts (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        json TEXT NOT NULL
      );
    `);
  }

  /**
   * Rebuilds the in-memory channel-to-WebSocket map from hibernated sockets: the newest per channel. Not one
   * the relay has closed: until its client closes back it is still listed, and still delivers frames.
   */
  rebuildChannelMap(): number {
    this.socketsByChannel.clear();
    const newestFirst = this.ctx.getWebSockets()
      .map((ws) => ({ ws, att: readAttachment(ws) }))
      .filter((s): s is { ws: WebSocket; att: SocketAttachment } => s.att !== null)
      .sort((a, b) => b.att.connection - a.att.connection);
    for (const { ws, att } of newestFirst) {
      this.lastConnection = Math.max(this.lastConnection, att.connection);
      if (ws.readyState !== WebSocket.OPEN || att.ended) continue;
      if (this.socketsByChannel.has(att.channelId)) {
        this.closeSocketSafely(ws, 4001, 'superseded');
      } else {
        this.socketsByChannel.set(att.channelId, ws);
      }
    }
    return this.socketsByChannel.size;
  }

  /** Returns active channel IDs currently tracked from hibernated/live sockets (for diagnostics/tests). */
  getActiveChannels(): string[] {
    return Array.from(this.socketsByChannel.keys());
  }

  private getInstallation(): InstallationRow | null {
    if (!this.registered) return null;
    const rows = this.ctx.storage.sql
      .exec('SELECT route_id, desktop_token_hash, expires_at, epoch FROM installation WHERE id = 1')
      .toArray() as unknown as InstallationRow[];
    return rows.length > 0 ? rows[0] : null;
  }

  /** Runs a statement that writes, and returns how many rows it wrote. */
  private write(query: string, ...bindings: SqlStorageValue[]): number {
    const { rowsWritten } = this.ctx.storage.sql.exec(query, ...bindings);
    sampleRows(this.env, this.ctx, rowsWritten);
    return rowsWritten;
  }

  private readCounts(): RouteCounts {
    const row = this.ctx.storage.sql.exec<{ json: string }>('SELECT json FROM counts WHERE id = 1').toArray()[0];
    return row ? { ...NO_COUNTS, ...(JSON.parse(row.json) as Partial<RouteCounts>) } : NO_COUNTS;
  }

  /** One row, whatever changed. Stored, so that sleeping doesn't reset the caps. */
  private writeCounts(counts: RouteCounts): void {
    this.write(
      'INSERT INTO counts (id, json) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json',
      JSON.stringify(counts)
    );
  }

  /** Counts a change to what this route stores, or says why there can't be one. */
  private refuseChange(): Refusal | null {
    const taken = takeChange(this.readCounts(), Date.now());
    if (!taken.ok) return taken.refusal;
    this.writeCounts(taken.counts);
    return null;
  }

  /** Looks only once the hash is made: a reset may come in while it waits, and voids the token. */
  private async verifyDesktopToken(routeId: string, token: string): Promise<InstallationRow | null> {
    const tokenHash = await sha256Hex(token);
    const inst = this.getInstallation();
    if (!inst || inst.route_id !== routeId) return null;
    if (inst.expires_at <= Date.now()) return null;
    if (!constantTimeEqual(tokenHash, inst.desktop_token_hash)) return null;
    return inst;
  }

  /** Only if the row is still as it was read: a second request, or a reset, may have come in between. */
  private extendToken(inst: InstallationRow, now: number): void {
    const expiresAt = extendedExpiry(inst.expires_at, now);
    if (expiresAt === null) return;
    this.write(
      'UPDATE installation SET expires_at = ?, updated_at = ? WHERE id = 1 AND expires_at = ?',
      expiresAt,
      now,
      inst.expires_at
    );
  }

  async fetch(request: Request): Promise<Response> {
    if (sampled(ADMISSION.sampleEvery)) reportSample(this.env, this.ctx, 'object');
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/internal/init') {
      return this.handleInit(request);
    }
    if (request.method === 'POST' && url.pathname === '/internal/tickets') {
      return this.handleMintTicket(request);
    }
    if (request.method === 'POST' && url.pathname === '/internal/revoke') {
      return this.handleRevoke(request);
    }
    if (request.method === 'POST' && url.pathname === '/internal/reset') {
      return this.handleReset(request);
    }
    if (request.method === 'GET' && url.pathname === '/internal/ws') {
      return this.handleWebSocketUpgrade(request);
    }
    return jsonResponse({ error: 'not_found' }, 404);
  }

  /** Setting an alarm counts as a row written. Renewals leave it alone: it looks at the expiry when it fires. */
  private async checkExpiryAt(time: number): Promise<void> {
    sampleRows(this.env, this.ctx, 1);
    await this.ctx.storage.setAlarm(time);
  }

  /** Deletes a registration nobody uses any more. Nothing may wait between the look and the deletion. */
  async alarm(): Promise<void> {
    const inst = this.getInstallation();
    if (!inst) return;
    const socketOpen = this.ctx.getWebSockets().some((ws) => ws.readyState === WebSocket.OPEN);
    const next = nextExpiryCheck(inst.expires_at, Date.now(), socketOpen);
    if (next !== null) return this.checkExpiryAt(next);
    await this.ctx.storage.deleteAll();
    this.registered = false;
    emitMetric('installation_expired', { outcome: 'ok' });
  }

  private async handleInit(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      routeId?: string;
      desktopTokenHash?: string;
      expiresAt?: number;
    };
    if (
      !body.routeId ||
      !ROUTE_ID_RE.test(body.routeId) ||
      !body.desktopTokenHash ||
      !SHA256_HEX_RE.test(body.desktopTokenHash) ||
      typeof body.expiresAt !== 'number' ||
      !Number.isSafeInteger(body.expiresAt)
    ) {
      return jsonResponse({ error: 'invalid_init' }, 400);
    }
    if (this.getInstallation()) {
      return jsonResponse({ error: 'already_initialized' }, 409);
    }
    const now = Date.now();
    this.initSchema();
    this.registered = true;
    this.write(
      `INSERT INTO installation (id, route_id, desktop_token_hash, expires_at, created_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?)`,
      body.routeId,
      body.desktopTokenHash,
      body.expiresAt,
      now,
      now
    );
    await this.checkExpiryAt(nextExpiryCheck(body.expiresAt, now, false) ?? now);
    return jsonResponse({ ok: true }, 201);
  }

  private async handleMintTicket(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      routeId?: string;
      role?: TicketRole;
      channelId?: string;
      token?: string;
      renewalTokenHash?: string;
      killSwitch?: boolean;
    };
    const { routeId, role, token } = body;
    if (!routeId || !ROUTE_ID_RE.test(routeId) || !token) {
      return jsonResponse({ error: 'invalid_request' }, 400);
    }
    if (role !== 'desktop' && role !== 'pair' && role !== 'phone') {
      return jsonResponse({ error: 'invalid_role' }, 400);
    }
    const tokenHash = await sha256Hex(token);
    const inst = this.getInstallation();
    if (!inst || inst.route_id !== routeId) {
      emitMetric('ticket_mint', { role, outcome: 'rejected', reason: 'unknown_route' });
      return jsonResponse({ error: 'unauthorized' }, 401);
    }

    const now = Date.now();
    const isDesktop = inst.expires_at > now && constantTimeEqual(tokenHash, inst.desktop_token_hash);

    if (isDesktop) {
      if (role === 'desktop') {
        this.extendToken(inst, now);
        const signed = await signTicket(this.env.TICKET_SIGNING_KEY, {
          routeId,
          role: 'desktop',
          channelId: DESKTOP_CHANNEL_ID,
          epoch: inst.epoch
        });
        emitMetric('ticket_mint', { role: 'desktop', outcome: 'ok' });
        return jsonResponse({ ...signed, role: 'desktop', channelId: DESKTOP_CHANNEL_ID });
      }
      if (role === 'pair') {
        if (body.killSwitch) {
          emitMetric('kill_switch_blocked', { role: 'pair', outcome: 'rejected', reason: 'kill_switch' });
          return jsonResponse({ error: 'pairing_disabled' }, 503);
        }
        const capped = channelFrameRefusal(this.readCounts(), readLimits(this.env), 'pair', PAIR_CHANNEL_ID, now);
        if (capped) {
          emitMetric('ticket_mint', { role: 'pair', outcome: 'rejected', reason: capped.error });
          return refusalResponse(capped);
        }
        const signed = await signTicket(this.env.TICKET_SIGNING_KEY, {
          routeId,
          role: 'pair',
          channelId: PAIR_CHANNEL_ID,
          epoch: inst.epoch
        });
        emitMetric('ticket_mint', { role: 'pair', outcome: 'ok' });
        return jsonResponse({ ...signed, role: 'pair', channelId: PAIR_CHANNEL_ID });
      }

      // role === 'phone' minted by desktop
      const channelId = body.channelId ?? randomBase64Url(12);
      if (!isValidChannelForRole('phone', channelId)) {
        return jsonResponse({ error: 'invalid_channel' }, 400);
      }
      if (body.renewalTokenHash !== undefined && !SHA256_HEX_RE.test(body.renewalTokenHash)) {
        return jsonResponse({ error: 'invalid_renewal_hash' }, 400);
      }

      // Made first: from the look at the channels to the write nothing may wait, or two requests pass one cap.
      const newRenewalToken = body.renewalTokenHash ? undefined : randomBase64Url(32);
      const newHash = body.renewalTokenHash ?? (await sha256Hex(newRenewalToken!));
      // A reset meanwhile voided the token: it must not add a phone to what the reset left.
      if (this.getInstallation()?.epoch !== inst.epoch) {
        emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'unauthorized' });
        return jsonResponse({ error: 'unauthorized' }, 401);
      }

      const existingRows = this.ctx.storage.sql
        .exec('SELECT channel_id, renewal_token_hash, revoked FROM channels WHERE channel_id = ?', channelId)
        .toArray() as unknown as ChannelRow[];

      let issuedRenewalToken: string | undefined;
      if (existingRows.length > 0) {
        const existing = existingRows[0];
        if (existing.revoked !== 0) {
          emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'channel_revoked' });
          return jsonResponse({ error: 'channel_revoked' }, 403);
        }
        const capped = channelFrameRefusal(this.readCounts(), readLimits(this.env), 'phone', channelId, now);
        if (capped) {
          emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: capped.error });
          return refusalResponse(capped);
        }
        if (body.renewalTokenHash && body.renewalTokenHash !== existing.renewal_token_hash) {
          const refusal = this.refuseChange();
          if (refusal) {
            emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: refusal.error });
            return refusalResponse(refusal);
          }
          this.write(
            'UPDATE channels SET renewal_token_hash = ? WHERE channel_id = ?',
            body.renewalTokenHash,
            channelId
          );
        }
      } else {
        const countRows = this.ctx.storage.sql
          .exec('SELECT COUNT(*) AS cnt FROM channels WHERE revoked = 0')
          .toArray() as unknown as Array<{ cnt: number }>;
        if ((countRows[0]?.cnt ?? 0) >= PHONE_LIMITS.phones) {
          emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'channel_limit_reached' });
          return jsonResponse({ error: 'channel_limit_reached' }, 409);
        }
        const refusal = this.refuseChange();
        if (refusal) {
          emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: refusal.error });
          return refusalResponse(refusal);
        }
        issuedRenewalToken = newRenewalToken;
        this.write(
          'INSERT INTO channels (channel_id, renewal_token_hash, revoked, created_at) VALUES (?, ?, 0, ?)',
          channelId,
          newHash,
          now
        );
      }

      const signed = await signTicket(this.env.TICKET_SIGNING_KEY, {
        routeId,
        role: 'phone',
        channelId,
        epoch: inst.epoch
      });
      emitMetric('ticket_mint', { role: 'phone', outcome: 'ok' });
      return jsonResponse({
        ...signed,
        role: 'phone',
        channelId,
        ...(issuedRenewalToken ? { renewalToken: issuedRenewalToken } : {})
      });
    }

    // Renewal flow authenticated by phone's channel renewal token. Until that is checked, every refusal looks
    // the same: it must not tell which routes and channels exist. Only the metrics know the reason.
    if (role !== 'phone') {
      emitMetric('ticket_mint', { role, outcome: 'rejected', reason: 'unauthorized' });
      return jsonResponse({ error: 'unauthorized' }, 401);
    }
    const channelId = body.channelId;
    if (!channelId || !isValidChannelForRole('phone', channelId)) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'invalid_channel' });
      return jsonResponse({ error: 'unauthorized' }, 401);
    }
    const rows = this.ctx.storage.sql
      .exec('SELECT channel_id, renewal_token_hash, revoked FROM channels WHERE channel_id = ?', channelId)
      .toArray() as unknown as ChannelRow[];
    if (rows.length === 0) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'unknown_channel' });
      return jsonResponse({ error: 'unauthorized' }, 401);
    }
    const ch = rows[0];
    if (ch.revoked !== 0) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'channel_revoked' });
      return jsonResponse({ error: 'unauthorized' }, 401);
    }
    if (!ch.renewal_token_hash || !constantTimeEqual(tokenHash, ch.renewal_token_hash)) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: 'invalid_renewal_token' });
      return jsonResponse({ error: 'unauthorized' }, 401);
    }

    // A phone can't read why a handshake was refused, but it can read this.
    const counts = this.readCounts();
    const limits = readLimits(this.env);
    const refusal = frameRefusal(counts, limits, now) ?? channelFrameRefusal(counts, limits, 'phone', channelId, now);
    if (refusal) {
      emitMetric('ticket_mint', { role: 'phone', outcome: 'rejected', reason: refusal.error });
      return refusalResponse(refusal);
    }

    const signed = await signTicket(this.env.TICKET_SIGNING_KEY, {
      routeId,
      role: 'phone',
      channelId,
      epoch: inst.epoch
    });
    emitMetric('ticket_mint', { role: 'phone', outcome: 'ok' });
    return jsonResponse({ ...signed, role: 'phone', channelId });
  }

  private async handleRevoke(request: Request): Promise<Response> {
    const body = (await request.json()) as { routeId?: string; channelId?: string; token?: string };
    if (!body.routeId || !body.channelId || !body.token) {
      return jsonResponse({ error: 'invalid_request' }, 400);
    }
    const inst = await this.verifyDesktopToken(body.routeId, body.token);
    if (!inst) {
      return jsonResponse({ error: 'unauthorized' }, 401);
    }
    if (!CHANNEL_ID_RE.test(body.channelId) || body.channelId === DESKTOP_CHANNEL_ID) {
      return jsonResponse({ error: 'invalid_channel' }, 400);
    }

    // A channel the relay doesn't know has no way in either, so there is nothing to store about it.
    if (body.channelId !== PAIR_CHANNEL_ID) {
      const revoked = this.write(
        'UPDATE channels SET revoked = 1, renewal_token_hash = NULL, revoked_at = ? WHERE channel_id = ? AND revoked = 0',
        Date.now(),
        body.channelId
      );
      if (revoked > 0) {
        this.write(
          `DELETE FROM channels WHERE channel_id IN (
             SELECT channel_id FROM channels WHERE revoked = 1 ORDER BY revoked_at DESC LIMIT -1 OFFSET ?)`,
          ADMISSION.revokedChannelsKept
        );
      }
    }

    const current = this.socketsByChannel.get(body.channelId);
    let closedCount = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att && att.channelId === body.channelId) {
        this.closeSocketSafely(ws, 4003, 'channel revoked');
        this.rateWindows.delete(ws);
        closedCount++;
      }
    }
    this.socketsByChannel.delete(body.channelId);
    if (current) {
      this.notifyDesktopLifecycle(current, 'close');
    }

    emitMetric('channel_revoked', { outcome: 'ok', closedCount });
    return jsonResponse({ ok: true, channelId: body.channelId, closedCount });
  }

  private async handleReset(request: Request): Promise<Response> {
    const body = (await request.json()) as { routeId?: string; token?: string };
    if (!body.routeId || !body.token) {
      return jsonResponse({ error: 'invalid_request' }, 400);
    }
    // Made first: from the look at the old token to the last write nothing may wait.
    const newDesktopToken = randomBase64Url(32);
    const newHash = await sha256Hex(newDesktopToken);
    const inst = await this.verifyDesktopToken(body.routeId, body.token);
    if (!inst) {
      return jsonResponse({ error: 'unauthorized' }, 401);
    }
    const taken = takeReset(this.readCounts(), readLimits(this.env), Date.now());
    if (!taken.ok) return refusalResponse(taken.refusal);
    this.writeCounts(taken.counts);

    let closedCount = 0;
    for (const ws of this.ctx.getWebSockets()) {
      this.closeSocketSafely(ws, 4004, 'installation reset');
      closedCount++;
    }
    this.socketsByChannel.clear();
    this.rateWindows.clear();
    this.write('DELETE FROM channels');

    const now = Date.now();
    const expiresAt = now + DESKTOP_TOKEN_TTL_MS;
    this.write(
      'UPDATE installation SET desktop_token_hash = ?, expires_at = ?, epoch = epoch + 1, updated_at = ? WHERE id = 1',
      newHash,
      expiresAt,
      now
    );

    emitMetric('installation_reset', { outcome: 'ok', closedCount });
    return jsonResponse({
      ok: true,
      routeId: body.routeId,
      desktopToken: newDesktopToken,
      expiresAt
    });
  }

  private handleWebSocketUpgrade(request: Request): Response {
    const routeId = request.headers.get('X-Relay-Route-Id');
    const role = request.headers.get('X-Relay-Role') as TicketRole | null;
    const channelId = request.headers.get('X-Relay-Channel-Id');
    const echoSubprotocol = request.headers.get('X-Relay-Echo-Subprotocol') === '1';

    if (
      !routeId ||
      !ROUTE_ID_RE.test(routeId) ||
      (role !== 'desktop' && role !== 'pair' && role !== 'phone') ||
      !channelId ||
      !isValidChannelForRole(role, channelId)
    ) {
      return jsonResponse({ error: 'invalid_upgrade_claims' }, 400);
    }

    const inst = this.getInstallation();
    if (!inst || inst.route_id !== routeId) {
      emitMetric('ws_connect_rejected', { role, outcome: 'rejected', reason: 'unknown_route', status: 404 });
      return jsonResponse({ error: 'unknown_route' }, 404);
    }
    if (request.headers.get('X-Relay-Epoch') !== String(inst.epoch)) {
      emitMetric('ws_connect_rejected', { role, outcome: 'rejected', reason: 'ticket_invalidated', status: 401 });
      return jsonResponse({ error: 'ticket_invalidated' }, 401);
    }

    if (role === 'pair' && this.env.PAIRING_KILL_SWITCH === 'true') {
      emitMetric('kill_switch_blocked', { role: 'pair', outcome: 'rejected', reason: 'kill_switch', status: 503 });
      return jsonResponse({ error: 'pairing_disabled' }, 503);
    }

    if (role === 'phone') {
      const rows = this.ctx.storage.sql
        .exec('SELECT channel_id, revoked FROM channels WHERE channel_id = ?', channelId)
        .toArray() as unknown as Array<{ channel_id: string; revoked: number }>;
      if (rows.length === 0 || rows[0].revoked !== 0) {
        emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'channel_revoked', status: 403 });
        return jsonResponse({ error: 'channel_revoked' }, 403);
      }
      if (!this.socketsByChannel.has(channelId)) {
        let activePhones = 0;
        for (const ch of this.socketsByChannel.keys()) {
          if (ch !== DESKTOP_CHANNEL_ID && ch !== PAIR_CHANNEL_ID) activePhones++;
        }
        if (activePhones >= PHONE_LIMITS.phones) {
          emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'channel_limit_reached', status: 409 });
          return jsonResponse({ error: 'channel_limit_reached' }, 409);
        }
      }
    }

    const refusal = this.refuseConnection(role, channelId);
    if (refusal) {
      emitMetric('ws_connect_rejected', { role, outcome: 'rejected', reason: refusal.error, status: refusal.status });
      return refusalResponse(refusal);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const previous = this.socketsByChannel.get(channelId);
    if (previous) {
      this.closeSocketSafely(previous, 4001, 'superseded');
      this.rateWindows.delete(previous);
      this.socketsByChannel.delete(channelId);
    }

    // The clock keeps numbers rising after a wake with no sockets left to read the last one from.
    this.lastConnection = Math.max(Date.now(), this.lastConnection + 1);
    const attachment: SocketAttachment = {
      role,
      channelId,
      connection: this.lastConnection,
      issuedAt: Date.now()
    };
    this.ctx.acceptWebSocket(server, [role, `ch:${channelId}`]);
    server.serializeAttachment(attachment);
    this.socketsByChannel.set(channelId, server);

    emitMetric('ws_connect_accepted', { role, outcome: 'ok', status: 101 });

    if (role === 'pair' || role === 'phone') {
      this.notifyDesktopLifecycle(server, 'open');
    } else {
      for (const [chId, sock] of this.socketsByChannel.entries()) {
        if (chId !== DESKTOP_CHANNEL_ID && sock !== server) {
          this.notifyDesktopLifecycle(sock, 'open');
        }
      }
    }

    const headers = new Headers();
    if (echoSubprotocol) {
      headers.set('Sec-WebSocket-Protocol', RELAY_SUBPROTOCOL);
    }
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  /** Holds each channel to its own sockets and handshakes, so that none can use up another's. */
  private refuseConnection(role: TicketRole, channelId: string): Refusal | null {
    const counts = this.readCounts();
    const now = Date.now();
    const limits = readLimits(this.env);
    const open = this.ctx.getWebSockets(`ch:${channelId}`).filter((ws) => !readAttachment(ws)?.ended).length;
    const refusal =
      frameRefusal(counts, limits, now) ??
      channelFrameRefusal(counts, limits, role, channelId, now) ??
      socketRefusal(role, open);
    if (refusal) return refusal;
    const taken = takeHandshake(counts, role, channelId, now);
    if (!taken.ok) return taken.refusal;
    this.writeCounts(taken.counts);
    return null;
  }

  /** Counts a frame. False when it used up the route's day, and with it closed every socket. */
  private countFrame(): boolean {
    this.framesToCount -= 1;
    if (this.framesToCount > 0) return true;
    this.framesToCount = ADMISSION.framesPerCount;
    const now = Date.now();
    const counts = takeFrames(this.readCounts(), ADMISSION.framesPerCount, now);
    this.writeCounts(counts);
    if (!frameRefusal(counts, readLimits(this.env), now)) return true;
    const closedCount = this.socketsByChannel.size;
    for (const ws of this.socketsByChannel.values()) this.closeSocketSafely(ws, 4029, 'daily frame limit');
    this.socketsByChannel.clear();
    this.rateWindows.clear();
    emitMetric('route_frame_limit', { outcome: 'rejected', closedCount });
    return false;
  }

  /** Counts a frame from or to a phone or pairing. False when it used up that channel's day, and closed it alone, if it's open. */
  private countChannelFrame(ws: WebSocket | undefined, role: 'pair' | 'phone', channelId: string): boolean {
    const step = ADMISSION.channelFramesPerCount;
    const left = (this.channelFramesToCount.get(channelId) ?? 1 + Math.floor(Math.random() * step)) - 1;
    this.channelFramesToCount.set(channelId, left > 0 ? left : step);
    if (left > 0) return true;
    const now = Date.now();
    const counts = takeChannelFrames(this.readCounts(), role, channelId, step, now);
    this.writeCounts(counts);
    if (!channelFrameRefusal(counts, readLimits(this.env), role, channelId, now)) return true;
    emitMetric('channel_frame_limit', { role, outcome: 'rejected' });
    if (ws) this.dropSocket(ws, channelId, role, 4029, 'daily frame limit');
    return false;
  }

  /** A frame for a connection that is gone has counted for the route, so it counts for its channel too, if that was here today. */
  private countUndelivered(ws: WebSocket | undefined, channelId: string): void {
    if (!this.channelFramesToCount.has(channelId) && !this.readCounts().channels.some((c) => c.channelId === channelId)) return;
    this.countChannelFrame(ws, channelId === PAIR_CHANNEL_ID ? 'pair' : 'phone', channelId);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (sampled(MESSAGES_PER_SAMPLE)) {
      reportSample(this.env, this.ctx, 'object');
      emitMetric('frames_sampled', { frames: MESSAGES_PER_SAMPLE });
    }
    const att = readAttachment(ws);
    if (!att) {
      this.closeSocketSafely(ws, 1008, 'missing attachment');
      return;
    }
    // Superseded, dropped or revoked, with frames still on their way.
    if (this.socketsByChannel.get(att.channelId) !== ws) return;
    if (!this.countFrame()) return;
    if (att.role !== 'desktop' && !this.countChannelFrame(ws, att.role, att.channelId)) return;

    if (typeof message === 'string') {
      this.dropSocket(ws, att.channelId, att.role, 1003, 'binary frames required');
      return;
    }

    const bytes = toUint8Array(message);
    if (bytes.byteLength === 0 || bytes.byteLength > PHONE_LIMITS.relayFrameBytes) {
      emitMetric('frame_oversized', { role: att.role, outcome: 'rejected', bytes: bytes.byteLength });
      this.dropSocket(ws, att.channelId, att.role, 1009, 'frame size out of bounds');
      return;
    }

    if (!this.consumeRateQuota(ws, att.role)) {
      this.dropSocket(ws, att.channelId, att.role, 1008, 'rate limit exceeded');
      return;
    }

    if (att.role === 'pair' || att.role === 'phone') {
      const channelBytes = textEncoder.encode(att.channelId);
      if (RELAY_FRAME_HEADER_BYTES + channelBytes.byteLength + bytes.byteLength > PHONE_LIMITS.relayFrameBytes) {
        emitMetric('frame_oversized', { role: att.role, outcome: 'rejected', bytes: bytes.byteLength });
        this.dropSocket(ws, att.channelId, att.role, 1009, 'frame size out of bounds');
        return;
      }

      const desktopWs = this.socketsByChannel.get(DESKTOP_CHANNEL_ID);
      if (!desktopWs) {
        this.logDrop(ws, att.role, 'desktop_absent');
        return;
      }
      const outer = encodeRelayFrame({
        channelId: att.channelId,
        connection: att.connection,
        kind: 'data',
        payload: bytes
      });
      this.safeSend(desktopWs, DESKTOP_CHANNEL_ID, 'desktop', outer);
      return;
    }

    // att.role === 'desktop'
    const frame = decodeRelayFrame(bytes);
    if (!frame || frame.channelId === DESKTOP_CHANNEL_ID) {
      this.dropSocket(ws, att.channelId, att.role, 1002, 'malformed relay frame');
      return;
    }

    const targetWs = this.socketsByChannel.get(frame.channelId);
    const targetAtt = targetWs ? readAttachment(targetWs) : null;
    if (!targetWs || !targetAtt || targetAtt.connection !== frame.connection) {
      this.logDrop(ws, 'desktop', targetAtt ? 'connection_replaced' : 'channel_absent');
      this.countUndelivered(targetWs, frame.channelId);
      return;
    }

    const targetRole = targetAtt.role;
    if (targetRole === 'desktop' || !this.countChannelFrame(targetWs, targetRole, frame.channelId)) return;

    if (frame.kind === 'data') {
      this.safeSend(targetWs, frame.channelId, targetRole, frame.payload ?? new Uint8Array(0));
      return;
    }
    if (frame.kind === 'close') {
      this.dropSocket(targetWs, frame.channelId, targetRole, 1000, 'closed by desktop', false);
      return;
    }
    if (frame.kind === 'error') {
      this.dropSocket(targetWs, frame.channelId, targetRole, 1008, 'channel error', false);
    }
  }

  async webSocketClose(ws: WebSocket, code: number, _reason: string, _wasClean: boolean): Promise<void> {
    this.handleSocketTeardown(ws, code);
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    this.handleSocketTeardown(ws, 1011);
  }

  private handleSocketTeardown(ws: WebSocket, code: number): void {
    this.rateWindows.delete(ws);
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att) return;
    const current = this.socketsByChannel.get(att.channelId);
    // A socket whose close woke the object is no longer open, so the rebuilt map doesn't have it.
    const closedAsleep = !current && !att.ended;
    this.markEnded(ws);
    if (current === ws || closedAsleep) {
      this.socketsByChannel.delete(att.channelId);
      emitMetric('ws_disconnect', { role: att.role, code });
      if (att.role === 'pair' || att.role === 'phone') {
        this.notifyDesktopLifecycle(ws, 'close');
      } else {
        this.closePhones();
      }
    }
  }

  /** The desktop is gone: its phones and pairing would wait for it in vain. */
  private closePhones(): void {
    for (const [channelId, ws] of this.socketsByChannel) {
      if (channelId === DESKTOP_CHANNEL_ID) continue;
      this.socketsByChannel.delete(channelId);
      this.rateWindows.delete(ws);
      this.closeSocketSafely(ws, DESKTOP_GONE_CODE, 'desktop gone');
    }
  }

  private consumeRateQuota(ws: WebSocket, role: TicketRole): boolean {
    const sec = Math.floor(Date.now() / 1000);
    const limit = role === 'desktop' ? DESKTOP_MAX_FRAMES_PER_SEC : PHONE_MAX_FRAMES_PER_SEC;
    const current = this.rateWindows.get(ws);
    if (!current || current.sec !== sec) {
      this.rateWindows.set(ws, { sec, count: 1 });
      return true;
    }
    current.count += 1;
    if (current.count > limit) {
      emitMetric('rate_limited', { role, outcome: 'rejected', frames: current.count });
      return false;
    }
    return true;
  }

  private logDrop(ws: WebSocket, role: TicketRole, reason: string): void {
    if (this.dropLogged.has(ws)) return;
    this.dropLogged.add(ws);
    emitMetric('frame_dropped', { role, reason });
  }

  private notifyDesktopLifecycle(ws: WebSocket, kind: 'open' | 'close'): void {
    const desktopWs = this.socketsByChannel.get(DESKTOP_CHANNEL_ID);
    const att = readAttachment(ws);
    if (!desktopWs || !att) return;
    const frame = encodeRelayFrame({ channelId: att.channelId, connection: att.connection, kind });
    this.safeSend(desktopWs, DESKTOP_CHANNEL_ID, 'desktop', frame);
  }

  private safeSend(
    target: WebSocket,
    targetChannelId: string,
    targetRole: TicketRole,
    data: Uint8Array
  ): boolean {
    // An extra, not relied on: a runtime need not have bufferedAmount, and in local workerd this does nothing
    // today. What limits memory is the caps on frame size, frames per second and sockets.
    const buffered = target.bufferedAmount ?? 0;
    if (buffered > PHONE_LIMITS.relayPendingBytes) {
      emitMetric('slow_consumer', { role: targetRole, outcome: 'rejected', bytes: buffered });
      this.dropSocket(target, targetChannelId, targetRole, 1008, 'slow consumer');
      return false;
    }
    try {
      target.send(data);
      return true;
    } catch {
      this.dropSocket(target, targetChannelId, targetRole, 1011, 'send failed');
      return false;
    }
  }

  private dropSocket(
    ws: WebSocket,
    channelId: string,
    role: TicketRole,
    code: number,
    reason: string,
    notifyDesktop = true
  ): void {
    this.rateWindows.delete(ws);
    const current = this.socketsByChannel.get(channelId) === ws;
    if (current) this.socketsByChannel.delete(channelId);
    this.closeSocketSafely(ws, code, reason);
    emitMetric('ws_disconnect', { role, code, reason });
    if (current && role === 'desktop') this.closePhones();
    if (notifyDesktop && (role === 'pair' || role === 'phone')) {
      this.notifyDesktopLifecycle(ws, 'close');
    }
  }

  private markEnded(ws: WebSocket): void {
    const att = readAttachment(ws);
    if (att && !att.ended) ws.serializeAttachment({ ...att, ended: true });
  }

  private closeSocketSafely(ws: WebSocket, code: number, reason: string): void {
    this.markEnded(ws);
    try {
      ws.close(code, reason);
    } catch {
      // ignore already-closed socket
    }
  }
}
