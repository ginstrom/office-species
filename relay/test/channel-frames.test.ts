import { SELF, env, evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RELAY_SUBPROTOCOL, decodeRelayFrame, encodeRelayFrame } from '../../src/shared/phone/relayProtocol';
import type { RouteCounts } from '../src/admission';
import { signTicket } from '../src/tickets';

type Role = 'desktop' | 'pair' | 'phone';
const NOON = Date.UTC(2027, 0, 5, 12);
const roleOf = (channelId: string): Role => (channelId === 'desktop' || channelId === 'pair' ? channelId : 'phone');

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await reset();
});

async function setUp() {
  let clock = NOON;
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
  // Nothing is sampled, and a channel's countdown starts at 51.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  const registered = await SELF.fetch('https://relay.example.test/v1/register', { method: 'POST' });
  const { routeId, desktopToken } = (await registered.json()) as { routeId: string; desktopToken: string };
  const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
  const mint = (channelId: string, token = desktopToken) => SELF.fetch('https://relay.example.test/v1/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId, role: roleOf(channelId), channelId })
  });
  const revoke = (channelId: string) => SELF.fetch(`https://relay.example.test/v1/channels/${channelId}/revoke?route=${routeId}`, {
    method: 'POST', headers: { Authorization: `Bearer ${desktopToken}` }
  });
  const held: Response[] = [];
  const connect = async (channelId: string) => {
    const role = roleOf(channelId);
    const { ticket } = await signTicket(env.TICKET_SIGNING_KEY, { routeId, role, channelId, epoch: 1 });
    const res = await SELF.fetch(`https://relay.example.test/v1/ws/${role === 'desktop' ? 'desktop' : 'phone'}?route=${routeId}`, {
      headers: {
        Upgrade: 'websocket',
        ...(role === 'desktop'
          ? { Authorization: `Bearer ${ticket}` }
          : { 'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${ticket}` })
      }
    });
    held.push(res);
    const closes: number[] = [];
    const received: Uint8Array[] = [];
    res.webSocket?.accept({ allowHalfOpen: true });
    res.webSocket?.addEventListener('close', (event) => { closes.push(event.code); });
    res.webSocket?.addEventListener('message', (event) => { received.push(new Uint8Array(event.data as ArrayBuffer)); });
    return { res, closes, received };
  };
  /** Frames from a phone or pairing, or from the desktop to one, below the rate per second. */
  const frames = (channelId: string, count: number, from: 'channel' | 'desktop' = 'channel') =>
    runInDurableObject(stub, async (instance, state) => {
      const own = state.getWebSockets(`ch:${channelId}`).at(-1)!;
      const { connection } = own.deserializeAttachment() as { connection: number };
      const [ws, bytes] = from === 'channel'
        ? [own, new Uint8Array(1)]
        : [state.getWebSockets('ch:desktop')[0], encodeRelayFrame({ channelId, connection, kind: 'data', payload: new Uint8Array(1) })];
      for (let i = 0; i < count; i++) {
        if (i % 25 === 0) vi.setSystemTime((clock += 1000));
        await instance.webSocketMessage(ws, bytes.slice().buffer as ArrayBuffer);
      }
    });
  const counted = (channelId: string) => runInDurableObject(stub, (_instance, state) => {
    const counts = JSON.parse(state.storage.sql.exec<{ json: string }>('SELECT json FROM counts').one().json) as RouteCounts;
    return counts.channels.find((c) => c.channelId === channelId)?.frames ?? 0;
  });
  return { stub, held, mint, revoke, connect, frames, counted };
}

async function expectCapped(res: Response) {
  expect({ status: res.status, body: await res.json() }).toEqual({ status: 429, body: { error: 'route_frame_limit' } });
  expect(Number(res.headers.get('Retry-After'))).toBe(Math.ceil((NOON + 12 * 3_600_000 - Date.now()) / 1000));
}

describe('daily frame cap of a channel', () => {
  // The last count of 100 comes with frame 51 + (cap / 100 - 1) * 100.
  it.each([['p1', 3451], ['pair', 451]] as const)('closes and refuses only %s, frames both ways counted', async (channelId, last) => {
    const { mint, connect, frames } = await setUp();
    const { renewalToken } = (await (await mint('p1')).json()) as { renewalToken: string };
    await mint('p2');
    const desktop = await connect('desktop');
    const other = await connect('p2');
    const own = await connect(channelId);
    await frames(channelId, 200);
    await frames(channelId, last - 201, 'desktop');
    expect(own.closes).toEqual([]);
    await frames(channelId, 1, 'desktop');
    await vi.waitFor(() => expect(own.closes).toEqual([4029]));
    await vi.waitFor(() => expect(decodeRelayFrame(desktop.received.at(-1)!)).toMatchObject({ channelId, kind: 'close' }));

    await expectCapped((await connect(channelId)).res);
    await expectCapped(await mint(channelId));
    if (channelId === 'p1') await expectCapped(await mint('p1', renewalToken));
    const seen = own.received.length;
    await frames(channelId, 1, 'desktop');
    await frames('p2', 1, 'desktop');
    await vi.waitFor(() => expect(other.received).toHaveLength(1));
    expect(own.received).toHaveLength(seen);
    expect([desktop.closes, other.closes]).toEqual([[], []]);

    vi.setSystemTime(NOON + 12 * 3_600_000);
    expect((await connect(channelId)).res.status).toBe(101);
  });

  it('counts what the desktop sent a phone that has left, and nothing for a channel that was never here', async () => {
    const { stub, mint, connect, frames, counted } = await setUp();
    await mint('p1');
    const desktop = await connect('desktop');
    await connect('p1');
    await frames('p1', 50);
    const late = (channelId: string, count: number) => runInDurableObject(stub, async (instance, state) => {
      const [ws] = state.getWebSockets('ch:desktop');
      const bytes = encodeRelayFrame({ channelId, connection: 1, kind: 'data', payload: new Uint8Array(1) });
      for (let i = 0; i < count; i++) {
        if (i % 25 === 0) vi.setSystemTime(Date.now() + 1000);
        await instance.webSocketMessage(ws, bytes.slice().buffer as ArrayBuffer);
      }
    });
    await runInDurableObject(stub, (instance, state) => instance.webSocketClose(state.getWebSockets('ch:p1')[0], 1000, '', true));
    await late('p1', 101);
    expect(await counted('p1')).toBe(200);
    await late('never-here', 200);
    expect(await counted('never-here')).toBe(0);

    // All of its day, without ever being there for it.
    await late('p1', 3_300);
    await expectCapped((await connect('p1')).res);
    expect(desktop.closes).toEqual([]);
  });

  it('keeps its count through sleep and handshakes, starting each wake at a random point of the 100', async () => {
    const { stub, mint, connect, frames, counted } = await setUp();
    await mint('p1');
    await connect('desktop');
    await connect('p1');
    await frames('p1', 50);
    expect(await counted('p1')).toBe(0);
    await evictDurableObject(stub);
    vi.spyOn(Math, 'random').mockReturnValue(0.02); // the third frame counts
    await frames('p1', 2);
    expect(await counted('p1')).toBe(0);
    await frames('p1', 1);
    expect(await counted('p1')).toBe(100);
    await connect('p1');
    expect(await counted('p1')).toBe(100);
  });

  it('is not lifted by removing the phone, but a phone paired anew has its own', async () => {
    const { mint, revoke, connect, frames, counted } = await setUp();
    await mint('p1');
    await connect('desktop');
    await connect('p1');
    await frames('p1', 3451);
    expect((await revoke('p1')).status).toBe(200);
    expect((await mint('p1')).status).toBe(403);
    expect(await counted('p1')).toBe(3500);
    expect((await mint('p2')).status).toBe(200);
    expect((await connect('p2')).res.status).toBe(101);
  });
});
