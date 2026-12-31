import { SELF, env, evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PHONE_LIMITS } from '../../src/shared/phone/limits';
import {
  PAIR_CHANNEL_ID,
  RELAY_HEARTBEAT_PING,
  RELAY_HEARTBEAT_PONG,
  RELAY_SUBPROTOCOL,
  decodeRelayFrame,
  encodeRelayFrame
} from '../../src/shared/phone/relayProtocol';
import type { RelayEnv } from '../src/env';
import { PHONE_MAX_FRAMES_PER_SEC } from '../src/installationDo';
import { sha256Hex, signTicket } from '../src/tickets';
import worker from '../src/worker';

const ALLOWED_ORIGIN = 'https://phone.example.test';

class WsClient {
  readonly ws: WebSocket;
  private queue: Array<string | ArrayBuffer> = [];
  private waiters: Array<{
    resolve: (msg: string | ArrayBuffer) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private closedInfo: { code: number; reason: string } | null = null;
  private closeWaiters: Array<{
    resolve: (info: { code: number; reason: string }) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener('message', (ev: MessageEvent) => {
      const data = ev.data as string | ArrayBuffer;
      const waiter = this.waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(data);
      } else {
        this.queue.push(data);
      }
    });
    this.ws.addEventListener('close', (ev: CloseEvent) => {
      const info = { code: ev.code, reason: ev.reason };
      this.closedInfo = info;
      while (this.waiters.length > 0) {
        const w = this.waiters.shift()!;
        clearTimeout(w.timer);
        w.reject(new Error(`WebSocket closed before message (${info.code} ${info.reason})`));
      }
      while (this.closeWaiters.length > 0) {
        const cw = this.closeWaiters.shift()!;
        clearTimeout(cw.timer);
        cw.resolve(info);
      }
    });
    this.ws.accept();
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    this.ws.send(data);
  }

  close(code = 1000, reason = ''): void {
    try {
      this.ws.close(code, reason);
    } catch {
      // ignore
    }
  }

  nextMessage(timeoutMs = 2000): Promise<string | ArrayBuffer> {
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.shift()!);
    }
    if (this.closedInfo) {
      return Promise.reject(
        new Error(`WebSocket already closed (${this.closedInfo.code} ${this.closedInfo.reason})`)
      );
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('Timed out waiting for WebSocket message'));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  waitForClose(timeoutMs = 2000): Promise<{ code: number; reason: string }> {
    if (this.closedInfo) return Promise.resolve(this.closedInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.closeWaiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.closeWaiters.splice(idx, 1);
        reject(new Error('Timed out waiting for WebSocket close'));
      }, timeoutMs);
      this.closeWaiters.push({ resolve, reject, timer });
    });
  }

  async expectNoMessage(waitMs = 60): Promise<void> {
    if (this.queue.length > 0) {
      throw new Error('Unexpected queued message received');
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.ws.removeEventListener('message', onMsg);
        resolve();
      }, waitMs);
      const onMsg = () => {
        clearTimeout(timer);
        this.ws.removeEventListener('message', onMsg);
        reject(new Error('Unexpected message received'));
      };
      this.ws.addEventListener('message', onMsg);
    });
  }
}

async function registerInstallation() {
  const res = await SELF.fetch('https://relay.example.test/v1/register', { method: 'POST' });
  expect(res.status).toBe(201);
  return (await res.json()) as { routeId: string; desktopToken: string; expiresAt: number };
}

async function mintTicket(
  routeId: string,
  token: string,
  role: 'desktop' | 'pair' | 'phone',
  channelId?: string,
  headers: Record<string, string> = {}
) {
  return SELF.fetch('https://relay.example.test/v1/tickets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...headers
    },
    body: JSON.stringify({ routeId, role, channelId })
  });
}

async function connectDesktopWs(routeId: string, ticket: string, customEnv?: RelayEnv): Promise<WsClient> {
  const req = new Request(`https://relay.example.test/v1/ws/desktop?route=${routeId}`, {
    headers: {
      Upgrade: 'websocket',
      Authorization: `Bearer ${ticket}`
    }
  });
  const res = customEnv ? await worker.fetch(req, customEnv) : await SELF.fetch(req);
  expect(res.status).toBe(101);
  expect(res.webSocket).toBeTruthy();
  return new WsClient(res.webSocket!);
}

async function connectPhoneWs(
  routeId: string,
  ticket: string,
  origin = ALLOWED_ORIGIN,
  customEnv?: RelayEnv
): Promise<{ res: Response; client: WsClient | null }> {
  const req = new Request(`https://relay.example.test/v1/ws/phone?route=${routeId}`, {
    headers: {
      Upgrade: 'websocket',
      Origin: origin,
      'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${ticket}`
    }
  });
  const res = customEnv ? await worker.fetch(req, customEnv) : await SELF.fetch(req);
  const client = res.webSocket ? new WsClient(res.webSocket) : null;
  return { res, client };
}

function toBytes(data: string | ArrayBuffer): Uint8Array {
  if (typeof data === 'string') throw new Error(`Expected binary frame, got string: ${data}`);
  return new Uint8Array(data);
}

describe('Office Species Relay', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await reset();
  });

  it('registers without an invite code, ignores one, and returns routeId, desktopToken, expiresAt', async () => {
    for (const headers of [{}, { 'X-Invite-Code': 'wrong-invite-code' }] as Array<Record<string, string>>) {
      const ok = await SELF.fetch('https://relay.example.test/v1/register', { method: 'POST', headers });
      expect(ok.status).toBe(201);
      const body = (await ok.json()) as { routeId: string; desktopToken: string; expiresAt: number };
      expect(body.routeId).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
      expect(body.desktopToken).toMatch(/^[A-Za-z0-9_-]{32,128}$/);
      expect(body.expiresAt).toBeGreaterThan(Date.now());
    }
  });

  it('rejects missing/wrong Origin, cookies, expired tickets, wrong role, and wrong routeId at Worker before reaching DO', async () => {
    const { routeId, desktopToken } = await registerInstallation();
    const other = await registerInstallation();

    const desktopTicketRes = await mintTicket(routeId, desktopToken, 'desktop');
    expect(desktopTicketRes.status).toBe(200);
    const desktopTicketJson = (await desktopTicketRes.json()) as { ticket: string };

    const pairTicketRes = await mintTicket(routeId, desktopToken, 'pair');
    expect(pairTicketRes.status).toBe(200);
    const pairTicketJson = (await pairTicketRes.json()) as { ticket: string };

    // Spy on env.INSTALLATION.get to prove Worker edge rejections never call the DO.
    const doGetSpy = vi.spyOn(env.INSTALLATION, 'get');

    // 1. Missing Origin on phone upgrade
    const noOrigin = await worker.fetch(
      new Request(`https://relay.example.test/v1/ws/phone?route=${routeId}`, {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${pairTicketJson.ticket}`
        }
      }),
      env
    );
    expect(noOrigin.status).toBe(403);

    // 2. Wrong Origin on phone upgrade
    const wrongOrigin = await worker.fetch(
      new Request(`https://relay.example.test/v1/ws/phone?route=${routeId}`, {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://evil.example.test',
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${pairTicketJson.ticket}`
        }
      }),
      env
    );
    expect(wrongOrigin.status).toBe(403);

    // 3. Cross-origin Cookie rejected
    const withCookie = await worker.fetch(
      new Request(`https://relay.example.test/v1/ws/phone?route=${routeId}`, {
        headers: {
          Upgrade: 'websocket',
          Origin: ALLOWED_ORIGIN,
          Cookie: 'session=abc',
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${pairTicketJson.ticket}`
        }
      }),
      env
    );
    expect(withCookie.status).toBe(403);

    // 4. Expired ticket rejected
    const expired = await signTicket(env.TICKET_SIGNING_KEY, {
      routeId,
      role: 'pair',
      channelId: PAIR_CHANNEL_ID,
      epoch: 1,
      nowMs: Date.now() - 120_000,
      ttlMs: 60_000
    });
    const expiredRes = await worker.fetch(
      new Request(`https://relay.example.test/v1/ws/phone?route=${routeId}`, {
        headers: {
          Upgrade: 'websocket',
          Origin: ALLOWED_ORIGIN,
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${expired.ticket}`
        }
      }),
      env
    );
    expect(expiredRes.status).toBe(401);

    // 5. Wrong role (desktop ticket used on phone upgrade; pair ticket used on desktop upgrade)
    const desktopOnPhone = await worker.fetch(
      new Request(`https://relay.example.test/v1/ws/phone?route=${routeId}`, {
        headers: {
          Upgrade: 'websocket',
          Origin: ALLOWED_ORIGIN,
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${desktopTicketJson.ticket}`
        }
      }),
      env
    );
    expect(desktopOnPhone.status).toBe(403);

    const pairOnDesktop = await worker.fetch(
      new Request(`https://relay.example.test/v1/ws/desktop?route=${routeId}`, {
        headers: {
          Upgrade: 'websocket',
          Authorization: `Bearer ${pairTicketJson.ticket}`
        }
      }),
      env
    );
    expect(pairOnDesktop.status).toBe(403);

    // 6. Wrong routeId (ticket minted for routeId used on other.routeId)
    const wrongRoutePhone = await worker.fetch(
      new Request(`https://relay.example.test/v1/ws/phone?route=${other.routeId}`, {
        headers: {
          Upgrade: 'websocket',
          Origin: ALLOWED_ORIGIN,
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${pairTicketJson.ticket}`
        }
      }),
      env
    );
    expect(wrongRoutePhone.status).toBe(403);

    const wrongRouteDesktop = await worker.fetch(
      new Request(`https://relay.example.test/v1/ws/desktop?route=${other.routeId}`, {
        headers: {
          Upgrade: 'websocket',
          Authorization: `Bearer ${desktopTicketJson.ticket}`
        }
      }),
      env
    );
    expect(wrongRouteDesktop.status).toBe(403);

    // None of the rejected requests reached the Durable Object.
    expect(doGetSpy).not.toHaveBeenCalled();

    // Verify strict CORS preflight and origin checks on /v1/tickets
    const badCors = await SELF.fetch('https://relay.example.test/v1/tickets', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.test' }
    });
    expect(badCors.status).toBe(403);

    const goodCors = await SELF.fetch('https://relay.example.test/v1/tickets', {
      method: 'OPTIONS',
      headers: { Origin: ALLOWED_ORIGIN }
    });
    expect(goodCors.status).toBe(204);
    expect(goodCors.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
    expect(goodCors.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });

  it('multiplexes desktop <-> pair & phones, isolates channels (never broadcasts between phones), and echoes subprotocol', async () => {
    const { routeId, desktopToken } = await registerInstallation();
    const desktopTicket = ((await (await mintTicket(routeId, desktopToken, 'desktop')).json()) as { ticket: string }).ticket;

    const phoneARes = await mintTicket(routeId, desktopToken, 'phone', 'phoneA');
    expect(phoneARes.status).toBe(200);
    const phoneAData = (await phoneARes.json()) as { ticket: string; renewalToken: string };

    const phoneBRes = await mintTicket(routeId, desktopToken, 'phone', 'phoneB');
    expect(phoneBRes.status).toBe(200);
    const phoneBData = (await phoneBRes.json()) as { ticket: string; renewalToken: string };

    const desktopWs = await connectDesktopWs(routeId, desktopTicket);
    const connA = await connectPhoneWs(routeId, phoneAData.ticket);
    expect(connA.res.status).toBe(101);
    expect(connA.res.headers.get('Sec-WebSocket-Protocol')).toBe(RELAY_SUBPROTOCOL);
    const phoneAWs = connA.client!;

    const openA = decodeRelayFrame(toBytes(await desktopWs.nextMessage()));
    expect(openA).toEqual({ channelId: 'phoneA', connection: expect.any(Number), kind: 'open' });

    const connB = await connectPhoneWs(routeId, phoneBData.ticket);
    expect(connB.res.status).toBe(101);
    const phoneBWs = connB.client!;
    const openB = decodeRelayFrame(toBytes(await desktopWs.nextMessage()));
    expect(openB).toEqual({ channelId: 'phoneB', connection: expect.any(Number), kind: 'open' });

    // Edge auto-response ping/pong keeps socket alive without waking/triggering DO message routing
    phoneAWs.send(RELAY_HEARTBEAT_PING);
    const pong = await phoneAWs.nextMessage();
    expect(pong).toBe(RELAY_HEARTBEAT_PONG);

    // Phone A -> Desktop only (never Phone B)
    const msgFromA = new Uint8Array([10, 20, 30, 40]);
    phoneAWs.send(msgFromA);
    const toDesktop = decodeRelayFrame(toBytes(await desktopWs.nextMessage()));
    expect(toDesktop?.channelId).toBe('phoneA');
    expect(toDesktop?.kind).toBe('data');
    expect(Array.from(toDesktop?.payload ?? [])).toEqual([10, 20, 30, 40]);
    await phoneBWs.expectNoMessage(60);

    // Desktop -> Phone B only (stripped of outer envelope; never Phone A)
    const replyToB = new Uint8Array([99, 88, 77]);
    desktopWs.send(encodeRelayFrame({ channelId: 'phoneB', connection: openB!.connection, kind: 'data', payload: replyToB }));
    const receivedByB = toBytes(await phoneBWs.nextMessage());
    expect(Array.from(receivedByB)).toEqual([99, 88, 77]);
    await phoneAWs.expectNoMessage(60);

    // Phone A disconnects -> desktop receives close frame; frames sent to absent Phone A drop cleanly
    phoneAWs.close(1000, 'bye');
    const closeFrame = decodeRelayFrame(toBytes(await desktopWs.nextMessage()));
    expect(closeFrame).toEqual({ channelId: 'phoneA', connection: openA!.connection, kind: 'close' });
    desktopWs.send(encodeRelayFrame({ channelId: 'phoneA', connection: openA!.connection, kind: 'data', payload: new Uint8Array([1, 2, 3]) }));
    await phoneBWs.expectNoMessage(50);

    // Phone A can renew its ticket using its renewalToken (with Origin header)
    const renewRes = await mintTicket(routeId, phoneAData.renewalToken, 'phone', 'phoneA', {
      Origin: ALLOWED_ORIGIN
    });
    expect(renewRes.status).toBe(200);
    expect(renewRes.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);

    desktopWs.close(1000);
    phoneBWs.close(1000);
  });

  it('enforces max 5 paired phones, channel revocation, and full installation reset', async () => {
    const { routeId, desktopToken } = await registerInstallation();
    const desktopTicket = ((await (await mintTicket(routeId, desktopToken, 'desktop')).json()) as { ticket: string }).ticket;

    const renewals: Array<{ channelId: string; ticket: string; renewalToken: string }> = [];
    for (let i = 1; i <= PHONE_LIMITS.phones; i++) {
      const res = await mintTicket(routeId, desktopToken, 'phone', `ch-${i}`);
      expect(res.status).toBe(200);
      const data = (await res.json()) as { ticket: string; renewalToken: string };
      renewals.push({ channelId: `ch-${i}`, ticket: data.ticket, renewalToken: data.renewalToken });
    }

    // 6th phone channel must be rejected.
    const sixth = await mintTicket(routeId, desktopToken, 'phone', 'ch-6');
    expect(sixth.status).toBe(409);

    const desktopWs = await connectDesktopWs(routeId, desktopTicket);
    const phone1 = (await connectPhoneWs(routeId, renewals[0].ticket)).client!;
    const phone2 = (await connectPhoneWs(routeId, renewals[1].ticket)).client!;
    await desktopWs.nextMessage(); // open ch-1
    await desktopWs.nextMessage(); // open ch-2

    // Revoke ch-1: immediately closes socket, rejects renewal, and rejects existing ticket
    const p1Close = phone1.waitForClose();
    const revokeRes = await SELF.fetch(`https://relay.example.test/v1/channels/ch-1/revoke?route=${routeId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${desktopToken}` }
    });
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()) as { closedCount: number }).toMatchObject({ closedCount: 1 });
    expect((await p1Close).code).toBe(4003);

    const renewRevoked = await mintTicket(routeId, renewals[0].renewalToken, 'phone', 'ch-1', {
      Origin: ALLOWED_ORIGIN
    });
    expect(renewRevoked.status).toBe(401);

    const reconnectRevoked = await connectPhoneWs(routeId, renewals[0].ticket);
    expect(reconnectRevoked.res.status).toBe(403);

    // Full reset: closes all sockets, clears grants, and rotates desktopToken
    const p2Close = phone2.waitForClose();
    const dClose = desktopWs.waitForClose();
    const resetRes = await SELF.fetch(`https://relay.example.test/v1/reset?route=${routeId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${desktopToken}` }
    });
    expect(resetRes.status).toBe(200);
    const resetData = (await resetRes.json()) as { routeId: string; desktopToken: string; expiresAt: number };
    expect(resetData.desktopToken).not.toBe(desktopToken);
    expect((await p2Close).code).toBe(4004);
    expect((await dClose).code).toBe(4004);

    // Old desktopToken and old phone renewalToken both fail after reset
    const oldDesktopMint = await mintTicket(routeId, desktopToken, 'desktop');
    expect(oldDesktopMint.status).toBe(401);
    const oldPhoneRenew = await mintTicket(routeId, renewals[1].renewalToken, 'phone', 'ch-2', {
      Origin: ALLOWED_ORIGIN
    });
    expect(oldPhoneRenew.status).toBe(401);

    // New desktopToken works
    const newDesktopMint = await mintTicket(routeId, resetData.desktopToken, 'desktop');
    expect(newDesktopMint.status).toBe(200);
  });

  it('answers a caller without a valid token the same, whatever exists', async () => {
    const { routeId, desktopToken } = await registerInstallation();
    const made: string[] = [];
    for (const channelId of ['live', 'revoked']) {
      const res = await mintTicket(routeId, desktopToken, 'phone', channelId);
      made.push(((await res.json()) as { renewalToken: string }).renewalToken);
    }
    const revoked = await SELF.fetch(`https://relay.example.test/v1/channels/revoked/revoke?route=${routeId}`, {
      method: 'POST', headers: { Authorization: `Bearer ${desktopToken}` }
    });
    expect(revoked.status).toBe(200);

    const wrong = 'x'.repeat(43);
    for (const headers of [{}, { Origin: ALLOWED_ORIGIN }] as Array<Record<string, string>>) {
      const refused = [
        await mintTicket(routeId, made[1], 'phone', 'revoked', headers),
        await mintTicket(routeId, made[0], 'phone', 'revoked', headers)
      ];
      for (const route of [routeId, 'unknownRoute12345']) {
        for (const role of ['desktop', 'pair'] as const) refused.push(await mintTicket(route, wrong, role, undefined, headers));
        for (const channelId of ['live', 'revoked', 'unknown', 'not valid', 'desktop', undefined]) {
          refused.push(await mintTicket(route, wrong, 'phone', channelId, headers));
        }
      }
      const answers = await Promise.all(refused.map(async (res) =>
        JSON.stringify([res.status, await res.text(), [...res.headers]])));
      expect(new Set(answers).size).toBe(1);
      expect(JSON.parse(answers[0]).slice(0, 2)).toEqual([401, '{"error":"unauthorized"}']);
    }
  });

  it('disconnects sockets exceeding frame size or send rate', async () => {
    const { routeId, desktopToken } = await registerInstallation();
    const desktopTicket = ((await (await mintTicket(routeId, desktopToken, 'desktop')).json()) as { ticket: string }).ticket;
    const phone1Data = (await (await mintTicket(routeId, desktopToken, 'phone', 'p1')).json()) as { ticket: string };
    const phone2Data = (await (await mintTicket(routeId, desktopToken, 'phone', 'p2')).json()) as { ticket: string };

    const desktopWs = await connectDesktopWs(routeId, desktopTicket);
    const p1 = (await connectPhoneWs(routeId, phone1Data.ticket)).client!;
    await desktopWs.nextMessage(); // open p1

    // 1. Oversized frame disconnects p1 with 1009
    const p1Closed = p1.waitForClose();
    p1.send(new Uint8Array(PHONE_LIMITS.relayFrameBytes + 1));
    expect((await p1Closed).code).toBe(1009);
    const closeNotify = decodeRelayFrame(toBytes(await desktopWs.nextMessage()));
    expect(closeNotify).toEqual({ channelId: 'p1', connection: expect.any(Number), kind: 'close' });

    // 2. Rate limit disconnects p2 cleanly (send 62 frames so even across a 1s wall-clock boundary > 30/s triggers)
    const p2 = (await connectPhoneWs(routeId, phone2Data.ticket)).client!;
    await desktopWs.nextMessage(); // open p2
    const p2Closed = p2.waitForClose();
    const rateBurstCount = 62;
    for (let i = 0; i < rateBurstCount; i++) {
      try {
        p2.send(new Uint8Array([1, 2, 3]));
      } catch {
        break;
      }
    }
    expect((await p2Closed).code).toBe(1008);
    let sawP2Close = false;
    for (let i = 0; i < rateBurstCount + 5; i++) {
      const f = decodeRelayFrame(toBytes(await desktopWs.nextMessage()));
      if (f?.channelId === 'p2' && f.kind === 'close') {
        sawP2Close = true;
        break;
      }
    }
    expect(sawP2Close).toBe(true);

    desktopWs.close(1000);
  });

  // The value is made up: the runtime these tests use doesn't report one. Nothing relies on this check.
  it('drops a socket as an extra, should a runtime report too much waiting for it', async () => {
    const { routeId, desktopToken } = await registerInstallation();
    const desktopTicket = ((await (await mintTicket(routeId, desktopToken, 'desktop')).json()) as { ticket: string }).ticket;
    const phoneData = (await (await mintTicket(routeId, desktopToken, 'phone', 'p1')).json()) as { ticket: string };
    const desktopWs = await connectDesktopWs(routeId, desktopTicket);
    const phone = (await connectPhoneWs(routeId, phoneData.ticket)).client!;
    const open = decodeRelayFrame(toBytes(await desktopWs.nextMessage()));
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    await runInDurableObject(stub, (_instance, state) => {
      Object.defineProperty(state.getWebSockets('ch:p1')[0], 'bufferedAmount', {
        configurable: true,
        get: () => PHONE_LIMITS.relayPendingBytes + 1
      });
    });
    const closed = phone.waitForClose();
    desktopWs.send(encodeRelayFrame({ channelId: 'p1', connection: open!.connection, kind: 'data', payload: new Uint8Array([7]) }));
    expect((await closed).code).toBe(1008);
    desktopWs.close(1000);
  });

  it('enforces PAIRING_KILL_SWITCH=true on pairing tickets/sockets while keeping existing paired channels working', async () => {
    const { routeId, desktopToken } = await registerInstallation();
    const desktopTicket = ((await (await mintTicket(routeId, desktopToken, 'desktop')).json()) as { ticket: string }).ticket;
    const preMintedPairTicket = ((await (await mintTicket(routeId, desktopToken, 'pair')).json()) as { ticket: string }).ticket;
    const phoneData = (await (await mintTicket(routeId, desktopToken, 'phone', 'existing1')).json()) as {
      ticket: string;
      renewalToken: string;
    };

    const killEnv: RelayEnv = { ...env, PAIRING_KILL_SWITCH: 'true' };

    // New pairing ticket blocked with 503
    const pairMintBlocked = await worker.fetch(
      new Request('https://relay.example.test/v1/tickets', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${desktopToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ routeId, role: 'pair' })
      }),
      killEnv
    );
    expect(pairMintBlocked.status).toBe(503);

    // Pre-minted pairing ticket upgrade blocked at Worker before reaching DO
    const doGetSpy = vi.spyOn(killEnv.INSTALLATION, 'get');
    const pairWsBlocked = await connectPhoneWs(routeId, preMintedPairTicket, ALLOWED_ORIGIN, killEnv);
    expect(pairWsBlocked.res.status).toBe(503);
    expect(doGetSpy).not.toHaveBeenCalled();

    // Existing paired phone renewal and WebSocket keep working
    const renewOk = await worker.fetch(
      new Request('https://relay.example.test/v1/tickets', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${phoneData.renewalToken}`,
          Origin: ALLOWED_ORIGIN,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ routeId, role: 'phone', channelId: 'existing1' })
      }),
      killEnv
    );
    expect(renewOk.status).toBe(200);
    const renewedPhoneTicket = ((await renewOk.json()) as { ticket: string }).ticket;

    const desktopWs = await connectDesktopWs(routeId, desktopTicket, killEnv);
    const phoneWs = (await connectPhoneWs(routeId, renewedPhoneTicket, ALLOWED_ORIGIN, killEnv)).client!;
    expect(decodeRelayFrame(toBytes(await desktopWs.nextMessage()))).toEqual({
      channelId: 'existing1',
      connection: expect.any(Number),
      kind: 'open'
    });

    phoneWs.send(new Uint8Array([42, 43]));
    const forwarded = decodeRelayFrame(toBytes(await desktopWs.nextMessage()));
    expect(forwarded?.channelId).toBe('existing1');
    expect(Array.from(forwarded?.payload ?? [])).toEqual([42, 43]);

    desktopWs.close(1000);
    phoneWs.close(1000);
  });

  it('rebuilds live channel map from hibernated WebSockets on DO wake', async () => {
    const { routeId, desktopToken } = await registerInstallation();
    const desktopTicket = ((await (await mintTicket(routeId, desktopToken, 'desktop')).json()) as { ticket: string }).ticket;
    const phoneAData = (await (await mintTicket(routeId, desktopToken, 'phone', 'hibA')).json()) as { ticket: string };
    const phoneBData = (await (await mintTicket(routeId, desktopToken, 'phone', 'hibB')).json()) as { ticket: string };

    const desktopWs = await connectDesktopWs(routeId, desktopTicket);
    const phoneA = (await connectPhoneWs(routeId, phoneAData.ticket)).client!;
    const phoneB = (await connectPhoneWs(routeId, phoneBData.ticket)).client!;
    const openHibA = decodeRelayFrame(toBytes(await desktopWs.nextMessage()))!;
    const openHibB = decodeRelayFrame(toBytes(await desktopWs.nextMessage()))!;

    // Simulate Durable Object eviction / hibernation while keeping WebSockets open.
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    await evictDurableObject(stub, { webSockets: 'hibernate' });

    // Wake DO by sending a frame on Phone B without reconnecting any socket.
    phoneB.send(new Uint8Array([11, 22, 33]));
    const fromB = decodeRelayFrame(toBytes(await desktopWs.nextMessage()));
    expect(fromB?.channelId).toBe('hibB');
    expect(fromB?.connection).toBe(openHibB.connection);
    expect(Array.from(fromB?.payload ?? [])).toEqual([11, 22, 33]);

    // Also verify desktop -> Phone A routes after wake, for its own connection number only.
    desktopWs.send(encodeRelayFrame({ channelId: 'hibA', connection: openHibA.connection - 1, kind: 'close' }));
    desktopWs.send(encodeRelayFrame({ channelId: 'hibA', connection: openHibA.connection, kind: 'data', payload: new Uint8Array([44, 55]) }));
    expect(Array.from(toBytes(await phoneA.nextMessage()))).toEqual([44, 55]);

    await runInDurableObject(stub, async (instance) => {
      expect(instance.getActiveChannels().sort()).toEqual(['desktop', 'hibA', 'hibB']);
    });

    desktopWs.close(1000);
    phoneA.close(1000);
    phoneB.close(1000);
  });

  /** A desktop and a phone channel whose first socket was replaced by a second. */
  async function replacedPhone(channelId: string) {
    const { routeId, desktopToken } = await registerInstallation();
    const ticket = async (role: 'desktop' | 'phone') =>
      ((await (await mintTicket(routeId, desktopToken, role, role === 'phone' ? channelId : undefined)).json()) as { ticket: string }).ticket;
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    const desktopWs = await connectDesktopWs(routeId, await ticket('desktop'));
    const oldPhone = (await connectPhoneWs(routeId, await ticket('phone'))).client!;
    const first = decodeRelayFrame(toBytes(await desktopWs.nextMessage()))!;
    const oldServer = await runInDurableObject(stub, async (_instance, state) => state.getWebSockets(`ch:${channelId}`)[0]);
    const oldClosed = oldPhone.waitForClose();
    const phone = (await connectPhoneWs(routeId, await ticket('phone'))).client!;
    const second = decodeRelayFrame(toBytes(await desktopWs.nextMessage()))!;
    expect((await oldClosed).code).toBe(4001);
    return { stub, desktopWs, oldServer, phone, first, second };
  }

  it('drops desktop data, close and error frames for a connection the phone has replaced', async () => {
    const { desktopWs, phone, first, second } = await replacedPhone('stale1');
    expect([first.kind, second.kind]).toEqual(['open', 'open']);
    expect(second.connection).toBeGreaterThan(first.connection);

    for (const connection of [first.connection, second.connection + 1]) {
      desktopWs.send(encodeRelayFrame({ channelId: 'stale1', connection, kind: 'data', payload: new Uint8Array([6, 6, 6]) }));
      desktopWs.send(encodeRelayFrame({ channelId: 'stale1', connection, kind: 'close' }));
      desktopWs.send(encodeRelayFrame({ channelId: 'stale1', connection, kind: 'error' }));
    }
    desktopWs.send(encodeRelayFrame({ channelId: 'stale1', connection: second.connection, kind: 'data', payload: new Uint8Array([1]) }));
    expect(Array.from(toBytes(await phone.nextMessage()))).toEqual([1]);

    phone.send(new Uint8Array([2]));
    expect(decodeRelayFrame(toBytes(await desktopWs.nextMessage()))).toEqual({
      channelId: 'stale1', connection: second.connection, kind: 'data', payload: new Uint8Array([2])
    });
    const closed = phone.waitForClose();
    desktopWs.send(encodeRelayFrame({ channelId: 'stale1', connection: second.connection, kind: 'close' }));
    expect((await closed).code).toBe(1000);
    desktopWs.close(1000);
  });

  it('ignores a superseded socket: its frames are not forwarded and its faults close nothing', async () => {
    const { stub, desktopWs, oldServer, phone, second } = await replacedPhone('stale2');
    await runInDurableObject(stub, async (instance) => {
      await instance.webSocketMessage(oldServer, new Uint8Array([6, 6, 6]).buffer);
      await instance.webSocketMessage(oldServer, 'not-a-ping-text-frame');
      await instance.webSocketClose(oldServer, 1006, '', false);
    });
    await desktopWs.expectNoMessage(60);

    phone.send(new Uint8Array([3]));
    expect(decodeRelayFrame(toBytes(await desktopWs.nextMessage()))?.connection).toBe(second.connection);
    desktopWs.close(1000);
    phone.close(1000);
  });

  it('keeps the newest connection of a channel on wake, and numbers the next one above it', async () => {
    const { routeId, desktopToken } = await registerInstallation();
    const ticketFor = async (role: 'desktop' | 'phone', channelId?: string) =>
      ((await (await mintTicket(routeId, desktopToken, role, channelId)).json()) as { ticket: string }).ticket;
    const desktopWs = await connectDesktopWs(routeId, await ticketFor('desktop'));
    const phone = (await connectPhoneWs(routeId, await ticketFor('phone', 'wake1'))).client!;
    const other = (await connectPhoneWs(routeId, await ticketFor('phone', 'wake2'))).client!;
    await desktopWs.nextMessage(); // open wake1
    await desktopWs.nextMessage(); // open wake2

    // Two sockets left on one channel, the newer listed first. Its number is ahead of the clock.
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    const ahead = Date.now() + 3_600_000;
    await runInDurableObject(stub, async (_instance, state) => {
      const phones = state.getWebSockets('phone');
      expect(phones.length).toBe(2);
      phones.forEach((ws, i) => {
        const att = ws.deserializeAttachment() as Record<string, unknown>;
        ws.serializeAttachment({ ...att, channelId: 'wake1', connection: ahead - i });
      });
    });
    const superseded = Promise.race([phone.waitForClose(), other.waitForClose()]);
    await evictDurableObject(stub, { webSockets: 'hibernate' });
    await runInDurableObject(stub, async (instance) => {
      expect(instance.getActiveChannels().sort()).toEqual(['desktop', 'wake1']);
    });
    expect((await superseded).code).toBe(4001);
    for (const ws of [phone, other]) {
      try { ws.send(new Uint8Array([5])); } catch { /* the superseded one */ }
    }
    expect(decodeRelayFrame(toBytes(await desktopWs.nextMessage()))?.connection).toBe(ahead);
    await desktopWs.expectNoMessage(60);

    const next = (await connectPhoneWs(routeId, await ticketFor('phone', 'wake1'))).client!;
    expect(decodeRelayFrame(toBytes(await desktopWs.nextMessage()))).toEqual({
      channelId: 'wake1', connection: ahead + 1, kind: 'open'
    });
    desktopWs.close(1000);
    next.close(1000);
  });

  it('never logs tokens, routeIds, channelIds, origins, or binary payloads', async () => {
    const loggedLines: string[] = [];
    const origLog = console.log;
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      loggedLines.push(args.map((a) => String(a)).join(' '));
      origLog(...args);
    });

    const { routeId, desktopToken } = await registerInstallation();
    const desktopTicket = ((await (await mintTicket(routeId, desktopToken, 'desktop')).json()) as { ticket: string }).ticket;
    const secretChannelId = 'secretChanXYZ99';
    const phoneRes = await mintTicket(routeId, desktopToken, 'phone', secretChannelId);
    const phoneData = (await phoneRes.json()) as { ticket: string; renewalToken: string };

    const desktopWs = await connectDesktopWs(routeId, desktopTicket);
    const phoneWs = (await connectPhoneWs(routeId, phoneData.ticket)).client!;
    await desktopWs.nextMessage(); // open

    const secretPayloadText = 'TOP_SECRET_AGENT_PROMPT_PAYLOAD_12345';
    phoneWs.send(new TextEncoder().encode(secretPayloadText));
    await desktopWs.nextMessage();

    await SELF.fetch(`https://relay.example.test/v1/channels/${secretChannelId}/revoke?route=${routeId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${desktopToken}` }
    });
    await SELF.fetch(`https://relay.example.test/v1/reset?route=${routeId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${desktopToken}` }
    });

    const combined = loggedLines.join('\n');
    expect(loggedLines.length).toBeGreaterThan(0);
    for (const line of loggedLines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }

    const forbidden = [
      routeId,
      desktopToken,
      desktopTicket,
      phoneData.ticket,
      phoneData.renewalToken,
      secretChannelId,
      secretPayloadText,
      ALLOWED_ORIGIN
    ];
    for (const secret of forbidden) {
      expect(combined).not.toContain(secret);
    }
  });

  it('supports pair slot superseding, phone-before-desktop open notification, desktop-supplied renewalTokenHash, and rejects unknown routes and text frames', async () => {
    const { routeId, desktopToken } = await registerInstallation();

    // An unknown routeId is refused like a wrong token.
    const unknownMint = await mintTicket('unknownRoute12345', desktopToken, 'desktop');
    expect(unknownMint.status).toBe(401);

    // Desktop provides renewalTokenHash directly when minting a phone ticket.
    const clientRenewalToken = 'client-generated-renewal-secret-token-value-12345';
    const renewalTokenHash = await sha256Hex(clientRenewalToken);
    const phoneMintRes = await SELF.fetch('https://relay.example.test/v1/tickets', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${desktopToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        routeId,
        role: 'phone',
        channelId: 'preconn1',
        renewalTokenHash
      })
    });
    expect(phoneMintRes.status).toBe(200);
    const phoneMintJson = (await phoneMintRes.json()) as { ticket: string; renewalToken?: string };
    expect(phoneMintJson.renewalToken).toBeUndefined();

    // Phone renews using clientRenewalToken matching stored renewalTokenHash.
    const renewed = await mintTicket(routeId, clientRenewalToken, 'phone', 'preconn1', {
      Origin: ALLOWED_ORIGIN
    });
    expect(renewed.status).toBe(200);
    const renewedTicket = ((await renewed.json()) as { ticket: string }).ticket;

    // Phone connects before desktop.
    const phoneWs = (await connectPhoneWs(routeId, renewedTicket)).client!;

    // Pair slot connects and is superseded by a second pair connection.
    const pairTicket = ((await (await mintTicket(routeId, desktopToken, 'pair')).json()) as { ticket: string }).ticket;
    const pair1 = (await connectPhoneWs(routeId, pairTicket)).client!;
    const pair1Close = pair1.waitForClose();
    const pair2 = (await connectPhoneWs(routeId, pairTicket)).client!;
    expect((await pair1Close).code).toBe(4001);

    // Desktop connects after phones -> receives open frames for already-connected channels.
    const desktopTicket = ((await (await mintTicket(routeId, desktopToken, 'desktop')).json()) as { ticket: string }).ticket;
    const desktopWs = await connectDesktopWs(routeId, desktopTicket);
    const opens = [
      decodeRelayFrame(toBytes(await desktopWs.nextMessage())),
      decodeRelayFrame(toBytes(await desktopWs.nextMessage()))
    ];
    expect(opens.map((f) => `${f?.channelId}:${f?.kind}`).sort()).toEqual(['pair:open', 'preconn1:open']);

    // Desktop sending kind:'close' closes the targeted phone socket cleanly.
    const pair2Close = pair2.waitForClose();
    desktopWs.send(encodeRelayFrame({
      channelId: PAIR_CHANNEL_ID,
      connection: opens.find((f) => f?.channelId === PAIR_CHANNEL_ID)!.connection,
      kind: 'close'
    }));
    expect((await pair2Close).code).toBe(1000);

    // Non-ping text frame on phone socket is rejected with 1003.
    const phoneClose = phoneWs.waitForClose();
    phoneWs.send('not-a-ping-text-frame');
    expect((await phoneClose).code).toBe(1003);

    desktopWs.close(1000);
  });
});
