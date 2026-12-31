import { SELF, env, reset, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RELAY_SUBPROTOCOL } from '../../src/shared/phone/relayProtocol';

type Role = 'desktop' | 'pair' | 'phone';

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

interface Stored { token: string; channels: number }

async function setUp() {
  const registered = await SELF.fetch('https://relay.example.test/v1/register', { method: 'POST' });
  const { routeId, desktopToken } = (await registered.json()) as { routeId: string; desktopToken: string };
  const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
  const mint = (role: Role, token = desktopToken) => SELF.fetch('https://relay.example.test/v1/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId, role, ...(role === 'phone' ? { channelId: 'p1' } : {}) })
  });
  const ticketFor = async (role: Role, token?: string) =>
    ((await (await mint(role, token)).json()) as { ticket: string }).ticket;
  const connect = async (role: Role, ticket: string) => {
    const res = await SELF.fetch(`https://relay.example.test/v1/ws/${role === 'desktop' ? 'desktop' : 'phone'}?route=${routeId}`, {
      headers: {
        Upgrade: 'websocket',
        ...(role === 'desktop'
          ? { Authorization: `Bearer ${ticket}` }
          : { Origin: 'https://phone.example.test', 'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${ticket}` })
      }
    });
    res.webSocket?.accept();
    return res.status;
  };
  const resetRoute = () => SELF.fetch(`https://relay.example.test/v1/reset?route=${routeId}`, {
    method: 'POST', headers: { Authorization: `Bearer ${desktopToken}` }
  });
  /** Asks the object itself, with `during` run in it before each hash the request makes. */
  const askWithHashes = (path: 'tickets' | 'reset', during: (inside: { stored: () => Stored; ask: () => Promise<Response> }, nth: number) => unknown) =>
    runInDurableObject(stub, async (instance, state) => {
      const stored = () => ({
        token: state.storage.sql.exec<{ h: string }>('SELECT desktop_token_hash AS h FROM installation').one().h,
        channels: state.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM channels').one().n
      });
      const ask = (to: 'tickets' | 'reset') => instance.fetch(new Request(`https://do.internal/internal/${to}`, {
        method: 'POST', body: JSON.stringify({ routeId, token: desktopToken, role: 'phone', channelId: 'p1' })
      }));
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      let hashes = 0;
      const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, data) => {
        await during({ stored, ask: () => ask('reset') }, ++hashes);
        return digest(algorithm, data);
      });
      const { status } = await ask(path);
      spy.mockRestore();
      return { status, hashes, stored: stored() };
    });
  return { mint, ticketFor, connect, resetRoute, askWithHashes };
}

describe('resetting an installation', () => {
  it.each(['desktop', 'pair', 'phone'] as const)('voids a %s ticket made before it', async (role) => {
    const { mint, ticketFor, connect, resetRoute } = await setUp();
    const old = await ticketFor(role);
    const { desktopToken } = (await (await resetRoute()).json()) as { desktopToken: string };
    // The same phone paired again: its channel exists, so only the ticket's age can keep it out.
    if (role === 'phone') expect((await mint('phone', desktopToken)).status).toBe(200);
    expect(await connect(role, old)).toBe(401);
    expect(await connect(role, await ticketFor(role, desktopToken))).toBe(101);
  });

  it('writes nothing while it still has a hash to make', async () => {
    const { ticketFor, askWithHashes } = await setUp();
    await ticketFor('phone');
    const seen: Stored[] = [];
    const done = await askWithHashes('reset', ({ stored }) => { seen.push(stored()); });
    expect(done).toMatchObject({ status: 200, hashes: 2, stored: { channels: 0 } });
    expect(seen).toEqual([{ token: seen[0].token, channels: 1 }, { token: seen[0].token, channels: 1 }]);
    expect(done.stored.token).not.toBe(seen[0].token);
  });

  it.each(['tickets', 'reset'] as const)('refuses the old token of a request to %s that it overtakes', async (path) => {
    const { askWithHashes } = await setUp();
    let after: Stored | undefined;
    const done = await askWithHashes(path, async ({ stored, ask }, nth) => {
      // The last hash that either request makes.
      if (nth !== 2) return;
      expect((await ask()).status).toBe(200);
      after = stored();
    });
    expect(done).toMatchObject({ status: 401, stored: after });
  });
});
