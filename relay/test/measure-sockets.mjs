/**
 * Two questions about the sockets of a relay, asked from outside. By default of the stand-in in this process.
 * Exits 1 if one could not be answered.
 *
 * 1. Does `bufferedAmount` work there? A phone that doesn't read is sent far more than `relayPendingBytes`. Where it
 *    works, the relay closes that phone as a slow consumer. A phone that reads gets as much, and stays.
 * 2. Is a socket dropped when its client never answers Close? The relay closes two phones: one answers, one doesn't.
 *    A third is never closed and is as quiet, which tells a drop for the missing answer from one for the silence.
 *
 *   node test/measure-sockets.mjs [--megabytes 48] [--wait 45]
 *   node test/measure-sockets.mjs --origin https://relay-staging.officespecies.com --wait 300
 */
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import { startStandinRelay } from '../local/standin.mjs';

const loadTs = createRequire(import.meta.url)('../../test/load-ts.cjs');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { RELAY_SUBPROTOCOL, decodeRelayFrame, encodeRelayFrame } = loadTs('src/shared/phone/relayProtocol.ts');

const TIMEOUT_MS = 10_000;
/** As fast as the desktop sends: 32 frames in 200 ms, for both phones together. */
const PACE_FRAMES = 32;
const PACE_MS = 200;
const PART_BYTES = 65_000;
/** How long a phone that reads again has to get to its Close, behind all that waited. */
const CATCH_UP_MS = 30_000;

const { values } = parseArgs({
  options: { origin: { type: 'string' }, megabytes: { type: 'string', default: '48' }, wait: { type: 'string', default: '45' } }
});
const megabytes = Number(values.megabytes);
const waitMs = Number(values.wait) * 1000;
// Over 100 MB one phone's frames for the day, and the memory of the relay's object, come near their end.
if (!(megabytes >= 4 && megabytes <= 100) || !(waitMs > 0)) {
  console.error('--megabytes takes 4 to 100, --wait seconds');
  process.exit(2);
}

const started = performance.now();
const standin = values.origin === undefined ? await startStandinRelay() : null;
const origin = standin ? standin.relayOrigin : new URL(values.origin).origin;
console.log(`Target: ${standin ? 'local stand-in ' : ''}${origin}`);
if (!standin) console.warn('This uses one of the 5 registrations an hour that this address has, and counts against the day\'s limits. Use staging, not production.');

async function post(path, token, body) {
  const res = await fetch(origin + path, {
    method: 'POST',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path.split('?')[0].replace(/channels\/[^/]+/, 'channels/…')} answered ${res.status} ${json.error ?? ''}`);
  return json;
}

const { routeId, desktopToken } = await post('/v1/register');
const ticketFor = async (role, channelId) => (await post('/v1/tickets', desktopToken, { routeId, role, channelId })).ticket;
const phonePath = `/v1/ws/phone?route=${routeId}`;
const newChannel = () => randomBytes(16).toString('base64url');

const desktop = new WebSocket(`${origin.replace(/^http/, 'ws')}/v1/ws/desktop?route=${routeId}`, {
  headers: { Authorization: `Bearer ${await ticketFor('desktop', 'desktop')}` }, handshakeTimeout: TIMEOUT_MS
});
/** What the relay told the desktop of each channel. */
const told = new Map();
let desktopClosed = null;
desktop.on('message', (data, isBinary) => {
  const frame = isBinary && decodeRelayFrame(new Uint8Array(data));
  if (!frame) return;
  if (frame.kind === 'open') told.set(frame.channelId, { connection: frame.connection, closed: false });
  else if (frame.kind === 'close' && told.has(frame.channelId)) told.get(frame.channelId).closed = true;
});
desktop.on('close', (code, reason) => { desktopClosed = `${code} ${reason}`; });
desktop.on('error', () => {});
await once(desktop, 'open');

async function until(check, ms) {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) return false;
    await sleep(20);
  }
  return true;
}

async function connected(channelId) {
  if (!await until(() => told.has(channelId), TIMEOUT_MS)) throw new Error('the desktop did not hear of a phone');
}

async function phone() {
  const channelId = newChannel();
  const ws = new WebSocket(origin.replace(/^http/, 'ws') + phonePath, [RELAY_SUBPROTOCOL, `ticket.${await ticketFor('phone', channelId)}`], { handshakeTimeout: TIMEOUT_MS });
  const p = { channelId, ws, received: 0, closed: null };
  ws.on('message', (data) => { p.received += data.byteLength; });
  ws.on('close', (code, reason) => { p.closed = { code, reason: reason.toString('utf8') }; });
  ws.on('error', () => {});
  await once(ws, 'open');
  await connected(channelId);
  return p;
}

/** A phone without a WebSocket library, so that nothing answers for it. */
async function bareSocket() {
  const channelId = newChannel();
  const ticket = await ticketFor('phone', channelId);
  const socket = await new Promise((resolve, reject) => {
    const req = (origin.startsWith('https') ? https : http).request(origin + phonePath, {
      agent: false,
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'), 'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, ticket.${ticket}`
      },
      timeout: TIMEOUT_MS
    });
    req.on('upgrade', (_res, s) => resolve(s));
    req.on('response', (res) => reject(new Error(`a phone was answered ${res.statusCode}`)));
    req.on('timeout', () => req.destroy(new Error('a phone got no answer')));
    req.on('error', reject);
    req.end();
  });
  socket.setTimeout(0);
  const b = { channelId, socket, closeAt: null, droppedAt: null };
  const dropped = () => { b.droppedAt ??= performance.now(); };
  // Nothing but a Close is sent to it: a frame whose first byte is 0x88.
  socket.on('data', (data) => { if (data[0] === 0x88) b.closeAt ??= performance.now(); });
  socket.on('end', dropped);
  socket.on('close', dropped);
  socket.on('error', dropped);
  await connected(channelId);
  return b;
}

const revoke = ({ channelId }) => post(`/v1/channels/${channelId}/revoke?route=${routeId}`, desktopToken);
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

async function measureBuffered(slow, reader) {
  slow.ws.pause();
  const payload = new Uint8Array(PART_BYTES);
  const frames = Math.ceil((megabytes * 1e6) / PART_BYTES);
  let sent = 0;
  const gone = () => told.get(slow.channelId).closed;
  while (sent < frames && !gone() && !desktopClosed) {
    const next = sleep(PACE_MS);
    for (let i = 0; i < PACE_FRAMES / 2 && sent < frames; i++, sent++) {
      for (const { channelId } of [slow, reader]) {
        desktop.send(encodeRelayFrame({ channelId, connection: told.get(channelId).connection, kind: 'data', payload }));
      }
    }
    await next;
    // At the pace this network takes.
    await until(() => desktop.bufferedAmount < 1e6 || desktopClosed, CATCH_UP_MS);
  }
  const all = sent * PART_BYTES;
  const readAll = await until(() => reader.received === all || reader.closed, CATCH_UP_MS) && reader.received === all;
  const closedByThen = gone();
  slow.ws.resume();
  if (closedByThen) await until(() => slow.closed, CATCH_UP_MS);
  else await until(() => slow.received === all || slow.closed, CATCH_UP_MS);

  console.log('\n1. bufferedAmount');
  console.log(`  a phone that read nothing was sent ${mb(all)}: ${closedByThen ? 'the relay closed it' : 'the relay kept it'}${slow.closed ? `, code ${slow.closed.code} "${slow.closed.reason}"` : ''}`);
  console.log(`  a phone that read was sent as much: ${readAll && !reader.closed ? 'it got all of it, and stayed' : `it got ${mb(reader.received)}${reader.closed ? `, and was closed with ${reader.closed.code}` : ''}`}`);
  if (desktopClosed || !readAll || reader.closed) return 'unclear: the phone that read, or the desktop, was cut off too';
  if (slow.closed?.code === 1008 && slow.closed.reason === 'slow consumer') return `works: the relay closes a phone with over ${mb(PHONE_LIMITS.relayPendingBytes)} unread`;
  if (!closedByThen) return `does nothing: ${mb(all)} unread, and the phone is still connected`;
  return 'unclear: the phone was closed, but not as a slow consumer';
}

async function measureClose(mute, quiet, answering) {
  await Promise.all([revoke(mute), revoke(answering)]);
  const answered = await until(() => answering.closed, TIMEOUT_MS);
  await until(() => mute.droppedAt !== null, waitMs);

  console.log('\n2. A client that never answers Close');
  console.log(`  the one that answers: ${answered ? `closed with ${answering.closed.code}` : 'never closed'}`);
  console.log(`  the one that doesn't: ${mute.closeAt === null ? 'got no Close' : 'got a Close'}, ${mute.droppedAt === null ? `still connected after ${seconds(waitMs)}` : 'dropped'}`);
  console.log(`  one that got no Close and says nothing: ${quiet.droppedAt === null ? 'still connected' : 'dropped too'}`);
  if (mute.closeAt === null || !answered) return 'unclear: the relay did not close them';
  if (mute.droppedAt === null) return `not dropped within ${seconds(waitMs)}`;
  if (quiet.droppedAt !== null) return 'unclear: dropped, but so was the one that got no Close';
  return `dropped ${seconds(mute.droppedAt - mute.closeAt)} after the Close`;
}

const sockets = [];
let results;
try {
  const made = await Promise.all([phone(), phone(), phone(), bareSocket(), bareSocket()]);
  const [slow, reader, answering, mute, quiet] = made;
  sockets.push(...made);
  // Each has its own sockets, so they can be measured at the same time.
  results = await Promise.all([measureBuffered(slow, reader), measureClose(mute, quiet, answering)]);
} finally {
  for (const { ws, socket } of sockets) (ws ?? { terminate: () => socket.destroy() }).terminate();
  desktop.terminate();
  // Leaves nothing behind on a deployed relay.
  await post(`/v1/reset?route=${routeId}`, desktopToken).catch((error) => console.warn(`The route was not reset: ${error.message}`));
  await standin?.close();
}
console.log(`\nbufferedAmount ${results[0]}.\nA socket whose client never answers Close: ${results[1]}.`);
console.log(`Took ${seconds(performance.now() - started)}`);
process.exit(results.some((r) => r.startsWith('unclear')) ? 1 : 0);
