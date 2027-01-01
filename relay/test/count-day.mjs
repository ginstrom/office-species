/**
 * What one phone uses in a day: it opens the app 50 times on a 700 KB office, and gets 200 changes. The real desktop
 * and phone code talk through the stand-in on this machine, and count what the relay counts for that phone: each
 * binary frame, both ways. The day passes on a clock of its own. Exits 1 if the day takes more than the relay allows.
 *
 *   node test/count-day.mjs [--openings 50] [--office 700000] [--updates 200] [--update 8000]
 */
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import { startStandinRelay } from '../local/standin.mjs';

const require = createRequire(import.meta.url);
const loadTs = require('../../test/load-ts.cjs');
const { b64u, bytesOf, desktopEnd, fakeClock, memoryStorage, snapshot } = require('../../test/phone-parts.cjs');
const { pairPhone } = require('../../test/phone-pairing.cjs');
const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const { ADMISSION } = loadTs('relay/src/admission.ts');

const PAGE_ORIGIN = 'https://phone-staging.officespecies.com';
const DAY_MS = 24 * 3_600_000;

const { values } = parseArgs({
  options: {
    openings: { type: 'string', default: '50' },
    office: { type: 'string', default: '700000' },
    updates: { type: 'string', default: '200' },
    update: { type: 'string', default: '8000' }
  }
});
const openings = Number(values.openings);
const officeBytes = Number(values.office);
const updates = Number(values.updates);
const updateBytes = Number(values.update);
if (![openings, officeBytes, updates, updateBytes].every((n) => Number.isInteger(n) && n > 0)) {
  console.error('--openings, --office, --updates and --update take whole numbers of 1 or more');
  process.exit(2);
}

const started = performance.now();
const cleanups = [];
const owner = { after: (fn) => cleanups.push(fn) };
const clock = fakeClock();
// The stand-in lives through the same day, with its limits by the minute.
Date.now = clock.now;
const relay = await startStandinRelay();
cleanups.push(() => relay.close());

/** Time passes for the desktop and the phone as fast as their messages arrive. */
async function until(what, check) {
  for (let i = 0; !check(); i++) {
    if (i === 2_000) throw new Error(`waited in vain: ${what}`);
    await clock.advance(5);
    await sleep(1);
  }
}

const used = { toPhone: { frames: 0, bytes: 0 }, fromPhone: { frames: 0, bytes: 0 } };
const total = () => used.toPhone.frames + used.fromPhone.frames;
function count(way, bytes) {
  way.frames++;
  way.bytes += bytes;
}

/** The phone's socket, counted. */
function socket(url, protocols) {
  const ws = new WebSocket(url, protocols);
  const link = {
    binaryType: 'arraybuffer',
    get protocol() { return ws.protocol; },
    send(data) {
      if (ws.readyState !== WebSocket.OPEN) return;
      // The relay answers the connection check without counting it.
      if (typeof data !== 'string') count(used.fromPhone, data.byteLength);
      ws.send(data);
    },
    close(code, reason) { ws.close(code, reason); }
  };
  ws.on('open', () => link.onopen?.());
  ws.on('message', (data, isBinary) => {
    if (isBinary) count(used.toPhone, data.byteLength);
    link.onmessage?.({ data: isBinary ? new Uint8Array(data) : data.toString('utf8') });
  });
  ws.on('close', (code, reason) => link.onclose?.({ code, reason: reason.toString('utf8') }));
  ws.on('error', (error) => link.onerror?.(error));
  cleanups.push(() => ws.terminate());
  return link;
}

let failed = false;
try {
  await noise.readyNoise();
  const office = snapshot();
  office.office.name = 'x'.repeat(officeBytes - bytesOf(JSON.stringify(office)) + office.office.name.length);
  const { store, sessions, client } = desktopEnd(owner, { clock, fetch, snapshotFor: () => ({ n: 0, snapshot: office }) });
  const registered = await client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: PAGE_ORIGIN });
  if (!registered.ok) throw new Error(`the desktop could not register: ${registered.error}`);
  const keys = store.keys().relay;

  // A phone that is let in already, as both ends remember it.
  const phoneKeys = noise.generateStaticKeyPair();
  const device = pairPhone(store, 'Phone', { publicKey: b64u(phoneKeys.publicKey) });
  const minted = await (await fetch(`${relay.relayOrigin}/v1/tickets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${keys.desktopToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId: keys.routeId, role: 'phone', channelId: device.channelId })
  })).json();
  await client.start();
  await until('the desktop is connected', () => client.status() === 'connected');

  const phone = new PhoneConnection({
    socket, fetch, clock, origin: PAGE_ORIGIN, relayOrigin: relay.relayOrigin, kind: 'ios', defaultLang: 'en', random: () => 0.5,
    allowInsecureLocalhost: true, isOnline: () => true,
    storage: memoryStorage({
      schemaVersion: 2, routeId: keys.routeId, desktopPublicKey: keys.desktopPublicKey, deviceId: device.id, channelId: device.channelId,
      devicePublicKey: b64u(phoneKeys.publicKey), deviceSecretKey: b64u(phoneKeys.secretKey), renewalToken: minted.renewalToken,
      pairedAt: clock.now(), pwaOrigin: PAGE_ORIGIN, relayOrigin: relay.relayOrigin, name: 'Office'
    })
  });
  cleanups.push(() => phone.stop());

  const change = (title) => {
    const job = { id: 'job-1', title, state: 'open', stage: 'working', openedAt: '2026-12-31T00:00:00Z', pieces: [], events: [], result: '' };
    job.result = 'x'.repeat(Math.max(0, updateBytes - bytesOf(JSON.stringify({ job }))));
    return { job };
  };
  let firstOpening = 0;
  for (let i = 0, n = 0; i < openings; i++) {
    const before = total();
    if (i === 0) await phone.start();
    else phone.front(true);
    await until('the phone shows the office', () => phone.view().link === 'connected' && sessions.list().length === 1);
    if (i === 0) firstOpening = total() - before;
    const last = Math.round((updates * (i + 1)) / openings);
    for (let sent = 1; n < last; n++, sent++) sessions.list()[0].send({ t: 'update', n: sent, change: change(`change ${n + 1}`) });
    if (last > 0) await until('the phone shows the last change', () => phone.view().snapshot.jobs[0]?.title === `change ${last}`);
    phone.front(false);
    await clock.advance(DAY_MS / openings);
  }
  await sleep(50);

  const limit = ADMISSION.framesPerPhonePerDay;
  const line = (name, { frames, bytes }) => console.log(`  ${name.padEnd(12)} ${String(frames).padStart(5)} frames  ${(bytes / 1e6).toFixed(2)} MB`);
  console.log(`${openings} openings of a ${officeBytes} byte office, ${updates} changes of ${updateBytes} bytes:`);
  line('to the phone', used.toPhone);
  line('from it', used.fromPhone);
  line('together', { frames: total(), bytes: used.toPhone.bytes + used.fromPhone.bytes });
  console.log(`  One opening takes ${firstOpening} frames. The day takes ${((100 * total()) / limit).toFixed(0)}% of the ${limit} a phone may use.`);
  failed = total() > limit;
  if (failed) console.log('  FAIL: more than the relay allows');
} finally {
  for (const fn of cleanups.reverse()) await fn();
}
console.log(`Took ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(failed ? 1 : 0);
