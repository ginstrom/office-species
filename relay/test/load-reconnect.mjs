/**
 * Reconnect storm: desktops and phones connected, all dropped at once as in a deploy, and each coming
 * back after the waits its real client would use. By default against the stand-in in this process, which
 * decides by the Worker's policy but is not the Worker. Exits 1 if a check fails.
 *
 *   node test/load-reconnect.mjs [--desktops 40] [--phones 2] [--deadline 45]
 *   node test/load-reconnect.mjs --origin https://relay-staging.officespecies.com [--pwa-origin https://...]
 */
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import { startStandinRelay } from '../local/standin.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const loadTs = createRequire(import.meta.url)(path.join(repoRoot, 'test', 'load-ts.cjs'));
const desktopBackoff = loadTs('src/main/phone/relayClient.ts').computeJitteredBackoffMs;
const phoneBackoff = loadTs('src/shared/phoneClient/connection.ts').computeJitteredBackoffMs;
const { ADMISSION } = loadTs('relay/src/admission.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { PAIR_CHANNEL_ID, RELAY_SUBPROTOCOL } = loadTs('src/shared/phone/relayProtocol.ts');

const REQUEST_TIMEOUT_MS = 10_000;

const { values } = parseArgs({
  options: {
    origin: { type: 'string' },
    'pwa-origin': { type: 'string', default: 'https://phone-staging.officespecies.com' },
    desktops: { type: 'string' },
    phones: { type: 'string', default: '2' },
    deadline: { type: 'string', default: '45' }
  }
});
const local = values.origin === undefined;
const desktops = Number(values.desktops ?? (local ? 40 : ADMISSION.registrationsPerHour));
const phones = Number(values.phones);
const deadlineMs = Number(values.deadline) * 1000;
if (
  !Number.isInteger(desktops) || desktops < 1 ||
  !Number.isInteger(phones) || phones < 0 || phones > PHONE_LIMITS.phones ||
  !(deadlineMs > 0)
) {
  console.error(`--desktops takes 1 or more, --phones 0 to ${PHONE_LIMITS.phones}, --deadline seconds`);
  process.exit(2);
}

const failures = [];
function check(ok, what) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
}

/** Refusals of the phase under way, by "status code". */
let refusals = new Map();
function countRefusal(code) {
  refusals.set(code, (refusals.get(code) ?? 0) + 1);
}
function takeRefusals() {
  const taken = refusals;
  refusals = new Map();
  return taken;
}
const listed = (counts) => [...counts].map(([code, n]) => `${code} x${n}`).join(', ') || 'none';

/** Every socket opened, so that the end can drop whatever a phase left behind. */
const sockets = new Set();

function relayAt(origin, pwaOrigin, spoofAddresses) {
  let addresses = 0;
  /** An address of its own each time, which only the stand-in believes. */
  const nextAddress = () => `10.${(addresses >> 16) & 255}.${(addresses >> 8) & 255}.${addresses++ & 255}`;

  async function post(pathname, headers, body) {
    try {
      const res = await fetch(`${origin}${pathname}`, {
        method: 'POST',
        headers,
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) countRefusal(`${res.status} ${json.error ?? 'unknown'}`);
      return { ok: res.ok, status: res.status, json, retryAfter: Number(res.headers.get('retry-after')) };
    } catch (error) {
      countRefusal(`no answer (${error.cause?.code ?? error.name})`);
      return { ok: false, status: 0, json: {}, retryAfter: 0 };
    }
  }

  const register = (address = nextAddress()) =>
    post('/v1/register', spoofAddresses ? { 'CF-Connecting-IP': address } : {});

  /** `as` is the desktop (its registration) or a phone (its channel and renewal token). */
  const mint = (route, role, as, channelId) =>
    post(
      '/v1/tickets',
      {
        Authorization: `Bearer ${as.token}`,
        'Content-Type': 'application/json',
        ...(as.phone ? { Origin: pwaOrigin } : {})
      },
      { routeId: route.routeId, role, channelId }
    );

  /** The open socket, or null with the refusal counted. */
  function open(route, role, ticket) {
    const base = `${origin.replace(/^http/, 'ws')}/v1/ws/${role === 'desktop' ? 'desktop' : 'phone'}?route=${route.routeId}`;
    const options = { handshakeTimeout: REQUEST_TIMEOUT_MS };
    const ws = role === 'desktop'
      ? new WebSocket(base, { ...options, headers: { Authorization: `Bearer ${ticket}` } })
      : new WebSocket(base, [RELAY_SUBPROTOCOL, `ticket.${ticket}`], { ...options, headers: { Origin: pwaOrigin } });
    return new Promise((resolve) => {
      ws.on('open', () => {
        sockets.add(ws);
        resolve(ws);
      });
      ws.on('unexpected-response', (req, res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          let error = 'unknown';
          try { error = JSON.parse(body).error ?? error; } catch { /* not the relay's answer */ }
          countRefusal(`${res.statusCode} ${error}`);
          req.destroy();
          resolve(null);
        });
      });
      ws.on('error', (error) => {
        countRefusal(`no answer (${error.code ?? error.message})`);
        resolve(null);
      });
    });
  }

  /** A registered desktop, or null. */
  async function desktop(address) {
    const { ok, json } = await register(address);
    return ok ? { routeId: json.routeId, token: json.desktopToken } : null;
  }

  return { register, desktop, mint, open, nextAddress };
}

/** What a client does to connect: a fresh ticket, then the socket. */
async function connect(relay, client) {
  const minted = await relay.mint(client.route, client.role, client.as, client.channelId);
  return minted.ok ? relay.open(client.route, client.role, minted.json.ticket) : null;
}

async function registerClients(relay) {
  const clients = [];
  await Promise.all(Array.from({ length: desktops }, async () => {
    const route = await relay.desktop();
    if (!route) return;
    clients.push({ route, role: 'desktop', as: route, backoff: desktopBackoff });
    for (let i = 1; i <= phones; i++) {
      const channelId = `phone-${i}`;
      const paired = await relay.mint(route, 'phone', route, channelId);
      if (!paired.ok) continue;
      const as = { token: paired.json.renewalToken, phone: true };
      clients.push({ route, role: 'phone', channelId, as, backoff: phoneBackoff });
    }
  }));
  return clients;
}

async function storm(relay, standin) {
  console.log(`\nReconnect storm: ${desktops} desktops, ${phones} phones each`);
  const clients = await registerClients(relay);
  await Promise.all(clients.map(async (client) => { client.ws = await connect(relay, client); }));
  const expected = desktops * (1 + phones);
  const connected = clients.filter((c) => c.ws).length;
  check(connected === expected, `${connected}/${expected} connected before the drop; refusals: ${listed(takeRefusals())}`);

  const live = clients.filter((c) => c.ws);
  const closed = live.map((c) => once(c.ws, 'close'));
  const droppedAt = performance.now();
  const back = live.map(async (client, i) => {
    await closed[i];
    for (let attempt = 0; ; ) {
      const wait = client.backoff(attempt++);
      if (performance.now() - droppedAt + wait > deadlineMs) return null;
      await sleep(wait);
      client.ws = await connect(relay, client);
      if (client.ws) return { ms: performance.now() - droppedAt, attempts: attempt };
    }
  });
  if (standin) {
    standin.forceClose('desktop');
    standin.forceClose('phone');
  } else {
    for (const client of live) client.ws.terminate();
  }

  const results = await Promise.all(back);
  const returned = results.filter(Boolean).sort((a, b) => a.ms - b.ms);
  const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;
  if (returned.length) {
    console.log(
      `  back after: half ${seconds(returned[Math.floor((returned.length - 1) / 2)].ms)}, ` +
      `all ${seconds(returned.at(-1).ms)}; most attempts by one client: ${Math.max(...returned.map((r) => r.attempts))}`
    );
  }
  const during = takeRefusals();
  console.log(`  refusals during the reconnect: ${listed(during)}`);
  check(returned.length === live.length && live.length > 0, `${returned.length}/${live.length} back within ${values.deadline} s`);
  check(during.size === 0, 'no limit refused a client that was only coming back');
  if (standin) {
    const held = standin.stats().activeConnections;
    check(held === expected, `the relay holds ${held}/${expected} connections`);
  }
  return clients;
}

/** Opens sockets on one ticket until one is refused. */
async function openUntilRefused(relay, route, role, ticket, { stall = false, whileFull } = {}) {
  takeRefusals();
  const opened = [];
  for (let i = 0; i <= 100; i++) {
    const ws = await relay.open(route, role, ticket);
    if (!ws) break;
    // A socket that stops reading never answers the close, so it stays closing on the relay's side.
    if (stall) ws.pause();
    opened.push(ws);
  }
  const refused = [...takeRefusals().keys()].join(', ') || 'nothing';
  await whileFull?.();
  for (const ws of opened) ws.terminate();
  return { accepted: opened.length, refused };
}

async function capHeld(relay, route, { what, role, channelId, limit, error, stall, whileFull }) {
  const minted = route && (await relay.mint(route, role, route, channelId));
  if (!minted?.ok) return check(false, `${what}: no ticket (${listed(takeRefusals())})`);
  const { accepted, refused } = await openUntilRefused(relay, route, role, minted.json.ticket, { stall, whileFull });
  // A route that has been in use has some of its allowance spent already.
  const held = local ? accepted === limit : accepted <= limit;
  check(held && refused === `429 ${error}`, `${what}: ${accepted} accepted (limit ${limit}), then ${refused}`);
}

async function caps(relay, clients) {
  console.log('\nCaps');
  const used = clients.filter((c) => c.role === 'desktop').map((c) => c.route);
  const routeFor = async (i) => (local ? relay.desktop() : used[i % used.length]);

  const address = relay.nextAddress();
  const spent = local ? 0 : used.length;
  takeRefusals();
  if (local || spent >= ADMISSION.registrationsPerHour) {
    for (let i = spent; i < ADMISSION.registrationsPerHour; i++) await relay.register(address);
    const over = await relay.register(address);
    check(
      over.status === 429 && over.json.error === 'registration_rate_limited' && over.retryAfter > 0,
      `registrations from one address: refused after ${ADMISSION.registrationsPerHour} in an hour (${over.status} ${over.json.error}, retry after ${over.retryAfter} s)`
    );
  } else {
    console.log('  skip registrations per address: needs --desktops 5');
  }

  await capHeld(relay, await routeFor(0), {
    what: 'desktop handshakes per route per minute', role: 'desktop',
    limit: ADMISSION.handshakes.desktop.perMinute, error: 'route_handshake_limit'
  });
  await capHeld(relay, await routeFor(1), {
    what: 'pairing handshakes per route per minute', role: 'pair', channelId: PAIR_CHANNEL_ID,
    limit: ADMISSION.handshakes.pair.perMinute, error: 'route_handshake_limit'
  });
  const stalled = await routeFor(2);
  await capHeld(relay, stalled, {
    what: 'pairing handshakes per minute, with sockets that never close back', role: 'pair', channelId: PAIR_CHANNEL_ID,
    limit: ADMISSION.handshakes.pair.perMinute, error: 'route_handshake_limit', stall: true,
    whileFull: async () => {
      const ws = await connect(relay, { route: stalled, role: 'desktop', as: stalled });
      check(Boolean(ws), 'a desktop connects while pairing is held to its limit');
      ws?.terminate();
    }
  });
  takeRefusals();
}

/** A stand-in of its own with small limits, closed again afterwards. */
async function withStandin(limits, run) {
  const warnings = [];
  const standin = await startStandinRelay({
    limits,
    onLog: (line) => {
      const entry = JSON.parse(line);
      if (entry.event === 'budget_warning') warnings.push(entry.percent);
    }
  });
  try {
    await run(relayAt(standin.relayOrigin, undefined, true), standin, warnings);
  } finally {
    await standin.close();
  }
}

/** Spends Worker requests until the warning for `percent` is logged. */
async function useUntilWarned(standin, warnings, percent) {
  for (let i = 0; i < 1000 && !warnings.includes(percent); i++) {
    await (await fetch(`${standin.relayOrigin}/v1/health`)).arrayBuffer();
  }
  check(warnings.includes(percent), `warned at ${percent}%`);
}

async function budget() {
  console.log('\nBudget (200 requests a day, 16 registrations a day)');
  const limits = { registrationsPerDay: 16, requestsPerDay: 200 };
  const registered = async (relay) => (await relay.register()).status === 201;
  const refusedWith = async (relay, error, what) => {
    const res = await relay.register();
    check(res.status === 503 && res.json.error === error, `${what}: ${res.status} ${res.json.error ?? ''}`);
  };

  await withStandin(limits, async (relay, standin, warnings) => {
    check(await registered(relay), 'registration open at the start');
    await useUntilWarned(standin, warnings, 50);
    check(await registered(relay), 'registration open at 50%');
    await useUntilWarned(standin, warnings, 75);
    const quarter = limits.registrationsPerDay / 4;
    let count = 2;
    while (count < quarter && (await registered(relay))) count++;
    check(count === quarter, `at 75% registration goes on up to a quarter of the daily limit (${count})`);
    await refusedWith(relay, 'registration_budget', 'at 75% the next one is throttled');
    await useUntilWarned(standin, warnings, 90);
    check(warnings.join() === ADMISSION.warnAtPercent.join(), `each warning logged once: ${warnings.join(', ')}`);
  });

  await withStandin(limits, async (relay, standin, warnings) => {
    const route = await relay.desktop();
    await useUntilWarned(standin, warnings, 90);
    await refusedWith(relay, 'registration_budget', 'at 90% registration is closed');
    const ws = route && (await connect(relay, { route, role: 'desktop', as: route }));
    check(Boolean(ws), 'at 90% a registered desktop still connects');
    ws?.terminate();
  });

  await withStandin({ registrationsPerDay: 3 }, async (relay) => {
    for (let i = 0; i < 3; i++) await relay.register();
    await refusedWith(relay, 'registration_daily_limit', 'the daily registration limit holds');
  });
  takeRefusals();
}

const started = performance.now();
let standin = null;
if (local) {
  // Room for the storm and the cap probes' own routes.
  standin = await startStandinRelay({ limits: { registrationsPerDay: desktops + 100 } });
  console.log(`Target: local stand-in ${standin.relayOrigin}`);
} else {
  console.log(`Target: ${values.origin}`);
  console.warn(
    `WARNING: a deployed relay allows ${ADMISSION.registrationsPerHour} registrations an hour per address ` +
    `(${ADMISSION.registrationsPerAddressPerDay} a day), so this machine can register ${ADMISSION.registrationsPerHour} ` +
    'desktops. This run spends them, and counts against the day\'s limits. Use staging, not production.'
  );
}
try {
  const relay = relayAt(
    local ? standin.relayOrigin : new URL(values.origin).origin,
    local ? 'http://127.0.0.1:8788' : values['pwa-origin'],
    local
  );
  const clients = await storm(relay, standin);
  if (clients.length) await caps(relay, clients);
  if (local) await budget();
  else console.log('\nBudget: not run. Its warnings are only in the Worker\'s logs, and reaching them spends the day.');
} finally {
  for (const ws of sockets) ws.terminate();
  await standin?.close();
}

console.log(`\n${failures.length ? `${failures.length} check(s) failed` : 'All checks passed'} in ${((performance.now() - started) / 1000).toFixed(1)} s`);
// Not exitCode: against a deployed relay the process stayed alive for minutes after its last check.
process.exit(failures.length ? 1 : 0);
