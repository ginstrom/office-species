'use strict';
/**
 * Keeps one desktop and two phones connected to a deployed relay with nothing to say, to see what idling costs.
 * Once an hour a phone sends one frame and the desktop answers, to see that a sleeping relay wakes up.
 *   node phase1/idle.cjs https://relay-staging.officespecies.com 6
 */
const { setTimeout: sleep } = require('node:timers/promises');
const WebSocket = require('../../node_modules/ws');
const loadTs = require('../../test/load-ts.cjs');
const { RELAY_SUBPROTOCOL, encodeRelayFrame, decodeRelayFrame } = loadTs('src/shared/phone/relayProtocol.ts');

const [origin, hours = '6'] = process.argv.slice(2);
const until = Date.now() + Number(hours) * 3_600_000;
const pwa = 'https://phone-staging.officespecies.com';
const count = { pings: 0, pongs: 0, frames: 0, drops: 0 };
const say = (what, more) => console.log(JSON.stringify({ at: new Date().toISOString(), what, ...more, ...count }));

async function post(path, headers, body) {
  for (;;) {
    const res = await fetch(`${origin}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) }).catch((e) => ({ status: 0, headers: new Headers(), json: async () => ({ error: String(e) }) }));
    const json = await res.json().catch(() => ({}));
    if (res.ok) return json;
    const wait = Number(res.headers.get('retry-after')) || 30;
    say('refused', { path, status: res.status, error: json.error, waitSeconds: wait });
    await sleep(Math.min(wait + 2, 3700) * 1000);
  }
}

async function hold(route, role, token, channelId, onFrame) {
  const phone = role === 'phone';
  while (Date.now() < until) {
    const { ticket } = await post('/v1/tickets', { Authorization: `Bearer ${token}`, ...(phone && { Origin: pwa }) }, { routeId: route, role, channelId });
    const url = `${origin.replace(/^http/, 'ws')}/v1/ws/${role}?route=${route}`;
    const ws = phone
      ? new WebSocket(url, [RELAY_SUBPROTOCOL, `ticket.${ticket}`], { headers: { Origin: pwa } })
      : new WebSocket(url, { headers: { Authorization: `Bearer ${ticket}` } });
    live[channelId ?? role] = ws;
    // The desktop pings every 4 minutes. Cloudflare answers without waking the relay.
    const ping = setInterval(() => { if (ws.readyState === 1) { count.pings++; ws.send('ping'); } }, 240_000);
    ws.on('open', () => say('connected', { who: channelId ?? role }));
    ws.on('message', (data, binary) => {
      if (!binary) { if (data.toString() === 'pong') count.pongs++; return; }
      onFrame(ws, new Uint8Array(data));
    });
    ws.on('error', (e) => say('error', { who: channelId ?? role, error: e.message }));
    const code = await new Promise((resolve) => ws.on('close', resolve));
    clearInterval(ping);
    count.drops++;
    say('closed', { who: channelId ?? role, code });
    await sleep(5000);
  }
}

const live = {};
let asked = null;
(async () => {
  const desktop = await post('/v1/register', {}, {});
  say('registered');
  void hold(desktop.routeId, 'desktop', desktop.desktopToken, undefined, (ws, bytes) => {
    const frame = decodeRelayFrame(bytes);
    if (frame?.kind === 'data') ws.send(encodeRelayFrame({ ...frame, payload: frame.payload }));
  });
  await sleep(3000);
  for (const channelId of ['phone-1', 'phone-2']) {
    const paired = await post('/v1/tickets', { Authorization: `Bearer ${desktop.desktopToken}` }, { routeId: desktop.routeId, role: 'phone', channelId });
    void hold(desktop.routeId, 'phone', paired.renewalToken, channelId, () => {
      if (asked) say('answered', { roundTripMs: Math.round(performance.now() - asked) });
      asked = null;
    });
  }
  await sleep(10_000);
  for (;;) {
    const ws = live['phone-1'];
    if (ws?.readyState === 1) { asked = performance.now(); count.frames++; ws.send(new Uint8Array(64)); }
    await sleep(10_000);
    if (asked) say('no answer in 10 s');
    if (Date.now() >= until) break;
    await sleep(Math.min(3_590_000, Math.max(0, until - Date.now())));
  }
  say('done');
  process.exit(0);
})();
