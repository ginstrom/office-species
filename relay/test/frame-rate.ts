/** The frames a second each end may send, asked of both the Worker (frame-rate.test.ts) and the stand-in (frame-rate.test.mjs). */
import { RELAY_SUBPROTOCOL, decodeRelayFrame, encodeRelayFrame } from '../../src/shared/phone/relayProtocol';

/** What both the Worker's and the stand-in's sockets have. */
export interface Socket {
  send(data: Uint8Array): void;
  addEventListener(type: 'message', cb: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close', cb: (event: { code: number }) => void): void;
}
export interface Relay {
  post(path: string, headers: Record<string, string>, body?: string): Promise<unknown>;
  open(path: string, headers: Record<string, string>): Promise<Socket>;
}

export const EXPECTED = {
  'desktop, 240': { arrived: 240, closed: [] },
  'desktop, 241': { arrived: 240, closed: [1008] },
  'phone, 30': { arrived: 30, closed: [] },
  'phone, 31': { arrived: 30, closed: [1008] }
};

const bytesOf = (data: unknown): Uint8Array =>
  (ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data as ArrayBuffer));

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; !check(); i++) {
    if (i === 1000) throw new Error(`waited in vain: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The caller stops the clock, so that all of them are sent in one second. */
async function send(relay: Relay, from: 'desktop' | 'phone', count: number): Promise<{ arrived: number; closed: number[] }> {
  const { routeId, desktopToken } = (await relay.post('/v1/register', {})) as { routeId: string; desktopToken: string };
  const open = async (role: 'desktop' | 'pair') => {
    const { ticket } = (await relay.post(
      '/v1/tickets',
      { Authorization: `Bearer ${desktopToken}`, 'Content-Type': 'application/json' },
      JSON.stringify({ routeId, role, channelId: role })
    )) as { ticket: string };
    const socket = await relay.open(
      `/v1/ws/${role === 'desktop' ? 'desktop' : 'phone'}?route=${routeId}`,
      role === 'desktop'
        ? { Authorization: `Bearer ${ticket}` }
        : { 'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${ticket}` }
    );
    const received: Uint8Array[] = [];
    const closed: number[] = [];
    socket.addEventListener('message', (event) => { received.push(bytesOf(event.data)); });
    socket.addEventListener('close', (event) => { closed.push(event.code); });
    return { socket, received, closed };
  };
  const desktop = await open('desktop');
  const phone = await open('pair');
  const told = () => desktop.received.map((bytes) => decodeRelayFrame(bytes)!);
  await until('the desktop hears of the phone', () => told().some((frame) => frame.kind === 'open'));
  const { channelId, connection } = told().find((frame) => frame.kind === 'open')!;

  const [sender, arrived, bytes] = from === 'desktop'
    ? [desktop, () => phone.received.length, encodeRelayFrame({ channelId, connection, kind: 'data', payload: new Uint8Array(1) })] as const
    : [phone, () => told().filter((frame) => frame.kind === 'data').length, new Uint8Array(1)] as const;
  for (let i = 0; i < count; i++) sender.socket.send(bytes);
  await until('all arrived, or the sender was closed', () => arrived() === count || sender.closed.length > 0);
  // The last frames and the close come over different sockets.
  if (sender.closed.length > 0) await new Promise((resolve) => setTimeout(resolve, 50));
  return { arrived: arrived(), closed: [...sender.closed] };
}

export async function sendAll(relay: Relay): Promise<Record<string, { arrived: number; closed: number[] }>> {
  return {
    'desktop, 240': await send(relay, 'desktop', 240),
    'desktop, 241': await send(relay, 'desktop', 241),
    'phone, 30': await send(relay, 'phone', 30),
    'phone, 31': await send(relay, 'phone', 31)
  };
}
