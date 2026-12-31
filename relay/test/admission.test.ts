import { SELF, env, evictDurableObject, reset, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RELAY_SUBPROTOCOL, encodeRelayFrame } from '../../src/shared/phone/relayProtocol';
import {
  ADMISSION, NO_COUNTS, type RouteCounts, addressBucket, decideRegistration, networkBucket, readLimits, takeChange, takeHandshake, usedPercent, warningsDue
} from '../src/admission';
import type { RelayEnv } from '../src/env';
import { signTicket } from '../src/tickets';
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
  const idle = { worker: 0, object: 0, rows: 0 };
  const decide = (over: Partial<Parameters<typeof decideRegistration>[0]>) =>
    decideRegistration({ now: NOON, fromAddress: [], fromNetwork: 0, registrationsToday: 0, usage: idle, limits, ...over });

  it('allows an address 20 a day, however they are spread', () => {
    const spread = Array.from({ length: 20 }, (_, i) => NOON - i * 0.55 * HOUR);
    expect(decide({ fromAddress: spread.slice(0, 1) })).toBeNull();
    expect(decide({ fromAddress: spread })).toEqual({
      status: 429, error: 'registration_rate_limited', retryAfterSec: 12 * 3600
    });
  });

  it('allows an IPv6 /48 40 a day', () => {
    expect(decide({ fromNetwork: 39 })).toBeNull();
    expect(decide({ fromNetwork: 40 })).toEqual({
      status: 429, error: 'registration_rate_limited', retryAfterSec: 12 * 3600
    });
  });

  it('takes the limits per address and per /48 from the vars', () => {
    const raised = readLimits({
      REGISTRATION_HOURLY_LIMIT_PER_ADDRESS: '2', REGISTRATION_DAILY_LIMIT_PER_ADDRESS: '3', REGISTRATION_DAILY_LIMIT_PER_IPV6_48: '4'
    });
    const early = [NOON - 5 * HOUR, NOON - 4 * HOUR];
    expect(decide({ limits: raised, fromAddress: early })).toBeNull();
    expect(decide({ limits: raised, fromAddress: [NOON - 1000, NOON - 2000] })?.retryAfterSec).toBe(3598);
    expect(decide({ limits: raised, fromAddress: [...early, NOON - 3 * HOUR] })?.retryAfterSec).toBe(12 * 3600);
    expect(decide({ limits: raised, fromNetwork: 4 })?.error).toBe('registration_rate_limited');
    expect(readLimits({
      REGISTRATION_HOURLY_LIMIT_PER_ADDRESS: '0', REGISTRATION_DAILY_LIMIT_PER_ADDRESS: 'x', REGISTRATION_DAILY_LIMIT_PER_IPV6_48: ''
    })).toEqual(limits);
  });

  it('quarters the daily limit at 75% of the allowance and closes at 90%', () => {
    const used = (object: number) => ({ worker: 0, object, rows: 0 });
    expect(decide({ registrationsToday: 199, usage: used(74_999) })).toBeNull();
    expect(decide({ registrationsToday: 49, usage: used(75_000) })).toBeNull();
    expect(decide({ registrationsToday: 50, usage: used(75_000) })?.error).toBe('registration_budget');
    expect(decide({ registrationsToday: 0, usage: used(90_000) })?.error).toBe('registration_budget');
    expect(decide({ registrationsToday: 200, usage: used(90_000) })?.error).toBe('registration_daily_limit');
  });

  it('measures use by whichever allowance is nearer its end', () => {
    expect(usedPercent({ worker: 60_000, object: 10_000, rows: 0 }, limits)).toBe(60);
    expect(usedPercent({ worker: 10_000, object: 80_000, rows: 0 }, limits)).toBe(80);
    expect(usedPercent({ worker: 10_000, object: 10_000, rows: 90_000 }, limits)).toBe(90);
    expect(usedPercent({ worker: 10_000, object: 10_000, rows: 90_000 }, { ...limits, rowsPerDay: 1_000_000 })).toBe(10);
  });

  it('warns of each threshold once', () => {
    expect(warningsDue(49.9, 0)).toEqual([]);
    expect(warningsDue(80, 0)).toEqual([50, 75]);
    expect(warningsDue(89, 75)).toEqual([]);
    expect(warningsDue(120, 75)).toEqual([90]);
  });

  it('reads its vars, and falls back when one is not a usable number', () => {
    expect(readLimits({ REGISTRATION_DAILY_LIMIT: '900', DAILY_REQUEST_ALLOWANCE: '1000000', DAILY_ROWS_WRITTEN_ALLOWANCE: '2000000', ROUTE_DAILY_FRAME_LIMIT: '30000' }))
      .toEqual({ ...limits, registrationsPerDay: 900, requestsPerDay: 1_000_000, rowsPerDay: 2_000_000, framesPerRoutePerDay: 30_000 });
    expect(readLimits({ REGISTRATION_DAILY_LIMIT: 'lots', DAILY_REQUEST_ALLOWANCE: '0', DAILY_ROWS_WRITTEN_ALLOWANCE: '' }))
      .toEqual({ ...limits, registrationsPerDay: 200, requestsPerDay: 100_000, rowsPerDay: 100_000 });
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

  it('knows the /48 of an IPv6 address, and none for an IPv4 one', () => {
    expect(networkBucket('2001:db8:1:2::1')).toBe('2001:db8:1::/48');
    expect(networkBucket('2001:0DB8:0001:ffff::1')).toBe('2001:db8:1::/48');
    expect(networkBucket('2001:db8::1')).toBe('2001:db8:0::/48');
    for (const none of ['203.0.113.7', '::ffff:203.0.113.7', null]) expect(networkBucket(none)).toBeNull();
  });

  /** The counts after `times` handshakes at `now`, all of which must be allowed. */
  const taken = (counts: RouteCounts, channelId: string, times: number, now: number, role: 'desktop' | 'pair' | 'phone' = 'phone') => {
    for (let i = 0; i < times; i++) {
      const next = takeHandshake(counts, role, channelId, now);
      if (!next.ok) throw new Error(`refused at ${i}`);
      counts = next.counts;
    }
    return counts;
  };
  const refusedFor = (counts: RouteCounts, channelId: string, now: number, role: 'desktop' | 'pair' | 'phone' = 'phone') => {
    const next = takeHandshake(counts, role, channelId, now);
    return next.ok ? null : next.refusal.retryAfterSec;
  };

  it.each(['p1', '__proto__'])('counts the handshakes of channel %s by itself, and anew after a minute', (channelId) => {
    const full = taken(NO_COUNTS, channelId, ADMISSION.handshakes.phone.perMinute, NOON);
    expect(takeHandshake(full, 'phone', channelId, NOON + 15_000)).toEqual({
      ok: false, refusal: { status: 429, error: 'route_handshake_limit', retryAfterSec: 45 }
    });
    expect(refusedFor(full, 'p2', NOON + 15_000)).toBeNull();
    expect(refusedFor(full, 'desktop', NOON + 15_000, 'desktop')).toBeNull();
    expect(refusedFor(full, channelId, NOON + 60_000)).toBeNull();
  });

  it('caps the handshakes of a channel per UTC day', () => {
    let counts = NO_COUNTS;
    const { perMinute, perDay } = ADMISSION.handshakes.phone;
    for (let i = 0; i < perDay / perMinute; i++) counts = taken(counts, 'p1', perMinute, NOON + i * 60_000);
    expect(refusedFor(counts, 'p1', NOON + HOUR)).toBe(11 * 3600);
    expect(refusedFor(counts, 'p2', NOON + HOUR)).toBeNull();
    expect(refusedFor(counts, 'p1', NOON + 12 * HOUR)).toBeNull();
  });

  it('caps the phones of a route together per UTC day, so that new channels bring no more', () => {
    let counts = NO_COUNTS;
    const { perMinute, perDay } = ADMISSION.handshakes.phone;
    for (let p = 0; p < ADMISSION.phoneHandshakesPerDay / perDay; p++) {
      for (let i = 0; i < perDay / perMinute; i++) counts = taken(counts, `p${p}`, perMinute, NOON + i * 60_000);
    }
    expect(refusedFor(counts, 'new', NOON + HOUR)).toBe(11 * 3600);
    expect(refusedFor(counts, 'pair', NOON + HOUR, 'pair')).toBeNull();
    expect(refusedFor(counts, 'desktop', NOON + HOUR, 'desktop')).toBeNull();
  });

  it('keeps a full minute full over midnight', () => {
    const midnight = NOON + 12 * HOUR;
    const full = taken(NO_COUNTS, 'p1', ADMISSION.handshakes.phone.perMinute, midnight - 10_000);
    const other = taken(full, 'p2', 1, midnight + 1_000);
    expect(refusedFor(other, 'p1', midnight + 1_000)).toBe(49);
  });

  it('caps the changes of a route per UTC day', () => {
    let counts = NO_COUNTS;
    for (let i = 0; i < ADMISSION.routeChangesPerDay; i++) {
      const next = takeChange(counts, NOON);
      if (!next.ok) throw new Error('refused');
      counts = next.counts;
    }
    expect(takeChange(counts, NOON)).toEqual({
      ok: false, refusal: { status: 429, error: 'route_change_limit', retryAfterSec: 12 * 3600 }
    });
    expect(takeChange(counts, NOON + 12 * HOUR).ok).toBe(true);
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

  it('refuses the 41st in a day from one IPv6 /48, whichever /64 it comes from', async () => {
    at(NOON);
    const statuses = [];
    for (let i = 0; i < 40; i++) statuses.push((await register(`2001:db8:1:${i.toString(16)}::1`)).status);
    expect(statuses).toEqual(Array(40).fill(201));
    expect(await expectRefusal(await register('2001:db8:1:ff::1'), 429, 'registration_rate_limited')).toBe(12 * 3600);
    expect((await register('2001:db8:2:1::1')).status).toBe(201);
    at(NOON + 12 * HOUR);
    expect((await register('2001:db8:1:ff::1')).status).toBe(201);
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
  expect(res.status).toBe(401);
  const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
  await runInDurableObject(stub, (_instance, state) => {
    const tables = state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray();
    expect(tables).toEqual([]);
  });
});

describe('registration lifetime', () => {
  const DAY = 24 * HOUR;
  async function setUp() {
    at(NOON);
    const { routeId, desktopToken, expiresAt } =
      (await (await register()).json()) as { routeId: string; desktopToken: string; expiresAt: number };
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    const mint = (role: 'desktop' | 'pair' | 'phone', token = desktopToken, channelId?: string) =>
      SELF.fetch('https://relay.example.test/v1/tickets', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ routeId, role, channelId })
      });
    const row = () => runInDurableObject(stub, (_instance, state) =>
      state.storage.sql.exec<{ expires_at: number; updated_at: number }>('SELECT expires_at, updated_at FROM installation').one());
    const alarmAt = () => runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    const tables = () => runInDurableObject(stub, (_instance, state) =>
      state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray());
    return { routeId, desktopToken, expiresAt, stub, mint, row, alarmAt, tables };
  }

  it('keeps a desktop in use, and its phones, past 180 days', async () => {
    const { mint } = await setUp();
    const { renewalToken } = (await (await mint('phone', undefined, 'p1')).json()) as { renewalToken: string };
    for (const day of [150, 300, 450]) {
      at(NOON + day * DAY);
      expect((await mint('desktop')).status).toBe(200);
      expect((await mint('phone', renewalToken, 'p1')).status).toBe(200);
    }
  });

  it('extends the token at most once a day, and only for the desktop\'s own ticket', async () => {
    const { expiresAt, mint, row } = await setUp();
    at(NOON + DAY - 1);
    await mint('desktop');
    expect((await row()).expires_at).toBe(expiresAt);

    at(NOON + DAY);
    await mint('pair');
    await mint('phone', undefined, 'p1');
    await mint('desktop', 'x'.repeat(43));
    expect((await row()).expires_at).toBe(expiresAt);
    await Promise.all([mint('desktop'), mint('desktop')]);
    expect(await row()).toEqual({ expires_at: expiresAt + DAY, updated_at: NOON + DAY });

    at(NOON + 2 * DAY - 1);
    await mint('desktop');
    expect((await row()).expires_at).toBe(expiresAt + DAY);
  });

  it('does not bring back an expired token', async () => {
    const { expiresAt, mint, row } = await setUp();
    at(expiresAt);
    expect((await mint('desktop')).status).toBe(401);
    expect((await row()).expires_at).toBe(expiresAt);
  });

  it('deletes everything a day after the token expired', async () => {
    const { expiresAt, stub, mint, alarmAt, tables } = await setUp();
    await mint('phone', undefined, 'p1');
    expect(await alarmAt()).toBe(expiresAt + DAY);
    at(expiresAt + DAY);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await tables()).toEqual([]);
    expect(await alarmAt()).toBeNull();
    expect((await mint('desktop')).status).toBe(401);
    await evictDurableObject(stub);
    expect((await mint('desktop')).status).toBe(401);
    expect(await tables()).toEqual([]);
  });

  it('keeps a registration renewed since, by use or by a reset, and looks again after its new expiry', async () => {
    const { routeId, desktopToken, expiresAt, stub, mint, row, alarmAt } = await setUp();
    at(NOON + 100 * DAY);
    await mint('desktop');
    expect(await alarmAt()).toBe(expiresAt + DAY);
    at(expiresAt + DAY);
    await runDurableObjectAlarm(stub);
    expect(await alarmAt()).toBe(expiresAt + 101 * DAY);
    expect((await mint('desktop')).status).toBe(200);

    const res = await SELF.fetch(`https://relay.example.test/v1/reset?route=${routeId}`, {
      method: 'POST', headers: { Authorization: `Bearer ${desktopToken}` }
    });
    const renewed = (await res.json()) as { desktopToken: string; expiresAt: number };
    at(expiresAt + 101 * DAY);
    await runDurableObjectAlarm(stub);
    expect(await alarmAt()).toBe(renewed.expiresAt + DAY);
    expect((await row()).expires_at).toBe(renewed.expiresAt);
    expect((await mint('desktop', renewed.desktopToken)).status).toBe(200);
  });

  it('waits a week at a time while a socket is open, also one that slept', async () => {
    const { routeId, expiresAt, stub, mint, row, alarmAt, tables } = await setUp();
    const { ticket } = (await (await mint('desktop')).json()) as { ticket: string };
    const socket = (await SELF.fetch(`https://relay.example.test/v1/ws/desktop?route=${routeId}`, {
      headers: { Upgrade: 'websocket', Authorization: `Bearer ${ticket}` }
    })).webSocket!;
    socket.accept();

    at(expiresAt + DAY);
    await evictDurableObject(stub);
    await runDurableObjectAlarm(stub);
    expect(await alarmAt()).toBe(expiresAt + 8 * DAY);
    expect((await row()).expires_at).toBe(expiresAt);

    socket.close(1000);
    await vi.waitFor(async () => expect(await runInDurableObject(stub, (instance) => instance.getActiveChannels())).toEqual([]));
    at(expiresAt + 8 * DAY);
    await runDurableObjectAlarm(stub);
    expect(await tables()).toEqual([]);
  });
});

describe('per-route caps', () => {
  type Role = 'desktop' | 'pair' | 'phone';
  async function setUp() {
    const { routeId, desktopToken } = (await (await register()).json()) as { routeId: string; desktopToken: string };
    const auth = { Authorization: `Bearer ${desktopToken}` };
    const requestTicket = (role: Role, channelId?: string, renewalTokenHash?: string) =>
      SELF.fetch('https://relay.example.test/v1/tickets', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ routeId, role, channelId, renewalTokenHash })
      });
    const mint = async (role: Role, channelId?: string) =>
      ((await (await requestTicket(role, channelId)).json()) as { ticket: string }).ticket;
    // Held on to: a client socket that is collected as garbage closes.
    const held: Response[] = [];
    const connect = async (role: Role, ticket: string) => {
      const res = await SELF.fetch(`https://relay.example.test/v1/ws/${role === 'desktop' ? 'desktop' : 'phone'}?route=${routeId}`, {
        headers: {
          Upgrade: 'websocket',
          ...(role === 'desktop'
            ? { Authorization: `Bearer ${ticket}` }
            : { Origin: 'https://phone.example.test', 'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${ticket}` })
        }
      });
      // Not closing back leaves the replaced socket closing on the relay's side.
      res.webSocket?.accept();
      held.push(res);
      return res;
    };
    const revoke = (channelId: string) =>
      SELF.fetch(`https://relay.example.test/v1/channels/${channelId}/revoke?route=${routeId}`, { method: 'POST', headers: auth });
    const resetRoute = () => SELF.fetch(`https://relay.example.test/v1/reset?route=${routeId}`, { method: 'POST', headers: auth });
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    /** Rows written while `run` does its work, without the sampled reports. */
    const rowsWritten = async (run: () => Promise<unknown>) => {
      vi.spyOn(Math, 'random').mockReturnValue(0.99);
      let rows = 0;
      const spy = await runInDurableObject(stub, (_instance, state) => {
        const proto = Object.getPrototypeOf(state.storage.sql) as SqlStorage;
        const exec = proto.exec;
        return vi.spyOn(proto, 'exec').mockImplementation(function (this: SqlStorage, ...args: Parameters<SqlStorage['exec']>) {
          const cursor = exec.apply(this, args);
          rows += cursor.rowsWritten;
          return cursor;
        } as SqlStorage['exec']);
      });
      await run();
      spy.mockRestore();
      return rows;
    };
    const channelRows = () => runInDurableObject(stub, (_instance, state) =>
      state.storage.sql.exec('SELECT channel_id, revoked FROM channels ORDER BY channel_id').toArray());
    return { routeId, desktopToken, held, requestTicket, mint, connect, revoke, resetRoute, stub, rowsWritten, channelRows };
  }

  it('refuses the 21st desktop handshake in a minute, also after the object was evicted, but not a phone', async () => {
    at(NOON);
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
    at(NOON + 60_000);
    expect((await connect('desktop', desktop)).status).toBe(101);
  });

  it.each(['phone', 'pair'] as const)('a %s that never closes back keeps nobody out, and is held to its handshakes', async (role) => {
    at(NOON);
    const { mint, connect } = await setUp();
    const own = await mint(role, role === 'phone' ? 'p1' : undefined);
    const other = await mint(role === 'phone' ? 'pair' : 'phone', role === 'phone' ? undefined : 'p1');
    const desktop = await mint('desktop');
    // More than may be open at once: all but the newest are closing.
    for (let i = 0; i < ADMISSION.handshakes[role].perMinute; i++) expect((await connect(role, own)).status).toBe(101);
    await expectRefusal(await connect(role, own), 429, 'route_handshake_limit');
    expect((await connect(role === 'phone' ? 'pair' : 'phone', other)).status).toBe(101);
    for (let i = 0; i <= ADMISSION.channelSockets; i++) expect((await connect('desktop', desktop)).status).toBe(101);
  });

  it('counts the sockets of a channel that the relay has not closed', async () => {
    at(NOON);
    const { mint, connect, stub } = await setUp();
    const pair = await mint('pair');
    for (let i = 0; i < ADMISSION.channelSockets; i++) expect((await connect('pair', pair)).status).toBe(101);
    await runInDurableObject(stub, (_instance, state) => {
      for (const ws of state.getWebSockets('ch:pair')) ws.serializeAttachment({ ...ws.deserializeAttachment(), ended: undefined });
    });
    await expectRefusal(await connect('pair', pair), 429, 'route_socket_limit');
  });

  it('holds sockets that never close back to the handshakes of a day, whatever is revoked', async () => {
    at(NOON);
    const { mint, connect, revoke, resetRoute, stub } = await setUp();
    const { perMinute, perDay } = ADMISSION.handshakes.pair;
    // All of the day's but the last minute's: so many real sockets slow down every test after this one.
    await runInDurableObject(stub, (_instance, state) => {
      const counts = { ...NO_COUNTS, day: '2027-01-05', channels: [{ role: 'pair', channelId: 'pair', startedAt: NOON - HOUR, minute: 0, today: perDay - perMinute }] };
      state.storage.sql.exec('INSERT INTO counts (id, json) VALUES (1, ?)', JSON.stringify(counts));
    });
    const ticket = await mint('pair');
    for (let i = 0; i < perMinute; i++) expect((await connect('pair', ticket)).status).toBe(101);
    at(NOON + HOUR);
    expect(await expectRefusal(await connect('pair', await mint('pair')), 429, 'route_handshake_limit')).toBe(11 * 3600);
    expect((await revoke('pair')).status).toBe(200);
    expect(await expectRefusal(await connect('pair', await mint('pair')), 429, 'route_handshake_limit')).toBe(11 * 3600);
    expect(await runInDurableObject(stub, (_instance, state) => state.getWebSockets('ch:pair').length)).toBe(perMinute);
    expect((await resetRoute()).status).toBe(200);
  });

  it('writes one row for a handshake and none for a refused one', async () => {
    at(NOON);
    const { mint, connect, rowsWritten } = await setUp();
    const desktop = await mint('desktop');
    const once = async () => { (await connect('desktop', desktop)).webSocket?.close(1000); };
    expect(await rowsWritten(once)).toBe(1);
    expect(await rowsWritten(once)).toBe(1);
    for (let i = 2; i < 20; i++) await once();
    expect(await rowsWritten(once)).toBe(0);
  });

  it('writes nothing when an unknown or a revoked channel is revoked', async () => {
    const { mint, revoke, rowsWritten, channelRows } = await setUp();
    await mint('phone', 'p1');
    expect(await rowsWritten(() => revoke('p1'))).toBe(1);
    expect(await rowsWritten(async () => {
      expect((await revoke('p1')).status).toBe(200);
      expect((await revoke('nobody')).status).toBe(200);
    })).toBe(0);
    expect(await channelRows()).toEqual([{ channel_id: 'p1', revoked: 1 }]);
  });

  it('keeps the newest revoked channels only', async () => {
    at(NOON);
    const { requestTicket, revoke, channelRows } = await setUp();
    const over = ADMISSION.revokedChannelsKept + 2;
    for (let i = 0; i < over; i++) {
      at(NOON + i);
      const id = `c${String(i).padStart(2, '0')}`;
      expect((await requestTicket('phone', id)).status).toBe(200);
      expect((await revoke(id)).status).toBe(200);
    }
    const kept = (await channelRows()).map((row) => row.channel_id);
    expect(kept).toHaveLength(ADMISSION.revokedChannelsKept);
    expect(kept[0]).toBe('c02');
    expect((await requestTicket('phone', 'c02')).status).toBe(403);
  });

  it('caps new channels and new renewal hashes a day together, but never a revoke or a reset', async () => {
    at(NOON);
    const { requestTicket, revoke, resetRoute, rowsWritten } = await setUp();
    const hash = (i: number) => i.toString(16).padStart(64, '0');
    expect((await requestTicket('phone', 'p1', hash(0))).status).toBe(200);
    for (let i = 1; i < ADMISSION.routeChangesPerDay; i++) {
      expect((await requestTicket('phone', 'p1', hash(i))).status).toBe(200);
    }
    expect(await rowsWritten(async () => {
      expect(await expectRefusal(await requestTicket('phone', 'p1', hash(99)), 429, 'route_change_limit')).toBe(12 * 3600);
      await expectRefusal(await requestTicket('phone', 'p2'), 429, 'route_change_limit');
      // Nothing new to store.
      expect((await requestTicket('phone', 'p1', hash(ADMISSION.routeChangesPerDay - 1))).status).toBe(200);
    })).toBe(0);
    expect((await revoke('p1')).status).toBe(200);
    expect((await requestTicket('phone', 'p1')).status).toBe(403);
    expect((await resetRoute()).status).toBe(200);
  }, 30_000); // over 50 requests: slow on a busy machine

  it('caps resets a day by themselves, and they use up nothing of the changes', async () => {
    at(NOON);
    const { stub, routeId, desktopToken, requestTicket, rowsWritten } = await setUp();
    let token = desktopToken;
    const reset = async () => {
      const res = await SELF.fetch(`https://relay.example.test/v1/reset?route=${routeId}`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) token = ((await res.clone().json()) as { desktopToken: string }).desktopToken;
      return res;
    };
    expect((await requestTicket('phone', 'p1')).status).toBe(200);
    // Its count, the phone and the installation.
    expect(await rowsWritten(reset)).toBe(3);
    for (let i = 1; i < 50; i++) expect((await reset()).status).toBe(200);
    await evictDurableObject(stub);
    expect(await rowsWritten(async () => {
      expect(await expectRefusal(await reset(), 429, 'route_reset_limit')).toBe(12 * 3600);
    })).toBe(0);
    const counts = await runInDurableObject(stub, (_instance, state) =>
      JSON.parse(state.storage.sql.exec<{ json: string }>('SELECT json FROM counts').one().json) as RouteCounts);
    expect(counts).toMatchObject({ changes: 1, resets: 50 });
    at(NOON + 12 * HOUR);
    expect((await reset()).status).toBe(200);
  }, 30_000);
});

describe('daily frame cap', () => {
  type Role = 'desktop' | 'phone';
  const TICKETS = 'https://relay.example.test/v1/tickets';

  async function setUp(start = NOON) {
    let clock = start;
    at(clock);
    // Nothing is sampled, and a wake's countdown starts at 251.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { routeId, desktopToken } = (await (await register()).json()) as { routeId: string; desktopToken: string };
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    const auth = { Authorization: `Bearer ${desktopToken}` };
    const mint = (role: Role, token = desktopToken, headers = {}) => SELF.fetch(TICKETS, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ routeId, role, ...(role === 'phone' ? { channelId: 'p1' } : {}) })
    });
    const { renewalToken } = (await (await mint('phone')).json()) as { renewalToken: string };
    // Signed here: a capped route gives a phone no ticket, but one it already had must not get it in.
    const ticketFor = async (role: Role, epoch: number) =>
      (await signTicket(env.TICKET_SIGNING_KEY, { routeId, role, channelId: role === 'desktop' ? 'desktop' : 'p1', epoch })).ticket;
    const held: Response[] = [];
    const connect = async (role: Role, epoch = 1) => {
      const ticket = await ticketFor(role, epoch);
      const res = await SELF.fetch(`https://relay.example.test/v1/ws/${role}?route=${routeId}`, {
        headers: {
          Upgrade: 'websocket',
          ...(role === 'desktop'
            ? { Authorization: `Bearer ${ticket}` }
            : { Origin: 'https://phone.example.test', 'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${ticket}` })
        }
      });
      held.push(res);
      const closes: number[] = [];
      const received: unknown[] = [];
      // No close back: the relay's side stays closing.
      res.webSocket?.accept({ allowHalfOpen: true });
      res.webSocket?.addEventListener('close', (event) => { closes.push(event.code); });
      res.webSocket?.addEventListener('message', (event) => { received.push(event.data); });
      return { res, closes, received };
    };
    /** Frames of the desktop to a phone that isn't there, below its rate per second. */
    const frames = (count: number) => runInDurableObject(stub, async (instance, state) => {
      const [ws] = state.getWebSockets('ch:desktop');
      const frame = encodeRelayFrame({ channelId: 'gone', connection: 1, kind: 'data', payload: new Uint8Array(1) });
      for (let i = 0; i < count; i++) {
        if (i % 100 === 0) at((clock += 1000));
        await instance.webSocketMessage(ws, frame.slice().buffer as ArrayBuffer);
      }
    });
    const counted = () => runInDurableObject(stub, (_instance, state) =>
      (JSON.parse(state.storage.sql.exec<{ json: string }>('SELECT json FROM counts').one().json) as RouteCounts).frames);
    const post = (path: string) =>
      SELF.fetch(`https://relay.example.test/v1/${path}?route=${routeId}`, { method: 'POST', headers: auth });
    return { held, stub, mint, connect, frames, counted, post, renewalToken };
  }

  it('closes every socket of the route with 4029, and refuses new ones until 00:00 UTC', async () => {
    const { mint, connect, frames, counted, renewalToken } = await setUp();
    const desktop = await connect('desktop');
    const phone = await connect('phone');
    // The 40th count of 500 comes with frame 251 + 39 * 500.
    await frames(19_750);
    expect(await counted()).toBe(19_500);
    expect([desktop.closes, phone.closes]).toEqual([[], []]);
    await frames(1);
    expect(await counted()).toBe(20_000);
    await vi.waitFor(() => expect([desktop.closes, phone.closes]).toEqual([[4029], [4029]]));

    for (const role of ['desktop', 'phone'] as const) {
      const wait = await expectRefusal((await connect(role)).res, 429, 'route_frame_limit');
      expect(wait).toBe(Math.ceil((NOON + 12 * HOUR - Date.now()) / 1000));
    }
    const ticket = await mint('phone', renewalToken, { Origin: 'https://phone.example.test' });
    expect(ticket.headers.get('Access-Control-Allow-Origin')).toBe('https://phone.example.test');
    await expectRefusal(ticket, 429, 'route_frame_limit');
    // Only somebody with the phone's token learns of it.
    expect((await mint('phone', 'x'.repeat(43), { Origin: 'https://phone.example.test' })).status).toBe(401);
  });

  it('opens again the next day', async () => {
    const { mint, connect, frames, counted, renewalToken } = await setUp();
    await connect('desktop');
    await frames(20_000);
    await expectRefusal((await connect('desktop')).res, 429, 'route_frame_limit');
    at(NOON + 12 * HOUR);
    expect((await mint('phone', renewalToken)).status).toBe(200);
    expect((await connect('desktop')).res.status).toBe(101);
    expect(await counted()).toBe(0);
  });

  it('starts at nothing on a new day, with the sockets still open', async () => {
    const { connect, frames, counted } = await setUp(NOON + 12 * HOUR - 150_000);
    const desktop = await connect('desktop');
    await frames(14_900); // the last of them at one second to midnight
    expect(await counted()).toBe(15_000);
    await frames(15_000);
    expect(await counted()).toBe(15_000);
    expect(desktop.closes).toEqual([]);
  });

  it('keeps its count through sleep, and starts each wake at a random point of the 500', async () => {
    const { stub, connect, frames, counted } = await setUp();
    const desktop = await connect('desktop');
    await frames(250);
    expect(await counted()).toBe(0);
    await evictDurableObject(stub);
    vi.spyOn(Math, 'random').mockReturnValue(0.004); // the third frame counts
    await frames(2);
    expect(await counted()).toBe(0);
    await frames(1);
    expect(await counted()).toBe(500);
    await evictDurableObject(stub);
    vi.spyOn(Math, 'random').mockReturnValue(0.999); // the 500th
    await frames(499);
    expect(await counted()).toBe(500);
    await frames(18_500);
    expect(await counted()).toBe(19_000);
    await frames(501);
    await vi.waitFor(() => expect(desktop.closes).toEqual([4029]));
    await evictDurableObject(stub);
    await expectRefusal((await connect('desktop')).res, 429, 'route_frame_limit');
  });

  it('lets the desktop revoke and reset while capped, and a reset does not lift the cap', async () => {
    const { connect, frames, post, stub } = await setUp();
    await connect('desktop');
    await frames(20_000);
    expect((await post('channels/p1/revoke')).status).toBe(200);
    expect(await runInDurableObject(stub, (_instance, state) =>
      state.storage.sql.exec('SELECT channel_id, revoked FROM channels').toArray())).toEqual([{ channel_id: 'p1', revoked: 1 }]);
    expect((await post('reset')).status).toBe(200);
    await expectRefusal((await connect('desktop', 2)).res, 429, 'route_frame_limit');
  });

  it('leaves other routes alone', async () => {
    const capped = await setUp();
    await capped.connect('desktop');
    await capped.frames(20_000);
    const other = await setUp();
    expect((await other.connect('desktop')).res.status).toBe(101);
  });

  it.each(['awake', 'after a sleep'])('forwards nothing from a socket it closed, %s', async (when) => {
    const { stub, connect } = await setUp();
    const desktop = await connect('desktop');
    const phone = await connect('phone');
    phone.res.webSocket!.send(new Uint8Array([1]));
    await vi.waitFor(() => expect(desktop.received).toHaveLength(2)); // open, data
    phone.res.webSocket!.send('text');
    await vi.waitFor(() => expect(phone.closes).toEqual([1003]));
    await vi.waitFor(() => expect(desktop.received).toHaveLength(3)); // close
    if (when !== 'awake') await evictDurableObject(stub);
    const seen = await runInDurableObject(stub, (instance) => vi.spyOn(instance, 'webSocketMessage'));
    phone.res.webSocket!.send(new Uint8Array([2]));
    await vi.waitFor(() => expect(seen).toHaveBeenCalled());
    await runInDurableObject(stub, () => undefined);
    expect(desktop.received).toHaveLength(3);
  });
});

describe('daily use', () => {
  const capture = () => {
    const lines: Array<Record<string, unknown>> = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { lines.push(JSON.parse(String(line))); });
    return lines;
  };
  const usage = () => runInDurableObject(admission(), (_instance, state) =>
    state.storage.sql.exec('SELECT worker, object, rows FROM days').toArray()[0] ?? null);

  it('lets one request in 50 stand for the rest, and adds what the report itself costs', async () => {
    const health = 'https://relay.example.test/v1/health';
    vi.spyOn(Math, 'random').mockReturnValue(1 / ADMISSION.sampleEvery);
    await SELF.fetch(health);
    expect(await usage()).toBeNull();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await SELF.fetch(health);
    await vi.waitFor(async () => expect(await usage()).toEqual({ worker: 50, object: 1, rows: 2 }));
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
    const report = (worker: number) => admission().report({ worker, object: 0, rows: 0 });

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

  it('warns and closes registration on rows written alone', async () => {
    at(NOON);
    const lines = capture();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await admission().report({ worker: 0, object: 0, rows: 90_000 });
    expect(lines).toEqual([50, 75, 90].map((percent) => ({
      ts: NOON, event: 'budget_warning', percent, workerRequests: 0, objectRequests: 1, rowsWritten: 90_002
    })));
    await expectRefusal(await register(), 503, 'registration_budget');
  });

  it('counts the rows it writes itself for a registration', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    await register();
    const first = (await usage())!.rows as number;
    await register();
    expect((await usage())!.rows).toBe(first + 3);
  });

  it('lets one row in 50 that an installation writes stand for the rest', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const { routeId, desktopToken } = (await (await register()).json()) as { routeId: string; desktopToken: string };
    const stub = env.INSTALLATION.get(env.INSTALLATION.idFromName(`route:${routeId}`));
    const newPhone = (channelId: string) => stub.fetch('https://do.internal/internal/tickets', {
      method: 'POST', body: JSON.stringify({ routeId, role: 'phone', channelId, token: desktopToken })
    });
    const before = (await usage())!;
    // Two rows, one by one: the count and the channel. The request itself is not sampled at 1 in 50.
    vi.spyOn(Math, 'random').mockReturnValue(1 / ADMISSION.sampleEvery);
    expect((await newPhone('p1')).status).toBe(200);
    expect(await usage()).toEqual(before);
    vi.spyOn(Math, 'random').mockReturnValueOnce(1 / ADMISSION.sampleEvery).mockReturnValue(0);
    expect((await newPhone('p2')).status).toBe(200);
    await vi.waitFor(async () => expect(await usage()).toEqual({
      worker: before.worker, object: (before.object as number) + 2, rows: (before.rows as number) + 102
    }));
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
