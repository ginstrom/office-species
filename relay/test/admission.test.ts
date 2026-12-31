import { SELF, env, evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RELAY_SUBPROTOCOL } from '../../src/shared/phone/relayProtocol';
import { ADMISSION, addressBucket, decideRegistration, readLimits, takeHandshake, usedPercent, warningsDue } from '../src/admission';
import type { RelayEnv } from '../src/env';
import worker from '../src/worker';

const NOON = Date.UTC(2027, 0, 5, 12);
const HOUR = 3_600_000;
const REGISTER = 'https://relay.example.test/v1/register';
const admission = () => env.ADMISSION.get(env.ADMISSION.idFromName('admission'));

function register(address = '203.0.113.7', customEnv?: RelayEnv): Promise<Response> {
  const request = new Request(REGISTER, { method: 'POST', headers: { 'CF-Connecting-IP': address } });
  return customEnv ? worker.fetch(request, customEnv) : SELF.fetch(request);
}

async function expectRefusal(res: Response, status: number, error: string): Promise<number> {
  expect({ status: res.status, body: await res.json() }).toEqual({ status, body: { error } });
  const wait = Number(res.headers.get('Retry-After'));
  expect(Number.isSafeInteger(wait) && wait > 0).toBe(true);
  return wait;
}

function at(now: number): void {
  vi.useFakeTimers({ toFake: ['Date'], now });
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await reset();
});

describe('admission policy', () => {
  const limits = readLimits({});
  const idle = { worker: 0, object: 0 };
  const decide = (over: Partial<Parameters<typeof decideRegistration>[0]>) =>
    decideRegistration({ now: NOON, fromAddress: [], registrationsToday: 0, usage: idle, limits, ...over });

  it('allows an address 20 a day, however they are spread', () => {
    const spread = Array.from({ length: 20 }, (_, i) => NOON - i * 0.55 * HOUR);
    expect(decide({ fromAddress: spread.slice(0, 1) })).toBeNull();
    expect(decide({ fromAddress: spread })).toEqual({
      status: 429, error: 'registration_rate_limited', retryAfterSec: 12 * 3600
    });
  });

  it('quarters the daily limit at 75% of the allowance and closes at 90%', () => {
    const used = (object: number) => ({ worker: 0, object });
    expect(decide({ registrationsToday: 199, usage: used(74_999) })).toBeNull();
    expect(decide({ registrationsToday: 49, usage: used(75_000) })).toBeNull();
    expect(decide({ registrationsToday: 50, usage: used(75_000) })?.error).toBe('registration_budget');
    expect(decide({ registrationsToday: 0, usage: used(90_000) })?.error).toBe('registration_budget');
    expect(decide({ registrationsToday: 200, usage: used(90_000) })?.error).toBe('registration_daily_limit');
  });

  it('measures use by whichever allowance is nearer its end', () => {
    expect(usedPercent({ worker: 60_000, object: 10_000 }, limits)).toBe(60);
    expect(usedPercent({ worker: 10_000, object: 80_000 }, limits)).toBe(80);
  });

  it('warns of each threshold once', () => {
    expect(warningsDue(49.9, 0)).toEqual([]);
    expect(warningsDue(80, 0)).toEqual([50, 75]);
    expect(warningsDue(89, 75)).toEqual([]);
    expect(warningsDue(120, 75)).toEqual([90]);
  });

  it('reads its vars, and falls back when one is not a usable number', () => {
    expect(readLimits({ REGISTRATION_DAILY_LIMIT: '900', DAILY_REQUEST_ALLOWANCE: '1000000' }))
      .toEqual({ registrationsPerDay: 900, requestsPerDay: 1_000_000 });
    expect(readLimits({ REGISTRATION_DAILY_LIMIT: 'lots', DAILY_REQUEST_ALLOWANCE: '0' }))
      .toEqual({ registrationsPerDay: 200, requestsPerDay: 100_000 });
    expect(readLimits({ REGISTRATION_DAILY_LIMIT: '0' }).registrationsPerDay).toBe(0);
  });

  it('counts an IPv6 address by its /64 and an IPv4 one by itself', () => {
    expect(addressBucket('2001:db8:1:2:aaaa::1')).toBe(addressBucket('2001:0DB8:0001:0002:bbbb:cccc:dddd:eeee'));
    expect(addressBucket('2001:db8:1:3::1')).not.toBe(addressBucket('2001:db8:1:2::1'));
    expect(addressBucket('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressBucket('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(addressBucket('203.0.113.8')).not.toBe(addressBucket('203.0.113.7'));
    expect(addressBucket(null)).toBe('unknown');
  });

  it('starts a new handshake window after a minute, and leaves a full one alone', () => {
    const full = { startedAt: NOON, count: ADMISSION.desktopHandshakesPerMinute };
    expect(takeHandshake(full, 'desktop', NOON + 15_000)).toEqual({
      ok: false, refusal: { status: 429, error: 'route_handshake_limit', retryAfterSec: 45 }
    });
    expect(takeHandshake(full, 'phone', NOON + 15_000)).toEqual({ ok: true, window: { startedAt: NOON, count: 21 } });
    expect(takeHandshake(full, 'desktop', NOON + 60_000)).toEqual({ ok: true, window: { startedAt: NOON + 60_000, count: 1 } });
  });
});

describe('POST /v1/register', () => {
  it('refuses the sixth in an hour from one address and says when to come back', async () => {
    at(NOON);
    for (let i = 0; i < 5; i++) expect((await register()).status).toBe(201);
    at(NOON + 10 * 60_000);
    expect(await expectRefusal(await register(), 429, 'registration_rate_limited')).toBe(50 * 60);
    expect((await register('203.0.113.8')).status).toBe(201);
    at(NOON + HOUR);
    expect((await register()).status).toBe(201);
  });

  it('stops at the daily limit in the vars, and opens again at 00:00 UTC', async () => {
    at(NOON);
    await runInDurableObject(admission(), (instance) => {
      (instance as unknown as { env: RelayEnv }).env = { ...env, REGISTRATION_DAILY_LIMIT: '2' };
    });
    expect((await register('198.51.100.1')).status).toBe(201);
    expect((await register('198.51.100.2')).status).toBe(201);
    expect(await expectRefusal(await register('198.51.100.3'), 503, 'registration_daily_limit')).toBe(12 * 3600);
    at(NOON + 12 * HOUR);
    expect((await register('198.51.100.3')).status).toBe(201);
  });

  it('fails closed when the admission object does', async () => {
    const broken = { idFromName: () => { throw new Error('gone'); } } as unknown as RelayEnv['ADMISSION'];
    await expectRefusal(await register(undefined, { ...env, ADMISSION: broken }), 503, 'registration_unavailable');
  });

  it('is off with the kill switch', async () => {
    await expectRefusal(await register(undefined, { ...env, PAIRING_KILL_SWITCH: 'true' }), 503, 'pairing_disabled');
  });

  it('stores and logs no address, gives it another hash each day, and deletes the day before', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')); });
    const stored = () => runInDurableObject(admission(), (_instance, state) => ({
      registrations: state.storage.sql.exec('SELECT * FROM registrations').toArray(),
      days: state.storage.sql.exec('SELECT day FROM days').toArray()
    }));

    at(NOON);
    await register('203.0.113.7');
    const first = await stored();
    at(NOON + 24 * HOUR);
    await register('203.0.113.7');
    const second = await stored();

    expect(first.registrations).toHaveLength(1);
    expect(second.registrations).toHaveLength(1);
    expect(second.days).toEqual([{ day: '2027-01-06' }]);
    expect(second.registrations[0].address_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(second.registrations[0].address_hash).not.toBe(first.registrations[0].address_hash);
    expect(JSON.stringify([first, second]) + lines.join()).not.toContain('203.0.113');
  });
});

it('stores nothing when asked about a route nobody registered', async () => {
  const routeId = 'unknownRoute12345';
  const res = await SELF.fetch('https://relay.example.test/v1/tickets', {
    method: 'POST',
    headers: { Authorization: 'Bearer some-token-value', 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId, role: 'desktop' })
  });
  expect(res.status).toBe(404);
  const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
  await runInDurableObject(stub, (_instance, state) => {
    const tables = state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray();
    expect(tables).toEqual([]);
  });
});

describe('per-route caps', () => {
  async function setUp() {
    const { routeId, desktopToken } = (await (await register()).json()) as { routeId: string; desktopToken: string };
    const mint = async (role: string, channelId?: string) => {
      const res = await SELF.fetch('https://relay.example.test/v1/tickets', {
        method: 'POST',
        headers: { Authorization: `Bearer ${desktopToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ routeId, role, channelId })
      });
      return ((await res.json()) as { ticket: string }).ticket;
    };
    const connect = async (role: 'desktop' | 'phone', ticket: string) => {
      const res = await SELF.fetch(`https://relay.example.test/v1/ws/${role}?route=${routeId}`, {
        headers: {
          Upgrade: 'websocket',
          ...(role === 'desktop'
            ? { Authorization: `Bearer ${ticket}` }
            : { Origin: 'https://phone.example.test', 'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${ticket}` })
        }
      });
      // Not closing back leaves the replaced socket closing on the relay's side.
      res.webSocket?.accept();
      return res;
    };
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    return { mint, connect, stub };
  }

  it('refuses the 21st desktop handshake in a minute, also after the object was evicted, but not a phone', async () => {
    at(Date.now());
    const { mint, connect, stub } = await setUp();
    const desktop = await mint('desktop');
    const phone = await mint('phone', 'p1');
    for (let i = 0; i < 20; i++) {
      const res = await connect('desktop', desktop);
      expect(res.status).toBe(101);
      res.webSocket!.close(1000);
    }
    await evictDurableObject(stub);
    const wait = await expectRefusal(await connect('desktop', desktop), 429, 'route_handshake_limit');
    expect(wait).toBeLessThanOrEqual(60);
    expect((await connect('phone', phone)).status).toBe(101);
    at(Date.now() + 60_000);
    expect((await connect('desktop', desktop)).status).toBe(101);
  });

  it('refuses a socket when 21 are open or closing', async () => {
    const { mint, connect, stub } = await setUp();
    const phone = await mint('phone', 'p1');
    await runInDurableObject(stub, (_instance, state) => {
      for (let i = 0; i < ADMISSION.routeSockets; i++) state.acceptWebSocket(new WebSocketPair()[1]);
    });
    await expectRefusal(await connect('phone', phone), 429, 'route_socket_limit');
  });
});

describe('daily use', () => {
  const capture = () => {
    const lines: Array<Record<string, unknown>> = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { lines.push(JSON.parse(String(line))); });
    return lines;
  };
  const usage = () => runInDurableObject(admission(), (_instance, state) =>
    state.storage.sql.exec('SELECT worker, object FROM days').toArray()[0] ?? null);

  it('lets one request in 50 stand for the rest, and adds what the report itself costs', async () => {
    const health = 'https://relay.example.test/v1/health';
    vi.spyOn(Math, 'random').mockReturnValue(1 / ADMISSION.sampleEvery);
    await SELF.fetch(health);
    expect(await usage()).toBeNull();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await SELF.fetch(health);
    await vi.waitFor(async () => expect(await usage()).toEqual({ worker: 50, object: 1 }));
  });

  it('samples requests and messages that reach an installation object', async () => {
    const lines = capture();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { routeId } = (await (await register()).json()) as { routeId: string };
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    const before = (await usage())!.object as number;

    vi.spyOn(Math, 'random').mockReturnValue(0);
    await stub.fetch('https://do.internal/internal/nothing');
    await vi.waitFor(async () => expect((await usage())!.object).toBe(before + 51));

    vi.spyOn(Math, 'random').mockReturnValue(1 / (ADMISSION.sampleEvery * ADMISSION.messagesPerRequest));
    const message = () => runInDurableObject(stub, async (instance) => {
      const server = new WebSocketPair()[1];
      server.accept();
      await instance.webSocketMessage(server, new ArrayBuffer(1));
    });
    await message();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await message();
    await vi.waitFor(async () => expect((await usage())!.object).toBe(before + 102));
    expect(lines.filter((l) => l.event === 'frames_sampled')).toEqual([{ ts: expect.any(Number), event: 'frames_sampled', frames: 1000 }]);
  });

  it('logs 50, 75 and 90% once a day each, throttles, closes, and starts over at 00:00 UTC', async () => {
    at(NOON);
    const lines = capture();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const warnings = () => lines.filter((l) => l.event === 'budget_warning').map((l) => l.percent);
    const report = (worker: number) => admission().report({ worker, object: 0 });

    await report(49_000);
    expect(warnings()).toEqual([]);
    await report(2_000);
    await report(2_000);
    expect(warnings()).toEqual([50]);
    await report(40_000);
    expect(warnings()).toEqual([50, 75, 90]);
    await expectRefusal(await register(), 503, 'registration_budget');

    at(NOON + 12 * HOUR);
    expect((await register()).status).toBe(201);
    await report(50_000);
    expect(warnings()).toEqual([50, 75, 90, 50]);
  });

  it('does not log each frame', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { routeId } = (await (await register()).json()) as { routeId: string };
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    const lines = capture();
    await runInDurableObject(stub, async (instance, state) => {
      const server = new WebSocketPair()[1];
      state.acceptWebSocket(server);
      server.serializeAttachment({ role: 'phone', channelId: 'p1', connection: 1, issuedAt: 1 });
      instance.rebuildChannelMap();
      for (let i = 0; i < 5; i++) await instance.webSocketMessage(server, new ArrayBuffer(1));
    });
    expect(lines.map((l) => [l.event, l.reason])).toEqual([['frame_dropped', 'desktop_absent']]);
  });
});
