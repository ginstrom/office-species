import { SELF, env, evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RELAY_SUBPROTOCOL, decodeRelayFrame } from '../../src/shared/phone/relayProtocol';
import { signTicket } from '../src/tickets';

type Role = 'desktop' | 'pair' | 'phone';
const GONE = 4005;

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

async function setUp() {
  const res = await SELF.fetch('https://relay.example.test/v1/register', { method: 'POST' });
  const { routeId, desktopToken } = (await res.json()) as { routeId: string; desktopToken: string };
  const auth = { Authorization: `Bearer ${desktopToken}` };
  const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
  for (const channelId of ['p1', 'p2']) {
    const made = await SELF.fetch('https://relay.example.test/v1/tickets', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeId, role: 'phone', channelId })
    });
    expect(made.status).toBe(200);
  }
  const connect = async (role: Role, channelId: string = role) => {
    const { ticket } = await signTicket(env.TICKET_SIGNING_KEY, { routeId, role, channelId, epoch: 1 });
    const upgraded = await SELF.fetch(`https://relay.example.test/v1/ws/${role === 'desktop' ? 'desktop' : 'phone'}?route=${routeId}`, {
      headers: {
        Upgrade: 'websocket',
        ...(role === 'desktop'
          ? { Authorization: `Bearer ${ticket}` }
          : { Origin: 'https://phone.example.test', 'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${ticket}` })
      }
    });
    expect(upgraded.status).toBe(101);
    const ws = upgraded.webSocket!;
    const closes: number[] = [];
    const received: Uint8Array[] = [];
    // No close back by itself: the relay's side stays closing until the test closes it.
    ws.accept({ allowHalfOpen: true });
    ws.addEventListener('close', (event) => { closes.push(event.code); });
    ws.addEventListener('message', (event) => { received.push(new Uint8Array(event.data as ArrayBuffer)); });
    return { ws, closes, received };
  };
  /** Until the object has handled what `run` makes it hear of. */
  const heard = async (method: 'webSocketClose' | 'webSocketMessage', run: () => void) => {
    const seen = await runInDurableObject(stub, (instance) => vi.spyOn(instance, method));
    run();
    await vi.waitFor(() => expect(seen).toHaveBeenCalled());
    await runInDurableObject(stub, () => undefined);
    seen.mockRestore();
  };
  const channels = () => runInDurableObject(stub, (instance) => instance.getActiveChannels().sort());
  const post = (path: string) =>
    SELF.fetch(`https://relay.example.test/v1/${path}?route=${routeId}`, { method: 'POST', headers: auth });
  return { stub, connect, heard, channels, post };
}

type Route = Awaited<ReturnType<typeof setUp>>;
type Client = Awaited<ReturnType<Route['connect']>>;

/** The phone is still connected: its frames reach the desktop, and it wasn't closed. */
async function expectConnected(phone: Client, desktop: Client) {
  phone.ws.send(new Uint8Array([42]));
  await vi.waitFor(() => expect(desktop.received.map((b) => decodeRelayFrame(b)?.payload?.[0])).toContain(42));
  expect(phone.closes).toEqual([]);
}

describe('when the desktop goes away', () => {
  const ways: Record<string, (route: Route, desktop: Client) => unknown> = {
    'closes its socket': (_route, desktop) => desktop.ws.close(1000),
    'has a socket error': ({ stub }) => runInDurableObject(stub, async (instance, state) => {
      await instance.webSocketError(state.getWebSockets('ch:desktop')[0], new Error('lost'));
    }),
    'is dropped by the relay': (_route, desktop) => desktop.ws.send(new Uint8Array([9, 9, 9]))
  };
  const cases = Object.keys(ways).flatMap((way) => [[way, 'awake'], [way, 'asleep']]);

  it.each(cases)('closes its phones and pairing when it %s, %s', async (way, state) => {
    const route = await setUp();
    const desktop = await route.connect('desktop');
    const others = [await route.connect('phone', 'p1'), await route.connect('phone', 'p2'), await route.connect('pair')];
    if (state === 'asleep') await evictDurableObject(route.stub);
    await ways[way](route, desktop);
    await vi.waitFor(() => expect(others.map((o) => o.closes)).toEqual([[GONE], [GONE], [GONE]]));
    expect(await route.channels()).toEqual([]);
  });

  it.each(['awake', 'asleep'])('forwards nothing from the sockets it closed, %s', async (state) => {
    const route = await setUp();
    const desktop = await route.connect('desktop');
    const phone = await route.connect('phone', 'p1');
    desktop.ws.close(1000);
    await vi.waitFor(() => expect(phone.closes).toEqual([GONE]));
    const next = await route.connect('desktop');
    if (state === 'asleep') await evictDurableObject(route.stub);
    await route.heard('webSocketMessage', () => phone.ws.send(new Uint8Array([1])));
    expect(next.received).toEqual([]);
  });

  it.each(['awake', 'asleep'])('keeps the phones of a desktop that replaced its socket, %s', async (state) => {
    const route = await setUp();
    const old = await route.connect('desktop');
    const before = await route.connect('phone', 'p1');
    const desktop = await route.connect('desktop');
    const after = await route.connect('phone', 'p2');
    await vi.waitFor(() => expect(old.closes).toEqual([4001]));
    if (state === 'asleep') await evictDurableObject(route.stub);
    await route.heard('webSocketClose', () => old.ws.close(1000));
    await expectConnected(before, desktop);
    await expectConnected(after, desktop);
  });

  it.each(['awake', 'asleep'])('lets a phone wait for an absent desktop, %s', async (state) => {
    const route = await setUp();
    const old = await route.connect('desktop');
    const last = await route.connect('desktop');
    await route.heard('webSocketClose', () => last.ws.close(1000));
    const phone = await route.connect('phone', 'p1');
    if (state === 'asleep') await evictDurableObject(route.stub);
    // The socket replaced long ago closes only now.
    await route.heard('webSocketClose', () => old.ws.close(1000));
    const desktop = await route.connect('desktop');
    await vi.waitFor(() => expect(desktop.received.map((b) => decodeRelayFrame(b)?.kind)).toEqual(['open']));
    await expectConnected(phone, desktop);
  });

  it.each(['awake', 'asleep'])('tells phones once, though an error is followed by a close, %s', async (state) => {
    const route = await setUp();
    const old = await route.connect('desktop');
    await ways['has a socket error'](route, old);
    const phone = await route.connect('phone', 'p1');
    if (state === 'asleep') await evictDurableObject(route.stub);
    await route.heard('webSocketClose', () => old.ws.close(1000));
    expect(phone.closes).toEqual([]);
    expect(await route.channels()).toEqual(['p1']);
  });

  it('writes no row and leaves the alarm alone', async () => {
    const route = await setUp();
    const desktop = await route.connect('desktop');
    const phone = await route.connect('phone', 'p1');
    const look = () => runInDurableObject(route.stub, async (_instance, state) => ({
      alarm: await state.storage.getAlarm(),
      written: state.storage.sql.exec('SELECT total_changes() AS n').one().n
    }));
    const before = await look();
    desktop.ws.close(1000);
    await vi.waitFor(() => expect(phone.closes).toEqual([GONE]));
    expect(await look()).toEqual(before);
  });

  it('leaves revoking and resetting their own codes', async () => {
    const route = await setUp();
    const desktop = await route.connect('desktop');
    const revoked = await route.connect('phone', 'p1');
    const phone = await route.connect('phone', 'p2');
    expect((await route.post('channels/p1/revoke')).status).toBe(200);
    await vi.waitFor(() => expect(revoked.closes).toEqual([4003]));
    await expectConnected(phone, desktop);
    expect((await route.post('reset')).status).toBe(200);
    await vi.waitFor(() => expect([desktop.closes, phone.closes]).toEqual([[4004], [4004]]));
    await route.heard('webSocketClose', () => desktop.ws.close(1000));
    expect([revoked.closes, phone.closes]).toEqual([[4003], [4004]]);
  });
});

describe('when a phone or pairing goes away', () => {
  const kinds = (desktop: Client) => desktop.received.map((b) => decodeRelayFrame(b)?.kind);
  const cases = (['phone', 'pair'] as const).flatMap((role) => [[role, 'awake'], [role, 'asleep']] as const);

  it.each(cases)('tells the desktop once that a %s closed, %s', async (role, state) => {
    const route = await setUp();
    const desktop = await route.connect('desktop');
    const other = await route.connect(role, role === 'phone' ? 'p1' : 'pair');
    await vi.waitFor(() => expect(kinds(desktop)).toEqual(['open']));
    if (state === 'asleep') await evictDurableObject(route.stub);
    // Not through heard(), which would wake the object first.
    other.ws.close(1000);
    await vi.waitFor(() => expect(kinds(desktop)).toEqual(['open', 'close']));
    const [opened, closed] = desktop.received.map((b) => decodeRelayFrame(b));
    expect(closed).toEqual({ ...opened, kind: 'close' });
    expect(desktop.closes).toEqual([]);
  });

  it.each(['awake', 'asleep'])('says nothing more of a phone that replaced its socket, %s', async (state) => {
    const route = await setUp();
    const desktop = await route.connect('desktop');
    const old = await route.connect('phone', 'p1');
    const phone = await route.connect('phone', 'p1');
    await vi.waitFor(() => expect(old.closes).toEqual([4001]));
    if (state === 'asleep') await evictDurableObject(route.stub);
    await route.heard('webSocketClose', () => old.ws.close(1000));
    await expectConnected(phone, desktop);
    expect(kinds(desktop)).toEqual(['open', 'open', 'data']);
  });
});
